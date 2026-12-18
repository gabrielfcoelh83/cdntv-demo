import { clock, dateLabel, midnight, nextDay, programTime } from './guide.js';

const textKey = value => value.normalize('NFD').replace(/\p{M}/gu, '')
  .toLocaleLowerCase('pt-BR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const withoutArticle = value => value.replace(/^(?:o|a|os|as|um|uma) /, '');
const stationBaseName = value => value.replace(/^(?:tv|rede) /, '');
const voiceStorageKey = 'cdntv-demo:assistant:voice';
const voiceId = voice => voice.voiceURI || voice.name;
const channelQuestions = [
  /^(?:qual|que) (?:e )?(?:o )?numero(?: (.*))?$/,
  /^numero (?:da|do|de) (.+)$/,
  /^(?:em )?(?:qual|que) (?:e )?(?:o )?canal(?: (.*))?$/,
  /^canal (?:da|do|de) (.+)$/,
  /^(?:tem|existe) (?:o |a )?(?:canal|emissora)(?: (.*))?$/,
  /^onde (?:posso )?(?:encontrar|encontro|achar|acho|assistir|ver) (?:o |a )?(?:canal|emissora)(?: (.*))?$/,
  /^(.+) (?:fica |e )?(?:(?:em )?qual (?:numero|canal)|canal quanto)$/,
];
const programQuestions = [
  /^(?:a )?que horas(?: (?:(?:e|comeca|passa|vai passar|vai comecar))(?= |$))?(?: (.*))?$/,
  /^(?:qual|que) (?:e )?(?:o )?horario(?: (.*))?$/,
  /^quando (?:comeca|passa|vai passar|vai comecar)(?: (.*))?$/,
  /^(?:buscar|busque|procurar|procure|pesquisar|pesquise|encontre) (?:o )?programa(?: (.*))?$/,
];
const programChannelQuestion = /^(?:(?:em )?(?:qual|que) (?:e )?(?:o )?canal|onde) (?:passa|vai passar|exibe|vai exibir)(?: (.*))?$/;
const guideBatchSize = 15;
const guideWorkers = 3;
const guideSearchTimeout = 22000;
const channelList = new Intl.ListFormat('pt-BR', { type: 'conjunction' });

function portugueseVoices(synthesis) {
  const voices = synthesis?.getVoices() ?? [];
  const brazilian = voices.filter(voice => /^pt[-_]BR$/i.test(voice.lang));
  return brazilian.length ? brazilian : voices.filter(voice => /^pt(?:[-_]|$)/i.test(voice.lang));
}

function automaticVoice(voices) {
  const local = voices.filter(voice => voice.localService);
  return local.find(voice => /natural|neural|premium|enhanced/i.test(voice.name))
    ?? local.find(voice => /\bMicrosoft Maria\b/i.test(voice.name))
    ?? local.find(voice => voice.default) ?? local[0] ?? voices[0];
}

function voiceLabel(voice) {
  const name = voice.name.replace(/\s+-\s+Portuguese\s+\(Brazil\)$/i, '');
  return voice.localService ? name : name + ' (online)';
}

function channelQuestion(text) {
  const question = text.replace(/^(?:voce )?sabe /, '')
    .replace(/^(qual|que) que e /, '$1 e ').replace(/ no (?:demo|cdntv)$/, '');
  for (const pattern of channelQuestions) {
    const match = question.match(pattern);
    if (!match) continue;
    const reference = (match[1] ?? '')
      .replace(/^(?:(?:posso )?(?:assistir|sintonizar|encontrar|ver)|e|passa|fica|esta|acho|encontro|tem)(?: |$)/, '')
      .replace(/^(?:da|do|de|na|no|em) /, '');
    const current = /^(?:esse|este|desse|deste) canal$|^(?:canal )?(?:atual|selecionado)$/.test(withoutArticle(reference));
    const name = withoutArticle(reference).replace(/^(?:canal|emissora)(?: |$)/, '').replace(/^(?:da|do|de) /, '');
    return { query: withoutArticle(name), current };
  }
  return null;
}

function programQuestion(text) {
  const location = text.match(programChannelQuestion);
  const match = location ?? programQuestions.map(pattern => text.match(pattern)).find(Boolean);
  if (!match) return null;

  let title = (match[1] ?? '').replace(/^(?:do|da|de|dos|das) /, '');
  const day = title.match(/^(hoje|amanha)(?: |$)| (hoje|amanha)$/);
  if (day) title = title.replace(/^(?:hoje|amanha)(?: |$)| (?:hoje|amanha)$/, '');
  return { title: withoutArticle(title.replace(/^programa(?: |$)/, '')), day: day?.[1] ?? day?.[2], location: Boolean(location) };
}

function readRequest(text) {
  const words = textKey(text).replace(/^(?:por favor |ei |oi |ola |teo )+/, '').replace(/ por favor$/, '');
  const articles = /^(?:o|a|os|as|um|uma) (?=(?:canal|canais|filmes?|series?|programacao|streaming|guia|grade|inicio)\b)/;
  const action = words.replace(/^(?:eu )?(?:quero )?(?:me mostre |me diga |me diz |me fala |mostre |abrir |abra |ir para |va para |ver )/, '').replace(articles, '');
  if (/^(?:inicio|tela inicial)$/.test(action)) return { page: 'home' };
  if (/^(?:canais|canais ao vivo|tv ao vivo|ao vivo)$/.test(action)) return { page: 'channels' };
  if (action === 'streaming') return { page: 'streaming' };
  if (/^(?:programacao|guia|grade)(?: de hoje| da tv)?$/.test(action)) return { page: 'guide' };

  const schedule = action.match(/^(?:o que (?:(?:(?:esta|ta) )?passando|passa|tem|vai passar)(?: agora| hoje)?|(?:programacao|grade)(?: de hoje)?)(?: (?:no|na|do|da|de))?(?: (.*))?$/);
  if (schedule) return { schedule: true, query: (schedule[1] ?? '').replace(/^canal /, '') };

  const program = programQuestion(action);
  if (program) return { program };

  const information = channelQuestion(action);
  if (information) return { channelInfo: information };

  const query = action.replace(/^(?:eu )?(?:quero )?(?:procura|procurar|procure|pesquisa|pesquisar|pesquise|busca|buscar|busque|achar|encontre|assistir|sintonizar|sintonize)(?: por| pelo| pela)? /, '').replace(articles, '');
  const [kind, ...title] = query.split(' ');
  const modes = { filme: 'films', filmes: 'films', serie: 'series', series: 'series', canal: 'channels', canais: 'channels' };
  return Object.hasOwn(modes, kind) ? { mode: modes[kind], query: title.join(' ').replace(/^(?:de|da|do) /, '') } : { query };
}

function findChannels(channels, query, includeCategories = false) {
  const term = withoutArticle(query);
  const numeric = /^\d+$/.test(term);
  return channels
    .map(channel => ({ channel, name: textKey(channel.name) }))
    .filter(({ channel, name }) => numeric ? String(channel.number) === term
      : name.includes(term) || (includeCategories && [...channel.groups].some(group => textKey(group).includes(term))))
    .sort((first, second) => Number(withoutArticle(second.name) === term) - Number(withoutArticle(first.name) === term))
    .slice(0, 5)
    .map(({ channel }) => channel);
}

function channelInfoMatches(channels, query) {
  if (/^\d+$/.test(query)) {
    return channels.filter(channel => channel.number != null && String(channel.number).trim() !== ''
      && Number(channel.number) === Number(query));
  }
  const term = query.replace(/ (?:do|da|de|no|na) (?=[a-z]{2}$)/, ' ');
  const names = channels.map(channel => ({ channel, name: withoutArticle(textKey(channel.name)) }));
  const exact = names.filter(entry => entry.name === term);
  if (exact.length) return exact.map(entry => entry.channel);
  const base = stationBaseName(term);
  const equivalent = names.filter(entry => stationBaseName(entry.name) === base);
  if (equivalent.length) return equivalent.map(entry => entry.channel);
  return names.filter(entry => (' ' + entry.name + ' ').includes(' ' + base + ' ')).map(entry => entry.channel);
}

function programDate(start, today) {
  const day = midnight(start);
  if (day === today) return 'hoje';
  if (day === nextDay(today)) return 'amanhã';
  return 'em ' + dateLabel.format(start);
}

async function searchProgramGuides(channels, fetchGuide, title, day, signal, progress) {
  const now = Date.now();
  const today = midnight(now);
  const selectedDay = day === 'amanha' ? nextDay(today) : today;
  const end = day ? nextDay(selectedDay) : Infinity;
  const stations = channels.filter(channel => channel.guide);
  const matches = [];
  let completed = 0;
  let available = 0;
  let failures = 0;
  let timedOut = false;
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, guideSearchTimeout);
  });

  try {
    for (let start = 0; start < stations.length && !signal.aborted; start += guideBatchSize) {
      const batch = stations.slice(start, start + guideBatchSize);
      let index = 0;
      async function work() {
        while (index < batch.length && !signal.aborted && !timedOut) {
          const channel = batch[index++];
          try {
            const programs = await fetchGuide(channel);
            if (signal.aborted || timedOut) return;
            available++;
            for (const program of programs) {
              if (day ? program.start < selectedDay || program.start >= end : program.stop <= today) continue;
              const key = withoutArticle(textKey(program.title));
              if ((' ' + key + ' ').includes(' ' + title + ' ')) {
                matches.push({ channel, program, exact: key === title });
              }
            }
          } catch {
            failures++;
          }
          completed++;
        }
      }

      await Promise.race([Promise.all(Array.from({ length: Math.min(guideWorkers, batch.length) }, work)), deadline]);
      if (signal.aborted) return null;
      const relevant = matches.filter(match => day || match.program.stop > now);
      if (timedOut || relevant.some(match => match.exact) || relevant.length >= 5) break;
      if (completed < stations.length) progress(completed, stations.length);
    }
  } finally {
    clearTimeout(timer);
  }

  const exact = matches.filter(match => match.exact);
  const ranked = exact.length ? exact : matches;
  const upcoming = ranked.filter(match => match.program.stop > now);
  const ordered = (upcoming.length ? upcoming : ranked).sort((first, second) =>
    (upcoming.length ? first.program.start - second.program.start : second.program.start - first.program.start)
    || (first.channel.number ?? Infinity) - (second.channel.number ?? Infinity));
  const distinct = new Map();
  for (const match of ordered) {
    const key = JSON.stringify([match.channel.uid, match.program.start, match.program.title]);
    if (!distinct.has(key)) distinct.set(key, match);
  }
  return { matches: [...distinct.values()].slice(0, 5), today, now, available, failures, timedOut };
}

