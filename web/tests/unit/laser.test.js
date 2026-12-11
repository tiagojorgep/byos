import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPointerSender, createPointerWatchdog } from '../../src/shared/laser.js';
import { decodePointer, encodePointer, pointerTopic } from '../../src/shared/protocol.js';

const at = (x, y) => ({ x, y, on: true });

function sender(options = { intervalMs: 50, keepaliveMs: 10_000 }) {
  const sent = [];
  return { sent, pointer: createPointerSender((position) => sent.push(position), options) };
}

test('moves inside one interval are coalesced into the latest position', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { sent, pointer } = sender();

  pointer.move(at(0.1, 0.1));
  pointer.move(at(0.2, 0.2));
  pointer.move(at(0.3, 0.3));
  t.mock.timers.tick(50);

  assert.deepEqual(sent, [at(0.3, 0.3)]);
  pointer.stop();
});

test('sending rate never exceeds one message per interval', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { sent, pointer } = sender();

  // 1 second of continuous movement at 100 Hz
  for (let step = 0; step < 100; step += 1) {
    pointer.move(at(step / 100, 0.5));
    t.mock.timers.tick(10);
  }

  assert.ok(sent.length <= 20, `sent ${sent.length} messages`);
  assert.ok(sent.length >= 18, `sent ${sent.length} messages`);
  pointer.stop();
});

test('hide is sent immediately and drops queued moves', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { sent, pointer } = sender();
  pointer.move(at(0.1, 0.1));
  t.mock.timers.tick(50);

  pointer.move(at(0.9, 0.9));
  pointer.hide();
  t.mock.timers.tick(100);

  assert.deepEqual(sent, [at(0.1, 0.1), { x: 0, y: 0, on: false }]);
});

test('hide does nothing when the pointer was never shown', () => {
  const { sent, pointer } = sender();

  pointer.hide();

  assert.deepEqual(sent, []);
});

test('keepalive repeats the last position while the pointer is still', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { sent, pointer } = sender({ intervalMs: 50, keepaliveMs: 1000 });
  pointer.move(at(0.4, 0.6));
  t.mock.timers.tick(50);

  // Keepalives at 1050 ms and 2050 ms
  t.mock.timers.tick(1000);
  t.mock.timers.tick(1100);

  assert.equal(sent.length, 3);
  assert.deepEqual(sent.at(-1), at(0.4, 0.6));
  pointer.stop();
  t.mock.timers.tick(5000);
  assert.equal(sent.length, 3);
});

test('watchdog fires when updates stop and resets on each update', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stale = 0;
  const watchdog = createPointerWatchdog(() => (stale += 1), 2500);

  watchdog.seen(at(0.5, 0.5));
  t.mock.timers.tick(2000);
  watchdog.seen(at(0.5, 0.5));
  t.mock.timers.tick(2000);
  assert.equal(stale, 0);

  t.mock.timers.tick(600);
  assert.equal(stale, 1);
});

test('watchdog is disarmed by an explicit hide', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stale = 0;
  const watchdog = createPointerWatchdog(() => (stale += 1), 2500);

  watchdog.seen(at(0.5, 0.5));
  watchdog.seen({ x: 0, y: 0, on: false });
  t.mock.timers.tick(5000);

  assert.equal(stale, 0);
});

test('pointer payload round trip with clamping and rounding', () => {
  assert.equal(pointerTopic('abcde12345'), 'presentation/abcde12345/pointer');
  assert.deepEqual(decodePointer(encodePointer(at(0.123456, 1.7))), at(0.1235, 1));
  assert.deepEqual(decodePointer(encodePointer({ x: 0.5, y: 0.5, on: false })), { x: 0, y: 0, on: false });
});

for (const [name, payload] of [
  ['invalid json', '{x'],
  ['null', 'null'],
  ['missing flag', '{"x":0.1,"y":0.1}'],
  ['out of range', '{"x":1.5,"y":0.1,"on":true}'],
  ['non numeric', '{"x":"a","y":0.1,"on":true}'],
]) {
  test(`malformed pointer is rejected: ${name}`, () => {
    assert.equal(decodePointer(payload), null);
  });
}
