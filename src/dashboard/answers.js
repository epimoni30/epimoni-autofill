// SPDX-License-Identifier: Apache-2.0
// The dashboard's answers view: what the user kept from open questions, to read, correct or
// delete. Part of the free core: nothing here reaches a network.

const send = (msg) => new Promise((r) => chrome.runtime.sendMessage(msg, (x) => r(x || {})));
const el = (id) => document.getElementById(id);
const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;

function card(a) {
  const li = document.createElement('li');
  li.className = 'answer';
  const label = document.createElement('label');
  label.htmlFor = a.id;
  label.textContent = a.question;
  const text = document.createElement('textarea');
  text.id = a.id;
  text.value = a.answer;
  text.maxLength = 10000;
  const said = document.createElement('span');
  said.className = 'muted grow';
  said.setAttribute('role', 'status');
  text.addEventListener('change', async () => {
    const { ok } = await send({ type: 'answers:update', id: a.id, answer: text.value });
    said.textContent = t(ok ? 'opt_saved' : 'panel_answers_failed');
  });
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'link danger';
  del.textContent = t('trk_delete');
  del.addEventListener('click', async () => {
    if (del.dataset.armed !== '1') {
      del.dataset.armed = '1';
      del.textContent = t('trk_delete_confirm');
      return;
    }
    await send({ type: 'answers:delete', id: a.id });
    await refreshAnswers();
  });
  const foot = document.createElement('div');
  foot.className = 'actions';
  foot.append(said, del);
  li.append(label, text, foot);
  return li;
}

export async function refreshAnswers() {
  const { answers = [] } = await send({ type: 'answers:list' });
  el('answers-list').replaceChildren(...answers.map(card));
  el('answers-empty').hidden = answers.length > 0;
}
