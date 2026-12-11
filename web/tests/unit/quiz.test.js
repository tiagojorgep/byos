import assert from 'node:assert/strict';
import { test } from 'node:test';

import { answerTopic, quizTopic } from '../../src/shared/protocol.js';
import {
  ANSWER_GRACE_MS,
  QUESTION_DURATION_MS,
  QUIZ_BANK,
  answerGame,
  answeredCount,
  decodePlay,
  decodeQuiz,
  drawWinner,
  eligiblePlayers,
  encodeAnswer,
  encodeJoin,
  encodeQuiz,
  joinGame,
  newGame,
  optionCounts,
  pointsFor,
  quizForDeck,
  standings,
  startQuestion,
  ticketFor,
} from '../../src/shared/quiz.js';

const QUIZ = 'qz1234';
const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';
const C = 'cccccccccccc';

function game() {
  const { questions, lang } = quizForDeck('bedrock-44k-en');
  const current = newGame(QUIZ, 'bedrock-44k-en', questions, lang);
  for (const [player, name] of [[A, 'Ana'], [B, 'Bruno'], [C, 'Carla']]) joinGame(current, { quiz: QUIZ, player, name });
  return current;
}

test('quiz topics follow the session topic layout', () => {
  assert.equal(quizTopic('abcde12345'), 'presentation/abcde12345/quiz');
  assert.equal(answerTopic('abcde12345'), 'presentation/abcde12345/answer');
});

test('the talk quiz has 6 valid questions in English and Portuguese, with varied answers', () => {
  for (const lang of ['en', 'pt']) {
    const questions = QUIZ_BANK['bedrock-44k'][lang];
    assert.equal(questions.length, 6);
    for (const item of questions) {
      assert.equal(item.options.length, 4);
      assert.ok(item.correct >= 0 && item.correct < 4);
      assert.ok(item.question.length <= 300 && item.options.every((option) => option.length <= 120));
    }
    assert.ok(new Set(questions.map((item) => item.correct)).size >= 3);
  }
  assert.deepEqual(QUIZ_BANK['bedrock-44k'].en.map((q) => q.correct), QUIZ_BANK['bedrock-44k'].pt.map((q) => q.correct));
  assert.equal(quizForDeck('bedrock-44k-pt').lang, 'pt');
  assert.equal(quizForDeck('intro-v1'), null);
});

test('faster correct answers score more', () => {
  assert.equal(pointsFor(0), 1000);
  assert.equal(pointsFor(QUESTION_DURATION_MS / 2), 750);
  assert.equal(pointsFor(QUESTION_DURATION_MS), 500);
  assert.equal(pointsFor(QUESTION_DURATION_MS * 3), 500);
});

test('play messages round trip and malformed ones are rejected', () => {
  assert.deepEqual(decodePlay(encodeJoin({ quiz: QUIZ, player: A, name: '  Ana   Souza ' })), { kind: 'join', quiz: QUIZ, player: A, name: 'Ana Souza' });
  assert.deepEqual(decodePlay(encodeAnswer({ quiz: QUIZ, player: A, question: 2, option: 3 })), { kind: 'answer', quiz: QUIZ, player: A, question: 2, option: 3 });
  for (const bad of [
    'x',
    encodeJoin({ quiz: QUIZ, player: A, name: '   ' }),
    encodeJoin({ quiz: 'BAD', player: A, name: 'Ana' }),
    encodeJoin({ quiz: QUIZ, player: 'short', name: 'Ana' }),
    encodeAnswer({ quiz: QUIZ, player: A, question: 0, option: 4 }),
    encodeAnswer({ quiz: QUIZ, player: A, question: -1, option: 0 }),
    JSON.stringify({ kind: 'cheat', quiz: QUIZ, player: A }),
    'x'.repeat(400),
  ]) {
    assert.equal(decodePlay(bad), null, bad.slice(0, 50));
  }
});

