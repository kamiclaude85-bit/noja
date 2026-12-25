/*
 * «بازدیدها» (#/visits): the visits of the buyers, in groups (today, coming, without a result, done) or in a month
 * calendar; the dialogs to plan a visit and to save a Karnameh inspection (used from the lead drawer too).
 * The visits already stored on the ads («قرار بازدید») are shown read-only, marked «آگهی»; they are not migrated.
 * Host: GET/POST /api/leads/visits. Only the online panel has leads, so only it has this page.
 */
'use strict';

const VS = { data: { visits: [], now: 0 }, loaded: false, mode: 'list', month: 0, view: null };
const VS_RESULT = { liked: 'پسندید', rejected: 'رد کرد', needs_inspection: 'نیاز به کارشناسی' };
const VS_HOUR = 36e5;
const vsAt = (t) => `${L.jd(t)} · ساعت ${L.clock(t)}`;

async function vsLoad() {
  try {
    const r = await api('/api/leads/visits');
    VS.data = { visits: Array.isArray(r.visits) ? r.visits : [], now: r.now || Date.now() };
    VS.loaded = true;
    vsBadge();
  } catch (_) { VS.loaded = true; }
}

const vsMine = (v) => !App.perms || !App.me || v.expertId === App.me.id || v.leadOwner === App.me.id;
/** The nav badge: my planned visits of today. */
function vsBadge() {
  const T = L.dayOf(Date.now());
  const n = VS.data.visits.filter((v) => v.status === 'planned' && vsMine(v) && L.dayOf(v.at) === T).length;
  for (const b of $$('[data-badge="visits"]')) { b.hidden = !n; b.textContent = n ? fa(n) : ''; b.title = `${fa(n)} بازدید امروز`; }
}
setInterval(() => { if (App.host && !document.hidden) vsLoad().catch(() => {}); }, 120000);
setTimeout(() => { if (App.host && (!App.perms || can('leads.view'))) vsLoad().catch(() => {}); }, 3500);

// ---------- the visits stored on the ads (read-only) ----------
function vsAdVisits() {
  const out = [];
  for (const a of App.ads.values()) {
    const c = a.crm || {};
    if (c.stage !== 'visit' || !c.visitAt || a.removed) continue;
    const p = a.post || {};
    out.push({ ad: true, id: `ad:${p.token}`, at: c.visitAt, carTitle: p.title || 'آگهی', carUrl: p.url || '', status: 'planned', result: '', note: c.note || '' });
  }
  return out;
}

