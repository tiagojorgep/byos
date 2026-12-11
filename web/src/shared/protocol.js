// Shared contract between master and viewer: ids, topics and message format.

export const SESSION_ID_PATTERN = /^[a-z0-9]{10}$/;
export const DECK_PATTERN = /^[a-z0-9-]{1,64}$/;
const CLIENT_SUFFIX_LENGTH = 8;
const CLIENT_SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function stateTopic(sessionId) {
  return `presentation/${sessionId}/state`;
}

export function pointerTopic(sessionId) {
  return `presentation/${sessionId}/pointer`;
}

// Audience polls: the presenter publishes the poll on screen (retained), viewers publish votes
export function pollTopic(sessionId) {
  return `presentation/${sessionId}/poll`;
}

export function voteTopic(sessionId) {
  return `presentation/${sessionId}/vote`;
}

// Audience questions: viewers publish, only the presenter subscribes
export function questionTopic(sessionId) {
  return `presentation/${sessionId}/question`;
}

// Answer suggestions from Amazon Bedrock, published by the answer suggester function to the presenter only
export function suggestionTopic(sessionId) {
  return `presentation/${sessionId}/suggestion`;
}

// End-of-talk quiz: the presenter publishes the game state (retained), players publish joins and answers
export function quizTopic(sessionId) {
  return `presentation/${sessionId}/quiz`;
}

export function answerTopic(sessionId) {
  return `presentation/${sessionId}/answer`;
}

// Client id formats are enforced by the IAM roles and parsed by the presence tracker
export function masterClientId(sessionId) {
  return `master-${sessionId}`;
}

export function viewerClientId(sessionId, randomValues = crypto.getRandomValues.bind(crypto)) {
  const bytes = randomValues(new Uint8Array(CLIENT_SUFFIX_LENGTH));
  const suffix = Array.from(bytes, (byte) => CLIENT_SUFFIX_ALPHABET[byte % CLIENT_SUFFIX_ALPHABET.length]).join('');
  return `viewer-${sessionId}-${suffix}`;
}

export function encodeState({ deck, slide }, now = Date.now()) {
  return JSON.stringify({ deck, slide, ts: now });
}

// Returns {type: 'ended'}, {type: 'state', deck, slide, ts} or null for malformed payloads.
// An empty retained message means the presenter ended the session.
export function decodeState(payload) {
  if (payload === '') {
    return { type: 'ended' };
  }
  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    return null;
  }
  const valid =
    data !== null &&
    typeof data === 'object' &&
    typeof data.deck === 'string' &&
    DECK_PATTERN.test(data.deck) &&
    Number.isInteger(data.slide) &&
    data.slide >= 0;
  return valid ? { type: 'state', deck: data.deck, slide: data.slide, ts: data.ts } : null;
}

// Laser pointer position, normalized to the deck viewport (0..1) so it fits any screen size
const POINTER_PRECISION = 10_000;

export function encodePointer({ x, y, on }) {
  if (!on) return JSON.stringify({ on: false });
  const round = (value) => Math.round(Math.min(Math.max(value, 0), 1) * POINTER_PRECISION) / POINTER_PRECISION;
  return JSON.stringify({ x: round(x), y: round(y), on: true });
}

// Returns {x, y, on} or null for malformed payloads
export function decodePointer(payload) {
  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object' || typeof data.on !== 'boolean') return null;
  if (!data.on) return { x: 0, y: 0, on: false };
  const inRange = (value) => typeof value === 'number' && value >= 0 && value <= 1;
  return inRange(data.x) && inRange(data.y) ? { x: data.x, y: data.y, on: true } : null;
}
