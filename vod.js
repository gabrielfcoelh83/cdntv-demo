const get = id => document.getElementById(id);
const shelfBatch = 16;
const categoryPageSize = 24;
const saveInterval = 5000;
const episodeMarker = /s\d{1,2}[._-]*e\d{1,3}|(?:^|[._-])ep\d{1,3}|epis[oó]dio|episode/i;
const clean = value => typeof value === 'string' ? value.trim() : '';
const normalize = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR');
const searchText = value => normalize(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const uniqueTitles = items => [...new Map(items.map(item => [item.name, item])).values()];

function connectShelf(section, track, hasMore = () => false, append = () => {}) {
  const header = section.querySelector('.vod-shelf-head');
  const title = header.querySelector('h2').textContent;
  const controls = document.createElement('div');
  controls.className = 'vod-shelf-controls';
  controls.hidden = true;

  function arrow(label, iconCode) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'round';
    button.setAttribute('aria-label', label + ' em ' + title);
    button.setAttribute('aria-controls', track.id);
    const icon = document.createElement('i');
    icon.className = 'icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = String.fromCharCode(iconCode);
    button.append(icon);
    return button;
  }

  const previous = arrow('Ver títulos anteriores', 0xea60);
  const next = arrow('Ver mais títulos', 0xea61);
  controls.append(previous, next);
  (header.querySelector('.vod-shelf-actions') ?? header).append(controls);

  function update(advance = false) {
    if (!track.clientWidth) return;
    const remaining = () => track.scrollWidth - track.scrollLeft - track.clientWidth;
    if (hasMore() && remaining() < track.clientWidth * (advance ? 1.4 : .55)) append();
    previous.disabled = track.scrollLeft <= 1;
    next.disabled = !hasMore() && remaining() <= 1;
    controls.hidden = previous.disabled && next.disabled;
  }

  function move(direction) {
    update(direction > 0);
    const card = track.firstElementChild;
    if (!card) return;
    const gap = Number.parseFloat(getComputedStyle(track).columnGap) || 0;
    const step = card.getBoundingClientRect().width + gap;
    if (!step) return;
    const visible = Math.max(1, Math.floor((track.clientWidth + gap) / step));
    track.scrollBy({
      left: direction * visible * step,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  track.addEventListener('scroll', () => update(), { passive: true });
  const resize = new ResizeObserver(() => update());
  resize.observe(track);
  return { update, disconnect: () => resize.disconnect() };
}

function formatPosition(seconds) {
  const time = Math.floor(seconds);
  const hours = Math.floor(time / 3600);
  const minutes = Math.floor((time % 3600) / 60);
  const part = value => String(value).padStart(2, '0');
  return (hours ? hours + ':' : '') + part(minutes) + ':' + part(time % 60);
}

function readSections(result) {
  if (!Array.isArray(result)) throw new Error('Formato de catálogo inesperado.');
  return result.flatMap(section => {
    const items = Array.isArray(section?.vods) ? section.vods.filter(item => clean(item?.name)) : [];
    if (!items.length) return [];
    return [{ title: clean(section.title) || 'Destaques', items: uniqueTitles(items) }];
  });
}

function titleOf(item) {
  return clean(item.portugueseTitle) || clean(item.portuguese_title) || item.name.replace(/[._]+/g, ' ');
}

function episodeOf(item) {
  const season = Number(item.seasonNumber);
  const episode = Number(item.episodeNumber);
  if (!(episode > 0)) return season > 0 ? 'Temporada ' + season : '';
  return season > 0 ? 'T' + season + ' · E' + episode : 'Ep. ' + episode;
}

export function seriesId(item) {
  const value = item.idMultimedia;
  const id = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : clean(value);
  if (!episodeOf(item)) return '';
  if (id && id !== '0') return id;
  const title = clean(item.multimediaTitle);
  return title ? 'name:' + normalize(title) : 'episode:' + item.name;
}

function readRemoteEpisodes(series, reference) {
  if (!series?.seasons || typeof series.seasons !== 'object') return [];
  const group = series.idMultimedia ?? series.multimedia?.id;
  const title = clean(series.portugueseTitle) || clean(series.originalTitle) || titleOf(reference);
  if (!group) return [];

  const episodes = [];
  for (const [season, items] of Object.entries(series.seasons)) {
    if (!items || typeof items !== 'object') continue;
    for (const [number, entry] of Object.entries(items)) {
      if (!clean(entry?.name) || String(entry.available).toLowerCase() === 'false') continue;
      const meta = entry.metadata ?? {};
      episodes.push({
        name: entry.name,
        portugueseTitle: clean(meta.portugueseTitleEpisode) || clean(meta.portugueseTitle) || title,
        multimediaTitle: title,
        idMultimedia: group,
        episodeNumber: meta.episodeNumber ?? number,
        seasonNumber: meta.season ?? season,
        videoDuration: entry.video_duration,
        selling: entry.selling === true,
      });
    }
  }
  return uniqueTitles(episodes);
}

function accountEpisode(response, item) {
  if (!response?.seasons || typeof response.seasons !== 'object') return response;
  const season = response.seasons[item.seasonNumber];
  const episode = season?.[item.episodeNumber];
  if (episode?.name === item.name) return episode;
  for (const entries of Object.values(response.seasons)) {
    if (!entries || typeof entries !== 'object') continue;
    const match = Object.values(entries).find(entry => entry?.name === item.name);
    if (match) return match;
  }
  return null;
}

function seasonNumber(item) {
  const value = Number(item.seasonNumber);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export function indexSeries(titles) {
  const grouped = new Map();
  for (const item of titles) {
    const id = seriesId(item);
    if (!id) continue;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(item);
  }
  for (const episodes of grouped.values()) {
    episodes.sort((a, b) =>
      (seasonNumber(a) || Infinity) - (seasonNumber(b) || Infinity) ||
      (Number(a.episodeNumber) || Infinity) - (Number(b.episodeNumber) || Infinity) ||
      a.name.localeCompare(b.name, 'pt-BR'));
  }
  return grouped;
}

export function episodesBySeason(episodes) {
  const seasons = new Map();
  for (const episode of episodes) {
    const season = seasonNumber(episode);
    if (!seasons.has(season)) seasons.set(season, []);
    seasons.get(season).push(episode);
  }
  return seasons;
}

function savedId(item) {
  const id = seriesId(item);
  return id ? 'series:' + id : 'title:' + item.name;
}

function savedName(item) {
  return seriesId(item) && clean(item.multimediaTitle) || titleOf(item);
}

export function createVod(api) {
  const panel = get('vod');
  const category = get('vod-category');
  const search = get('vod-search');
  const list = get('vod-items');
  const shelfView = get('vod-shelves');
  const pageView = get('vod-category-page');
  const pageTitle = get('vod-page-title');
  const pageItems = get('vod-page-items');
  const previousPage = get('vod-page-prev');
  const nextPage = get('vod-page-next');
  const history = get('vod-continue');
  const historyList = get('vod-continue-list');
  const myList = get('vod-my-list');
  const myListItems = get('vod-my-list-items');
  const historyRail = connectShelf(history, historyList);
  const myListRail = connectShelf(myList, myListItems);
  const shelfTemplate = get('vod-category-shelf-template');
  const shelves = new Map();
  const shelfPositions = new Map();
  const listToggle = get('vod-list-toggle');
  const types = get('vod-types');
  const seasonSelect = get('vod-season');
  const episodeList = get('vod-episode-list');
  const episodeSection = get('vod-episodes');
  const episodeTitle = get('vod-episode-title');
  const seriesStatus = get('vod-series-status');
  const playLabel = get('vod-play-label');
  const details = get('vod-details');
  const status = get('vod-status');
  const filters = get('vod-filters');
  const catalog = get('vod-catalog');
  const retry = get('vod-retry');
  const video = get('vod-video');
  const playButton = get('vod-play');
  const restartButton = get('vod-restart');
  const detailStatus = get('vod-detail-status');
  const screen = get('vod-screen');
  const nextBar = get('vod-next');
  const nextButton = get('vod-next-episode');
  const playbackStatus = get('vod-playback-status');
  const detailTitle = get('vod-detail-title');
  let sections = null;
  let allTitles = [];
  let shelfScope = '';
  let categoryPage = null;
  let playlist = '';
  let catalogRequest, detailRequest, selectedButton;
  let catalogScroll = 0;
  let titleIndex = new Map();
  let progress = new Map();
  let progressKey = '';
  let listKey = '';
  let savedTitles = new Set();
  let seriesIndex = new Map();
  let seriesHints = new Map();
  let seriesReferences = new Map();
  let seriesHintKey = '';
  const checkedNames = new Set();
  const inFlight = new Set();
  let discovery, lookup, lookupTimer;
  let lookupMessage = '';
  let seasons = new Map();
  let mode = 'films';
  const savedCategories = { films: '', series: '' };
  let detailItem = null;
  let playingTitle = '';
  let restarting = false;
  let lastSave = 0;

  function setAccount(username) {
    progressKey = username ? 'cdntv-demo:vod-progress:' + encodeURIComponent(username) : '';
    progress = new Map();
    listKey = username ? 'cdntv-demo:vod-list:' + encodeURIComponent(username) : '';
    savedTitles = new Set();
    seriesHints = new Map();
    seriesHintKey = username ? 'cdntv-demo:vod-series:' + encodeURIComponent(username) : '';
    if (!progressKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(progressKey)) ?? {};
      progress = new Map(Object.entries(saved).filter(([, entry]) =>
        Number.isFinite(entry?.position) && entry.position >= 1 &&
        Number.isFinite(entry.duration) && entry.duration > entry.position &&
        Number.isFinite(entry.updated)
      ));
    } catch {
      // O catálogo continua disponível se o armazenamento estiver bloqueado.
    }
    try {
      const saved = JSON.parse(localStorage.getItem(listKey));
      if (Array.isArray(saved)) savedTitles = new Set(saved.filter(value => typeof value === 'string'));
    } catch {
      // A lista também pode ser usada em memória.
    }
    try {
      const saved = JSON.parse(localStorage.getItem(seriesHintKey));
      if (Array.isArray(saved)) seriesHints = new Map(saved.filter(entry =>
        Array.isArray(entry) && entry.length === 2 && clean(entry[0]) && clean(entry[1])));
    } catch {
      // As referências podem ser redescobertas pelo catálogo.
    }
  }

  function rememberSeries(item) {
    const id = item && seriesId(item);
    const name = id && seriesReferences.get(id);
    if (!name || !seriesHintKey || seriesHints.get(id) === name) return;
    seriesHints.set(id, name);
    try {
      localStorage.setItem(seriesHintKey, JSON.stringify([...seriesHints]));
    } catch {
      // Uma série ainda pode ser aberta enquanto a sessão estiver ativa.
    }
  }

  function paintSaveButton(button, id) {
    const saved = savedTitles.has(id);
    button.setAttribute('aria-pressed', String(saved));
    button.title = saved ? 'Remover da Minha Lista' : 'Adicionar à Minha Lista';
    button.firstElementChild.textContent = saved ? '✓' : '+';
    if (button === listToggle) get('vod-list-label').textContent = saved ? 'Na Minha Lista' : 'Minha Lista';
  }

  function bindSaveButton(button, item) {
    const id = savedId(item);
    button.dataset.vodSavedId = id;
    button.setAttribute('aria-label', 'Minha Lista — ' + savedName(item));
    paintSaveButton(button, id);
  }

  function renderMyList() {
    const items = [...savedTitles].reverse().flatMap(id => {
      if (id.startsWith('series:')) {
        const episodes = seriesIndex.get(id.slice(7));
        return episodes?.length ? [{ item: episodes[0], series: episodes.length }] : [];
      }
      const item = id.startsWith('title:') ? titleIndex.get(id.slice(6)) : null;
      const grouped = item ? seriesIndex.get(seriesId(item)) : null;
      return item ? [{ item: grouped?.[0] ?? item, series: grouped?.length ?? 0 }] : [];
    });
    const uniqueItems = [...new Map(items.map(entry => [savedId(entry.item), entry])).values()];
    myList.hidden = uniqueItems.length === 0;
    myListItems.replaceChildren(...uniqueItems.map(({ item, series }) => card(item, null, series)));
    myListRail.update();
  }

  function persistList() {
    try {
      if (listKey) localStorage.setItem(listKey, JSON.stringify([...savedTitles]));
      get('vod-list-status').textContent = '';
    } catch {
      get('vod-list-status').textContent = 'A lista só ficará salva enquanto esta sessão estiver aberta.';
    }
  }

  function migrateSavedEpisodes() {
    const before = [...savedTitles];
    const groups = before.map(id => {
      const item = id.startsWith('title:') ? titleIndex.get(id.slice(6)) : null;
      return item ? savedId(item) : id;
    });
    if (groups.some((id, index) => id !== before[index])) {
      savedTitles = new Set(groups);
      persistList();
    }
  }

  function toggleSaved(item, control) {
    const id = savedId(item);
    const inShelf = myListItems.contains(control);
    const index = inShelf ? Array.from(myListItems.children).indexOf(control.closest('li')) : -1;
    const offset = myListItems.scrollLeft;
    if (savedTitles.has(id)) savedTitles.delete(id);
    else {
      savedTitles.add(id);
      rememberSeries(item);
    }
    persistList();
    renderMyList();
    myListItems.scrollLeft = offset;
    myListRail.update();
    for (const button of panel.querySelectorAll('[data-vod-saved-id]')) {
      if (button.dataset.vodSavedId === id) paintSaveButton(button, id);
    }
    if (inShelf) {
      const next = myListItems.children[Math.min(index, myListItems.children.length - 1)]?.querySelector('.vod-card-save');
      const fallback = Array.from(list.querySelectorAll('.vod-card-save')).find(button => button.dataset.vodSavedId === id);
      (next ?? fallback ?? get('vod-title')).focus();
    }
  }

  function persistProgress() {
    if (!progressKey) return;
    try {
      localStorage.setItem(progressKey, JSON.stringify(Object.fromEntries(progress)));
    } catch {
      // Nesta sessão, a faixa continua usando o progresso em memória.
    }
  }

  function saveProgress(force = false) {
    if (!playingTitle || restarting || video.seeking || video.ended || video.readyState < 1) return;
    const position = video.currentTime;
    const duration = video.duration;
    if (!Number.isFinite(position) || position < 1 || !Number.isFinite(duration) || position >= duration) return;
    if (!force && performance.now() - lastSave < saveInterval) return;
    const existing = progress.get(playingTitle);
    if (existing && Math.abs(existing.position - position) < 0.25) return;
    progress.set(playingTitle, { position, duration, updated: Date.now() });
    rememberSeries(titleIndex.get(playingTitle));
    lastSave = performance.now();
    persistProgress();
    setPlayLabel(detailItem);
  }

  function renderHistory() {
    const items = [...progress]
      .filter(([name]) => titleIndex.has(name))
      .sort(([, first], [, second]) => second.updated - first.updated);
    history.hidden = items.length === 0;
    historyList.replaceChildren(...items.map(([name, entry]) => card(titleIndex.get(name), entry)));
    historyRail.update();
  }

  function setPlayLabel(item) {
    const entry = progress.get(item?.name);
    playLabel.textContent = entry ? 'Retomar em ' + formatPosition(entry.position) : 'Assistir agora';
    restartButton.hidden = !playlist || !entry;
  }

  function poster(img, item) {
    img.hidden = false;
    img.onerror = () => { img.hidden = true; };
    img.src = api.imageUrl(item.name);
  }

  function card(item, resume, series = 0) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'vod-card';
    button.dataset.vodName = item.name;
    const art = document.createElement('span');
    art.className = 'vod-card-art';
    const image = new Image();
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    poster(image, item);
    art.append(image);
    if (resume) {
      const bar = document.createElement('progress');
      bar.className = 'vod-progress';
      bar.max = resume.duration;
      bar.value = resume.position;
      bar.setAttribute('aria-label', 'Progresso assistido');
      art.append(bar);
    }
    const label = document.createElement('span');
    label.className = 'vod-card-label';
    const title = document.createElement('strong');
    title.textContent = series ? savedName(item) : titleOf(item);
    label.append(title);
    const part = series ? (series === 1 ? '1 episódio' : series + ' episódios') : episodeOf(item);
    if (part || item.selling === true || resume) {
      const subtitle = document.createElement('small');
      subtitle.textContent = [
        part,
        item.selling === true ? 'Aluguel' : '',
        resume ? 'Retomar em ' + formatPosition(resume.position) : '',
      ].filter(Boolean).join(' · ');
      label.append(subtitle);
    }
    button.append(art, label);
    button.addEventListener('click', () => showDetails(item, button));
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'vod-card-save';
    const icon = document.createElement('span');
    icon.className = 'vod-save-icon';
    icon.setAttribute('aria-hidden', 'true');
    save.append(icon);
    bindSaveButton(save, item);
    save.addEventListener('click', () => toggleSaved(item, save));
    li.append(button, save);
    return li;
  }

  function makeShelf(id, title, entries) {
    const section = shelfTemplate.content.firstElementChild.cloneNode(true);
    section.id = 'vod-category-' + id;
    const heading = section.querySelector('h2');
    heading.id = section.id + '-title';
    heading.textContent = title;
    section.setAttribute('aria-labelledby', heading.id);
    const track = section.querySelector('ul');
    track.id = section.id + '-list';
    track.setAttribute('aria-labelledby', heading.id);
    const viewAll = section.querySelector('.vod-view-all');
    viewAll.setAttribute('aria-label', 'Ver todos em ' + title);
    viewAll.addEventListener('click', () => {
      categoryPage = { id, title, number: 1, scroll: window.scrollY };
      shelfView.hidden = true;
      filters.hidden = true;
      pageView.hidden = false;
      renderCategoryPage();
      pageTitle.focus({ preventScroll: true });
      pageView.scrollIntoView({ block: 'start' });
    });
    const saved = shelfPositions.get(id);
    let rendered = 0;

    function append(limit = rendered + shelfBatch) {
      const end = Math.min(limit, entries.length);
      track.append(...entries.slice(rendered, end).map(({ item, series }) => card(item, null, series)));
      rendered = end;
    }

    append(Math.max(shelfBatch, saved?.rendered ?? 0));
    const rail = connectShelf(section, track, () => rendered < entries.length, append);
    return {
      section, track, entries, rail,
      restore() {
        track.scrollLeft = saved?.left ?? 0;
        rail.update();
      },
      position: () => ({ left: track.scrollLeft, rendered }),
    };
  }

  function removeShelf(id) {
    const shelf = shelves.get(id);
    shelfPositions.set(id, shelf.position());
    shelf.rail.disconnect();
    shelf.section.remove();
    shelves.delete(id);
  }

  function clearShelves() {
    for (const id of shelves.keys()) removeShelf(id);
    shelfPositions.clear();
  }

  function renderShelves(rows) {
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const focusedShelf = focused?.closest('.vod-category-shelf')?.id;
    const wanted = new Map(rows.map(row => [row.id, row]));
    for (const [id, shelf] of shelves) {
      const row = wanted.get(id);
      if (!row || row.entries.length !== shelf.entries.length || row.entries.some((entry, index) =>
        entry.item !== shelf.entries[index].item || entry.series !== shelf.entries[index].series)) {
        removeShelf(id);
      }
    }

    rows.forEach((row, index) => {
      const existing = shelves.get(row.id);
      const shelf = existing ?? makeShelf(row.id, row.title, row.entries);
      shelves.set(row.id, shelf);
      const target = list.children[index] ?? null;
      if (target !== shelf.section) list.insertBefore(shelf.section, target);
      if (!existing) shelf.restore();
    });
    if (focused && !focused.isConnected) {
      const replacement = [...(get(focusedShelf)?.querySelectorAll('button') ?? [])].find(button =>
        focused.dataset.vodName && button.dataset.vodName === focused.dataset.vodName
        || focused.dataset.vodSavedId && button.dataset.vodSavedId === focused.dataset.vodSavedId);
      (replacement ?? search).focus({ preventScroll: true });
    }
  }

  function renderCategoryPage() {
    if (!categoryPage) return;
    const entries = shelves.get(categoryPage.id)?.entries ?? [];
    const pages = Math.max(1, Math.ceil(entries.length / categoryPageSize));
    categoryPage.number = Math.min(categoryPage.number, pages);
    const number = categoryPage.number;
    if (categoryPage.renderedEntries === entries && categoryPage.renderedNumber === number) return;

    pageTitle.textContent = categoryPage.title;
    const noun = mode === 'series' ? (entries.length === 1 ? 'série' : 'séries')
      : (entries.length === 1 ? 'filme' : 'filmes');
    const query = search.value.trim();
    get('vod-page-count').textContent = entries.length + ' ' + noun + (query ? ' para “' + query + '”' : '');
    get('vod-pagination').hidden = pages < 2;
    get('vod-page-number').textContent = 'Página ' + number + ' de ' + pages;
    previousPage.disabled = number === 1;
    nextPage.disabled = number === pages;
    const start = (number - 1) * categoryPageSize;
    pageItems.replaceChildren(...entries.slice(start, start + categoryPageSize)
      .map(({ item, series }) => card(item, null, series)));
    categoryPage.renderedEntries = entries;
    categoryPage.renderedNumber = number;
  }

  function changeCategoryPage(direction, button) {
    if (!categoryPage || button.disabled) return;
    categoryPage.number += direction;
    renderCategoryPage();
    if (button.disabled) (direction > 0 ? previousPage : nextPage).focus({ preventScroll: true });
    pageView.scrollIntoView({ block: 'start' });
  }

  function closeCategoryPage(restoreFocus = false) {
    if (!categoryPage) return;
    const { id, scroll } = categoryPage;
    categoryPage = null;
    pageView.hidden = true;
    pageItems.replaceChildren();
    shelfView.hidden = false;
    if (restoreFocus) {
      filters.hidden = false;
      window.scrollTo(0, scroll);
      const button = shelves.get(id)?.section.querySelector('.vod-view-all');
      (button ?? get('vod-title')).focus({ preventScroll: true });
    }
  }

  const resolvedItem = item => titleIndex.get(item.name) ?? item;

  function matchesMode(item) {
    return Boolean(seriesId(resolvedItem(item))) === (mode === 'series');
  }

  function updateSeriesStatus() {
    seriesStatus.textContent = mode !== 'series' ? '' : lookupMessage ||
      (discovery ? 'Verificando séries no catálogo do demo…' : '');
  }

  function registerSeries(data, seed) {
    const episodes = readRemoteEpisodes(data, seed);
    if (!episodes.length) return;
    const id = seriesId(episodes[0]);
    if (!id) return;

    const existing = seriesIndex.get(id) ?? [];
    const combined = uniqueTitles([...existing, ...episodes]);
    for (const episode of combined) titleIndex.set(episode.name, episode);
    const ordered = indexSeries(combined).get(id);
    seriesIndex.set(id, ordered);
    if (!ordered.some(episode => episode.name === seed.name)) titleIndex.set(seed.name, ordered[0]);
    seriesReferences.set(id, seed.name);
  }

  async function verifyCandidates(candidates, signal) {
    const queue = uniqueTitles(candidates.filter(item => clean(item?.name)));
    let offset = 0;
    async function worker() {
      while (!signal.aborted && offset < queue.length) {
        const seed = queue[offset++];
        if (seriesId(resolvedItem(seed)) || checkedNames.has(seed.name) || inFlight.has(seed.name)) continue;
        inFlight.add(seed.name);
        try {
          const payload = await api.series(seed.name, signal);
          if (signal.aborted) return;
          registerSeries(payload, seed);
          checkedNames.add(seed.name);
        } catch {
          // A ficha sem resposta não é suficiente para classificar o título.
        } finally {
          inFlight.delete(seed.name);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  }

  function refreshLibrary() {
    if (panel.hidden || !sections) return;
    migrateSavedEpisodes();
    if (details.hidden) {
      renderCategories();
      renderTitles();
      renderHistory();
      renderMyList();
    }
  }

  async function discoverSeries() {
    if (discovery || !sections) return;
    const candidates = new Map();
    for (const item of allTitles) {
      if (!episodeMarker.test(item.name) || seriesId(resolvedItem(item))) continue;
      const key = normalize(titleOf(item));
      if (!candidates.has(key) || (checkedNames.has(candidates.get(key).name) && !checkedNames.has(item.name))) {
        candidates.set(key, item);
      }
    }
    const references = [...seriesHints].filter(([id]) => !seriesIndex.has(id))
      .map(([, name]) => resolvedItem({ name }));
    const queue = [...references, ...candidates.values()].filter(item => !checkedNames.has(item.name));
    if (!queue.length) return;

    const request = new AbortController();
    discovery = request;
    updateSeriesStatus();
    await verifyCandidates(queue, request.signal);
    if (discovery !== request) return;
    discovery = null;
    refreshLibrary();
    updateSeriesStatus();
  }

  function cancelLookup() {
    clearTimeout(lookupTimer);
    lookup?.abort();
    lookup = null;
    lookupMessage = '';
    updateSeriesStatus();
  }

  function scheduleSearch() {
    cancelLookup();
    const query = search.value.trim();
    if (mode !== 'series' || category.value || query.length < 3) return;
    lookupTimer = setTimeout(async () => {
      const request = new AbortController();
      lookup = request;
      lookupMessage = 'Buscando séries no demo…';
      updateSeriesStatus();
      try {
        const data = await api.search(query, request.signal);
        const matches = Array.isArray(data?.vods) ? data.vods.filter(item => clean(item?.name)) : [];
        const preferred = matches.filter(item => episodeMarker.test(item.name));
        const remaining = matches.filter(item => !episodeMarker.test(item.name));
        await verifyCandidates([...preferred, ...remaining].slice(0, 15), request.signal);
        if (lookup === request) refreshLibrary();
      } catch {
        if (!request.signal.aborted) lookupMessage = 'A busca do demo está indisponível.';
      } finally {
        if (lookup === request) {
          lookup = null;
          if (lookupMessage === 'Buscando séries no demo…') lookupMessage = '';
          updateSeriesStatus();
        }
      }
    }, 350);
  }

  const categoryTitle = title => /^continuar assistindo$/i.test(title) ? 'Continuar assistindo no demo' : title;

  function renderCategories() {
    category.replaceChildren(new Option('Todas as categorias', ''));
    for (const [index, section] of sections.entries()) {
      if (!section.items.some(matchesMode)) continue;
      category.add(new Option(categoryTitle(section.title), String(index)));
    }
    get('vod-category-field').hidden = category.length < 2;
    get('vod-search-field').hidden = mode === 'films' && !allTitles.some(matchesMode);
    const remembered = savedCategories[mode];
    category.value = [...category.options].some(option => option.value === remembered) ? remembered : '';
  }

  function renderTitles() {
    if (!sections) return;
    const query = normalize(search.value.trim());
    const scope = mode + '|' + query;
    if (shelfScope !== scope) {
      clearShelves();
      shelfScope = scope;
    }

    const classified = new Map();
    function groupEntries(items) {
      const entries = new Set();
      for (const source of items) {
        const item = resolvedItem(source);
        const id = seriesId(item);
        if (Boolean(id) !== (mode === 'series')) continue;
        const key = id || item.name;
        if (!classified.has(key)) {
          const episodes = id ? seriesIndex.get(id) ?? [item] : [item];
          const matches = !query || episodes.some(episode =>
            normalize(titleOf(episode) + ' ' + clean(episode.multimediaTitle)).includes(query));
          classified.set(key, matches ? { item: episodes[0], series: id ? episodes.length : 0 } : null);
        }
        const entry = classified.get(key);
        if (entry) entries.add(entry);
      }
      return [...entries];
    }

    const rows = sections.flatMap((section, index) => {
      const id = String(index);
      if (category.value && category.value !== id) return [];
      const entries = groupEntries(section.items);
      return entries.length ? [{ id, title: categoryTitle(section.title), entries }] : [];
    });
    const shown = new Set(rows.flatMap(row => row.entries));
    if (mode === 'series' && !category.value) {
      const additional = groupEntries([...seriesIndex.values()].map(episodes => episodes[0]))
        .filter(entry => !shown.has(entry));
      if (additional.length) rows.push({ id: 'series', title: query ? 'Mais séries encontradas' : 'Mais séries', entries: additional });
      for (const entry of additional) shown.add(entry);
    }
    const count = shown.size;
    const noun = mode === 'series' ? 'série' : 'filme';
    get('vod-count').textContent = count ? count + ' ' + noun + (count === 1 ? '' : 's')
      : mode === 'series' && !seriesIndex.size
        ? (discovery || lookup ? '' : 'Nenhuma série confirmada. Busque pelo nome da série.')
      : 'Nenhum resultado para os filtros selecionados.';
    renderShelves(rows);
    renderCategoryPage();
  }

  function selectMode(next) {
    mode = next;
    for (const button of types.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.vodType === mode));
    }
    renderCategories();
    renderTitles();
    scheduleSearch();
  }

  async function loadCatalog() {
    catalogRequest?.abort();
    const request = new AbortController();
    catalogRequest = request;
    status.textContent = 'Carregando catálogo…';
    retry.hidden = true;
    try {
      const result = readSections(await api.catalog(request.signal));
      if (request.signal.aborted) return;
      sections = result.length ? result : null;
      if (!sections) {
        status.textContent = 'Nenhum título disponível para esta conta no demo.';
        retry.hidden = false;
        return;
      }
      allTitles = uniqueTitles(sections.flatMap(section => section.items));
      titleIndex = new Map(allTitles.map(item => [item.name, item]));
      seriesIndex = indexSeries(allTitles);
      migrateSavedEpisodes();
      status.textContent = '';
      filters.hidden = !details.hidden;
      selectMode(mode);
      renderHistory();
      renderMyList();
      void discoverSeries();
    } catch (error) {
      if (request.signal.aborted) return;
      status.textContent = 'Não foi possível carregar o catálogo. ' + error.message;
      retry.hidden = false;
    }
  }

  async function findTitles(query, kind, signal) {
    const catalogItems = allTitles.length ? allTitles : readSections(await api.catalog(signal)).flatMap(section => section.items);
    const key = searchText(query);
    const titleMatches = item => searchText(savedName(item) + ' ' + titleOf(item)).includes(key);
    let candidates = uniqueTitles(catalogItems.map(resolvedItem).filter(titleMatches));
    if (!candidates.length && key.length >= 3) {
      const remote = await api.search(query, signal);
      candidates = uniqueTitles((Array.isArray(remote?.vods) ? remote.vods : [])
        .filter(item => clean(item?.name)));
    }
    if (signal.aborted) return [];
    if (kind !== 'films') {
      const episodes = candidates.filter(item => !seriesId(item) && episodeMarker.test(item.name)).slice(0, 6);
      if (episodes.length) await verifyCandidates(episodes, signal);
    }
    if (signal.aborted) return [];

    const groups = new Map();
    for (const candidate of candidates.map(resolvedItem)) {
      const id = seriesId(candidate);
      if ((!id && kind === 'series') || (id && kind === 'films')) continue;
      const item = id ? seriesIndex.get(id)?.[0] ?? candidate : candidate;
      const title = savedName(item);
      groups.set(savedId(item), { item, title, series: Boolean(id) });
    }
    return [...groups.values()]
      .sort((first, second) => Number(searchText(second.title) === key) - Number(searchText(first.title) === key))
      .slice(0, 5);
  }

  function openTitle(item) {
    catalogScroll = window.scrollY;
    selectedButton = null;
    void showDetails(item);
    detailTitle.focus({ preventScroll: true });
    window.scrollTo(0, panel.offsetTop);
  }

  function closeDetails(restoreFocus = false) {
    detailRequest?.abort();
    saveProgress(true);
    playingTitle = '';
    restarting = false;
    if (!screen.hidden) api.stop();
    screen.hidden = true;
    nextBar.hidden = true;
    playlist = '';
    detailItem = null;
    details.hidden = true;
    if (restoreFocus) {
      catalog.hidden = false;
      filters.hidden = Boolean(categoryPage);
      refreshLibrary();
      window.scrollTo(0, catalogScroll);
      const origin = categoryPage ? pageItems : get(selectedButton?.closest('.vod-shelf')?.id) ?? catalog;
      const replacement = [...origin.querySelectorAll('.vod-card')].find(button =>
        button.dataset.vodName === selectedButton?.dataset.vodName
      );
      const focus = selectedButton?.isConnected ? selectedButton : replacement ?? get('vod-title');
      focus.focus({ preventScroll: true });
    }
  }

  function renderEpisodes() {
    const episodes = seasons.get(Number(seasonSelect.value)) ?? [];
    episodeList.replaceChildren(...episodes.map(episode => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'vod-episode-control';
      if (episode === detailItem) button.setAttribute('aria-current', 'true');
      const number = document.createElement('span');
      number.className = 'vod-episode-number';
      number.textContent = Number(episode.episodeNumber) > 0 ? 'E' + Number(episode.episodeNumber) : '';
      const title = document.createElement('span');
      title.className = 'vod-episode-name';
      title.textContent = titleOf(episode);
      const meta = document.createElement('span');
      meta.className = 'vod-episode-meta';
      const minutes = Math.round(Number(episode.videoDuration ?? episode.video_duration) / 60);
      meta.textContent = minutes > 0 ? minutes + ' min' : '';
      button.append(number, title, meta);
      button.addEventListener('click', () => {
        if (episode === detailItem) return;
        void showDetails(episode);
        episodeList.querySelector('[aria-current="true"]')?.focus({ preventScroll: true });
      });
      row.append(button);
      return row;
    }));
  }

  function renderSeries(item) {
    const episodes = seriesIndex.get(seriesId(item));
    episodeSection.hidden = !episodes?.length;
    if (!episodes?.length) {
      episodeTitle.hidden = true;
      episodeList.replaceChildren();
      return;
    }
    seasons = episodesBySeason(episodes);
    seasonSelect.replaceChildren(...Array.from(seasons.keys(), season => new Option(
      season ? 'Temporada ' + season : 'Sem temporada informada',
      String(season), false, season === seasonNumber(item)
    )));
    episodeTitle.hidden = false;
    episodeTitle.textContent = titleOf(item);
    renderEpisodes();
  }

  function followingEpisode(item) {
    if (!item) return null;
    const episodes = seriesIndex.get(seriesId(item)) ?? [];
    const index = episodes.findIndex(episode => episode.name === item.name);
    return index < 0 ? null : episodes[index + 1] ?? null;
  }

  function renderNextEpisode() {
    const next = followingEpisode(detailItem);
    nextBar.hidden = !next;
    nextButton.disabled = false;
    get('vod-next-caption').textContent = next
      ? [episodeOf(next), titleOf(next)].filter(Boolean).join(' · ')
      : '';
  }

  function startPlayback({ fromBeginning = false, focus = true, scroll = true } = {}) {
    if (!playlist || !detailItem) return;
    try {
      saveProgress(true);
      const position = fromBeginning ? 0 : progress.get(detailItem.name)?.position ?? 0;
      playingTitle = '';
      restarting = false;
      screen.hidden = false;
      renderNextEpisode();
      api.play(playlist, position);
      playingTitle = detailItem.name;
      restarting = fromBeginning;
      lastSave = performance.now();
      if (scroll) video.scrollIntoView({ block: 'nearest' });
      if (focus) video.focus({ preventScroll: true });
    } catch (error) {
      playingTitle = '';
      screen.hidden = true;
      detailStatus.textContent = error.message;
    }
  }

  function advanceEpisode(automatic = false) {
    const next = followingEpisode(detailItem);
    if (!next || screen.hidden || nextButton.disabled) return;
    const rect = video.getBoundingClientRect();
    const inView = rect.bottom > 0 && rect.top < window.innerHeight;
    const focus = !automatic || document.activeElement === video;
    nextButton.disabled = true;
    void showDetails(next, null, { focus, scroll: !automatic || inView });
  }

  async function showDetails(item, button, nextPlayback = null) {
    if (button) {
      catalogScroll = window.scrollY;
      selectedButton = button;
    }
    closeDetails();
    cancelLookup();
    item = resolvedItem(item);
    detailItem = item;
    setPlayLabel(item);
    bindSaveButton(listToggle, item);
    const isSeries = Boolean(seriesId(item));
    renderSeries(item);
    const request = new AbortController();
    detailRequest = request;
    catalog.hidden = true;
    filters.hidden = true;
    details.hidden = false;
    if (nextPlayback) {
      screen.hidden = false;
      playbackStatus.textContent = 'Carregando próximo episódio…';
    }
    detailTitle.textContent = isSeries ? savedName(item) : titleOf(item);
    if (button) detailTitle.focus({ preventScroll: true });
    poster(get('vod-poster'), item);
    get('vod-meta').textContent = episodeOf(item);
    get('vod-synopsis').textContent = '';
    playButton.hidden = true;
    detailStatus.textContent = 'Carregando detalhes…';
    if (button) window.scrollTo(0, panel.offsetTop);
    try {
      const response = await api.details(item.name, request.signal);
      if (request.signal.aborted) return;
      const result = accountEpisode(response, item);
      const info = result?.metadata ?? {};
      const genres = Array.isArray(info.genres) ? info.genres.map(genre => clean(genre?.name)).filter(Boolean) : [];
      const minutes = Math.round(Number(result?.video_duration ?? item.videoDuration) / 60);
      if (isSeries) episodeTitle.textContent = clean(info.portugueseTitleEpisode) || titleOf(item);
      else detailTitle.textContent = clean(info.portugueseTitle) || titleOf(item);
      get('vod-meta').textContent = [clean(info.year), ...genres, episodeOf(item), minutes > 0 ? minutes + ' min' : ''].filter(Boolean).join(' · ');
      get('vod-synopsis').textContent = clean(info.synopsis) || clean(info.synopsisSummary);
      if (item.selling === true || result?.selling === true) {
        detailStatus.textContent = 'Este título exige aluguel. O player local não faz compras.';
      } else if (clean(result?.playlist) && String(result.available).toLowerCase() !== 'false') {
        playlist = result.playlist;
        playButton.hidden = false;
        setPlayLabel(item);
        detailStatus.textContent = '';
        if (nextPlayback) startPlayback(nextPlayback);
      } else {
        detailStatus.textContent = 'O demo não disponibilizou a reprodução deste título.';
      }
    } catch (error) {
      if (request.signal.aborted) return;
      detailStatus.textContent = 'Não foi possível carregar os detalhes. ' + error.message;
    }
    if (nextPlayback && !playlist && !request.signal.aborted) {
      screen.hidden = true;
      if (nextPlayback.scroll) detailStatus.scrollIntoView({ block: 'nearest' });
    }
  }

  function open(enabled) {
    panel.hidden = false;
    catalog.hidden = false;
    retry.hidden = true;
    get('vod-title').focus({ preventScroll: true });
    if (!enabled) {
      status.textContent = 'Streaming não está habilitado para esta conta do demo.';
      return;
    }
    if (sections) {
      filters.hidden = false;
      refreshLibrary();
      void discoverSeries();
      return;
    }
    return loadCatalog();
  }

  function close() {
    catalogRequest?.abort();
    discovery?.abort();
    discovery = null;
    cancelLookup();
    closeDetails();
    closeCategoryPage();
    filters.hidden = true;
    panel.hidden = true;
  }

  function reset() {
    close();
    sections = null;
    allTitles = [];
    titleIndex.clear();
    seriesIndex.clear();
    seriesReferences.clear();
    checkedNames.clear();
    inFlight.clear();
    seasons.clear();
    savedCategories.films = savedCategories.series = '';
    mode = 'films';
    myListItems.replaceChildren();
    myList.hidden = true;
    get('vod-list-status').textContent = '';
    historyList.replaceChildren();
    history.hidden = true;
    setAccount('');
    shelfScope = '';
    selectedButton = null;
    search.value = '';
    status.textContent = '';
    get('vod-count').textContent = '';
    clearShelves();
    category.replaceChildren();
  }

  types.addEventListener('click', event => {
    const type = event.target.closest('[data-vod-type]')?.dataset.vodType;
    if (type && type !== mode && sections) selectMode(type);
  });
  category.addEventListener('change', () => {
    savedCategories[mode] = category.value;
    renderTitles();
    scheduleSearch();
  });
  search.addEventListener('input', () => {
    renderTitles();
    scheduleSearch();
  });
  retry.addEventListener('click', loadCatalog);
  get('vod-category-back').addEventListener('click', () => closeCategoryPage(true));
  previousPage.addEventListener('click', () => changeCategoryPage(-1, previousPage));
  nextPage.addEventListener('click', () => changeCategoryPage(1, nextPage));
  get('vod-back').addEventListener('click', () => closeDetails(true));
  listToggle.addEventListener('click', () => {
    if (detailItem) toggleSaved(detailItem, listToggle);
  });
  seasonSelect.addEventListener('change', renderEpisodes);
  video.addEventListener('timeupdate', () => saveProgress());
  video.addEventListener('pause', () => saveProgress(true));
  video.addEventListener('seeked', () => saveProgress(true));
  video.addEventListener('playing', () => {
    if (!restarting || !playingTitle || video.paused || video.readyState < 2) return;
    restarting = false;
    progress.delete(playingTitle);
    persistProgress();
    setPlayLabel(detailItem);
  });
  video.addEventListener('ended', () => {
    if (!playingTitle || playingTitle !== detailItem?.name || !video.ended) return;
    progress.delete(playingTitle);
    playingTitle = '';
    persistProgress();
    setPlayLabel(detailItem);
    if (followingEpisode(detailItem)) {
      advanceEpisode(true);
    } else if (seriesId(detailItem)) {
      playbackStatus.textContent = 'Você chegou ao último episódio disponível.';
    }
  });
  window.addEventListener('pagehide', () => saveProgress(true));

  playButton.addEventListener('click', () => startPlayback());
  restartButton.addEventListener('click', () => startPlayback({ fromBeginning: true }));
  nextButton.addEventListener('click', () => advanceEpisode());

  return { open, close, reset, setAccount, findTitles, openTitle };
}
