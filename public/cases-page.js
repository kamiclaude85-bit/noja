/*
 * «پرونده‌های فعال»: a buyer who paid becomes a case (the lead is closed as «تحویل پرونده»). Only the online panel has
 * cases (names and phones never come to the PC). Host: GET /api/cases, POST /api/cases/{id} (versioned, 409 on a clash),
 * POST /api/cases/{id}/delete (soft, with a reason). The money is read from the lead and shown read-only:
 * «دریافتی» = confirmed prepay and fee − confirmed refunds; «طلب نامشخص» = the lead has no final price.
 */
'use strict';

const CS = { data: { cases: [], stages: {}, reasons: [] }, deleted: [], loaded: false, stage: 'all', tab: 'live', view: null, timer: null, pending: [], q: '', undo: null };
const csMoney = (v) => `${formatPrice(Math.round(v || 0))} تومان`;
const csName = (c) => (c && c.name) || c.phone || 'بی‌نام';

async function csLoad() {
  try {
    const r = await api('/api/cases');
    CS.data = { cases: Array.isArray(r.cases) ? r.cases : [], stages: r.stages || {}, reasons: r.reasons || [] };
    if (CS.tab === 'deleted') { const d = await api('/api/cases?deleted=1'); CS.deleted = Array.isArray(d.cases) ? d.cases : []; }
    if (can('cases.edit')) { try { CS.pending = (await api('/api/cases/pending-leads')).leads || []; } catch (_) { CS.pending = []; } }
    CS.loaded = true;
  } catch (e) { CS.loaded = true; toast(e.message, 'err'); }
}

async function renderCases(view, params) {
  if (!App.host) return renderLeadsDoor(view, { hash: '#/cases', title: 'پرونده‌های فعال روی پنل آنلاین است' });
  CS.view = view;
  if (params && params.get('ws')) return renderCaseWorkspace(view, params.get('ws'));
  if (params && params.get('id') && /^C[a-f0-9]{14}$/.test(params.get('id'))) { location.replace(`#/cases/${params.get('id')}`); return undefined; }
  if (!CS.loaded) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'list' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))));
  await csLoad();
  csDraw();
  const id = params && params.get('id');
  if (id && CS.data.cases.some((c) => c.id === id)) csDrawer(id);
  clearInterval(CS.timer);
  CS.timer = setInterval(async () => {
    if (!document.body.contains(view) || location.hash.split('?')[0] !== '#/cases') { clearInterval(CS.timer); return; }
    if (document.hidden || (overlay && overlay.kind === 'case')) return;
    await csLoad();
    csDraw();
  }, 30000);
}

