'use strict';
/* =========================================================
   «پیگیری لید»: customers who want a service from us (buy, price/sell, trade) and partners.
   The rules are Noja's (src/leads.js): every open lead always has a dated next step, and the
   program works it out itself. Today's queue, the lead card with its buttons, all leads,
   partners, import from Excel, and the SMS / machine-intake settings.

   The leads live on the online panel. On the PC they are read and written there through the
   PC's server; when it cannot be reached the last copy is shown read-only («آفلاین»).
   ========================================================= */

const L = globalThis.NojaLeads;
const LP = globalThis.NojaLeadParse;
const LD = {
  data: { leads: [], offline: false }, loaded: false, skew: 0, plans: new Map(),
  tab: 'today', cur: null, q: '', filter: 'open', limit: 80, pick: {}, draft: {}, edit: {}, done: 0,
  view: null, timer: null, busy: false, parsing: false, sel: {}, repDays: 30,
};
try { const d = JSON.parse(localStorage.getItem('radyab.leadDraft') || '{}'); if (d && typeof d === 'object') LD.draft = d; } catch (_) { /* none */ }
const ldKeepDraft = () => { try { localStorage.setItem('radyab.leadDraft', JSON.stringify(Object.fromEntries(Object.entries(LD.draft).filter(([, v]) => String(v || '').trim())))); } catch (_) { /* full */ } };
const ldNow = () => Date.now() + LD.skew;
const ldRO = () => !!LD.data.offline;
const ldLead = (id) => LD.data.leads.find((l) => l.id === id);
const ldName = (l) => (l && (l.name || l.phone)) || 'بی‌نام';
const ldIni = (l) => (String((l && l.name) || '؟').trim()[0] || '؟');
const ldFaPrice = (v) => (v >= 1e9 ? `${L.fa(+(v / 1e9).toFixed(2))} میلیارد`.replace('.', '٫') : `${L.fa(Math.round(v / 1e6))} میلیون`);
const SOURCES = ['اینستاگرام کارگزین', 'دستی', 'تماس تلفنی', 'دیوار', 'معرفی', 'سایر'];
const BODY_COND = { clean: 'بی‌رنگ', spot: 'حداکثر لکه‌رنگ', tworound: 'حداکثر دور رنگ', any: 'رنگ مهم نیست' };
const ORIGIN = { iranian: 'ایرانی', assembled: 'مونتاژ', imported: 'وارداتی' };

// ---------- data ----------
async function ldLoad() {
  try {
    const r = await api('/api/leads');
    LD.data = { ...r, leads: Array.isArray(r.leads) ? r.leads : [] };
    ldUseChinese(r.chinese);
    if (r.now && !r.offline) LD.skew = r.now - Date.now(); // the host's clock decides «امروز»
    LD.loaded = true;
    ldPlans();
    ldBadge();
    if (!ldRO()) ldParseNew();
  } catch (e) {
    LD.loaded = true;
    LD.data = { leads: LD.data.leads || [], offline: true, offlineWhy: e.message };
  }
}
function ldPlans() { LD.plans = L.buildPlans(LD.data.leads.filter((l) => !l.deleted), ldNow()); }
// only my leads count in the menu (a user who sees only his own already gets just those from the host)
const ldMine = (l) => !App.perms || !App.me || !l.assignedTo || l.assignedTo === App.me.id;
function ldBadge() {
  const mine = LD.data.leads.filter((l) => !l.deleted && ldMine(l));
  const due = L.queue(mine, LD.plans, ldNow()).due.length;
  const urgent = mine.filter((l) => L.isQueued(l) && l.urgent).length;
  const set = (id, n, title) => { for (const b of $$(`[data-badge="${id}"]`)) { b.hidden = !n; b.textContent = n ? fa(n) : ''; b.title = title; } };
  set('leads', due, `${fa(due)} تماس امروز`);
  set('leadsUrgent', urgent, `${fa(urgent)} لید فوری`);
}
setInterval(() => { if (LD.loaded) ldBadge(); }, 60000); // call times move on even when nothing new comes

/** Send a patch to the host; the host applies it to its newest copy. */
async function ldSend(lead, patch, msg) {
  if (!patch) return null;
  if (ldRO()) { toast('آفلاین: لیدها فعلاً فقط خواندنی‌اند.', 'err'); return null; }
  try {
    const r = await api(`/api/leads/${encodeURIComponent(lead.id)}`, { method: 'POST', body: { version: lead.version, patch } });
    const i = LD.data.leads.findIndex((x) => x.id === lead.id);
    if (i >= 0) LD.data.leads[i] = r.lead;
    ldPlans();
    ldBadge();
    if (r.stale) toast('هم‌زمان کس دیگری هم این لید را تغییر داده بود؛ تغییر تو روی نسخهٔ تازه ثبت شد.');
    else if (msg) toast(msg);
    return r.lead;
  } catch (e) {
    toast(e.message, 'err');
    if (e.body && e.body.offline) LD.data.offline = true;
    return null;
  }
}

/** The fields read from a request (src/leadparse.js) as a patch `set`. */
const ldFieldsOf = (text, base) => LP.fieldsOf(text, base);
/** Leads that came in by machine (or a second message): read their text, filling only what is empty. */
async function ldParseNew() {
  if (LD.parsing) return;
  LD.parsing = true;
  let parsedAny = false;
  try {
    for (const l of LD.data.leads.filter((x) => !x.parsed).slice(0, 20)) {
      parsedAny = true;
      const info = (l.notes || []).filter((n) => n.kind === 'info');
      const text = info.length ? String(info[info.length - 1].text || '').replace(/^دوباره پیام داد:\s*/, '') : l.request;
      const got = ldFieldsOf(text, l.createdAt);
      const set = { parsed: true };
      if (!l.want && !l.own) Object.assign(set, got);
      else {
        // a second message: only what is still empty (never over what was written by hand)
        const w = { ...(l.want || {}) };
        for (const [k, v] of Object.entries(got.want || {})) {
          const empty = w[k] == null || w[k] === '' || w[k] === false || (Array.isArray(w[k]) && !w[k].length);
          if (empty && !(v == null || v === '' || v === false || (Array.isArray(v) && !v.length))) w[k] = v;
        }
        if (got.want) set.want = w;
        if (got.smsOnly && !l.smsOnly) set.smsOnly = true;
      }
      if (!l.name && got.name) set.name = got.name;
      delete set.urgent; // «فوری» from a message is set by the host itself
      await ldSend(l, { set, unset: [], notes: [] });
    }
  } finally { LD.parsing = false; }
  if (parsedAny) ldDraw(); // nothing parsed = nothing changed: the poll must not rebuild the page
}

// ---------- page ----------
/**
 * On the PC panel «پیگیری لید» is only a door to the online panel: the leads (names, phones) never
 * come to this computer.
 */
async function renderLeadsDoor(view, page) {
  if (!view) return;
  const pg = page || { hash: '#/leads', title: 'پیگیری لید روی پنل آنلاین است' };
  let url = '';
  try { url = (await api('/api/cloud')).url || ''; } catch (_) { url = ''; }
  const target = url ? `${url}${pg.hash}` : '';
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty ld-door' }, icon('user'),
    h('b', null, pg.title),
    h('p', { class: 'muted' }, 'نام و شمارهٔ مشتری‌ها روی این کامپیوتر نگه داشته نمی‌شود.'),
    target ? h('a', { class: 'btn primary', href: target, target: '_blank', rel: 'noopener' }, icon('external', 'sm'), 'باز کردن در پنل آنلاین')
      : h('a', { class: 'btn', href: '#/settings?tab=cloud' }, 'اول پنل آنلاین را وصل کنید'))));
}

async function renderLeads(view, params) {
  if (!App.host) return renderLeadsDoor(view);
  LD.view = view;
  const t = params && params.get('tab');
  if (t && ['today', 'all', 'partners', 'inventory', 'under2b', 'paidq', 'health', 'report', 'settings'].includes(t)) LD.tab = t;
  if (params && params.get('id')) LD.cur = params.get('id');
  if (!LD.loaded) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'list' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))));
  await ldLoad();
  ldDraw();
  if (params && params.get('id') && ldLead(params.get('id'))) ldDrawer(params.get('id')); // from an alert: «#/leads?id=…» opens that lead
  clearInterval(LD.timer);
  // other people's work: look again every 30 s, but never rebuild the page under the cursor —
  // only the tab counts change and a small bar offers the redraw
  LD.timer = setInterval(async () => {
    if (!document.body.contains(view) || location.hash.split('?')[0] !== '#/leads') { clearInterval(LD.timer); return; }
    if (document.hidden) return;
    await ldLoad();
    if (ldSig() === LD.sig) return;
    ldFreshBar();
  }, 30000);
}

/** A cheap fingerprint of the leads on screen; the poll compares it to what was drawn last. */
function ldSig() { try { return JSON.stringify((LD.data && LD.data.leads) || []); } catch (_) { return String(Date.now()); } }

/** Update only the tab counts and show «تغییر تازه هست — نمایش» (the click redraws). */
function ldFreshBar() {
  const view = LD.view;
  const page = view && view.querySelector('.ld-page');
  if (!page) return;
  const { due } = L.queue(LD.data.leads, LD.plans, ldNow());
  const nums = [due.length, LD.data.leads.filter((l) => l.type !== 'partner').length, LD.data.leads.filter((l) => l.type === 'partner').length];
  view.querySelectorAll('.ld-tabs button small.num').forEach((el, i) => { if (nums[i] != null) el.textContent = fa(nums[i]); });
  if (page.querySelector('.ld-fresh')) return;
  page.insertBefore(h('div', { class: 'notice ld-fresh', role: 'status' }, icon('alert', 'sm'),
    h('div', null, 'تغییر تازه هست — ', h('button', { type: 'button', class: 'btn ghost sm', onclick: () => ldDraw() }, 'نمایش'))), page.firstChild);
}

/** Draw again, unless someone is typing in the page (their text must not be lost). */
function ldDraw() {
  const view = LD.view;
  if (!view || !document.body.contains(view)) return;
  const ae = document.activeElement;
  if (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName) && (view.contains(ae) || (overlay && overlay.nodes.some((n) => n.contains(ae))))) return;
  LD.sig = ldSig();
  ldPlans();
  const { due, wait } = L.queue(LD.data.leads, LD.plans, ldNow());
  const partners = LD.data.leads.filter((l) => l.type === 'partner').length;
  const tab = (k, label, n) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(LD.tab === k), onclick: () => { LD.tab = k; ldDraw(); } }, label, n != null ? h('small', { class: 'num' }, fa(n)) : null);
  const ro = ldRO();
  const head = h('div', { class: 'ld-head' },
    h('div', { class: 'stage-tabs ld-tabs', role: 'tablist' }, tab('today', 'امروز', due.length), tab('all', 'همهٔ لیدها', LD.data.leads.filter((l) => l.type !== 'partner').length), tab('partners', 'همکارها', partners), tab('inventory', 'انبار فروشنده‌ها', LD.data.leads.filter((l) => l.type === 'seller').length), tab('under2b', 'زیر ۲ میلیارد'), ldPaidQueue().length ? tab('paidq', 'پرداخت‌شده‌ها در صف', ldPaidQueue().length) : null, tab('health', 'سلامت'), tab('report', 'گزارش'), h('a', { class: 'ld-tablink', role: 'tab', href: '#/settings?tab=leads' }, 'تنظیمات')),
    h('div', { class: 'ld-tools' },
      h('label', { class: 'ld-search' }, icon('search', 'sm'), h('input', { type: 'search', placeholder: 'نام، شماره یا مدل', value: LD.q, 'aria-label': 'جستجوی لید', oninput: (e) => { LD.q = e.target.value; if (LD.tab !== 'all') LD.tab = 'all'; ldDrawBody(); } })),
      ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: ldImportDialog }, icon('upload', 'sm'), 'ورود از اکسل'),
      ro ? null : h('button', { class: 'btn primary sm', type: 'button', onclick: ldNewDialog }, icon('plus', 'sm'), 'لید تازه')));
  const offline = ro ? h('div', { class: 'notice ld-offline' }, icon('alert', 'sm'),
    h('div', null, h('b', null, 'آفلاین — فقط خواندنی. '), LD.data.offlineWhy || 'پنل آنلاین در دسترس نیست.',
      LD.data.savedAt ? ` آخرین نسخه: ${agoFa(LD.data.savedAt)}.` : ' هنوز نسخه‌ای روی این کامپیوتر نیست.')) : null;
  view.replaceChildren(h('div', { class: 'page ld-page' }, head, offline, h('div', { id: 'ldBody' })));
  ldDrawBody(due, wait);
}
function ldDrawBody(due, wait) {
  const body = $('#ldBody');
  if (!body) return;
  if (!due) ({ due, wait } = L.queue(LD.data.leads, LD.plans, ldNow()));
  if (LD.tab === 'settings') return ldSettings(body);
  if (LD.tab === 'partners') return body.replaceChildren(ldPartners());
  if (LD.tab === 'inventory') return body.replaceChildren(ldInventory());
  if (LD.tab === 'under2b') return body.replaceChildren(ldUnder2b());
  if (LD.tab === 'paidq') return body.replaceChildren(ldPaidQueueView());
  if (LD.tab === 'health') return body.replaceChildren(ldHealth());
  if (LD.tab === 'report') return body.replaceChildren(ldReport());
  if (LD.tab === 'all' || LD.q.trim()) return body.replaceChildren(ldAll());
  body.replaceChildren(ldToday(due, wait));
}

