import { showChannel, stopGuide, readPrograms, guideLifetime } from './guide.js';
import { createTimeline } from './timeline.js?v=2';
import { createVod } from './vod.js?v=4';
import { createPlayback, createPlaybackPreferences } from './playback.js?v=3';
import { createAssistant } from './assistant.js?v=4';

const demoOrigin = 'https://demo.cdn.tv.br';
const get = (id) => document.getElementById(id);
const form = get('login-form');
const video = get('video');
const search = get('search');
let sessionToken = '';
let catalog = [];
let selected = null;
let matching = [];
let playing = false;
let renewalToken = '';
let vodAccount = null;
let favoriteKey = '';
let favoriteIds = new Set();
let drawerFilterKey = '';

const rail = get('channels');
const playbackPreferences = createPlaybackPreferences();
const livePlayback = createPlayback(video, get('player-status'), {
  live: true, preferences: playbackPreferences, openChannels: openChannelDrawer,
});
const vodPlayback = createPlayback(get('vod-video'), get('vod-playback-status'), { preferences: playbackPreferences });
const favoritesRail = get('favorite-channels');
const favoritesSection = get('favorites-section');
const category = get('category');
const passwordField = get('password');
const channelDrawer = get('channel-drawer');
const drawerCategory = get('channel-drawer-category');
const drawerGroups = get('channel-drawer-groups');
const drawerSearch = get('channel-drawer-search');
const drawerList = get('channel-drawer-list');
const drawerFavorites = 'favorites';
const drawerGroupPrefix = 'category:';
const guideCache = new Map();
let guideSession = new AbortController();
let catalogSearch = '';
let previousScroll = 0;
const timeline = createTimeline({
  fetchGuide,
  favoriteButton,
  isFavorite,
  logoUrl: path => demoUrl(path).href,
  tune(channel) {
    closeTimeline();
    closeVod();
    if (!playing || selected !== channel) play(channel);
    video.focus({ preventScroll: true });
  },
});

function loadFavorites(username) {
  favoriteKey = 'cdntv-demo:favorites:' + encodeURIComponent(username);
  favoriteIds = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(favoriteKey));
    if (Array.isArray(saved)) {
      favoriteIds = new Set(saved.filter(id => typeof id === 'string'));
    }
  } catch {
    // Um armazenamento indisponível ou corrompido não impede o acesso ao player.
  }
}

function isFavorite(channel) {
  return favoriteIds.has(String(channel.uid));
}

function showFavoriteState(button, channel) {
  const saved = isFavorite(channel);
  button.setAttribute('aria-pressed', String(saved));
  button.title = saved ? 'Remover dos favoritos' : 'Adicionar aos favoritos';
  button.firstElementChild.textContent = saved ? '★' : '☆';
}

function favoriteButton(channel) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'favorite-toggle';
  button.dataset.favoriteUid = String(channel.uid);
  button.setAttribute('aria-label', 'Favoritar ' + channel.name);
  const star = document.createElement('span');
  star.setAttribute('aria-hidden', 'true');
  button.append(star);
  showFavoriteState(button, channel);
  button.addEventListener('click', () => {
    const id = String(channel.uid);
    if (favoriteIds.has(id)) favoriteIds.delete(id);
    else favoriteIds.add(id);
    try {
      localStorage.setItem(favoriteKey, JSON.stringify([...favoriteIds]));
      get('favorite-status').textContent = '';
    } catch {
      get('favorite-status').textContent = 'Os favoritos só ficarão salvos enquanto esta sessão estiver aberta.';
    }
    for (const control of document.querySelectorAll('[data-favorite-uid]')) {
      if (control.dataset.favoriteUid === id) showFavoriteState(control, channel);
    }
    renderFavorites();
    timeline.refreshFavorites();
    removeDrawerFavorite(button);
  });
  return button;
}

