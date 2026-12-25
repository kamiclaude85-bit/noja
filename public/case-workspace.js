/*
 * «پروندهٔ فعال» as a page: #/cases/:id. The cases on the right, the case on the left (a phone: the case alone, with a back link).
 * The candidates are the market ads that fit the case's want (NojaLeadMatch.matchCase, as before) drawn with the SAME ad card as the
 * ads page (renderRow), plus the case state of each ad (radyab_case_ads through POST /api/cases/{id}/ad): new / shown / visit /
 * expert / deposit, a reject reason, and the actions. An ad is never deleted: one that left the market stays as a muted «فروخته‌شد» card.
 * Nothing here changes a rule: it only draws what GET /api/cases/{id}/ads and the ads list already hold.
 */
'use strict';

const CW = { id: null, c: null, st: null, items: [], filter: 'all', sort: 'match', view: 'grid', tab: 'opts', cmp: new Set(), counts: {}, root: null, ro: true, gen: 0 };
const cwShamsi = (y) => (y > 1900 ? y - 621 : y);
const cwMil = (v) => `${formatPrice(Math.round((Number(v) || 0) / 1e6))} میلیون`;
const cwSteps = ['visited', 'proposed', 'approved', 'inspection_booked', 'inspection_done'];

/** The same card as the ads page. Its handlers need the browser page's state (B), so it is drawn with a small stand-in and cloned without them. */
function cwAdCard(p, fit) {
  const prev = B;
  B = { compare: new Set(), opts: {}, posts: [], median: 0 };
  let el;
  try { el = renderRow(p, delta(p)).cloneNode(true); } finally { B = prev; }
  // one fixed order for every option: title, specs, condition chips, price, deal badges — each in its own slot, so cards align
  const part = (s) => el.querySelector(s);
  const slot = (cls, ...kids) => h('div', { class: cls }, kids.filter(Boolean));
  const conds = part('.conds') || slot('conds');
  if (fit) conds.append(fit);
  const price = part('.row-side .price');
  if (price) price.remove();
  const rest = [...(part('.row-side') || { children: [] }).children].filter((x) => !x.classList.contains('row-actions'));
  const chips = [...(part('.row-top') || { children: [] }).children];
  el.replaceChildren(part('.thumb'), part('h3'), slot('cw-specs', part('.row-main .where'), part('.facts')), conds, price || slot('price'), slot('cw-badges', ...rest));
  el.cwChips = chips;
  // the clone lost its handlers: it opens the same details drawer as the ads page (clicks on inner links and buttons keep their own job)
  const open = () => cwOpenAd(p);
  el.setAttribute('tabindex', '0');
  el.setAttribute('role', 'button');
  el.style.cursor = 'pointer';
  el.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('a, button, input, select, textarea')) return; open(); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) { e.preventDefault(); open(); } });
  return el;
}

/** The drawer reads the ads page's state (B): it gets a small one of this page's ads. Without a drawer the ad opens in a new tab. */
function cwOpenAd(p) {
  const posts = CW.items.map((it) => it.p).filter(Boolean);
  if (!posts.some((x) => x.token === p.token)) posts.push(p);
  try {
    B = { compare: new Set(), opts: {}, posts, list: posts, median: 0, rows: new Map(), filters: {}, sort: 'default', view: 'list', q: '' };
    openDrawer(p.token);
    if (!(overlay && overlay.kind === 'drawer')) throw new Error('no drawer');
  } catch (_) {
    const url = typeof safeDivarUrl === 'function' ? safeDivarUrl(p.url) : '';
    if (url) window.open(url, '_blank', 'noopener');
    else toast('جزئیات این آگهی در دسترس نیست.', 'err');
  }
}

/**
 * The match score (0-100). The candidates already passed the hard rules (model, budget, year, km), so «share of checks passed» was 100 for all of them.
 * It is now 100 minus penalties for how far each ad sits from what the customer wants: price against the usual price (only when above) and against the
 * budget ceiling, mileage against the limit, year against the wanted range, painted panels, unknown trim, and the matcher's own hints.
 */
function cwScore(w, p, x, chips) {
  let pen = 0;
  const max = Number(w.priceMax) || 0;
  if (x && Number.isFinite(x.pct) && x.pct > 0) pen += Math.min(25, x.pct * 100); // above the usual price
  if (max && p.price) pen += Math.max(0, Math.min(15, ((p.price / max) - 0.8) * 75)); // the closer to the ceiling, the less room
  const km = Number(w.kmMax) || 0;
  if (km && p.mileage != null) pen += Math.max(0, Math.min(15, (p.mileage / km) * 15));
  const lo = cwShamsi(Math.max(Number(w.yearMin) || 0, Number(w.minYear) || 0)); const hi = cwShamsi(Number(w.yearMax) || 0);
  if (p.year && lo && hi && hi > lo) pen += Math.max(0, Math.min(10, ((hi - cwShamsi(p.year)) / (hi - lo)) * 10));
  if (x && x.paint) pen += Math.min(20, x.paint * 8);
  if (x && x.trimUnknown) pen += 8;
  if (x && x.hints) pen += Math.min(10, x.hints.length * 5);
  for (const c of chips) if (c[0] && /بالاتر از بودجه|خارج از بازه|کارکرد زیاد|بیشتر از حد/.test(c[1])) pen += 15;
  return Math.max(0, Math.min(100, Math.round(100 - pen)));
}

