// Live audience questions over MQTT, with no backend code.
//
// - A viewer publishes a question on presentation/{sid}/question (QoS 1, not retained).
// - Only the presenter's browser subscribes to it and keeps the list, so questions never reach
//   other viewers.
//
// Questions come from anonymous viewers: every field is checked strictly and the presenter page
// only ever renders them as text.

export const QUESTION_ID_PATTERN = /^[a-z0-9]{8}$/;
export const ASKER_ID_PATTERN = /^[a-z0-9]{12}$/;
export const MAX_NAME_LENGTH = 60;
export const MAX_COUNTRY_LENGTH = 56;
export const MAX_QUESTION_LENGTH = 500;
export const MAX_QUESTIONS = 300;
const MAX_PAYLOAD_LENGTH = 2048;

// Trims and collapses whitespace (line breaks included)
export function cleanField(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

// Returns an error message for the viewer, or null when the question can be sent
export function validateQuestionDraft({ name, country, text }) {
  if (!name) return 'Write your name.';
  if (name.length > MAX_NAME_LENGTH) return `Keep your name under ${MAX_NAME_LENGTH} characters.`;
  if (!country) return 'Write your country.';
  if (country.length > MAX_COUNTRY_LENGTH) return `Keep the country under ${MAX_COUNTRY_LENGTH} characters.`;
  if (!text) return 'Write your question.';
  if (text.length > MAX_QUESTION_LENGTH) return `Keep the question under ${MAX_QUESTION_LENGTH} characters.`;
  return null;
}

export function encodeQuestion({ id, asker, name, country, text }) {
  return JSON.stringify({ id, asker, name, country, text });
}

// Returns {id, asker, name, country, text} or null for malformed payloads
export function decodeQuestion(payload) {
  if (typeof payload !== 'string' || payload.length > MAX_PAYLOAD_LENGTH) return null;
  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object') return null;
  const { id, asker, name, country, text } = data;
  const strings = [id, asker, name, country, text].every((value) => typeof value === 'string');
  if (!strings || !QUESTION_ID_PATTERN.test(id) || !ASKER_ID_PATTERN.test(asker)) return null;
  const question = { id, asker, name: cleanField(name), country: cleanField(country), text: cleanField(text) };
  return validateQuestionDraft(question) ? null : question;
}

// Adds a received question to the presenter's list (newest first). Returns true when it was added.
// Repeated deliveries (QoS 1 can deliver twice) are ignored, and the list is capped.
export function addQuestion(list, question, receivedAt = Date.now()) {
  if (!question || list.some((item) => item.id === question.id)) return false;
  list.unshift({ ...question, receivedAt, answered: false });
  if (list.length > MAX_QUESTIONS) list.length = MAX_QUESTIONS;
  return true;
}

// Pending questions first (oldest first, in the order they were asked), then the answered ones
export function orderQuestions(list) {
  const byTime = (a, b) => a.receivedAt - b.receivedAt;
  return [...list.filter((item) => !item.answered).sort(byTime), ...list.filter((item) => item.answered).sort(byTime)];
}

// Answer suggestions: the answer suggester function (Amazon Bedrock) publishes one per question on
// presentation/{sid}/suggestion. status is "ok", "limit" (session budget spent) or "unavailable".
export const SUGGESTION_TIMEOUT_MS = 45_000;
const SUGGESTION_STATUSES = ['ok', 'limit', 'unavailable'];
const GROUNDING = ['talk', 'partial', 'none'];
const SPEAKERS = ['Luiz', 'Tiago', 'Matheus', 'Any'];

// Returns the suggestion or null for malformed payloads. Model output is checked like any other input.
export function decodeSuggestion(payload) {
  if (typeof payload !== 'string' || payload.length > 12_000) return null;
  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object') return null;
  if (typeof data.question_id !== 'string' || !QUESTION_ID_PATTERN.test(data.question_id)) return null;
  if (!SUGGESTION_STATUSES.includes(data.status)) return null;
  if (data.status !== 'ok') return { questionId: data.question_id, status: data.status };
  const text = (value, max) => typeof value === 'string' && value.length <= max;
  const optionalText = (value, max) => value === undefined || text(value, max);
  const points = (value) =>
    value === undefined || (Array.isArray(value) && value.length <= 3 && value.every((point) => text(point, 200)));
  const valid =
    optionalText(data.language, 40) &&
    optionalText(data.question_en, 700) &&
    optionalText(data.question_pt, 700) &&
    optionalText(data.answer_pt, 1000) &&
    points(data.key_points_pt) &&
    text(data.answer, 1000) &&
    data.answer.trim() !== '' &&
    GROUNDING.includes(data.grounded) &&
    SPEAKERS.includes(data.speaker) &&
    (data.caveat === undefined || text(data.caveat, 400)) &&
    Array.isArray(data.key_points ?? []) &&
    (data.key_points ?? []).length <= 3 &&
    (data.key_points ?? []).every((point) => text(point, 200)) &&
    Array.isArray(data.slides ?? []) &&
    (data.slides ?? []).length <= 4 &&
    (data.slides ?? []).every((slide) => Number.isInteger(slide) && slide >= 1 && slide <= 200);
  if (!valid) return null;
  return {
    questionId: data.question_id,
    status: 'ok',
    answer: data.answer,
    keyPoints: data.key_points ?? [],
    slides: data.slides ?? [],
    grounded: data.grounded,
    speaker: data.speaker,
    caveat: data.caveat ?? '',
    // Translations (empty when the model did not send them)
    language: data.language ?? '',
    questionEn: data.question_en ?? '',
    questionPt: data.question_pt ?? '',
    answerPt: data.answer_pt ?? '',
    keyPointsPt: data.key_points_pt ?? [],
  };
}

// What the presenter sees under a question: the suggestion, or why there is none yet
export function suggestionState(item, now = Date.now()) {
  if (item.suggestion) return item.suggestion.status;
  return now - item.receivedAt < SUGGESTION_TIMEOUT_MS ? 'pending' : 'unavailable';
}

// Suggestions for the country field; any other text is accepted
export const COUNTRY_SUGGESTIONS = [
  'Argentina', 'Australia', 'Brazil', 'Canada', 'Chile', 'China', 'Colombia', 'France', 'Germany', 'India',
  'Ireland', 'Israel', 'Italy', 'Japan', 'Mexico', 'Netherlands', 'Peru', 'Portugal', 'Singapore',
  'South Korea', 'Spain', 'Sweden', 'Switzerland', 'United Kingdom', 'United States', 'Uruguay',
];
