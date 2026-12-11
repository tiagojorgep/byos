import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  NOTES_FONT_DEFAULT,
  NOTES_FONT_MAX,
  NOTES_FONT_MIN,
  clampFontSize,
  cleanNotes,
  formatElapsed,
  preview,
  splitPlaceholders,
} from '../../src/shared/notes.js';

test('elapsed time is shown as mm:ss, with hours only when needed', () => {
  assert.equal(formatElapsed(0), '00:00');
  assert.equal(formatElapsed(65_000), '01:05');
  assert.equal(formatElapsed(3_725_000), '1:02:05');
  assert.equal(formatElapsed(-5_000), '00:00');
});

test('placeholders are split out of the notes text', () => {
  assert.deepEqual(splitPlaceholders('We needed [value] and had [value].'), [
    { text: 'We needed ', placeholder: false },
    { text: '[value]', placeholder: true },
    { text: ' and had ', placeholder: false },
    { text: '[value]', placeholder: true },
    { text: '.', placeholder: false },
  ]);
  assert.deepEqual(splitPlaceholders('No placeholders'), [{ text: 'No placeholders', placeholder: false }]);
  assert.deepEqual(splitPlaceholders(''), []);
});

test('notes whitespace is normalized and paragraphs are kept', () => {
  assert.equal(cleanNotes('  Luiz.\n   "Hello"   there \n\n  Second  '), 'Luiz. "Hello" there\n\nSecond');
  assert.equal(cleanNotes(undefined), '');
  assert.equal(cleanNotes('x'.repeat(9000)).length, 8000);
});

test('preview keeps short text and cuts long text', () => {
  assert.equal(preview('Short cue.'), 'Short cue.');
  const cut = preview('a'.repeat(300), 20);
  assert.equal(cut.length, 20);
  assert.ok(cut.endsWith('…'));
  assert.equal(preview(''), '');
});

test('notes text size stays in range and falls back to the default', () => {
  assert.equal(clampFontSize(24), 24);
  assert.equal(clampFontSize(2), NOTES_FONT_MIN);
  assert.equal(clampFontSize(200), NOTES_FONT_MAX);
  assert.equal(clampFontSize(Number(null)), NOTES_FONT_DEFAULT);
  assert.equal(clampFontSize(Number('abc')), NOTES_FONT_DEFAULT);
  assert.equal(clampFontSize(21.6), 22);
});