const vod = createVod({
  catalog(signal) {
    const url = demoUrl('/vod/categories/' + encodeURIComponent(vodAccount) + '/1');
    url.searchParams.set('t', sessionToken);
    return demoJson(url, { signal });
  },
  series(name, signal) {
    return demoJson(demoUrl('/app/metadata/' + encodeURIComponent(name)), { signal });
  },
  search(query, signal) {
    const url = demoUrl('/app/search/' + encodeURIComponent(query));
    url.searchParams.set('t', sessionToken);
    return demoJson(url, { signal });
  },
  details(name, signal) {
    return demoJson(demoUrl('/app/metadata/' + encodeURIComponent(vodAccount) + '/1/' + encodeURIComponent(name)), { signal });
  },
  imageUrl(name) {
    return demoUrl('/images/' + encodeURIComponent(name) + '_poster.jpg').href;
  },
  play(source, startPosition) {
    const url = demoUrl(source);
    if (!url.pathname.endsWith('.m3u8')) throw new Error('O demo não informou uma playlist HLS.');
    url.searchParams.set('t', sessionToken);
    const authorizedUrl = href => {
      const request = new URL(href, url);
      if (request.origin === demoOrigin && request.pathname.startsWith('/media/v/')) {
        for (const key of ['vod', 't']) {
          if (url.searchParams.has(key)) request.searchParams.set(key, url.searchParams.get(key));
        }
      }
      return request.href;
    };
    vodPlayback.start(url, authorizedUrl, startPosition);
  },
  stop: vodPlayback.stop,
});

const assistant = createAssistant({
  channels: () => catalog,
  selected: () => selected,
  guide: fetchGuide,
  programDetails(channel, program) {
    openTimeline();
    timeline.showDetails(channel, program);
  },
  hasStreaming: () => Boolean(vodAccount),
  findTitles: vod.findTitles,
  watch(channel) {
    closeVod();
    closeTimeline();
    if (!playing || selected !== channel) play(channel);
    video.focus({ preventScroll: true });
  },
  async openTitle(item) {
    const token = sessionToken;
    await openVod();
    if (token === sessionToken && !get('vod').hidden) vod.openTitle(item);
  },
  pages: { home, channels: openChannelDrawer, streaming: openVod, guide: openTimeline },
});

function demoUrl(path) {
  const url = new URL(path, demoOrigin);
  if (url.origin !== demoOrigin || url.username || url.password) {
    throw new Error('O demo retornou um endereço fora do domínio esperado.');
  }
  return url;
}

async function demoJson(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('O navegador não conseguiu acessar o demo. Confira a conexão e a permissão de acesso para o endereço local.');
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error('O demo recusou as credenciais ou a sessão expirou.');
  }
  if (response.status === 429 && url.pathname === '/auth') {
    throw new Error('O demo atingiu o limite de sessões. Tente entrar mais tarde.');
  }
  if (!response.ok) {
    throw new Error('O demo respondeu com HTTP ' + response.status + '.');
  }
  if (response.status === 204 || options.method === 'PUT') return null;
  return response.json();
}

function readCatalog(categories) {
  if (!Array.isArray(categories)) throw new Error('Formato de catálogo inesperado.');
  const unique = new Map();
  const groups = new Set();

  for (const group of categories) {
    for (const channel of group.channels ?? []) {
      if (!channel.uid || !channel.name || !channel.hls || channel.aonly || channel.live === false) continue;
      try {
        const source = demoUrl(channel.hls);
        if (!source.pathname.endsWith('.m3u8')) continue;
        if (!unique.has(channel.uid)) unique.set(channel.uid, { ...channel, groups: new Set() });
        if (group.name && group.name !== 'Todos') {
          unique.get(channel.uid).groups.add(group.name);
          groups.add(group.name);
        }
      } catch {
        continue;
      }
    }
  }

  category.replaceChildren(new Option('Todas as categorias', ''));
  for (const group of groups) category.add(new Option(group, group));
  get('category-control').hidden = !groups.size;
  get('tv-category').replaceChildren(...Array.from(category.options, option => option.cloneNode(true)));
  get('tv-category-control').hidden = !groups.size;
  setDrawerCategories(groups);
  return [...unique.values()].sort((first, second) =>
    (first.number ?? Infinity) - (second.number ?? Infinity) ||
    first.name.localeCompare(second.name, 'pt-BR')
  );
}

