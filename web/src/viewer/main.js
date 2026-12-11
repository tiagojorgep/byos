import { config } from '/shared/config.js';
import { getCredentials } from '/shared/cognito.js';
import { createDeckView } from '/shared/deck.js';
import * as fullscreen from '/shared/fullscreen.js';
import { createPointerWatchdog } from '/shared/laser.js';
import { decodePoll, encodeVote, randomId } from '/shared/polls.js';
import { COUNTRY_SUGGESTIONS, cleanField, encodeQuestion, validateQuestionDraft } from '/shared/questions.js';
import {
  SESSION_ID_PATTERN,
  answerTopic,
  quizTopic,
  decodePointer,
  decodeState,
  pointerTopic,
  pollTopic,
  questionTopic,
  stateTopic,
  viewerClientId,
  voteTopic,
} from '/shared/protocol.js';
import { createRealtime } from '/shared/realtime.js';
import { createQuizView } from '/viewer/quiz-view.js';

const IDENTITY_KEY = 'rp_identity_id';
const VOTER_PREFIX = 'rp_voter:';
const VOTE_PREFIX = 'rp_vote:';
const CREDENTIALS_MARGIN_MS = 120_000;
const ASKER_KEY = 'rp_asker';
const ASK_COOLDOWN_MS = 15_000;

const $ = (id) => document.getElementById(id);
const overlay = $('overlay');
const badge = $('badge');
const fullscreenPrompt = $('fullscreen-prompt');
const fullscreenButton = $('fullscreen-button');
const deckView = createDeckView($('deck-frame'));

let credentialsCache = null;
let latestState = null;
let applying = false;
let promptDismissed = false;
let realtime = null;
let sessionId = null;
let voterId = null;
let poll = null;
let myVote = null;
let pollMinimized = false;
let sending = false;
let pollNote = '';
let lastAskAt = 0;
let quizView = null;
// ?screen turns this page into the projector view: the quiz shows without buttons and the ? button is hidden
const screenMode = new URLSearchParams(window.location.search).has('screen');

// localStorage can be unavailable (private mode, blocked storage); values then last for the page only
function readStored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Keep the value in memory only
  }
}

// The prompt is shown once, on the first slide. Afterwards a small button allows re-entering.
function updateFullscreenControls() {
  const available = fullscreen.isSupported() && overlay.hidden && !fullscreen.isActive();
  const cardOpen = Boolean(poll && !pollMinimized) || !$('ask-card').hidden;
  fullscreenPrompt.hidden = !available || promptDismissed || cardOpen;
  fullscreenButton.hidden = !available || !promptDismissed;
}

function enterFullscreen() {
  promptDismissed = true;
  fullscreen.enter(document.documentElement).catch(() => {}).finally(updateFullscreenControls);
}

function showOverlay(message) {
  overlay.textContent = message;
  overlay.hidden = false;
  // No questions while there is no presentation on screen (before it starts, after it ends)
  $('ask-card').hidden = true;
  updateAskButton();
}

// The anonymous identity is cached so repeat visits reuse it instead of creating new ones
async function anonymousCredentials() {
  if (credentialsCache && credentialsCache.expiresAt - Date.now() > CREDENTIALS_MARGIN_MS) {
    return credentialsCache.credentials;
  }
  const cachedId = readStored(IDENTITY_KEY);
  try {
    credentialsCache = await getCredentials(config, { identityId: cachedId });
  } catch (error) {
    if (!cachedId) throw error;
    try {
      localStorage.removeItem(IDENTITY_KEY);
    } catch {
      // Nothing cached to remove
    }
    credentialsCache = await getCredentials(config);
  }
  writeStored(IDENTITY_KEY, credentialsCache.identityId);
  return credentialsCache.credentials;
}

// Applies only the newest state, one at a time, so slow deck loads never show stale slides
async function applyLatest() {
  if (applying) return;
  applying = true;
  try {
    while (latestState) {
      const state = latestState;
      latestState = null;
      if (deckView.deck !== state.deck) await deckView.load(state.deck);
      deckView.show(state.slide);
      overlay.hidden = true;
    }
    updateAskButton();
  } catch {
    showOverlay('Could not load the presentation.');
  } finally {
    applying = false;
  }
}

