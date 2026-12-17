const get = (id) => document.getElementById(id);
export const clock = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
export const dateLabel = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });
export const dayLabel = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' });
const dialog = get('schedule');
const picker = get('schedule-day');
const list = get('schedule-list');
let programs = [];
let selectedDay;
let active;
let guideMessage = '';
let timer;
let controller;
let currentChannel;

function guideTime(value) {
  if (typeof value !== 'string') return NaN;
  // O horário sem indicação de fuso do demo está em UTC.
  const timestamp = value.replace(' ', 'T');
  return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(timestamp) ? timestamp + 'Z' : timestamp);
}

export function readPrograms(entries) {
  if (!Array.isArray(entries)) throw new Error('Resposta de programação inválida.');
  const result = [];
  for (const entry of entries) {
    const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
    const start = guideTime(entry?.start);
    const stop = guideTime(entry?.stop);
    if (title && start < stop) {
      result.push({ title, start, stop, description: entry.desc });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

export function guideLifetime(programs) {
  return programs.length > 2 ? 15 * 60000 : 60000;
}

export function midnight(timestamp) {
  return new Date(timestamp).setHours(0, 0, 0, 0);
}

export function nextDay(day) {
  const date = new Date(day);
  return date.setDate(date.getDate() + 1);
}

export function programTime(program) {
  if (!program) return '';
  return clock.format(program.start) + ' – ' + clock.format(program.stop);
}

function renderSummary(now) {
  active = programs.findLast(program => program.start <= now && now < program.stop);
  const next = programs.find(program => program.start > now);
  const hasSummary = Boolean(active || next);
  get('guide-programs').hidden = !hasSummary;
  get('guide-status').textContent = hasSummary ? '' : guideMessage || 'Sem programação para este horário.';
  get('guide-now-title').textContent = active?.title || 'Sem informação';
  get('guide-now-time').textContent = programTime(active);
  get('guide-next-title').textContent = next?.title || 'Sem informação';
  get('guide-next-time').textContent = programTime(next);
  get('featured-title').textContent = active?.title || currentChannel.name;
  get('description').textContent = active?.description || (next ? 'A seguir · ' + next.title : '');
  get('timing').hidden = !active;
  if (active) {
    get('time-start').textContent = clock.format(active.start);
    get('time-end').textContent = clock.format(active.stop);
    get('progress').value = 100 * (now - active.start) / (active.stop - active.start);
  }
  return Math.min(active?.stop ?? Infinity, next?.start ?? Infinity);
}

function programRow(program) {
  const row = document.createElement('li');
  row.className = 'schedule-row';
  const time = document.createElement('span');
  time.className = 'schedule-time';
  const overnight = midnight(program.start) !== midnight(program.stop);
  time.textContent = overnight
    ? dateLabel.format(program.start) + ' ' + clock.format(program.start) + ' – ' +
      dateLabel.format(program.stop) + ' ' + clock.format(program.stop)
    : programTime(program);

  const title = document.createElement('span');
  title.className = 'schedule-title';
  title.textContent = program.title;
  row.append(time, title);
  if (program === active) {
    const badge = document.createElement('span');
    badge.className = 'live';
    badge.textContent = 'No ar';
    row.setAttribute('aria-current', 'true');
    row.append(badge);
  }
  return row;
}

function renderDay(jumpToLive = false) {
  const today = midnight(Date.now());
  const tomorrow = selectedDay == null ? today : nextDay(selectedDay);
  const rows = programs.filter(program => program.start < tomorrow && program.stop > selectedDay);
  const index = picker.selectedIndex;
  get('schedule-prev').disabled = index <= 0;
  get('schedule-next').disabled = index >= picker.length - 1;
  get('schedule-today').hidden = !Array.from(picker.options).some(option => Number(option.value) === today);
  get('schedule-picker').hidden = !picker.length;
  const shortGuide = programs.length > 0 && programs.length <= 2;
  get('schedule-note').textContent = guideMessage || (shortGuide ? 'O canal disponibilizou uma grade parcial.' : '');
  list.replaceChildren(...rows.map(programRow));
  if (jumpToLive && dialog.open) {
    const current = list.querySelector('[aria-current="true"]');
    list.scrollTop = current ? current.offsetTop - list.clientHeight / 3 : 0;
  }
}

function renderDates(jumpToLive) {
  const today = midnight(Date.now());
  const days = new Set();
  for (const program of programs) {
    // Uma atração que atravessa a meia-noite aparece nos dois dias.
    for (let day = midnight(program.start); day < program.stop; day = nextDay(day)) days.add(day);
  }
  if (!days.has(selectedDay)) {
    const available = Array.from(days);
    selectedDay = available.find(day => day >= today) ?? available.at(-1);
  }
  picker.replaceChildren();
  for (const day of days) {
    const label = day === today ? 'Hoje, ' + dateLabel.format(day) : dayLabel.format(day);
    picker.add(new Option(label, String(day), false, day === selectedDay));
  }
  renderDay(jumpToLive);
}

function chooseDay(day) {
  selectedDay = day;
  picker.value = String(day);
  renderDay(true);
}

export function stopGuide() {
  controller?.abort();
  clearTimeout(timer);
  currentChannel = null;
  programs = [];
  active = null;
  selectedDay = undefined;
  list.replaceChildren();
  picker.replaceChildren();
}

export function showChannel(channel, fetchGuide) {
  stopGuide();
  currentChannel = channel;
  get('schedule-heading').textContent = channel.name;
  guideMessage = channel.guide ? 'Carregando programação…' : 'Este canal não informou a programação.';
  renderSummary(Date.now());
  if (dialog.open) renderDates(true);
  if (!channel.guide) return;

  controller = new AbortController();
  const { signal } = controller;
  let refreshAt = 0;
  let today = midnight(Date.now());

  async function update() {
    let refreshed = false;
    if (Date.now() >= refreshAt) {
      try {
        const entries = await fetchGuide(channel);
        if (signal.aborted) return;
        programs = entries;
        guideMessage = programs.length ? '' : 'Nenhum horário disponível.';
        refreshAt = Date.now() + guideLifetime(programs);
      } catch {
        if (signal.aborted) return;
        guideMessage = programs.length ? 'Exibindo a última grade recebida.' : 'Programação indisponível no momento.';
        refreshAt = Date.now() + 60000;
      }
      refreshed = true;
    }

    const now = Date.now();
    const previous = active;
    const boundary = renderSummary(now);
    const newDay = midnight(now);
    const followToday = today !== newDay && selectedDay === today;
    if (followToday) selectedDay = newDay;
    if (dialog.open && (refreshed || previous !== active || newDay !== today)) {
      renderDates(followToday || !picker.length);
    }
    today = newDay;
    const delay = Math.min(30000, refreshAt - now, boundary - now + 100, nextDay(today) - now + 100);
    timer = setTimeout(update, Math.max(250, delay));
  }
  void update();
}

for (const button of document.querySelectorAll('[data-guide]')) {
  button.addEventListener('click', () => {
    if (!currentChannel) return;
    selectedDay = midnight(Date.now());
    dialog.showModal();
    renderDates(true);
  });
}
picker.addEventListener('change', () => chooseDay(Number(picker.value)));
get('schedule-prev').addEventListener('click', () => chooseDay(Number(picker.options[picker.selectedIndex - 1].value)));
get('schedule-next').addEventListener('click', () => chooseDay(Number(picker.options[picker.selectedIndex + 1].value)));
get('schedule-today').addEventListener('click', () => chooseDay(midnight(Date.now())));
get('schedule-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (event) => {
  if (event.target === dialog && (event.clientX < dialog.offsetLeft || event.clientY < dialog.offsetTop)) dialog.close();
});