/** What fits the want, check by check: [warn?, text]. The score is the share of checks that pass. */
function cwFit(w, p, x) {
  const out = [];
  const max = Number(w.priceMax) || 0; const min = Number(w.priceMin) || 0;
  if (p.price) out.push(max && p.price > max ? [1, 'بالاتر از بودجه'] : min && p.price < min ? [0, 'زیر بودجه'] : [0, 'در بودجه']);
  const lo = cwShamsi(Math.max(Number(w.yearMin) || 0, Number(w.minYear) || 0)); const hi = cwShamsi(Number(w.yearMax) || 0);
  if (p.year && (lo || hi)) { const y = cwShamsi(p.year); out.push((!lo || y >= lo) && (!hi || y <= hi) ? [0, 'سال مناسب'] : [1, 'سال خارج از بازه']); }
  if (Number(w.kmMax) && p.mileage != null) out.push(p.mileage <= Number(w.kmMax) ? [0, 'کارکرد مناسب'] : [1, 'کارکرد زیاد']);
  if (x && x.paint != null) { const mp = w.maxPaintedPanels == null ? 1 : Number(w.maxPaintedPanels); out.push(x.paint <= mp ? [0, x.paint ? `${fa(x.paint)} رنگ‌شده (مجاز)` : 'بدون رنگ'] : [1, 'رنگ‌شدهٔ بیشتر از حد']); }
  if (x && x.trimUnknown) out.push([1, 'تیپ نامشخص']);
  if (x) for (const t of x.hints || []) out.push([1, `اشاره: ${t}`]);
  return { chips: out, score: cwScore(w, p, x, out) };
}

/** furthest step → the filter key and the pill */
function cwKey(s, visit) {
  if (s && s.state === 'rejected') return 'rej';
  const i = (s && s.stageIdx) || 0;
  if (!s || (s.state === 'new' && !i)) return visit ? 'visit' : 'new'; // no record yet = a suggestion nobody looked at
  const tr = s.track || {};
  return i >= 6 ? 'deposit' : i >= 4 ? 'expert' : tr.visited || visit ? 'visit' : i >= 2 ? 'shown' : 'other';
}
/** The ad's visit as the lead-level records say: 'done' (a result was registered), 'booked' (a planned appointment) or null. The stored track is never changed by a booking. */
function cwVisitState(visits, leadId, token) {
  const mine = (visits || []).filter((v) => v.adToken === token && (!leadId || v.leadId === leadId) && v.status !== 'cancelled');
  const done = mine.filter((v) => v.status === 'done').sort((a, b) => b.at - a.at)[0];
  if (done) return { kind: 'done', v: done };
  const planned = mine.filter((v) => v.status === 'planned').sort((a, b) => a.at - b.at)[0];
  return planned ? { kind: 'booked', v: planned } : null;
}
const cwVisit = (it) => cwVisitState(typeof VS !== 'undefined' ? VS.data.visits : [], CW.c && CW.c.leadId, it.token);
const cwKeyOf = (it) => cwKey(it.s, cwVisit(it));
/** inspection dialog value → the server's step result (ok = approved, issues = has defects, reject = rejected) */
const cwInspectResult = (res) => (res === 'ok' ? 'pass' : res === 'issues' ? 'issues' : res === 'reject' ? 'fail' : null);
/** [class, text] of the card pill for a key; the booked visit shows its date, an inspection its result */
function cwPillOf(key, s, visit, when) {
  if (key === 'visit') return visit && visit.kind === 'booked' && !(s && s.track && s.track.visited) ? ['p-inf', `بازدید: ${when(visit.v.at)}`] : ['p-inf', 'بازدید شد'];
  if (key === 'expert') {
    const res = s && s.track && s.track.inspection_done && s.track.inspection_done.result;
    return res === 'pass' ? ['p-ok', 'کارشناسی: تأیید شد'] : res === 'issues' ? ['p-wa', 'کارشناسی: دارای ایراد'] : res === 'fail' ? ['p-er', 'کارشناسی: رد شد'] : ['p-pu', 'کارشناسی'];
  }
  return CW_PILL[key] || null;
}
const CW_PILL = { new: ['p-brand', 'تازه'], shown: ['p-due', 'نشان داده شد'], visit: ['p-inf', 'بازدید شد'], expert: ['p-pu', 'کارشناسی'], deposit: ['p-wa', 'بیعانه'], rej: ['p-er', 'ردشده'], other: ['p-nu', 'بررسی‌نشده'] };

async function cwApi(token, body) {
  const r = await api(`/api/cases/${CW.id}/ad`, { method: 'POST', body: { token, ...body } });
  const a = r.ad || r;
  CW.st.ads[token] = { ...(CW.st.ads[token] || {}), state: a.state, reason: a.reason, checklist: a.checklist, track: a.track, stageIdx: a.stageIdx, updated: a.updated };
  const it = CW.items.find((x) => x.token === token);
  if (it) { it.s = CW.st.ads[token]; it.rejecting = false; }
  return a;
}

async function cwLoadItems() {
  const c = CW.c; const w = c.want || {};
  const have = CW.st.ads;
  let r = (w.models && w.models.length) ? globalThis.NojaLeadMatch.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life }) : null;
  const byTok = new Map();
  for (const x of (r ? r.items : [])) byTok.set(x.token || x.post.token, x);
  const need = Object.keys(have).filter((t) => !(App.marketPosts || []).some((p) => p.token === t));
  if (need.length && !App.archiveLoaded) { await App.ensureArchive(); r = (w.models && w.models.length) ? globalThis.NojaLeadMatch.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life }) : null; for (const x of (r ? r.items : [])) byTok.set(x.token || x.post.token, x); }
  const items = [];
  const seen = new Set();
  for (const [t, x] of byTok) { items.push({ token: t, p: enrich(x.post), x, s: have[t] || null, gone: !!x.post.removed || !!(App.ads.get(t) && App.ads.get(t).removed) }); seen.add(t); }
  for (const t of Object.keys(have)) {
    if (seen.has(t)) continue;
    let post = (App.marketPosts || []).find((q) => q.token === t);
    let gone = false;
    if (!post) {
      try { const a = await api(`/api/ads/${encodeURIComponent(t)}`); post = { token: t, ...a.post }; gone = true; } catch (_) { continue; }
    }
    items.push({ token: t, p: enrich(post), x: null, s: have[t], gone: gone || !!(App.ads.get(t) && App.ads.get(t).removed) });
  }
  for (const it of items) { const f = cwFit(w, it.p, it.x); it.fit = f; it.score = f.score; }
  CW.items = items;
}

