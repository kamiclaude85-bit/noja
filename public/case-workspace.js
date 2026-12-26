/*
 * «پروندهٔ فعال» as a page: #/cases/:id. The cases on the right, the case on the left (a phone: the case alone, with a back link).
 * The candidates are the market ads that fit the case's want (NojaLeadMatch.matchCase, as before) drawn with the SAME ad card as the
 * ads page (renderRow), plus the case state of each ad (radyab_case_ads through POST /api/cases/{id}/ad): new / shown / visit /
 * expert / deposit, a reject reason, and the actions. An ad is never deleted: one that left the market stays as a muted «فروخته‌شد» card.
 * Nothing here changes a rule: it only draws what GET /api/cases/{id}/ads and the ads list already hold.
 */
'use strict';

const CW = { id: null, c: null, st: null, items: [], seg: 'new', sub: '', sel: null, gi: 0, sort: 'match', tab: 'opts', cmp: new Set(), counts: {}, root: null, ro: true, gen: 0 };
const cwShamsi = (y) => (y > 1900 ? y - 621 : y);
const cwMil = (v) => `${formatPrice(Math.round((Number(v) || 0) / 1e6))} میلیون`;
const cwSteps = ['visited', 'proposed', 'approved', 'inspection_booked', 'inspection_done'];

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
  let r = (w.models && w.models.length) ? globalThis.NojaLeadMatch.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life, cities: chosenCityNames() }) : null;
  const byTok = new Map();
  for (const x of (r ? r.items : [])) byTok.set(x.token || x.post.token, x);
  const need = Object.keys(have).filter((t) => !(App.marketPosts || []).some((p) => p.token === t));
  if (need.length && !App.archiveLoaded) { await App.ensureArchive(); r = (w.models && w.models.length) ? globalThis.NojaLeadMatch.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life, cities: chosenCityNames() }) : null; for (const x of (r ? r.items : [])) byTok.set(x.token || x.post.token, x); }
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

const cwMatches = (it, f) => (f === 'all' ? !(it.s && it.s.state === 'rejected') : f === 'rej' ? !!(it.s && it.s.state === 'rejected') : !it.gone && cwKeyOf(it) === f && !(it.s && it.s.state === 'rejected'));
const cwSortFn = (k) => (a, b) => (k === 'price' ? (a.p.price || 9e15) - (b.p.price || 9e15) : k === 'new' ? ((b.p._ad && b.p._ad.firstSeenAt) || 0) - ((a.p._ad && a.p._ad.firstSeenAt) || 0) : (b.score || 0) - (a.score || 0));

