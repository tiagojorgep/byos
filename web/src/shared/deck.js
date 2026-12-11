// Renders a deck inside an iframe and shows one slide at a time.
//
// Deck convention: a standalone HTML file at /decks/{name}.html whose slides are
// <section class="slide"> elements. The slide index is the element position (0-based).
//
// The laser dot is drawn inside the deck document, so it stays visible when the
// iframe itself is the fullscreen element.
//
// Speaker notes live in an <aside class="notes"> inside each slide. They are always hidden in the
// deck view and read through notesAt(), so only the presenter page shows them.

import { cleanNotes } from './notes.js';
import { DECK_PATTERN } from './protocol.js';

const INJECTED_STYLE = `
  .slide[hidden] { display: none !important; }
  .slide > aside.notes { display: none !important; }
  #rp-laser {
    position: fixed;
    left: 0;
    top: 0;
    width: 18px;
    height: 18px;
    margin: -9px 0 0 -9px;
    border-radius: 50%;
    background: #ff1f3d;
    box-shadow: 0 0 10px 4px rgba(255, 31, 61, 0.65);
    pointer-events: none;
    z-index: 2147483647;
    transition: left 90ms linear, top 90ms linear;
  }
  html.rp-laser-on, html.rp-laser-on * { cursor: none !important; }
`;

export function createDeckView(iframe, { onKey = () => {}, onPointer = () => {} } = {}) {
  let slides = [];
  let notes = [];
  let currentDeck = null;
  let laser = null;

  function attachPointerEvents(doc) {
    const viewport = doc.documentElement;
    doc.addEventListener('pointermove', (event) => {
      onPointer({ x: event.clientX / viewport.clientWidth, y: event.clientY / viewport.clientHeight, on: true });
    });
    doc.addEventListener('pointerleave', () => onPointer({ x: 0, y: 0, on: false }));
  }

  function load(deck) {
    if (!DECK_PATTERN.test(deck)) {
      return Promise.reject(new Error('Invalid deck name.'));
    }
    return new Promise((resolve, reject) => {
      iframe.onload = () => {
        const doc = iframe.contentDocument;
        slides = Array.from(doc.querySelectorAll('section.slide'));
        notes = slides.map((slide) => cleanNotes(slide.querySelector(':scope > aside.notes')?.textContent));
        if (slides.length === 0) {
          reject(new Error('Deck has no slides.'));
          return;
        }
        const style = doc.createElement('style');
        style.textContent = INJECTED_STYLE;
        doc.head.appendChild(style);
        laser = doc.createElement('div');
        laser.id = 'rp-laser';
        laser.hidden = true;
        doc.body.appendChild(laser);
        doc.addEventListener('keydown', onKey);
        attachPointerEvents(doc);
        currentDeck = deck;
        show(0);
        resolve(slides.length);
      };
      iframe.onerror = () => reject(new Error('Deck failed to load.'));
      // Always fetch the current deck: a cached copy would show slides from before the last deploy
      iframe.src = `/decks/${deck}.html?v=${Date.now()}`;
    });
  }

  // Shows the slide at index (clamped to the deck) and returns the index actually shown
  function show(index) {
    if (slides.length === 0) return 0;
    const bounded = Math.min(Math.max(index, 0), slides.length - 1);
    slides.forEach((slide, position) => {
      slide.hidden = position !== bounded;
    });
    return bounded;
  }

  function showPointer({ x, y, on }) {
    if (!laser) return;
    laser.hidden = !on;
    if (on) {
      laser.style.left = `${x * 100}%`;
      laser.style.top = `${y * 100}%`;
    }
  }

  // Hides the system cursor over the deck while the presenter uses the laser
  function setLaserMode(enabled) {
    iframe.contentDocument?.documentElement.classList.toggle('rp-laser-on', enabled);
  }

  // Notes of the slide at index, or '' when it has none or the index is outside the deck
  function notesAt(index) {
    return notes[index] ?? '';
  }

  return {
    load,
    show,
    notesAt,
    showPointer,
    setLaserMode,
    get deck() {
      return currentDeck;
    },
    get count() {
      return slides.length;
    },
  };
}
