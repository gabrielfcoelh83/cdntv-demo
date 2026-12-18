import { clock, dateLabel, dayLabel, midnight, nextDay, programTime, guideLifetime } from './guide.js';

const get = id => document.getElementById(id);
const minute = 60000;
const halfHour = 30 * minute;
const normalize = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function element(tag, className, label) {
  const item = document.createElement(tag);
  item.className = className;
  if (label != null) item.textContent = label;
  return item;
}

// As duas bordas são medidas a partir da meia-noite local, inclusive em dias de 23 ou 25 h.
export function createTimeline({ fetchGuide, logoUrl, tune, favoriteButton, isFavorite }) {
  const panel = get('tv-guide');
  const scroll = get('tv-scroll');
  const axis = get('tv-hours');
  const rows = get('tv-rows');
  const picker = get('tv-day');
  const category = get('tv-category');
  const favorites = get('tv-favorites');
  const favoritesOnly = () => favorites.getAttribute('aria-pressed') === 'true';
  const detail = get('tv-detail');
  const line = element('div', 'tv-line');
  const lineLayer = element('div', 'tv-line-layer');
  lineLayer.setAttribute('aria-hidden', 'true');
  lineLayer.append(line);
  const pointer = element('span', 'tv-clock');
  const days = new Set();
  const stations = new Map();
  const visible = new Set();
  let day, end, today, timer, detailChannel;
  let loading = 0;
  let query = '';
  let previousTimeOffset = 0;
  let axisWidth = 0;
  let jumpToNowOnResults = false;

  const percent = time => (time - day) * 100 / (end - day) + '%';
  const viewWidth = () => scroll.clientWidth - get('tv-count').offsetWidth;

  function showDetails(channel, program) {
    detailChannel = channel;
    get('tv-station').textContent = [channel.name, channel.number != null ? 'Canal ' + channel.number : ''].filter(Boolean).join(' · ');
    get('tv-program').textContent = program.title;
    get('tv-time').textContent = dateLabel.format(program.start) + ' · ' + programTime(program) +
      (midnight(program.start) !== midnight(program.stop) ? ' (' + dateLabel.format(program.stop) + ')' : '');
    get('tv-synopsis').textContent = program.description || '';
    detail.showModal();
  }

  function syncDates() {
    const choices = [...days].sort((a, b) => a - b).map(value => {
      const label = value === today ? 'Hoje, ' + dateLabel.format(value) : dayLabel.format(value);
      return new Option(label, String(value), false, value === day);
    });
    picker.replaceChildren(...choices);
  }

  function drawAxis() {
    const ticks = [];
    for (let time = day; time < end; time += halfHour) {
      const tick = element('span', 'tv-tick', clock.format(time));
      tick.style.left = percent(time);
      ticks.push(tick);
    }
    get('tv-board').style.setProperty('--ticks', String(ticks.length));
    axis.replaceChildren(...ticks, pointer);
    if (axis.offsetWidth) axisWidth = axis.offsetWidth;
  }

  function updateClock(now) {
    pointer.hidden = line.hidden = day !== today;
    if (day !== today) return;
    pointer.textContent = clock.format(now);
    pointer.style.left = line.style.left = percent(now);
    const center = pointer.offsetLeft;
    const radius = pointer.offsetWidth / 2 + 3;
    const ticks = [...axis.querySelectorAll('.tv-tick')];
    const overlaps = ticks.map(label => label.offsetLeft < center + radius &&
      label.offsetLeft + label.offsetWidth > center - radius);
    ticks.forEach((label, index) => { label.style.visibility = overlaps[index] ? 'hidden' : ''; });
  }

  function status(station, message, retry = false) {
    const note = element('div', 'tv-note', message);
    if (retry) {
      const button = element('button', 'tv-retry', 'Tentar novamente');
      button.type = 'button';
      button.onclick = () => {
        station.expires = 0;
        status(station, 'Carregando…');
        loadVisible();
        station.row.querySelector('.tv-channel').focus({ preventScroll: true });
      };
      note.append(button);
    }
    station.track.replaceChildren(note);
    station.slots = [];
  }

  function drawStation(station) {
    if (!station.programs) return;
    const entries = station.programs.filter(p => p.start < end && p.stop > day);
    if (!entries.length) {
      status(station, 'Sem programação para este dia');
      return;
    }
    const slots = [];
    for (const [index, program] of entries.entries()) {
      const start = Math.max(day, program.start);
      const stop = Math.min(end, program.stop, entries[index + 1]?.start ?? end);
      if (stop <= start) continue;
      const cell = element('button', 'tv-slot');
      cell.type = 'button';
      cell.style.left = percent(start);
      cell.style.width = (stop - start) * 100 / (end - day) + '%';
      const time = programTime(program);
      const full = station.channel.name + ' · ' + time + ' · ' + program.title;
      cell.title = full;
      cell.setAttribute('aria-label', full);
      const copy = element('span', 'tv-copy');
      copy.append(element('span', 'tv-interval', time), element('strong', 'tv-name', program.title));
      cell.append(copy);
      cell.addEventListener('click', () => showDetails(station.channel, program));
      slots.push({ cell, start, stop });
    }
    station.track.replaceChildren(...slots.map(slot => slot.cell));
    station.slots = slots;
    updateStation(station, Date.now());
  }

  function updateStation(station, now) {
    const slots = station.slots;
    if (!slots.length) return;
    const active = slots.find(s => s.start <= now && now < s.stop);
    const tabStop = active ?? slots.find(s => s.start > now) ?? slots[0];
    for (const slot of slots) {
      if (slot === active) slot.cell.setAttribute('aria-current', 'true');
      else slot.cell.removeAttribute('aria-current');
      slot.cell.tabIndex = slot === tabStop ? 0 : -1;
    }
  }

  function changeDay(value, goToNow = false) {
    day = value;
    end = nextDay(day);
    picker.value = String(day);
    drawAxis();
    for (const station of stations.values()) drawStation(station);
    updateClock(Date.now());
    jumpToNowOnResults = goToNow && scroll.hidden;
    if (goToNow && !scroll.hidden) scroll.scrollLeft = pointer.offsetLeft - viewWidth() * .26;
    updateArrows();
  }

  async function requestStation(station) {
    loading++;
    station.pending = true;
    try {
      const programs = await fetchGuide(station.channel);
      if (!stations.has(station.row)) return;
      station.programs = programs;
      station.expires = Date.now() + guideLifetime(programs);
      const count = days.size;
      for (const p of programs) {
        for (let d = midnight(p.start); d < p.stop; d = nextDay(d)) days.add(d);
      }
      if (days.size !== count) syncDates();
      drawStation(station);
    } catch {
      if (!stations.has(station.row)) return;
      station.expires = Date.now() + minute;
      if (!station.programs?.length) status(station, 'Grade indisponível', true);
    } finally {
      loading--;
      station.pending = false;
      loadVisible();
    }
  }

  // A fila contém apenas as linhas próximas à tela. A busca e o fechamento descartam o resto.
  function loadVisible() {
    for (const station of visible) {
      if (loading >= 3) break;
      if (station.channel.guide && !station.pending && station.expires <= Date.now()) {
        void requestStation(station);
      }
    }
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const station = stations.get(entry.target);
      if (!station) continue;
      if (entry.isIntersecting) visible.add(station);
      else visible.delete(station);
    }
    loadVisible();
  }, { root: scroll, rootMargin: '240px 0px' });

  function addStation(channel, selected) {
    const row = element('div', 'tv-row');
    row.dataset.uid = channel.uid;
    const button = element('button', 'tv-channel');
    button.type = 'button';
    button.title = 'Assistir ' + channel.name + ' ao vivo';
    button.setAttribute('aria-label', button.title + (channel.number != null ? ', canal ' + channel.number : ''));
    button.addEventListener('click', () => tune(channel));
    if (channel === selected) button.setAttribute('aria-pressed', 'true');
    const number = element('span', 'tv-number', channel.number ?? '');
    const name = element('span', 'tv-channel-name', channel.name);
    const logo = element('span', 'tv-logo');
    logo.textContent = channel.name.slice(0, 2).toUpperCase();
    if (channel.logo) {
      const image = new Image();
      image.alt = '';
      image.loading = 'lazy';
      image.onload = () => { logo.replaceChildren(image); };
      // Imagens lazy precisam estar no documento para iniciar o download.
      image.onerror = () => { image.remove(); };
      try {
        image.src = logoUrl(channel.logo);
        logo.append(image);
      } catch { /* Mantém as iniciais se a imagem não for do demo. */ }
    }
    button.append(number, logo, name);
    const track = element('div', 'tv-track');
    const channelCell = element('div', 'tv-station');
    channelCell.append(button, favoriteButton(channel));
    row.append(channelCell, track);
    const station = { row, channel, track, expires: 0, slots: [], key: normalize(channel.name + ' ' + (channel.number ?? '')) };
    stations.set(row, station);
    status(station, channel.guide ? 'Carregando…' : 'Canal sem programação');
    rows.append(row);
    observer.observe(row);
  }

  function filter(searchText = query, resetVertical = true) {
    query = searchText;
    const words = normalize(query.trim()).split(/\s+/);
    const group = category.value;
    const onlyFavorites = favoritesOnly();
    if (!scroll.hidden) previousTimeOffset = scroll.scrollLeft;
    let count = 0;
    for (const station of stations.values()) {
      const inGroup = !group || station.channel.groups.has(group);
      const inFavorites = !onlyFavorites || isFavorite(station.channel);
      station.row.hidden = !inGroup || !inFavorites || !words.every(word => station.key.includes(word));
      if (!station.row.hidden) count++;
      else visible.delete(station);
    }
    get('tv-count').textContent = count === 1 ? '1 canal' : count + ' canais';
    scroll.hidden = count === 0;
    const empty = get('tv-empty');
    empty.hidden = count !== 0;
    if (count === 0) {
      if (onlyFavorites) {
        empty.textContent = group || query.trim()
          ? 'Nenhum favorito corresponde aos filtros selecionados.'
          : 'Você ainda não tem favoritos. Desative o filtro e marque a estrela de um canal.';
      } else {
        empty.textContent = group
          ? 'Nenhum canal encontrado em ' + group + '. Altere a busca ou selecione outra categoria.'
          : 'Nenhum canal encontrado. Experimente outro nome ou número.';
      }
    } else {
      if (jumpToNowOnResults) {
        updateClock(Date.now());
        scroll.scrollLeft = pointer.offsetLeft - viewWidth() * .26;
        jumpToNowOnResults = false;
      } else {
        scroll.scrollLeft = previousTimeOffset;
      }
      if (resetVertical) scroll.scrollTop = 0;
    }
    updateArrows();
  }

  function refreshFavorites() {
    if (panel.hidden || !favoritesOnly()) return;
    const focusedRow = document.activeElement.closest('.tv-row');
    filter(query, false);
    if (focusedRow?.hidden) favorites.focus();
  }

  function tickDate(now = Date.now()) {
    const currentDate = midnight(now);
    if (today !== currentDate) {
      const follow = day === today;
      today = currentDate;
      days.add(today);
      syncDates();
      if (follow) changeDay(today, true);
    }
  }

  function tick() {
    const now = Date.now();
    tickDate(now);
    updateClock(now);
    let next = Math.min(nextDay(today), now + minute - now % minute);
    for (const station of stations.values()) {
      updateStation(station, now);
      for (const slot of station.slots) {
        if (slot.start > now) next = Math.min(next, slot.start);
        if (slot.stop > now) next = Math.min(next, slot.stop);
      }
    }
    loadVisible();
    timer = setTimeout(tick, Math.max(200, next - now + 60));
  }

  function updateArrows() {
    get('tv-prev').disabled = scroll.scrollLeft <= 1;
    get('tv-next').disabled = scroll.hidden || scroll.scrollLeft + scroll.clientWidth >= scroll.scrollWidth - 1;
  }

  function open(catalog, selected) {
    panel.hidden = false;
    today = day = midnight(Date.now());
    days.add(day);
    syncDates();
    for (const channel of catalog) addStation(channel, selected);
    rows.append(lineLayer);
    filter('');
    changeDay(day, true);
    const current = rows.querySelector('[aria-pressed="true"]');
    if (current) scroll.scrollTop = current.closest('.tv-row').offsetTop - scroll.clientHeight / 3;
    tick();
  }

  function close() {
    clearTimeout(timer);
    observer.disconnect();
    detail.close();
    detailChannel = null;
    panel.hidden = true;
    rows.replaceChildren();
    stations.clear();
    days.clear();
    visible.clear();
    jumpToNowOnResults = false;
  }

  function move(direction) {
    const step = Math.max(1, Math.floor(viewWidth() / (axis.offsetWidth * halfHour / (end - day)) * .8));
    scroll.scrollBy({ left: direction * step * axis.offsetWidth * halfHour / (end - day) });
  }

  category.addEventListener('change', () => filter());
  favorites.addEventListener('click', () => {
    favorites.setAttribute('aria-pressed', String(!favoritesOnly()));
    filter();
  });
  picker.onchange = () => changeDay(Number(picker.value));
  get('tv-now').onclick = () => {
    tickDate();
    changeDay(today, true);
  };
  get('tv-prev').onclick = () => move(-1);
  get('tv-next').onclick = () => move(1);
  get('tv-close').onclick = () => detail.close();
  get('tv-play').onclick = () => {
    if (detailChannel) tune(detailChannel);
  };
  scroll.addEventListener('scroll', updateArrows, { passive: true });
  new ResizeObserver(() => {
    if (panel.hidden || scroll.hidden) return;
    const width = axis.offsetWidth;
    if (axisWidth && width !== axisWidth) {
      scroll.scrollLeft *= width / axisWidth;
    }
    axisWidth = width;
    updateArrows();
    updateClock(Date.now());
  }).observe(scroll);

  scroll.addEventListener('keydown', event => {
    const cell = event.target.closest('.tv-slot');
    if (!cell || !['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const row = cell.closest('.tv-row');
    let target;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      target = event.key === 'ArrowRight' ? cell.nextElementSibling : cell.previousElementSibling;
    } else {
      const direction = event.key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling';
      let next = row[direction];
      while (next && next.hidden) next = next[direction];
      const station = stations.get(next);
      if (station) {
        const start = stations.get(row).slots.find(s => s.cell === cell).start;
        target = station.slots.find(slot => slot.stop > start)?.cell ?? next.querySelector('.tv-channel');
      }
    }
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  return { open, close, filter, refreshFavorites, showDetails };
}
