import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DECK_PATTERN,
  SESSION_ID_PATTERN,
  decodeState,
  encodeState,
  masterClientId,
  stateTopic,
  viewerClientId,
} from '../../src/shared/protocol.js';

test('topics and client ids follow the IAM and presence conventions', () => {
  assert.equal(stateTopic('abcde12345'), 'presentation/abcde12345/state');
  assert.equal(masterClientId('abcde12345'), 'master-abcde12345');
  // Same format the presence tracker parses: viewer-{session}-{suffix}
  assert.match(viewerClientId('abcde12345'), /^viewer-abcde12345-[a-z0-9]{8}$/);
});

test('viewer client ids are unique per call', () => {
  assert.notEqual(viewerClientId('abcde12345'), viewerClientId('abcde12345'));
});

test('state round trip', () => {
  const payload = encodeState({ deck: 'intro-v1', slide: 3 }, 1000);

  assert.deepEqual(decodeState(payload), { type: 'state', deck: 'intro-v1', slide: 3, ts: 1000 });
});

test('empty payload means the session ended', () => {
  assert.deepEqual(decodeState(''), { type: 'ended' });
});

for (const [name, payload] of [
  ['invalid json', '{nope'],
  ['null', 'null'],
  ['bad deck name', '{"deck":"../x","slide":1}'],
  ['negative slide', '{"deck":"intro","slide":-1}'],
  ['fractional slide', '{"deck":"intro","slide":1.5}'],
  ['missing slide', '{"deck":"intro"}'],
]) {
  test(`malformed state is rejected: ${name}`, () => {
    assert.equal(decodeState(payload), null);
  });
}

test('id patterns', () => {
  assert.ok(SESSION_ID_PATTERN.test('abcde12345'));
  assert.ok(!SESSION_ID_PATTERN.test('ABCDE12345'));
  assert.ok(DECK_PATTERN.test('intro-v1'));
  assert.ok(!DECK_PATTERN.test('intro/v1'));
});