const cwTrackStep = (s, k) => !!(s && s.track && s.track[k]);

const cwInspectHook = (t) => ({ onDone: (res, note) => { const r = cwInspectResult(res); if (r) cwApi(t, { step: 'inspection_done', result: r, note: note || '' }).then(cwDraw).catch((ex) => toast(ex.message, 'err')); } });
/** booking a visit does not touch the track; only a registered result (or «بازدید شد») sets 'visited' */
function cwVisitBtns(it, btn, lead, preset, go) {
  const t = it.token; const s = it.s || {}; const vs = cwVisit(it);
  const reload = () => vsLoad().then(cwDraw).catch(() => {});
  const book = btn(cwTrackStep(s, 'visited') || (vs && vs.kind === 'done') ? 'بازدید دیگر' : 'قرار بازدید', () => { const l = lead(); if (l) ldVisitDialog(l, null, preset({ onDone: reload })); });
  if (vs && vs.kind === 'booked' && !cwTrackStep(s, 'visited')) {
    return [btn('نتیجهٔ بازدید', () => vsResultDialog(vs.v, { onDone: (res) => cwApi(t, { step: 'visited' }).then(() => (res === 'rejected' ? cwApi(t, { state: 'rejected', reason: 'سایر' }) : null)).then(() => vsLoad()).then(cwDraw).catch((ex) => toast(ex.message, 'err')), inspect: cwInspectHook(t) }), 'primary')];
  }
  return cwTrackStep(s, 'visited') ? [book] : [book, btn('بازدید شد', go({ step: 'visited' }, 'ثبت شد'))];
}
function cwActions(it) {
  const s = it.s || {}; const t = it.token;
  const go = (body, msg) => async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { await cwApi(t, body); if (msg) toast(msg); cwDraw(); } catch (ex) { toast(ex.message, 'err'); b.disabled = false; }
  };
  const lead = () => { const l = typeof ldLead === 'function' ? ldLead(CW.c.leadId) : null; if (!l) toast('لید این پرونده بارگذاری نشد؛ از «لیدها» باز کن.', 'err'); return l; };
  const preset = (extra) => ({ carTitle: it.p.title || '', carUrl: it.p.url || '', adToken: t, price: it.p.price || 0, ...extra });
  const btn = (txt, fn, cls) => h('button', { class: `btn sm${cls ? ` ${cls}` : ''}`, type: 'button', onclick: fn }, txt);
  const row = h('div', { class: 'cw-act' });
  if (it.gone) return h('div', { class: 'cw-act' }, h('small', { class: 'muted' }, 'آگهی از مبدأ برداشته شد؛ سابقه می‌ماند.'));
  if (s.state === 'rejected') {
    row.append(...[h('small', { class: 'muted' }, s.reason ? `دلیل رد: ${s.reason}` : ''), CW.ro ? null : btn('بازگردانی', go({ state: 'seen' }, 'برگشت به گزینه‌ها'), 'primary')].filter(Boolean));
    return row;
  }
  if (CW.ro) return row;
  // ONE primary button (the next step, same function as «مسیر و مالی»), «رد» always visible, the rest under «بیشتر»
  const sa = typeof cmStepAction === 'function' ? cmStepAction(it) : null;
  if (sa) row.append(btn(sa.label, sa.run, 'primary'));
  row.append(btn('رد', () => { it.rejecting = !it.rejecting; cwDraw(); }, 'ghost'));
  const more = [
    ...cwVisitBtns(it, btn, lead, preset, go).filter((b) => !(sa && sa.key === 'visited' && /^(بازدید شد|نتیجهٔ بازدید)$/.test(b.textContent))),
    cwTrackStep(s, 'inspection_done') || (sa && sa.key === 'inspection_done') ? null : btn('کارشناسی', () => { const l = lead(); if (l) ldInspectDialog(l, preset(cwInspectHook(t))); })];
  const last = cwSteps.slice().reverse().find((k) => cwTrackStep(s, k));
  if (last) more.push(btn('برگرداندن مرحله', go({ step: last, undo: true }, 'برگشت'), 'ghost'));
  const mm = more.filter(Boolean);
  if (mm.length) row.append(h('details', { class: 'cw-more' }, h('summary', { class: 'btn sm ghost' }, 'بیشتر'), h('div', { class: 'cw-more-b' }, mm)));
  return row;
}

