// SPDX-License-Identifier: Apache-2.0

import { hasUserValue } from '../dom.js';
import { writeOne } from '../fill.js';
import {
  allowance,
  disable,
  download,
  h,
  lineIn,
  needsAccount,
  refusal,
  rowButton,
  section,
  send,
  t,
  uiLang,
} from './ui.js';

/**
 * The cover letter for the advert on this page, written by the backend on one click. Offered
 * wherever there is an advert: with a letter box on the form a second click puts it in, and
 * without one (a form that wants the letter as a file, or none at all yet) it can be copied or
 * saved as a PDF.
 *
 * Never written into the form on its own. It is prose in the user's name, and the rule is the
 * same as for an ambiguous field: it proposes, the user decides. A letter longer than the box
 * accepts is not cut to fit; it is shown with the count, to shorten.
 */
export function letterSection(page, panel, before) {
  const posting = page.advert();
  if (!posting.ok) return null;
  const box = page.letter?.el || null;
  const max = page.letter?.max || null;
  const wrap = section(panel, before);
  const line = lineIn(wrap);

  const idle = () => {
    line(t(box ? 'panel_letter_found' : 'panel_letter_offer'));
    if (max) line(t('panel_letter_limit', [String(max)]), '#71717a');
    const go = rowButton(t('panel_letter_cta'), write, 'primary');
    wrap.appendChild(go);
    if (page.ai) return allowance(wrap);
    disable(go);
    needsAccount(wrap, page);
  };

  async function write() {
    wrap.textContent = '';
    line(t('panel_letter_writing'), '#71717a');
    const res = await send({
      type: 'letter',
      posting,
      cv_id: page.cvId,
      max_chars: max,
      host: location.hostname,
      lang: uiLang(),
    });
    wrap.textContent = '';
    if (!res.ok) {
      line(refusal(res, 'panel_letter_empty'));
      wrap.appendChild(rowButton(t('panel_retry'), write));
      return;
    }
    show(res);
  }

  function show(res) {
    const fits = !(box && box.maxLength > 0 && res.text.length > box.maxLength);
    line(
      max
        ? t('panel_letter_count_limit', [String(res.chars), String(max)])
        : t('panel_letter_count', [String(res.chars)]),
      fits && res.within !== false ? '#71717a' : '#b45309',
    );
    wrap.appendChild(
      h(
        'div',
        'margin-top:6px;max-height:160px;overflow:auto;white-space:pre-wrap;border:1px solid #e4e4e7;border-radius:8px;padding:8px;background:#fafafa;color:#18181b;font-size:12px',
        res.text,
      ),
    );
    if (!fits) line(t('panel_letter_too_long'), '#b45309');

    const insert = rowButton(
      t('panel_letter_insert'),
      async () => {
        if (hasUserValue(box)) return; // the user started writing their own meanwhile
        const { ok } = await writeOne(box, res.text, null);
        if (!ok) return;
        const outline = box.style.outline;
        box.style.outline = '2px solid #7c5cff';
        // Under "tout annuler" like any fill.
        page.lastRun.push({
          el: box,
          key: 'cover_letter',
          value: res.text,
          via: 'letter',
          outline,
          undo: null,
        });
        page.report('field_accepted', { key: 'cover_letter' });
        insert.remove();
        line(t('panel_letter_inserted'), '#15803d');
      },
      'primary',
    );
    insert.disabled = !fits;
    insert.hidden = !box;
    const copy = rowButton(t('panel_letter_copy'), () =>
      navigator.clipboard?.writeText(res.text).then(() => {
        copy.textContent = t('panel_letter_copied');
      }),
    );
    // A PDF made on this computer from the letter and the CV's name and contact.
    const pdf = rowButton(t('panel_letter_pdf'), async () =>
      download(
        await send({
          type: 'letter:pdf',
          paragraphs: res.paragraphs || res.text.split(/\n\n+/),
          subject: res.subject || '',
          company: posting.organisation || '',
          cv_id: page.cvId,
        }),
      ),
    );
    wrap.append(insert, copy, pdf);
  }

  idle();
  // The popup's "Rédiger ma lettre": the click there is the user's, so it runs from here.
  page.ui.runLetter = () => (page.ai ? write() : null);
  return wrap;
}
