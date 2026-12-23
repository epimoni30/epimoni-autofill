// SPDX-License-Identifier: Apache-2.0
// What every part of the in-page panel is built from: nodes, buttons, the click guard, the
// words for a refusal. The sections themselves are beside this file.
//
// The panel sits in the host page's DOM, so it is built, never parsed: every string goes in as
// text through `h`, and there is no `innerHTML` to forget an escape in.

import { waitLabel } from '../../shared/wait.js';

export const send = (msg) =>
  new Promise((r) => {
    try {
      chrome.runtime.sendMessage(msg, (x) => r(chrome.runtime.lastError ? {} : x || {}));
    } catch {
      r({}); // the extension was reloaded under this page
    }
  });

// Never show a canonical key to a user: they are internal names, and an English one on a
// French form reads as a bug. A missing translation falls back to the key with underscores
// stripped rather than rendering "__MSG_field_x__".
export const t = (key, subs) =>
  chrome.i18n.getMessage(key, subs) || key.replace(/^field_/, '').replace(/_/g, ' ');

export const uiLang = () => chrome.i18n.getUILanguage().slice(0, 2);

const SITE = 'https://www.epimoni30.com';
export const CONNECT = `${SITE}/extension-chrome`;
export const EDITOR = `${SITE}/editeur`;
/** The plans on the site's home page, in the user's language: /#pricing, /en/#pricing… */
export const plansUrl = () =>
  `${SITE}/${['en', 'es', 'pt', 'pl', 'it'].includes(uiLang()) ? `${uiLang()}/` : ''}#pricing`;

export const h = (tag, style, ...kids) => {
  const n = document.createElement(tag);
  if (style) n.style.cssText = style;
  for (const k of kids)
    if (k !== null && k !== undefined && k !== false && k !== '')
      n.append(typeof k === 'object' ? k : String(k));
  return n;
};

// The page's script can call `.click()` on the panel's buttons, so every button that spends,
// writes or opens something acts only on a click the user made. A trusted click is not enough
// either: the page can hide or cover the panel and take a real click through it (clickjacking).
// `clickguard.js` also checks that the panel was on screen, unobstructed, long enough to be seen.
const guards = new WeakMap();
export const guardPanel = (host, guard) => guards.set(host, guard);
export const byUser = (fn) => (e) => {
  const button = e?.currentTarget;
  const guard = guards.get(button?.getRootNode?.()?.host);
  if (!guard || guard.allow(e, button)) return;
  return fn(e);
};

const BUTTON = {
  primary:
    'border:1px solid #7c5cff;background:#7c5cff;color:#fff;font-weight:600;border-radius:8px;padding:6px 10px;cursor:pointer;font:inherit',
  plain:
    'border:1px solid #e4e4e7;background:#fafafa;border-radius:8px;padding:5px 10px;cursor:pointer;font:inherit;color:#18181b',
  link: 'border:0;background:none;padding:0;color:#7c5cff;cursor:pointer;font:inherit',
};

/** A button that acts only on the user's own click. `style` adds to the kind's: its margins. */
export function button(text, onClick, { kind = 'plain', style = '' } = {}) {
  const b = h('button', `${BUTTON[kind]};${style}`, text);
  if (onClick) b.addEventListener('click', byUser(onClick));
  return b;
}

/** The buttons of a section, one after the other. */
export const rowButton = (text, onClick, kind) =>
  button(text, onClick, { kind, style: 'margin:8px 6px 0 0' });

export const disable = (b) => {
  b.disabled = true;
  b.style.opacity = '0.5';
  b.style.cursor = 'not-allowed';
};

export function link(href, text, display = 'inline-block') {
  const a = h('a', `display:${display};margin-top:8px;color:#7c5cff;font-weight:600`, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

/** A section of the panel under its own rule, placed before `before` when that is on screen. */
export function section(panel, before = null) {
  const box = h('div', 'margin-top:12px;padding-top:10px;border-top:1px solid #e4e4e7;color:#3f3f46');
  if (before?.isConnected) panel.insertBefore(box, before);
  else panel.appendChild(box);
  return box;
}

/** Add a line of text to a section, and return it so it can be changed later. */
export const lineIn =
  (box) =>
  (text, color = '#3f3f46') => {
    const d = h('div', `color:${color}`, text);
    box.appendChild(d);
    return d;
  };

/** Save a file the worker made: `{name, data}` with the bytes in base64. */
export function download(file) {
  if (!file?.data) return;
  const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Why an AI call gave nothing, in the user's words. Each refusal means something different, and
 * a single "ça n'a pas marché" would hide the ones the user can act on. `empty` is the
 * section's own sentence for an answer with nothing in it.
 */
export function refusal(res, empty) {
  const WHY = {
    quota: () => t('panel_quota', [waitLabel(res.seconds)]),
    expired: () => t('panel_stale'),
    'no-cv': () => t('panel_no_cv'),
    'too-long': () => t('panel_too_long'),
    network: () => t('panel_offline'),
    'library-full': () => t('panel_tailor_full'),
    empty: () => t(empty),
  };
  return (WHY[res.kind] || (() => t('panel_analyse_failed')))();
}

/**
 * What the next click costs, under the button rather than after it. Asked without waiting, so
 * the button is live at once: the answer only adds a line. `plans` adds the way past the wait.
 */
export function allowance(box, { plans = false } = {}) {
  const note = h('div', 'margin-top:7px;color:#71717a;font-size:12px');
  box.appendChild(note);
  send({ type: 'tier' }).then((tier) => {
    if (tier.paid) note.textContent = t('panel_tier_paid');
    else if (tier.rate_limited) {
      note.textContent = t('panel_tier_spent', [waitLabel(tier.reset_seconds)]);
      if (plans) note.appendChild(link(plansUrl(), t('panel_quota_cta'), 'block'));
    } else note.textContent = t('panel_tier_free');
  });
}

/**
 * Under an AI button, for somebody without a paired account: what it needs and where to get
 * it. The button itself is shown disabled above, so the feature stays visible.
 */
export function needsAccount(box, page) {
  const note = h('div', 'margin-top:7px;color:#71717a;font-size:12px');
  if (page.consent) {
    // The grant is asked on an extension page, inside a click there: the panel only opens it.
    note.append(
      t('ai_consent_note'),
      button(t('ai_consent_cta'), () => send({ type: 'consent:open' }), {
        kind: 'link',
        style: 'display:block;margin-top:4px;font-weight:600',
      }),
    );
  } else {
    note.append(
      t(page.stale ? 'panel_ai_reconnect' : 'panel_ai_needs_account'),
      link(CONNECT, t(page.stale ? 'panel_ai_reconnect_cta' : 'panel_ai_connect'), 'block'),
    );
  }
  box.appendChild(note);
}