// ---------- today ----------
function ldWhy(pl) { return pl.spread ? `عقب‌افتاده از ${L.jd(pl.was)}` : pl.why; }
function ldQItem(l, on) {
  const pl = LD.plans.get(l.id);
  return h('button', { type: 'button', class: `ld-qi k-${pl ? pl.kind : 'none'}${on ? ' on' : ''}${pl && pl.wait ? ' wait' : ''}`, 'aria-current': on ? 'true' : null, onclick: () => ldOpen(l.id) },
    h('span', { class: 'ld-av' }, ldIni(l)),
    h('span', { class: 'ld-qtx' }, h('b', null, ldName(l)), h('span', null, pl ? ldWhy(pl) : L.stageLabel(l))),
    l.smsOnly ? h('span', { class: 'ld-pill sms' }, 'فقط پیامک') : null);
}
function ldToday(due, wait) {
  if (!LD.cur || !due.find((l) => l.id === LD.cur)) LD.cur = due[0] ? due[0].id : null;
  const left = due.length + wait.length;
  const pct = LD.done + left ? Math.round((LD.done / (LD.done + left)) * 100) : 100;
  const T = L.dayOf(ldNow());
  const tomorrow = LD.data.leads.filter((l) => { const pl = LD.plans.get(l.id); return pl && pl.day === T + 1; }).length;
  const cur = LD.cur ? ldLead(LD.cur) : null;
  return h('div', null,
    h('div', { class: 'ld-sub' }, h('span', null, `${fa(due.length)} تماس مانده${LD.done ? ` · ${fa(LD.done)} انجام شد` : ''}`),
      h('div', { class: 'ld-prog' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'num' }, `${fa(pct)}٪`)),
    h('div', { class: 'ld-today' },
      h('div', { class: 'ld-q card' }, due.length ? due.map((l) => ldQItem(l, l.id === LD.cur)) : h('div', { class: 'muted ld-empty-q' }, 'صف امروز خالی است'),
        wait.length ? [h('h3', { class: 'ld-qh' }, 'بعداً امروز'), wait.map((l) => ldQItem(l, false))] : null),
      h('div', { class: 'card ld-cardwrap' }, cur ? ldCard(cur) : h('div', { class: 'ld-done' }, icon('check'), h('b', null, 'تماس‌های امروز تمام شد'), h('span', { class: 'muted' }, `فردا ${fa(tomorrow)} تماس در صف است`)))));
}
/** On a phone the card opens over the page; on a wide screen beside the queue. */
function ldOpen(id) {
  LD.cur = id;
  if (LD.tab === 'today' && window.matchMedia('(min-width: 1100px)').matches && !LD.q.trim()) { closeOverlay(); ldDrawBody(); return; }
  ldDrawer(id);
}
function ldDrawer(id) {
  const l = ldLead(id);
  if (!l) return;
  const scrim = h('div', { class: 'scrim', onclick: closeOverlay });
  const panel = h('aside', { class: 'drawer ld-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': ldName(l) },
    h('div', { class: 'drawer-head' }, h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'بستن', onclick: closeOverlay }, icon('x')), h('span', { class: 'grow' }, L.TYPES[l.type] || '')),
    h('div', { class: 'drawer-body' }, h('div', { class: 'ld-in-drawer' }, ldCard(l))));
  openOverlay([scrim, panel], null, { kind: 'lead', id });
}
/** Draw the open card again (in the drawer or beside the queue) after a change. */
function ldRefreshCard(id) {
  if (overlay && overlay.kind === 'lead') { if (ldLead(id)) ldDrawer(id); else closeOverlay(); }
  ldDraw();
}

// ---------- the lead card ----------
function ldChip(text, cls) { return h('span', { class: `ld-pill${cls ? ` ${cls}` : ''}` }, text); }
function ldWantBlock(l) {
  const w = l.want;
  const rows = [];
  if (w) {
    const line = LP.wantLine(w);
    rows.push(h('div', { class: 'ld-want' }, h('b', null, line || 'هنوز مشخصاتی نیامده')));
    const extra = [];
    if (w.colors && w.colors.length) extra.push(`رنگ: ${w.colors.join('، ')}`);
    if (w.body && w.body.length) extra.push(`بدنه: ${w.body.join('، ')}`);
    if (w.noBody && w.noBody.length) extra.push(`نه ${w.noBody.join('، ')}`);
    if (w.origin && w.origin.length) extra.push(w.origin.map((o) => ORIGIN[o] || o).join('/'));
    if (w.noChinese) extra.push('بدون چینی');
    if (w.bodyCond) extra.push(BODY_COND[w.bodyCond] || w.bodyCond);
    if (w.installment) extra.push('قسطی');
    if (w.cash) extra.push(`به‌علاوه ${ldFaPrice(w.cash)} نقد`);
    if (w.visitCity) extra.push(`بازدید: ${w.visitCity}`);
    if (w.exclude && w.exclude.length) extra.push(`نمی‌خواهد: ${w.exclude.map((m) => m.label).join('، ')}`);
    if (extra.length) rows.push(h('div', { class: 'ld-want-x' }, extra.map((x) => h('span', null, x))));
  }
  if (l.own && (l.type === 'seller' || l.type === 'trade')) {
    const o = l.own;
    rows.push(h('div', { class: 'ld-own' }, h('span', { class: 'muted' }, 'ماشین خودش: '),
      [o.model, o.year ? `مدل ${L.fa(o.year)}` : '', o.km ? `${L.fa(Math.round(o.km / 1000))} هزار کیلومتر` : '', o.body, o.price ? `${L.fa(Math.round(o.price / 1e6))} میلیون` : ''].filter(Boolean).join(' · ') || '—'));
  }
  if (l.incomplete && l.incomplete.length) rows.push(h('div', { class: 'ld-inc' }, icon('alert', 'sm'), h('span', null, h('b', null, 'نیازسنجی ناقص: '), l.incomplete.join('، '))));
  return rows;
}
function ldStepper(l, sell) {
  const path = L.stagesOf(l.type, sell);
  const cur = sell ? L.normStage(l.sellStage || 'new') : L.stageOf(l);
  const ci = path.findIndex((s) => s[0] === cur);
  const ro = ldRO() || !L.isOpen(l);
  return h('div', { class: 'ld-stp' }, sell ? h('span', { class: 'ld-stp-l' }, 'فروش ماشین خودش') : (l.type === 'trade' ? h('span', { class: 'ld-stp-l' }, 'خرید') : null),
    path.map(([k, label], i) => h('button', { type: 'button', class: `${i <= ci ? 'on' : ''}${i === ci ? ' cur' : ''}`, disabled: ro, title: `بردن به «${label}»`,
      onclick: async () => { const { patch, msg, blocked } = L.act(l, 'stage', { stage: k, sell }, ldNow()); if (blocked) { toast(msg, 'err'); return; } if (await ldSend(l, patch, msg)) ldRefreshCard(l.id); } }, h('i'), label)));
}
function ldCard(l) {
  const pl = LD.plans.get(l.id);
  const now = ldNow();
  const T = L.dayOf(now);
  const tel = L.phoneKey(l.phone) || String(l.phone || '').replace(/[^\d+]/g, '');
  const ro = ldRO();
  const open = L.isOpen(l);
  const nx = pl ? Math.max(T, pl.day) : null;
  const created = Number(l.createdAt) || null;
  const chips = [ldChip(L.TYPES[l.type] || 'خریدار', `t-${l.type || 'buyer'}`)];
  if (l.urgent && !(pl && pl.kind === 'urgent')) chips.push(ldChip(l.urgentWhy ? `فوری · ${l.urgentWhy}` : 'فوری', 'urgent')); // otherwise the «why» line says it
  if (l.smsOnly) chips.push(ldChip('فقط پیامک', 'sms'));
  if (l.incomplete && l.incomplete.length) chips.push(ldChip('نیازسنجی ناقص', 'warn'));
  if (!open) chips.push(ldChip(L.stageLabel(l), l.stage === 'lost' ? 'lost' : 'done'));
  if (l.stage === L.HANDED && l.caseId && can('cases.view')) chips.push(h('a', { class: 'ld-pill done', href: `#/cases?id=${encodeURIComponent(l.caseId)}` }, 'باز کردن پرونده'));
  if (L.legacyUnpaid(l)) chips.push(ldChip('پرداخت ثبت نشده', 'warn')); // before phase 2A it was already «active»: it counts as «منتظر پیش‌پرداخت» until a payment or contract is recorded

  const cells = [
    ['منبع', l.source || '—'],
    ['ثبت', created ? `${L.ago(created, now)} · ${L.jd(created)}` : '—'],
    ['اینستاگرام', l.instagram ? h('span', { class: 'latin', dir: 'ltr' }, l.instagram) : '—'],
    ['شهر', l.city || (l.want && l.want.visitCity) || '—'],
    ['مسئول', l.assignedToName || '—'],
    ['قدم بعدی', nx != null ? `${L.relDay(nx, now)}${l.callRetryAt && nx === T ? ` · ساعت ${L.clock(l.callRetryAt)}` : ''}` : (l.type === 'partner' ? 'همکار، بی‌صف' : 'بسته شده')],
  ];
  const cad = pl && pl.k ? h('div', { class: 'ld-cad' }, [1, 2, 3, 4, 5, 6].map((i) => h('i', { class: `${i <= pl.k ? 'f' : i === pl.k + 1 ? 'n' : ''}${L.SMS_AT.includes(i) ? ' s' : ''}`, title: L.SMS_AT.includes(i) ? 'پیامک بعد از این تلاش' : '' }, L.fa(i))),
    h('span', null, `${L.fa(pl.k)} بار جواب نداده${pl.k < 6 ? ` · تلاش بعدی ${L.relDay(Math.max(T, pl.day), now)}` : ''}`)) : null;

  const notes = (l.notes || []).slice().sort((a, b) => b.t - a.t);
  const tl = notes.length ? h('ul', { class: 'timeline ld-tl' }, notes.map((n) => h('li', { class: `k-${n.kind}${n.na ? ' na' : ''}` }, h('span', { class: 'tl-dot' }),
    h('div', null, h('div', { class: 'tl-text' }, n.text), h('small', { class: 'muted' }, `${L.ago(n.t, now)} · ${timeFa(n.t)}${n.by ? ` · ${n.by}` : ''}`))))) : h('div', { class: 'muted' }, 'هنوز یادداشتی نیست');

  return h('div', { class: 'ld-card', 'data-lead': l.id },
    h('div', { class: 'ld-hd' }, h('span', { class: 'ld-av lg' }, ldIni(l)),
      h('div', { class: 'ld-hd-t' }, h('h2', null, ldName(l)), h('div', { class: 'ld-ph', dir: 'ltr' }, l.phone || '')),
      h('div', { class: 'ld-hd-a' },
        tel ? h('a', { class: 'btn sm', href: `sms:${tel}` }, icon('note', 'sm'), 'پیامک') : null,
        ro || !ldCanHandoff(l) ? null : h('button', { class: 'btn sm ld-paid', type: 'button', onclick: () => ldHandoffDialog(l) }, icon('check', 'sm'), 'پرداخت شد'),
        ro ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { LD.edit[l.id] = !LD.edit[l.id]; ldRefreshCard(l.id); } }, LD.edit[l.id] ? 'بستن ویرایش' : 'ویرایش'),
        tel ? h('a', { class: 'btn primary sm ld-call', href: `tel:${tel}` }, icon('phone', 'sm'), 'تماس') : null)),
    h('div', { class: 'ld-chips' }, chips, pl ? h('span', { class: `ld-why k-${pl.spread ? 'spread' : pl.kind}` }, ldWhy(pl)) : null),
    LD.edit[l.id] && !ro ? ldEditForm(l) : null,
    h('div', { class: 'ld-need' }, ldWantBlock(l)),
    l.request ? h('blockquote', { class: 'ld-req' }, l.request) : null,
    open ? ldMatches(l) : null,
    typeof ldSellerCars === 'function' ? ldSellerCars(l) : null,
    h('div', { class: 'ld-facts' }, cells.map(([k, v]) => h('div', null, h('span', null, k), h('b', null, v)))),
    l.type !== 'partner' && open ? ldStepper(l, false) : null,
    l.type === 'trade' && open ? ldStepper(l, true) : null,
    l.type === 'buyer' || l.type === 'trade' || !l.type ? ldPayBlock(l) : null,
    typeof ldTradeBlock === 'function' ? ldTradeBlock(l) : null,
    cad,
    h('div', { class: 'ld-cols' },
      h('div', null, h('h3', { class: 'd-h' }, 'یادداشت‌ها و تماس‌ها'), tl),
      !ro ? ldCompose(l, open) : null));
}

// ---------- payment, services and the customer's SMS (phase 2A) ----------
const PAY_KIND = { prepay: 'پیش‌پرداخت', fee: 'کارمزد', refund: 'بازپرداخت' };
const PAY_STATUS = { pending: 'منتظر تأیید', confirmed: 'تأیید شد', rejected: 'رد شد' };
const PAY_METHOD = { card: 'کارت‌به‌کارت', cash: 'نقد', gateway: 'درگاه' };
const ldToman = (n) => `${fa(Math.round(Number(n) || 0))} تومان`;