// ---------- dialogs ----------
/** Plan (or edit) a visit. The car comes from the lead's matched ads, or is typed by hand. */
function ldVisitDialog(l, visit, preset) {
  const v = visit || preset || {};
  const m = visit || preset ? null : ldMatchOf(l);
  const items = m && m.items ? m.items.slice(0, 12) : [];
  const title = h('input', { value: v.carTitle || '', placeholder: 'مثلاً پژو ۲۰۶ تیپ ۲ مدل ۱۳۹۷' });
  const url = h('input', { dir: 'ltr', value: v.carUrl || '', placeholder: 'لینک آگهی (اختیاری)' });
  const price = moneyField({ car: true, value: v.price || '', placeholder: 'قیمت' });
  let token = v.adToken || '';
  const pick = items.length ? h('select', { 'aria-label': 'خودرو از آگهی‌های جورشده' }, h('option', { value: '' }, 'یکی از آگهی‌های جورشده…'),
    items.map((x, i) => h('option', { value: i }, `${x.post.title} — ${ldFaPrice(x.post.price)}`))) : null;
  if (pick) pick.addEventListener('change', () => {
    const x = items[Number(pick.value)];
    if (!x) return;
    title.value = x.post.title || ''; url.value = x.post.url || ''; price.value = Math.round(x.post.price || 0); token = x.token || '';
  });
  const d0 = v.at ? new Date(v.at) : new Date(Date.now() + 864e5);
  const pad = (n) => String(n).padStart(2, '0');
  const wDate = fnDateField(ldJDate(d0.getTime()), { min: null });
  const wTime = h('input', { type: 'time', dir: 'ltr', value: `${pad(d0.getHours())}:${pad(d0.getMinutes())}`, 'aria-label': 'ساعت' });
  const when = h('div', { class: 'when-pair' }, wDate.el, wTime);
  const place = h('input', { value: v.place || '', placeholder: 'نشانی یا محل بازدید' });
  const owner = { id: v.expertId || l.assignedTo || '', name: v.expertName || l.assignedToName || '' };
  const expert = h('select', { 'aria-label': 'کارشناس' }, owner.id ? h('option', { value: owner.id }, owner.name || owner.id) : h('option', { value: '' }, '—'));
  if (App.perms && can('users.manage')) {
    api('/api/users').then((r) => { if (!expert.isConnected) return; expert.replaceChildren(...r.users.filter((u) => u.active).map((u) => h('option', { value: u.id, selected: u.id === owner.id || null }, u.name))); }).catch(() => {});
  }
  const note = h('textarea', { rows: 2, maxlength: 500, placeholder: 'یادداشت (اختیاری)' }, v.note || '');
  const f = (t, el) => h('label', { class: 'field' }, h('span', null, t), el);
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog(visit ? 'ویرایش بازدید' : `بازدید برای «${ldName(l)}»`, dsDialogBody([
    dsSection('خودرو', [pick ? dsWide(f('انتخاب از آگهی‌های جورشده', pick)) : null, dsWide(f('خودرو', title)), dsWide(f('لینک', url)), f('قیمت', price)]),
    dsSection('زمان و محل', [f('زمان', when), f('کارشناس', expert), dsWide(f('محل', place))]),
    dsSection('یادداشت', [dsWide(f('یادداشت', note))])], err),
  (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      err.textContent = '';
      if (wDate.check()) return;
      const [jy, jm, jd] = fnLatin(wDate.input.value).split('/').map(Number);
      const [gy, gm, gd] = NojaParser.jalaliToGregorian(jy, jm, jd);
      const [hh, mi] = (wTime.value || '00:00').split(':').map(Number);
      const at = new Date(gy, gm - 1, gd, hh, mi).getTime();
      if (!Number.isFinite(at)) { err.textContent = 'زمان بازدید را مشخص کنید.'; return; }
      const body = { carTitle: title.value, carUrl: url.value, adToken: token, price: price.value.trim() ? (Number(moneyDigits(price.value)) || 0) : 0, at, place: place.value, expertId: expert.value, note: note.value };
      const btn = e.currentTarget; // null after an await
      if (btn) btn.disabled = true;
      try {
        if (visit) await api(`/api/leads/visits/${visit.id}`, { method: 'POST', body });
        else await api('/api/leads/visits', { method: 'POST', body: { ...body, leadId: l.id, fromMatch: preset && preset.fromMatch ? preset.fromMatch : '' } });
        close(); toast('بازدید ثبت شد.');
        if (preset && typeof preset.onDone === 'function') preset.onDone(); // the case page marks the ad's track
        await Promise.all([vsLoad(), ldLoad()]);
        if (VS.view && document.body.contains(VS.view)) vsDraw();
        ldRefreshCard(l.id);
      } catch (ex) { err.textContent = ex.message; if (btn) btn.disabled = false; }
    } }, 'ثبت')]);
}