function cwCard(it) {
  const key = it.gone ? 'gone' : cwKeyOf(it);
  const pill = cwPillOf(key, it.s, cwVisit(it), (t) => `${L.jd(t)} ${L.clock(t)}`);
  const card = h('div', { class: `cw-card k-${key}${it.gone ? ' gone' : ''}`, 'data-token': it.token });
  const top = h('div', { class: 'cw-ctop' },
    it.gone ? h('span', { class: 'pill p-nu' }, 'فروخته‌شد') : pill ? h('span', { class: `pill ${pill[0]}` }, pill[1]) : null,
    (it.s && it.s.track && it.s.stageIdx) ? h('span', { class: 'cw-tl' }, (CW.st.track || {})[Object.keys(it.s.track).sort((a, b) => (CW.st.order || {})[b] - (CW.st.order || {})[a])[0]] || '') : null,
    it.score != null && !it.gone ? h('span', { class: `cw-match num${it.score >= 80 ? ' hi' : ''}` }, `${fa(it.score)}٪ تطابق`) : null);
  const fit = it.fit && it.fit.chips.length && !it.gone ? h('div', { class: 'cw-fit' }, it.fit.chips.map(([w, t]) => h('span', { class: w ? 'warn' : '' }, t))) : null;
  const rej = it.rejecting ? h('div', { class: 'cw-why' }, h('b', null, 'دلیل رد'), (CW.st.reasons || []).map((r) => h('button', { class: 'chip', type: 'button', onclick: async () => { try { await cwApi(it.token, { state: 'rejected', reason: r }); toast('رد شد'); cwDraw(); } catch (ex) { toast(ex.message, 'err'); } } }, r))) : null;
  const cmp = it.gone || (it.s && it.s.state === 'rejected') ? null : h('label', { class: 'cw-cmp' }, h('input', { type: 'checkbox', checked: CW.cmp.has(it.token) || null, onchange: (e) => {
    if (e.target.checked) { if (CW.cmp.size >= 3) { e.target.checked = false; return; } CW.cmp.add(it.token); } else CW.cmp.delete(it.token);
    cwDrawCmp();
  } }), 'مقایسه');
  const ad = cwAdCard(it.p, fit);
  top.append(...ad.cwChips);
  card.append(...[top, ad, h('div', { class: 'cw-foot' }, cwActions(it), cmp), rej].filter(Boolean));
  return card;
}

const cwMatches = (it, f) => (f === 'all' ? !(it.s && it.s.state === 'rejected') : f === 'rej' ? !!(it.s && it.s.state === 'rejected') : !it.gone && cwKeyOf(it) === f && !(it.s && it.s.state === 'rejected'));
const cwSortFn = (k) => (a, b) => (k === 'price' ? (a.p.price || 9e15) - (b.p.price || 9e15) : k === 'new' ? ((b.p._ad && b.p._ad.firstSeenAt) || 0) - ((a.p._ad && a.p._ad.firstSeenAt) || 0) : (b.score || 0) - (a.score || 0));

function cwDrawCmp() {
  const bar = $('#cwCmpBar'); const tab = $('#cwCmpT');
  if (!bar) return;
  $('#cwCmpN').textContent = `${fa(CW.cmp.size)} کارت انتخاب شد`;
  bar.classList.toggle('on', CW.cmp.size > 0);
  $('#cwCmpGo').disabled = CW.cmp.size < 2;
  if (CW.cmp.size < 2) tab.classList.remove('on');
}

