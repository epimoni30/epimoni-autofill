// SPDX-License-Identifier: Apache-2.0
// The applications the extension filled and the jobs the user saved: a small local tracker.
//
// Kept in `chrome.storage.local` under its own key, beside the CV library rather than inside
// it: the library's bag is read on every fill, and a list that grows with every application
// has no business being parsed with it. Local only, like everything else in the free core: no
// account, no sync, no network.
//
// An application is one job page, keyed on its address with the noise taken out
// (`applicationKey`), so filling the same form twice, or a wizard's second step, updates the
// entry rather than adding one. The key is always computed by the worker from the tab the
// message came from, never taken from the message, so a page can only record or update its
// own entry.

import { serial } from './serial.js';

const KEY = 'epimoni_apps';
const queued = serial();

/** Enough for a long search; past it the oldest entry goes. */
export const MAX_APPLICATIONS = 500;

/** Where an application stands, in the order it usually moves. */
export const STATUSES = ['saved', 'filled', 'applied', 'interview', 'offer', 'rejected'];

// Query parameters that name the job on boards that put its id there rather than in the path.
const JOB_PARAMS = ['jk', 'vjk', 'id', 'jobid', 'job_id', 'currentjobid', 'offerid', 'offre', 'gh_jid'];

/**
 * A job page's address without what varies between visits of the same job: tracking
 * parameters, the fragment, a trailing slash. Null for anything that is not a web page.
 */
export function applicationKey(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const kept = [...u.searchParams]
    .filter(([k]) => JOB_PARAMS.includes(k.toLowerCase()))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const path = u.pathname.replace(/\/+$/, '') || '/';
  return `${u.host}${path}${kept ? `?${kept}` : ''}`;
}

// What a board adds below a job's address for its form: "/jobs/42" → "/jobs/42/apply".
const FORM_STEP =
  /^\/(?:apply|application|postul\w*|candidat\w*|solicit\w*|inscri\w*|aplicar|aplikuj\w*)(?:[/?-]|$)/i;

/**
 * The entry a page belongs to: its own, else the job the user saved whose form this page is.
 * Only an address that says it is the form counts: a saved "/jobs" is not every job under it.
 */
const entryFor = (list, key) =>
  list.find((a) => a.key === key) ||
  list.find((a) => a.saved && key.startsWith(a.key) && FORM_STEP.test(key.slice(a.key.length))) ||
  null;

/** Days after sending when a card asks to be followed up, unless the user picks another date. */
export const FOLLOW_UP_DAYS = 7;

/** A date on the user's own calendar, `YYYY-MM-DD`, `plus` days from now. */
export function localDay(plus = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + plus);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Whether an application's reminder has come. */
export const isDue = (a, today = localDay()) => Boolean(a.remind_on && a.remind_on <= today);

/**
 * The reminder a new status brings: sent asks for a follow-up in a week, an answer from the
 * employer ends the wait, and anything before sending keeps the date the user chose.
 */
const reminderFor = (status, was) =>
  status === 'applied' ? localDay(FOLLOW_UP_DAYS) : status === 'saved' || status === 'filled' ? was : null;

const clip = (v, n) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);

async function load() {
  const got = await chrome.storage.local.get(KEY);
  return Array.isArray(got[KEY]) ? got[KEY] : [];
}

const save = (list) => chrome.storage.local.set({ [KEY]: list });

/** Every application, most recent activity first. */
export async function listApplications() {
  return (await load()).sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
}

/**
 * A fill on a job page: add it, or bring the existing entry up to date.
 *
 * A title or company read from the advert replaces one taken from the page title, and never
 * the reverse: the wizard's second step has no advert on it, and must not erase what the first
 * one said. The status is never moved back: filling a form again after "entretien" does not
 * make it "rempli".
 */
