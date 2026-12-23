// SPDX-License-Identifier: Apache-2.0

import {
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

/** The field a rewrite changed, in the user's words: "Expérience 2", "Compétences". */
function changedField(key) {
  const m = /^experience\.(\d+)\./.exec(key);
  if (m) return `${t('cvsection_work')} ${Number(m[1]) + 1}`;
  const names = {
    title: 'field_current_title',
    summary: 'field_summary',
    skills: 'opt_skills',
    languages: 'opt_languages',
    certifications: 'cvsection_certificates',
  };
  return names[key] ? t(names[key]) : key;
}

/**
 * "Adapter mon CV à cette offre": the AI rewrites the CV for the advert on this page and the
 * result is a new CV in the library, beside the original, which stays as it was. From here the
 * user can fill this form from it (its PDF goes into the CV upload), download that PDF, or
 * read it over in the dashboard. Spends only on a click.
 */
export function tailorSection(page, panel, before) {
  const posting = page.advert();
  if (!posting.ok) return null;
  const wrap = section(panel, before);
  const line = lineIn(wrap);
  const pdfButton = (id) =>
    rowButton(t('panel_tailor_pdf'), async () => download(await send({ type: 'cv-file', id })));
  const readButton = () => rowButton(t('panel_tailor_review'), () => send({ type: 'open-options' }));

  const idle = () => {
    // Filled from a CV already adapted (to this offer or another): adapting it again would
    // spend a call to rewrite a rewrite. Say so, and keep what is useful.
    const inUse = page.choices.find((c) => c.id === page.cvId);
    if (inUse?.tailored) {
      line(t('panel_tailor_in_use', [inUse.label || '']), '#15803d');
      wrap.append(pdfButton(inUse.id), readButton());
      return;
    }
    line(t('panel_tailor_offer'));
    const go = rowButton(t('panel_tailor_cta'), run);
    wrap.appendChild(go);
    if (page.ai) return;
    disable(go);
    needsAccount(wrap, page);
  };

  async function run() {
    wrap.textContent = '';
    line(t('panel_tailor_working'), '#71717a');
    const res = await send({
      type: 'tailor',
      posting,
      cv_id: page.cvId,
      host: location.hostname,
      lang: uiLang(),
    });
    wrap.textContent = '';
    if (!res.ok) {
      line(refusal(res, 'panel_tailor_empty'));
      wrap.appendChild(rowButton(t('panel_retry'), run));
      return;
    }
    if (res.saved) done(res.saved);
    else review(res.proposals);
  }

  /**
   * Every proposal with a box to tick. A rewrite of what the CV says is ticked; one that adds
   * something the CV did not say (a bullet, a skill, a summary where there was none) is not,
   * and says why: only the user knows whether they did it.
   */
  function review(proposals) {
    line(t('panel_tailor_review_intro', [String(proposals.length)]));
    const boxes = [];
    for (const p of proposals) {
      const box = h('input', 'margin:3px 0 0;accent-color:#7c5cff');
      box.type = 'checkbox';
      box.checked = !p.adds;
      boxes.push([box, p.i]);
      const body = h(
        'div',
        'min-width:0;font-size:12px;color:#3f3f46',
        h('b', null, changedField(p.key)),
        p.adds ? h('div', 'color:#b45309', t('panel_tailor_adds')) : null,
        h(
          'div',
          'white-space:pre-wrap;max-height:84px;overflow:auto;margin-top:2px;padding:4px 6px;background:#fafafa;border:1px solid #e4e4e7;border-radius:6px;color:#18181b',
          p.improved,
        ),
        p.reason ? h('div', 'color:#71717a;margin-top:2px', p.reason) : null,
      );
      wrap.appendChild(
        h('label', 'display:flex;gap:7px;align-items:flex-start;margin-top:8px;cursor:pointer', box, body),
      );
    }
    const make = rowButton(
      t('panel_tailor_make'),
      async () => {
        const accept = boxes.filter(([b]) => b.checked).map(([, i]) => i);
        if (!accept.length) {
          note.textContent = t('panel_tailor_none');
          return;
        }
        make.disabled = true;
        const saved = await send({ type: 'tailor:save', posting, cv_id: page.cvId, accept });
        if (saved.ok) return done(saved);
        make.disabled = false;
        note.textContent = t(saved.kind === 'library-full' ? 'panel_tailor_full' : 'panel_analyse_failed');
      },
      'primary',
    );
    wrap.appendChild(make);
    const note = line('', '#b45309');
    // The panel can be long by now (fill, tracker, skills, letter): bring the list up.
    wrap.scrollIntoView({ block: 'nearest' });
  }

  function done(saved) {
    wrap.textContent = '';
    line(t('panel_tailor_done', [saved.label]), '#15803d');
    const use = rowButton(t('panel_tailor_use'), () => page.refillFrom(saved.cv_id), 'primary');
    wrap.append(use, pdfButton(saved.cv_id), readButton());
    wrap.scrollIntoView({ block: 'nearest' });
  }

  idle();
  // The popup's "Adapter mon CV": the click there is the user's, so it runs from here.
  page.ui.runTailor = () => (page.ai ? run() : null);
  return wrap;
}