function cwCompare() {
  const list = CW.items.filter((it) => CW.cmp.has(it.token));
  const d = list.map((it) => { const p = it.p; const dl = delta(p); return { t: p.title || 'آگهی', p: p.price || 0, price: p.price ? `${formatPrice(p.price)} تومان` : '—', verdict: dl ? dl.text : '—', year: p.year ? faDigits(p.year) : '—', km: p.mileage != null ? `${formatPrice(p.mileage)} کیلومتر` : '—', city: (globalThis.NojaParse || P).placeOf ? (P.placeOf(p.subtitle) || '—') : '—', cond: it.fit.chips.map((c) => c[1]).join('، ') || '—', score: it.score != null ? `${fa(it.score)}٪` : '—', st: (CW_PILL[cwKeyOf(it)] || ['', ''])[1] }; });
  const best = Math.min(...d.map((x) => x.p || 9e15));
  const r = (k, f, cls) => h('tr', null, h('th', null, k), d.map((x) => h('td', { class: cls ? cls(x) : null }, f(x))));
  $('#cwCmpT').replaceChildren(h('table', { class: 'no-cards' }, h('thead', null, h('tr', null, h('th'), d.map((x) => h('td', null, x.t)))),
    h('tbody', null, r('قیمت', (x) => x.price, (x) => (x.p === best ? 'best' : '')), r('نسبت به معمول', (x) => x.verdict), r('تطابق', (x) => x.score), r('سال', (x) => x.year), r('کارکرد', (x) => x.km), r('شهر', (x) => x.city), r('با خواستهٔ مشتری', (x) => x.cond), r('وضعیت', (x) => x.st))));
  $('#cwCmpT').classList.add('on');
  $('#cwCmpT').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cwDraw() {
  const box = $('#cwAds');
  if (!box) return;
  const f = CW.filter;
  const shown = CW.items.filter((it) => cwMatches(it, f)).sort(cwSortFn(CW.sort));
  // a muted «sold» card goes last
  shown.sort((a, b) => (a.gone ? 1 : 0) - (b.gone ? 1 : 0));
  box.className = `cw-ads${CW.view === 'grid' ? ' grid' : ''}`;
  box.replaceChildren(...(shown.length ? shown.map(cwCard) : [h('div', { class: 'empty' }, f === 'rej' ? 'آگهی ردشده‌ای نیست.' : !(CW.c.want && CW.c.want.models && CW.c.want.models.length) ? 'مدل و بودجهٔ مشتری را در «اطلاعات ← ویرایش خواسته» پر کن؛ بعد گزینه‌ها پیدا می‌شوند.' : 'گزینه‌ای با این فیلتر نیست.')]));
  for (const b of $$('#cwFlt [data-f]')) { const n = CW.items.filter((it) => cwMatches(it, b.dataset.f)).length; $('small', b).textContent = fa(n); b.setAttribute('aria-pressed', String(b.dataset.f === f)); }
  const total = CW.items.filter((it) => cwMatches(it, 'all')).length;
  const t = $('#cwTabOpts small'); if (t) t.textContent = fa(total);
  cwDrawCmp();
  cwNextFill();
}

/** A paid inspection (Karnameh) was done: part of the deposit is already spent. */
function cwInspectionWarn() {
  const rows = (CM && CM.money && CM.money.entries) || [];
  const paid = rows.some((q) => q.kind === 'expert_fee_in' && q.status === 'confirmed') || (CW.st && Object.values(CW.st.ads || {}).some((s) => s && s.track && s.track.inspection_done));
  return paid ? h('p', { class: 'form-error' }, 'توجه: کارشناسی کارنامه (پولی) انجام شده؛ هزینهٔ آن معمولاً از بیعانه کم می‌شود.') : null;
}

/** «بازگرداندن بیعانه»: the case ledger's refund dialog, or (ledger off) a refund payment on the lead, which a manager confirms. */
async function cwRefund(c) {
  try {
    if (c.ledgerOn) { await cmLoad(); cmRefundDialog(); return; }
    let lead = null; let items = [];
    try { const r = await api('/api/leads'); lead = (r.leads || []).find((l) => l.id === c.leadId) || null; items = r.priceList || []; } catch (_) { /* no lead list for this user */ }
    if (!lead) { toast('بیعانهٔ ثبت‌شده‌ای روی لید این پرونده پیدا نشد.', 'err'); return; }
    const refundable = globalThis.NojaLeads.refundable(lead, items);
    const recv = (lead.payments || []).filter((p) => p.status === 'confirmed' && p.kind !== 'refund').reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const amount = moneyField({ store: 'toman', value: String(refundable), placeholder: 'مبلغ' });
    const reason = h('textarea', { rows: 3, maxlength: 300, placeholder: 'دلیل بازپرداخت (اجباری)' });
    const method = h('select', null, [['card', 'کارت'], ['cash', 'نقد'], ['gateway', 'درگاه']].map(([k, t]) => h('option', { value: k }, t)));
    const err = h('p', { class: 'form-error', role: 'alert' });
    const paidInsp = Array.isArray(lead.inspections) && lead.inspections.length;
    openDialog('بازگرداندن بیعانه', dsDialogBody([dsSection('بازپرداخت', [
      h('p', { class: 'muted' }, `دریافت‌شده: ${cmT(recv)} · قابل بازپرداخت: ${cmT(refundable)}. بازپرداخت پس از تأیید مدیر نهایی می‌شود.`),
      paidInsp ? h('p', { class: 'form-error' }, 'توجه: کارشناسی کارنامه (پولی) انجام شده؛ هزینهٔ آن از مبلغ قابل بازپرداخت کم شده است.') : null,
      dsWide(cmField('مبلغ (میلیون تومان)', amount)), cmField('روش', method), dsWide(cmField('دلیل', reason))].filter(Boolean))], err), (close) => [
      h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
      h('button', { class: 'btn primary danger', type: 'button', onclick: async (e) => {
        const v = cmDigits(amount);
        if (reason.value.trim().length < 3) { err.textContent = 'دلیل بازپرداخت را بنویسید.'; return; }
        if (!v) { err.textContent = 'مبلغ را بنویسید.'; return; }
        e.currentTarget.disabled = true;
        try {
          await api(`/api/leads/${encodeURIComponent(lead.id)}/pay`, { method: 'POST', body: { kind: 'refund', amount: v, method: method.value } });
          try { await api(`/api/leads/${encodeURIComponent(lead.id)}`, { method: 'POST', body: { patch: { set: {}, unset: [], notes: [{ id: 'r' + Date.now(), kind: 'info', text: 'دلیل بازپرداخت: ' + reason.value.trim() }] } } }); } catch (_) { /* the payment is saved; the reason note is best effort */ }
          close(); toast('بازپرداخت ثبت شد؛ منتظر تأیید مدیر است');
        } catch (ex) { err.textContent = ex.message; e.currentTarget.disabled = false; }
      } }, 'ثبت بازپرداخت')]);
  } catch (ex) { toast(ex.message, 'err'); }
}

/** «لغو پرونده»: the soft delete (a reason, kept under «حذف‌شده‌ها»); back to the list after it. */
async function cwCancel(c) {
  try { if (!CS.data.reasons || !CS.data.reasons.length) await csLoad(); } catch (_) { /* the dialog says what is missing */ }
  csDeleteDialog(c, () => { location.hash = '#/cases'; });
}

function cwHead(c) {
  const w = c.want || {};
  const chip = (k, v) => (v ? h('span', null, h('small', null, k), h('b', { class: 'num' }, v)) : null);
  const models = (w.models || []).map((m) => m.label || m).join('، ');
  const yLo = Math.max(Number(w.yearMin) || 0, Number(w.minYear) || 0); const yHi = Number(w.yearMax) || 0;
  const order = ['active', 'visit', 'inspect', 'sale', 'transfer', 'settled'];
  const cur = Math.max(0, order.indexOf(c.stage));
  const stages = CS.data.stages || {};
  const news = CW.items.filter((it) => cwKeyOf(it) === 'new' && !it.gone).length;
  return h('section', { class: 'cw-head' },
    h('div', { class: 'r1' }, h('h2', null, csName(c)), h('span', { class: 'pill p-inf' }, stages[c.stage] || c.stage), c.isTest ? h('span', { class: 'pill p-wa', title: 'در هیچ گزارش مالی نمی‌آید' }, 'آزمایشی') : null, h('span', { class: 'sub num' }, [c.phone, c.source].filter(Boolean).join(' · '))),
    c.deletedAt ? null : h('div', { class: 'cw-cancel', role: 'group', 'aria-label': 'کارهای پرونده' },
      App.perms && App.perms.includes('*') && !c.deletedAt ? h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      try { const r = await api(`/api/cases/${c.id}/test`, { method: 'POST', body: { isTest: !c.isTest } }); CW.c = r.case; const i = CS.data.cases.findIndex((x) => x.id === c.id); if (i >= 0) CS.data.cases[i] = r.case; toast(r.case.isTest ? 'پرونده آزمایشی شد.' : 'پرونده از حالت آزمایشی درآمد.'); cwDraw(); } catch (ex) { toast(ex.message, 'err'); }
    } }, c.isTest ? 'برگرداندن از آزمایشی' : 'آزمایشی کردن') : null,
      can('cases.refund') || can('leads.edit') ? h('button', { class: 'btn sm', type: 'button', onclick: () => cwRefund(c) }, 'بازگرداندن بیعانه') : null,
      can('cases.delete') ? h('button', { class: 'btn danger-ghost sm', type: 'button', onclick: () => cwCancel(c) }, 'لغو پرونده') : null),
    h('div', { class: 'want', 'aria-label': 'خواستهٔ مشتری' }, chip('مدل', models || '— (خالی)'),
      chip('بودجه', w.priceMin || w.priceMax ? `${w.priceMin ? cwMil(w.priceMin) : '…'} تا ${w.priceMax ? cwMil(w.priceMax) : '…'}` : ''),
      chip('سال', yLo || yHi ? `${yLo ? faDigits(cwShamsi(yLo)) : '…'} تا ${yHi ? faDigits(cwShamsi(yHi)) : '…'}` : ''),
      chip('کارکرد تا', w.kmMax ? `${formatPrice(w.kmMax)} کیلومتر` : ''),
      chip('رنگ‌شده', w.maxPaintedPanels != null ? `حداکثر ${fa(w.maxPaintedPanels)} قطعه` : '')),
    h('ol', { class: 'cw-steps', 'aria-label': 'مرحلهٔ پرونده' }, order.slice(0, 5).map((k, i) => h('li', { class: i < cur ? 'done' : i === cur ? 'cur' : null }, stages[k] || k))),
    h('div', { class: 'cw-next', id: 'cwNext', role: 'status' }));
}