/** One POST on a lead (pay, confirm, contract), then draw the card again. */
async function ldPayPost(l, path, body, okMsg) {
  if (ldRO()) { toast('آفلاین: فقط خواندنی.', 'err'); return false; }
  try {
    const r = await api(`/api/leads/${encodeURIComponent(l.id)}${path}`, { method: 'POST', body });
    const i = LD.data.leads.findIndex((x) => x.id === l.id);
    if (i >= 0 && r.lead) LD.data.leads[i] = r.lead;
    if (okMsg) toast(okMsg);
    ldPlans(); ldBadge(); ldRefreshCard(l.id);
    return true;
  } catch (e) { toast(e.message, 'err'); return false; }
}

/** The state of the money on a lead, the services and the two link buttons. */
function ldPayBlock(l) {
  const ro = ldRO();
  const items = LD.data.priceList || [];
  const paid = L.isPaid(l);
  const canPay = !!LD.data.canPay && !ro;
  const pays = Array.isArray(l.payments) ? l.payments : [];
  const state = l.contractSigned ? `قرارداد حضوری امضا شد${l.contractDate ? ` (${l.contractDate})` : ''}` : paid ? 'پیش‌پرداخت تأیید شده' : pays.some((p) => p.status === 'pending') ? 'پیش‌پرداخت منتظر تأیید است' : 'کار شروع نمی‌شود تا پیش‌پرداخت تأیید یا قرارداد امضا شود';
  const services = Array.isArray(l.services) && l.services.length ? l.services : [{ code: 'P1', qty: 1 }];
  const prepayOf = (list) => list.reduce((a, s) => { const it = items.find((x) => x.code === s.code); return a + (it ? Number(it.prepay) * Math.max(1, Number(s.qty) || 1) : 0); }, 0);

  const svcRows = services.map((sv, i) => {
    const sel = h('select', { 'aria-label': 'خدمت', disabled: ro || null }, items.map((it) => h('option', { value: it.code, selected: it.code === sv.code || null }, `${it.code} · ${it.title}`)));
    const qty = h('input', { type: 'number', min: 1, max: 20, value: sv.qty || 1, 'aria-label': 'تعداد', disabled: ro || null, class: 'w-xs' });
    const save = () => ldSend(l, { set: { services: services.map((x, j) => (j === i ? { code: sel.value, qty: Math.max(1, Number(qty.value) || 1) } : x)) }, unset: [], notes: [] }, 'ذخیره شد');
    sel.addEventListener('change', save); qty.addEventListener('change', save);
    return h('div', { class: 'crm-row' }, sel, qty, ro ? null : h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف خدمت', onclick: async () => { if (services.length > 1 && await ldSend(l, { set: { services: services.filter((_, j) => j !== i) }, unset: [], notes: [] }, '')) ldRefreshCard(l.id); } }, icon('x', 'sm')));
  });
  const addSvc = ro || !items.length ? null : h('button', { class: 'btn sm', type: 'button', onclick: async () => { if (await ldSend(l, { set: { services: [...services, { code: items[0].code, qty: 1 }] }, unset: [], notes: [] }, '')) ldRefreshCard(l.id); } }, icon('plus', 'sm'), 'خدمت');

  const payRows = pays.slice().sort((a, b) => (b.at || 0) - (a.at || 0)).map((p) => h('li', { class: `ld-payrow s-${p.status}` },
    h('span', null, `${PAY_KIND[p.kind] || p.kind} · ${ldToman(p.amount)}`),
    h('small', { class: 'muted' }, `${PAY_STATUS[p.status] || p.status} · ${PAY_METHOD[p.method] || ''}${p.gateway ? ` (${p.gateway})` : ''}${p.ref ? ` · ${p.ref}` : ''}${p.date ? ` · ${p.date}` : ''}${p.by ? ` · ثبت: ${p.by}` : ''}${p.confirmedBy ? ` · بررسی: ${p.confirmedBy}` : ''}`),
    canPay && p.status === 'pending' ? h('span', { class: 'ld-payact' },
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => ldPayPost(l, `/pay/${p.id}`, { action: 'confirm' }, 'تأیید شد') }, 'تأیید'),
      h('button', { class: 'btn sm', type: 'button', onclick: () => ldPayPost(l, `/pay/${p.id}`, { action: 'reject' }, 'رد شد') }, 'رد')) : null));

  const sms = (kind, label) => {
    const info = (LD.data.linkSms || {})[kind] || { ok: true };
    const b = h('button', { class: 'btn sm', type: 'button', disabled: ro || !info.ok || null, title: info.ok ? '' : info.why || '' }, icon('note', 'sm'), label);
    b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api(`/api/leads/${encodeURIComponent(l.id)}/msg`, { method: 'POST', body: { kind } });
        b.replaceChildren(icon(r.ok ? 'check' : 'alert', 'sm'), r.ok ? 'فرستاده شد' : r.message);
        if (r.ok) { setTimeout(() => ldLoad().then(() => ldRefreshCard(l.id)), 600); return; }
      } catch (e) { b.replaceChildren(icon('alert', 'sm'), e.message); }
      setTimeout(() => { b.disabled = false; }, 2500);
    };
    return b;
  };

  const done = Array.isArray(l.servicesDone) ? l.servicesDone : [];
  const refundable = L.refundable(l, items);
  return h('section', { class: 'ld-pay' },
    h('h3', { class: 'd-h' }, 'پرداخت و خدمات'),
    h('div', { class: `ld-paystate${paid ? ' ok' : ''}` }, icon(paid ? 'check' : 'clock', 'sm'), state),
    h('div', { class: 'ld-svc' }, svcRows, h('div', { class: 'crm-row' }, addSvc, h('span', { class: 'muted' }, `پیش‌پرداخت بر اساس خدمات: ${ldToman(prepayOf(services))}`))),
    payRows.length ? h('ul', { class: 'ld-paylist' }, payRows) : null,
    done.length ? h('div', { class: 'muted' }, 'خدمات انجام‌شده: ' + done.map((d) => `${d.code}${d.cost ? ` (${ldToman(d.cost)})` : ''}`).join('، ')) : null,
    ldInspectBlock(l),
    pays.some((p) => p.status === 'confirmed') ? h('div', { class: 'ld-refund' }, h('span', null, 'قابل بازپرداخت'), h('b', null, ldToman(refundable))) : null,
    h('div', { class: 'ld-payact-row' },
      ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => ldPayDialog(l, prepayOf(services)) }, icon('plus', 'sm'), 'پیش‌پرداخت رسید'),
      canPay ? h('button', { class: 'btn sm', type: 'button', onclick: () => ldContractDialog(l) }, icon('note', 'sm'), l.contractSigned ? 'ویرایش قرارداد حضوری' : 'قرارداد حضوری امضا شد') : null,
      ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => ldDoneDialog(l, items) }, icon('check', 'sm'), 'خدمت انجام‌شده'),
      ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => ldVisitDialog(l) }, icon('calendar', 'sm'), 'برنامه‌ریزی بازدید'),
      ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => ldInspectDialog(l) }, icon('shield', 'sm'), 'ثبت کارشناسی'),
      ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => ldPrintContract(l) }, icon('note', 'sm'), l.contractNo ? `چاپ قرارداد (${l.contractNo})` : 'چاپ قرارداد'),
      sms('mother_link', 'لینک مادر'), sms('prepay_link', 'لینک پیش‌پرداخت')));
}

/** The inspections of the lead, the 48-hour decision countdown, and the button that sends the report SMS. */
function ldInspectBlock(l) {
  const list = Array.isArray(l.inspections) ? l.inspections : [];
  if (!list.length) return null;
  const now = ldNow();
  const RES = { ok: 'سالم', issues: 'دارای ایراد', reject: 'رد شد' };
  const left = (t) => { const ms = t - now; if (ms <= 0) return 'مهلت گذشت'; const hr = Math.floor(ms / 36e5); return `${fa(hr)} ساعت و ${fa(Math.floor((ms % 36e5) / 6e4))} دقیقه مانده`; };
  return h('div', { class: 'ld-insp' }, h('h4', { class: 'd-h' }, 'کارشناسی‌ها'),
    list.slice().reverse().map((i) => {
      const dl = Number(i.decisionDeadline) || 0;
      const info = (LD.data.linkSms || {}).inspect_report || { ok: false };
      return h('div', { class: 'ld-insprow' },
        h('span', null, h('b', null, i.carTitle), ` · ${RES[i.result] || ''} · ${ldToman(i.cost)}`, i.reportUrl ? [' · ', h('a', { href: i.reportUrl, target: '_blank', rel: 'noopener' }, 'گزارش')] : null),
        dl ? h('small', { class: dl <= now ? 'bad' : 'muted' }, `مهلت تصمیم خریدار (۴۸ ساعت): ${left(dl)}`) : h('small', { class: 'muted' }, 'گزارش هنوز به خریدار داده نشده'),
        dl && !ldRO() ? h('button', { class: 'btn ghost sm', type: 'button', disabled: !info.ok || null, title: info.ok ? '' : (info.why || ''), onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try {
            const r = await api(`/api/leads/${encodeURIComponent(l.id)}/msg`, { method: 'POST', body: { kind: 'inspect_report', vars: { car: i.carTitle, date: L.fa(L.jd(dl)), time: L.clock(dl) } } });
            b.textContent = r.ok ? 'پیامک فرستاده شد' : r.message;
          } catch (ex) { b.textContent = ex.message; }
        } }, 'پیامک گزارش') : null);
    }));
}

/** 1405/09/16 in Persian digits (the date the money pages read). */
const ldJDate = (t) => { const j = L.jalali(t); return faDigits(`${j.y}/${String(j.m).padStart(2, '0')}/${String(j.d).padStart(2, '0')}`); };

function ldPayDialog(l, def) {
  const amount = moneyField({ value: def || '', placeholder: 'مثلاً ۲۵' });
  const kind = h('select', null, Object.entries(PAY_KIND).map(([k, t]) => h('option', { value: k }, t)));
  const method = h('select', null, Object.entries(PAY_METHOD).map(([k, t]) => h('option', { value: k }, t)));
  const gw = h('input', { placeholder: 'نام درگاه (اختیاری)' });
  const ref = h('input', { dir: 'ltr', placeholder: 'شمارهٔ پیگیری / چهار رقم آخر کارت' });
  const date = fnDateField(ldJDate(Date.now()), { min: null });
  const f = (t, el) => h('label', { class: 'field' }, h('span', null, t), el);
  openDialog('ثبت پرداخت', h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, f('نوع', kind), f('مبلغ', amount), f('روش', method), f('درگاه', gw), f('شمارهٔ پیگیری', ref), f('تاریخ', date.el),
    h('p', { class: 'muted' }, 'تا مدیر تأیید نکند، کار شروع نمی‌شود.')), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => { if (date.check()) return; if (await ldPayPost(l, '/pay', { kind: kind.value, amount: moneyDigits(amount.value), method: method.value, gateway: gw.value, ref: ref.value, date: faDigits(date.input.value) }, 'ثبت شد؛ منتظر تأیید')) close(); } }, 'ثبت')]);
}

function ldContractDialog(l) {
  const signed = h('input', { type: 'checkbox', checked: l.contractSigned || null });
  const date = fnDateField(l.contractDate || ldJDate(Date.now()), { min: null });
  openDialog('قرارداد حضوری', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('label', { class: 'check' }, signed, 'قرارداد حضوری امضا شد'), h('label', { class: 'field' }, h('span', null, 'تاریخ'), date.el),
    h('p', { class: 'muted' }, 'اثرش مثل پیش‌پرداخت تأییدشده است: لید فعال می‌شود و جستجو شروع می‌شود.')), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => { if (date.check()) return; if (await ldPayPost(l, '/contract', { signed: signed.checked, date: faDigits(date.input.value) }, 'ذخیره شد')) close(); } }, 'ذخیره')]);
}

function ldDoneDialog(l, items) {
  const code = h('select', null, items.map((it) => h('option', { value: it.code }, `${it.code} · ${it.title}`)));
  const cost = moneyField({ placeholder: 'هزینهٔ انجام‌شده؛ خالی = نرخ ثابت نرخ‌نامه' });
  openDialog('خدمت انجام‌شده', h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, h('label', { class: 'field' }, h('span', null, 'خدمت'), code), h('label', { class: 'field' }, h('span', null, 'هزینه'), cost)), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      const row = { code: code.value, at: ldNow() };
      const c = Number(moneyDigits(cost.value)); if (cost.value.trim() && Number.isFinite(c)) row.cost = c;
      if (await ldSend(l, { set: { servicesDone: [...(l.servicesDone || []), row] }, unset: [], notes: [{ id: L.noteId(), t: ldNow(), kind: 'event', text: `خدمت انجام شد: ${code.value}` }] }, 'ثبت شد')) { close(); ldRefreshCard(l.id); }
    } }, 'ثبت')]);
}

