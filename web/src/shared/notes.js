// Speaker notes: read from the deck (<aside class="notes"> inside each slide) and shown only to the presenter,
// in a panel beside the deck. Nothing here travels over MQTT: viewers never receive the notes.

const MAX_NOTES_LENGTH = 8000;
export const NOTES_FONT_MIN = 14;
export const NOTES_FONT_MAX = 40;
export const NOTES_FONT_DEFAULT = 20;

// Keeps the notes text size in range; anything invalid falls back to the default
export function clampFontSize(size) {
  if (!Number.isFinite(size) || size <= 0) return NOTES_FONT_DEFAULT;
  return Math.min(Math.max(Math.round(size), NOTES_FONT_MIN), NOTES_FONT_MAX);
}

// 65000 -> "01:05", 3725000 -> "1:02:05"
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

// Splits notes into plain text and [placeholder] segments, so placeholders can be highlighted
// without building HTML from deck text
export function splitPlaceholders(text) {
  const segments = [];
  const pattern = /\[[^\]\n]{1,200}\]/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) segments.push({ text: text.slice(last, match.index), placeholder: false });
    segments.push({ text: match[0], placeholder: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last), placeholder: false });
  return segments;
}

// Normalizes the whitespace of the deck markup into readable paragraphs
export function cleanNotes(raw) {
  return (raw || '')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n')
    .slice(0, MAX_NOTES_LENGTH);
}

// First sentence of the next slide's notes, as a cue for the transition
export function preview(text, maxLength = 160) {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}

// Fills an element with notes text, highlighting [placeholders], using text nodes only
export function renderNotes(element, text, emptyMessage) {
  element.replaceChildren();
  if (!text) {
    element.textContent = emptyMessage;
    element.classList.add('empty');
    return;
  }
  element.classList.remove('empty');
  for (const segment of splitPlaceholders(text)) {
    if (segment.placeholder) {
      const mark = document.createElement('mark');
      mark.textContent = segment.text;
      element.appendChild(mark);
    } else {
      element.appendChild(document.createTextNode(segment.text));
    }
  }
}