/** Save a Karnameh inspection of a car: a done service K1, the stage «کارشناسی» and the 48-hour decision deadline. */
function ldInspectDialog(l, preset) {
  const p = preset || {};
  const items = LD.data.priceList || [];
  const k1 = items.find((x) => x.code === 'K1');
  const car = h('input', { value: p.carTitle || '', placeholder: 'خودروی کارشناسی‌شده' });
  const cost = moneyField({ placeholder: k1 && k1.kind === 'fixed' && k1.value ? `پیش‌فرض ${fa(k1.value)} تومان` : 'هزینه', value: '' });
  const link = h('input', { dir: 'ltr', placeholder: 'لینک گزارش (فایل جدا نگه داشته می‌شود)' });
  const result = h('select', null, [['ok', 'سالم'], ['issues', 'دارای ایراد'], ['reject', 'رد شد']].map(([k, t]) => h('option', { value: k }, t)));
  const given = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true }), 'گزارش همین حالا به خریدار داده شد (مهلت ۴۸ ساعته از الان)');
  const note = h('textarea', { rows: 2, maxlength: 500, placeholder: 'یادداشت' });
  const f = (t, el) => h('label', { class: 'field' }, h('span', null, t), el);
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog(`کارشناسی برای «${ldName(l)}»`, dsDialogBody([
    dsSection('کارشناسی', [dsWide(f('خودرو', car)), f('هزینه', cost), f('نتیجه', result), dsWide(f('لینک گزارش', link))]),
    dsSection('گزارش و یادداشت', [dsWide(given), dsWide(f('یادداشت', note))])], err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      err.textContent = '';
      if (!car.value.trim()) { err.textContent = 'خودرو را بنویسید.'; return; }
      const now = ldNow();
      const r = L.inspectionPatch(l, { carTitle: car.value.trim(), visitId: p.visitId, at: now, cost: cost.value.trim() ? Number(moneyDigits(cost.value)) : '', reportUrl: link.value.trim(), result: result.value, reportGivenAt: given.querySelector('input').checked ? now : 0, note: note.value }, items, now);
      if (r.blocked) { err.textContent = r.msg; return; }
      const btn = e.currentTarget; // null after an await
      if (btn) btn.disabled = true;
      const { inspection, ...patch } = r;
      if (await ldSend(l, patch, 'کارشناسی ثبت شد')) { close(); ldRefreshCard(l.id); if (typeof p.onDone === 'function') p.onDone(result.value, note.value.trim()); } else if (btn) btn.disabled = false;
    } }, 'ثبت')]);
}

/** The result of a visit. «نیاز به کارشناسی» goes straight to the inspection. */
function vsResultDialog(v, hook) {
  const res = h('select', null, [['liked', 'پسندید'], ['rejected', 'رد کرد'], ['needs_inspection', 'نیاز به کارشناسی']].map(([k, t]) => h('option', { value: k, selected: v.result === k || null }, t)));
  const note = h('textarea', { rows: 2, maxlength: 500, placeholder: 'یادداشت' }, v.note || '');
  openDialog(`نتیجهٔ بازدید «${v.carTitle}»`, dsDialogBody([dsSection('نتیجهٔ بازدید', [h('label', { class: 'field' }, h('span', null, 'نتیجه'), res), dsWide(h('label', { class: 'field' }, h('span', null, 'یادداشت'), note))])]), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      try {
        await api(`/api/leads/visits/${v.id}`, { method: 'POST', body: { status: 'done', result: res.value, note: note.value } });
        close(); toast('نتیجه ثبت شد.');
        await Promise.all([vsLoad(), ldLoad()]); vsDraw();
        if (hook && typeof hook.onDone === 'function') hook.onDone(res.value); // the case page marks the ad's track
        const l = ldLead(v.leadId);
        if (res.value === 'needs_inspection' && l && can('leads.edit')) ldInspectDialog(l, { visitId: v.id, carTitle: v.carTitle, ...(hook && hook.inspect ? hook.inspect : {}) });
      } catch (e) { toast(e.message, 'err'); }
    } }, 'ثبت')]);
}