function csDraw() {
  const view = CS.view;
  if (!view || !document.body.contains(view)) return;
  const ae = document.activeElement;
  if (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName) && view.contains(ae)) return;
  const every = CS.data.cases;
  const all = every.filter((c) => c.stage !== 'settled');
  const doneAll = every.filter((c) => c.stage === 'settled');
  const n = (...st) => all.filter((c) => !c.isTest && st.includes(c.stage)).length; // test cases are not in the counts
  const kpi = (t, v, sub) => h('div', { class: 'kpi' }, h('span', { class: 'kpi-top' }, t), h('span', { class: 'kpi-v num' }, v), sub ? h('span', { class: 'kpi-s' }, sub) : null);
  const received = all.filter((c) => !c.isTest).reduce((s, c) => s + ((c.money && c.money.received) || 0), 0);
  const tab = (k, label, cnt) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(CS.tab === k), onclick: async () => { CS.tab = k; await csLoad(); csDraw(); } }, label, cnt != null ? h('small', { class: 'num' }, fa(cnt)) : null);
  const chip = (k, label, cnt) => h('button', { type: 'button', class: 'chip-btn', 'aria-pressed': String(CS.stage === k), onclick: () => { CS.stage = k; csDraw(); } }, label, h('small', { class: 'num' }, ` ${fa(cnt)}`));
  const qn = P.normalizeText(L.en(CS.q.trim()));
  const cars = (c) => ((c.want && c.want.models) || []).map((m) => m.label).join(' ');
  const done = qn ? doneAll.filter((c) => P.normalizeText(`${c.name || ''} ${c.phone || ''} ${cars(c)}`).includes(qn)) : doneAll;
  const list = CS.tab === 'deleted' ? CS.deleted : CS.tab === 'done' ? done : all.filter((c) => CS.stage === 'all' || c.stage === CS.stage);
  view.replaceChildren(h('div', { class: 'page cs-page' },
    pageHead('پرونده‌های فعال', 'خریدارانی که پیش‌پرداختشان تأیید شده و به پرونده تحویل شده‌اند.'),
    h('div', { class: 'kpis cs-kpis' },
      kpi('فعال', fa(n('active')), 'در جست‌وجوی خودرو'),
      kpi('بازدید و کارشناسی', fa(n('visit', 'inspect'))),
      kpi('مبایعه تا انتقال', fa(n('sale', 'transfer'))),
      kpi('مجموع دریافتی', csMoney(received), 'پیش‌پرداخت و کارمزد منهای بازپرداخت')),
    App.perms && App.perms.includes('*') ? h('div', { class: 'cs-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: csTestCreate }, 'پروندهٔ آزمایشی')) : null,
    csUndoBar(),
    csPendingBox(),
    h('div', { class: 'stage-tabs ld-tabs', role: 'tablist' }, tab('live', 'فعال', all.length), tab('done', 'پرونده مشتریان', doneAll.length), tab('deleted', 'حذف‌شده‌ها', CS.tab === 'deleted' ? CS.deleted.length : null)),
    CS.tab === 'live' ? h('div', { class: 'chips cs-filter', role: 'group', 'aria-label': 'مرحله' }, chip('all', 'همه', all.length), Object.entries(CS.data.stages).filter(([k]) => k !== 'settled').map(([k, t]) => chip(k, t, n(k)))) : null,
    CS.tab === 'done' ? h('input', { class: 'cs-q', type: 'search', placeholder: 'جستجو: نام، شماره یا خودرو', value: CS.q, 'aria-label': 'جستجو در پرونده مشتریان', oninput: (e) => { CS.q = e.target.value; csDraw(); } }) : null,
    list.length ? h('div', { class: 'cs-list' }, list.map(CS.tab === 'deleted' ? csDeletedRow : csRowWrap))
      : h('div', { class: 'empty' }, CS.tab === 'deleted' ? 'پرونده‌ٔ حذف‌شده‌ای نیست.' : CS.tab === 'done' ? 'هنوز پروندهٔ تمام‌شده‌ای نیست.' : 'هنوز پرونده‌ای نیست. وقتی پیش‌پرداخت یک لید تأیید شد، در کارت لید «پرداخت شد» را بزنید.')));
}

const csCell = (label, ...kids) => h('div', { class: 'cs-cell' }, h('small', { class: 'cs-lab' }, label), h('div', { class: 'cs-val' }, ...kids));
function csMoneyCell(c) {
  const m = c.money || {};
  return csCell('وضعیت مالی', h('b', { class: 'num' }, csMoney(m.received)), m.unknown ? h('span', { class: 'ld-pill warn', title: 'قیمت نهایی در لید ثبت نشده' }, 'طلب نامشخص') : null);
}
/** Hours left to take a case back to its lead (24 h from the hand-over); 0 when too late or not handed over. */
function csUndoLeft(c) {
  const l = c.lead;
  if (!l || !l.handedAt || !(l.inCase || l.stage === 'handed') || c.deletedAt) return 0;
  return Math.max(0, Math.ceil((l.handedAt + 24 * 3600000 - Date.now()) / 3600000));
}
async function csUndo(c) {
  try {
    await api(`/api/cases/${encodeURIComponent(c.id)}/undo`, { method: 'POST', body: {} });
    CS.undo = null;
    toast('پرونده به لید برگشت');
    await csLoad(); csDraw();
  } catch (e) { toast(e.message, 'err'); }
}
function csRowWrap(c) {
  const left = csUndoLeft(c);
  return h('div', { class: 'cs-wrap' }, csRow(c),
    left && can('cases.edit') ? h('div', { class: 'cs-undo-row' }, h('small', { class: 'muted' }, `${fa(left)} ساعت برای برگشت مانده`),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => csUndo(c) }, 'برگرداندن به لید')) : null);
}
/** After a hand-over from this page: a bar with the way back and the hours left. */
function csUndoBar() {
  const u = CS.undo;
  if (!u) return null;
  return h('div', { class: 'ld-inc cs-undo', role: 'status' }, h('span', { class: 'grow' }, `پروندهٔ «${u.name}» ساخته شد.`),
    h('button', { class: 'btn ghost sm', type: 'button', onclick: () => csUndo(u.c) }, 'برگرداندن'),
    h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'بستن', onclick: () => { CS.undo = null; csDraw(); } }, icon('x', 'sm')));
}
/** «پرداخت‌شده‌ها که هنوز لیدند»: shown only when there are some. */
function csPendingBox() {
  const p = CS.pending || [];
  if (!p.length || !can('cases.edit')) return null;
  const one = async (x) => csHandoff([x]);
  return h('section', { class: 'ld-req cs-pending' },
    h('h3', { class: 'd-h' }, `پرداخت‌شده‌ها که هنوز لیدند (${fa(p.length)})`),
    h('div', { class: 'cs-list' }, p.map((x) => h('div', { class: 'cs-card' },
      csCell('نام', h('b', null, x.name || x.phone || 'بی‌نام')),
      csCell('مرحله', ldChip((L.stageLabel ? L.stageLabel(x.stage) : x.stage) || x.stage, ''), x.fin ? h('span', { class: 'ld-pill warn', title: 'مالی روی لید می‌ماند' }, 'مالی روی لید') : null),
      csCell('دریافتی', h('b', { class: 'num' }, csMoney(x.received)), x.assignedToName ? h('small', { class: 'muted' }, ` · ${x.assignedToName}`) : null),
      h('button', { class: 'btn sm primary', type: 'button', onclick: () => csHandoffDialog([x]) }, 'تحویل به پرونده')))),
    p.length > 1 ? h('div', { class: 'cs-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: () => csHandoffDialog(p) }, `تحویل همهٔ ${fa(p.length)} مورد`)) : null);
}
function csHandoffDialog(list) {
  openDialog(list.length > 1 ? `تحویل همهٔ ${fa(list.length)} مورد به پرونده؟` : 'تحویل به پرونده؟', h('div', null,
    h('p', null, 'این لیدها از صف پیگیری بیرون می‌روند و پروندهٔ فعال می‌شوند (مالی و مبایعه روی لید می‌ماند):'),
    h('ul', { class: 'cs-names' }, list.map((x) => h('li', null, x.name || x.phone || 'بی‌نام')))), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; close(); await csHandoff(list); } }, 'بله، تحویل شود')]);
}
async function csHandoff(list) {
  try {
    const r = await api('/api/cases/handoff-bulk', { method: 'POST', body: { ids: list.map((x) => x.id) } });
    toast(r.made ? `${fa(r.made)} پرونده ساخته شد` : 'پرونده‌ای ساخته نشد', r.made ? undefined : 'err');
    await csLoad();
    if (list.length === 1 && r.made) { const c = CS.data.cases.find((x) => x.leadId === list[0].id); if (c) CS.undo = { name: csName(c), c }; }
    csDraw();
  } catch (e) { toast(e.message, 'err'); }
}
async function csTestCreate() {
  try {
    const r = await api('/api/cases/test', { method: 'POST', body: {} });
    toast('پروندهٔ آزمایشی ساخته شد؛ در هیچ گزارش مالی نمی‌آید.');
    location.hash = `#/cases/${r.case.id}`;
  } catch (e) { toast(e.message, 'err'); }
}
function csRow(c) {
  return h('button', { type: 'button', class: 'cs-card', onclick: () => { location.hash = `#/cases/${c.id}`; } },
    csCell('نام', h('b', null, csName(c)), c.isTest ? h('span', { class: 'ld-pill warn', title: 'در هیچ گزارش مالی نمی‌آید' }, 'آزمایشی') : null),
    csCell('تماس', h('span', { class: 'num', dir: 'ltr' }, c.phone || '—')),
    csCell('منبع', c.source || '—'),
    csCell('مرحله', ldChip(CS.data.stages[c.stage] || c.stage, c.stage === 'settled' ? 'done' : '')),
    csMoneyCell(c));
}
function csDeletedRow(c) {
  return h('div', { class: 'cs-card cs-gone' },
    csCell('نام', h('b', null, csName(c))),
    csCell('دلیل حذف', c.deleteReason || '—', c.deleteNote ? h('small', { class: 'muted' }, ` · ${c.deleteNote}`) : null),
    csCell('تاریخ', c.deletedAt ? L.jd(c.deletedAt) : '—'),
    csCell('حذف‌کننده', c.deletedBy || '—'),
    csMoneyCell(c));
}