export function recordApplication({ url, title, company, fromAdvert, cv_id, cv_label, fields }) {
  return queued(async () => {
    const key = applicationKey(url);
    if (!key) return null;
    const list = await load();
    const at = Date.now();
    const was = entryFor(list, key);
    const better = (field, value) =>
      value && (!was?.[field] || (fromAdvert && !was.from_advert))
        ? clip(value, 200)
        : was?.[field] || clip(value, 200);
    const next = {
      id: was?.id || `app-${at.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      key: was?.key || key,
      // A saved job keeps its own address: the advert is what the user wants to read again.
      url: was?.saved ? was.url : clip(url, 1000),
      host: new URL(url).host,
      title: better('title', title),
      company: better('company', company),
      from_advert: Boolean(was?.from_advert || fromAdvert),
      cv_id: cv_id || was?.cv_id || null,
      cv_label: clip(cv_label, 120) || was?.cv_label || null,
      fields: Math.max(Number(fields) || 0, was?.fields || 0),
      ...(was?.manual ? { manual: true } : {}),
      ...(was?.saved ? { saved: true } : {}),
      status: !was || was.status === 'saved' ? 'filled' : was.status,
      remind_on: was?.remind_on || null,
      created_at: was?.created_at || at,
      updated_at: at,
      note: was?.note || '',
    };
    if (was) list[list.indexOf(was)] = next;
    else list.push(next);
    // Oldest activity goes first when the list is full.
    list.sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0));
    await save(list.slice(0, MAX_APPLICATIONS));
    return next;
  });
}

/**
 * A job the user keeps for later, without filling anything. One already in the list is left as
 * it is, and the answer says so (`existed`): saving again must not undo "envoyée".
 */
export function saveJob({ url, title, company, fromAdvert } = {}) {
  return queued(async () => {
    const key = applicationKey(url);
    if (!key) return null;
    const list = await load();
    const was = entryFor(list, key);
    if (was) return { app: was, existed: true };
    const at = Date.now();
    const app = {
      id: `app-${at.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      key,
      url: clip(url, 1000),
      host: new URL(url).host,
      title: clip(title, 200),
      company: clip(company, 200),
      from_advert: Boolean(fromAdvert),
      // `manual` dates the card "ajoutée le"; `saved` lets the job's form find this entry.
      manual: true,
      saved: true,
      cv_id: null,
      cv_label: null,
      fields: 0,
      status: 'saved',
      remind_on: null,
      created_at: at,
      updated_at: at,
      note: '',
    };
    list.unshift(app);
    await save(list.slice(0, MAX_APPLICATIONS));
    return { app, existed: false };
  });
}

/**
 * An application the user adds by hand, from the dashboard: one sent by e-mail, on paper, or
 * from a page the extension never filled.
 *
 * With an address, it takes that page's key, so filling the page later updates this entry
 * rather than adding a second one, and adding a page already in the list returns the entry
 * already there. Without one, it gets a key of its own and no link.
 */
export function addApplication({ url, title, company, status, note } = {}) {
  return queued(async () => {
    const name = clip(title, 200);
    if (!name) return null;
    const at = Date.now();
    const id = `app-${at.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const address = clip(url, 1000);
    const pageKey = address ? applicationKey(address) : null;
    if (address && !pageKey) return null;
    const list = await load();
    const was = pageKey ? list.find((a) => a.key === pageKey) : null;
    if (was) return was;
    const stage = STATUSES.includes(status) ? status : 'applied';
    const next = {
      id,
      key: pageKey || `manual:${id}`,
      url: pageKey ? address : '',
      host: pageKey ? new URL(address).host : '',
      title: name,
      company: clip(company, 200),
      from_advert: false,
      manual: true,
      cv_id: null,
      cv_label: null,
      fields: 0,
      status: stage,
      remind_on: reminderFor(stage, null),
      created_at: at,
      updated_at: at,
      note: clip(note, 1000),
    };
    list.unshift(next);
    await save(list.slice(0, MAX_APPLICATIONS));
    return next;
  });
}

/** Update what the user says about an application: its status, a note, or a reminder's date. */
export function updateApplication(id, { status, note, remind_on } = {}) {
  return queued(async () => {
    const list = await load();
    const a = list.find((x) => x.id === id);
    if (!a) return null;
    if (status !== undefined) {
      if (!STATUSES.includes(status)) return null;
      if (a.status !== status) a.remind_on = reminderFor(status, a.remind_on || null);
      a.status = status;
    }
    if (remind_on !== undefined) {
      if (remind_on && !/^\d{4}-\d{2}-\d{2}$/.test(remind_on)) return null;
      a.remind_on = remind_on || null;
    }
    if (note !== undefined) a.note = clip(note, 1000);
    a.updated_at = Date.now();
    await save(list);
    return a;
  });
}

/** The entry for a page, by the page's address. */
export async function applicationFor(url) {
  const key = applicationKey(url);
  return key ? entryFor(await load(), key) : null;
}

/** How many reminders have come: the toolbar badge, and the line above the board. */
export async function countDue() {
  const today = localDay();
  return (await load()).filter((a) => isDue(a, today)).length;
}

export function deleteApplication(id) {
  return queued(async () => {
    const list = await load();
    const next = list.filter((a) => a.id !== id);
    if (next.length === list.length) return false;
    await save(next);
    return true;
  });
}

export function clearApplications() {
  return queued(async () => {
    await chrome.storage.local.remove(KEY);
  });
}

/**
 * The list as CSV, for a spreadsheet: comma-separated, quoted, UTF-8 with a BOM for Excel.
 *
 * Titles come from whatever page was filled, and a spreadsheet runs a cell that starts with
 * `=`, `+`, `-` or `@` as a formula, quotes or not: a page titled `=HYPERLINK(...)` would
 * become a link in the user's own file. Such a cell gets a leading apostrophe, which keeps it
 * text (OWASP's advice for CSV injection).
 */
export function applicationsCsv(list, headers) {
  const q = (v) => {
    const s = String(v ?? '');
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const day = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : '');
  const rows = list.map((a) =>
    [
      a.title,
      a.company,
      a.host,
      a.url,
      headers.status[a.status] || a.status,
      day(a.created_at),
      day(a.updated_at),
      a.cv_label,
      a.note,
      a.remind_on,
    ]
      .map(q)
      .join(','),
  );
  return `﻿${headers.columns.map(q).join(',')}\n${rows.join('\n')}\n`;
}