// ---------- the page ----------
function vsRow(v) {
  const l = v.ad ? null : ldLead(v.leadId);
  const ro = !!v.ad || !can('leads.edit');
  const st = v.status === 'cancelled' ? ldChip('لغو شد', 'lost') : v.status === 'done' ? ldChip(VS_RESULT[v.result] || 'انجام شد', v.result === 'rejected' ? 'lost' : 'done') : null;
  return h('li', { class: `vs-row${v.ad ? ' ad' : ''}` },
    h('div', { class: 'vs-when' }, h('b', null, L.clock(v.at)), h('small', { class: 'muted' }, L.jd(v.at))),
    h('div', { class: 'vs-main' },
      h('b', null, v.carUrl ? h('a', { href: v.carUrl, target: '_blank', rel: 'noopener' }, v.carTitle) : v.carTitle, v.ad ? ldChip('آگهی', 'sms') : null, st),
      h('small', { class: 'muted' }, v.ad ? 'قرار بازدید روی خود آگهی' : [`لید: ${v.leadName || ''}`, v.place, v.expertName ? `کارشناس: ${v.expertName}` : '', v.price ? ldFaPrice(v.price) : ''].filter(Boolean).join(' · ')),
      v.note ? h('small', { class: 'muted' }, v.note) : null),
    v.ad ? null : h('div', { class: 'vs-act' },
      v.leadId ? h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { if (!LD.loaded) await ldLoad(); if (ldLead(v.leadId)) ldOpen(v.leadId); } }, 'لید') : null,
      !ro && v.status === 'planned' ? [
        h('button', { class: 'btn primary sm', type: 'button', onclick: () => vsResultDialog(v) }, 'نتیجه'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => l && ldVisitDialog(l, v) }, 'ویرایش'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { if (!confirm('این بازدید لغو شود؟')) return; try { await api(`/api/leads/visits/${v.id}`, { method: 'POST', body: { status: 'cancelled' } }); await vsLoad(); vsDraw(); } catch (e) { toast(e.message, 'err'); } } }, 'لغو')] : null,
      !ro && v.status === 'done' && v.result === 'needs_inspection' && l ? h('button', { class: 'btn sm', type: 'button', onclick: () => ldInspectDialog(l, { visitId: v.id, carTitle: v.carTitle }) }, 'ثبت کارشناسی') : null));
}

/** Today / coming / planned in the past without a result / done (and cancelled). */
function vsGroups(list) {
  const now = Date.now();
  const T = L.dayOf(now);
  const g = { today: [], next: [], open: [], done: [] };
  for (const v of list) {
    if (v.status !== 'planned') g.done.push(v);
    else if (L.dayOf(v.at) === T && v.at >= now - 2 * VS_HOUR) g.today.push(v);
    else if (v.at > now) g.next.push(v);
    else g.open.push(v);
  }
  g.done.sort((a, b) => b.at - a.at);
  return g;
}

/** The Jalali month at `offset` months from this one: { first (ordinal), days, title }. */
function vsMonth(offset) {
  let o = L.dayOf(Date.now());
  const dayJ = (x) => L.jalali(L.dayStart(x) + 12 * VS_HOUR);
  while (dayJ(o).d > 1) o--;
  const step = (dir) => { if (dir > 0) { const m = dayJ(o).m; while (dayJ(o).m === m) o++; } else { o--; while (dayJ(o).d > 1) o--; } };
  for (let i = 0; i < Math.abs(offset); i++) step(offset);
  const j0 = dayJ(o);
  let n = 0;
  while (dayJ(o + n).m === j0.m) n++;
  return { first: o, days: n, title: `${L.MN[j0.m - 1]} ${L.fa(j0.y)}` };
}

function vsCalendar(list) {
  const M = vsMonth(VS.month);
  const T = L.dayOf(Date.now());
  const wd = (o) => (new Date(L.dayStart(o) + 12 * VS_HOUR).getDay() + 1) % 7; // Saturday first
  const cells = [];
  for (let i = 0; i < wd(M.first); i++) cells.push(h('div', { class: 'vs-cell empty' }));
  for (let i = 0; i < M.days; i++) {
    const o = M.first + i;
    const day = list.filter((v) => L.dayOf(v.at) === o);
    cells.push(h('div', { class: `vs-cell${o === T ? ' today' : ''}` }, h('b', null, L.fa(i + 1)),
      day.slice(0, 3).map((v) => h('small', { class: `vs-ev${v.status !== 'planned' ? ' off' : ''}`, title: `${L.clock(v.at)} ${v.carTitle}` }, `${L.clock(v.at)} ${v.carTitle}`)),
      day.length > 3 ? h('small', { class: 'muted' }, `+${fa(day.length - 3)}`) : null));
  }
  return h('div', { class: 'card' },
    h('div', { class: 'vs-calhead' }, h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'ماه بعد', onclick: () => { VS.month++; vsDraw(); } }, icon('left', 'sm')),
      h('b', null, M.title), h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'ماه قبل', onclick: () => { VS.month--; vsDraw(); } }, icon('right', 'sm'))),
    h('div', { class: 'vs-cal' }, ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'].map((x) => h('div', { class: 'vs-wd' }, x)), cells));
}

