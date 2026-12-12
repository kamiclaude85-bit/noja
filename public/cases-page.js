/*
 * «پرونده‌های فعال»: a buyer who paid becomes a case (the lead is closed as «تحویل پرونده»). Only the online panel has
 * cases (names and phones never come to the PC). Host: GET /api/cases, POST /api/cases/{id} (versioned, 409 on a clash),
 * POST /api/cases/{id}/delete (soft, with a reason). The money is read from the lead and shown read-only:
 * «دریافتی» = confirmed prepay and fee − confirmed refunds; «طلب نامشخص» = the lead has no final price.
 */
'use strict';

const CS = { data: { cases: [], stages: {}, reasons: [] }, deleted: [], loaded: false, stage: 'all', tab: 'live', view: null, timer: null };
const csMoney = (v) => `${formatPrice(Math.round(v || 0))} تومان`;
const csName = (c) => (c && c.name) || c.phone || 'بی‌نام';

async function csLoad() {
  try {
    const r = await api('/api/cases');
    CS.data = { cases: Array.isArray(r.cases) ? r.cases : [], stages: r.stages || {}, reasons: r.reasons || [] };
    if (CS.tab === 'deleted') { const d = await api('/api/cases?deleted=1'); CS.deleted = Array.isArray(d.cases) ? d.cases : []; }
    CS.loaded = true;
  } catch (e) { CS.loaded = true; toast(e.message, 'err'); }
}

async function renderCases(view, params) {
  if (!App.host) return renderLeadsDoor(view, { hash: '#/cases', title: 'پرونده‌های فعال روی پنل آنلاین است' });
  CS.view = view;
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
  const all = CS.data.cases;
  const n = (...st) => all.filter((c) => st.includes(c.stage)).length;
  const kpi = (t, v, sub) => h('div', { class: 'kpi' }, h('span', { class: 'kpi-top' }, t), h('span', { class: 'kpi-v num' }, v), sub ? h('span', { class: 'kpi-s' }, sub) : null);
  const received = all.reduce((s, c) => s + ((c.money && c.money.received) || 0), 0);
  const tab = (k, label, cnt) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(CS.tab === k), onclick: async () => { CS.tab = k; await csLoad(); csDraw(); } }, label, cnt != null ? h('small', { class: 'num' }, fa(cnt)) : null);
  const chip = (k, label, cnt) => h('button', { type: 'button', class: 'chip-btn', 'aria-pressed': String(CS.stage === k), onclick: () => { CS.stage = k; csDraw(); } }, label, h('small', { class: 'num' }, ` ${fa(cnt)}`));
  const list = CS.tab === 'deleted' ? CS.deleted : all.filter((c) => CS.stage === 'all' || c.stage === CS.stage);
  view.replaceChildren(h('div', { class: 'page cs-page' },
    pageHead('پرونده‌های فعال', 'خریدارانی که پیش‌پرداختشان تأیید شده و به پرونده تحویل شده‌اند.'),
    h('div', { class: 'kpis cs-kpis' },
      kpi('فعال', fa(n('active')), 'در جست‌وجوی خودرو'),
      kpi('بازدید و کارشناسی', fa(n('visit', 'inspect'))),
      kpi('مبایعه تا انتقال', fa(n('sale', 'transfer'))),
      kpi('مجموع دریافتی', csMoney(received), 'پیش‌پرداخت و کارمزد منهای بازپرداخت')),
    h('div', { class: 'stage-tabs ld-tabs', role: 'tablist' }, tab('live', 'پرونده‌ها', all.length), tab('deleted', 'حذف‌شده‌ها', CS.tab === 'deleted' ? CS.deleted.length : null)),
    CS.tab === 'live' ? h('div', { class: 'chips cs-filter', role: 'group', 'aria-label': 'مرحله' }, chip('all', 'همه', all.length), Object.entries(CS.data.stages).map(([k, t]) => chip(k, t, n(k)))) : null,
    list.length ? h('div', { class: 'cs-list' }, list.map(CS.tab === 'deleted' ? csDeletedRow : csRow))
      : h('div', { class: 'empty' }, CS.tab === 'deleted' ? 'پرونده‌ٔ حذف‌شده‌ای نیست.' : 'هنوز پرونده‌ای نیست. وقتی پیش‌پرداخت یک لید تأیید شد، در کارت لید «پرداخت شد» را بزنید.')));
}