// A grade do canal e a grade geral compartilham a mesma consulta por sessão.
async function fetchGuide(channel) {
  const cached = guideCache.get(channel.uid);
  if (cached && cached.expires > Date.now()) return cached.task;
  const url = demoUrl(channel.guide);
  // A presença do parâmetro "now" limita a resposta do demo a dois programas.
  url.searchParams.delete('now');
  url.searchParams.set('t', sessionToken);
  const entry = { expires: Infinity };
  entry.task = demoJson(url, { signal: guideSession.signal }).then(readPrograms).then(programs => {
    entry.expires = Date.now() + guideLifetime(programs);
    return programs;
  }).catch(error => {
    if (guideCache.get(channel.uid) === entry) guideCache.delete(channel.uid);
    throw error;
  });
  guideCache.set(channel.uid, entry);
  return entry.task;
}

function setDrawerCategories(groups) {
  const filters = [
    ['', 'Todos'],
    [drawerFavorites, 'Favoritos'],
    ...Array.from(groups, group => [drawerGroupPrefix + group, group]),
  ];
  drawerCategory.replaceChildren();
  drawerGroups.replaceChildren();
  for (const [value, label] of filters) {
    drawerCategory.add(new Option(label, value));
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.dataset.filter = value;
    button.addEventListener('click', () => selectDrawerFilter(value));
    drawerGroups.append(button);
  }
}

function loadDrawerFilter(account) {
  drawerFilterKey = 'cdntv-demo:drawer-filter:' + encodeURIComponent(account);
  try {
    const saved = localStorage.getItem(drawerFilterKey);
    drawerCategory.value = [...drawerCategory.options].some(option => option.value === saved) ? saved : '';
  } catch {
    drawerCategory.value = '';
  }
}

function selectDrawerFilter(value) {
  drawerCategory.value = value;
  try {
    if (drawerFilterKey) localStorage.setItem(drawerFilterKey, value);
  } catch {
    // O filtro continua selecionado durante esta sessão.
  }
  renderDrawer();
}

function drawerChannel(channel) {
  const row = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'drawer-channel';
  if (channel === selected && playing) button.setAttribute('aria-current', 'true');

  const number = document.createElement('span');
  number.className = 'drawer-channel-number';
  number.textContent = channel.number ?? '';
  const logo = document.createElement('span');
  logo.className = 'drawer-channel-logo';
  logo.textContent = channel.name.slice(0, 2).toUpperCase();
  if (channel.logo) {
    try {
      const img = new Image();
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => img.remove());
      img.src = demoUrl(channel.logo).href;
      logo.append(img);
    } catch {
      // O canal continua disponível pelo nome se o logo não estiver no domínio do demo.
    }
  }

  const name = document.createElement('span');
  name.className = 'drawer-channel-name';
  name.textContent = channel.name;
  const marker = document.createElement('span');
  marker.className = 'drawer-channel-marker';
  marker.setAttribute('aria-hidden', 'true');
  button.append(number, logo, name, marker);
  button.addEventListener('click', () => {
    channelDrawer.close();
    closeTimeline();
    closeVod();
    if (!playing || channel !== selected || livePlayback.failed) play(channel);
    video.focus({ preventScroll: true });
  });
  row.append(button, favoriteButton(channel));
  return row;
}

function updateDrawerCount(count) {
  const onlyFavorites = drawerCategory.value === drawerFavorites;
  const status = get('channel-drawer-count');
  if (count) {
    status.textContent = onlyFavorites
      ? (count === 1 ? '1 canal favorito' : count + ' canais favoritos')
      : (count === 1 ? '1 canal' : count + ' canais');
  } else if (onlyFavorites) {
    status.textContent = catalog.some(isFavorite)
      ? 'Nenhum favorito corresponde à busca.'
      : 'Você ainda não tem canais favoritos. Volte a Todos e marque a estrela de um canal.';
  } else {
    status.textContent = 'Nenhum canal encontrado.';
  }
}

function removeDrawerFavorite(button) {
  if (drawerCategory.value !== drawerFavorites || !drawerList.contains(button)) return;
  const row = button.closest('li');
  const adjacent = row.nextElementSibling ?? row.previousElementSibling;
  row.remove();
  updateDrawerCount(drawerList.children.length);
  const fallback = drawerCategory.getClientRects().length ? drawerCategory
    : drawerGroups.querySelector('[aria-pressed="true"]');
  (adjacent?.querySelector('.favorite-toggle') ?? fallback).focus({ preventScroll: true });
}