function vsDraw() {
  const view = VS.view;
  if (!view || !document.body.contains(view)) return;
  const list = [...VS.data.visits, ...vsAdVisits()].sort((a, b) => a.at - b.at);
  const tab = (k, t) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(VS.mode === k), onclick: () => { VS.mode = k; vsDraw(); } }, t);
  let body;
  if (VS.mode === 'cal') body = vsCalendar(list);
  else {
    const g = vsGroups(list);
    const sec = (t, arr, cls) => (arr.length ? h('section', { class: `card vs-sec ${cls || ''}` }, h('div', { class: 'card-h' }, h('h2', null, t), h('small', { class: 'muted' }, fa(arr.length))), h('ul', { class: 'vs-list' }, arr.map(vsRow))) : null);
    body = h('div', { class: 'vs-groups' }, sec('امروز', g.today), sec('پیش رو', g.next), sec('بدون نتیجه (گذشته و هنوز برنامه‌ریزی‌شده)', g.open, 'warn'), sec('انجام‌شده و لغوشده', g.done),
      list.length ? null : h('div', { class: 'empty' }, icon('calendar'), h('b', null, 'هنوز بازدیدی ثبت نشده'), h('span', { class: 'muted' }, 'از کشوی هر لید «برنامه‌ریزی بازدید» را بزنید.')));
  }
  view.replaceChildren(h('div', { class: 'page vs-page' }, h('div', { class: 'stage-tabs', role: 'tablist' }, tab('list', 'فهرست'), tab('cal', 'تقویم ماهانه')), body));
}

async function renderVisits(view) {
  if (!view) return;
  VS.view = view;
  if (!App.host) { view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('بازدیدها', 'بازدید لیدها در پنل آنلاین است.'))); return; }
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'skeleton' })));
  await Promise.all([vsLoad(), LD.loaded ? null : ldLoad()]);
  if (VS.view !== view) return; // the page changed while waiting
  vsDraw();
}

// ---------- phase 4: seller inventory (tab «انبار فروشنده‌ها») and the matches between seller cars and paid buyers ----------
const CAR_ST = { available: 'آمادهٔ فروش', reserved: 'رزرو', sold: 'فروخته شد', withdrawn: 'پس گرفته شد' };
const MATCH_ST = { new: 'تازه', seen: 'دیده شد', offered: 'پیشنهاد شد', dismissed: 'رد شد' };
const INV = { f: 'available' };
const carStatus = (l) => (l.own && l.own.status) || 'available';
const carTitle = (c) => [c.model, c.year ? `مدل ${fa(c.year)}` : '', c.km ? `${fa(Math.round(c.km / 1000))} هزار کیلومتر` : ''].filter(Boolean).join(' · ');