export function createAssistant(api) {
  const get = id => document.getElementById(id);
  const launcher = get('assistant-open');
  const dialog = get('assistant');
  const log = get('assistant-log');
  const input = get('assistant-query');
  const status = get('assistant-status');
  const microphone = get('assistant-mic');
  const speakControl = get('assistant-speaker');
  const voiceSelect = get('assistant-voice');
  const quickActions = get('assistant-quick');
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synthesis = window.speechSynthesis;
  let recognition;
  let request;
  let speak = false;
  let lastReply = '';
  let chosenVoice = '';
  try {
    chosenVoice = localStorage.getItem(voiceStorageKey) || '';
  } catch {
    // Voice selection is still available for this visit.
  }

  const go = action => {
    dialog.close();
    action();
  };

  function showVoiceChoices() {
    const voices = portugueseVoices(synthesis);
    const automatic = automaticVoice(voices);
    voiceSelect.replaceChildren(
      new Option(automatic ? 'Automática · ' + voiceLabel(automatic) : 'Automática', ''),
      ...voices.map(voice => new Option(voiceLabel(voice), voiceId(voice))),
    );
    voiceSelect.value = voices.some(voice => voiceId(voice) === chosenVoice) ? chosenVoice : '';
    voiceSelect.closest('label').hidden = !speak || voices.length < 2;
  }

  function say(text) {
    if (!speak || !synthesis || !text) return;
    synthesis.cancel();
    const voices = portugueseVoices(synthesis);
    const automatic = automaticVoice(voices);
    const voice = voices.find(option => voiceId(option) === chosenVoice) ?? automatic;

    function read(option, fallback) {
      const utterance = new SpeechSynthesisUtterance(text);
      if (option) utterance.voice = option;
      utterance.lang = option?.lang ?? 'pt-BR';
      utterance.rate = 0.96;
      if (fallback) {
        utterance.addEventListener('error', event => {
          if (speak && dialog.open && !['canceled', 'interrupted'].includes(event.error)) read(fallback);
        }, { once: true });
      }
      synthesis.speak(utterance);
    }

    read(voice, voice !== automatic ? automatic : undefined);
  }

  function message(text, results = [], fromUser = false) {
    const item = document.createElement('li');
    item.className = fromUser ? 'assistant-turn user' : 'assistant-turn';
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    item.append(paragraph);
    if (results.length) {
      const list = document.createElement('ul');
      list.className = 'assistant-results';
      for (const result of results) {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        const label = document.createElement('span');
        label.textContent = result.title;
        const hint = document.createElement('small');
        hint.textContent = result.hint;
        button.append(label, hint);
        button.addEventListener('click', result.action);
        row.append(button);
        list.append(row);
      }
      item.append(list);
    }
    log.append(item);
    if (log.children.length > 18) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
    if (!fromUser) {
      const titles = results
        .filter(result => !text.startsWith(result.title + '.') && !text.startsWith(result.title + ' '))
        .slice(0, 3)
        .map(result => result.hint.startsWith('Canal ') ? result.title + ', ' + result.hint.toLocaleLowerCase('pt-BR') : result.title);
      if (results.length === 1 && text === 'Canais encontrados.') {
        const channel = results[0];
        lastReply = 'Encontrei ' + channel.title + ', ' + channel.hint.toLocaleLowerCase('pt-BR') + '.';
      } else {
        lastReply = titles.length ? text + ' ' + titles.join(', ') + '.' : text;
      }
      say(lastReply);
    }
  }

  const stationResult = (channel, action = () => go(() => api.watch(channel))) => ({
    title: channel.name,
    hint: channel.number != null ? 'Canal ' + channel.number : 'Ao vivo',
    action,
  });

  function showChannelInfo({ query, current }) {
    if (!query && !current) {
      message('De qual canal você quer saber o número?');
      return;
    }
    const matches = current ? [api.selected()].filter(Boolean) : channelInfoMatches(api.channels(), query);
    if (!matches.length) {
      message('Não encontrei esse canal no catálogo do demo.');
      return;
    }
    const results = matches.slice(0, 5).map(channel => stationResult(channel));
    if (matches.length > 1) {
      message('Encontrei mais de um canal. Confira os números abaixo.', results);
      return;
    }
    const [channel] = matches;
    const number = String(channel.number ?? '').trim();
    message(number ? channel.name + ' é o canal ' + number + '.'
      : channel.name + ' está disponível, mas o demo não informa o número.', results);
  }

  async function showSchedule(query, signal) {
    const channels = query ? findChannels(api.channels(), query) : [api.selected()].filter(Boolean);
    if (!channels.length) {
      message('Diga o nome de um canal para consultar a programação.');
      return;
    }
    if (channels.length > 1 && withoutArticle(textKey(channels[0].name)) !== withoutArticle(query)) {
      message('De qual canal você quer a programação?', channels.map(channel => stationResult(channel,
        () => void submit('Programação de ' + channel.name))));
      return;
    }
    const [channel] = channels;
    if (!channel.guide) {
      message('O demo não tem programação para ' + channel.name + '.');
      return;
    }
    const programs = await api.guide(channel);
    if (signal.aborted) return;
    const now = Date.now();
    const current = programs.findLast(item => item.start <= now && now < item.stop);
    const next = programs.find(item => item.start > now);
    const summary = [current && ('Agora, ' + current.title + ' (' + programTime(current) + ').'),
      next && ('A seguir, ' + next.title + ' (' + programTime(next) + ').')].filter(Boolean).join(' ');
    message(channel.name + '. ' + (summary || 'Sem informação para este horário.'), [stationResult(channel)]);
  }

  async function showProgram({ title, day, location }, signal) {
    if (!title) {
      message('De qual programa você quer saber o horário?');
      return;
    }
    let channels = api.channels();
    if (location && channelInfoMatches(channels, title).some(channel =>
      stationBaseName(withoutArticle(textKey(channel.name))) === stationBaseName(title))) {
      showChannelInfo({ query: title });
      return;
    }
    const station = title.match(/^(.+) (?:no|na) (?:canal )?(.+)$/);
    if (station) {
      const match = channelInfoMatches(channels, withoutArticle(station[2]));
      if (match.length === 1) {
        channels = match;
        const relativeDay = station[1].match(/ (hoje|amanha)$/);
        day ??= relativeDay?.[1];
        title = withoutArticle(station[1].replace(/ (?:hoje|amanha)$/, ''));
      } else if (title.includes(' no canal ') && !match.length) {
        message('Não encontrei esse canal no catálogo do demo.');
        return;
      }
    }
    status.textContent = 'Consultando a programação…';
    const result = await searchProgramGuides(channels, api.guide, title, day, signal, (done, total) => {
      status.textContent = 'Consultando a programação… ' + done + ' de ' + total + ' canais.';
    });
    if (!result || signal.aborted) return;
    if (!result.matches.length) {
      if (!result.available) {
        message('A programação do demo está indisponível no momento.');
      } else {
        const when = day === 'hoje' ? ' de hoje' : day === 'amanha' ? ' de amanhã' : '';
        const note = result.failures || result.timedOut ? ' Algumas grades ficaram sem resposta.' : '';
        message('Não encontrei esse programa na grade' + when + ' consultada no demo.' + note);
      }
      return;
    }
    const [{ program }] = result.matches;
    const stationLabel = item => item.name + (item.number != null ? ', canal ' + item.number : '');
    const simultaneous = result.matches.filter(match => match.program.start === program.start
      && textKey(match.program.title) === textKey(program.title));
    const begins = program.start <= result.now
      ? (program.stop > result.now ? ' começou ' : ' passou ')
      : ' passa ';
    const where = channelList.format(simultaneous.slice(0, 3).map(({ channel: station }) =>
      station.number != null ? 'no canal ' + station.number + ' (' + station.name + ')' : 'em ' + station.name));
    let answer = program.title + begins + programDate(program.start, result.today)
      + ' às ' + clock.format(program.start) + ' ' + where + '.';
    if (program.start <= result.now && program.stop > result.now) {
      const sameEnd = simultaneous.every(match => match.program.stop === program.stop);
      answer += sameEnd ? ' Está no ar até ' + clock.format(program.stop) + '.' : ' Está no ar.';
    }
    message(answer, result.matches.map(match => ({
      title: match.program.title,
      hint: stationLabel(match.channel) + ' · ' + programDate(match.program.start, result.today) + ', ' + programTime(match.program),
      action: () => go(() => api.programDetails(match.channel, match.program)),
    })));
  }

  async function submit(value) {
    const prompt = value.trim().slice(0, 120);
    if (!textKey(prompt) || !dialog.open) return;
    request?.abort();
    const task = new AbortController();
    request = task;
    input.value = '';
    quickActions.hidden = true;
    message(prompt, [], true);
    status.textContent = '';
    const command = readRequest(prompt);
    try {
      if (command.page) {
        go(api.pages[command.page]);
        return;
      }
      if (command.channelInfo) {
        showChannelInfo(command.channelInfo);
        return;
      }
      if (command.program) {
        await showProgram(command.program, task.signal);
        return;
      }
      if (command.schedule) {
        status.textContent = 'Consultando programação…';
        await showSchedule(command.query, task.signal);
        return;
      }
      const { query, mode } = command;
      const channels = mode === 'films' || mode === 'series' ? [] : findChannels(api.channels(), query, mode === 'channels');
      const stations = channels.map(channel => stationResult(channel));
      const term = withoutArticle(query);
      if (mode === 'channels' || stations.some(result => withoutArticle(textKey(result.title)) === term) || /^\d+$/.test(term)) {
        message(stations.length ? 'Canais encontrados.' : 'Não encontrei esse canal.', stations);
        return;
      }
      if (!api.hasStreaming()) {
        message(stations.length ? 'Encontrei estes canais.' : 'Não encontrei canais. O Streaming não está habilitado para esta conta.', stations);
        return;
      }
      if (query.length < 2 && !mode) {
        message('Digite o nome de um canal, filme ou série.');
        return;
      }
      status.textContent = 'Buscando no catálogo…';
      let titles = [];
      try {
        titles = await api.findTitles(query, mode, task.signal);
      } catch (error) {
        if (!stations.length) throw error;
      }
      if (task.signal.aborted) return;
      const results = [...stations, ...titles.map(title => ({
        title: title.title,
        hint: title.series ? 'Série' : 'Filme',
        action: () => go(() => api.openTitle(title.item)),
      }))];
      message(results.length ? (results.length === 1 ? 'Encontrei este resultado.' : 'Encontrei estes resultados.')
        : 'Não encontrei resultados. Tente outro título ou nome de canal.', results);
    } catch {
      if (!task.signal.aborted) message('O demo não respondeu à busca. Tente novamente em instantes.');
    } finally {
      if (request === task) {
        request = null;
        status.textContent = '';
      }
    }
  }

  function showMicrophone(listening) {
    microphone.setAttribute('aria-pressed', String(listening));
    microphone.setAttribute('aria-label', listening ? 'Parar de ouvir' : 'Buscar por voz');
    microphone.title = listening ? 'Parar de ouvir' : 'Buscar por voz';
    dialog.classList.toggle('listening', listening);
  }

  microphone.hidden = !SpeechRecognition;
  speakControl.hidden = !synthesis;
  microphone.addEventListener('click', () => {
    if (recognition) {
      recognition.stop();
      return;
    }
    request?.abort();
    request = null;
    status.textContent = '';
    const voice = new SpeechRecognition();
    recognition = voice;
    voice.lang = 'pt-BR';
    voice.interimResults = false;
    voice.onstart = () => {
      showMicrophone(true);
      status.textContent = 'Ouvindo…';
    };
    voice.onresult = event => {
      if (recognition !== voice || !dialog.open) return;
      const transcript = event.results[0]?.[0]?.transcript ?? '';
      if (transcript.trim()) void submit(transcript);
    };
    voice.onerror = event => {
      if (recognition !== voice || !dialog.open) return;
      if (event.error === 'aborted') return;
      status.textContent = event.error === 'not-allowed'
        ? 'Permita o microfone para falar ou digite sua busca.'
        : 'Não consegui ouvir. Tente novamente ou digite sua busca.';
    };
    voice.onend = () => {
      if (recognition !== voice) return;
      recognition = undefined;
      showMicrophone(false);
      if (status.textContent === 'Ouvindo…') status.textContent = '';
    };
    try {
      voice.start();
    } catch {
      recognition = undefined;
      status.textContent = 'A busca por voz está indisponível. Você pode digitar.';
    }
  });

  speakControl.addEventListener('click', () => {
    speak = !speak;
    speakControl.setAttribute('aria-pressed', String(speak));
    showVoiceChoices();
    if (speak) say(lastReply);
    else synthesis.cancel();
  });
  synthesis?.addEventListener('voiceschanged', showVoiceChoices);
  voiceSelect.addEventListener('change', () => {
    chosenVoice = voiceSelect.value;
    try {
      if (chosenVoice) localStorage.setItem(voiceStorageKey, chosenVoice);
      else localStorage.removeItem(voiceStorageKey);
    } catch {
      // The choice still applies until the page closes.
    }
    say(lastReply || 'Oi, eu sou o Téo.');
  });
  launcher.addEventListener('click', () => {
    dialog.showModal();
    input.focus();
  });
  get('assistant-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
      dialog.close();
    }
  });
  dialog.addEventListener('close', () => {
    request?.abort();
    request = null;
    recognition?.abort();
    recognition = undefined;
    showMicrophone(false);
    if (speak) synthesis.cancel();
    status.textContent = '';
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') event.stopPropagation();
  });
  get('assistant-form').addEventListener('submit', event => {
    event.preventDefault();
    void submit(input.value);
  });
  quickActions.addEventListener('click', event => {
    const button = event.target.closest('[data-assistant-prompt]');
    if (button) void submit(button.dataset.assistantPrompt);
  });

  return {
    setAvailable(enabled) {
      launcher.hidden = !enabled;
      if (enabled) return;
      if (dialog.open) dialog.close();
      if (speak) synthesis.cancel();
      speak = false;
      speakControl.setAttribute('aria-pressed', 'false');
      showVoiceChoices();
      input.value = '';
      log.replaceChildren();
      lastReply = '';
      quickActions.hidden = false;
    },
  };
}