/** «نتیجهٔ این تماس»: the note, when to call next, and the buttons. */
function ldCompose(l, open) {
  const box = h('div', { class: 'ld-cmp' });
  const ta = h('textarea', { rows: 3, maxlength: 1000, placeholder: l.type === 'partner' ? 'یادداشت دربارهٔ این همکار' : 'مثلاً: بودجه را ۳ میلیارد کرد، شنبه زنگ بزنم', value: LD.draft[l.id] || '' });
  const nx = h('div', { class: 'chips ld-nx' });
  const nxl = h('div', { class: 'ld-nxl muted' });
  const drawNext = () => {
    const now = ldNow();
    const text = ta.value;
    const a = text ? (L.parseDays(text, now) || L.parseHour(text, now)) : null;
    const pk = LD.pick[l.id];
    const chip = (label, val, cls) => h('button', { type: 'button', class: `chip-btn${cls ? ` ${cls}` : ''}`, 'aria-pressed': String(pk === val || (val === undefined && pk == null)),
      onclick: () => { if (val === undefined) delete LD.pick[l.id]; else LD.pick[l.id] = val; drawNext(); } }, label);
    nx.replaceChildren(chip(a ? `از متن: «${a.m}»` : 'خودکار', undefined, 'auto'),
      ...L.HCHIPS.filter(([, c]) => L.atOf(c, now)).map(([t, c]) => chip(t, c)),
      ...L.CHIPS.map(([t, d]) => chip(t, d)));
    const r = L.nextOf(l, { text, pick: pk }, now);
    nxl.textContent = r.at ? `قدم بعدی: امروز ساعت ${L.clock(r.at)} (تا آن موقع در «بعداً امروز»)` : `قدم بعدی: ${L.relDay(L.dayOf(now) + r.d, now)}${r.src === 'stage' ? ' — پیش‌فرض مرحله' : ''}`;
  };
  ta.addEventListener('input', () => { LD.draft[l.id] = ta.value; ldKeepDraft(); drawNext(); });
  const go = async (kind) => {
    const { patch, msg } = L.act(l, kind, { text: ta.value, pick: LD.pick[l.id] }, ldNow());
    if (!patch) return;
    const done = await ldSend(l, patch, msg);
    if (!done) return;
    delete LD.draft[l.id]; delete LD.pick[l.id]; ldKeepDraft();
    if (kind !== 'note') { LD.done++; LD.cur = null; if (overlay && overlay.kind === 'lead') closeOverlay(); }
    ldRefreshCard(l.id);
  };
  const btn = (kind, label, sub, cls) => h('button', { type: 'button', class: `ld-act${cls ? ` ${cls}` : ''}`, onclick: () => go(kind) }, label, sub ? h('small', null, sub) : null);
  const pl = LD.plans.get(l.id);
  const k = pl ? pl.k : 0;
  const path = L.stagesOf(l.type, false);
  const ci = path.findIndex((s) => s[0] === (l.stage || 'new'));
  const nextSt = ci >= 0 ? path[ci + 1] : null;
  const buyer = l.type !== 'seller';
  box.append(h('h3', { class: 'd-h' }, l.type === 'partner' || !open ? 'یادداشت' : 'نتیجهٔ این تماس'), ta);
  if (l.type === 'partner' || !open) {
    box.append(h('div', { class: 'ld-acts' }, btn('note', 'ثبت یادداشت'), !open && l.type !== 'partner' ? btn('reopen', 'باز کردن دوباره') : null));
    return box;
  }
  box.append(nx, nxl, h('div', { class: 'ld-acts' },
    l.smsOnly ? btn('sms', 'پیامک فرستادم', 'برای «فقط پیامک»', 'primary') : null,
    btn('na', 'جواب نداد', k + 1 < 6 ? `تلاش ${L.fa(k + 2)} خودکار` : 'بازگشت ماهانه'),
    btn('talk', 'صحبت شد', 'ثبت و بعدی', l.smsOnly ? '' : 'primary'),
    nextSt ? btn('adv', 'مرحلهٔ بعد', nextSt[1]) : null,
    buyer ? btn('sent', 'گزینه فرستادم') : null,
    buyer ? btn('visit', 'قرار بازدید') : null,
    btn('lost', 'منصرف', 'بستن لید', 'lost'),
    btn('note', 'فقط یادداشت', 'بی‌تغییر برنامه', 'ghost')));
  drawNext();
  return box;
}

// ---------- editing ----------
function ldEditForm(l) {
  const w = l.want || {};
  const o = l.own || {};
  const f = (label, el, cls) => h('label', { class: `field${cls ? ` ${cls}` : ''}` }, h('span', null, label), el);
  const inp = (k, v, attrs) => h('input', { 'data-k': k, value: v == null ? '' : v, ...(attrs || {}) });
  const sel = (k, v, opts) => h('select', { 'data-k': k }, opts.map(([val, t]) => h('option', { value: val, selected: String(v || '') === String(val) || null }, t)));
  const chk = (k, v, t) => h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-k': k, checked: !!v || null }), t);
  const mil = (v) => (v ? Math.round(v / 1e6) : '');
  const form = h('div', { class: 'ld-edit card' },
    h('div', { class: 'ld-eg' },
      f('نوع لید', sel('type', l.type || 'buyer', Object.entries(L.TYPES))),
      f('نام', inp('name', l.name)), f('شماره', inp('phone', l.phone, { dir: 'ltr', inputmode: 'tel' })),
      f('اینستاگرام', inp('instagram', l.instagram, { dir: 'ltr', class: 'latin' })), f('شهر', inp('city', l.city)),
      f('کد ملی (برای قرارداد)', inp('nationalId', l.nationalId, { dir: 'ltr', inputmode: 'numeric', maxlength: 20 })), f('نشانی (برای قرارداد)', inp('address', l.address)),
      f('منبع', h('span', null, inp('source', l.source, { list: 'ldSources' }), h('datalist', { id: 'ldSources' }, SOURCES.map((s) => h('option', { value: s}))))),
      (LD.data.sources || []).length ? f('منبع خارجی (سهم‌دار)', sel('leadSource', l.leadSource || '', [['', '— ندارد —'], ...LD.data.sources.filter((s) => s.active || s.id === l.leadSource).map((s) => [s.id, s.name])])) : null),
    h('div', { class: 'chips' }, chk('urgent', l.urgent, 'فوری'), chk('smsOnly', l.smsOnly, 'فقط پیامک')),
    h('h3', { class: 'd-h' }, 'ماشینی که می‌خواهد'),
    h('div', { class: 'ld-eg' },
      f('مدل‌ها (با ویرگول)', inp('w.models', (w.models || []).map((m) => m.label).join('، ')), 'wide'),
      f('بودجه از', moneyField({ 'data-k': 'w.priceMin', value: w.priceMin || '' })), f('بودجه تا', moneyField({ 'data-k': 'w.priceMax', value: w.priceMax || '' })),
      f('سال از', inp('w.yearMin', w.yearMin, { inputmode: 'numeric' })), f('سال تا', inp('w.yearMax', w.yearMax, { inputmode: 'numeric' })),
      f('کارکرد تا', unitField({ 'data-k': 'w.kmMax', suffix: 'هزار کیلومتر', value: w.kmMax ? Math.round(w.kmMax / 1000) : '' })),
      f('گیربکس', sel('w.gearbox', w.gearbox, [['', 'فرقی ندارد'], ['دنده‌ای', 'دنده‌ای'], ['اتوماتیک', 'اتوماتیک']])),
      f('رنگ', inp('w.colors', (w.colors || []).join('، '))), f('بدنه', inp('w.body', (w.body || []).join('، '), { placeholder: 'سدان، شاسی‌بلند…' })),
      f('ساخت', sel('w.origin', (w.origin || [])[0] || '', [['', 'فرقی ندارد'], ['iranian', 'ایرانی'], ['assembled', 'مونتاژ'], ['imported', 'وارداتی']])),
      f('شرط بدنه', sel('w.bodyCond', w.bodyCond, [['', '—'], ...Object.entries(BODY_COND)])),
      f('شهر بازدید', inp('w.visitCity', w.visitCity)),
      f('نمی‌خواهد (مدل‌ها)', inp('w.exclude', (w.exclude || []).map((m) => m.label).join('، ')))),
    h('div', { class: 'chips' }, chk('w.noChinese', w.noChinese, 'بدون چینی'), chk('w.installment', w.installment, 'قسطی')),
    l.type === 'seller' || l.type === 'trade' ? [h('h3', { class: 'd-h' }, 'ماشین خودش'),
      h('div', { class: 'ld-eg' }, f('مدل', inp('o.model', o.model)), f('سال', inp('o.year', o.year, { inputmode: 'numeric' })),
        f('کارکرد', unitField({ 'data-k': 'o.km', suffix: 'هزار کیلومتر', value: o.km ? Math.round(o.km / 1000) : '' })), f('وضعیت بدنه', inp('o.body', o.body)),
        l.type === 'seller' ? f('قیمت درخواستی', moneyField({ 'data-k': 'o.price', value: o.price || '' })) : null,
        l.type === 'seller' ? f('وضعیت ماشین', sel('o.status', o.status || 'available', [['available', 'آمادهٔ فروش'], ['reserved', 'رزرو'], ['sold', 'فروخته شد'], ['withdrawn', 'پس گرفته شد']])) : null)] : null,
    f('متن درخواست اصلی', h('textarea', { 'data-k': 'request', rows: 3, value: l.request || '' }), 'wide'),
    h('div', { class: 'ld-edit-a' },
      h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => {
        const set = ldFieldsOf(l.request, l.createdAt);
        delete set.urgent; delete set.nextCall; delete set.nextLabel;
        if (await ldSend(l, { set, unset: [], notes: [{ id: L.noteId(), t: ldNow(), kind: 'event', text: 'مشخصات دوباره از متن خوانده شد' }] }, 'از متن دوباره خوانده شد')) ldRefreshCard(l.id);
      } }, icon('refresh', 'sm'), 'بازخوانی از متن'),
      ((l.payments || []).length || l.saleDate || l.saleAt || l.contractNo || L.SALE_PLUS.includes(l.stage)) ? null : h('button', { class: 'btn ghost sm ld-del', type: 'button', onclick: async () => {
        if (!confirm(`لید «${ldName(l)}» برای همیشه حذف شود؟`)) return;
        try { await api(`/api/leads/${l.id}`, { method: 'DELETE' }); LD.data.leads = LD.data.leads.filter((x) => x.id !== l.id); toast('لید حذف شد'); closeOverlay(); ldDraw(); } catch (e) { toast(e.message, 'err'); }
      } }, icon('trash', 'sm'), 'حذف'),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => ldSaveEdit(l, form) }, 'ذخیره')));
  return dsSectionize(form, 'مشخصات تماس');
}
const ldList = (s) => String(s || '').split(/[،,]/).map((x) => x.trim()).filter(Boolean);
const ldNum = (s) => { const n = P.parseNumber(s); return n == null ? null : n; };
/** Model names typed by hand → catalog keys (the same names the ads have), via the request reader. */
function ldModels(s) {
  return ldList(s).map((name) => { const f = LP.findModels(LP.norm(name)); return f.models[0] ? { label: name, keys: f.models[0].keys } : { label: name, keys: [] }; });
}
async function ldSaveEdit(l, form) {
  const v = (k) => { const el = form.querySelector(`[data-k="${k}"]`); return el ? (el.type === 'checkbox' ? el.checked : el.value) : undefined; };
  const set = {};
  for (const k of ['type', 'name', 'phone', 'instagram', 'city', 'source', 'request', 'nationalId', 'address']) set[k] = String(v(k) || '').trim();
  set.nationalId = L.en(set.nationalId);
  if (form.querySelector('[data-k="leadSource"]') && String(v('leadSource') || '') !== String(l.leadSource || '')) set.leadSource = String(v('leadSource') || '');
  set.urgent = !!v('urgent');
  set.smsOnly = !!v('smsOnly');
  if (!set.urgent) set.urgentWhy = '';
  const mil = (k) => { const n = ldNum(moneyDigits(v(k))); return n == null ? null : n; }; // the field holds full toman, exact
  const want = {
    ...(l.want || {}),
    models: ldModels(v('w.models')), exclude: ldModels(v('w.exclude')),
    priceMin: mil('w.priceMin'), priceMax: mil('w.priceMax'),
    yearMin: ldNum(v('w.yearMin')) ? P.normalizeYear(ldNum(v('w.yearMin'))) : null, yearMax: ldNum(v('w.yearMax')) ? P.normalizeYear(ldNum(v('w.yearMax'))) : null,
    kmMax: ldNum(moneyDigits(v('w.kmMax'))) != null ? ldNum(moneyDigits(v('w.kmMax'))) * 1000 : null,
    gearbox: v('w.gearbox') || '', colors: ldList(v('w.colors')), body: ldList(v('w.body')), origin: v('w.origin') ? [v('w.origin')] : [],
    bodyCond: v('w.bodyCond') || '', visitCity: String(v('w.visitCity') || '').trim(), noChinese: !!v('w.noChinese'), installment: !!v('w.installment'),
  };
  set.want = want;
  if (form.querySelector('[data-k="o.model"]')) {
    const km = ldNum(moneyDigits(v('o.km')));
    const om = String(v('o.model') || '').trim();
    set.own = { model: om, keys: ldModels(om)[0] ? ldModels(om)[0].keys : [], year: ldNum(v('o.year')) ? P.normalizeYear(ldNum(v('o.year'))) : null, km: km != null ? km * 1000 : null, body: String(v('o.body') || '').trim(),
      ...(set.type === 'seller' ? { price: Number(String(L.en(v('o.price') || '')).replace(/[^0-9]/g, '')) || 0, status: v('o.status') || 'available' } : {}) };
  }
  // a person has looked at it: «ناقص» only for what is really still missing
  const inc = [];
  if (set.type === 'buyer' || set.type === 'trade') { if (!want.models.length && !want.priceMax) inc.push('مدل یا بودجه‌ای نگفته'); }
  if ((set.type === 'seller' || set.type === 'trade') && !(set.own && set.own.model)) inc.push('ماشین خودش معلوم نیست');
  set.incomplete = inc;
  const done = await ldSend(l, { set, unset: set.urgent ? [] : ['urgentWhy'], notes: [{ id: L.noteId(), t: ldNow(), kind: 'event', text: 'مشخصات ویرایش شد' }] }, 'ذخیره شد');
  if (done) { LD.edit[l.id] = false; ldRefreshCard(l.id); }
}

