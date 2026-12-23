// Saved answers: kept once per question, offered for the same or a close question, bounded.

import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const mem = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (k) => (k in mem ? { [k]: structuredClone(mem[k]) } : {}),
      set: async (o) => Object.assign(mem, structuredClone(o)),
      remove: async (k) => delete mem[k],
    },
  },
};
const { MAX_ANSWERS, deleteAnswer, findAnswers, listAnswers, saveAnswers, updateAnswer } = await import(
  '../src/shared/answers.js'
);
beforeEach(() => {
  for (const k of Object.keys(mem)) delete mem[k];
});

const WHY = 'Pourquoi souhaitez-vous rejoindre Acme ?';

test('the same question finds its answer, however it is punctuated', async () => {
  await saveAnswers([{ question: WHY, answer: 'Pour vos projets.' }]);
  const [hit] = await findAnswers(['  POURQUOI souhaitez vous rejoindre ACME * (obligatoire)']);
  assert.deepEqual(hit, { question: WHY, answer: 'Pour vos projets.', exact: true });
});

test('a close question is offered as close, a different one is not offered', async () => {
  await saveAnswers([{ question: WHY, answer: 'Pour vos projets.' }]);
  const [close, other, word, empty] = await findAnswers([
    'Pourquoi souhaitez-vous rejoindre Globex ?',
    'Pourquoi quittez-vous votre poste actuel ?',
    'Rejoindre',
    '',
  ]);
  assert.equal(close.exact, false);
  assert.equal(close.question, WHY);
  assert.deepEqual([other, word, empty], [null, null, null]);
});

test('answering the same question again replaces the answer', async () => {
  await saveAnswers([{ question: WHY, answer: 'Un' }]);
  await saveAnswers([{ question: WHY, answer: 'Deux' }]);
  assert.deepEqual(
    (await listAnswers()).map((a) => a.answer),
    ['Deux'],
  );
});

test('nothing empty, nothing cut short, and the list is bounded', async () => {
  const bad = [
    { question: WHY, answer: '  ' },
    { question: ' * ', answer: 'x' },
    { question: WHY, answer: 'x'.repeat(10001) },
    null,
  ];
  assert.equal(await saveAnswers(bad), 0);
  assert.equal((await listAnswers()).length, 0);
  for (let i = 0; i < MAX_ANSWERS + 10; i += 1)
    await saveAnswers([{ question: `Question ${i}`, answer: 'a' }]);
  assert.equal((await listAnswers()).length, MAX_ANSWERS);
});

test('an answer can be corrected and deleted, and not emptied', async () => {
  await saveAnswers([{ question: WHY, answer: 'Un' }]);
  const [{ id }] = await listAnswers();
  assert.equal(await updateAnswer(id, ' '), false);
  assert.equal(await updateAnswer(id, 'Mieux'), true);
  assert.equal((await listAnswers())[0].answer, 'Mieux');
  assert.equal(await deleteAnswer(id), true);
  assert.equal((await listAnswers()).length, 0);
});