function renderDrawer() {
  const filter = drawerCategory.value;
  const onlyFavorites = filter === drawerFavorites;
  const group = filter.startsWith(drawerGroupPrefix) ? filter.slice(drawerGroupPrefix.length) : '';
  const channels = catalog.filter(channel =>
    (onlyFavorites ? isFavorite(channel) : !group || channel.groups.has(group)) &&
    matchesChannel(channel, drawerSearch.value)
  );
  for (const button of drawerGroups.children) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }
  updateDrawerCount(channels.length);
  drawerList.replaceChildren(...channels.map(drawerChannel));
  drawerList.scrollTop = 0;
}

function openChannelDrawer() {
  if (!catalog.length || channelDrawer.open) return;
  drawerSearch.value = '';
  renderDrawer();
  channelDrawer.showModal();
  drawerList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
}

function matchesChannel(channel, input) {
  const normalize = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR');
  const query = normalize(input.trim());
  return normalize(channel.name).includes(query) || String(channel.number ?? '').includes(query);
}

function channelNumber(channel) {
  return channel.number == null ? '' : 'Canal ' + channel.number;
}

function channelArtwork(channel, button) {
  const options = [channel.poster, channel.logo].filter(Boolean);
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  button.append(image);

  function nextImage() {
    const path = options.shift();
    if (!path) {
      image.remove();
      return;
    }
    try {
      image.className = path === channel.poster ? 'channel-art' : 'channel-logo';
      image.src = demoUrl(path).href;
    } catch {
      nextImage();
    }
  }

  image.addEventListener('error', nextImage);
  nextImage();
}

function connectRail(list, previous, next, controls) {
  function update() {
    previous.disabled = list.scrollLeft <= 1;
    next.disabled = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
    if (controls) controls.hidden = list.scrollWidth - list.clientWidth <= 1;
  }

  list.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(list);
  previous.addEventListener('click', () => list.scrollBy({ left: -list.clientWidth }));
  next.addEventListener('click', () => list.scrollBy({ left: list.clientWidth }));
  return update;
}

function highlightChannel() {
  for (const button of document.querySelectorAll('.channel-rail .channel')) {
    button.setAttribute('aria-pressed', String(button.dataset.uid === String(selected?.uid)));
  }
}

function selectChannel(channel) {
  if (channel === selected) return;
  selected = channel;
  showChannel(channel, fetchGuide);
  highlightChannel();
  get('featured-number').textContent = [channel.name, channelNumber(channel)].filter(Boolean).join('  ·  ');
  get('channel-title').textContent = channel.name;
  get('channel-number').textContent = channelNumber(channel);

  const poster = get('poster');
  poster.hidden = true;
  if (channel.poster) {
    try {
      poster.src = demoUrl(channel.poster).href;
    } catch {
      poster.removeAttribute('src');
    }
  } else {
    poster.removeAttribute('src');
  }
}

get('poster').addEventListener('load', () => { get('poster').hidden = false; });
get('poster').addEventListener('error', () => { get('poster').hidden = true; });

function featureAtOffset(offset) {
  if (!matching.length) return;
  const index = matching.indexOf(selected);
  const next = index < 0 ? 0 : (index + offset + matching.length) % matching.length;
  selectChannel(matching[next]);
  const card = rail.children[next];
  const visible = card.getBoundingClientRect();
  if (visible.left < 0 || visible.right > rail.clientWidth) {
    rail.scrollLeft = card.offsetLeft - rail.firstElementChild.offsetLeft;
  }
}

function renderChannels() {
  matching = catalog.filter(channel =>
    (!category.value || channel.groups.has(category.value)) && matchesChannel(channel, search.value)
  );
  get('catalog-status').textContent = matching.length ? '' : 'Nenhum canal encontrado.';
  get('browse').hidden = matching.length < 2;
  rail.replaceChildren(...matching.map(channelCard));
  rail.scrollLeft = 0;
  updateRailControls();
}