/** The ONE next action of the case, first match wins: money to confirm → visit due or without a result → next step of the most advanced ad → new ads → waiting. */
function cwNextTask() {
  const c = CW.c; const items = CW.items.filter((it) => !it.gone && !(it.s && it.s.state === 'rejected'));
  const rows = (CM && CM.money && CM.money.entries) || [];
  const ld = typeof ldLead === 'function' ? ldLead(c.leadId) : null;
  const pendingPay = rows.filter((q) => q.status === 'pending').length + (!(CM && CM.money && CM.money.ledgerOn) && ld ? (ld.payments || []).filter((p) => p.status === 'pending').length : 0);
  if (pendingPay && can('leads.pay_confirm')) return { text: `${fa(pendingPay)} پرداخت یا ردیف مالی منتظر تأیید است`, label: 'بررسی و تأیید', run: () => (CM && CM.money && CM.money.ledgerOn ? cwTab('track') : (location.hash = `#/leads?id=${encodeURIComponent(c.leadId)}`)) };
  if (!CW.ro) {
    const eod = new Date(); eod.setHours(23, 59, 59, 999);
    for (const it of items) {
      const vs = typeof cwVisit === 'function' ? cwVisit(it) : null;
      if (vs && vs.kind === 'booked' && !cwTrackStep(it.s, 'visited') && vs.v.at <= eod.getTime()) {
        return { text: `بازدید «${it.p.title || 'آگهی'}» ${vs.v.at < Date.now() - 3600000 ? 'گذشته و نتیجه ندارد' : 'امروز است'}`, label: 'ثبت نتیجهٔ بازدید', run: () => vsResultDialog(vs.v, { onDone: (res) => cwApi(it.token, { step: 'visited' }).then(() => (res === 'rejected' ? cwApi(it.token, { state: 'rejected', reason: 'سایر' }) : null)).then(() => vsLoad()).then(cwDraw).catch((ex) => toast(ex.message, 'err')) }) };
      }
    }
    const adv = items.filter((it) => it.s && it.s.stageIdx).sort((a, b) => b.s.stageIdx - a.s.stageIdx);
    for (const it of adv) { const sa = cmStepAction(it); if (sa) return { text: `«${it.p.title || 'آگهی'}»: قدم بعدی`, label: sa.label, run: sa.run }; }
  }
  const news = items.filter((it) => cwKeyOf(it) === 'new').length;
  if (news) return { text: `${fa(news)} گزینهٔ تازه برای بررسی`, label: 'دیدن گزینه‌ها', run: () => { CW.filter = 'new'; cwTab('opts'); } };
  return { text: 'منتظر آگهی تازه؛ ربات هر ۳ ساعت می‌گردد', label: null, run: null };
}
function cwNextFill() {
  const box = $('#cwNext');
  if (!box || !CW.c || CW.c.deletedAt) return;
  const t = cwNextTask();
  box.replaceChildren(...[h('b', null, 'کار بعدی: ', h('span', { class: 'cw-next-t' }, t.text)), t.label ? h('button', { class: 'btn sm primary', type: 'button', onclick: t.run }, t.label) : null].filter(Boolean));
}