test('only the first answer in time counts, timed by the presenter', () => {
  const current = game();
  assert.equal(answerGame(current, { quiz: QUIZ, player: A, question: 0, option: 1 }, 0), false, 'no question open yet');
  startQuestion(current, 0, 10_000);
  assert.equal(answerGame(current, { quiz: QUIZ, player: A, question: 0, option: 1 }, 10_000), true);
  assert.equal(answerGame(current, { quiz: QUIZ, player: A, question: 0, option: 2 }, 11_000), false, 'second answer');
  assert.equal(answerGame(current, { quiz: QUIZ, player: B, question: 0, option: 0 }, 20_000), true);
  assert.equal(answerGame(current, { quiz: QUIZ, player: C, question: 0, option: 1 }, 10_000 + QUESTION_DURATION_MS + ANSWER_GRACE_MS + 1), false, 'too late');
  assert.equal(answerGame(current, { quiz: QUIZ, player: 'dddddddddddd', question: 0, option: 1 }, 12_000), false, 'not joined');
  assert.equal(answerGame(current, { quiz: 'zzz999', player: C, question: 0, option: 1 }, 12_000), false, 'other quiz');
  assert.equal(answerGame(current, { quiz: QUIZ, player: C, question: 1, option: 1 }, 12_000), false, 'other question');
  assert.equal(current.players[A].score, 1000);
  assert.equal(current.players[B].score, 0);
  assert.equal(answeredCount(current), 2);
  assert.deepEqual(optionCounts(current), [1, 1, 0, 0]);
});

test('standings share ranks on ties and the draw respects the rule', () => {
  const current = game();
  current.players[A].score = 1800;
  current.players[A].correct = 2;
  current.players[B].score = 900;
  current.players[B].correct = 1;
  current.players[C].score = 900;
  current.players[C].correct = 1;
  assert.deepEqual(standings(current).map((entry) => [entry.name, entry.rank]), [['Ana', 1], ['Bruno', 2], ['Carla', 2]]);
  assert.equal(eligiblePlayers(current, 'all').length, 3);
  assert.equal(eligiblePlayers(current, 'correct:2').length, 1);
  assert.equal(eligiblePlayers(current, 'top:2').length, 3);
  const first = drawWinner(current, 'correct:1', () => 0);
  assert.equal(first.name, 'Ana');
  assert.equal(first.ticket, ticketFor(A));
  assert.equal(first.pool, 3);
  assert.equal(drawWinner(current, 'correct:2', () => 0), null, 'Ana already won');
  assert.equal(drawWinner(current, 'all', () => 0).name, 'Bruno');
});

test('the open question never reveals the answer; the reveal does', () => {
  const current = game();
  startQuestion(current, 0, 1000);
  const open = decodeQuiz(encodeQuiz(current));
  assert.equal(open.phase, 'question');
  assert.equal(open.correct, undefined);
  assert.equal(open.results, undefined);
  assert.equal(open.endsAt, 1000 + QUESTION_DURATION_MS);
  answerGame(current, { quiz: QUIZ, player: A, question: 0, option: 1 }, 1000);
  current.phase = 'reveal';
  const revealed = decodeQuiz(encodeQuiz(current));
  assert.equal(revealed.correct, 1);
  assert.deepEqual(revealed.counts, [0, 1, 0, 0]);
  assert.deepEqual(revealed.results[A], [1000, 1, 1000]);
  assert.deepEqual(revealed.results[B], [0, 2, -1]);
  current.phase = 'final';
  const final = decodeQuiz(encodeQuiz(current, { winner: { name: 'Ana', ticket: 'AAAA' } }));
  assert.equal(final.top[0].name, 'Ana');
  assert.equal(final.winner.ticket, 'AAAA');
});

test('malformed quiz states are rejected and an empty payload means no quiz', () => {
  assert.deepEqual(decodeQuiz(''), { type: 'none' });
  const current = game();
  startQuestion(current, 0, 1000);
  const good = JSON.parse(encodeQuiz(current));
  for (const bad of [
    'nope',
    JSON.stringify({ ...good, quiz: 'BAD' }),
    JSON.stringify({ ...good, phase: 'party' }),
    JSON.stringify({ ...good, lang: 'fr' }),
    JSON.stringify({ ...good, options: ['a', 'b'] }),
    JSON.stringify({ ...good, phase: 'reveal' }),
    JSON.stringify({ ...good, phase: 'final' }),
    JSON.stringify({ ...good, results: null }),
    JSON.stringify({ ...good, winner: { name: 5 } }),
  ]) {
    assert.equal(decodeQuiz(bad), null, bad.slice(0, 60));
  }
});

test('players cannot join a finished quiz, and renaming updates the name', () => {
  const current = game();
  assert.equal(joinGame(current, { quiz: QUIZ, player: A, name: 'Ana' }), false);
  assert.equal(joinGame(current, { quiz: QUIZ, player: A, name: 'Ana S.' }), true);
  assert.equal(current.players[A].name, 'Ana S.');
  current.phase = 'final';
  assert.equal(joinGame(current, { quiz: QUIZ, player: 'dddddddddddd', name: 'Late' }), false);
});
