// SPDX-License-Identifier: Apache-2.0
// Answers to open questions ("Pourquoi ce poste ?"), kept so they are not typed twice.
//
// Local only, under its own key, like the application tracker. An answer gets here when the
// user presses the button that says so, never by watching what is typed. It is offered on a
// later form and never filled on its own: it was written for one employer, and only the user
// can tell whether it suits the next one.

import { serial } from './serial.js';

const KEY = 'epimoni_answers';
const queued = serial();

export const MAX_ANSWERS = 200;
const MAX_QUESTION = 500;
const MAX_ANSWER = 10000;
// How much of two questions' wording must be shared for one's answer to be offered to the other.
const CLOSE = 0.6;

const oneLine = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** A question reduced to its words: no accents, case, punctuation or "(facultatif) *". */
export const questionKey = (q) =>
  oneLine(q)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .replace(/\((?:facultatif|optionnel|obligatoire|optional|required|opcional|obligatorio)\)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

async function load() {
  const got = await chrome.storage.local.get(KEY);
  return Array.isArray(got[KEY]) ? got[KEY] : [];
}
const save = (list) => chrome.storage.local.set({ [KEY]: list });

/** Every saved answer, the latest first. */
export async function listAnswers() {
  return (await load()).sort((a, b) => b.updated_at - a.updated_at);
}

/** How close two question keys are: shared words over all words, 0 to 1. */
export function closeness(a, b) {
  if (a === b) return 1;
  const words = (k) => new Set(k.split(' ').filter((w) => w.length > 2));
  const x = words(a);
  const y = words(b);
  const shared = [...x].filter((w) => y.has(w)).length;
  // One word in common ("motivation") says too little to call two sentences the same question.
  return shared < 2 ? 0 : shared / (x.size + y.size - shared);
}

/**
 * The saved answer for each question, or null: the same question first, else the closest one
 * past `CLOSE`, marked `exact: false` so the surface can show which question it was written for.
 */
export async function findAnswers(questions) {
  const list = await listAnswers();
  return (Array.isArray(questions) ? questions : []).slice(0, 50).map((q) => {
    const key = questionKey(String(q ?? '').slice(0, MAX_QUESTION));
    if (!key) return null;
    let best = null;
    let score = 0;
    for (const a of list) {
      const c = closeness(key, a.key);
      if (c >= CLOSE && c > score) {
        best = a;
        score = c;
      }
    }
    return best && { question: best.question, answer: best.answer, exact: score === 1 };
  });
}

/** Keep answers; the same question asked again replaces the answer it had. Returns how many. */
export function saveAnswers(items) {
  return queued(async () => {
    const list = await load();
    let count = 0;
    for (const item of (Array.isArray(items) ? items : []).slice(0, 50)) {
      const question = oneLine(item?.question).slice(0, MAX_QUESTION);
      const answer = String(item?.answer ?? '').trim();
      const key = questionKey(question);
      // Too long is refused rather than cut: half an answer is worse than none.
      if (!key || !answer || answer.length > MAX_ANSWER) continue;
      const at = Date.now();
      const was = list.find((a) => a.key === key);
      if (was) Object.assign(was, { question, answer, updated_at: at });
      else
        list.push({
          id: `ans-${at.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          key,
          question,
          answer,
          updated_at: at,
        });
      count += 1;
    }
    list.sort((a, b) => b.updated_at - a.updated_at);
    if (count) await save(list.slice(0, MAX_ANSWERS));
    return count;
  });
}

/** Rewrite one answer, from the dashboard. */
export function updateAnswer(id, answer) {
  return queued(async () => {
    const text = String(answer ?? '').trim();
    const list = await load();
    const a = list.find((x) => x.id === id);
    if (!a || !text || text.length > MAX_ANSWER) return false;
    Object.assign(a, { answer: text, updated_at: Date.now() });
    await save(list);
    return true;
  });
}

export function deleteAnswer(id) {
  return queued(async () => {
    const list = await load();
    const next = list.filter((a) => a.id !== id);
    if (next.length === list.length) return false;
    await save(next);
    return true;
  });
}

export function clearAnswers() {
  return queued(() => chrome.storage.local.remove(KEY));
}
