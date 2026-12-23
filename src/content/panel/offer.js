// SPDX-License-Identifier: Apache-2.0

import { highlightTerms, mentions, skillTerms } from '../keywords.js';
import {
  CONNECT,
  EDITOR,
  allowance,
  button,
  disable,
  h,
  link,
  needsAccount,
  plansUrl,
  refusal,
  section,
  send,
  t,
  uiLang,
} from './ui.js';

const percent = (n) => `${Number(n)} %`;

/**
 * "Voir l'analyse complète": the same run, opened on the site.
 *
 * `id` + `ml` is the editor's documented arrival contract (`utils/editorLink.js`): `ml` is a
 * stored run whose own `analysis_type` decides where it lands, and `id` names the document to
 * lay it over. There is no `cv` because `cvVSoffer-doc` stores no `cv_id`: the CV is already
 * the builder document this run was made from.
 */
function fullAnalysisHref({ ml_id: mlId, builder_id: builderId }) {
  const params = new URLSearchParams();
  if (builderId) params.set('id', builderId);
  params.set('ml', mlId);
  return `${EDITOR}?${params.toString()}`;
}

/**
 * "Vos compétences citées dans l'annonce": the free half of reading an advert. A plain match
 * of the CV's skills against the advert's text, on this machine, with a button that marks them
 * in the page. What it cannot say (what the advert asks for that the CV lacks, and how much
 * that matters) is the paid analysis just below it.
 */
function skillSection(page, panel, posting) {
  const terms = skillTerms(page.entries);
  if (!terms.length) return;
  const { found } = mentions(terms, posting.text);
  const box = section(panel);
  box.append(
    h(
      'div',
      null,
      found.length
        ? t('panel_skills_found', [String(found.length), String(terms.length)])
        : t('panel_skills_none'),
    ),
  );
  if (!found.length) return;
  const chip =
    'border-radius:999px;padding:1px 8px;background:#efebff;color:#4c1d95;font-size:12px;white-space:nowrap';
  const label = () => t(page.highlighted ? 'panel_skills_unmark' : 'panel_skills_mark');
  const toggle = button(
    label(),
    () => {
      page.highlighted = !page.highlighted;
      const marked = highlightTerms(page.highlighted ? found : []);
      if (page.highlighted && !marked) page.highlighted = false; // nothing drawable: do not toggle
      toggle.textContent = label();
    },
    { kind: 'link', style: 'margin-top:7px;font-weight:600' },
  );
  box.append(
    h('div', 'display:flex;flex-wrap:wrap;gap:4px;margin-top:6px', ...found.map((x) => h('span', chip, x))),
    toggle,
  );
}

/**
 * The offer half of the panel: is this advert worth applying to, and where am I short.
 *
 * It offers, it never runs on its own. Extraction is free, but the comparison is a metered LLM
 * call, and spending somebody's daily quota because they opened a page is both a cost and a
 * consent problem. One click, and only after they ask.
 *
 * It needs a paired account. A free account gets one analysis a day, the website's own window,
 * and a paying customer is not metered at all. The cost is named *before* the button, not
 * discovered as a refusal afterwards.
 */
export function offerSection(page, panel) {
  const posting = page.advert();
  if (!posting.ok) return null; // not a posting page, or a wall, so say nothing rather than guess
  skillSection(page, panel, posting);
  const box = section(panel);
  // Replaces what the section says; the nodes are built with `h`, never parsed.
  const say = (...nodes) => box.replaceChildren(...nodes.filter(Boolean));

  const idle = () => {
    const go = button(t('panel_analyse_cta'), run, { kind: 'primary' });
    say(h('div', 'margin-bottom:8px', t('panel_offer_found')), go);
    if (page.ai) return allowance(box, { plans: true });
    disable(go);
    needsAccount(box, page);
  };

  async function run() {
    say(h('div', 'color:#71717a', t('panel_analysing')));
    const res = await send({
      type: 'analyse',
      cv_id: page.cvId,
      posting,
      host: location.hostname,
      lang: uiLang(),
    });
    if (res.ok) show(res);
    else refuse(res);
  }

  function show(res) {
    const { score, weakest } = res.teaser || {};
    const gaps = (weakest || []).map((w) => h('li', null, `${t(`section_${w.name}`)}: ${percent(w.score)}`));
    say(
      score === null || score === undefined
        ? null
        : h('div', 'font-size:15px;font-weight:700', t('panel_match', [percent(score)])),
      gaps.length ? h('div', 'color:#71717a;margin-top:6px', t('panel_weakest')) : null,
      gaps.length ? h('ul', 'margin:4px 0 0;padding-left:18px', ...gaps) : null,
    );
    if (!res.ml_id) return;
    // `linkable` is the worker's answer, not a guess from `ml_id`: only a paired account can
    // open the run on the site, because /editeur reads it back through a session that owns it.
    // Without one, the offer is the thing an account would buy: keeping this.
    if (!res.linkable) {
      box.appendChild(link(CONNECT, t('panel_keep_analysis')));
      return;
    }
    const full = link(fullAnalysisHref(res), t('panel_see_full'));
    // The click is the hand-off. The run itself is already paid for: the site reads it back
    // through the unmetered `/ml/detail/{ml_id}`.
    full.addEventListener('click', () => page.report('handoff_site'));
    box.appendChild(full);
  }

  function refuse(res) {
    // `empty`: the comparison came back having assessed nothing. The quota is not spent (the
    // backend refunds the window when it refuses), so the one thing to offer is another go.
    say(h('div', null, refusal(res, 'panel_empty')));
    const under = { style: 'margin-top:8px' };
    if (['empty', 'failed', 'network'].includes(res.kind)) {
      // The user's click, not an automatic second attempt: a retry is another model call, and
      // spending one unasked trades a visible failure for an invisible bill.
      box.appendChild(button(t('panel_retry'), run, under));
    } else if (res.kind === 'no-cv') {
      // The editor is an extension page, so it goes through the worker, not through an href.
      box.appendChild(button(t('panel_add_cv'), () => send({ type: 'open-options' }), under));
    } else if (res.kind === 'quota') box.appendChild(link(plansUrl(), t('panel_quota_cta')));
    else if (res.kind === 'expired') box.appendChild(link(CONNECT, t('panel_open_epimoni')));
  }

  idle();
  // The popup's "Analyser l'offre": the click there is the user's, so it runs from here.
  page.ui.runAnalyse = () => (page.ai ? run() : null);
  return box;
}