/** The seller leads as cars for sale. Add and edit go through the lead form (type «فروشنده»); a seller pays nothing. */
function ldInventory() {
  const all = LD.data.leads.filter((l) => l.type === 'seller');
  const count = (k) => (k === 'all' ? all.length : all.filter((l) => carStatus(l) === k).length);
  const list = all.filter((l) => INV.f === 'all' || carStatus(l) === INV.f);
  const rows = ldSorted(list);
  const callOf = (l) => { const at = L.callAt(LD.plans.get(l.id)); return at ? L.jd(at) : '—'; };
  const chip = (k, t) => h('button', { type: 'button', class: `chip${INV.f === k ? ' on' : ''}`, onclick: () => { INV.f = k; ldDraw(); } }, `${t} · ${fa(count(k))}`);
  const th = (t) => h('th', null, t);
  return h('div', { class: 'ld-inv' },
    ldSortSelect(),
    h('div', { class: 'chips' }, chip('available', CAR_ST.available), chip('reserved', CAR_ST.reserved), chip('sold', CAR_ST.sold), chip('withdrawn', CAR_ST.withdrawn), chip('all', 'همه')),
    list.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'fn-tb' },
      h('thead', null, h('tr', null, ['ماشین', 'سال', 'کارکرد', 'قیمت درخواستی', 'شهر', 'مسئول', 'وضعیت', 'ثبت', 'تماس', ''].map(th))),
      h('tbody', null, rows.map((l) => { const o = l.own || {}; return h('tr', { class: 'ld-inv-row', tabindex: 0, onclick: () => ldDrawer(l.id) },
        h('td', null, o.model || ldName(l)), h('td', { class: 'num' }, o.year ? fa(o.year) : '—'), h('td', { class: 'num' }, o.km ? `${fa(Math.round(o.km / 1000))} هزار` : '—'),
        h('td', { class: 'num' }, o.price ? ldFaPrice(o.price) : '—'), h('td', null, l.city || '—'), h('td', null, l.assignedToName || '—'), h('td', null, CAR_ST[carStatus(l)] || '—'), h('td', null, Number(l.createdAt) ? L.jd(Number(l.createdAt)) : '—'), h('td', null, callOf(l)), h('td', null, ldReferBtn(l))); })))) : h('p', { class: 'muted' }, 'ماشینی در این وضعیت نیست. «لید تازه» با نوع «فروشنده» و قیمت درخواستی بسازید.'));
}

/** On a buyer card: the seller cars that fit him (only when his work has started); on a seller card: the buyers that fit the car. */
function ldSellerCars(l) {
  const buyer = (l.type || 'buyer') === 'buyer';
  if (!App.perms || !can('leads.view') || (buyer && !l.paid) || (!buyer && l.type !== 'seller') || (l.type === 'seller' && carStatus(l) !== 'available')) return null;
  const box = h('section', { class: 'ld-mt ld-cars' }, h('h3', { class: 'd-h' }, buyer ? 'ماشین‌های آمادهٔ فروش' : 'خریداران مناسب'), h('div', { class: 'skeleton' }));
  const draw = (rows) => {
    if (!box.isConnected) return;
    const show = rows.filter((m) => m.status !== 'dismissed');
    const body = !show.length ? h('p', { class: 'muted' }, buyer ? 'فعلاً ماشین جوری در انبار نیست.' : 'خریدار جوری پیدا نشد.') : h('div', { class: 'ld-rows' }, show.map((m) => {
      const set = async (status) => { try { draw((await api(`/api/seller-matches/${m.buyerId}/${m.sellerId}`, { method: 'POST', body: { status } })).matches); } catch (e) { toast(e.message, 'err'); } };
      return h('div', { class: 'ld-row card' },
        h('span', { class: 'ld-row-m' }, h('b', null, buyer ? carTitle(m.car) : m.buyerName), h('span', { class: 'muted' }, `${ldFaPrice(m.car.price)}${m.car.city ? ` · ${m.car.city}` : ''}${buyer ? '' : ` · ${m.car.model}`} · امتیاز ${fa(m.score)}${m.reopened ? ' · قیمت کم شد' : ''} · ${MATCH_ST[m.status]}`)),
        ldRO() ? null : h('span', { class: 'ld-acts' },
          buyer ? h('button', { class: 'btn sm', type: 'button', onclick: () => ldVisitDialog(l, null, { carTitle: carTitle(m.car), price: m.car.price, place: m.car.city, fromMatch: m.sellerId }) }, 'برنامه‌ریزی بازدید') : null,
          m.status === 'offered' ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: () => set('offered') }, 'پیشنهاد شد'),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: () => set('dismissed') }, 'رد')));
    }));
    box.lastChild.replaceWith(body);
  };
  api(`/api/seller-matches?${buyer ? 'buyer' : 'seller'}=${encodeURIComponent(l.id)}`).then((r) => draw(r.matches)).catch(() => { if (box.isConnected) box.lastChild.replaceWith(h('p', { class: 'muted' }, 'خوانده نشد.')); });
  return box;
}
