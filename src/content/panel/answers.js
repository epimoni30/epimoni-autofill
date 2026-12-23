// SPDX-License-Identifier: Apache-2.0

import { hasUserValue } from '../dom.js';
import { writeOne } from '../fill.js';
import { h, rowButton, section, send, t } from './ui.js';

/**
 * The form's open questions: an answer the user kept from an earlier form, offered and never
 * filled on its own, and one button that keeps what they wrote here for the next one. Free and
 * local: the answers are in this browser, and are read off the page only on that click.
 *
 * `page.questions` is `[{el, question}]`. Rebuilt when a wizard's next step adds some.
 */
export async function answersSection(page, panel, before) {
  const box = section(panel, before);
  const { answers = [] } = await send({
    type: 'answers:find',
    questions: page.questions.map((q) => q.question),
  });
  box.append(h('b', null, t('panel_answers_heading')));

  page.questions.forEach(({ el, question }, i) => {
    const saved = answers[i];
    if (!saved || hasUserValue(el)) return;
    const row = h(
      'div',
      'margin-top:8px',
      h('div', 'color:#18181b', question),
      // Written for another wording: which one, because "Pourquoi Acme ?" is not this company's.
      saved.exact
        ? null
        : h('div', 'color:#b45309;font-size:12px', t('panel_answers_close', [saved.question])),
      h(
        'div',
        'margin-top:4px;max-height:110px;overflow:auto;white-space:pre-wrap;border:1px solid #e4e4e7;border-radius:8px;padding:6px 8px;background:#fafafa;color:#18181b;font-size:12px',
        saved.answer,
      ),
    );
    const fits = !(el.maxLength > 0 && saved.answer.length > el.maxLength);
    if (fits) {
      const insert = rowButton(t('panel_letter_insert'), async () => {
        if (hasUserValue(el)) return row.remove(); // they started their own meanwhile
        const outline = el.style.outline;
        const { ok } = await writeOne(el, saved.answer, null);
        if (!ok) return;
        el.style.outline = '2px solid #7c5cff';
        // Under "tout annuler" like any fill.
        page.lastRun.push({
          el,
          key: 'saved_answer',
          value: saved.answer,
          via: 'answer',
          outline,
          undo: null,
        });
        page.report('field_accepted', { key: 'saved_answer' });
        row.remove();
      });
      row.append(insert);
    } else {
      row.append(
        h('div', 'color:#b45309;font-size:12px', t('panel_answers_too_long', [String(el.maxLength)])),
      );
    }
    box.append(row);
  });

  const note = h('div', 'color:#71717a;font-size:12px;margin-top:4px', t('panel_answers_hint'));
  note.setAttribute('role', 'status');
  const keep = rowButton(t('panel_answers_keep'), async () => {
    const items = page.questions
      .filter(({ el }) => el.isConnected && String(el.value || '').trim())
      .map(({ el, question }) => ({ question, answer: el.value }));
    if (!items.length) {
      note.textContent = t('panel_answers_none');
      return;
    }
    const { count = 0 } = await send({ type: 'answers:save', items });
    note.textContent = count ? t('panel_answers_kept', [String(count)]) : t('panel_answers_failed');
  });
  box.append(keep, note);
  return box;
}