/** The compare table is closed when fewer than two ads are left in it. */
function cwDrawCmp() {
  const tab = $('#cwCmpT');
  if (tab && CW.cmp.size < 2) tab.classList.remove('on');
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

// ---------- the review of the options: one ad large, the rest as a strip ----------
const CW_SEGS = [['new', 'تازه'], ['follow', 'پیگیری'], ['rej', 'رد']];
const CW_SUBS = [['', 'همه'], ['shown', 'نشان داده شد'], ['visit', 'بازدید'], ['expert', 'کارشناسی'], ['deposit', 'بیعانه']];
/** rejected | followed (shown, visit, inspection, deposit) | not reviewed yet */
function cwSegOf(it) {
  if (it.s && it.s.state === 'rejected') return 'rej';
  return ['shown', 'visit', 'expert', 'deposit'].includes(cwKeyOf(it)) ? 'follow' : 'new';
}
function cwSegList() {
  const list = CW.items.filter((it) => cwSegOf(it) === CW.seg && (CW.seg !== 'follow' || !CW.sub || cwKeyOf(it) === CW.sub)).sort(cwSortFn(CW.sort));
  return list.sort((a, b) => (a.gone ? 1 : 0) - (b.gone ? 1 : 0)); // a sold ad goes last
}
const cwNum = (v) => fa(v).replace('.', '٫');
const cwShort = (price) => (!price ? '—' : price >= 1e9 ? cwNum(+(price / 1e9).toFixed(2)) : `${fa(Math.round(price / 1e6))} م`);
/** How far below (+) or above (-) the usual price, in percent; null when no usual price exists. */
const cwBelow = (p) => (p._deal && p._deal.expected && !p._deal.uncertain && p.price ? Math.round((1 - p.price / p._deal.expected) * 100) : null);
const cwPhoneOf = (it) => { const a = App.ads.get(it.token) || it.p._ad; return (a && a.crm && a.crm.phone) || ''; };
function cwPick(token) { CW.sel = token; CW.gi = 0; cwDraw(); }
/** The ad after this one in the list on screen (or the one before it, at the end). */
function cwAfter(token) {
  const list = cwSegList(); const i = list.findIndex((x) => x.token === token);
  const n = list[i + 1] || list[i - 1];
  return n ? n.token : null;
}

function cwThumbs(list) {
  return h('div', { class: 'cw-strip', id: 'cwStrip', role: 'listbox', 'aria-label': 'گزینه‌ها' }, list.map((it) => {
    const img = safeImg((it.p.images || [])[0]);
    const on = it.token === CW.sel;
    return h('button', { type: 'button', role: 'option', class: `cw-tn${on ? ' on' : ''}${it.gone ? ' gone' : ''}`, 'data-token': it.token, 'aria-selected': String(on), title: it.p.title || 'آگهی', onclick: () => cwPick(it.token) },
      h('i', null, img ? h('img', { src: img, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' }) : icon('image', 'sm')),
      cwShort(it.p.price));
  }));
}

function cwPhoto(it) {
  const p = it.p;
  // the online panel's lists carry a lighter post: the whole one (every photo) comes when the ad is opened here
  if (p.thin && !p._loadingFull) {
    p._loadingFull = true;
    api(`/api/ads/${encodeURIComponent(it.token)}`).then((r) => { Object.assign(p, r.post); delete p.thin; delete p.imagesN; if (CW.sel === it.token) cwDraw(); }).catch(() => {});
  }
  const imgs = (p.images || []).map(safeImg).filter(Boolean);
  CW.gi = imgs.length ? Math.min(CW.gi, imgs.length - 1) : 0;
  const below = cwBelow(p);
  const key = it.gone ? 'gone' : cwKeyOf(it);
  const pill = it.gone ? ['p-nu', 'فروخته‌شد'] : key === 'new' ? null : cwPillOf(key, it.s, cwVisit(it), (t) => `${L.jd(t)} ${L.clock(t)}`);
  const step = (d) => (e) => { e.stopPropagation(); CW.gi = (CW.gi + d + imgs.length) % imgs.length; cwDraw(); };
  const title = p.title || 'آگهی';
  return h('div', { class: `cw-photo${it.gone ? ' gone' : ''}`, role: 'button', tabindex: '0', 'aria-label': `جزئیات ${title}`, onclick: () => cwOpenAd(p), onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) cwOpenAd(p); } },
    imgs.length ? h('img', { class: 'main', src: imgs[CW.gi], alt: '', referrerpolicy: 'no-referrer' }) : h('span', { class: 'none' }, icon('image', 'lg'), 'بدون عکس'),
    below != null && below !== 0 ? h('span', { class: `cw-below${below < 0 ? ' up' : ''}` }, `${fa(Math.abs(below))}٪ ${below > 0 ? 'زیر' : 'بالای'} قیمت معمول`) : null,
    pill ? h('span', { class: `pill ${pill[0]} cw-state` }, pill[1]) : null,
    imgs.length > 1 ? [
      h('button', { type: 'button', class: 'nav prev', 'aria-label': 'عکس قبلی', onclick: step(-1) }, icon('right', 'sm')),
      h('button', { type: 'button', class: 'nav next', 'aria-label': 'عکس بعدی', onclick: step(1) }, icon('left', 'sm')),
      h('span', { class: 'cnt num' }, `${fa(CW.gi + 1)} / ${fa(imgs.length)}`)] : null,
    h('div', { class: 'cw-cap' },
      h('div', null, h('b', null, title), h('span', null, [P.placeOf(p.subtitle), sellerLabel(p), p.gearbox].filter(Boolean).join(' · '))),
      h('strong', null, p.price ? ldFaPrice(p.price) : p.priceText || 'بدون قیمت')));
}

/** «با خواستهٔ مشتری می‌خواند؟»: what is not known says so, and never gets a ✓. */
function cwChecks(it) {
  const w = CW.c.want || {}; const p = it.p; const x = it.x;
  const max = Number(w.priceMax) || 0; const min = Number(w.priceMin) || 0; const kmMax = Number(w.kmMax) || 0;
  const rows = [];
  const row = (k, state, text) => rows.push(h('div', { class: 'cw-ck' }, h('span', null, k), h('b', { class: state || 'un' }, state === 'ok' ? `${text} ✓` : state === 'wn' ? `${text} !` : text || 'نامشخص')));
  const model = globalThis.NojaParser.modelOf(p).label;
  if (!x) row('مدل', '', ''); else if (x.trimUnknown) row('مدل', 'wn', 'تیپ نامشخص'); else row('مدل', 'ok', model || 'می‌خواند');
  if (!x || x.paint == null) row('رنگ بدنه', '', ''); else { const mp = w.maxPaintedPanels == null ? 1 : Number(w.maxPaintedPanels); row('رنگ بدنه', x.paint <= mp ? 'ok' : 'wn', x.paint ? `${fa(x.paint)} رنگ‌شده` : 'سالم'); }
  if (!p.price || !(max || min)) row('بودجه', '', ''); else row('بودجه', max && p.price > max ? 'wn' : 'ok', max && p.price > max ? 'بالاتر از بودجه' : min && p.price < min ? 'زیر بودجه' : 'در بودجه');
  if (p.mileage == null) row('کارکرد', '', '');
  else {
    const km = p.mileage >= 1000 ? `${fa(Math.round(p.mileage / 1000))} هزار` : fa(p.mileage);
    if (!kmMax) row('کارکرد', 'un', km); else row('کارکرد', p.mileage <= kmMax ? 'ok' : 'wn', p.mileage <= kmMax ? km : `${km} · پرکار`);
  }
  for (const [warn, text] of it.fit.chips) if (warn && /^(سال|اشاره)/.test(text)) row(text.startsWith('سال') ? 'سال' : 'توضیح آگهی', 'wn', text.replace(/^اشاره: /, ''));
  const below = cwBelow(p);
  return h('div', { class: 'cw-box cw-checks' },
    h('div', { class: 'cw-ckh' }, h('b', null, 'با خواستهٔ مشتری می‌خواند؟'), it.gone ? null : h('small', { class: 'num' }, `${fa(it.score)}٪ تطابق`)),
    rows,
    below == null ? null : [h('div', { class: 'cw-mk-t' }, 'قیمت نسبت به بازار'),
      h('div', { class: 'cw-mk', role: 'img', 'aria-label': `${fa(Math.abs(below))}٪ ${below >= 0 ? 'زیر' : 'بالای'} قیمت معمول` }, h('span', { style: `right:${Math.max(3, Math.min(97, 50 + below * 1.3))}%` })),
      h('div', { class: 'cw-mk-l' }, h('span', null, 'گران'), h('span', null, 'ارزان'))]);
}

/** رد · دیدن آگهی · تماس · the next step (first: «به مشتری نشان دادم»); the rest under «بیشتر». */
function cwBar(it) {
  const t = it.token; const s = it.s || {}; const p = it.p;
  const phone = cwPhoneOf(it);
  const rejected = s.state === 'rejected';
  const run = (body, msg, advance) => async (e) => {
    const b = e.currentTarget; b.disabled = true;
    const next = advance ? cwAfter(t) : null;
    try { await cwApi(t, body); if (advance) { CW.sel = next; CW.gi = 0; } toast(msg); cwDraw(); cmRedraw(); } catch (ex) { toast(ex.message, 'err'); b.disabled = false; }
  };
  const lead = () => { const l = typeof ldLead === 'function' ? ldLead(CW.c.leadId) : null; if (!l) toast('لید این پرونده بارگذاری نشد؛ از «لیدها» باز کن.', 'err'); return l; };
  const preset = (extra) => ({ carTitle: p.title || '', carUrl: p.url || '', adToken: t, price: p.price || 0, ...extra });
  const item = (txt, fn) => h('button', { class: 'ld-mi', type: 'button', onclick: fn }, txt);
  const live = !it.gone && !rejected && !CW.ro;
  const first = live && !cwTrackStep(s, 'proposed');
  const sa = live && !first ? cmStepAction(it) : null;
  const more = [];
  if (live) {
    more.push(...cwVisitBtns(it, item, lead, preset, (body, msg) => run(body, msg, false)).filter((b) => !(sa && sa.key === 'visited' && /^(بازدید شد|نتیجهٔ بازدید)$/.test(b.textContent))));
    if (!cwTrackStep(s, 'inspection_done') && !(sa && sa.key === 'inspection_done')) more.push(item('کارشناسی', () => { const l = lead(); if (l) ldInspectDialog(l, preset(cwInspectHook(t))); }));
    const last = cwSteps.slice().reverse().find((k) => cwTrackStep(s, k));
    if (last) more.push(item('برگرداندن مرحله', run({ step: last, undo: true }, 'برگشت', false)));
  }
  if (!it.gone && !rejected) more.push(item(CW.cmp.has(t) ? 'برداشتن از مقایسه' : 'افزودن به مقایسه', () => cwToggleCmp(t)));
  more.push(item('یادداشت‌ها', () => cwTab('notes')));
  const body = typeof bodyTagChip === 'function' ? bodyTagChip(p) : null;
  if (body) more.push(body);
  const why = it.rejecting && live ? h('div', { class: 'cw-why' }, h('b', null, 'دلیل رد'), (CW.st.reasons || []).map((r) => h('button', { class: 'chip', type: 'button', onclick: run({ state: 'rejected', reason: r }, 'رد شد', true) }, r))) : null;
  return h('div', { class: 'cw-actbar cw-box' },
    why,
    it.gone ? h('small', { class: 'muted cw-note-t' }, 'آگهی از مبدأ برداشته شد؛ سابقه می‌ماند.') : rejected && s.reason ? h('small', { class: 'muted cw-note-t' }, `دلیل رد: ${s.reason}`) : null,
    live ? h('button', { class: 'cw-b no', type: 'button', 'aria-expanded': String(!!it.rejecting), onclick: () => { it.rejecting = !it.rejecting; cwDraw(); } }, icon('x', 'sm'), 'رد') : null,
    h('button', { class: 'cw-b', type: 'button', onclick: () => cwOpenAd(p) }, icon('eye', 'sm'), 'دیدن آگهی'),
    phone ? h('a', { class: 'cw-b', href: `tel:${P.toEnDigits(phone).replace(/[^\d+]/g, '')}` }, icon('phone', 'sm'), 'تماس با فروشنده') : null,
    ldMenu('more', 'بیشتر', more, 'cw-barmore'),
    first ? h('button', { class: 'cw-b go', type: 'button', onclick: run({ step: 'proposed' }, 'ثبت شد', true) }, icon('check', 'sm'), 'به مشتری نشان دادم') : null,
    sa ? h('button', { class: 'cw-b go', type: 'button', onclick: sa.run }, icon('check', 'sm'), sa.label) : null,
    rejected && !CW.ro && !it.gone ? h('button', { class: 'cw-b go', type: 'button', onclick: run({ state: 'seen' }, 'برگشت به گزینه‌ها', true) }, icon('undo', 'sm'), 'بازگردانی') : null);
}

function cwToggleCmp(token) {
  if (CW.cmp.has(token)) CW.cmp.delete(token);
  else if (CW.cmp.size >= 3) { toast('حداکثر سه آگهی با هم مقایسه می‌شود.', 'err'); return; }
  else CW.cmp.add(token);
  toast(`${fa(CW.cmp.size)} آگهی برای مقایسه`);
  cwDraw();
}

/** Sort, the stage filter and compare, behind one button. */
function cwFilterMenu() {
  const sel = h('select', { 'aria-label': 'مرتب‌سازی', onchange: () => { CW.sort = sel.value; sel.blur(); CW.sel = null; cwDraw(); } },
    [['match', 'بیشترین تطابق'], ['price', 'ارزان‌ترین'], ['new', 'تازه‌ترین']].map(([k, t]) => h('option', { value: k, selected: CW.sort === k || null }, t)));
  return ldMenu('funnel', 'فیلتر، ترتیب و مقایسه', [
    h('label', { class: 'field' }, h('span', null, 'ترتیب'), sel),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'مرحله' }, CW_SUBS.map(([k, t]) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(CW.seg === 'follow' && CW.sub === k), onclick: () => { CW.seg = 'follow'; CW.sub = k; CW.sel = null; cwDraw(); } }, t,
      h('small', null, fa(CW.items.filter((it) => cwSegOf(it) === 'follow' && (!k || cwKeyOf(it) === k)).length))))),
    h('button', { class: 'btn sm', type: 'button', disabled: CW.cmp.size < 2 || null, onclick: cwCompare }, `مقایسهٔ کنار هم (${fa(CW.cmp.size)})`),
    CW.cmp.size ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { CW.cmp.clear(); cwDraw(); } }, 'پاک کردن مقایسه') : null,
  ], `cw-filter${CW.sort !== 'match' || (CW.seg === 'follow' && CW.sub) || CW.cmp.size ? ' ld-filtered' : ''}`);
}