// ---------- the ads that fit a buyer (src/leadmatch.js; prices from deals.js) ----------
let ldCoveredMemo = { v: -1, keys: new Set() };
/** The models some saved search has read (an ad of it carries the search's key). */
function ldCovered() {
  if (ldCoveredMemo.v === App.version) return ldCoveredMemo.keys;
  // only searches for a model (a name, or a link down to a make/model): a price-range search that
  // happened to read one ad of a model does not keep that model's ads coming
  const modelSearch = new Set(App.searches.filter((s) => {
    const c = s.criteria || {};
    if (String(c.query || '').trim()) return true;
    try { return /\/car\/[^/?]+/.test(new URL(c.searchUrl || '').pathname); } catch (_) { return false; }
  }).map((s) => s.key));
  const per = new Map(); // search → model → count
  for (const a of App.ads.values()) {
    if (!a.post) continue;
    const k = P.modelOf(a.post).key;
    for (const s of a.searches || []) {
      if (!modelSearch.has(s)) continue;
      if (!per.has(s)) per.set(s, new Map());
      per.get(s).set(k, (per.get(s).get(k) || 0) + 1);
    }
  }
  const keys = new Set();
  for (const m of per.values()) {
    const total = Array.from(m.values()).reduce((a, b) => a + b, 0);
    for (const [k, n] of m) if (n >= 3 || n / total >= 0.3) keys.add(k);
  }
  ldCoveredMemo = { v: App.version, keys };
  return keys;
}
/** A lead's matched ads, kept until the lead or the ads change (the list shows «بودجه ناکافی»). */
const ldMatchMemo = new Map();
function ldMatchOf(l) {
  if (!App.marketPosts || !App.marketPosts.length || !l.want) return null;
  const key = `${l.version}|${App.version}`;
  const hit = ldMatchMemo.get(l.id);
  if (hit && hit.key === key) return hit.m;
  const m = globalThis.NojaLeadMatch.matchLead(l, App.marketPosts, App.deals, { now: Date.now(), life: App.life, guide: App.guide });
  ldMatchMemo.set(l.id, { key, m });
  return m;
}
const ldPct = (x) => {
  if (x.pct == null) return h('span', { class: 'ld-z' }, 'قیمت معمولش معلوم نیست');
  const p = Math.round(Math.abs(x.pct) * 100);
  const cls = x.zone === 'suspect' || (x.deal && x.deal.caution) ? 'z-suspect' : `z-${x.zone || 'fair'}`;
  return h('span', { class: `ld-z ${cls}` }, x.pct < -0.005 ? `${fa(p)}٪ زیر قیمت معمول` : x.pct > 0.005 ? `${fa(p)}٪ بالاتر از قیمت معمول` : 'هم‌قیمت بازار', x.deal && x.deal.caution ? ' · با احتیاط' : '');
};
function ldMatches(l) {
  const M = globalThis.NojaLeadMatch;
  if (!l.want || l.type === 'seller' || l.type === 'partner') return null;
  const head = (n, extra) => h('h3', { class: 'd-h ld-mt-h' }, 'آگهی‌های جور', n != null ? h('small', { class: 'muted' }, ` · ${fa(n)} آگهی فعال`) : null, extra || null);
  if (!App.marketPosts || !App.marketPosts.length) return h('div', { class: 'ld-mt' }, head(), h('div', { class: 'muted' }, 'آگهی‌ها هنوز بار نشده‌اند.'));
  const m = ldMatchOf(l);
  if (!m) return h('div', { class: 'ld-mt' }, head(), h('div', { class: 'muted' }, 'برای جور کردن، مدل یا بودجهٔ مشتری لازم است (در «ویرایش»).'));
  const sel = LD.sel[l.id] || (LD.sel[l.id] = new Set());
  const unc = M.uncovered(l, ldCovered());
  const send = h('button', { class: 'btn primary sm', type: 'button', disabled: !m.items.length || ldRO() || null,
    onclick: () => ldSendDialog(l, m.items.filter((x) => sel.has(x.token)).length ? m.items.filter((x) => sel.has(x.token)) : m.items.slice(0, 3)) },
  icon('external', 'sm'), sel.size ? `فرستادن برای مشتری (${fa(sel.size)})` : 'فرستادن ۳ پیشنهاد اول');
  return h('div', { class: 'ld-mt' },
    head(m.total, m.mode === 'budget' ? h('small', { class: 'muted' }, ' · بی‌مدل: از «خرید با بودجه»') : null),
    m.insufficient ? h('div', { class: 'ld-inc' }, icon('alert', 'sm'), h('span', null, h('b', null, 'بودجه ناکافی: '),
      `قیمت معمول ${m.insufficient.label}${m.insufficient.year ? ` مدل ${L.fa(m.insufficient.year)}` : ''} حدود ${formatPrice(m.insufficient.price)} تومان است؛ بودجهٔ مشتری تا ${formatPrice(l.want.priceMax)}.`)) : null,
    // «آگهی فعال نداریم»: the budget is fine (or there is no usual price), the market just has no ad now
    m.noActive ? h('div', { class: 'notice soft ld-unc' }, icon('search', 'sm'),
      h('span', { class: 'grow' }, h('b', null, 'آگهی فعال نداریم. '), m.usual ? `قیمت معمول ${m.usual.label}: ${formatPrice(m.usual.price)} تومان، در بودجه است.` : 'قیمت معمولی هم هنوز نداریم.'),
      (l.want.models || []).length ? l.want.models.map((x) => h('button', { class: 'btn sm', type: 'button', onclick: () => ldMakeSearch(l, x) }, `ساخت جستجو: ${x.label}`))
        : h('button', { class: 'btn sm', type: 'button', onclick: () => ldMakeSearch(l, null) }, 'ساخت جستجو با بودجه')) : null,
    !m.noActive && unc.length ? h('div', { class: 'notice soft ld-unc' }, icon('search', 'sm'), h('span', { class: 'grow' }, `«${unc.map((x) => x.label).join('، ')}» در هیچ جستجوی ذخیره‌شده‌ای نیست؛ آگهی‌هایش خوانده نمی‌شوند.`),
      unc.map((x) => h('button', { class: 'btn sm', type: 'button', onclick: () => ldMakeSearch(l, x) }, 'ساخت جستجو برای این مدل'))) : null,
    m.items.length ? h('div', { class: 'ld-mrows' }, m.items.map((x) => {
      const p = x.post;
      const url = safeDivarUrl(p.url);
      return h('label', { class: `ld-mrow${x.good ? ' good' : ''}` },
        h('input', { type: 'checkbox', checked: sel.has(x.token) || null, onchange: (e) => { if (e.target.checked) sel.add(x.token); else sel.delete(x.token); send.replaceChildren(icon('external', 'sm'), sel.size ? `فرستادن برای مشتری (${fa(sel.size)})` : 'فرستادن ۳ پیشنهاد اول'); } }),
        h('span', { class: 'ld-mrow-m' },
          url ? h('a', { href: url, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, p.title) : h('b', null, p.title),
          h('small', { class: 'muted' }, [p.year ? `مدل ${yearFa(p.year)}` : '', p.mileage != null ? `${fa(p.mileage)} کیلومتر` : '', p.color, P.placeOf(p.subtitle), p.seller === 'dealer' ? 'نمایشگاهی' : ''].filter(Boolean).join(' · '))),
        h('span', { class: 'ld-mrow-s' }, h('b', { class: 'num' }, formatPrice(p.price)), ldPct(x)));
    })) : null,
    m.items.length ? h('div', { class: 'ld-mt-a' }, send, m.total > m.items.length ? h('span', { class: 'muted' }, `${fa(m.items.length)} تا از ${fa(m.total)} آگهی، بهترین‌ها اول`) : null) : null);
}

/** «فرستادن برای مشتری»: a short text with the specs and links, to copy or send; then «گزینه فرستاده شد». */
function ldSendDialog(l, items) {
  const tel = L.phoneKey(l.phone);
  const compose = (withLink) => `سلام${l.name ? ` ${l.name}` : ''}، چند گزینه که با درخواستتان جور است:\n\n${globalThis.NojaLeadMatch.sendText(items, { withLink })}\n\nکارگزین`;
  const text = h('textarea', { rows: 12, value: compose(false) });
  // off by default: the customer should not reach the seller directly; on: Divar's short link only
  const linkBox = h('input', { type: 'checkbox', onchange: () => { text.value = compose(linkBox.checked); } });
  let noted = false;
  const note = async () => {
    if (noted) return;
    noted = true;
    const titles = items.map((x) => `${x.post.title} (${formatPrice(x.post.price)})${x.post.url ? ` ${globalThis.NojaLeadMatch.readableUrl(x.post.url)}` : ''}`).join('؛ ');
    const { patch, msg } = L.act(l, 'sent', { text: titles }, ldNow());
    if (await ldSend(l, patch, msg)) { (LD.sel[l.id] || new Set()).clear(); ldRefreshCard(l.id); }
  };
  const scrim = h('div', { class: 'scrim', onclick: closeOverlay });
  const box = h('div', { class: 'dialog ld-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'فرستادن برای مشتری' },
    h('h2', null, `فرستادن ${fa(items.length)} گزینه برای ${ldName(l)}`), text,
    h('label', { class: 'check' }, linkBox, 'با لینک (فقط لینک کوتاه دیوار؛ آگهی سایت‌های دیگر بی‌لینک می‌ماند)'),
    h('p', { class: 'muted ld-help' }, 'با «کپی» یا «پیامک»، در یادداشت‌های لید «گزینه فرستاده شد» با همین آگهی‌ها ثبت می‌شود و لید به همین مرحله می‌رود.'),
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn ghost', type: 'button', onclick: closeOverlay }, 'بستن'),
      h('button', { class: 'btn', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(text.value); toast('متن کپی شد'); } catch (_) { text.select(); document.execCommand('copy'); } await note(); closeOverlay(); } }, 'کپی متن'),
      tel ? h('a', { class: 'btn primary', href: `sms:${tel}?body=${encodeURIComponent(text.value)}`, onclick: async (e) => { e.currentTarget.href = `sms:${tel}?body=${encodeURIComponent(text.value)}`; await note(); setTimeout(closeOverlay, 300); } }, icon('note', 'sm'), 'پیامک') : null));
  openOverlay([scrim, box], null, { kind: 'dialog' });
}

/** «ساخت جستجو برای این مدل»: a saved search with the lead's model, years, budget and city. */
async function ldMakeSearch(l, model) {
  const w = l.want || {};
  const label = model ? model.label : `بودجهٔ ${formatPrice(w.priceMin || 0)} تا ${formatPrice(w.priceMax || 0)}`;
  const cityName = (w.visitCity || l.city || '').split('،')[0].trim();
  const city = (CITIES.find(([, n]) => n === cityName) || ['tehran'])[0];
  if (!confirm(`جستجوی «${label}» در ${CITY_NAME[city] || city} ساخته و ربات برایش فرستاده شود؟`)) return;
  try {
    // the exact address Divar takes for the model (its catalog), when the catalog has it; else the name as text
    const item = model ? catalogItems().find((x) => !x.brand && P.normalizeText(x.fa) === P.normalizeText(model.label)) : null;
    const top = w.priceMax ? Math.round(w.priceMax * (model ? 1.1 : 1)) : '';
    const searchUrl = item ? divarBudgetUrl(item.path, { city, max: top, yearMin: w.yearMin || '', yearMax: w.yearMax || '' }) : '';
    await startScan({ searchUrl: searchUrl || undefined, query: model ? model.label.replace(/\s*\(.*\)$/, '') : '', city, yearMin: w.yearMin || null, yearMax: w.yearMax || null, priceMin: model ? null : w.priceMin || null, priceMax: w.priceMax ? Math.round(w.priceMax * (model ? 1.1 : 1)) : null, maxAgeDays: 10, maxAds: 60 });
  } catch (e) { toast(e.message, 'err'); }
}

