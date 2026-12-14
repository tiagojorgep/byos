// Audience side of the end-of-talk quiz: a full-screen layer over the slides that follows the retained quiz
// state. On phones it is the game controller (join, answer, own score). With ?screen in the URL it is the
// projector view: the same screens, bigger, with no buttons.

import { cleanName, decodeQuiz, encodeAnswer, encodeJoin, ticketFor } from '/shared/quiz.js';

const SHAPES = ['▲', '◆', '●', '■'];
const TEXT = {
  en: {
    title: 'Quiz time!',
    intro: '6 questions about the talk. Answer right and fast for more points. Prize draw at the end.',
    name: 'Your name',
    join: 'Join the quiz',
    joining: 'Joining...',
    joined: "You're in, {name}!",
    ticket: 'Your ticket',
    winnerTicket: 'Ticket',
    waiting: 'Waiting for the speakers to start...',
    screenJoin: 'Open the talk link on your phone and join!',
    players: '{n} players',
    playersOne: '1 player',
    question: 'Question {i} of {n}',
    locked: 'Answer locked in. Fingers crossed!',
    joinToPlay: 'Join to play this question',
    correct: 'Correct!',
    wrong: 'Not this time',
    noAnswer: 'No answer',
    points: '+{n} points',
    score: '{score} points · #{rank}',
    answered: '{n} answered',
    leaderboard: 'Leaderboard',
    final: 'Final results',
    drawing: 'Prize draw coming up...',
    winner: 'And the winner is...',
    youWon: 'You won! Show this screen to the speakers.',
    notYou: 'Thanks for playing!',
    sendError: 'Could not send. Try again.',
    timeUp: "Time's up",
    watching: 'Join the next quiz to play.',
  },
  pt: {
    title: 'Hora do quiz!',
    intro: '6 perguntas sobre a palestra. Acerte rápido para fazer mais pontos. Sorteio no final.',
    name: 'Seu nome',
    join: 'Entrar no quiz',
    joining: 'Entrando...',
    joined: 'Você está dentro, {name}!',
    ticket: 'Seu bilhete',
    winnerTicket: 'Bilhete',
    waiting: 'Esperando os palestrantes começarem...',
    screenJoin: 'Abra o link da palestra no celular e entre!',
    players: '{n} jogadores',
    playersOne: '1 jogador',
    question: 'Pergunta {i} de {n}',
    locked: 'Resposta registrada. Boa sorte!',
    joinToPlay: 'Entre para jogar esta pergunta',
    correct: 'Acertou!',
    wrong: 'Não foi dessa vez',
    noAnswer: 'Sem resposta',
    points: '+{n} pontos',
    score: '{score} pontos · #{rank}',
    answered: '{n} responderam',
    leaderboard: 'Ranking',
    final: 'Resultado final',
    drawing: 'O sorteio vai começar...',
    winner: 'E o ganhador é...',
    youWon: 'Você ganhou! Mostre esta tela para os palestrantes.',
    notYou: 'Obrigado por jogar!',
    sendError: 'Não foi possível enviar. Tente de novo.',
    timeUp: 'Tempo esgotado',
    watching: 'Entre no próximo quiz para jogar.',
  },
};

function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