function csDrawer(id) {
  const c = CS.data.cases.find((x) => x.id === id) || CS.deleted.find((x) => x.id === id);
  if (!c) return;
  const gone = !!c.deletedAt;
  const ro = gone || !can('cases.edit');
  let cur = c;
  const saved = h('span', { class: 'ld-saved', role: 'status', 'aria-live': 'polite' });
  const flash = (t) => { saved.textContent = t; if (t) setTimeout(() => { if (saved.textContent === t) saved.textContent = ''; }, 2500); };
  // one save at a time; the version read is sent back, a clash (409) shows the fresher copy
  const ctl = { later: null, onSaved: null };
  let busy = Promise.resolve();
  const save = (patch) => { busy = busy.then(async () => {
    try {
      const r = await api(`/api/cases/${cur.id}`, { method: 'POST', body: { version: cur.version, ...patch } });
      cur = r.case;
      const i = CS.data.cases.findIndex((x) => x.id === cur.id);
      if (i >= 0) CS.data.cases[i] = cur;
      flash('ذخیره شد');
      csDraw();
      if (ctl.onSaved) ctl.onSaved();
      return true;
    } catch (e) {
      if (e.status === 409 && e.body && e.body.case) { cur = e.body.case; const i = CS.data.cases.findIndex((x) => x.id === cur.id); if (i >= 0) CS.data.cases[i] = cur; toast(e.message, 'err'); csDrawer(cur.id); }
      else toast(e.message, 'err');
      return false;
    }
  }); return busy; };
  let timer = null;
  const later = (set) => { clearTimeout(timer); flash('در حال ذخیره…'); timer = setTimeout(() => save({ set }), 700); };
  ctl.later = later;
  const field = (label, node, wide) => h('label', { class: `field${wide ? ' wide' : ''}` }, h('span', null, label), node);
  const name = h('input', { value: cur.name || '', maxlength: 120, disabled: ro || null, oninput: () => later({ name: name.value }) });
  const source = h('input', { value: cur.source || '', maxlength: 60, disabled: ro || null, oninput: () => later({ source: source.value }) });
  const stage = h('select', { disabled: ro || null, onchange: async () => { if (await save({ set: { stage: stage.value } })) csDraw(); } },
    Object.entries(CS.data.stages).map(([k, t]) => h('option', { value: k, selected: k === cur.stage || null }, t)));
  const note = h('textarea', { rows: 2, maxlength: 2000, placeholder: 'یادداشت تازه…', disabled: ro || null });
  const notes = h('div', { class: 'cs-notes' });
  const drawNotes = () => notes.replaceChildren(...(cur.notes || []).slice().reverse().map((n) => h('div', { class: 'cs-note' }, h('small', { class: 'muted' }, `${n.by ? `${n.by} · ` : ''}${L.jd(n.t)} ${L.clock ? L.clock(n.t) : ''}`), h('div', null, n.text))));
  drawNotes();
  const m = cur.money || {};
  const visits = h('div', { class: 'cs-visits' });
  if (!gone && can('leads.view')) api('/api/leads/visits').then((r) => {
    const mine = (r.visits || []).filter((v) => v.leadId === cur.leadId);
    if (!mine.length) return;
    visits.replaceChildren(h('h3', { class: 'd-h' }, 'بازدیدها (فقط خواندنی، روی لید)'), ...mine.map((v) => h('div', { class: 'cs-note' }, h('small', { class: 'muted' }, `${L.jd(v.at)} ${L.clock ? L.clock(v.at) : ''}`), ` ${v.carTitle || ''}${v.place ? ` — ${v.place}` : ''}`)), h('a', { class: 'btn ghost sm', href: `#/leads?id=${encodeURIComponent(cur.leadId)}` }, 'باز کردن در لید'));
  }).catch(() => {});
  const optsNode = csOptions(() => cur, ro, ctl);
  optsNode.hidden = true;
  const infoNode = h('div', { class: 'cs-info' });
  const pick = (k) => { infoNode.hidden = k !== 'info'; optsNode.hidden = k !== 'opts'; for (const b of tabsNode.children) b.setAttribute('aria-selected', String(b.dataset.k === k)); };
  const tabsNode = h('div', { class: 'stage-tabs ld-tabs', role: 'tablist' }, [['info', 'اطلاعات'], ['opts', 'جستجو و گزینه‌ها']].map(([k, t]) => h('button', { type: 'button', role: 'tab', 'data-k': k, 'aria-selected': String(k === 'info'), onclick: () => pick(k) }, t)));
  const panel = h('aside', { class: 'drawer ld-drawer cs-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': csName(cur) },
    h('div', { class: 'drawer-head' }, h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'بستن', onclick: closeOverlay }, icon('x')), h('span', { class: 'grow' }, 'پروندهٔ فعال')),
    h('div', { class: 'drawer-body' }, tabsNode, infoNode,
      gone ? h('div', { class: 'notice' }, icon('alert', 'sm'), h('div', null, `حذف شد: ${cur.deleteReason || ''}${cur.deleteNote ? ` — ${cur.deleteNote}` : ''} (${cur.deletedBy || ''}، ${L.jd(cur.deletedAt)})`)) : null,
      h('div', { class: 'ld-eg' }, field('نام', name), field('منبع', source), field('مرحله', stage),
        field('تماس', h('input', { value: cur.phone || '', disabled: true, dir: 'ltr' }))),
      h('div', { class: 'cs-money' }, h('b', { class: 'num' }, csMoney(m.received)), h('small', { class: 'muted' }, ` دریافتی از ${fa(m.payments || 0)} پرداخت تأییدشده`),
        m.unknown ? h('span', { class: 'ld-pill warn' }, 'طلب نامشخص') : null,
        h('div', null, h('small', { class: 'muted' }, 'مالی روی لید می‌ماند و اینجا فقط خوانده می‌شود.'))),
      visits,
      h('h3', { class: 'd-h' }, 'یادداشت‌ها'),
      ro ? null : h('div', { class: 'cs-addnote' }, note, h('button', { class: 'btn sm', type: 'button', onclick: async () => { const t = note.value.trim(); if (!t) return; if (await save({ notes: [{ text: t }] })) { note.value = ''; drawNotes(); } } }, 'افزودن')),
      notes,
      h('div', { class: 'cs-actions' },
        h('details', { class: 'cs-more' }, h('summary', { class: 'btn ghost sm' }, 'بیشتر'), h('div', { class: 'cs-more-pop' },
          h('a', { class: 'btn ghost sm', href: `#/leads?id=${encodeURIComponent(cur.leadId)}` }, cur.lead && cur.lead.inCase ? 'مالی و مبایعه (روی لید)' : 'لید این پرونده'),
          !gone && csUndoLeft(cur) && can('cases.edit') ? h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { await csUndo(cur); closeOverlay(); } }, `برگرداندن به لید (${fa(csUndoLeft(cur))} ساعت مانده)`) : null)),
    saved,
        !gone && can('cases.delete') ? h('button', { class: 'btn danger-ghost sm', type: 'button', onclick: () => csDeleteDialog(cur) }, icon('trash', 'sm'), 'حذف') : null)));
  const bodyEl = panel.querySelector('.drawer-body');
  infoNode.append(...Array.from(bodyEl.children).slice(2));
  dsSectionize(infoNode, 'مشخصات پرونده');
  bodyEl.append(optsNode);
  openOverlay([h('div', { class: 'scrim', onclick: closeOverlay }), panel], null, { kind: 'case', id });
}