function cwNotes(c) {
  const note = h('textarea', { rows: 2, maxlength: 2000, placeholder: 'یادداشت تازه…' });
  const list = h('div', null, (c.notes || []).slice().reverse().map((n) => h('div', { class: 'cw-note' }, n.text, h('small', null, `${n.by ? `${n.by} · ` : ''}${n.t ? L.jd(n.t) : ''}`))));
  return h('div', { class: 'cw-panel' }, h('h3', null, 'یادداشت‌ها'), list.children.length ? list : h('p', { class: 'muted' }, 'هنوز یادداشتی نیست.'),
    CW.ro ? null : h('div', { class: 'cw-addnote' }, note, h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      const t = note.value.trim(); if (!t) return;
      try { const r = await api(`/api/cases/${c.id}`, { method: 'POST', body: { version: c.version, notes: [{ text: t }] } }); CW.c = r.case; const i = CS.data.cases.findIndex((x) => x.id === c.id); if (i >= 0) CS.data.cases[i] = r.case; cwTab('notes'); } catch (ex) { toast(ex.message, 'err'); }
    } }, 'افزودن')));
}

function cwInfo(c) {
  const m = c.money || {};
  const f = (k, v) => h('span', null, h('small', null, k), h('b', { class: 'num' }, v || '—'));
  // the wants: edited here, saved only by the button (no autosave)
  let pending = null;
  const msg = h('span', { class: 'muted', role: 'status' });
  const save = h('button', { class: 'btn primary sm', type: 'button', disabled: true, onclick: async () => {
    if (!pending) return;
    save.disabled = true;
    const send = () => api(`/api/cases/${c.id}`, { method: 'POST', body: { version: CW.c.version, set: { want: pending.want } } });
    try {
      // an ad step or a ledger row also raises the case version: with the wants untouched by others, take the new version and send again
      const r = await send().catch((ex) => {
        const now = ex.status === 409 && ex.body && ex.body.case;
        if (!now || JSON.stringify(now.want || {}) !== JSON.stringify(CW.c.want || {})) throw ex;
        CW.c = now; return send();
      });
      CW.c = r.case; const i = CS.data.cases.findIndex((x) => x.id === c.id); if (i >= 0) CS.data.cases[i] = r.case;
      pending = null; msg.textContent = 'ذخیره شد'; toast('ذخیره شد');
      await cwLoadItems(); cwDraw();
    } catch (ex) { save.disabled = false; msg.textContent = ''; toast(ex.message, 'err'); if (ex.status === 409 && ex.body && ex.body.case) { CW.c = ex.body.case; cwTab('info'); } }
  } }, 'ذخیره');
  const ctl = { wantOnly: true, explicit: true, later: (set) => { pending = { ...(pending || {}), ...set }; save.disabled = false; msg.textContent = 'ذخیره نشده'; } };
  const form = typeof csOptions === 'function' ? csOptions(() => ({ ...CW.c, want: { ...(CW.c.want || {}), ...((pending && pending.want) || {}) } }), CW.ro, ctl) : null;
  if (CW.ro) save.hidden = true;
  return h('div', { class: 'cw-panel' }, h('h3', null, 'اطلاعات'),
    h('div', { class: 'want' }, f('نام', csName(c)), f('تماس', c.phone), f('منبع', c.source), f('مرحله', (CS.data.stages || {})[c.stage]), f('دریافتی', csMoney(m.received))),
    h('h3', null, 'خواستهٔ مشتری'), form,
    h('div', { class: 'cw-act' }, save, msg, h('a', { class: 'btn ghost sm', href: `#/leads?id=${encodeURIComponent(c.leadId)}` }, 'لید این پرونده')));
}

function cwTab(k) {
  CW.tab = k;
  for (const b of $$('#cwTabs [data-p]')) b.setAttribute('aria-selected', String(b.dataset.p === k));
  const box = $('#cwPane');
  if (k === 'opts') { box.replaceChildren(CW.optsNode); cwDraw(); } else if (k === 'notes') box.replaceChildren(cwNotes(CW.c)); else if (k === 'info') box.replaceChildren(cwInfo(CW.c));
  else if (k === 'track') { box.replaceChildren(h('div', { class: 'skeleton' })); cmPane().then((n) => { if (CW.tab === 'track') box.replaceChildren(n); }); }
}

function cwOptsNode() {
  const chips = [['all', 'همه'], ['new', 'تازه'], ['shown', 'نشان داده شد'], ['visit', 'بازدید'], ['expert', 'کارشناسی'], ['deposit', 'بیعانه'], ['rej', 'رد شده‌ها']];
  const sel = h('select', { 'aria-label': 'مرتب‌سازی', onchange: () => { CW.sort = sel.value; cwDraw(); } },
    [['match', 'بیشترین تطابق'], ['price', 'ارزان‌ترین'], ['new', 'تازه‌ترین']].map(([k, t]) => h('option', { value: k, selected: CW.sort === k || null }, t)));
  return h('div', null,
    h('div', { class: 'cw-bar' }, h('label', null, 'مرتب‌سازی ', sel),
      h('div', { class: 'chips', id: 'cwFlt', role: 'group', 'aria-label': 'وضعیت' }, chips.map(([k, t]) => h('button', { class: 'chip', type: 'button', 'data-f': k, 'aria-pressed': String(CW.filter === k), onclick: () => { CW.filter = k; cwDraw(); } }, t, h('small', { class: 'num' }, '')))),
      h('span', { class: 'sp' }),
      h('span', { class: 'viewseg', role: 'group', 'aria-label': 'نمای فهرست' }, [['grid', 'کارتی'], ['list', 'فهرستی']].map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(CW.view === k), onclick: (e) => { CW.view = k; for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); cwDraw(); } }, t)))),
    h('div', { class: 'cw-ads grid', id: 'cwAds' }),
    h('div', { class: 'cw-cmpt', id: 'cwCmpT', 'aria-live': 'polite' }),
    h('div', { class: 'cw-cmpbar', id: 'cwCmpBar' }, h('b', { id: 'cwCmpN' }, ''), h('span', { style: 'flex:1' }),
      h('button', { class: 'btn sm', type: 'button', id: 'cwCmpGo', onclick: cwCompare }, 'مقایسهٔ کنار هم'),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { CW.cmp.clear(); cwDraw(); } }, 'پاک کردن')));
}