// ---------- «پرداخت شد»: the handoff of a paid lead to a case (host/lib/cases.php) ----------
/** May this lead be handed over? Paid, open, a buyer, and not at the deal yet (its money then stays on the lead). */
function ldCanHandoff(l) {
  return can('leads.edit') && !l.deleted && ['buyer', 'trade', undefined].includes(l.type) && L.isPaid(l) && L.isOpen(l) && !l.caseId
    && !L.SALE_PLUS.includes(L.normStage(l.stage)) && !(Number(l.finalPrice) > 0);
}
/** Paid leads still in the queue (a paid stage, open): nothing is moved by itself; the owner hands each over with the button. */
const ldPaidQueue = () => LD.data.leads.filter((l) => !l.deleted && L.PAID_STAGES.includes(L.normStage(l.stage)) && L.isOpen(l) && ldCanHandoff(l));
function ldPaidQueueView() {
  const rows = ldPaidQueue();
  if (!rows.length) return h('div', { class: 'empty' }, 'لید پرداخت‌شده‌ای در صف نیست.');
  return h('div', { class: 'ld-rows' }, h('p', { class: 'muted ld-help' }, 'این لیدها پیش‌پرداخت تأییدشده دارند ولی هنوز در صف پیگیری‌اند. با «پرداخت شد» هر کدام پرونده می‌شود و از صف بیرون می‌رود.'),
    rows.map((l) => h('div', { class: 'ld-row card' }, h('span', { class: 'ld-av' }, ldIni(l)),
      h('button', { type: 'button', class: 'ld-row-m', onclick: () => ldDrawer(l.id) }, h('b', null, ldName(l)), h('span', { class: 'muted' }, `${L.stageLabel(l)} · ${l.assignedToName || ''}`)),
      h('button', { class: 'btn sm', type: 'button', onclick: () => ldHandoffDialog(l) }, icon('check', 'sm'), 'پرداخت شد'))));
}
function ldHandoffDialog(l) {
  openDialog('پرداخت شد؟', h('div', null, h('p', null, `پروندهٔ «${ldName(l)}» ساخته می‌شود و این لید بسته می‌شود («تحویل پرونده»). پیامک یا اعلانی نمی‌رود و این کار برگشت‌پذیر نیست.`),
    h('p', { class: 'muted' }, 'فقط نام، تماس و منبع به پرونده می‌رود؛ مالی روی همین لید می‌ماند.')), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      e.currentTarget.disabled = true;
      try {
        const r = await api(`/api/leads/${encodeURIComponent(l.id)}/handoff`, { method: 'POST', body: {} });
        const i = LD.data.leads.findIndex((x) => x.id === l.id);
        if (i >= 0 && r.lead) LD.data.leads[i] = r.lead;
        close(); closeOverlay(); ldPlans(); ldBadge(); ldDraw();
        toast(r.created ? 'پرونده ساخته شد' : 'این لید قبلاً پرونده شده بود');
        if (r.case && can('cases.view')) location.hash = `#/cases?id=${r.case.id}`;
      } catch (err) { toast(err.message, 'err'); e.currentTarget.disabled = false; }
    } }, 'بله، پرداخت شد')]);
}

// ---------- under 2B ----------
/** Leads (open, and closed ones counted apart) with a top budget under 2 billion toman, grouped brand → model: leads and active ads of each model. */
function ldUnder2b() {
  const now = Date.now();
  const brandOf = (label) => {
    const n = P.normalizeText(label);
    const b = (CATALOG.brands || []).find((x) => (x.models || []).some((m) => P.normalizeText(m.fa) === n));
    return b ? b.fa : String(label).split(' ')[0];
  };
  const groups = new Map(); // brand → model label → { keys, leads }
  for (const l of LD.data.leads) {
    const w = l.want || {};
    if (l.deleted || !['buyer', 'trade'].includes(l.type) || !(Number(w.priceMax) > 0 && Number(w.priceMax) < 2e9)) continue;
    // a lead with a budget but no model is listed too (under «بدون مدل مشخص»), not dropped
    const ms = (w.models || []).filter((x) => x && x.label);
    for (const m of ms.length ? ms : [{ label: 'بدون مدل مشخص', keys: [], none: true }]) {
      const b = m.none ? 'بدون مدل مشخص' : brandOf(m.label);
      if (!groups.has(b)) groups.set(b, new Map());
      const g = groups.get(b);
      if (!g.has(m.label)) g.set(m.label, { keys: new Set(), leads: 0, closed: 0 });
      const e = g.get(m.label);
      (m.keys || []).forEach((k) => e.keys.add(k));
      if (L.isQueued(l)) e.leads++; else e.closed++;
    }
  }
  const active = new Map(); // model key → active ads
  for (const p of App.marketPosts || []) {
    if (!p || p.removed || globalThis.NojaDeals.lifeOf(p, now, App.life).status !== 'active') continue;
    const k = P.modelOf(p).key;
    active.set(k, (active.get(k) || 0) + 1);
  }
  if (!groups.size) return h('div', { class: 'empty' }, 'لیدی با بودجهٔ زیر ۲ میلیارد نیست.');
  return h('div', null, [...groups].sort((a, b) => a[0].localeCompare(b[0], 'fa')).map(([brand, models]) => h('section', { class: 'card' },
    h('h2', { class: 'card-h' }, brand),
    [...models].map(([label, e]) => h('div', { class: 'ld-mrow' }, h('span', null, label),
      h('small', { class: 'num' }, `${fa([...e.keys].reduce((n, k) => n + (active.get(k) || 0), 0))} آگهی فعال · ${fa(e.leads)} لید باز${e.closed ? ` · ${fa(e.closed)} بسته/منصرف` : ""}`))))));
}

// ---------- health ----------
function ldHealth() {
  const now = ldNow();
  const hl = L.health(LD.data.leads, LD.plans, now, LD.data.work || L.WORK_DEFAULT);
  const card = (t, v, sub, cls) => h('div', { class: `kpi${cls ? ` ${cls}` : ''}` }, h('span', { class: 'kpi-top' }, t), h('span', { class: 'kpi-v num' }, v), sub ? h('span', { class: 'kpi-s' }, sub) : null);
  const hrs = hl.avgFirstHours == null ? '—' : fa(Math.round(hl.avgFirstHours * 10) / 10).replace('.', '٫');
  return h('div', null,
    h('div', { class: 'kpis ld-kpis' },
      card('لید باز بدون قدم بعدی', fa(hl.noStep), `از ${fa(hl.open)} لید باز · باید صفر باشد`, hl.noStep ? 'ld-bad' : 'ld-ok'),
      card('لید تازهٔ بی‌تماس', fa(hl.uncalled), 'هنوز هیچ تماسی نگرفته'),
      card('بیش از ۴ ساعت کاری بی‌تماس', fa(hl.late4h.length), 'برای هر کدام یک پیام به گوشی می‌رود', hl.late4h.length ? 'ld-bad' : ''),
      card('ثبت تا اولین تماس', hrs, hl.measured ? `میانگین ساعت · ${fa(hl.measured)} لید ۳۰ روز اخیر (بی import)` : 'هنوز تماسی ثبت نشده'),
      card('عقب‌افتاده بیش از ۷ روز', fa(hl.overdue7), `${fa(hl.recall)} لید در بازگشت ماهانه`)),
    hl.late4h.length ? h('section', { class: 'card' }, h('h2', { class: 'card-h' }, 'بیش از ۴ ساعت کاری بی‌تماس'),
      h('div', { class: 'ld-rows' }, hl.late4h.map((l) => h('button', { type: 'button', class: 'ld-row card', onclick: () => ldDrawer(l.id) }, h('span', { class: 'ld-av' }, ldIni(l)),
        h('span', { class: 'ld-row-m' }, h('b', null, ldName(l)), h('span', { class: 'muted' }, `${l.source || ''} · ثبت ${agoFa(l.createdAt)}`)))))) : null,
    h('p', { class: 'muted ld-help' }, 'ساعت کاری در «تنظیمات» همین صفحه است. لیدهایی که از اکسل وارد شده‌اند پیام جدا نمی‌گیرند.'));
}

// ---------- reports ----------
function ldReport() {
  const now = ldNow();
  const per = LD.repDays == null ? 30 : LD.repDays;
  const since = per ? now - per * L.DAY : 0;
  const r = L.report(LD.data.leads, since);
  const pct = (v) => `${fa(Math.round(v * 100))}٪`;
  const table = (title, rows, col) => h('section', { class: 'card' }, h('h2', { class: 'card-h' }, title),
    rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'ld-table' },
      h('thead', null, h('tr', null, [col, 'لید', 'تماس‌گرفته', 'معامله', 'منصرف', 'تبدیل'].map((t) => h('th', null, t)))),
      h('tbody', null, rows.map((x) => h('tr', null, h('td', null, x.key), h('td', { class: 'num' }, fa(x.n)), h('td', { class: 'num' }, fa(x.called)), h('td', { class: 'num' }, fa(x.deal)), h('td', { class: 'num' }, fa(x.lost)), h('td', { class: 'num' }, pct(x.conv)))))))
      : h('div', { class: 'muted' }, 'در این بازه لیدی نیست.'));
  const dm = L.demand(LD.data.leads, now, 30);
  const mx = Math.max(1, ...dm.models.map((x) => x.n), ...dm.bands.map((x) => x.n));
  const bar = (label, n) => h('div', { class: 'ld-bar' }, h('span', null, label), h('i', null, h('b', { style: `width:${Math.round((n / mx) * 100)}%` })), h('span', { class: 'num' }, fa(n)));
  return h('div', { class: 'ld-report' },
    h('div', { class: 'chips' }, [[30, '۳۰ روز اخیر'], [90, '۹۰ روز اخیر'], [0, 'همه']].map(([d, t]) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(per === d), onclick: () => { LD.repDays = d; ldDrawBody(); } }, t))),
    table('به تفکیک منبع', r.bySource, 'منبع'),
    table('به تفکیک نوع لید', r.byType, 'نوع'),
    h('section', { class: 'card' }, h('h2', { class: 'card-h' }, `تقاضای ۳۰ روز اخیر · ${fa(dm.leads)} خریدار`),
      h('div', { class: 'ld-demand' },
        h('div', null, h('h3', { class: 'd-h' }, 'پرتقاضاترین مدل‌ها'), dm.models.length ? dm.models.map((x) => bar(x.label, x.n)) : h('div', { class: 'muted' }, '—'),
          dm.noModel ? h('div', { class: 'muted ld-help' }, `${fa(dm.noModel)} نفر مدل خاصی نگفته‌اند.`) : null),
        h('div', null, h('h3', { class: 'd-h' }, 'بازهٔ بودجه'), dm.bands.map((x) => bar(x.label, x.n)),
          dm.noBudget ? h('div', { class: 'muted ld-help' }, `${fa(dm.noBudget)} نفر بودجه نگفته‌اند.`) : null))));
}

// ---------- all leads ----------
function ldAll() {
  const now = ldNow();
  const q = P.normalizeText(L.en(LD.q.trim()));
  const base = LD.data.leads.filter((l) => l.type !== 'partner');
  const F = {
    open: ['باز', (l) => L.isQueued(l)], buyer: ['خریدار', (l) => L.isQueued(l) && l.type === 'buyer'], seller: ['فروشنده', (l) => L.isQueued(l) && l.type === 'seller'],
    trade: ['معاوضه', (l) => L.isQueued(l) && l.type === 'trade'], inc: ['نیازسنجی ناقص', (l) => L.isQueued(l) && l.incomplete && l.incomplete.length],
    urgent: ['فوری', (l) => L.isQueued(l) && l.urgent], sms: ['فقط پیامک', (l) => L.isQueued(l) && l.smsOnly],
    poor: ['بودجه ناکافی', (l) => L.isQueued(l) && !!(ldMatchOf(l) || {}).insufficient],
    noads: ['آگهی فعال نداریم', (l) => L.isQueued(l) && !!(ldMatchOf(l) || {}).noActive],
    deal: ['تسویه / معامله شد', (l) => L.DEAL_DONE.includes(l.stage)], lost: ['منصرف', (l) => l.stage === 'lost'],
  };
  if (!F[LD.filter]) LD.filter = 'open';
  const hay = (l) => P.normalizeText(L.en(`${l.name || ''} ${l.phone || ''} ${L.phoneKey(l.phone)} ${l.instagram || ''} ${LP.wantLine(l.want)} ${(l.own && l.own.model) || ''}`));
  let list = q ? LD.data.leads.filter((l) => hay(l).includes(q)) : base.filter(F[LD.filter][1]);
  list.sort(L.byNewest); // newest first by created time (not by updates or due time)
  const total = list.length;
  list = list.slice(0, LD.limit);
  const nxt = (l) => { const pl = LD.plans.get(l.id); if (!pl) return h('span', { class: 'muted' }, '—'); const w = pl.was || pl.at; const late = L.dayOf(w) < L.dayOf(now); return h('span', { class: `ld-nxc${late ? ' late' : ''}` }, late ? `عقب‌افتاده ${L.ago(w, now)}` : L.relDay(pl.day, now)); };
  const stage = (l) => ldChip(L.stageLabel(l), l.stage === 'lost' ? 'lost' : L.DEAL_DONE.includes(l.stage) ? 'done' : l.stage === L.HANDED ? 'done' : '');
  return h('div', null,
    h('div', { class: 'chips ld-filters' }, q ? h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': 'true' }, 'جستجو', h('small', null, fa(total)))
      : Object.entries(F).map(([k, [t, fn]]) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(k === LD.filter), onclick: () => { LD.filter = k; LD.limit = 80; ldDrawBody(); } }, t, h('small', null, fa(base.filter(fn).length))))),
    list.length ? h('div', { class: 'ld-rows' }, list.map((l) => h('button', { type: 'button', class: 'ld-row card', onclick: () => ldDrawer(l.id) },
      h('span', { class: 'ld-av' }, ldIni(l)),
      h('span', { class: 'ld-row-m' }, h('b', null, ldName(l), l.urgent ? h('span', { class: 'ld-dot' }) : null), h('span', { class: 'muted' }, LP.wantLine(l.want) || (l.own && l.own.model ? `ماشین خودش: ${l.own.model}` : '') || (l.request || '').slice(0, 70))),
      h('span', { class: 'ld-row-s' }, L.isQueued(l) && (ldMatchOf(l) || {}).insufficient ? ldChip('بودجه ناکافی', 'warn') : null, L.isQueued(l) && (ldMatchOf(l) || {}).noActive ? ldChip('آگهی فعال نداریم') : null, l.matches && l.matches.tokens && l.matches.tokens.length ? ldChip(`${fa(l.matches.tokens.length)} آگهی جور`, 'done') : null, ldChip(L.TYPES[l.type] || 'خریدار', `t-${l.type || 'buyer'}`), stage(l), nxt(l)))))
      : h('div', { class: 'empty' }, icon('user'), h('b', null, 'لیدی اینجا نیست'), LD.data.leads.length ? '' : 'از «ورود از اکسل» یا «لید تازه» شروع کن.'),
    total > list.length ? h('button', { class: 'btn ld-more', type: 'button', onclick: () => { LD.limit += 80; ldDrawBody(); } }, `${fa(total - list.length)} لید دیگر`) : null);
}