function cwDraw() {
  cwHeadFill();
  const box = $('#cwAds');
  if (!box) { cwNextFill(); return; }
  const list = cwSegList();
  if (!list.some((it) => it.token === CW.sel)) { CW.sel = list[0] ? list[0].token : null; CW.gi = 0; }
  const it = list.find((x) => x.token === CW.sel);
  const old = $('#cwStrip');
  const scrolled = old ? old.scrollLeft : 0;
  const wants = CW.c.want && CW.c.want.models && CW.c.want.models.length;
  const seg = h('div', { class: 'cw-seg', role: 'tablist' }, CW_SEGS.map(([k, t]) => h('button', { type: 'button', role: 'tab', 'data-s': k, 'aria-selected': String(CW.seg === k), onclick: () => { CW.seg = k; CW.sub = ''; CW.sel = null; cwDraw(); } }, t, h('small', { class: 'num' }, fa(CW.items.filter((x) => cwSegOf(x) === k).length)))));
  box.replaceChildren(...[
    h('div', { class: 'cw-segrow' }, seg, cwFilterMenu()),
    list.length ? cwThumbs(list) : null,
    it ? h('div', { class: 'cw-review' }, h('div', { class: 'cw-box cw-shot' }, cwPhoto(it)), cwChecks(it)) : null,
    it ? cwBar(it) : h('div', { class: 'empty' }, CW.seg === 'rej' ? 'آگهی ردشده‌ای نیست.' : CW.seg === 'follow' ? 'هنوز آگهی‌ای در پیگیری نیست.' : !wants ? 'مدل و بودجهٔ مشتری را در «اطلاعات ← ویرایش خواسته» پر کن؛ بعد گزینه‌ها پیدا می‌شوند.' : 'گزینهٔ تازه‌ای نمانده.'),
  ].filter(Boolean));
  const strip = $('#cwStrip');
  if (strip) {
    strip.scrollLeft = scrolled;
    const on = strip.querySelector('.on');
    if (on) { const a = on.getBoundingClientRect(); const b = strip.getBoundingClientRect(); if (a.left < b.left || a.right > b.right) strip.scrollLeft += a.left + a.width / 2 - b.left - b.width / 2; }
  }
  const tabN = $('#cwTabOpts small'); if (tabN) tabN.textContent = fa(CW.items.filter((x) => cwMatches(x, 'all')).length);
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
  const models = (w.models || []).map((m) => m.label || m).join('، ');
  const yLo = Math.max(Number(w.yearMin) || 0, Number(w.minYear) || 0); const yHi = Number(w.yearMax) || 0;
  const limits = [
    w.priceMin || w.priceMax ? `بودجه ${w.priceMin ? cwMil(w.priceMin) : '…'} تا ${w.priceMax ? cwMil(w.priceMax) : '…'}` : '',
    yLo || yHi ? `سال ${yLo ? faDigits(cwShamsi(yLo)) : '…'} تا ${yHi ? faDigits(cwShamsi(yHi)) : '…'}` : '',
    w.kmMax ? `تا ${formatPrice(w.kmMax)} کیلومتر` : '',
    w.maxPaintedPanels != null ? `حداکثر ${fa(w.maxPaintedPanels)} قطعه رنگ` : ''];
  const order = ['active', 'visit', 'inspect', 'sale', 'transfer', 'settled'];
  const cur = Math.max(0, order.indexOf(c.stage));
  const stages = CS.data.stages || {};
  const name = String(csName(c));
  const ini = /^[0-9۰-۹+]/.test(name) ? faDigits(name.slice(0, 2)) : name.trim()[0] || '؟';
  const total = CW.items.length;
  const done = CW.items.filter((it) => cwSegOf(it) !== 'new').length;
  const test = async () => {
    try { const r = await api(`/api/cases/${c.id}/test`, { method: 'POST', body: { isTest: !c.isTest } }); CW.c = r.case; const i = CS.data.cases.findIndex((x) => x.id === c.id); if (i >= 0) CS.data.cases[i] = r.case; toast(r.case.isTest ? 'پرونده آزمایشی شد.' : 'پرونده از حالت آزمایشی درآمد.'); cwDraw(); } catch (ex) { toast(ex.message, 'err'); }
  };
  const acts = c.deletedAt ? [] : [
    can('cases.refund') || can('leads.edit') ? ldMenuItem('بازگرداندن بیعانه', () => cwRefund(c)) : null,
    App.perms && App.perms.includes('*') ? ldMenuItem(c.isTest ? 'برگرداندن از آزمایشی' : 'آزمایشی کردن', test) : null,
    can('cases.delete') ? h('button', { type: 'button', class: 'ld-mi danger', onclick: () => cwCancel(c) }, 'لغو پرونده') : null].filter(Boolean);
  return h('section', { class: 'cw-head', id: 'cwHead' },
    h('div', { class: 'r1' },
      h('span', { class: 'cw-av' }, ini),
      h('div', { class: 'who' },
        h('div', null, h('h2', null, name), h('span', { class: 'pill p-inf' }, stages[c.stage] || c.stage), c.isTest ? h('span', { class: 'pill p-wa', title: 'در هیچ گزارش مالی نمی‌آید' }, 'آزمایشی') : null),
        h('p', null, [c.phone && c.phone !== name ? c.phone : '', models || 'بدون مدل', ...limits, c.source].filter(Boolean).join(' · '))),
      h('div', { class: 'cw-prog' }, h('div', null, h('span', null, 'بررسی شده'), h('span', { class: 'num' }, `${fa(done)} از ${fa(total)}`)),
        h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done) }, h('i', { style: `width:${total ? Math.round((done / total) * 100) : 0}%` }))),
      acts.length ? ldMenu('more', 'کارهای پرونده', acts) : null),
    h('ol', { class: 'cw-steps', 'aria-label': 'مرحلهٔ پرونده' }, order.slice(0, 5).map((k, i) => h('li', { class: i < cur ? 'done' : i === cur ? 'cur' : null }, stages[k] || k))),
    h('div', { class: 'cw-next', id: 'cwNext', role: 'status' }));
}
/** The header again (the progress and the menu follow each change). */
function cwHeadFill() {
  const old = $('#cwHead');
  if (!old || !CW.c || old.querySelector('details[open]')) return;
  old.replaceWith(cwHead(CW.c));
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
  if (news) return { text: `${fa(news)} گزینهٔ تازه برای بررسی`, label: 'دیدن گزینه‌ها', run: () => { CW.seg = 'new'; CW.sel = null; cwTab('opts'); } };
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
  return h('div', { class: 'cw-opts' }, h('div', { id: 'cwAds' }), h('div', { class: 'cw-cmpt', id: 'cwCmpT', 'aria-live': 'polite' }));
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
      const r = w.models && w.models.length ? globalThis.NojaLeadMatch.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life, cities: chosenCityNames() }) : null;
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
  CW.id = id; CW.cmp.clear(); CW.seg = 'new'; CW.sub = ''; CW.sel = null; CW.gi = 0; CW.tab = 'opts';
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