const hidePointer = () => deckView.showPointer({ x: 0, y: 0, on: false });
// QoS 0 pointer messages can be lost, so the dot disappears when updates stop
const pointerWatchdog = createPointerWatchdog(hidePointer);

function handlePointer(payload) {
  const position = decodePointer(payload);
  if (!position || !deckView.deck) return;
  deckView.showPointer(position);
  pointerWatchdog.seen(position);
}

// Audience polls: one card at the bottom of the screen. Each device keeps a random voter id, so the
// presenter counts one vote per device; tapping another option while voting is open changes the vote.
function voteKey(pollId) {
  return `${VOTE_PREFIX}${sessionId}:${pollId}`;
}

function renderPoll() {
  const card = $('poll-card');
  card.hidden = !poll || pollMinimized;
  $('poll-reopen').hidden = !poll || !pollMinimized;
  updateAskButton();
  updateFullscreenControls();
  if (!poll) return;
  $('poll-status').textContent = poll.open ? 'Live poll' : 'Voting closed';
  $('poll-question').textContent = poll.question;
  const list = $('poll-options');
  list.replaceChildren(
    ...poll.options.map((option, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = index === myVote ? 'poll-option chosen' : 'poll-option';
      button.textContent = option;
      button.disabled = !poll.open || sending;
      button.setAttribute('aria-pressed', String(index === myVote));
      button.addEventListener('click', () => vote(index));
      return button;
    }),
  );
  let note = pollNote;
  if (!note) {
    if (!poll.open) note = myVote === null ? 'The presenter closed this poll.' : 'Thanks for voting.';
    else note = myVote === null ? 'Tap one option.' : 'Vote sent. You can change it while the poll is open.';
  }
  $('poll-note').textContent = note;
}

function handlePoll(payload) {
  const message = decodePoll(payload);
  if (!message) return;
  if (message.type === 'none') {
    poll = null;
  } else {
    if (!poll || poll.id !== message.id) {
      // A new poll always pops up, even if the previous one was minimized
      pollMinimized = false;
      pollNote = '';
      const saved = readStored(voteKey(message.id));
      myVote = saved !== null && Number(saved) < message.options.length ? Number(saved) : null;
    }
    poll = message;
  }
  renderPoll();
}

async function vote(index) {
  if (!poll || !poll.open || !realtime || sending) return;
  sending = true;
  pollNote = 'Sending...';
  renderPoll();
  const pollId = poll.id;
  try {
    await realtime.publish(voteTopic(sessionId), encodeVote({ poll: pollId, option: index, voter: voterId }), { qos: 1 });
    writeStored(voteKey(pollId), String(index));
    if (poll && poll.id === pollId) myVote = index;
    pollNote = '';
  } catch {
    pollNote = 'Could not send your vote. Try again.';
  } finally {
    sending = false;
    renderPoll();
  }
}

// Audience questions: the ? button opens a form; the question goes to the presenter only.
// Name and country are remembered on this device for the next question.
function openAsk() {
  try {
    const saved = JSON.parse(readStored(ASKER_KEY) || 'null');
    if (saved && !$('ask-name').value) $('ask-name').value = saved.name || '';
    if (saved && !$('ask-country').value) $('ask-country').value = saved.country || '';
  } catch {
    // Nothing remembered
  }
  $('ask-error').textContent = '';
  $('ask-sent').hidden = true;
  $('ask-form').hidden = false;
  $('ask-card').hidden = false;
  updateAskButton();
  const first = ['ask-name', 'ask-country', 'ask-text'].find((id) => !$(id).value.trim());
  $(first || 'ask-text').focus();
}

function closeAsk() {
  $('ask-card').hidden = true;
  updateAskButton();
}

// The ? button shows only while the presentation is on screen, and steps aside while the poll card or the
// question form is open
function updateAskButton() {
  $('ask-button').hidden = !overlay.hidden || !$('ask-card').hidden || !$('poll-card').hidden;
  updateFullscreenControls();
}