// ---------- partners (no call queue) ----------
function ldPartners() {
  const list = LD.data.leads.filter((l) => l.type === 'partner').sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!list.length) return h('div', { class: 'empty' }, icon('store'), h('b', null, 'هنوز همکاری ثبت نشده'), 'نمایشگاه‌ها و کسانی که برای همکاری پیام می‌دهند اینجا جدا می‌آیند و در صف تماس نیستند.');
  return h('div', { class: 'ld-rows' }, list.map((l) => {
    const last = (l.notes || []).slice().sort((a, b) => b.t - a.t)[0];
    return h('button', { type: 'button', class: 'ld-row card', onclick: () => ldDrawer(l.id) }, h('span', { class: 'ld-av' }, ldIni(l)),
      h('span', { class: 'ld-row-m' }, h('b', null, ldName(l)), h('span', { class: 'muted' }, (last && last.text) || l.request || '')),
      h('span', { class: 'ld-row-s' }, h('span', { class: 'muted num', dir: 'ltr' }, l.phone || '')));
  }));
}

// ---------- new lead ----------
function ldNewDialog() {
  const err = h('div', { class: 'form-error', role: 'alert' });
  const name = h('input', { autocomplete: 'off' });
  const phone = h('input', { dir: 'ltr', inputmode: 'tel', autocomplete: 'off' });
  const type = h('select', null, h('option', { value: '' }, 'از روی متن'), Object.entries(L.TYPES).map(([k, t]) => h('option', { value: k }, t)));
  const source = h('input', { list: 'ldSources2', value: 'دستی' });
  const req = h('textarea', { rows: 4, placeholder: 'هرچه گفته: مدل، بودجه، سال، کارکرد، شهر…' });
  const dupLine = h('div', { class: 'ld-dupline' });
  phone.addEventListener('input', () => {
    const k = L.phoneKey(phone.value);
    const dup = k && LD.data.leads.find((l) => L.phoneKey(l.phone) === k);
    dupLine.replaceChildren(dup ? h('span', null, icon('alert', 'sm'), `این شماره قبلاً برای «${ldName(dup)}» ثبت شده. `, h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { closeOverlay(); ldDrawer(dup.id); } }, 'باز کردن همان لید')) : '');
  });
  const save = async () => {
    err.textContent = '';
    const k = L.phoneKey(phone.value);
    if (!name.value.trim() && !phone.value.trim()) { err.textContent = 'نام یا شماره را بنویس.'; return; }
    if (phone.value.trim() && !k && err.dataset.np !== phone.value) { err.dataset.np = phone.value; err.textContent = '⚠ این شمارهٔ موبایل درست به نظر نمی‌رسد. اگر درست است، دوباره «ثبت» را بزن.'; return; }
    const text = req.value.trim();
    const set = text ? ldFieldsOf(text, ldNow()) : { type: 'buyer', parsed: true, incomplete: ['مدل یا بودجه‌ای نگفته'] };
    if (type.value) set.type = type.value;
    Object.assign(set, { name: name.value.trim() || set.name || '', phone: k || phone.value.trim(), source: source.value.trim() || 'دستی', request: text });
    delete set.urgent;
    try {
      const r = await api('/api/leads', { method: 'POST', body: { set, notes: text ? [{ id: L.noteId(), kind: 'info', text }] : [] } });
      LD.data.leads.unshift(r.lead);
      closeOverlay();
      toast(`لید «${ldName(r.lead)}» ثبت شد`);
      ldPlans(); ldBadge(); ldDraw();
      ldDrawer(r.lead.id);
    } catch (e) {
      err.replaceChildren(e.message, e.body && e.body.dup ? h('button', { type: 'button', class: 'btn ghost sm', onclick: () => { closeOverlay(); ldDrawer(e.body.dup.id); } }, 'باز کردن همان لید') : '');
    }
  };
  const f = (label, el) => h('label', { class: 'field' }, h('span', null, label), el);
  const scrim = h('div', { class: 'scrim', onclick: closeOverlay });
  const box = h('div', { class: 'dialog ld-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'لید تازه' },
    h('h2', null, 'لید تازه'),
    h('div', { class: 'ld-eg' }, f('نام', name), f('شماره', phone), f('نوع', type), f('منبع', h('span', null, source, h('datalist', { id: 'ldSources2' }, SOURCES.map((s) => h('option', { value: s })))))),
    dupLine,
    f('درخواست', req),
    h('p', { class: 'muted ld-help' }, 'مشخصات خرید از همین متن خوانده می‌شود؛ هرچه مطمئن نباشد خالی می‌ماند و بعداً در «ویرایش» کاملش می‌کنی.'),
    err,
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeOverlay }, 'انصراف'), h('button', { class: 'btn primary', type: 'button', onclick: save }, 'ثبت')));
  openOverlay([scrim, box], null, { kind: 'dialog' });
  name.focus();
}

// ---------- import from Excel ----------
/** A row of the file → what the host needs (the same rule as the tests: src/leadparse.js importRow). */
const ldRowOf = (r, source) => LP.importRow(r, source);
function ldImportDialog() {
  const file = h('input', { type: 'file', accept: '.xlsx' });
  const source = h('input', { list: 'ldSources3', value: 'اینستاگرام کارگزین' });
  const info = h('div', { class: 'ld-imp-info' });
  const srcs = ((LD.data && LD.data.sources) || []).filter((s) => s.active);
  const extSrc = srcs.length ? h('select', null, h('option', { value: '' }, '— ندارد —'), srcs.map((s) => h('option', { value: s.name }, s.name))) : null;
  const err = h('div', { class: 'form-error', role: 'alert' });
  const go = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'وارد کن');
  let rows = null;
  file.addEventListener('change', async () => {
    err.textContent = ''; info.textContent = ''; go.disabled = true; rows = null;
    const f = file.files && file.files[0];
    if (!f) return;
    try {
      const objs = globalThis.NojaXlsx.rowsToObjects(await globalThis.NojaXlsx.readXlsx(new Uint8Array(await f.arrayBuffer())));
      if (!objs.length || !('phone_number' in objs[0] || 'phone' in objs[0])) throw new Error('ستون phone_number در این فایل نیست.');
      rows = objs;
      const phones = objs.map((o) => L.phoneKey(o.phone_number || o.phone)).filter(Boolean);
      const twice = phones.length - new Set(phones).size;
      const known = new Set(LD.data.leads.map((l) => L.phoneKey(l.phone)).filter(Boolean));
      info.replaceChildren(h('b', null, `${fa(objs.length)} ردیف`), ` · ${fa(new Set(phones).size)} شمارهٔ جدا`,
        twice ? ` · ${fa(twice)} پیام دوبارهٔ یک شماره (در همان لید ادغام می‌شود)` : '',
        ` · ${fa(phones.filter((p) => known.has(p)).length)} شماره از قبل هست`);
      go.disabled = false;
    } catch (e) { err.textContent = e.message; }
  });
  go.addEventListener('click', async () => {
    if (!rows) return;
    go.disabled = true;
    go.textContent = 'در حال ورود…';
    try {
      const body = { file: (file.files[0] && file.files[0].name) || '', rows: rows.map((r) => { const o = ldRowOf(r, source.value.trim() || 'اینستاگرام کارگزین'); const sn = String(r.lead_source || (extSrc && extSrc.value) || '').trim(); return sn ? { ...o, sourceName: sn } : o; }) };
      const r = await api('/api/leads/import', { method: 'POST', body });
      closeOverlay();
      toast(`${fa(r.created)} لید تازه · ${fa(r.merged)} ادغام · ${fa(r.same)} تکراری بود · ${fa(r.uncalled || 0)} بی‌تماس`);
      await ldLoad();
      LD.tab = 'all'; LD.filter = 'open';
      ldDraw();
    } catch (e) { err.textContent = e.message; go.disabled = false; go.textContent = 'وارد کن'; }
  });
  const scrim = h('div', { class: 'scrim', onclick: closeOverlay });
  const box = h('div', { class: 'dialog ld-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'ورود لید از اکسل' },
    h('h2', null, 'ورود لید از اکسل'),
    h('p', { class: 'muted ld-help' }, 'فایل خروجی پیام‌ها (ستون‌های full_name، username، phone_number، comment، id، contact_id و created_at). زمان ثبت هر لید همان created_at فایل است. اگر همین فایل را دوباره وارد کنی، چیزی تکراری نمی‌شود.'),
    h('div', { class: 'field' }, h('span', null, 'فایل'), dsFilePick(file)),
    h('label', { class: 'field' }, h('span', null, 'منبع لیدها'), h('span', null, source, h('datalist', { id: 'ldSources3' }, SOURCES.map((s) => h('option', { value: s }))))),
    extSrc ? h('label', { class: 'field' }, h('span', null, 'منبع خارجی (درصدی)'), extSrc, h('span', { class: 'help' }, 'یا ستونی به نام lead_source در فایل؛ فقط نام‌هایی که در تنظیمات هستند کار می‌کنند.')) : null,
    info, err,
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeOverlay }, 'انصراف'), go));
  openOverlay([scrim, box], null, { kind: 'dialog' });
}