const csCell = (label, ...kids) => h('div', { class: 'cs-cell' }, h('small', { class: 'cs-lab' }, label), h('div', { class: 'cs-val' }, ...kids));
function csMoneyCell(c) {
  const m = c.money || {};
  return csCell('وضعیت مالی', h('b', { class: 'num' }, csMoney(m.received)), m.unknown ? h('span', { class: 'ld-pill warn', title: 'قیمت نهایی در لید ثبت نشده' }, 'طلب نامشخص') : null);
}
function csRow(c) {
  return h('button', { type: 'button', class: 'cs-card', onclick: () => csDrawer(c.id) },
    csCell('نام', h('b', null, csName(c))),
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
  const optsNode = csOptions(() => cur, ro, ctl);
  optsNode.hidden = true;
  const infoNode = h('div', { class: 'cs-info' });
  const pick = (k) => { infoNode.hidden = k !== 'info'; optsNode.hidden = k !== 'opts'; for (const b of tabsNode.children) b.setAttribute('aria-selected', String(b.dataset.k === k)); };
  const tabsNode = h('div', { class: 'stage-tabs ld-tabs', role: 'tablist' }, [['info', 'اطلاعات'], ['opts', 'جستجو و گزینه‌ها']].map(([k, t]) => h('button', { type: 'button', role: 'tab', 'data-k': k, 'aria-selected': String(k === 'info'), onclick: () => pick(k) }, t)));
  const panel = h('aside', { class: 'drawer ld-drawer cs-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': csName(cur) },
    h('div', { class: 'drawer-head' }, h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'بستن', onclick: closeOverlay }, icon('x')), h('span', { class: 'grow' }, 'پروندهٔ فعال'), saved),
    h('div', { class: 'drawer-body' }, tabsNode, infoNode,
      gone ? h('div', { class: 'notice' }, icon('alert', 'sm'), h('div', null, `حذف شد: ${cur.deleteReason || ''}${cur.deleteNote ? ` — ${cur.deleteNote}` : ''} (${cur.deletedBy || ''}، ${L.jd(cur.deletedAt)})`)) : null,
      h('div', { class: 'ld-eg' }, field('نام', name), field('منبع', source), field('مرحله', stage),
        field('تماس', h('input', { value: cur.phone || '', disabled: true, dir: 'ltr' }))),
      h('div', { class: 'cs-money' }, h('b', { class: 'num' }, csMoney(m.received)), h('small', { class: 'muted' }, ` دریافتی از ${fa(m.payments || 0)} پرداخت تأییدشده`),
        m.unknown ? h('span', { class: 'ld-pill warn' }, 'طلب نامشخص') : null,
        h('div', null, h('small', { class: 'muted' }, 'مالی روی لید می‌ماند و اینجا فقط خوانده می‌شود.'))),
      h('h3', { class: 'd-h' }, 'یادداشت‌ها'),
      ro ? null : h('div', { class: 'cs-addnote' }, note, h('button', { class: 'btn sm', type: 'button', onclick: async () => { const t = note.value.trim(); if (!t) return; if (await save({ notes: [{ text: t }] })) { note.value = ''; drawNotes(); } } }, 'افزودن')),
      notes,
      h('div', { class: 'cs-actions' },
        h('a', { class: 'btn ghost sm', href: `#/leads?id=${encodeURIComponent(cur.leadId)}` }, 'لید این پرونده'),
        h('span', { style: 'flex:1' }),
        !gone && can('cases.delete') ? h('button', { class: 'btn danger-ghost sm', type: 'button', onclick: () => csDeleteDialog(cur) }, icon('trash', 'sm'), 'حذف') : null)));
  const bodyEl = panel.querySelector('.drawer-body');
  infoNode.append(...Array.from(bodyEl.children).slice(2));
  bodyEl.append(optsNode);
  openOverlay([h('div', { class: 'scrim', onclick: closeOverlay }), panel], null, { kind: 'case', id });
}

/** Soft delete: a reason from the list (and a few words for «سایر»); the case goes to «حذف‌شده‌ها». */
function csDeleteDialog(c) {
  let reason = '';
  const note = h('input', { maxlength: 300, placeholder: 'توضیح کوتاه (برای «سایر» لازم است)' });
  const chips = h('div', { class: 'chips' }, CS.data.reasons.map((r) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': 'false',
    onclick: (e) => { reason = r; $$('button', chips).forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); } }, r)));
  openDialog(`حذف پروندهٔ «${csName(c)}»`, h('div', null, h('p', { class: 'muted' }, 'پرونده پاک نمی‌شود؛ با دلیل و ردپا به «حذف‌شده‌ها» می‌رود.'), chips, note), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      if (!reason) { toast('دلیل حذف را انتخاب کنید', 'err'); return; }
      try { await api(`/api/cases/${c.id}/delete`, { method: 'POST', body: { reason, note: note.value } }); close(); closeOverlay(); toast('پرونده حذف شد (در «حذف‌شده‌ها» می‌ماند)'); await csLoad(); csDraw(); } catch (e) { toast(e.message, 'err'); }
    } }, 'حذف')]);
}
