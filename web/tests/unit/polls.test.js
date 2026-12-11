import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_OPTIONS,
  POLL_TEMPLATES,
  decodePoll,
  decodeVote,
  encodePoll,
  encodeVote,
  parseOptions,
  randomId,
  recordVote,
  tally,
  validatePollDraft,
} from '../../src/shared/polls.js';
import { pollTopic, voteTopic } from '../../src/shared/protocol.js';

const poll = () => ({ id: 'abc123', question: 'Role?', options: ['Dev', 'Architect', 'Exec'], open: true, votes: {} });

test('poll and vote topics follow the session topic layout', () => {
  assert.equal(pollTopic('abcde12345'), 'presentation/abcde12345/poll');
  assert.equal(voteTopic('abcde12345'), 'presentation/abcde12345/vote');
});

test('random ids use the expected alphabet and length', () => {
  assert.match(randomId(6), /^[a-z0-9]{6}$/);
  assert.match(randomId(12), /^[a-z0-9]{12}$/);
  assert.notEqual(randomId(12), randomId(12));
});

test('options are one per line, trimmed, without blanks or repeats', () => {
  assert.deepEqual(parseOptions('  Dev \n\nArchitect\n dev\nExec  '), ['Dev', 'Architect', 'Exec']);
  assert.deepEqual(parseOptions(''), []);
});

test('poll drafts are validated before launch', () => {
  assert.equal(validatePollDraft('Role?', ['Dev', 'Exec']), null);
  assert.match(validatePollDraft('  ', ['Dev', 'Exec']), /question/);
  assert.match(validatePollDraft('Role?', ['Dev']), /at least/);
  assert.match(validatePollDraft('Role?', Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => `o${i}`)), /at most/);
  assert.match(validatePollDraft('Role?', ['Dev', 'x'.repeat(81)]), /each option/);
  assert.match(validatePollDraft('x'.repeat(201), ['Dev', 'Exec']), /question under/);
});

test('every template is a valid poll', () => {
  for (const template of POLL_TEMPLATES) {
    assert.equal(validatePollDraft(template.question, template.options), null, template.name);
  }
});

test('a poll round trips and an empty payload means no poll', () => {
  const payload = encodePoll({ id: 'abc123', question: 'Role?', options: ['Dev', 'Exec'], open: true });
  assert.deepEqual(decodePoll(payload), { type: 'poll', id: 'abc123', question: 'Role?', options: ['Dev', 'Exec'], open: true });
  assert.deepEqual(decodePoll(''), { type: 'none' });
});

test('malformed polls are rejected', () => {
  const base = { id: 'abc123', question: 'Role?', options: ['Dev', 'Exec'], open: true };
  for (const bad of [
    'not json',
    'null',
    JSON.stringify({ ...base, id: 'BAD' }),
    JSON.stringify({ ...base, question: '' }),
    JSON.stringify({ ...base, options: ['only one'] }),
    JSON.stringify({ ...base, options: ['Dev', 42] }),
    JSON.stringify({ ...base, open: 'yes' }),
    'x'.repeat(5000),
  ]) {
    assert.equal(decodePoll(bad), null, bad.slice(0, 40));
  }
});

test('a vote round trips and malformed votes are rejected', () => {
  const vote = { poll: 'abc123', option: 2, voter: 'abcdefghijkl' };
  assert.deepEqual(decodeVote(encodeVote(vote)), vote);
  for (const bad of [
    'nope',
    JSON.stringify({ ...vote, poll: 'x' }),
    JSON.stringify({ ...vote, option: -1 }),
    JSON.stringify({ ...vote, option: 1.5 }),
    JSON.stringify({ ...vote, option: MAX_OPTIONS }),
    JSON.stringify({ ...vote, voter: 'short' }),
    JSON.stringify({ ...vote, voter: 'ABCDEFGHIJKL' }),
    'x'.repeat(300),
  ]) {
    assert.equal(decodeVote(bad), null, bad.slice(0, 40));
  }
});

test('one vote per voter, and changing a vote moves it', () => {
  const current = poll();
  assert.equal(recordVote(current, { poll: 'abc123', option: 0, voter: 'aaaaaaaaaaaa' }), true);
  assert.equal(recordVote(current, { poll: 'abc123', option: 0, voter: 'aaaaaaaaaaaa' }), false);
  assert.equal(recordVote(current, { poll: 'abc123', option: 1, voter: 'bbbbbbbbbbbb' }), true);
  assert.equal(recordVote(current, { poll: 'abc123', option: 1, voter: 'aaaaaaaaaaaa' }), true);
  assert.deepEqual(tally(current), { counts: [0, 2, 0], total: 2, percents: [0, 100, 0] });
});

test('votes for another poll, a closed poll or a missing option are ignored', () => {
  const current = poll();
  assert.equal(recordVote(current, { poll: 'zzz999', option: 0, voter: 'aaaaaaaaaaaa' }), false);
  assert.equal(recordVote(current, { poll: 'abc123', option: 3, voter: 'aaaaaaaaaaaa' }), false);
  current.open = false;
  assert.equal(recordVote(current, { poll: 'abc123', option: 0, voter: 'aaaaaaaaaaaa' }), false);
  assert.equal(recordVote(null, { poll: 'abc123', option: 0, voter: 'aaaaaaaaaaaa' }), false);
  assert.equal(tally(current).total, 0);
});

test('percentages are whole numbers of the total', () => {
  const current = poll();
  current.votes = { a: 0, b: 0, c: 1 };
  assert.deepEqual(tally(current), { counts: [2, 1, 0], total: 3, percents: [67, 33, 0] });
  assert.deepEqual(tally(poll()).percents, [0, 0, 0]);
});