// ---------- settings: SMS to leads, machine-intake keys ----------
async function ldSettings(body) {
  if (!body) return;
  if (ldRO()) { body.replaceChildren(h('div', { class: 'empty' }, icon('alert'), h('b', null, 'آفلاین'), 'تنظیمات لید روی پنل آنلاین است.')); return; }
  body.replaceChildren(h('div', { class: 'skeleton' }));
  let st;
  try { st = await api('/api/leads/settings'); } catch (e) { if (!body.isConnected) return; body.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
  const s = st.sms;
  const en = h('input', { type: 'checkbox', checked: s.enabled || null });
  const text = h('textarea', { rows: 3, maxlength: 400, value: s.text });
  const tpl = h('input', { dir: 'ltr', inputmode: 'numeric', value: s.templateId || '', placeholder: 'مثلاً 123456' });
  const param = h('input', { dir: 'ltr', value: s.param || 'NAME' });
  const cap = h('input', { dir: 'ltr', inputmode: 'numeric', value: s.dailyCap });
  const f = (label, el, help) => h('label', { class: 'field' }, h('span', null, label), el, help ? h('span', { class: 'help' }, help) : null);
  const smsCard = h('section', { class: 'card' },
    h('h2', { class: 'card-h' }, 'پیامک «تماس گرفتیم» به خود لید'),
    h('p', { class: 'muted' }, 'بعد از تلاش دوم و چهارمِ «جواب نداد» خودکار از پنل آنلاین می‌رود؛ هر تلاش فقط یک بار، با سقف روزانه و نه در ساعت سکوت شبانه. کلید و خط sms.ir همان «یادآوری روی گوشی» است.',
      s.ready ? '' : h('b', { class: 'ld-warn' }, ' کلید sms.ir هنوز در تنظیمات «یادآوری روی گوشی» نیست.')),
    h('label', { class: 'check' }, en, 'روشن'),
    f('متن آزاد', text, '{name} جای نام لید می‌نشیند.'),
    h('div', { class: 'ld-eg' },
      f('شناسهٔ پترن (templateId)', tpl, 'اگر پر باشد، پیامک با پترن می‌رود نه متن آزاد.'),
      f('نام متغیر پترن', param, 'نام لید در این متغیر گذاشته می‌شود.'),
      f('سقف روزانه', cap, `امروز ${fa(s.today || 0)} پیامک رفته.`)),
    h('div', { class: 'notice' }, icon('alert', 'sm'), h('span', null, 'متن آزاد از خط تبلیغاتی به شماره‌هایی که در «لیست سیاه» مخابرات‌اند نمی‌رسد. برای اینکه به همه برسد، در پنل sms.ir یک پترن با متغیر نام بساز، بعد از تأیید، شناسه‌اش را اینجا بگذار.')),
    h('div', { class: 'card-actions' }, h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
      try { await api('/api/leads/settings', { method: 'POST', body: { enabled: en.checked, text: text.value, templateId: tpl.value, param: param.value, dailyCap: Number(L.en(cap.value)) || 0 } }); toast('ذخیره شد'); } catch (e) { toast(e.message, 'err'); }
    } }, 'ذخیره')));

  let base = '';
  try { base = App.host ? new URL('api/', location.href).href : `${(await api('/api/cloud')).url || ''}api/`; } catch (_) { base = ''; }
  const keysBox = h('div', { class: 'ld-keys' });
  const drawKeys = (keys, fresh) => keysBox.replaceChildren(
    keys.length ? h('div', { class: 'ld-rows' }, keys.map((k) => h('div', { class: 'ld-key' },
      h('b', null, k.name), h('span', { class: 'muted num', dir: 'ltr' }, `li_…${k.tail}`),
      h('span', { class: 'muted' }, k.lastAt ? `آخرین لید ${agoFa(k.lastAt)} · ${fa(k.count)} لید` : 'هنوز لیدی نفرستاده'),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { if (!confirm(`کلید «${k.name}» باطل شود؟ سیستمی که با آن لید می‌فرستد دیگر نمی‌تواند.`)) return; const r = await api(`/api/leads/keys/${k.id}`, { method: 'DELETE' }); drawKeys(r.keys); } }, icon('trash', 'sm'), 'باطل')))) : h('p', { class: 'muted' }, 'هنوز کلیدی ساخته نشده؛ تا کلیدی نباشد این در بسته است.'),
    fresh ? h('div', { class: 'notice ld-fresh' }, h('div', null, h('b', null, `کلید «${fresh.name}» — فقط همین یک بار دیده می‌شود:`),
      h('pre', { dir: 'ltr' }, fresh.key),
      h('pre', { dir: 'ltr' }, `POST ${base}lead-intake\nX-Intake-Key: ${fresh.key}\nContent-Type: application/json\n\n{"phone":"0912…","name":"","username":"","comment":"…","external_id":"…","contact_id":"…"}`),
      h('button', { class: 'btn sm', type: 'button', onclick: () => navigator.clipboard && navigator.clipboard.writeText(fresh.key).then(() => toast('کپی شد')) }, 'کپی کلید'))) : null);
  drawKeys(st.keys);
  const kname = h('input', { value: 'اینستاگرام کارگزین' });
  const keysCard = h('section', { class: 'card' },
    h('h2', { class: 'card-h' }, 'ورود خودکار لید (برای ربات پیام‌ها)'),
    h('p', { class: 'muted' }, 'هر کلید یک نام منبع دارد که روی لیدهایش ثبت می‌شود. پیام دوبارهٔ همان شماره (یا همان contact_id) لید تازه نمی‌سازد؛ به یادداشت‌ها اضافه می‌شود و لید «فوری» می‌شود.'),
    keysBox,
    h('div', { class: 'ld-eg' }, f('نام منبع کلید تازه', kname),
      h('div', { class: 'field' }, h('span', null, ' '), h('button', { class: 'btn sm', type: 'button', onclick: async () => {
        try { const r = await api('/api/leads/keys', { method: 'POST', body: { name: kname.value } }); const all = await api('/api/leads/settings'); drawKeys(all.keys, r); } catch (e) { toast(e.message, 'err'); }
      } }, icon('plus', 'sm'), 'ساخت کلید'))));
  const wk = st.work || L.WORK_DEFAULT;
  const DAYS = [[6, 'شنبه'], [0, 'یکشنبه'], [1, 'دوشنبه'], [2, 'سه‌شنبه'], [3, 'چهارشنبه'], [4, 'پنجشنبه'], [5, 'جمعه']];
  const dayBoxes = DAYS.map(([d, t]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-d': d, checked: wk.days.includes(d) || null }), t));
  const wFrom = h('input', { dir: 'ltr', inputmode: 'numeric', value: wk.from });
  const wTo = h('input', { dir: 'ltr', inputmode: 'numeric', value: wk.to });
  const workCard = h('section', { class: 'card' },
    h('h2', { class: 'card-h' }, 'ساعت کاری'),
    h('p', { class: 'muted' }, `اگر لیدی که دستی یا خودکار ثبت شده ${fa(L.ALERT_HOURS)} ساعت کاری بی‌تماس بماند، یک پیام به گوشی می‌رود (همان «یادآوری روی گوشی»).`),
    h('div', { class: 'chips ld-days' }, dayBoxes),
    h('div', { class: 'ld-eg' }, f('از ساعت', wFrom), f('تا ساعت', wTo)),
    h('div', { class: 'card-actions' }, h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
      const days = dayBoxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => Number(i.dataset.d));
      try { const r = await api('/api/leads/settings', { method: 'POST', body: { work: { days, from: Number(L.en(wFrom.value)), to: Number(L.en(wTo.value)) } } }); LD.data.work = r.work; toast('ذخیره شد'); } catch (e) { toast(e.message, 'err'); }
    } }, 'ذخیره')));
  body.replaceChildren(h('div', { class: 'ld-settings' }, smsCard, keysCard, await ldVardastCard(base), ldWeightsCard(st.weights), workCard, ldChineseCard(st.chinese)));
}

/** Share of the automatic leads (machine intake and imports) per user, and the owner's «redistribute open leads». */
function ldWeightsCard(wt) {
  const users = (wt && wt.users) || [];
  const f = (label, el) => h('label', { class: 'field' }, h('span', null, label), el);
  const inputs = users.map((u) => h('input', { dir: 'ltr', inputmode: 'numeric', 'data-id': u.id, value: String(u.percent || 0), class: 'w-sm' }));
  const sum = h('strong', null, '');
  const read = () => Object.fromEntries(inputs.map((i) => [i.dataset.id, Math.max(0, Math.min(100, Number(L.en(i.value)) || 0))]));
  const upd = () => { const s = Object.values(read()).reduce((a, b) => a + b, 0); sum.textContent = `جمع: ${L.fa(s)}٪`; };
  inputs.forEach((i) => i.addEventListener('input', upd));
  upd();
  const info = h('div', { class: 'muted' }, '');
  const card = h('section', { class: 'card' },
    h('h2', { class: 'card-h' }, 'سهم هر کاربر از لیدهای خودکار'),
    h('p', { class: 'muted' }, 'لیدهای تازهٔ ورودی ماشینی و درون‌ریزی‌شده به نسبت این درصدها بین کاربران پخش می‌شود (۰ = بیرون از توزیع). لیدهای دستی پیش سازنده‌شان می‌مانند. اگر همهٔ وزن‌ها صفر باشد، لید پیش مالک می‌ماند.'),
    ...users.map((u, i) => f(`${u.name} (${u.username})`, inputs[i])),
    h('div', { class: 'ld-eg' }, sum),
    h('div', { class: 'card-actions' },
      h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
        try { const r = await api('/api/leads/settings', { method: 'POST', body: { weights: read() } }); toast('ذخیره شد'); inputs.forEach((i) => { const u = r.weights.users.find((x) => x.id === i.dataset.id); if (u) i.value = String(u.percent || 0); }); upd(); } catch (e) { toast(e.message, 'err'); }
      } }, 'ذخیره'),
      h('button', { class: 'btn sm', type: 'button', onclick: async () => {
        try {
          const p = await api('/api/leads/redistribute', { method: 'POST', body: {} });
          if (!p.count) { info.textContent = 'لید بازی پیش مالک نیست که توزیع شود.'; return; }
          const lines = p.split.map((s) => `${s.name}: ${L.fa(s.n)}`).join('، ');
          info.textContent = `${L.fa(p.count)} لید باز پیش مالک است → ${lines}`;
          if (!confirm(`${L.fa(p.count)} لید باز از مالک گرفته و این‌طور پخش شود؟\n${lines}\n(لیدهای بسته و لیدهای دیگران دست نمی‌خورد.)`)) return;
          const r = await api('/api/leads/redistribute', { method: 'POST', body: { confirm: true } });
          info.textContent = `${L.fa(r.done)} لید توزیع شد.`; toast('توزیع شد');
          if (LD.data) LD.data.seq = 0;
        } catch (e) { toast(e.message, 'err'); }
      } }, 'توزیع لیدهای باز')),
    info);
  return card;
}

/** The Chinese makes of «بدون چینی» in use here (null: the default list); matches are worked out again. */
function ldUseChinese(list) {
  const before = globalThis.NojaLeadMatch.chineseMakes().join('|');
  globalThis.NojaLeadMatch.setChineseMakes(list || null);
  if (globalThis.NojaLeadMatch.chineseMakes().join('|') !== before) ldMatchMemo.clear();
}

/**
 * «برندهای چینی»: the makes «بدون چینی» leaves out. The default list (src/leadmatch.js) until it is
 * changed here; a make can be added from Divar's catalog or taken out. The bot gets the same list.
 */
function ldChineseCard(saved) {
  const M = globalThis.NojaLeadMatch;
  let list = (saved && saved.length ? saved : M.CHINESE_MAKES).slice();
  const chips = h('div', { class: 'chips ld-cn' });
  const err = h('div', { class: 'form-error', role: 'alert' });
  const draw = () => chips.replaceChildren(...list.map((m) => h('span', { class: 'tag' }, m,
    h('button', { type: 'button', class: 'btn ghost icon-only', 'aria-label': `برداشتن ${m}`, onclick: () => { list = list.filter((x) => x !== m); draw(); } }, icon('x', 'sm')))));
  draw();
  const add = h('input', { list: 'ldMakes', placeholder: 'نام برند از کاتالوگ دیوار' });
  const opts = h('datalist', { id: 'ldMakes' });
  // the makes of Divar's catalog, for the list to pick from
  loadCatalog().then((brands) => opts.replaceChildren(...(brands || []).map((b) => h('option', { value: P.normalizeText(String(b.fa || '').replace(/\s*\(.*\)\s*/, '')) })))).catch(() => {});
  const save = async (next) => {
    try {
      const r = await api('/api/leads/settings', { method: 'POST', body: { chinese: next } });
      ldUseChinese(r.chinese);
      list = (r.chinese && r.chinese.length ? r.chinese : M.CHINESE_MAKES).slice();
      draw();
      toast(next ? 'فهرست برندهای چینی ذخیره شد' : 'فهرست پیش‌فرض برگشت');
    } catch (e) { toast(e.message, 'err'); }
  };
  return h('section', { class: 'card' },
    h('h2', { class: 'card-h' }, 'برندهای چینی («بدون چینی»)'),
    h('p', { class: 'muted' }, `مشتری‌ای که «بدون چینی» خواسته، آگهی این برندها را نمی‌بیند. هم ساخت چین است و هم برندهای ایرانی با پایهٔ چینی. ربات هم همین فهرست را به کار می‌برد. ${saved && saved.length ? 'این فهرست تغییر داده شده است.' : 'این فهرست پیش‌فرض است.'}`),
    chips,
    h('div', { class: 'ld-eg' }, h('label', { class: 'field' }, h('span', null, 'افزودن برند'), add, opts),
      h('div', { class: 'field' }, h('span', null, ' '), h('button', { class: 'btn sm', type: 'button', onclick: () => {
        err.textContent = '';
        const m = P.normalizeText(add.value).trim();
        if (!m) return;
        if (!M.inCatalog(m)) { err.textContent = `«${add.value}» در کاتالوگ مدل‌های دیوار نیست.`; return; }
        if (!list.includes(m)) list.push(m);
        add.value = '';
        draw();
      } }, icon('plus', 'sm'), 'افزودن'))),
    err,
    h('p', { class: 'muted ld-help' }, `مطمئن نیستیم و فعلاً بیرون‌اند: ${M.CHINESE_UNSURE.join('، ')}.`),
    h('div', { class: 'card-actions' },
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { if (confirm('فهرست برندهای چینی به پیش‌فرض برگردد؟')) save(null); } }, 'بازگشت به پیش‌فرض'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => save(list) }, 'ذخیره')));
}

// the menu counter: the leads due today, also when another page is open
// (online panel only: the PC panel never asks for leads)
setInterval(() => { if (App.host && !document.hidden && location.hash.split('?')[0] !== '#/leads') ldLoad().catch(() => {}); }, 120000);
setTimeout(() => { if (App.host) ldLoad().catch(() => {}); }, 3000);

/** «اتصال وردست»: the webhook secret is write-only; the card shows only set / not set, the last event and the address to give Vardast. Needs settings.manage (hidden without it). */
async function ldVardastCard(base) {
  let st;
  try { st = await api('/api/vardast/settings'); } catch (_) { return null; }
  const url = `${base}vardast-webhook`;
  const secret = h('input', { type: 'password', dir: 'ltr', autocomplete: 'off', placeholder: st.configured ? 'برای عوض‌کردن، کلید تازه را بنویس' : 'کلید امضای وردست' });
  const state = h('b', null, st.configured ? 'تنظیم شده' : 'تنظیم نشده');
  const last = h('span', { class: 'muted' }, st.lastAt ? `آخرین رویداد ${agoFa(st.lastAt)} · ${st.lastType} · ${st.lastResult}` : 'هنوز رویدادی نرسیده');
  return h('section', { class: 'card' },
    h('h2', { class: 'card-h' }, 'اتصال وردست'),
    h('p', { class: 'muted' }, 'لید و سفارش اینستاگرام از وردست اینجا می‌آید. شمارهٔ تکراری لید تازه نمی‌سازد و یادداشت می‌شود. کلید فقط نوشته می‌شود و دوباره نشان داده نمی‌شود.'),
    h('div', null, 'وضعیت: ', state), last,
    h('pre', { dir: 'ltr' }, url),
    h('label', { class: 'field' }, h('span', null, 'کلید امضا (secret)'), secret),
    h('div', { class: 'card-actions' },
      h('button', { class: 'btn sm', type: 'button', onclick: () => navigator.clipboard && navigator.clipboard.writeText(url).then(() => toast('نشانی کپی شد')) }, 'کپی نشانی'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
        try { await api('/api/vardast/settings', { method: 'POST', body: { secret: secret.value } }); secret.value = ''; state.textContent = 'تنظیم شده'; toast('ذخیره شد'); } catch (e) { toast(e.message, 'err'); }
      } }, 'ذخیره')));
}