/** counts for the list on the right: filled one case at a time, in the background */
async function cwFillCounts(gen) {
  for (const c of CS.data.cases) {
    if (gen !== CW.gen) return;
    if (CW.counts[c.id] || c.id === CW.id) continue;
    try {
      const st = await api(`/api/cases/${c.id}/ads`);
      const have = Array.isArray(st.ads) ? {} : st.ads || {};
      const w = c.want || {};
      const r = w.models && w.models.length ? globalThis.NojaLeadMatch.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life }) : null;
      const toks = new Set((r ? r.items : []).map((x) => x.token || x.post.token));
      let total = 0; let fresh = 0;
      for (const t of toks) { const s = have[t]; if (s && s.state === 'rejected') continue; total++; if (!s || (s.state === 'new' && !s.stageIdx)) fresh++; }
      CW.counts[c.id] = { total, fresh };
      const el = $(`[data-case="${c.id}"] .cnt`); if (el) cwCnt(el, CW.counts[c.id]);
    } catch (_) { return; }
    await new Promise((r) => setTimeout(r, 120));
  }
}
function cwCnt(el, n) { el.replaceChildren(...[n.fresh ? h('span', { class: 'n new' }, `${fa(n.fresh)} تازه`) : null, h('span', { class: 'n' }, fa(n.total))].filter(Boolean)); }

function cwList() {
  const cases = CS.data.cases.filter((c) => c.stage !== 'settled' && !c.deletedAt);
  return h('aside', { class: 'cw-list', 'aria-label': 'پرونده‌ها' }, h('h2', null, `پرونده‌های فعال (${fa(cases.length)})`),
    cases.map((c) => {
      const cnt = h('span', { class: 'cnt' });
      const n = c.id === CW.id ? CW.counts[c.id] : CW.counts[c.id];
      if (n) cwCnt(cnt, n);
      return h('a', { class: `cw-qi${c.id === CW.id ? ' on' : ''}`, href: `#/cases/${c.id}`, 'data-case': c.id, 'aria-current': c.id === CW.id ? 'page' : null },
        h('b', null, csName(c)), cnt, h('small', null, `${((c.want && c.want.models) || []).map((m) => m.label || m).slice(0, 2).join('، ') || 'بدون مدل'} · ${(CS.data.stages || {})[c.stage] || c.stage}`));
    }));
}

async function renderCaseWorkspace(view, id) {
  const gen = ++CW.gen;
  CW.id = id; CW.cmp.clear(); CW.filter = 'all'; CW.tab = 'opts';
  CW.ro = !can('cases.edit');
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'list' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))));
  if (!CS.loaded || !CS.data.cases.some((c) => c.id === id)) await csLoad();
  const c = CS.data.cases.find((x) => x.id === id);
  if (!c) { view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, 'پرونده پیدا نشد.', h('a', { class: 'btn sm', href: '#/cases' }, 'همهٔ پرونده‌ها')))); return; }
  CW.c = c;
  try { const st = await api(`/api/cases/${id}/ads`); CW.st = { ...st, ads: Array.isArray(st.ads) ? {} : st.ads || {}, order: { visited: 1, proposed: 2, approved: 3, inspection_booked: 4, inspection_done: 5, deposit_paid: 6, bought: 7 } }; } catch (e) { toast(e.message, 'err'); CW.st = { ads: {}, reasons: [], track: {} }; }
  if (gen !== CW.gen) return;
  if (typeof LD !== 'undefined' && !LD.loaded && typeof ldLoad === 'function') ldLoad().catch(() => {});
  if (typeof vsLoad === 'function') await vsLoad(); // the booked visits of the lead (pill and buttons)
  try { await cmLoad(); } catch (_) { CM.money = null; } // the pending rows decide the first line of «کار بعدی»
  await cwLoadItems();
  if (gen !== CW.gen) return;
  CW.counts[id] = { total: CW.items.filter((it) => cwMatches(it, 'all')).length, fresh: CW.items.filter((it) => cwKeyOf(it) === 'new' && !it.gone).length };
  CW.optsNode = cwOptsNode();
  const tabs = h('div', { class: 'cw-tabs', role: 'tablist', id: 'cwTabs' },
    h('button', { role: 'tab', 'data-p': 'opts', id: 'cwTabOpts', onclick: () => cwTab('opts') }, 'گزینه‌ها ', h('small', { class: 'num' }, '')),
    h('button', { role: 'tab', 'data-p': 'track', onclick: () => cwTab('track') }, 'مسیر و مالی'),
    h('button', { role: 'tab', 'data-p': 'notes', onclick: () => cwTab('notes') }, 'یادداشت‌ها ', h('small', { class: 'num' }, fa((c.notes || []).length))),
    h('button', { role: 'tab', 'data-p': 'info', onclick: () => cwTab('info') }, 'اطلاعات'));
  const main = h('main', { class: 'cw-main' }, h('a', { class: 'btn ghost cw-back', href: '#/cases' }, '‹ همهٔ پرونده‌ها'), cwHead(c), tabs, h('div', { id: 'cwPane' }));
  view.replaceChildren(h('div', { class: 'cw', id: 'cw' }, cwList(), main));
  cwTab('opts');
  cwFillCounts(gen);
}

if (typeof module !== 'undefined' && module.exports) module.exports = { cwScore, cwKey, cwVisitState, cwInspectResult, cwPillOf };