function channelCard(channel) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'channel';
  button.dataset.uid = channel.uid;
  button.setAttribute('aria-pressed', String(channel === selected));
  channelArtwork(channel, button);
  const name = document.createElement('span');
  name.className = 'channel-name';
  name.textContent = channel.name;
  const number = document.createElement('small');
  number.textContent = channelNumber(channel);
  button.append(name, number);
  button.addEventListener('click', () => play(channel));
  item.append(button, favoriteButton(channel));
  return item;
}

function renderFavorites() {
  const focused = document.activeElement;
  const moveFocus = favoritesRail.contains(focused);
  const index = moveFocus ? Array.from(favoritesRail.children).indexOf(focused.closest('li')) : -1;
  const offset = favoritesRail.scrollLeft;
  const favorites = catalog.filter(isFavorite);
  favoritesSection.hidden = favorites.length === 0;
  favoritesRail.replaceChildren(...favorites.map(channelCard));
  favoritesRail.scrollLeft = offset;
  updateFavoritesControls();
  if (moveFocus) {
    const nearest = favoritesRail.children[Math.min(index, favorites.length - 1)]?.querySelector('.favorite-toggle');
    const catalogStar = Array.from(rail.querySelectorAll('.favorite-toggle'))
      .find(button => button.dataset.favoriteUid === focused.dataset.favoriteUid);
    (nearest ?? catalogStar ?? get('catalog-title')).focus();
  }
}

function play(channel) {
  const url = demoUrl(channel.hls);
  url.searchParams.set('t', sessionToken);
  selectChannel(channel);
  playing = true;
  get('feature').hidden = true;
  get('screen').hidden = false;
  get('watch').classList.add('playing');
  window.scrollTo(0, 0);
  livePlayback.start(url);
}

function openVod() {
  if (!get('vod').hidden) return;
  home();
  get('watch').hidden = true;
  get('home-button').removeAttribute('aria-current');
  get('nav-vod').setAttribute('aria-current', 'page');
  return vod.open(Boolean(vodAccount));
}

function closeVod() {
  if (get('vod').hidden) return;
  vod.close();
  get('watch').hidden = false;
  get('nav-vod').removeAttribute('aria-current');
  get('home-button').setAttribute('aria-current', 'page');
}

function openTimeline() {
  if (!selected || !get('tv-guide').hidden) return;
  closeVod();
  previousScroll = window.scrollY;
  catalogSearch = search.value;
  search.value = '';
  get('watch').hidden = true;
  get('home-button').removeAttribute('aria-current');
  get('nav-guide').setAttribute('aria-current', 'page');
  timeline.open(catalog, selected);
  get('tv-back').focus({ preventScroll: true });
}

function closeTimeline() {
  if (get('tv-guide').hidden) return;
  timeline.close();
  search.value = catalogSearch;
  get('watch').hidden = false;
  get('nav-guide').removeAttribute('aria-current');
  get('home-button').setAttribute('aria-current', 'page');
  get('nav-guide').focus({ preventScroll: true });
  window.scrollTo(0, previousScroll);
}

function home() {
  closeVod();
  closeTimeline();
  if (playing) livePlayback.stop();
  playing = false;
  get('watch').classList.remove('playing');
  get('screen').hidden = true;
  get('feature').hidden = false;
  window.scrollTo(0, 0);
}

function hidePassword() {
  passwordField.type = 'password';
  get('show-password').setAttribute('aria-label', 'Mostrar senha');
  get('show-password').firstElementChild.textContent = '\uea9a';
}

get('show-password').addEventListener('click', () => {
  if (passwordField.type === 'password') {
    passwordField.type = 'text';
    get('show-password').setAttribute('aria-label', 'Ocultar senha');
    get('show-password').firstElementChild.textContent = '\uecf0';
  } else {
    hidePassword();
  }
});

