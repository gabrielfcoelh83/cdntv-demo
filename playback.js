const retryDelays = [1000, 3000, 7000];
const stallTimeout = 12000;
const stablePlayback = 10;
const languageNames = new Intl.DisplayNames('pt-BR', { type: 'language', fallback: 'none' });
const preferenceTypes = ['quality', 'audio', 'subtitles'];

function validPreference(type, value) {
  if (value === null) return true;
  if (type === 'quality') return typeof value === 'string' && value.length > 0;
  return typeof value?.key === 'string' && typeof value.language === 'string';
}

export function createPlaybackPreferences() {
  let prefix = '';
  let choices = {};
  const unsaved = new Set();

  function setAccount(account) {
    prefix = account ? 'cdntv-demo:playback:' + encodeURIComponent(account) + ':' : '';
    choices = {};
    unsaved.clear();
  }

  function read() {
    if (prefix) {
      for (const type of preferenceTypes) {
        if (unsaved.has(type)) continue;
        try {
          const saved = localStorage.getItem(prefix + type);
          if (saved === null) continue;
          const value = JSON.parse(saved);
          if (validPreference(type, value)) choices[type] = value;
        } catch {
          // Playback still works when browser storage is unavailable or invalid.
        }
      }
    }
    return { ...choices };
  }

  function save(type, value) {
    choices[type] = value;
    if (!prefix) return;
    try {
      localStorage.setItem(prefix + type, JSON.stringify(value));
      unsaved.delete(type);
    } catch {
      // Keep the choice in memory for this session.
      unsaved.add(type);
    }
  }

  return { setAccount, read, save };
}

function trackName(track, fallback) {
  const lang = track.lang ?? track.language;
  let name = track.name || track.label;
  if (/[ÃÂ]/.test(name ?? '')) {
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(name, char => char.charCodeAt(0)));
    } catch {
      // Keep the manifest label if it was already valid.
    }
  }
  let language;
  if (lang) {
    try {
      language = languageNames.of(lang);
    } catch {
      // Some manifests use language names instead of language codes.
    }
  }
  return name || language || fallback;
}

function tracksAsOptions(tracks, fallback) {
  return Array.from(tracks ?? [], (track, index) => ({
    index,
    key: JSON.stringify([track.lang ?? track.language, track.name ?? track.label, track.characteristics, track.kind]),
    language: String(track.lang ?? track.language ?? '').trim().toLowerCase().replaceAll('_', '-'),
    label: trackName(track, fallback + ' ' + (index + 1)),
  }));
}

function preferredTrack(tracks, choice) {
  if (!choice) return undefined;
  const exact = tracks.find(track => track.key === choice.key);
  if (exact || !choice.language) return exact;
  const sameLanguage = tracks.filter(track => track.language === choice.language);
  if (sameLanguage.length === 1) return sameLanguage[0];
  if (sameLanguage.length) return undefined;
  const baseLanguage = choice.language.split('-')[0];
  const related = tracks.filter(track => track.language.split('-')[0] === baseLanguage);
  return related.length === 1 ? related[0] : undefined;
}

function levelsAsOptions(levels) {
  const options = new Map();
  levels.forEach((level, index) => {
    const height = level.height || 0;
    const bitrate = level.bitrate || 0;
    const key = height ? height + 'p' : bitrate ? Math.round(bitrate / 1000) + ' kb/s' : 'Opção ' + (index + 1);
    if (!options.has(key) || bitrate > options.get(key).bitrate) options.set(key, { index, key, label: key, height, bitrate });
  });
  return [...options.values()].sort((first, second) => second.height - first.height || second.bitrate - first.bitrate);
}

function setOptions(select, tracks, selected) {
  if (tracks.length !== select.options.length || tracks.some((track, index) =>
    select.options[index].value !== String(track.index) || select.options[index].text !== track.label)) {
    select.replaceChildren(...tracks.map(track => new Option(track.label, track.index)));
  }
  select.value = String(selected);
  select.disabled = tracks.length < 2;
  select.closest('label').hidden = tracks.length === 0;
}

