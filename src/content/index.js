// SPDX-License-Identifier: Apache-2.0
// Content script: scan the page, resolve each control, fill what we are confident about,
// and show the user what was touched.
//
// It holds no token and makes no network call: everything goes through the service worker.
// It also never submits: there is no code path here that clicks a submit control or presses
// Enter on a form. That is what keeps the extension inside LinkedIn's "enhance the user's
// own experience" carve-out and the Chrome Web Store single-purpose rule, so it is a
// structural property, not a setting.

(() => {
  if (window.__epimoniLoaded) return;
  window.__epimoniLoaded = true;
  const DEV = typeof EPIMONI_DEV !== 'undefined' && EPIMONI_DEV;

  if (DEV) console.log('[epimoni] content script active on', location.href);

  const resolver = createResolver({
    lexicons: EPIMONI_PACKS,
    autocomplete: EPIMONI_AUTOCOMPLETE,
    lang: document.documentElement.lang,
  });

  // A scoped key names a field of one entry, so its label says which: "Expérience 2 ·
  // Entreprise". Message names cannot hold a dot, hence `field_work_company`.
  const fieldLabel = (k, index) => {
    const label = t(`field_${k.replace('.', '_')}`);
    if (index === undefined || index === null) return label;
    return `${t(`cvsection_${k.slice(0, k.indexOf('.'))}`)} ${index + 1} · ${label}`;
  };

  const report = (what, extra = {}) =>
    send({ type: 'report', name: 'ext_fill', meta: { what, host: location.hostname, ...extra } });
  const seen = (extra = {}) =>
    send({ type: 'report', name: 'ext_seen', meta: { host: location.hostname, ...extra } });

  // What this page's fill and its panel share. The panel's sections (src/content/panel/) are
  // given this object and nothing else of the content script.
  const page = {
    // Everything written so far, in order: what "tout annuler" takes back.
    lastRun: [],
    // Which CV of the library this page is filled from. Null is the active one; the panel's
    // picker sets it for this page only, and the AI features follow it.
    cvId: null,
    // The names of the library's CVs, for the picker.
    choices: [],
    // The CV entries this page was filled from, for the free skills line.
    entries: {},
    // The form's cover-letter box, when it has one: `{el, max}`. Filled by the AI tier only,
    // and only through the panel, never by the fill itself.
    letter: null,
    // Whether this browser has a paired Epimoni account with a live token, which is what the AI
    // features need; `stale`, its token expired; `consent`, paired but the browser still needs
    // the user's consent to send the CV (Firefox). Everything else in the panel is free.
    ai: false,
    stale: false,
    consent: false,
    highlighted: false,
    // The form's open questions, `{el, question}`: the saved answers' section.
    questions: [],
    // The panel's live parts, kept here because in a shipped build its shadow root is closed.
    ui: null,
    report,
    /**
     * The advert on this page. Extraction is free and the analysis is not, so the two are
     * separate: the page is read on sight and nothing is spent until asked.
     *
     * Read once per address: a single-page board (LinkedIn) moves from one job to the next
     * under this same script, and the first job's advert must not be analysed, answered or
     * recorded as the second's. A step below the advert's own address ("/jobs/42/apply") often
     * shows no advert, and is still about the one it came from.
     */
    advert() {
      if (posting && advertAt === location.href) return posting;
      const below =
        advertAt !== null &&
        location.pathname.startsWith(`${new URL(advertAt).pathname.replace(/\/+$/, '')}/`);
      const here = extractPosting(document, location.href);
      if (!here.ok && posting?.ok && below) return posting;
      // One that was not there yet may still be rendering: only a found advert is kept.
      advertAt = here.ok ? location.href : null;
      posting = here;
      return here;
    },
    /** Undo this fill and fill again from another CV, for this page only. */
    async refillFrom(id) {
      page.cvId = id;
      await undoAll({ quiet: true });
      await fill();
    },
  };
  let posting = null;
  // The address `posting` was read at.
  let advertAt = null;
  // The address the last fill ran at, clicked or automatic: automatic filling leaves it alone.
  let filledFor = null;
  // Whether this site fills on its own: the panel offers to turn it on when it does not.
  let siteAuto = false;
  // This page's entry in the local application tracker, once a fill has recorded it.
  let tracked = null;

  /**
   * The letter's character limit: the box's own `maxlength`, else what its label says
   * ("1500 caractères maximum", "max. 1 500 caractères"). Null when neither says.
   */
  function letterLimit(el, bundle) {
    if (el.maxLength > 0) return el.maxLength;
    for (const src of bundle.sources) {
      const m = /\b(\d{1,2} \d{3}|\d{3,5}) (caracteres|characters|signes|caractere)\b/.exec(src.text);
      if (m) return Number(m[1].replace(' ', ''));
    }
    return null;
  }

  /** The cover-letter box among a run's controls, if it is empty and in view. */
  function findLetter(run) {
    const row = run.rows.find(
      (r) => r.decision.key === 'cover_letter' && r.el.tagName === 'TEXTAREA' && !hasUserValue(r.el),
    );
    return row ? { el: row.el, max: letterLimit(row.el, row.bundle) } : null;
  }

  /**
   * The open questions among a run's controls: every box for prose that the engine has no answer
   * for. Wider than `ai-candidate`, because a textarea beside "Prénom" reads as a refused name,
   * and nothing is written on the strength of this: the user keeps and inserts, by hand. A box
   * inside a CV block (a job's description) is that entry's, not a question.
   */
  const findQuestions = (run) =>
    run.rows
      .filter(
        ({ el, decision, bundle }) =>
          decision.action === 'ai-candidate' ||
          (el.tagName === 'TEXTAREA' && decision.action === 'skip' && !bundle.block),
      )
      .map((r) => ({ el: r.el, question: questionText(r.el) }))
      // A question, not a caption: Lever serves "CPF" (a national ID number) as a textarea, and
      // that is neither an answer to reuse nor one to keep.
      .filter(({ question: q }) => q && (/\?\W*$/.test(q) || normalize(q).split(' ').length > 2));

  /**
   * Record this page in the tracker. The worker keys it on the tab's address, so all a page
   * says is what the job is: from the advert when there is one, else the page's title.
   */
  async function track(fields) {
    if (!fields) return;
    const posting = page.advert();
    const res = await send({
      type: 'app:record',
      title: posting.ok ? posting.title : document.title,
      company: posting.ok ? posting.organisation : '',
      from_advert: Boolean(posting.ok),
      fields,
      cv_id: page.cvId,
    });
    if (res.ok) tracked = res;
  }
  let lastSuggestions = [];
  let dismissed = 0;

  // Controls this page has already been through. A re-fill (below) writes and offers only what
  // is not in here, so a field the user emptied on purpose is not filled again behind them.
  const handled = new WeakSet();
  // CV uploads this page has been given the PDF in. Many ATS upload on `change` and then empty
  // the input, which would make it look unanswered to the next click: attaching again would
  // send the employer the same CV twice. Undo releases them.
  const attached = new WeakSet();
  // How long after a fill the page is watched for new questions: a multi-step form (LinkedIn
  // Easy Apply, most ATS wizards) renders its next step after the user presses "Suivant".
  const WATCH_MS = 2 * 60 * 1000;
  let watcher = null;

  /** The attached PDF, fetched from the worker only once a CV upload on this page asks for it. */
  async function loadCvFile() {
    const r = await send({ type: 'cv-file', id: page.cvId });
    if (!r.data) return null;
    const bin = atob(r.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], r.name, { type: r.type });
  }

  const engine = (ctx, skip) =>
    runFill({
      root: document,
      url: location.href,
      profile: ctx.profile,
      entries: ctx.entries,
      files: ctx.files,
      resolver,
      fillers: EPIMONI_FILLERS,
      skip,
    });

  function remember(run) {
    for (const f of run.filled) if (f.key === 'cv_file') attached.add(f.el);
    for (const r of run.rows) handled.add(r.el);
    for (const { group } of run.radioRows) for (const r of group.inputs) handled.add(r);
  }

  function outline(filled) {
    for (const f of filled) {
      f.outline = f.el.style.outline;
      f.el.style.outline = '2px solid #7c5cff';
      if (!f.radio) f.el.style.outlineOffset = '1px';
    }
  }

  function reportRun(run, extra = {}) {
    const { filled, suggestions, blocks } = run;
    report('fill_run', {
      filled: filled.length,
      suggested: suggestions.length,
      ai_candidates: run.ai,
      unknown: run.unknown,
      controls: run.els.length,
      radios: run.radios,
      files: run.files,
      // Which fillers applied here, by id. The per-host fill rate is how a filler proves it
      // earns its place.
      fillers: run.fillers.join(','),
      // Field *names*, never values, which questions we can answer is the thing worth
      // knowing; what this user answered is not ours to collect.
      keys: filled.map((f) => f.key).join(','),
      by_label: filled.filter((f) => f.via !== 'autocomplete').length,
      blocks: new Set(
        blocks.filter((b) => b?.section && b.index !== null).map((b) => `${b.section}#${b.index}`),
      ).size,
      leftover: leftovers(blocks, run.entries).reduce((n, l) => n + l.count, 0),
      ...extra,
    });
  }

  /**
   * One fill of this page. `auto` is a fill nobody clicked for, on a site where the user turned
   * automatic filling on: it says nothing when it has nothing to say (no CV yet, or a form
   * with nothing it recognises), and a page it fills only one field of, a newsletter box or a
   * search bar, is not recorded as an application.
   */
  async function fill({ auto = false } = {}) {
    // In a frame, nothing until the browser says the form is on screen (framegate.js).
    if (!(await frameShown(fillableElements(document), WATCH_MS))) return;
    watcher?.stop();
    if (filledFor !== location.href) tracked = null;
    filledFor = location.href;
    const {
      profile,
      entries = {},
      cv_file: cvFile,
      cv_id: cvId,
      ai,
      stale,
      consent,
    } = await send({ type: 'profile', id: page.cvId });
    page.ai = Boolean(ai);
    page.stale = Boolean(stale);
    page.consent = Boolean(consent);
    page.cvId = cvId || page.cvId;
    page.entries = entries;
    // The names of the other CVs, for the picker. Only when there is more than one.
    page.choices = (await send({ type: 'cv:choices' })).cvs || [];
    siteAuto = Boolean((await send({ type: 'site:auto' })).auto);
    if (DEV) console.log('[epimoni] profile fields:', profile ? Object.keys(profile).length : 0);
    // Nothing to fill from. That is one state, whatever the reason: no account, no hand-off,
    // nothing typed in. It used to say "connect your Epimoni account", which is now advice
    // about only one of the three ways out of it.
    if (!profile || !Object.keys(profile).length) {
      if (auto) return;
      banner('no-profile');
      return;
    }
    const ctx = {
      profile,
      entries,
      files: cvFile ? { cv_file: { name: cvFile.name, load: loadCvFile } } : {},
    };

    // The engine, fillers included, is `runFill` in fill.js: the same code the measurement
    // runs. What stays here is the part a user sees: outlines, the panel, the telemetry.
    // A click goes over the whole page again (a block the user added since is filled, and
    // anything answered is left alone), except a CV upload already given the PDF; only the
    // automatic re-fill skips everything it has seen.
    const run = await engine(ctx, attached);
    run.entries = entries;
    if (auto && !run.filled.length && !run.suggestions.length) return;
    if (DEV && run.errors.length) console.warn('[epimoni] fillers:', run.errors);
    remember(run);
    page.letter = findLetter(run);
    page.questions = findQuestions(run);
    outline(run.filled);
    page.lastRun = run.filled;
    lastSuggestions = run.suggestions;
    dismissed = 0;
    reportRun(run);
    await track(auto && page.lastRun.length < 2 ? 0 : page.lastRun.length);
    banner('filled', page.lastRun, {
      auto,
      suggested: run.suggestions.length,
      ai: run.ai,
      ongoing: run.ongoing,
      leftovers: leftovers(run.blocks, entries),
    });
    watch(ctx);
  }

  /**
   * Keep filling as the form grows, for a while after a fill.
   *
   * The next step of a wizard, a section rendered late, a block the user added: each used to
   * need another toolbar click. Now new controls are filled the same way, with the same
   * resolver and the same refusals, and only new ones (`handled`). It stops after
   * `WATCH_MS`, on "tout annuler", and on the next click, which starts it again.
   *
   * Added nodes that hold a form control wake it, and so does a container holding controls
   * that a style, a class or `hidden` has just shown. The page's own animations on <html> or
   * <body>, a control's own attributes, and this panel never trigger a scan.
   */
  function watch(ctx) {
    let timer = null;
    let running = false;
    const CONTROLS = 'input, textarea, select, [role="combobox"]';
    // A step can arrive two ways: rendered into the page, or there all along and shown by a
    // style, a class or `hidden`. The second only changes attributes, on a container. A
    // control's own attributes are left out (our outline is one of them), and so are <html>
    // and <body>, which sites restyle on every scroll.
    const shows = (t) =>
      t.nodeType === 1 &&
      t !== document.documentElement &&
      t !== document.body &&
      t.id !== 'epimoni-panel' &&
      !t.matches(CONTROLS) &&
      // Hiding a step never needs a fill, and this keeps a class that flips back and forth on
      // a hidden container from re-scanning the page.
      (t.checkVisibility ? t.checkVisibility() : true) &&
      Boolean(t.querySelector(CONTROLS));
    const obs = new MutationObserver((muts) => {
      const grew = muts.some((m) =>
        m.type === 'attributes'
          ? shows(m.target)
          : Array.from(m.addedNodes).some(
              (n) =>
                n.nodeType === 1 &&
                n.id !== 'epimoni-panel' &&
                (n.matches(CONTROLS) || n.querySelector(CONTROLS)),
            ),
      );
      if (!grew) return;
      clearTimeout(timer);
      timer = setTimeout(refill, 400);
    });
    const stop = () => {
      obs.disconnect();
      clearTimeout(timer);
      clearTimeout(idle);
      if (watcher === self) watcher = null;
    };
    const idle = setTimeout(stop, WATCH_MS);
    const self = { stop };
    watcher = self;
    obs.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'aria-hidden', 'open'],
    });

    async function refill() {
      if (running || watcher !== self) return;
      running = true;
      try {
        // The frame may have been hidden since the first fill.
        if (!(await frameShown(fillableElements(document), 1000))) return;
        const run = await engine(ctx, handled);
        run.entries = ctx.entries;
        remember(run);
        const known = new Set(page.questions.map((q) => q.el));
        const asked = findQuestions(run).filter((q) => !known.has(q.el));
        if (asked.length) {
          page.questions = [...page.questions.filter((q) => q.el.isConnected), ...asked];
          if (page.ui?.host.isConnected) page.ui.answers?.();
        }
        const letterAppeared = !page.letter && findLetter(run);
        if (letterAppeared) page.letter = letterAppeared;
        if (letterAppeared && page.ui?.host.isConnected) page.ui.letter?.();
        if (watcher !== self || (!run.filled.length && !run.suggestions.length)) return;
        outline(run.filled);
        page.lastRun.push(...run.filled);
        lastSuggestions.push(...run.suggestions);
        reportRun(run, { refill: 1 });
        track(page.lastRun.length);
        if (page.ui?.host.isConnected) {
          page.ui.update(page.lastRun, run.suggestions, {
            ai: run.ai,
            leftovers: leftovers(run.blocks, ctx.entries),
          });
        } else {
          banner('filled', page.lastRun, { ai: run.ai, leftovers: leftovers(run.blocks, ctx.entries) });
        }
      } finally {
        running = false;
      }
    }
  }

  /**
   * CV entries with no block on this page, per section the page actually asks for.
   *
   * The extension never clicks "Ajouter une expérience": adding structure to somebody's form
   * is the page's business and theirs. So it says what is left, and a second click after they
   * add a block fills it: filled blocks read as answered, and block *k* still maps to entry
   * *k*. A section the page does not ask for is not "left over"; it is simply not asked.
   */
  function leftovers(blocks, entries) {
    const seen = new Map();
    for (const b of blocks) {
      if (!b?.section || b.index === null) continue;
      seen.set(b.section, Math.max(seen.get(b.section) ?? -1, b.index));
    }
    return [...seen]
      .map(([section, top]) => ({ section, count: (entries[section]?.length || 0) - (top + 1) }))
      .filter((l) => l.count > 0);
  }

  async function undoAll({ quiet = false } = {}) {
    watcher?.stop();
    for (const { el, outline, radio, undo } of page.lastRun) {
      // `clearValue` goes through the same native-setter-plus-events path as filling.
      // Assigning `selectedIndex = 0` directly (which this did) clears the DOM while
      // leaving the framework's state holding the old value, so the form still submits it.
      // A filler's widget is undone the filler's way, through the same guarded API.
      if (undo)
        await Promise.resolve()
          .then(undo)
          .catch(() => {});
      else if (radio) clearRadio(el);
      else clearValue(el);
      el.removeAttribute('data-epimoni-filled');
      attached.delete(el);
      // Restore whatever outline the page had, rather than assuming there was none.
      el.style.outline = outline || '';
      // Switching CV undoes to refill: not the user rejecting what was filled.
      if (!quiet) report('field_rejected', {});
    }
    page.lastRun = [];
    document.getElementById('epimoni-panel')?.remove();
  }

  /**
   * "Ajoutée à vos candidatures", and the one thing the extension cannot know by itself:
   * whether the user sent it. It never submits, so the user says so, in one click.
   */
  function trackerLine() {
    const box = document.createElement('div');
    box.style.cssText = 'margin-top:10px;color:#3f3f46';
    const say = document.createElement('div');
    const render = () => {
      say.textContent = t(tracked.status === 'filled' ? 'panel_tracked' : 'panel_tracked_applied');
      sent.hidden = tracked.status !== 'filled';
      if (tracked.status === 'applied' && tracked.remind_on)
        say.textContent += ` ${t('panel_follow_up', [
          // Read as a local date: `new Date('2026-12-30')` is midnight in London.
          new Date(`${tracked.remind_on}T00:00`).toLocaleDateString(chrome.i18n.getUILanguage(), {
            day: 'numeric',
            month: 'long',
          }),
        ])}`;
    };
    const sent = document.createElement('button');
    sent.textContent = t('panel_mark_applied');
    sent.style.cssText =
      'margin:6px 6px 0 0;border:1px solid #e4e4e7;background:#fafafa;border-radius:8px;padding:5px 10px;cursor:pointer;font:inherit;color:#18181b';
    sent.addEventListener(
      'click',
      byUser(async () => {
        const res = await send({ type: 'app:applied' });
        if (res.ok) tracked = { ...tracked, status: res.status, remind_on: res.remind_on };
        render();
      }),
    );
    const open = document.createElement('button');
    open.textContent = t('panel_open_tracker');
    open.style.cssText =
      'margin-top:6px;border:0;background:none;padding:0;cursor:pointer;font:inherit;color:#7c5cff;font-weight:600';
    open.addEventListener(
      'click',
      byUser(() => send({ type: 'open-tracker' })),
    );
    box.append(say, sent, open);
    render();
    return box;
  }

  /**
   * "Rempli avec [CV court ▾]": which CV of the library filled this page, and another one in
   * one step. Choosing undoes this fill and fills again from the other CV, for this page only:
   * the one the extension uses everywhere else is chosen in the popup or on the CV page.
   */
  function picker() {
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;margin:0 22px 8px 0;color:#71717a';
    row.append(t('panel_filled_with'));
    const select = document.createElement('select');
    select.style.cssText =
      'flex:1;min-width:0;font:inherit;color:#18181b;background:#fff;border:1px solid #e4e4e7;border-radius:6px;padding:2px 4px';
    for (const c of page.choices) {
      const o = document.createElement('option');
      o.value = c.id;
      o.textContent = c.label || t('opt_cv_untitled');
      o.selected = c.id === page.cvId;
      select.appendChild(o);
    }
    select.addEventListener(
      'change',
      byUser(() => page.refillFrom(select.value)),
    );
    row.appendChild(select);
    return row;
  }

  /**
   * Under a fill the user asked for: the one click that makes this site fill on its own next
   * time. On a supported job board, or once the user allowed every site for the button, it is
   * done here; on any other site the browser has to be asked first, which only the extension's
   * menu can do, so the line says where.
   */
  function alwaysLine() {
    const line = h('div', 'margin-top:8px;color:#71717a', t('panel_always_offer'), ' ');
    const on = document.createElement('button');
    on.textContent = t('panel_always_on');
    on.style.cssText = 'border:0;background:none;padding:0;color:#7c5cff;font:inherit;cursor:pointer';
    on.addEventListener(
      'click',
      byUser(async () => {
        const res = await send({ type: 'site:auto:on' });
        if (res.ok) siteAuto = true;
        line.replaceChildren(t(res.ok ? 'panel_always_done' : 'panel_always_needs_menu'));
      }),
    );
    line.appendChild(on);
    return line;
  }

  /** Under a fill nobody clicked for: why it happened, and the way to stop it on this site. */
  function autoLine() {
    const line = h('div', 'margin-top:8px;color:#71717a', t('panel_auto_filled'), ' ');
    const off = document.createElement('button');
    off.textContent = t('panel_auto_off');
    off.style.cssText = 'border:0;background:none;padding:0;color:#7c5cff;font:inherit;cursor:pointer';
    off.addEventListener(
      'click',
      byUser(async () => {
        await send({ type: 'site:auto:off' });
        stopAuto();
        line.replaceChildren(t('panel_auto_is_off'));
      }),
    );
    line.appendChild(off);
    return line;
  }

  /**
   * The review surface. A summary panel rather than a chip floating beside each field:
   * anchoring an overlay to a control inside a scrolling ATS form is a well-known way to
   * end up with labels drifting over the page, and the thing the user actually needs is one
   * place that answers "what did you just touch, and can I undo it".
   */
  function banner(kind, filled = [], counts = {}) {
    document.getElementById('epimoni-panel')?.remove();
    page.ui = null;
    // The panel sits in the host page's DOM, so it lives in a closed shadow root: the page's
    // script can see that a panel exists, but not read it, and it lists CV values the user
    // has not put in any field yet (the "à vérifier" suggestions), which are not the page's to
    // read. Development builds open it so the end-to-end suite can.
    const host = document.createElement('div');
    host.id = 'epimoni-panel';
    const panel = document.createElement('div');
    const root = host.attachShadow({ mode: DEV ? 'open' : 'closed' });
    root.appendChild(panel);
    // A named region a screen reader can jump to; what the fill did is announced from `summary`.
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Epimoni');
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') host.remove();
    });
    guardPanel(
      host,
      clickGuard(host, root, panel, {
        onRefuse: () => {
          if (root.getElementById('epimoni-refused')) return;
          const note = h('div', 'margin:0 22px 8px 0;color:#b91c1c', t('guard_refused'));
          note.id = 'epimoni-refused';
          note.setAttribute('role', 'status');
          panel.prepend(note);
        },
      }),
    );
    panel.style.cssText = [
      'position:fixed',
      'z-index:2147483647',
      'right:16px',
      'bottom:16px',
      'max-width:320px',
      'font:13px/1.45 system-ui,-apple-system,sans-serif',
      'color:#111',
      'background:#fff',
      'border:1px solid #e4e4e7',
      'border-radius:12px',
      'box-shadow:0 8px 28px rgba(0,0,0,.14)',
      'padding:12px 14px',
      // Fill summary, letter, tailored CV and analysis can outgrow a small window.
      'max-height:calc(100vh - 32px)',
      // Padding and border inside that height, or a full panel starts above the viewport and
      // its close button with it.
      'box-sizing:border-box',
      'overflow:auto',
    ].join(';');

    if (kind === 'no-profile') {
      panel.replaceChildren(h('b', null, 'Epimoni'), h('br'), t('panel_no_profile'));
      // The CV editor is an extension page, which a content script cannot open itself.
      const b = document.createElement('button');
      b.textContent = t('panel_add_cv');
      b.style.cssText =
        'display:block;margin-top:9px;border:1px solid #7c5cff;background:#7c5cff;color:#fff;font-weight:600;border-radius:8px;padding:6px 10px;cursor:pointer;font:inherit';
      b.addEventListener(
        'click',
        byUser(() => send({ type: 'open-options' })),
      );
      panel.appendChild(b);
      const a = document.createElement('a');
      a.href = 'https://www.epimoni30.com/extension-chrome';
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = t('panel_open_epimoni');
      a.style.cssText = 'display:inline-block;margin-top:8px;color:#7c5cff;font-weight:600';
      panel.appendChild(a);
    } else {
      // Re-rendered in place when a re-fill adds to it, so an offer analysis already on screen
      // below it is not thrown away.
      const summary = document.createElement('div');
      summary.setAttribute('aria-live', 'polite');
      const render = (list, c) => {
        const headline =
          list.length === 1 ? t('panel_filled_one') : t('panel_filled_many', [String(list.length)]);
        const line = 'margin-top:8px;color:#3f3f46';
        summary.replaceChildren(
          h('b', null, headline),
          ...(c.ai
            ? [
                h('br'),
                h(
                  'span',
                  'color:#71717a',
                  c.ai === 1 ? t('panel_open_questions_one') : t('panel_open_questions', [String(c.ai)]),
                ),
              ]
            : []),
          h(
            'ul',
            'margin:8px 0 0;padding-left:18px;color:#3f3f46',
            ...list.map((f) => h('li', null, fieldLabel(f.key, f.index))),
          ),
          ...(c.leftovers || []).map((l) =>
            h('div', line, t('panel_leftover', [String(l.count), t(`cvsection_${l.section}`)])),
          ),
          ...(c.ongoing ? [h('div', line, t('panel_tick_current'))] : []),
          h('div', 'margin-top:10px;color:#71717a', t('panel_review')),
        );
      };
      render(filled, counts);
      if (page.choices.length > 1) panel.appendChild(picker());
      panel.appendChild(summary);
      const undo = document.createElement('button');
      undo.textContent = t('panel_undo');
      undo.style.cssText =
        'margin-top:10px;border:1px solid #e4e4e7;background:#fafafa;border-radius:8px;padding:5px 10px;cursor:pointer;font:inherit;color:#18181b';
      undo.addEventListener('click', byUser(undoAll));
      panel.appendChild(undo);
      if (counts.auto) panel.appendChild(autoLine());
      else if (!siteAuto) panel.appendChild(alwaysLine());
      if (tracked) panel.appendChild(trackerLine());
      page.ui = {
        host,
        panel,
        update: (list, fresh, c) => {
          render(list, { ...counts, ...c });
          suggestionSection(panel, fresh, page.ui.offer);
        },
      };
    }
    if (kind !== 'no-profile') {
      suggestionSection(
        panel,
        lastSuggestions.filter((x) => !x.accepted && !x.dismissed),
      );
      page.ui.offer = offerSection(page, panel);
      // The letter goes above the analysis. A box that shows up later, on a wizard's second
      // step, gets its section then.
      page.ui.letter = () => {
        if (!page.ui.letterBox) page.ui.letterBox = letterSection(page, panel, page.ui.offer);
      };
      page.ui.letter();
      // Built again when a wizard's next step asks something new. Only the last build stays:
      // each waits for the worker, and two can be out at once.
      const { ui } = page;
      ui.answers = async () => {
        if (!page.questions.length) return;
        const box = await answersSection(page, panel, ui.offer);
        ui.answersBox?.remove();
        ui.answersBox = box;
      };
      ui.answers();
      if (!page.ui.tailorBox) page.ui.tailorBox = tailorSection(page, panel, page.ui.offer);
    }

    const close = document.createElement('button');
    close.textContent = '×';
    close.setAttribute('aria-label', t('panel_close'));
    close.style.cssText =
      'position:absolute;top:6px;right:8px;border:0;background:none;font-size:16px;cursor:pointer;color:#a1a1aa';
    close.addEventListener('click', () => host.remove());
    panel.appendChild(close);
    document.documentElement.appendChild(host);
  }

  /**
   * The fields the resolver named but would not commit to.
   *
   * These are the ones the landing page calls "à vérifier": ambiguous between two keys, or
   * below the fill threshold. The engine is right to refuse them (a wrong value in a
   * submitted application is unrecoverable) but refusing silently and showing a number was
   * half a feature. Here the user gets the value and one click either way.
   */
  function suggestionSection(panel, list, before = null) {
    if (!list.length) return;

    const box = document.createElement('div');
    box.style.cssText = 'margin-top:10px;padding-top:10px;border-top:1px solid #e4e4e7';
    box.append(h('div', 'color:#71717a;margin-bottom:6px', t('panel_to_check', [String(list.length)])));

    for (const s of list) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-top:5px';

      const label = document.createElement('span');
      label.style.cssText =
        'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#3f3f46';
      // A file is shown by its name: the value itself is the document.
      const shown = isFile(s.value) ? s.value.name : s.value;
      label.textContent = `${fieldLabel(s.key, s.index)} : ${shown}`;
      label.title = String(shown);
      // Hovering the row points at the field it is about, which is the cheapest way to answer
      // "which box is this?" without anchoring an overlay to a control inside a scrolling form.
      row.addEventListener('mouseenter', () => {
        s.el.style.outline = '2px dashed #a1a1aa';
      });
      row.addEventListener('mouseleave', () => {
        if (!s.accepted) s.el.style.outline = s.prevOutline || '';
      });

      const accept = document.createElement('button');
      accept.textContent = '✓';
      accept.setAttribute('aria-label', t('panel_accept'));
      accept.style.cssText =
        'border:1px solid #e4e4e7;background:#fafafa;border-radius:6px;padding:1px 7px;cursor:pointer;font:inherit;color:#18181b';
      accept.addEventListener(
        'click',
        byUser(async () => {
          // Through the same path as a fill, the native setter, or the owning filler's writer,
          // or a controlled form keeps the old value in its state and submits that instead.
          const { ok, undo } = await writeOne(s.el, s.value, s.owner, [], s.key);
          if (!ok) return;
          s.undo = undo;
          s.accepted = true;
          if (isFile(s.value)) attached.add(s.el);
          s.el.style.outline = '2px solid #7c5cff';
          // Joining `page.lastRun` is what puts it under "tout annuler": an accepted suggestion is
          // a fill, and it must be as undoable as one.
          page.lastRun.push({
            el: s.el,
            key: s.key,
            index: s.index,
            value: isFile(s.value) ? s.value.name : s.value,
            via: 'suggest',
            outline: s.prevOutline,
            undo: s.undo,
          });
          report('field_accepted', { key: s.key });
          row.remove();
          if (!box.querySelector('button')) box.remove();
        }),
      );

      const dismiss = document.createElement('button');
      dismiss.textContent = '×';
      dismiss.setAttribute('aria-label', t('panel_dismiss'));
      dismiss.style.cssText =
        'border:1px solid #e4e4e7;background:transparent;border-radius:6px;padding:1px 7px;cursor:pointer;font:inherit;color:#a1a1aa';
      dismiss.addEventListener(
        'click',
        byUser(() => {
          s.el.style.outline = s.prevOutline || '';
          s.dismissed = true;
          dismissed += 1;
          report('field_rejected', { key: s.key });
          row.remove();
          if (!box.querySelector('button')) box.remove();
        }),
      );

      s.prevOutline = s.el.style.outline;
      row.append(label, accept, dismiss);
      box.appendChild(row);
    }
    if (before?.isConnected) panel.insertBefore(box, before);
    else panel.appendChild(box);
  }

  /**
   * A line in the panel when the popup asked for something this page cannot give: no advert
   * to analyse, no letter box to write for.
   */
  function panelNote(key) {
    if (!page.ui?.panel) return;
    const d = document.createElement('div');
    d.style.cssText = 'margin-top:10px;padding-top:10px;border-top:1px solid #e4e4e7;color:#b45309';
    d.textContent = t(key);
    page.ui.panel.appendChild(d);
  }

  // `after` is the popup's AI action, run after the fill that finds the advert and the letter
  // box: the user's click in the popup is the request, the way a click in the panel is.
  chrome.runtime.onMessage.addListener((msg, _s, respond) => {
    if (msg?.type === 'fill') {
      fill().then(() => {
        if (msg.after === 'analyse') (page.ui?.runAnalyse || (() => panelNote('panel_no_advert')))();
        else if (msg.after === 'letter') (page.ui?.runLetter || (() => panelNote('panel_no_letter_box')))();
        else if (msg.after === 'tailor') (page.ui?.runTailor || (() => panelNote('panel_no_advert')))();
      });
      respond({ ok: true });
    }
    // The popup's "Enregistrer cette offre": what the job is. Nothing is filled or sent.
    if (msg?.type === 'job') {
      const posting = page.advert();
      respond(
        posting.ok
          ? { title: posting.title || document.title, company: posting.organisation, from_advert: true }
          : { title: document.title },
      );
    }
    return false;
  });

  // Development builds only: lets a test drive a fill without a toolbar click. A shipped
  // build has EPIMONI_DEV false, so a crafted URL can never make the extension act.
  if (DEV && new URLSearchParams(location.search).get('epimoni_autofill') === '1') {
    console.log('[epimoni] autofill trigger seen');
    fill();
  }

  /**
   * What became of this application page, reported once as the user leaves it.
   *
   * The editor's `session_id` has no analogue here, there is no page load to belong to and
   * the worker is killed every thirty seconds, so the unit is one page: how much we filled,
   * and what the user did with what we only proposed. That last number is the one read on
   * whether the "à vérifier" tier is useful or merely noise.
   *
   * `visibilitychange → hidden` rather than `unload`: `unload` does not fire reliably on
   * mobile or on a bfcache restore, and is the classic way to lose the very events you were
   * counting on. `pagehide` is kept as the belt to that braces, and a `once` guard stops the
   * pair from double-counting when both fire.
   */
  let ended = false;
  function endSession() {
    if (ended) return;
    if (!page.lastRun.length && !lastSuggestions.length) return; // nothing happened; say nothing
    ended = true;
    const accepted = page.lastRun.filter((f) => f.via === 'suggest').length;
    send({
      type: 'report',
      name: 'ext_session_end',
      meta: {
        host: location.hostname,
        filled: page.lastRun.length - accepted,
        accepted,
        rejected: dismissed,
        // The number `fill_run` cannot know, and the reason this event is worth sending at
        // all: proposed, and the user left without answering either way. A high share here
        // means the "à vérifier" list is being ignored rather than used.
        unanswered: Math.max(lastSuggestions.length - accepted - dismissed, 0),
      },
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') endSession();
  });
  window.addEventListener('pagehide', endSession);

  // On a declared site, offer rather than act: filling a form the user has not asked about
  // is how an extension surprises somebody mid-application.
  if (document.querySelector('form, [role="form"]')) {
    const els = fillableElements(document);
    if (els.length >= 3) seen({ controls: els.length });
  }

  /**
   * Unless the user turned automatic filling on for this site, from the popup. Then an
   * application form is filled as it appears: on load, or when a single-page site renders it
   * after "Postuler", or at a new address. Once per address, so "tout annuler" is final for
   * that page, and never over a fill the user already clicked for. The form growing after
   * that is the re-fill's business (`watch`), as after a click.
   */
  let autoObserver = null;
  let autoTimer = null;
  let autoDoneFor = null;
  const AUTO_MS = 30 * 60 * 1000;
  function stopAuto() {
    autoObserver?.disconnect();
    autoObserver = null;
    clearTimeout(autoTimer);
  }
  function autoCheck() {
    if (autoDoneFor === location.href) return;
    if (fillableElements(document).length < 3) return;
    autoDoneFor = location.href;
    if (filledFor === location.href) return;
    fill({ auto: true });
  }
  send({ type: 'site:auto' }).then(({ auto }) => {
    if (!auto) return;
    autoCheck();
    let pending = null;
    autoObserver = new MutationObserver(() => {
      clearTimeout(pending);
      pending = setTimeout(autoCheck, 500);
    });
    autoObserver.observe(document.documentElement, { childList: true, subtree: true });
    autoTimer = setTimeout(stopAuto, AUTO_MS);
  });
})();