async function endDemoSession() {
  const token = sessionToken;
  const rtoken = renewalToken;
  sessionToken = '';
  renewalToken = '';
  if (!token || !rtoken) return;
  try {
    await demoJson(demoUrl('/auth'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, rtoken }),
    });
  } catch {
    get('login-status').textContent = 'Você saiu do player local. O demo não confirmou o fim da sessão.';
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = get('submit');
  if (submit.disabled) return;
  submit.disabled = true;
  get('login-status').textContent = 'Carregando seus canais…';
  const username = get('username').value.trim();
  const password = passwordField.value;
  passwordField.value = '';
  hidePassword();
  try {
    const login = await demoJson(demoUrl('/auth'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (typeof login.token !== 'string' || !login.token) {
      throw new Error('Confira o usuário e a senha.');
    }
    sessionToken = login.token;
    renewalToken = login.rtoken;
    vodAccount = login.svod === true && typeof login.email === 'string' && login.email.trim() ? login.email.trim() : null;
    const categoriesUrl = demoUrl('/categories');
    categoriesUrl.searchParams.set('t', sessionToken);
    catalog = readCatalog(await demoJson(categoriesUrl));
    if (!catalog.length) throw new Error('Nenhum canal ao vivo disponível para esta conta.');
    const account = login.username || username;
    playbackPreferences.setAccount(account);
    loadFavorites(account);
    loadDrawerFilter(account);
    vod.setAccount(vodAccount ? account : '');
    get('tv-favorites').setAttribute('aria-pressed', 'false');
    search.value = '';
    get('login-status').textContent = '';
    get('login').hidden = true;
    get('watch').hidden = false;
    get('watch-nav').hidden = false;
    get('user-controls').hidden = false;
    assistant.setAvailable(true);
    document.body.classList.add('signed-in');
    renderChannels();
    renderFavorites();
    selectChannel(catalog[0]);
    get('featured-play').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (error) {
    await endDemoSession();
    get('login-status').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

const updateRailControls = connectRail(rail, get('rail-prev'), get('rail-next'));
const updateFavoritesControls = connectRail(
  favoritesRail, get('favorites-prev'), get('favorites-next'), get('favorites-rail-controls')
);
get('previous-feature').addEventListener('click', () => featureAtOffset(-1));
get('next-feature').addEventListener('click', () => featureAtOffset(1));
get('home-button').addEventListener('click', home);
get('nav-vod').addEventListener('click', openVod);
get('nav-guide').addEventListener('click', openTimeline);
get('nav-channels').addEventListener('click', openChannelDrawer);
get('channel-drawer-close').addEventListener('click', () => channelDrawer.close());
drawerCategory.addEventListener('change', () => selectDrawerFilter(drawerCategory.value));
drawerSearch.addEventListener('input', renderDrawer);
channelDrawer.addEventListener('click', event => {
  if (event.target !== channelDrawer) return;
  const rect = channelDrawer.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom) channelDrawer.close();
});
get('tv-back').addEventListener('click', closeTimeline);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !get('tv-guide').hidden && !get('tv-detail').open && !channelDrawer.open && event.target !== search) {
    closeTimeline();
  }
});
get('brand').addEventListener('click', (event) => {
  event.preventDefault();
  home();
});
get('featured-play').addEventListener('click', () => {
  play(selected);
  video.focus({ preventScroll: true });
});
category.addEventListener('change', () => {
  renderChannels();
  if (!playing && matching.length) selectChannel(matching[0]);
});
search.addEventListener('input', () => {
  if (get('tv-guide').hidden) renderChannels();
  else timeline.filter(search.value);
});
search.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  if (!get('tv-guide').hidden) get('tv-rows').querySelector('.tv-channel')?.focus();
  else if (matching.length) play(matching[0]);
});

get('logout').addEventListener('click', async () => {
  assistant.setAvailable(false);
  home();
  vod.reset();
  playbackPreferences.setAccount('');
  vodAccount = null;
  drawerList.replaceChildren();
  stopGuide();
  guideSession.abort();
  guideSession = new AbortController();
  guideCache.clear();
  selected = null;
  favoriteKey = '';
  favoriteIds.clear();
  drawerFilterKey = '';
  get('favorite-status').textContent = '';
  catalog = [];
  matching = [];
  rail.replaceChildren();
  renderFavorites();
  get('watch').hidden = true;
  get('watch-nav').hidden = true;
  get('user-controls').hidden = true;
  get('login').hidden = false;
  get('poster').removeAttribute('src');
  document.body.classList.remove('signed-in');
  get('username').focus();
  get('submit').disabled = true;
  await endDemoSession();
  get('submit').disabled = false;
});
