import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as fullscreen from '../../src/shared/fullscreen.js';

// Fake document implementing either the standard or the webkit-prefixed API
function fakeDocument({ prefixed = false, enabled = true } = {}) {
  const doc = { listeners: [], calls: [] };
  const element = {};
  if (prefixed) {
    doc.webkitFullscreenEnabled = enabled;
    doc.webkitFullscreenElement = null;
    element.webkitRequestFullscreen = () => {
      doc.calls.push('enter');
      doc.webkitFullscreenElement = element;
    };
    doc.webkitExitFullscreen = () => {
      doc.calls.push('exit');
      doc.webkitFullscreenElement = null;
    };
  } else {
    doc.fullscreenEnabled = enabled;
    doc.fullscreenElement = null;
    element.requestFullscreen = async (options) => {
      doc.calls.push(`enter:${options.navigationUI}`);
      doc.fullscreenElement = element;
    };
    doc.exitFullscreen = async () => {
      doc.calls.push('exit');
      doc.fullscreenElement = null;
    };
  }
  doc.addEventListener = (name) => doc.listeners.push(name);
  return { doc, element };
}

test('unsupported when the browser exposes no fullscreen API (iPhone)', () => {
  assert.equal(fullscreen.isSupported({}), false);
  assert.equal(fullscreen.isSupported(fakeDocument({ enabled: false }).doc), false);
});

for (const prefixed of [false, true]) {
  const label = prefixed ? 'webkit-prefixed API (iPad Safari)' : 'standard API';

  test(`toggle enters and exits with the ${label}`, async () => {
    const { doc, element } = fakeDocument({ prefixed });

    assert.equal(fullscreen.isSupported(doc), true);
    await fullscreen.toggle(element, doc);
    assert.equal(fullscreen.isActive(doc), true);
    await fullscreen.toggle(element, doc);
    assert.equal(fullscreen.isActive(doc), false);
    assert.equal(doc.calls.at(-1), 'exit');
  });
}

test('standard API hides the navigation UI', async () => {
  const { doc, element } = fakeDocument();

  await fullscreen.enter(element);

  assert.deepEqual(doc.calls, ['enter:hide']);
});

test('exit is a no-op when not in fullscreen', async () => {
  const { doc } = fakeDocument();

  await fullscreen.exit(doc);

  assert.deepEqual(doc.calls, []);
});

test('change listener covers both event names', () => {
  const { doc } = fakeDocument();

  fullscreen.onChange(() => {}, doc);

  assert.deepEqual(doc.listeners, ['fullscreenchange', 'webkitfullscreenchange']);
});
