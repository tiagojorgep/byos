// Presenter side of the end-of-talk quiz: the Quiz tab of the side panel.
// The presenter tab is the game server: it keeps players and scores (sessionStorage, per session),
// times answers with its own clock and publishes the retained quiz state the audience screens follow.

import {
  ANSWER_GRACE_MS,
  QUESTION_DURATION_MS,
  answerGame,
  answeredCount,
  decodePlay,
  drawWinner,
  eligiblePlayers,
  encodeQuiz,
  joinGame,
  newGame,
  optionCounts,
  quizForDeck,
  standings,
  startQuestion,
} from '/shared/quiz.js';
import { randomId } from '/shared/polls.js';

const STORAGE_PREFIX = 'rp_quiz:';
const PUBLISH_THROTTLE_MS = 1000;
const TICK_MS = 250;
const OPTION_SHAPES = ['▲', '◆', '●', '■'];
const DRAW_RULES = [
  ['all', 'Everyone who played'],
  ['correct:1', 'At least 1 right answer'],
  ['correct:3', 'At least 3 right answers'],
  ['correct:5', 'At least 5 right answers'],
  ['correct:6', 'All answers right'],
  ['top:10', 'Top 10 only'],
];

function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

function button(label, action, className = 'secondary small') {
  const node = element('button', className, label);
  node.type = 'button';
  node.dataset.quizAction = action;
  return node;
}

