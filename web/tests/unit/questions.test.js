import assert from 'node:assert/strict';
import { test } from 'node:test';

import { questionTopic, suggestionTopic } from '../../src/shared/protocol.js';
import {
  MAX_QUESTIONS,
  addQuestion,
  SUGGESTION_TIMEOUT_MS,
  cleanField,
  decodeQuestion,
  decodeSuggestion,
  encodeQuestion,
  orderQuestions,
  suggestionState,
  validateQuestionDraft,
} from '../../src/shared/questions.js';

const sample = { id: 'q1w2e3r4', asker: 'abcdefghijkl', name: 'Ana', country: 'Brazil', text: 'How do you cache embeddings?' };

test('question topic follows the session topic layout', () => {
  assert.equal(questionTopic('abcde12345'), 'presentation/abcde12345/question');
});

test('fields are trimmed and whitespace collapsed', () => {
  assert.equal(cleanField('  How   do\n you\tscale?  '), 'How do you scale?');
  assert.equal(cleanField(undefined), '');
});

test('drafts need a name, a country and a question within limits', () => {
  assert.equal(validateQuestionDraft(sample), null);
  assert.match(validateQuestionDraft({ ...sample, name: '' }), /name/);
  assert.match(validateQuestionDraft({ ...sample, country: '' }), /country/);
  assert.match(validateQuestionDraft({ ...sample, text: '' }), /question/);
  assert.match(validateQuestionDraft({ ...sample, name: 'x'.repeat(61) }), /under 60/);
  assert.match(validateQuestionDraft({ ...sample, country: 'x'.repeat(57) }), /under 56/);
  assert.match(validateQuestionDraft({ ...sample, text: 'x'.repeat(501) }), /under 500/);
});

test('a question round trips and is cleaned on the way in', () => {
  assert.deepEqual(decodeQuestion(encodeQuestion(sample)), sample);
  assert.equal(decodeQuestion(encodeQuestion({ ...sample, text: '  Why\n\nBedrock?  ' })).text, 'Why Bedrock?');
});

test('malformed questions are rejected', () => {
  for (const bad of [
    'nope',
    'null',
    encodeQuestion({ ...sample, id: 'short' }),
    encodeQuestion({ ...sample, asker: 'ABCDEFGHIJKL' }),
    encodeQuestion({ ...sample, name: '   ' }),
    encodeQuestion({ ...sample, text: 'x'.repeat(501) }),
    JSON.stringify({ ...sample, country: 42 }),
    'x'.repeat(3000),
  ]) {
    assert.equal(decodeQuestion(bad), null, bad.slice(0, 40));
  }
});

test('repeated deliveries are ignored and the list is capped', () => {
  const list = [];
  assert.equal(addQuestion(list, sample, 1), true);
  assert.equal(addQuestion(list, sample, 2), false);
  assert.equal(addQuestion(list, null), false);
  for (let i = 0; i < MAX_QUESTIONS + 5; i += 1) addQuestion(list, { ...sample, id: `x${String(i).padStart(7, '0')}` }, i);
  assert.equal(list.length, MAX_QUESTIONS);
});

test('pending questions come first, oldest first', () => {
  const list = [
    { id: 'a', receivedAt: 3, answered: false },
    { id: 'b', receivedAt: 1, answered: true },
    { id: 'c', receivedAt: 2, answered: false },
  ];
  assert.deepEqual(orderQuestions(list).map((item) => item.id), ['c', 'a', 'b']);
});

const suggestion = {
  question_id: 'q1w2e3r4',
  status: 'ok',
  answer: 'SQS absorbs the peaks and workers retry with backoff.',
  key_points: ['SQS', 'backoff'],
  slides: [8, 9],
  grounded: 'talk',
  speaker: 'Matheus',
  caveat: '',
};

test('suggestion topic follows the session topic layout', () => {
  assert.equal(suggestionTopic('abcde12345'), 'presentation/abcde12345/suggestion');
});

test('a suggestion is decoded for the presenter', () => {
  assert.deepEqual(decodeSuggestion(JSON.stringify(suggestion)), {
    questionId: 'q1w2e3r4',
    status: 'ok',
    answer: suggestion.answer,
    keyPoints: ['SQS', 'backoff'],
    slides: [8, 9],
    grounded: 'talk',
    speaker: 'Matheus',
    caveat: '',
    language: '',
    questionEn: '',
    questionPt: '',
    answerPt: '',
    keyPointsPt: [],
  });
  const translated = decodeSuggestion(
    JSON.stringify({ ...suggestion, language: 'Spanish', question_en: 'Why?', question_pt: 'Por quê?', answer_pt: 'Porque sim.', key_points_pt: ['SQS'] }),
  );
  assert.deepEqual(
    [translated.language, translated.questionEn, translated.questionPt, translated.answerPt, translated.keyPointsPt],
    ['Spanish', 'Why?', 'Por quê?', 'Porque sim.', ['SQS']],
  );
  assert.deepEqual(decodeSuggestion(JSON.stringify({ question_id: 'q1w2e3r4', status: 'limit' })), { questionId: 'q1w2e3r4', status: 'limit' });
});

test('malformed suggestions are rejected', () => {
  for (const bad of [
    'nope',
    JSON.stringify({ ...suggestion, question_id: 'x' }),
    JSON.stringify({ ...suggestion, status: 'maybe' }),
    JSON.stringify({ ...suggestion, answer: '' }),
    JSON.stringify({ ...suggestion, grounded: 'yes' }),
    JSON.stringify({ ...suggestion, speaker: 'Bob' }),
    JSON.stringify({ ...suggestion, slides: [0] }),
    JSON.stringify({ ...suggestion, key_points: ['a', 'b', 'c', 'd'] }),
    JSON.stringify({ ...suggestion, caveat: 42 }),
    JSON.stringify({ ...suggestion, answer_pt: 7 }),
    JSON.stringify({ ...suggestion, key_points_pt: ['a', 'b', 'c', 'd'] }),
    JSON.stringify({ ...suggestion, question_pt: 'x'.repeat(701) }),
    'x'.repeat(13_000),
  ]) {
    assert.equal(decodeSuggestion(bad), null, bad.slice(0, 60));
  }
});

test('a question waits for its suggestion, then gives up', () => {
  assert.equal(suggestionState({ receivedAt: 1000 }, 2000), 'pending');
  assert.equal(suggestionState({ receivedAt: 1000 }, 1000 + SUGGESTION_TIMEOUT_MS), 'unavailable');
  assert.equal(suggestionState({ receivedAt: 1000, suggestion: { status: 'limit' } }, 2000), 'limit');
});
