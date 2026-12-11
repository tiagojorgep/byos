import { config } from '/shared/config.js';
import { AuthError, getCredentials, login, refresh } from '/shared/cognito.js';
import { createDeckView } from '/shared/deck.js';
import * as fullscreen from '/shared/fullscreen.js';
import { createPointerSender } from '/shared/laser.js';
import { clampFontSize, formatElapsed, preview, renderNotes } from '/shared/notes.js';
import {
  POLL_TEMPLATES,
  decodeVote,
  encodePoll,
  parseOptions,
  randomId,
  recordVote,
  tally,
  validatePollDraft,
} from '/shared/polls.js';
import { addQuestion, decodeQuestion, decodeSuggestion, orderQuestions, suggestionState } from '/shared/questions.js';
import {
  DECK_PATTERN,
  answerTopic,
  quizTopic,
  SESSION_ID_PATTERN,
  encodePointer,
  encodeState,
  masterClientId,
  pointerTopic,
  pollTopic,
  questionTopic,
  stateTopic,
  suggestionTopic,
  voteTopic,
} from '/shared/protocol.js';
import { createRealtime } from '/shared/realtime.js';
import { createQuizPanel } from '/master/quiz-panel.js';

const TOKENS_KEY = 'rp_tokens';
const SESSION_KEY = 'rp_session';
const TOKEN_MARGIN_MS = 60_000;
const CREDENTIALS_MARGIN_MS = 120_000;
const STATS_INTERVAL_MS = 10_000;
const PANEL_KEY = 'rp_panel';
const POLLS_PREFIX = 'rp_polls:';
const SESSION_CODE_PREFIX = 'rp_session_code:';
const NOTES_FONT_KEY = 'rp_notes_font';
const NOTES_FONT_STEP = 2;
const NOTES_TICK_MS = 1000;
const PANEL_TABS = ['notes', 'polls', 'questions', 'quiz'];
const QUESTIONS_PREFIX = 'rp_questions:';
const QUESTIONS_PT_KEY = 'rp_questions_pt';

const $ = (id) => document.getElementById(id);
const views = ['login-view', 'start-view', 'present-view'];

let tokens = JSON.parse(sessionStorage.getItem(TOKENS_KEY) || 'null');
let credentialsCache = null;
let session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
let realtime = null;
let slideIndex = 0;
let laserOn = false;
let statsTimer = null;
let panelTab = PANEL_TABS.includes(sessionStorage.getItem(PANEL_KEY)) ? sessionStorage.getItem(PANEL_KEY) : '';
let notesTimer = null;
let notesFont = clampFontSize(Number(readSetting(NOTES_FONT_KEY)));
let polls = { list: [], activeId: null };
let pollRenderQueued = false;
let questions = { list: [], unread: 0 };
let questionRenderQueued = false;
let showPortuguese = readSetting(QUESTIONS_PT_KEY) === '1';
// Suggestions that arrive before their question (rare) wait here
const earlySuggestions = new Map();

const deckView = createDeckView($('deck-frame'), { onKey: handleKey, onPointer: handlePointer });

// Pointer messages are frequent and disposable: QoS 0, never retained
const pointerSender = createPointerSender((position) => {
  if (!realtime || !session) return;
  realtime.publish(pointerTopic(session.sessionId), encodePointer(position), { qos: 0 }).catch(() => {});
});

function showView(id) {
  views.forEach((view) => ($(view).hidden = view !== id));
}

function saveTokens(next) {
  tokens = next;
  if (next) sessionStorage.setItem(TOKENS_KEY, JSON.stringify(next));
  else sessionStorage.removeItem(TOKENS_KEY);
}

function saveSession(next) {
  session = next;
  if (next) sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
  else sessionStorage.removeItem(SESSION_KEY);
}

async function validIdToken() {
  if (!tokens) throw new AuthError('Signed out.');
  if (tokens.expiresAt - Date.now() < TOKEN_MARGIN_MS) {
    try {
      saveTokens(await refresh(config, tokens.refreshToken));
    } catch (error) {
      saveTokens(null);
      throw error;
    }
  }
  return tokens.idToken;
}