export function createQuizPanel({ root, badge, publish, onChange = () => {} }) {
  let session = null;
  let game = null;
  let winner = null;
  let rule = 'correct:1';
  let publishTimer = null;
  let lastPublish = 0;
  let ticker = null;

  const key = () => STORAGE_PREFIX + session.sessionId;

  function save() {
    try {
      sessionStorage.setItem(key(), JSON.stringify({ game, winner, rule }));
    } catch {
      // The game keeps running in memory; only a reload would lose it
    }
  }

  function load() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key()) || 'null');
      if (saved && saved.game && saved.game.players) return saved;
    } catch {
      // Start without a game
    }
    return { game: null, winner: null, rule: 'correct:1' };
  }

  function stateFor() {
    if (!game) return '';
    return encodeQuiz(game, game.phase === 'final' ? { winner: winner ? { name: winner.name, ticket: winner.ticket, player: winner.player } : null } : {});
  }

  function publishNow() {
    clearTimeout(publishTimer);
    publishTimer = null;
    lastPublish = Date.now();
    return publish(stateFor());
  }

  // Joins and answers change the counts on the audience screens: republish at most once a second
  function publishSoon() {
    if (publishTimer) return;
    publishTimer = setTimeout(publishNow, Math.max(0, PUBLISH_THROTTLE_MS - (Date.now() - lastPublish)));
  }

  function changed({ now = false } = {}) {
    save();
    render();
    onChange();
    if (now) publishNow();
    else publishSoon();
  }

  function open() {
    const quiz = quizForDeck(session.deck);
    if (!quiz) return;
    game = newGame(randomId(6), session.deck, quiz.questions, quiz.lang);
    winner = null;
    changed({ now: true });
  }

  function next() {
    if (!game) return;
    const last = game.index >= game.questions.length - 1;
    if (game.phase === 'lobby') startQuestion(game, 0);
    else if (game.phase === 'question') game.phase = 'reveal';
    else if (game.phase === 'reveal') game.phase = last ? 'final' : 'leaderboard';
    else if (game.phase === 'leaderboard') startQuestion(game, game.index + 1);
    changed({ now: true });
  }

  function draw() {
    if (!game || game.phase !== 'final') return;
    winner = drawWinner(game, rule) || winner;
    changed({ now: true });
  }

  function end() {
    if (game && !window.confirm('End the quiz and clear it from every screen? Scores and winners are lost.')) return;
    game = null;
    winner = null;
    changed({ now: true });
  }

  // Questions close on their own when time is up (plus the grace for answers in flight) or when everyone answered
  function tick() {
    if (!game || game.phase !== 'question') return;
    const elapsed = Date.now() - game.startedAt;
    const players = Object.keys(game.players).length;
    const everyone = players > 0 && answeredCount(game) >= players;
    if (elapsed >= QUESTION_DURATION_MS + ANSWER_GRACE_MS || (everyone && elapsed > 1000)) {
      next();
      return;
    }
    const clock = root.querySelector('.quiz-clock');
    if (clock) clock.textContent = `${Math.max(0, Math.ceil((QUESTION_DURATION_MS - elapsed) / 1000))} s`;
  }

  function handleMessage(payload) {
    if (!game) return;
    const message = decodePlay(payload);
    if (!message) return;
    const applied = message.kind === 'join' ? joinGame(game, message) : answerGame(game, message);
    if (applied) changed();
  }

  // --- Rendering

  function renderOptions(current, { counts = null, showCorrect = true } = {}) {
    const total = counts ? counts.reduce((sum, count) => sum + count, 0) : 0;
    const list = element('div', 'quiz-options');
    current.options.forEach((option, index) => {
      const right = showCorrect && index === current.correct;
      const row = element('div', `quiz-option-row shape-${index}${right ? ' right' : ''}`);
      const label = element('div', 'poll-row-label');
      label.append(element('span', '', `${OPTION_SHAPES[index]}  ${option}${right ? '  ✓' : ''}`));
      if (counts) label.append(element('span', 'poll-count', `${counts[index]}`));
      row.append(label);
      if (counts) {
        const bar = element('div', 'poll-bar');
        const fill = element('i');
        fill.style.width = `${total ? Math.round((counts[index] / total) * 100) : 0}%`;
        bar.append(fill);
        row.append(bar);
      }
      list.append(row);
    });
    return list;
  }

  function renderStandings(limit) {
    const list = element('ol', 'quiz-standings');
    for (const entry of standings(game).slice(0, limit)) {
      const item = element('li');
      item.append(element('span', 'quiz-rank', `#${entry.rank}`), element('span', 'quiz-name', entry.name), element('span', 'poll-count', `${entry.correct}/${game.questions.length} · ${entry.score}`));
      list.append(item);
    }
    if (!list.children.length) list.append(element('li', 'poll-empty', 'Nobody played.'));
    return list;
  }

  function render() {
    badge.hidden = !game;
    badge.textContent = game ? String(Object.keys(game.players).length) : '';
    const nodes = [];
    if (!session) return root.replaceChildren();
    const quiz = quizForDeck(session.deck);
    const projector = `${session.viewerUrl}?screen`;

    if (!game) {
      if (!quiz) {
        nodes.push(element('p', 'poll-empty', `No quiz for the deck "${session.deck}". Quizzes live in web/src/shared/quiz.js (QUIZ_BANK).`));
        return root.replaceChildren(...nodes);
      }
      nodes.push(
        element('h3', 'poll-question', 'End-of-talk quiz'),
        element('p', 'quiz-help', `${quiz.questions.length} questions about the talk, ${QUESTION_DURATION_MS / 1000} s each. Right and fast answers score more. Prize draw at the end.`),
        element('p', 'quiz-help', 'Opening the quiz takes over every audience screen with a join form. Put the projector on the projector view:'),
      );
      const link = element('div', 'quiz-link');
      const input = element('input');
      input.type = 'text';
      input.readOnly = true;
      input.value = projector;
      input.setAttribute('aria-label', 'Projector view URL');
      link.append(input, button('Copy', 'copy-projector'));
      nodes.push(link, button('Open the quiz', 'open', 'quiz-primary'));
      return root.replaceChildren(...nodes);
    }

    const total = game.questions.length;
    const players = Object.keys(game.players).length;
    const head = element('div', 'quiz-head');
    const phaseLabel = {
      lobby: 'Lobby · players are joining',
      question: `Question ${game.index + 1} of ${total} · live`,
      reveal: `Question ${game.index + 1} of ${total} · answer`,
      leaderboard: `Leaderboard after question ${game.index + 1}`,
      final: 'Final results and prize draw',
    }[game.phase];
    head.append(element('p', 'poll-status quiz-phase', phaseLabel), element('span', 'quiz-players', `${players} ${players === 1 ? 'player' : 'players'}`));
    nodes.push(head);

    if (game.phase === 'lobby') {
      const names = element('div', 'quiz-names');
      const all = Object.values(game.players);
      for (const player of all.slice(-40).reverse()) names.append(element('span', 'quiz-chip', player.name));
      if (!all.length) names.append(element('p', 'poll-empty', 'Waiting for the first player...'));
      nodes.push(names, button(`Start question 1`, 'next', 'quiz-primary'));
    }

    if (game.phase === 'question') {
      const current = game.questions[game.index];
      const status = element('div', 'quiz-live');
      status.append(element('span', 'quiz-clock', ''), element('span', 'poll-count', `${answeredCount(game)} / ${players} answered`));
      nodes.push(element('h3', 'poll-question', current.question), status, renderOptions(current), button('Reveal the answer now', 'next', 'quiz-primary'));
    }

    if (game.phase === 'reveal') {
      const current = game.questions[game.index];
      const last = game.index >= total - 1;
      nodes.push(
        element('h3', 'poll-question', current.question),
        renderOptions(current, { counts: optionCounts(game) }),
        button(last ? 'Final results' : 'Show the leaderboard', 'next', 'quiz-primary'),
      );
    }

    if (game.phase === 'leaderboard') {
      nodes.push(renderStandings(10), button(`Question ${game.index + 2}`, 'next', 'quiz-primary'));
    }

    if (game.phase === 'final') {
      nodes.push(renderStandings(10));
      const drawBox = element('div', 'quiz-draw');
      drawBox.append(element('h4', 'poll-history-title', 'Prize draw'));
      const label = element('label', '', 'Who can win');
      const select = element('select');
      select.id = 'quiz-rule';
      for (const [value, text] of DRAW_RULES) {
        const option = element('option', '', `${text} (${eligiblePlayers(game, value).length})`);
        option.value = value;
        option.selected = value === rule;
        select.append(option);
      }
      label.append(select);
      drawBox.append(label);
      if (winner) {
        const card = element('div', 'quiz-winner');
        card.append(
          element('span', 'poll-status', `Winner · drawn among ${winner.pool}`),
          element('strong', 'quiz-winner-name', winner.name),
          element('span', 'quiz-ticket', `Ticket ${winner.ticket}`),
          element('span', 'poll-count', `${winner.correct}/${total} right · ${winner.score} points`),
        );
        drawBox.append(card);
        if (game.winners.length > 1) drawBox.append(element('p', 'quiz-help', `Drawn so far: ${game.winners.length}. Each player can win only once.`));
      }
      drawBox.append(button(winner ? 'Draw again (winner absent)' : 'Draw the winner', 'draw', 'quiz-primary'));
      nodes.push(drawBox);
    }

    nodes.push(button('End quiz', 'end', 'secondary small quiz-end'));
    root.replaceChildren(...nodes);
    tick();
  }

  root.addEventListener('click', (event) => {
    const target = event.target.closest('button[data-quiz-action]');
    if (!target) return;
    const actions = {
      open,
      next,
      draw,
      end,
      'copy-projector': () => navigator.clipboard?.writeText(`${session.viewerUrl}?screen`).catch(() => {}),
    };
    actions[target.dataset.quizAction]?.();
    // Give the keyboard back to the slides
    document.activeElement?.blur();
  });
  root.addEventListener('change', (event) => {
    if (event.target.id !== 'quiz-rule') return;
    rule = event.target.value;
    save();
    render();
  });

  return {
    // Called when a session starts (or resumes after a reload)
    start(nextSession) {
      session = nextSession;
      ({ game, winner, rule } = load());
      clearInterval(ticker);
      ticker = setInterval(tick, TICK_MS);
      render();
    },
    stop() {
      clearInterval(ticker);
      clearTimeout(publishTimer);
      publishTimer = null;
      session = null;
      game = null;
      winner = null;
      render();
    },
    handleMessage,
    // Retained state to publish again on every (re)connection
    currentState: stateFor,
    render,
  };
}