export function createPlayback(media, status, { live = false, preferences, openChannels }) {
  const controls = document.getElementById('playback-controls-template').content.firstElementChild.cloneNode(true);
  const menu = controls.querySelector('details');
  const badge = controls.querySelector('[data-resolution]');
  const selects = Object.fromEntries(Array.from(controls.querySelectorAll('select'), select => [select.dataset.track, select]));
  const retry = controls.querySelector('.playback-retry');
  const channels = controls.querySelector('.playback-channels');
  media.after(controls);

  let source = null;
  let active = null;
  let retryTimer = null;
  let stallTimer = null;

  function clearStall() {
    clearTimeout(stallTimer);
    stallTimer = null;
  }

  function disconnect() {
    clearStall();
    const engine = active?.engine;
    active = null;
    engine?.destroy();
    media.pause();
    if (media.hasAttribute('src')) {
      media.removeAttribute('src');
      media.load();
    }
  }

  function stop() {
    clearTimeout(retryTimer);
    retryTimer = null;
    source = null;
    disconnect();
    menu.open = false;
    menu.hidden = true;
    retry.hidden = true;
    channels.hidden = true;
    controls.hidden = true;
    status.textContent = '';
  }

  function readOptions(connection) {
    const engine = connection.engine;
    if (engine) {
      return {
        quality: levelsAsOptions(engine.levels ?? []),
        audio: tracksAsOptions(engine.audioTracks, 'Áudio'),
        subtitles: tracksAsOptions(engine.subtitleTracks, 'Legenda'),
      };
    }
    return {
      quality: [],
      audio: tracksAsOptions(media.audioTracks, 'Áudio'),
      subtitles: tracksAsOptions(media.textTracks, 'Legenda'),
    };
  }

  function currentTracks(connection) {
    const engine = connection.engine;
    if (engine) return { audio: engine.audioTrack, subtitles: engine.subtitleTrack };
    return {
      audio: Array.from(media.audioTracks ?? []).findIndex(track => track.enabled),
      subtitles: Array.from(media.textTracks ?? []).findIndex(track => track.mode === 'showing'),
    };
  }

  function changeTrack(connection, type, index) {
    const engine = connection.engine;
    if (type === 'quality') {
      if (engine) engine.currentLevel = index;
    } else if (engine) {
      if (type === 'audio') engine.audioTrack = index;
      else {
        if (index === -1) engine.subtitleDisplay = false;
        engine.subtitleTrack = index;
        if (index !== -1) engine.subtitleDisplay = true;
      }
    } else if (type === 'audio') {
      Array.from(media.audioTracks ?? []).forEach((track, offset) => { track.enabled = offset === index; });
    } else {
      Array.from(media.textTracks ?? []).forEach((track, offset) => { track.mode = offset === index ? 'showing' : 'disabled'; });
    }
  }

  function syncControls(connection, restore = false) {
    if (connection !== active || !connection?.ready) return;
    const options = readOptions(connection);
    const selection = currentTracks(connection);
    for (const type of Object.keys(selects)) {
      const choice = source.preferences[type];
      if (type === 'quality') {
        const index = options.quality.find(level => level.key === choice)?.index ?? -1;
        const engine = connection.engine;
        if (restore && engine && (engine.autoLevelEnabled ? index >= 0 : engine.loadLevel !== index)) {
          engine.loadLevel = index;
        }
        setOptions(selects.quality, [{ index: -1, label: 'Automática' }, ...options.quality], index);
      } else {
        const preferred = preferredTrack(options[type], choice);
        const disabled = type === 'subtitles' && choice === null;
        const index = disabled ? -1 : preferred?.index ?? selection[type];
        const displayDiffers = type === 'subtitles' && connection.engine
          && connection.engine.subtitleDisplay !== (index !== -1);
        if (restore && (preferred || disabled) && (index !== selection[type] || displayDiffers)) {
          changeTrack(connection, type, index);
        }
        const available = type === 'subtitles' && options.subtitles.length
          ? [{ index: -1, label: 'Desativadas' }, ...options.subtitles]
          : options[type];
        setOptions(selects[type], available, index < 0 && type === 'audio' ? (available[0]?.index ?? -1) : index);
      }
    }
    badge.textContent = media.videoHeight ? media.videoHeight + 'p' : '';
    menu.hidden = false;
    controls.hidden = false;
  }

  for (const [type, select] of Object.entries(selects)) {
    select.addEventListener('change', () => {
      if (!active?.ready) return;
      const index = Number(select.value);
      const track = readOptions(active)[type].find(option => option.index === index);
      const choice = !track ? null : type === 'quality' ? track.key : { key: track.key, language: track.language };
      source.preferences[type] = choice;
      preferences.save(type, choice);
      changeTrack(active, type, index);
    });
  }

  function rememberPosition() {
    if (!live && media.readyState >= 1 && Number.isFinite(media.currentTime)) source.position = media.currentTime;
  }

  function scheduleRetry(delay) {
    if (!navigator.onLine) {
      status.textContent = 'Sem conexão. O vídeo será retomado quando a rede voltar.';
      return;
    }
    status.textContent = 'Reconectando…';
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (navigator.onLine) {
        source.pending = false;
        source.retries++;
        connect();
      } else {
        scheduleRetry(0);
      }
    }, delay);
  }

  function fail(connection, recoverable = true, message = 'Não foi possível reproduzir o vídeo.') {
    if (!connection || connection !== active || media.ended) return;
    rememberPosition();
    disconnect();
    menu.hidden = true;
    if (openChannels) {
      channels.hidden = false;
      controls.hidden = false;
    }
    if (recoverable && source.retries < retryDelays.length) {
      source.pending = true;
      scheduleRetry(retryDelays[source.retries]);
      return;
    }
    menu.open = false;
    retry.hidden = false;
    controls.hidden = false;
    status.textContent = message;
  }

  function connect() {
    const connection = { engine: null, ready: false, stableFrom: null };
    active = connection;
    status.textContent = source.retries ? 'Reconectando…' : 'Carregando vídeo…';
    retry.hidden = true;
    const begin = () => {
      if (connection !== active) return;
      connection.ready = true;
      syncControls(connection, true);
      if (source.shouldPlay) {
        media.play().catch(() => {
          if (connection === active) status.textContent = 'Pressione Reproduzir para iniciar.';
        });
      } else {
        status.textContent = '';
      }
    };

    const Hls = globalThis.Hls;
    if (Hls?.isSupported()) {
      const Loader = Hls.DefaultConfig?.loader;
      const config = {};
      const authorizeMedia = source.authorizeMedia;
      if (authorizeMedia && Loader) {
        config.loader = class extends Loader {
          load(context, settings, callbacks) {
            context.url = authorizeMedia(context.url);
            return super.load(context, settings, callbacks);
          }
        };
      }
      if (source.position > 0) config.startPosition = source.position;
      const engine = new Hls(config);
      connection.engine = engine;
      const events = Hls.Events;
      const restoreTracks = () => queueMicrotask(() => syncControls(connection, true));
      engine.on(events.MANIFEST_PARSED, begin);
      engine.on(events.LEVELS_UPDATED, () => syncControls(connection, true));
      engine.on(events.LEVEL_SWITCHED, () => syncControls(connection));
      engine.on(events.AUDIO_TRACKS_UPDATED, restoreTracks);
      engine.on(events.AUDIO_TRACK_SWITCHED, () => syncControls(connection));
      engine.on(events.SUBTITLE_TRACKS_UPDATED, restoreTracks);
      engine.on(events.SUBTITLE_TRACK_SWITCH, restoreTracks);
      engine.on(events.ERROR, (_event, error) => {
        if (!error.fatal) return;
        const httpStatus = error.response?.code;
        const recoverable = httpStatus !== 401 && httpStatus !== 403
          && (error.type === Hls.ErrorTypes.NETWORK_ERROR || error.type === Hls.ErrorTypes.MEDIA_ERROR);
        fail(connection, recoverable);
      });
      engine.attachMedia(media);
      engine.loadSource(source.url.href);
    } else if (media.canPlayType('application/vnd.apple.mpegurl')) {
      media.src = source.url.href;
      media.load();
      connection.onMetadata = () => {
        if (source.position > 0 && source.position < media.duration) media.currentTime = source.position;
        begin();
      };
    } else {
      fail(connection, false, 'Este navegador não conseguiu carregar o vídeo HLS.');
    }
  }

  function start(url, authorizeMedia, startPosition = 0) {
    stop();
    source = { url, authorizeMedia, position: startPosition, shouldPlay: true, retries: 0, pending: false, preferences: preferences.read() };
    connect();
  }

  function watchStall() {
    if (!active || !source.shouldPlay || media.ended || stallTimer !== null) return;
    const connection = active;
    stallTimer = setTimeout(() => fail(connection), stallTimeout);
  }

  media.addEventListener('loadedmetadata', () => active?.onMetadata?.());
  media.addEventListener('resize', () => syncControls(active));
  media.addEventListener('play', () => {
    if (active && !media.paused) {
      source.shouldPlay = true;
      watchStall();
    }
  });
  media.addEventListener('pause', () => {
    if (active?.ready && media.paused && media.readyState >= 1 && !media.error) {
      source.shouldPlay = false;
      clearStall();
    }
  });
  media.addEventListener('playing', () => {
    if (active?.ready && !media.paused) {
      status.textContent = '';
      channels.hidden = true;
    }
    clearStall();
  });
  media.addEventListener('waiting', watchStall);
  media.addEventListener('stalled', watchStall);
  media.addEventListener('timeupdate', () => {
    if (!active?.ready || media.paused || media.seeking) return;
    rememberPosition();
    if (media.readyState < 3) return;
    clearStall();
    active.stableFrom ??= media.currentTime;
    if (media.currentTime >= active.stableFrom + stablePlayback) source.retries = 0;
  });
  media.addEventListener('seeking', () => {
    if (!active?.ready) return;
    active.stableFrom = null;
    rememberPosition();
  });
  media.addEventListener('ended', clearStall);
  media.addEventListener('error', () => {
    if (active && !active.engine && media.error) fail(active, media.error.code !== 4);
  });
  for (const tracks of [media.audioTracks, media.textTracks]) {
    for (const event of ['addtrack', 'removetrack', 'change']) {
      tracks?.addEventListener(event, () => {
        if (active && !active.engine) syncControls(active, event !== 'change');
      });
    }
  }
  window.addEventListener('online', () => {
    if (source?.pending && retryTimer === null) scheduleRetry(0);
  });
  retry.addEventListener('click', () => {
    if (!source) return;
    source.retries = 0;
    if (navigator.onLine) connect();
    else {
      retry.hidden = true;
      source.pending = true;
      scheduleRetry(0);
    }
    media.focus({ preventScroll: true });
  });
  if (openChannels) channels.addEventListener('click', openChannels);

  return {
    start, stop,
    get failed() { return !channels.hidden; },
  };
}