async function presenterCredentials() {
  if (credentialsCache && credentialsCache.expiresAt - Date.now() > CREDENTIALS_MARGIN_MS) {
    return credentialsCache;
  }
  const idToken = await validIdToken();
  credentialsCache = await getCredentials(config, { idToken, identityId: credentialsCache?.identityId });
  return credentialsCache;
}

// The fixed link code is remembered per deck, so each talk keeps its own printed QR code
function rememberedCode(deck) {
  return readSetting(SESSION_CODE_PREFIX + deck) || '';
}

async function createSession(deck, code) {
  const { identityId } = await presenterCredentials();
  const request = code ? { identity_id: identityId, deck, session_id: code } : { identity_id: identityId, deck };
  const response = await fetch(`${config.apiBaseUrl}/v1/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: await validIdToken() },
    body: JSON.stringify(request),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || 'Could not create the session.');
  return { sessionId: body.data.session_id, deck, viewerUrl: body.data.viewer_url };
}

function publishState() {
  if (!realtime || !session) return Promise.resolve();
  const payload = encodeState({ deck: session.deck, slide: slideIndex });
  return realtime.publish(stateTopic(session.sessionId), payload, { retain: true }).catch(() => {});
}

function goTo(index) {
  slideIndex = deckView.show(index);
  $('counter').textContent = `${slideIndex + 1} / ${deckView.count}`;
  renderNotesPanel();
  return publishState();
}

// localStorage can be unavailable (private mode, blocked storage); settings then last for the page only
function readSetting(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Keep the value for this page only
  }
}

// Small DOM helper: text always goes through textContent, never HTML
function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function actionButton(label, action, pollId = '') {
  const button = element('button', 'secondary small', label);
  button.type = 'button';
  button.dataset.action = action;
  if (pollId) button.dataset.poll = pollId;
  return button;
}

// Side panel beside the deck, with two tabs: speaker notes (N) and audience polls (P)
function setPanel(tab) {
  panelTab = tab;
  sessionStorage.setItem(PANEL_KEY, tab);
  $('side-panel').hidden = !tab;
  for (const name of PANEL_TABS) {
    const selected = tab === name;
    $(`${name}-view`).hidden = !selected;
    $(`tab-${name}`).setAttribute('aria-selected', String(selected));
    $(`${name}-toggle`).setAttribute('aria-pressed', String(selected));
    $(`${name}-toggle`).classList.toggle('toggled', selected);
  }
}

function setPanelAndRead(tab) {
  setPanel(tab);
  if (tab === 'questions' && questions.unread) {
    questions.unread = 0;
    saveQuestions();
    renderQuestions();
  }
}

function togglePanel(tab) {
  if ($('present-view').hidden) return;
  setPanelAndRead(panelTab === tab ? '' : tab);
}

// Speaker notes: read from the deck and never sent to viewers
function renderNotesPanel() {
  $('notes-slide').textContent = `Slide ${slideIndex + 1} / ${deckView.count}`;
  renderNotes($('notes-text'), deckView.notesAt(slideIndex), 'No notes for this slide.');
  $('notes-text').scrollTop = 0;
  const last = slideIndex + 1 >= deckView.count;
  $('notes-next').textContent = last ? 'End of the deck' : preview(deckView.notesAt(slideIndex + 1)) || '-';
}

function setNotesFont(size) {
  notesFont = clampFontSize(size);
  $('side-panel').style.setProperty('--notes-font', `${notesFont}px`);
  writeSetting(NOTES_FONT_KEY, String(notesFont));
}

function updateNotesTimer() {
  if (session) $('notes-timer').textContent = formatElapsed(Date.now() - session.startedAt);
}

// Audience polls: this tab keeps the polls and their votes (sessionStorage, per session), publishes
// the poll on screen as a retained message and counts the votes viewers send.
function pollsKey() {
  return POLLS_PREFIX + session.sessionId;
}

function loadPolls() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(pollsKey()) || 'null');
    if (saved && Array.isArray(saved.list)) return saved;
  } catch {
    // Start with no polls when the saved copy is unreadable
  }
  return { list: [], activeId: null };
}

function savePolls() {
  try {
    sessionStorage.setItem(pollsKey(), JSON.stringify(polls));
  } catch {
    // Votes keep counting in memory; only a page reload would lose them
  }
}

function activePoll() {
  return polls.list.find((poll) => poll.id === polls.activeId) || null;
}

// The poll on screen is retained, so viewers who join late see it; '' clears it
function publishPoll() {
  if (!realtime || !session) return Promise.resolve();
  const poll = activePoll();
  const payload = poll ? encodePoll(poll) : '';
  return realtime.publish(pollTopic(session.sessionId), payload, { retain: true }).catch(() => {});
}

function updatePolls(change) {
  change();
  savePolls();
  renderPolls();
  return publishPoll();
}

function launchPoll(question, options) {
  const poll = { id: randomId(6), question, options, open: true, votes: {}, createdAt: Date.now() };
  return updatePolls(() => {
    polls.list.unshift(poll);
    polls.activeId = poll.id;
  });
}

// End-of-talk quiz: the Quiz tab runs the game and publishes its retained state
const quizPanel = createQuizPanel({
  root: $('quiz-view'),
  badge: $('quiz-badge'),
  publish: (payload) => publishQuiz(payload),
});

function publishQuiz(payload = quizPanel.currentState()) {
  if (!realtime || !session) return Promise.resolve();
  return realtime.publish(quizTopic(session.sessionId), payload, { retain: true }).catch(() => {});
}

function handleRealtimeMessage(topic, payload) {
  if (!session) return;
  if (topic === answerTopic(session.sessionId)) {
    quizPanel.handleMessage(payload);
    return;
  }
  if (topic === questionTopic(session.sessionId)) {
    handleQuestion(payload);
    return;
  }
  if (topic === suggestionTopic(session.sessionId)) {
    handleSuggestion(payload);
    return;
  }
  if (topic !== voteTopic(session.sessionId)) return;
  const vote = decodeVote(payload);
  if (!vote) return;
  const poll = polls.list.find((item) => item.id === vote.poll);
  if (recordVote(poll, vote)) queuePollRender();
}

// Votes can arrive in bursts: save and redraw at most once per frame
function queuePollRender() {
  if (pollRenderQueued) return;
  pollRenderQueued = true;
  requestAnimationFrame(() => {
    pollRenderQueued = false;
    savePolls();
    renderPolls();
  });
}

function renderLivePoll(poll) {
  const { counts, total, percents } = tally(poll);
  const top = Math.max(...counts);
  const card = element('div', poll.open ? 'poll-card live' : 'poll-card');
  const votes = `${total} ${total === 1 ? 'vote' : 'votes'}`;
  card.append(element('p', 'poll-status', poll.open ? `Live on screen · ${votes}` : `Voting closed · ${votes}`));
  card.append(element('h3', 'poll-question', poll.question));
  poll.options.forEach((option, index) => {
    const row = element('div', total > 0 && counts[index] === top ? 'poll-row leading' : 'poll-row');
    const label = element('div', 'poll-row-label');
    label.append(element('span', '', option), element('span', 'poll-count', `${counts[index]} · ${percents[index]}%`));
    const bar = element('div', 'poll-bar');
    const fill = element('i');
    fill.style.width = `${percents[index]}%`;
    bar.append(fill);
    row.append(label, bar);
    card.append(row);
  });
  const actions = element('div', 'poll-actions');
  actions.append(
    actionButton(poll.open ? 'Close voting' : 'Reopen voting', poll.open ? 'close' : 'reopen'),
    actionButton('Hide from audience', 'hide'),
  );
  card.append(actions);
  return card;
}

function renderPolls() {
  const poll = activePoll();
  const live = $('poll-live');
  live.replaceChildren(poll ? renderLivePoll(poll) : element('p', 'poll-empty', 'No poll on screen. Launch one below or show a previous one.'));
  $('poll-badge').hidden = !poll || !poll.open;
  $('poll-badge').textContent = poll ? String(tally(poll).total) : '';

  const history = $('poll-history');
  const previous = polls.list.filter((item) => item.id !== polls.activeId);
  history.replaceChildren();
  if (previous.length === 0) return;
  history.append(element('h4', 'poll-history-title', 'Previous polls'));
  for (const item of previous) {
    const row = element('div', 'poll-history-item');
    const total = tally(item).total;
    row.append(
      element('span', 'poll-history-question', item.question),
      element('span', 'poll-count', `${total} ${total === 1 ? 'vote' : 'votes'}`),
      actionButton('Show', 'show', item.id),
    );
    history.append(row);
  }
}

function handlePollAction(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const poll = activePoll();
  const actions = {
    close: () => poll && updatePolls(() => (poll.open = false)),
    reopen: () => poll && updatePolls(() => (poll.open = true)),
    hide: () => updatePolls(() => (polls.activeId = null)),
    show: () => updatePolls(() => (polls.activeId = button.dataset.poll)),
  };
  actions[button.dataset.action]?.();
}

function fillPollTemplate() {
  const value = $('poll-template').value;
  const template = value === '' ? null : POLL_TEMPLATES[Number(value)];
  if (!template) return;
  $('poll-question').value = template.question;
  $('poll-options').value = template.options.join('\n');
}

function submitPoll(event) {
  event.preventDefault();
  const question = $('poll-question').value.trim().replace(/\s+/g, ' ');
  const options = parseOptions($('poll-options').value);
  const error = validatePollDraft(question, options);
  $('poll-error').textContent = error || '';
  if (error) return;
  launchPoll(question, options);
  $('poll-form').reset();
  // Give the keyboard back to the slides
  document.activeElement?.blur();
}

// Audience questions: viewers send them to this tab only; kept in sessionStorage, per session
function questionsKey() {
  return QUESTIONS_PREFIX + session.sessionId;
}

function loadQuestions() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(questionsKey()) || 'null');
    if (saved && Array.isArray(saved.list)) return { list: saved.list, unread: Number(saved.unread) || 0 };
  } catch {
    // Start with no questions when the saved copy is unreadable
  }
  return { list: [], unread: 0 };
}

function saveQuestions() {
  try {
    sessionStorage.setItem(questionsKey(), JSON.stringify(questions));
  } catch {
    // Questions stay in memory; only a page reload would lose them
  }
}

function handleQuestion(payload) {
  const question = decodeQuestion(payload);
  if (!addQuestion(questions.list, question)) return;
  if (earlySuggestions.has(question.id)) {
    questions.list[0].suggestion = earlySuggestions.get(question.id);
    earlySuggestions.delete(question.id);
  }
  const reading = panelTab === 'questions' && !document.hidden;
  if (!reading) questions.unread += 1;
  queueQuestionRender();
}

function handleSuggestion(payload) {
  const suggestion = decodeSuggestion(payload);
  if (!suggestion) return;
  const item = questions.list.find((question) => question.id === suggestion.questionId);
  if (!item) {
    if (earlySuggestions.size < 50) earlySuggestions.set(suggestion.questionId, suggestion);
    return;
  }
  item.suggestion = suggestion;
  queueQuestionRender();
}

function queueQuestionRender() {
  if (questionRenderQueued) return;
  questionRenderQueued = true;
  requestAnimationFrame(() => {
    questionRenderQueued = false;
    saveQuestions();
    renderQuestions();
  });
}

const GROUNDING_LABELS = { talk: 'From the talk', partial: 'Partly from the talk', none: 'Not in the talk material' };
const SUGGESTION_MESSAGES = {
  pending: 'Bedrock is drafting a suggested answer...',
  limit: 'No suggestion: this session reached its limit of AI suggestions.',
  unavailable: 'No suggestion available for this question.',
};

// AI answer suggestion under a question. Model text is rendered as plain text only.
function renderSuggestion(item) {
  const state = suggestionState(item);
  if (state !== 'ok') return element('p', `suggestion-status ${state}`, SUGGESTION_MESSAGES[state]);
  const suggestion = item.suggestion;
  const box = element('div', `suggestion grounded-${suggestion.grounded}`);
  const head = element('div', 'suggestion-head');
  head.append(element('span', 'suggestion-label', 'Suggested answer'));
  if (suggestion.speaker !== 'Any') head.append(element('span', 'suggestion-speaker', suggestion.speaker));
  head.append(element('span', 'suggestion-grounding', GROUNDING_LABELS[suggestion.grounded]));
  if (suggestion.slides.length) {
    head.append(element('span', 'suggestion-slides', `Slide${suggestion.slides.length > 1 ? 's' : ''} ${suggestion.slides.join(', ')}`));
  }
  box.append(head, ...renderAnswer('EN', suggestion.answer, suggestion.keyPoints, showPortuguese && suggestion.answerPt));
  if (showPortuguese && suggestion.answerPt) box.append(...renderAnswer('PT', suggestion.answerPt, suggestion.keyPointsPt, true));
  if (suggestion.caveat) box.append(element('p', 'suggestion-caveat', suggestion.caveat));
  return box;
}

// Pending suggestions give up after a while: redraw while any question is still waiting
setInterval(() => {
  if (session && questions.list.some((item) => !item.suggestion && Date.now() - item.receivedAt < 60_000)) renderQuestions();
}, 5000);

// One language of the suggested answer; the language tag shows only when both languages are on screen
function renderAnswer(tag, answer, keyPoints, tagged) {
  const text = element('p', 'suggestion-answer');
  if (tagged) text.append(element('span', 'lang-tag', tag));
  text.append(document.createTextNode(answer));
  const nodes = [text];
  if (keyPoints.length) {
    const points = element('ul', 'suggestion-points');
    points.append(...keyPoints.map((point) => element('li', '', point)));
    nodes.push(points);
  }
  return nodes;
}

// The question as typed, plus English when it came in another language and Portuguese when asked for.
// Translations come with the suggestion, so they appear a few seconds after the question.
function renderQuestionText(item) {
  const nodes = [element('p', 'question-text', item.text)];
  const suggestion = item.suggestion?.status === 'ok' ? item.suggestion : null;
  if (!suggestion) return nodes;
  const language = suggestion.language;
  const english = language.toLowerCase() === 'english';
  const portuguese = language.toLowerCase() === 'portuguese';
  const translation = (tag, value) => {
    const line = element('p', 'question-translation');
    line.append(element('span', 'lang-tag', tag), document.createTextNode(value));
    return line;
  };
  if (!english && suggestion.questionEn) nodes.push(translation('EN', suggestion.questionEn));
  if (showPortuguese && !portuguese && suggestion.questionPt) nodes.push(translation('PT', suggestion.questionPt));
  return nodes;
}

function setPortuguese(on) {
  showPortuguese = on;
  writeSetting(QUESTIONS_PT_KEY, on ? '1' : '0');
  $('questions-pt').setAttribute('aria-pressed', String(on));
  $('questions-pt').classList.toggle('toggled', on);
  renderQuestions();
}

function clockTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderQuestions() {
  const pending = questions.list.filter((item) => !item.answered).length;
  for (const id of ['question-badge', 'question-toolbar-badge']) {
    $(id).hidden = questions.unread === 0;
    $(id).textContent = String(questions.unread);
  }
  $('questions-summary').textContent = questions.list.length
    ? `${pending} to answer · ${questions.list.length - pending} answered`
    : '';
  const list = $('question-list');
  if (questions.list.length === 0) {
    list.replaceChildren(element('p', 'poll-empty', 'No questions yet. The audience asks from the ? button on their screen.'));
    return;
  }
  list.replaceChildren(
    ...orderQuestions(questions.list).map((item) => {
      const card = element('article', item.answered ? 'question-card answered' : 'question-card');
      const meta = element('div', 'question-meta');
      const language = item.suggestion?.status === 'ok' ? item.suggestion.language : '';
      meta.append(
        element('span', 'question-name', item.name),
        element('span', 'question-country', item.country),
        ...(language && language.toLowerCase() !== 'english' ? [element('span', 'question-language', language)] : []),
        element('span', 'question-time', clockTime(item.receivedAt)),
      );
      const actions = element('div', 'poll-actions');
      actions.append(
        actionButton(item.answered ? 'Mark as pending' : 'Answered', 'toggle-answered', item.id),
        actionButton('Remove', 'remove-question', item.id),
      );
      card.append(meta, ...renderQuestionText(item));
      if (!item.answered) card.append(renderSuggestion(item));
      card.append(actions);
      return card;
    }),
  );
}

function handleQuestionAction(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const index = questions.list.findIndex((item) => item.id === button.dataset.poll);
  if (index < 0) return;
  if (button.dataset.action === 'toggle-answered') questions.list[index].answered = !questions.list[index].answered;
  if (button.dataset.action === 'remove-question') questions.list.splice(index, 1);
  saveQuestions();
  renderQuestions();
}

function handlePointer(position) {
  if (!laserOn) return;
  deckView.showPointer(position);
  if (position.on) pointerSender.move(position);
  else pointerSender.hide();
}

function setLaser(enabled) {
  laserOn = enabled;
  deckView.setLaserMode(enabled);
  $('laser').setAttribute('aria-pressed', String(enabled));
  $('laser').classList.toggle('active', enabled);
  if (!enabled) {
    deckView.showPointer({ x: 0, y: 0, on: false });
    pointerSender.hide();
  }
}

function toggleLaser() {
  setLaser(!laserOn);
}

async function refreshStats() {
  if (!session) return;
  try {
    const response = await fetch(`${config.apiBaseUrl}/v1/sessions/${session.sessionId}/stats`, {
      headers: { Authorization: await validIdToken() },
    });
    if (!response.ok) return;
    const { data } = await response.json();
    $('stats').textContent = `Online ${data.current_online} · Peak ${data.peak_online}`;
  } catch {
    // Keep the last known numbers; the next poll retries
  }
}

function startStats() {
  stopStats();
  $('stats').textContent = 'Online - · Peak -';
  refreshStats();
  statsTimer = setInterval(refreshStats, STATS_INTERVAL_MS);
}

function stopStats() {
  clearInterval(statsTimer);
  statsTimer = null;
}

// Only the deck goes fullscreen, so the toolbar is hidden while presenting
function toggleFullscreen() {
  if (!fullscreen.isSupported() || $('present-view').hidden) return;
  fullscreen.toggle($('deck-frame')).catch(() => {});
}

// Arrow keys plus the keys sent by presentation clickers (PageUp/PageDown)
function keyAction(key) {
  const actions = {
    ArrowRight: () => goTo(slideIndex + 1),
    ArrowDown: () => goTo(slideIndex + 1),
    PageDown: () => goTo(slideIndex + 1),
    ' ': () => goTo(slideIndex + 1),
    ArrowLeft: () => goTo(slideIndex - 1),
    ArrowUp: () => goTo(slideIndex - 1),
    PageUp: () => goTo(slideIndex - 1),
    Home: () => goTo(0),
    End: () => goTo(deckView.count - 1),
    f: toggleFullscreen,
    F: toggleFullscreen,
    l: toggleLaser,
    L: toggleLaser,
    n: () => togglePanel('notes'),
    N: () => togglePanel('notes'),
    p: () => togglePanel('polls'),
    P: () => togglePanel('polls'),
    q: () => togglePanel('questions'),
    Q: () => togglePanel('questions'),
    k: () => togglePanel('quiz'),
    K: () => togglePanel('quiz'),
  };
  return actions[key];
}

function isEditable(target) {
  const tag = target.tagName;
  return target.isContentEditable || tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !target.readOnly);
}

function handleKey(event) {
  const action = keyAction(event.key);
  if (!action || $('present-view').hidden || isEditable(event.target)) return;
  // Leave browser and OS shortcuts (e.g. Alt+Left for back) untouched
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  action();
}

async function startPresenting() {
  showView('present-view');
  // The notes timer counts from the first time this session was presented, across reloads
  if (!session.startedAt) saveSession({ ...session, startedAt: Date.now() });
  $('viewer-url').value = session.viewerUrl;
  $('counter').textContent = '-';
  polls = loadPolls();
  renderPolls();
  questions = loadQuestions();
  renderQuestions();
  quizPanel.start(session);

  realtime = createRealtime({
    mqttLib: window.mqtt,
    endpoint: config.iotEndpoint,
    region: config.region,
    clientId: masterClientId(session.sessionId),
    getCredentials: async () => (await presenterCredentials()).credentials,
    subscriptions: [
      voteTopic(session.sessionId),
      questionTopic(session.sessionId),
      suggestionTopic(session.sessionId),
      answerTopic(session.sessionId),
    ],
    onMessage: handleRealtimeMessage,
    onStatus: (status) => {
      $('status-dot').className = `dot ${status}`;
      // Re-assert the retained messages on every (re)connection so late viewers always get them
      if (status === 'connected') {
        publishState();
        publishPoll();
        publishQuiz();
      }
    },
  });
  await realtime.connect();
  await deckView.load(session.deck);
  setLaser(false);
  setPanelAndRead(panelTab);
  startStats();
  clearInterval(notesTimer);
  notesTimer = setInterval(updateNotesTimer, NOTES_TICK_MS);
  updateNotesTimer();
  await goTo(slideIndex);
}

async function endSession() {
  if (!window.confirm('End this session for all viewers?')) return;
  await fullscreen.exit().catch(() => {});
  setLaser(false);
  pointerSender.stop();
  stopStats();
  clearInterval(notesTimer);
  notesTimer = null;
  await realtime.publish(pollTopic(session.sessionId), '', { retain: true }).catch(() => {});
  await realtime.publish(quizTopic(session.sessionId), '', { retain: true }).catch(() => {});
  quizPanel.stop();
  await realtime.publish(stateTopic(session.sessionId), '', { retain: true }).catch(() => {});
  await realtime.disconnect();
  realtime = null;
  saveSession(null);
  slideIndex = 0;
  showView('start-view');
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  $('login-error').textContent = '';
  try {
    saveTokens(await login(config, $('email').value.trim(), $('password').value));
    $('password').value = '';
    showView('start-view');
  } catch (error) {
    $('login-error').textContent = error instanceof AuthError ? error.message : 'Could not sign in.';
  } finally {
    button.disabled = false;
  }
});

$('start-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const deck = $('deck').value.trim();
  const code = $('session-code').value.trim();
  $('start-error').textContent = '';
  if (!DECK_PATTERN.test(deck)) {
    $('start-error').textContent = 'Deck names use lowercase letters, numbers and hyphens.';
    return;
  }
  if (code && !SESSION_ID_PATTERN.test(code)) {
    $('start-error').textContent = 'The fixed link code has exactly 10 lowercase letters or digits.';
    return;
  }
  event.submitter.disabled = true;
  try {
    const created = await createSession(deck, code);
    writeSetting(SESSION_CODE_PREFIX + deck, code);
    saveSession(created);
    slideIndex = 0;
    await startPresenting();
  } catch (error) {
    $('start-error').textContent = error.message;
    showView('start-view');
  } finally {
    event.submitter.disabled = false;
  }
});

$('deck').addEventListener('input', () => {
  $('session-code').value = rememberedCode($('deck').value.trim());
});
$('session-code').value = rememberedCode($('deck').value.trim());
$('sign-out').addEventListener('click', () => {
  saveTokens(null);
  credentialsCache = null;
  showView('login-view');
});
$('prev').addEventListener('click', () => goTo(slideIndex - 1));
$('next').addEventListener('click', () => goTo(slideIndex + 1));
$('fullscreen').hidden = !fullscreen.isSupported();
// Toolbar and panel buttons must not take keyboard focus, so arrows and space keep driving the slides
for (const area of [document.querySelector('.toolbar'), $('side-panel')]) {
  area.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault();
  });
}
$('fullscreen').addEventListener('click', toggleFullscreen);
$('laser').addEventListener('click', toggleLaser);
for (const name of PANEL_TABS) {
  $(`${name}-toggle`).addEventListener('click', () => togglePanel(name));
  $(`tab-${name}`).addEventListener('click', () => setPanelAndRead(name));
}
$('notes-smaller').addEventListener('click', () => setNotesFont(notesFont - NOTES_FONT_STEP));
$('notes-larger').addEventListener('click', () => setNotesFont(notesFont + NOTES_FONT_STEP));
setNotesFont(notesFont);
POLL_TEMPLATES.forEach((template, index) => {
  const option = element('option', '', template.name);
  option.value = String(index);
  $('poll-template').append(option);
});
$('poll-template').addEventListener('change', fillPollTemplate);
$('poll-form').addEventListener('submit', submitPoll);
$('polls-view').addEventListener('click', handlePollAction);
$('questions-view').addEventListener('click', handleQuestionAction);
$('questions-pt').addEventListener('click', () => setPortuguese(!showPortuguese));
setPortuguese(showPortuguese);
$('copy').addEventListener('click', () => navigator.clipboard.writeText($('viewer-url').value));
$('end').addEventListener('click', endSession);
document.addEventListener('keydown', handleKey);

async function init() {
  if (!tokens) return showView('login-view');
  try {
    await validIdToken();
  } catch {
    return showView('login-view');
  }
  if (session) {
    // Resume after a page reload: the retained state is published again on connect
    try {
      return await startPresenting();
    } catch {
      saveSession(null);
    }
  }
  showView('start-view');
}

init();