async function sendQuestion(event) {
  event.preventDefault();
  const draft = {
    name: cleanField($('ask-name').value),
    country: cleanField($('ask-country').value),
    text: cleanField($('ask-text').value),
  };
  const error = validateQuestionDraft(draft);
  const waitMs = lastAskAt + ASK_COOLDOWN_MS - Date.now();
  if (error || waitMs > 0 || !realtime) {
    $('ask-error').textContent = error || (waitMs > 0 ? `Please wait ${Math.ceil(waitMs / 1000)} s before sending another question.` : 'Not connected yet.');
    return;
  }
  const submit = $('ask-submit');
  submit.disabled = true;
  $('ask-error').textContent = '';
  try {
    const question = { id: randomId(8), asker: voterId, ...draft };
    await realtime.publish(questionTopic(sessionId), encodeQuestion(question), { qos: 1 });
    lastAskAt = Date.now();
    writeStored(ASKER_KEY, JSON.stringify({ name: draft.name, country: draft.country }));
    $('ask-text').value = '';
    $('ask-form').hidden = true;
    $('ask-sent').hidden = false;
  } catch {
    $('ask-error').textContent = 'Could not send your question. Try again.';
  } finally {
    submit.disabled = false;
  }
}

function handleMessage(topic, payload) {
  if (topic.endsWith('/pointer')) {
    handlePointer(payload);
    return;
  }
  if (topic.endsWith('/poll')) {
    handlePoll(payload);
    return;
  }
  if (topic.endsWith('/quiz')) {
    quizView?.handle(payload);
    return;
  }
  const state = decodeState(payload);
  if (!state) return;
  if (state.type === 'ended') {
    latestState = null;
    hidePointer();
    poll = null;
    renderPoll();
    showOverlay('The presentation has ended.');
    return;
  }
  latestState = state;
  applyLatest();
}

fullscreenPrompt.addEventListener('click', enterFullscreen);
fullscreenButton.addEventListener('click', enterFullscreen);
fullscreen.onChange(updateFullscreenControls);
$('poll-minimize').addEventListener('click', () => {
  pollMinimized = true;
  renderPoll();
});
$('ask-button').addEventListener('click', openAsk);
$('ask-cancel').addEventListener('click', closeAsk);
$('ask-close').addEventListener('click', closeAsk);
$('ask-again').addEventListener('click', openAsk);
$('ask-form').addEventListener('submit', sendQuestion);
for (const id of ['ask-name', 'ask-country', 'ask-text']) {
  $(id).addEventListener('input', () => ($('ask-error').textContent = ''));
}
$('ask-text').addEventListener('input', () => {
  $('ask-count').textContent = `${$('ask-text').value.length} / 500`;
});
for (const country of COUNTRY_SUGGESTIONS) {
  const option = document.createElement('option');
  option.value = country;
  $('countries').append(option);
}
$('poll-reopen').addEventListener('click', () => {
  pollMinimized = false;
  renderPoll();
});

function init() {
  const match = window.location.pathname.match(/^\/p\/([a-z0-9]+)\/?$/);
  if (!match || !SESSION_ID_PATTERN.test(match[1])) {
    showOverlay('Invalid presentation link.');
    return;
  }
  sessionId = match[1];
  voterId = readStored(VOTER_PREFIX + sessionId);
  if (!/^[a-z0-9]{12}$/.test(voterId || '')) {
    voterId = randomId(12);
    writeStored(VOTER_PREFIX + sessionId, voterId);
  }
  showOverlay('Waiting for the presenter...');
  if (screenMode) document.body.classList.add('screen-mode');
  quizView = createQuizView({
    root: $('quiz-layer'),
    sessionId,
    playerId: voterId,
    screen: screenMode,
    publish: (payload) => (realtime ? realtime.publish(answerTopic(sessionId), payload, { qos: 1 }) : Promise.reject(new Error('Not connected.'))),
    readStored,
    writeStored,
    defaultName: () => {
      try {
        return JSON.parse(readStored(ASKER_KEY) || 'null')?.name || '';
      } catch {
        return '';
      }
    },
  });

  realtime = createRealtime({
    mqttLib: window.mqtt,
    endpoint: config.iotEndpoint,
    region: config.region,
    clientId: viewerClientId(sessionId),
    getCredentials: anonymousCredentials,
    subscriptions: [stateTopic(sessionId), pointerTopic(sessionId), pollTopic(sessionId), quizTopic(sessionId)],
    onMessage: handleMessage,
    onStatus: (status) => {
      badge.hidden = status === 'connected';
      badge.textContent = status === 'reconnecting' ? 'Reconnecting...' : 'Connecting...';
    },
  });
  realtime.connect();
}

init();