export function createQuizView({ root, sessionId, playerId, screen, publish, readStored, writeStored, defaultName = () => '' }) {
  let state = null;
  let receivedAt = 0;
  let sending = false;
  let error = '';
  let timer = null;
  let lastKey = '';

  const progressKey = (quiz) => `rp_quiz:${sessionId}:${quiz}:${playerId}`;

  function progress() {
    if (!state) return { name: '', answers: {} };
    try {
      const saved = JSON.parse(readStored(progressKey(state.quiz)) || 'null');
      if (saved && typeof saved === 'object') return { name: saved.name || '', answers: saved.answers || {} };
    } catch {
      // Nothing saved
    }
    return { name: '', answers: {} };
  }

  function saveProgress(next) {
    writeStored(progressKey(state.quiz), JSON.stringify(next));
  }

  const t = (keyName, values = {}) =>
    (TEXT[state?.lang] || TEXT.en)[keyName].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));

  function playersLabel(count) {
    return count === 1 ? t('playersOne') : t('players', { n: count });
  }

  // Time left, from the presenter's deadline, never more than the question length (clocks can differ)
  function remainingMs() {
    const fromDeadline = state.endsAt - Date.now();
    const fromReceipt = state.durationMs - (Date.now() - receivedAt);
    const remaining = Math.abs(fromDeadline - fromReceipt) < 5000 ? fromDeadline : fromReceipt;
    return Math.min(Math.max(remaining, 0), state.durationMs);
  }

  async function join(name) {
    const clean = cleanName(name);
    if (!clean || sending) return;
    sending = true;
    error = '';
    render();
    try {
      await publish(encodeJoin({ quiz: state.quiz, player: playerId, name: clean }));
      saveProgress({ ...progress(), name: clean });
      writeStored('rp_quiz_name', clean);
    } catch {
      error = t('sendError');
    } finally {
      sending = false;
      render();
    }
  }

  async function answer(option) {
    const saved = progress();
    if (sending || !saved.name || saved.answers[state.index] !== undefined || remainingMs() <= 0) return;
    sending = true;
    error = '';
    // Lock the answer on screen right away; undo if it could not be sent
    saveProgress({ ...saved, answers: { ...saved.answers, [state.index]: option } });
    render();
    try {
      await publish(encodeAnswer({ quiz: state.quiz, player: playerId, question: state.index, option }));
    } catch {
      saveProgress(saved);
      error = t('sendError');
    } finally {
      sending = false;
      render();
    }
  }

  function header(title) {
    const head = element('div', 'qz-head');
    head.append(element('span', 'qz-title', title), element('span', 'qz-players', playersLabel(state.players)));
    return head;
  }

  function myResult() {
    const result = state.results?.[playerId];
    return Array.isArray(result) ? { score: result[0], rank: result[1], last: result[2] } : null;
  }

  function joinForm(compact) {
    const form = element('form', compact ? 'qz-join compact' : 'qz-join');
    const input = element('input');
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = t('name');
    input.autocomplete = 'name';
    input.value = readStored('rp_quiz_name') || defaultName();
    const submit = element('button', 'qz-button', sending ? t('joining') : compact ? t('joinToPlay') : t('join'));
    submit.type = 'submit';
    submit.disabled = sending;
    form.append(input, submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      join(input.value);
    });
    return form;
  }

  function optionsGrid(current, { mine, reveal }) {
    const grid = element('div', 'qz-grid');
    current.options.forEach((option, index) => {
      const classes = ['qz-option', `shape-${index}`];
      if (mine === index) classes.push('mine');
      if (reveal) classes.push(index === current.correct ? 'right' : 'wrong');
      const node = element(screen ? 'div' : 'button', classes.join(' '));
      node.append(element('span', 'qz-shape', SHAPES[index]), element('span', 'qz-text', option));
      if (reveal && Array.isArray(current.counts)) node.append(element('span', 'qz-count', String(current.counts[index] ?? 0)));
      if (!screen) {
        node.type = 'button';
        node.disabled = reveal || mine !== undefined || sending;
        node.addEventListener('click', () => answer(index));
      }
      grid.append(node);
    });
    return grid;
  }

  function topList() {
    const list = element('ol', 'qz-top');
    for (const entry of state.top || []) {
      const item = element('li');
      item.append(element('span', 'qz-rank', `#${entry.rank}`), element('span', 'qz-name', String(entry.name)), element('span', 'qz-score', String(entry.score)));
      list.append(item);
    }
    return list;
  }

  // What the screen is built from. Counters (players, answered) change every second and are updated in place,
  // so a player typing a name does not lose the text or the focus.
  function structureKey() {
    if (!state) return 'none';
    const saved = progress();
    return JSON.stringify([state.quiz, state.phase, state.index, Boolean(saved.name), saved.answers[state.index], sending, error, state.winner?.ticket, state.lang]);
  }

  function updateCounters() {
    for (const node of root.querySelectorAll('.qz-players, p.qz-count')) node.textContent = playersLabel(state.players);
    const answered = root.querySelector('.qz-answered');
    if (answered) answered.textContent = t('answered', { n: state.answered ?? 0 });
  }

  function render() {
    lastKey = structureKey();
    clearInterval(timer);
    timer = null;
    if (!state) {
      root.hidden = true;
      root.replaceChildren();
      return;
    }
    root.hidden = false;
    root.classList.toggle('screen', screen);
    const saved = progress();
    const joined = Boolean(saved.name);
    const nodes = [];

    if (state.phase === 'lobby') {
      nodes.push(header(t('title')), element('p', 'qz-intro', t('intro')));
      if (screen) nodes.push(element('p', 'qz-big', t('screenJoin')), element('p', 'qz-count', playersLabel(state.players)));
      else if (joined) {
        nodes.push(element('p', 'qz-big', t('joined', { name: saved.name })), element('p', 'qz-ticket', `${t('ticket')}: ${ticketFor(playerId)}`), element('p', 'qz-wait', t('waiting')));
      } else nodes.push(joinForm(false));
    }

    if (state.phase === 'question' || state.phase === 'reveal') {
      const reveal = state.phase === 'reveal';
      const mine = saved.answers[state.index];
      nodes.push(header(t('question', { i: state.index + 1, n: state.total })), element('h2', 'qz-question', state.question));
      if (!reveal) {
        const clock = element('div', 'qz-clock');
        const bar = element('i');
        const seconds = element('span');
        clock.append(bar, seconds);
        const update = () => {
          const left = remainingMs();
          bar.style.width = `${(left / state.durationMs) * 100}%`;
          seconds.textContent = left > 0 ? String(Math.ceil(left / 1000)) : t('timeUp');
        };
        update();
        timer = setInterval(update, 200);
        nodes.push(clock);
        if (screen) nodes.push(element('p', 'qz-wait qz-answered', t('answered', { n: state.answered ?? 0 })));
      }
      if (!screen && !joined && !reveal) nodes.push(joinForm(true));
      nodes.push(optionsGrid(state, { mine, reveal }));
      if (!screen && !reveal && mine !== undefined) nodes.push(element('p', 'qz-wait', t('locked')));
      if (!screen && reveal && joined) {
        const result = myResult();
        const right = mine !== undefined && mine === state.correct;
        const verdict = element('div', `qz-verdict ${mine === undefined ? 'none' : right ? 'right' : 'wrong'}`);
        verdict.append(element('strong', '', mine === undefined ? t('noAnswer') : right ? t('correct') : t('wrong')));
        if (right && result && result.last > 0) verdict.append(element('span', '', t('points', { n: result.last })));
        if (result) verdict.append(element('span', 'qz-mine', t('score', { score: result.score, rank: result.rank })));
        nodes.push(verdict);
      }
    }

    if (state.phase === 'leaderboard' || state.phase === 'final') {
      const final = state.phase === 'final';
      nodes.push(header(final ? t('final') : t('leaderboard')), topList());
      const result = myResult();
      if (!screen && result) nodes.push(element('p', 'qz-mine-line', t('score', { score: result.score, rank: result.rank })));
      if (!screen && !result && !joined) nodes.push(element('p', 'qz-wait', t('watching')));
      if (final) {
        if (state.winner) {
          const card = element('div', 'qz-winner');
          card.append(element('span', 'qz-wait', t('winner')), element('strong', 'qz-winner-name', state.winner.name), element('span', 'qz-ticket', `${t('winnerTicket')} ${state.winner.ticket}`));
          if (!screen && state.winner.player === playerId) {
            card.classList.add('me');
            card.append(element('p', 'qz-big', t('youWon')));
          } else if (!screen && joined) card.append(element('p', 'qz-wait', t('notYou')));
          nodes.push(card);
        } else nodes.push(element('p', 'qz-big', t('drawing')));
      }
    }

    if (error) nodes.push(element('p', 'error', error));
    root.replaceChildren(...nodes);
  }

  return {
    // Returns true when the message was a quiz state (handled here)
    handle(payload) {
      const message = decodeQuiz(payload);
      if (!message) return;
      state = message.type === 'none' ? null : message;
      receivedAt = Date.now();
      if (state && structureKey() === lastKey && root.childElementCount) updateCounters();
      else {
        error = '';
        render();
      }
    },
    isOpen: () => Boolean(state),
  };
}
