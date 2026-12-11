import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { DECK_PATTERN } from '../../src/shared/protocol.js';

// Checks every deck in web/src/decks against the deck convention documented in the README
const DECKS_DIR = new URL('../../src/decks/', import.meta.url);
const SLIDE_TAG = /<section\s+class="slide"/g;

const decks = readdirSync(DECKS_DIR)
  .filter((file) => file.endsWith('.html'))
  .map((file) => ({ name: file.replace(/\.html$/, ''), html: readFileSync(new URL(file, DECKS_DIR), 'utf8') }));

// Comments may mention the tag while describing the convention, so they are ignored
const withoutComments = (html) => html.replace(/<!--[\s\S]*?-->/g, '');
const slideCount = (html) => (withoutComments(html).match(SLIDE_TAG) || []).length;

test('there is at least one deck', () => {
  assert.ok(decks.length > 0);
});

for (const { name, html } of decks) {
  test(`deck ${name}: file name is a valid deck name`, () => {
    assert.match(name, DECK_PATTERN);
  });

  test(`deck ${name}: has slides`, () => {
    assert.ok(slideCount(html) > 0);
  });

  test(`deck ${name}: is self-contained, with no scripts or external requests`, () => {
    const body = withoutComments(html);
    assert.doesNotMatch(body, /<script\b/i);
    assert.doesNotMatch(body, /\b(?:src|href)\s*=\s*["']?https?:/i);
    assert.doesNotMatch(body, /url\(\s*["']?https?:/i);
  });
}

test('the bedrock-44k deck has the same slides in English and Portuguese', () => {
  const english = decks.find((deck) => deck.name === 'bedrock-44k-en');
  const portuguese = decks.find((deck) => deck.name === 'bedrock-44k-pt');
  assert.ok(english && portuguese);
  assert.equal(slideCount(english.html), slideCount(portuguese.html));
});

test('every bedrock-44k slide has speaker notes, in both languages', () => {
  for (const name of ['bedrock-44k-en', 'bedrock-44k-pt']) {
    const { html } = decks.find((deck) => deck.name === name);
    const notes = withoutComments(html).match(/<aside class="notes">[^<]+<\/aside>/g) || [];
    assert.equal(notes.length, slideCount(html), name);
  }
});