/** Soft delete: a reason from the list (and a few words for «سایر»); the case goes to «حذف‌شده‌ها». */
function csDeleteDialog(c, onDone) {
  let reason = '';
  const note = h('input', { maxlength: 300, placeholder: 'توضیح کوتاه (برای «سایر» لازم است)' });
  const chips = h('div', { class: 'chips' }, CS.data.reasons.map((r) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': 'false',
    onclick: (e) => { reason = r; $$('button', chips).forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); } }, r)));
  // a confirmed deposit nobody gave back: the choice is explicit (refund first, or cancel with it still held)
  const held = c.ledgerOn && c.ledger ? Math.max(0, (c.ledger.heldService || 0) + (c.ledger.heldPurchase || 0)) : Math.max(0, (c.money && c.money.received) || 0);
  let keep = false;
  const choose = (v) => { keep = v; for (const b of $$('.cs-dep button', box)) b.setAttribute('aria-pressed', String((b.dataset.k === 'keep') === v)); };
  const box = h('div', null, h('p', { class: 'muted' }, 'پرونده پاک نمی‌شود؛ با دلیل و ردپا به «حذف‌شده‌ها» می‌رود. لید هم با همین دلیل «منصرف» بسته می‌شود.'), chips, note,
    held > 0 ? h('div', { class: 'cs-dep' }, h('p', { class: 'form-error' }, 'بیعانهٔ ' + fa(Math.round(held / 10000) / 100) + ' میلیون تومان هنوز بازپرداخت نشده.'),
      h('div', { class: 'chips' },
        h('button', { class: 'chip-btn', type: 'button', 'data-k': 'refund', 'aria-pressed': 'false', onclick: () => { closeOverlay(); if (typeof cwRefund === 'function') cwRefund(c); else toast('از صفحهٔ پرونده «بازگرداندن بیعانه» را بزنید', 'err'); } }, 'اول بازپرداخت را ثبت می‌کنم'),
        h('button', { class: 'chip-btn', type: 'button', 'data-k': 'keep', 'aria-pressed': 'false', disabled: !(App.perms && App.perms.includes('*')) || null, onclick: () => choose(true) }, App.perms && App.perms.includes('*') ? 'بیعانه برنمی‌گردد و درآمد ثبت می‌شود' : 'فقط مالک می‌تواند بیعانه را درآمد ثبت کند'))) : null);
  openDialog(`حذف پروندهٔ «${csName(c)}»`, box, (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      if (!reason) { toast('دلیل حذف را انتخاب کنید', 'err'); return; }
      if (held > 0 && !keep) { toast('برای بیعانه یکی از دو راه را انتخاب کنید', 'err'); return; }
      if (held > 0 && !confirm(`بیعانهٔ ${fa(Math.round(held / 10000) / 100)} میلیون تومان (${fa(held.toLocaleString('en'))} تومان) به مشتری برنمی‌گردد و همین حالا درآمد ثبت می‌شود. تأیید می‌کنید؟`)) return;
      try { await api(`/api/cases/${c.id}/delete`, { method: 'POST', body: { reason, note: note.value, deposit: keep ? 'income' : '', confirmAmount: keep ? held : 0 } }); close(); closeOverlay(); toast('پرونده حذف شد (در «حذف‌شده‌ها» می‌ماند)'); await csLoad(); csDraw(); if (onDone) onDone(); } catch (e) { toast(e.message, 'err'); }
    } }, 'حذف')]);
}
