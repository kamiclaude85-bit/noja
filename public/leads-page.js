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
  view: null, timer: null, busy: false, parsing: false,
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
function ldBadge() {
  const n = L.queue(LD.data.leads, LD.plans, ldNow()).due.length;
  for (const b of $$('[data-badge="leads"]')) { b.hidden = !n; b.textContent = fa(n); }
}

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
  try {
    for (const l of LD.data.leads.filter((x) => !x.parsed).slice(0, 20)) {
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
  ldDraw();
}

// ---------- page ----------
async function renderLeads(view, params) {
  LD.view = view;
  const t = params && params.get('tab');
  if (t && ['today', 'all', 'partners', 'settings'].includes(t)) LD.tab = t;
  if (params && params.get('id')) LD.cur = params.get('id');
  if (!LD.loaded) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'list' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))));
  await ldLoad();
  ldDraw();
  clearInterval(LD.timer);
  // the queue changes with the clock and with other people's work: look again every 30 s
  LD.timer = setInterval(async () => {
    if (!document.body.contains(view) || location.hash.split('?')[0] !== '#/leads') { clearInterval(LD.timer); return; }
    if (document.hidden) return;
    await ldLoad();
    ldDraw();
  }, 30000);
}

/** Draw again, unless someone is typing in the page (their text must not be lost). */
function ldDraw() {
  const view = LD.view;
  if (!view || !document.body.contains(view)) return;
  const ae = document.activeElement;
  if (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName) && (view.contains(ae) || (overlay && overlay.nodes.some((n) => n.contains(ae))))) return;
  ldPlans();
  const { due, wait } = L.queue(LD.data.leads, LD.plans, ldNow());
  const partners = LD.data.leads.filter((l) => l.type === 'partner').length;
  const tab = (k, label, n) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(LD.tab === k), onclick: () => { LD.tab = k; ldDraw(); } }, label, n != null ? h('small', { class: 'num' }, fa(n)) : null);
  const ro = ldRO();
  const head = h('div', { class: 'ld-head' },
    h('div', { class: 'stage-tabs ld-tabs', role: 'tablist' }, tab('today', 'امروز', due.length), tab('all', 'همهٔ لیدها', LD.data.leads.filter((l) => l.type !== 'partner').length), tab('partners', 'همکارها', partners), tab('settings', 'تنظیمات')),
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
      [o.model, o.year ? `مدل ${L.fa(o.year)}` : '', o.km ? `${L.fa(Math.round(o.km / 1000))} هزار کیلومتر` : '', o.body].filter(Boolean).join(' · ') || '—'));
  }
  if (l.incomplete && l.incomplete.length) rows.push(h('div', { class: 'ld-inc' }, icon('alert', 'sm'), h('span', null, h('b', null, 'نیازسنجی ناقص: '), l.incomplete.join('، '))));
  return rows;
}
function ldStepper(l, sell) {
  const path = L.stagesOf(l.type, sell);
  const cur = sell ? l.sellStage || 'new' : l.stage || 'new';
  const ci = path.findIndex((s) => s[0] === cur);
  const ro = ldRO() || !L.isOpen(l);
  return h('div', { class: 'ld-stp' }, sell ? h('span', { class: 'ld-stp-l' }, 'فروش ماشین خودش') : (l.type === 'trade' ? h('span', { class: 'ld-stp-l' }, 'خرید') : null),
    path.map(([k, label], i) => h('button', { type: 'button', class: `${i <= ci ? 'on' : ''}${i === ci ? ' cur' : ''}`, disabled: ro, title: `بردن به «${label}»`,
      onclick: async () => { const { patch, msg } = L.act(l, 'stage', { stage: k, sell }, ldNow()); if (await ldSend(l, patch, msg)) ldRefreshCard(l.id); } }, h('i'), label)));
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

  const cells = [
    ['منبع', l.source || '—'],
    ['ثبت', created ? `${L.ago(created, now)} · ${L.jd(created)}` : '—'],
    ['اینستاگرام', l.instagram || '—'],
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
        ro ? null : h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { LD.edit[l.id] = !LD.edit[l.id]; ldRefreshCard(l.id); } }, LD.edit[l.id] ? 'بستن ویرایش' : 'ویرایش'),
        tel ? h('a', { class: 'btn primary sm ld-call', href: `tel:${tel}` }, icon('phone', 'sm'), 'تماس') : null)),
    h('div', { class: 'ld-chips' }, chips, pl ? h('span', { class: `ld-why k-${pl.spread ? 'spread' : pl.kind}` }, ldWhy(pl)) : null),
    LD.edit[l.id] && !ro ? ldEditForm(l) : null,
    h('div', { class: 'ld-need' }, ldWantBlock(l)),
    l.request ? h('blockquote', { class: 'ld-req' }, l.request) : null,
    h('div', { class: 'ld-facts' }, cells.map(([k, v]) => h('div', null, h('span', null, k), h('b', null, v)))),
    l.type !== 'partner' && open ? ldStepper(l, false) : null,
    l.type === 'trade' && open ? ldStepper(l, true) : null,
    cad,
    h('div', { class: 'ld-cols' },
      h('div', null, h('h3', { class: 'd-h' }, 'یادداشت‌ها و تماس‌ها'), tl),
      !ro ? ldCompose(l, open) : null));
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
      f('اینستاگرام', inp('instagram', l.instagram, { dir: 'ltr' })), f('شهر', inp('city', l.city)),
      f('منبع', h('span', null, inp('source', l.source, { list: 'ldSources' }), h('datalist', { id: 'ldSources' }, SOURCES.map((s) => h('option', { value: s })))))),
    h('div', { class: 'chips' }, chk('urgent', l.urgent, 'فوری'), chk('smsOnly', l.smsOnly, 'فقط پیامک')),
    h('h3', { class: 'd-h' }, 'ماشینی که می‌خواهد'),
    h('div', { class: 'ld-eg' },
      f('مدل‌ها (با ویرگول)', inp('w.models', (w.models || []).map((m) => m.label).join('، ')), 'wide'),
      f('بودجه از (میلیون)', inp('w.priceMin', mil(w.priceMin), { inputmode: 'numeric' })), f('بودجه تا (میلیون)', inp('w.priceMax', mil(w.priceMax), { inputmode: 'numeric' })),
      f('سال از', inp('w.yearMin', w.yearMin, { inputmode: 'numeric' })), f('سال تا', inp('w.yearMax', w.yearMax, { inputmode: 'numeric' })),
      f('کارکرد تا (هزار کیلومتر)', inp('w.kmMax', w.kmMax ? Math.round(w.kmMax / 1000) : '', { inputmode: 'numeric' })),
      f('گیربکس', sel('w.gearbox', w.gearbox, [['', 'فرقی ندارد'], ['دنده‌ای', 'دنده‌ای'], ['اتوماتیک', 'اتوماتیک']])),
      f('رنگ', inp('w.colors', (w.colors || []).join('، '))), f('بدنه', inp('w.body', (w.body || []).join('، '), { placeholder: 'سدان، شاسی‌بلند…' })),
      f('ساخت', sel('w.origin', (w.origin || [])[0] || '', [['', 'فرقی ندارد'], ['iranian', 'ایرانی'], ['assembled', 'مونتاژ'], ['imported', 'وارداتی']])),
      f('شرط بدنه', sel('w.bodyCond', w.bodyCond, [['', '—'], ...Object.entries(BODY_COND)])),
      f('شهر بازدید', inp('w.visitCity', w.visitCity)),
      f('نمی‌خواهد (مدل‌ها)', inp('w.exclude', (w.exclude || []).map((m) => m.label).join('، ')))),
    h('div', { class: 'chips' }, chk('w.noChinese', w.noChinese, 'بدون چینی'), chk('w.installment', w.installment, 'قسطی')),
    l.type === 'seller' || l.type === 'trade' ? [h('h3', { class: 'd-h' }, 'ماشین خودش'),
      h('div', { class: 'ld-eg' }, f('مدل', inp('o.model', o.model)), f('سال', inp('o.year', o.year, { inputmode: 'numeric' })),
        f('کارکرد (هزار)', inp('o.km', o.km ? Math.round(o.km / 1000) : '', { inputmode: 'numeric' })), f('وضعیت بدنه', inp('o.body', o.body)))] : null,
    f('متن درخواست اصلی', h('textarea', { 'data-k': 'request', rows: 3, value: l.request || '' }), 'wide'),
    h('div', { class: 'ld-edit-a' },
      h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => {
        const set = ldFieldsOf(l.request, l.createdAt);
        delete set.urgent; delete set.nextCall; delete set.nextLabel;
        if (await ldSend(l, { set, unset: [], notes: [{ id: L.noteId(), t: ldNow(), kind: 'event', text: 'مشخصات دوباره از متن خوانده شد' }] }, 'از متن دوباره خوانده شد')) ldRefreshCard(l.id);
      } }, icon('refresh', 'sm'), 'بازخوانی از متن'),
      h('button', { class: 'btn ghost sm ld-del', type: 'button', onclick: async () => {
        if (!confirm(`لید «${ldName(l)}» برای همیشه حذف شود؟`)) return;
        try { await api(`/api/leads/${l.id}`, { method: 'DELETE' }); LD.data.leads = LD.data.leads.filter((x) => x.id !== l.id); toast('لید حذف شد'); closeOverlay(); ldDraw(); } catch (e) { toast(e.message, 'err'); }
      } }, icon('trash', 'sm'), 'حذف'),
      h('span', { style: 'flex:1' }),
      h('button', { class: 'btn primary sm', type: 'button', onclick: () => ldSaveEdit(l, form) }, 'ذخیره')));
  return form;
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
  for (const k of ['type', 'name', 'phone', 'instagram', 'city', 'source', 'request']) set[k] = String(v(k) || '').trim();
  set.urgent = !!v('urgent');
  set.smsOnly = !!v('smsOnly');
  if (!set.urgent) set.urgentWhy = '';
  const mil = (k) => { const n = ldNum(v(k)); return n == null ? null : n * 1e6; };
  const want = {
    ...(l.want || {}),
    models: ldModels(v('w.models')), exclude: ldModels(v('w.exclude')),
    priceMin: mil('w.priceMin'), priceMax: mil('w.priceMax'),
    yearMin: ldNum(v('w.yearMin')) ? P.normalizeYear(ldNum(v('w.yearMin'))) : null, yearMax: ldNum(v('w.yearMax')) ? P.normalizeYear(ldNum(v('w.yearMax'))) : null,
    kmMax: ldNum(v('w.kmMax')) != null ? ldNum(v('w.kmMax')) * 1000 : null,
    gearbox: v('w.gearbox') || '', colors: ldList(v('w.colors')), body: ldList(v('w.body')), origin: v('w.origin') ? [v('w.origin')] : [],
    bodyCond: v('w.bodyCond') || '', visitCity: String(v('w.visitCity') || '').trim(), noChinese: !!v('w.noChinese'), installment: !!v('w.installment'),
  };
  set.want = want;
  if (form.querySelector('[data-k="o.model"]')) {
    const km = ldNum(v('o.km'));
    const om = String(v('o.model') || '').trim();
    set.own = { model: om, keys: ldModels(om)[0] ? ldModels(om)[0].keys : [], year: ldNum(v('o.year')) ? P.normalizeYear(ldNum(v('o.year'))) : null, km: km != null ? km * 1000 : null, body: String(v('o.body') || '').trim() };
  }
  // a person has looked at it: «ناقص» only for what is really still missing
  const inc = [];
  if (set.type === 'buyer' || set.type === 'trade') { if (!want.models.length && !want.priceMax) inc.push('مدل یا بودجه‌ای نگفته'); }
  if ((set.type === 'seller' || set.type === 'trade') && !(set.own && set.own.model)) inc.push('ماشین خودش معلوم نیست');
  set.incomplete = inc;
  const done = await ldSend(l, { set, unset: set.urgent ? [] : ['urgentWhy'], notes: [{ id: L.noteId(), t: ldNow(), kind: 'event', text: 'مشخصات ویرایش شد' }] }, 'ذخیره شد');
  if (done) { LD.edit[l.id] = false; ldRefreshCard(l.id); }
}

// ---------- all leads ----------
function ldAll() {
  const now = ldNow();
  const q = P.normalizeText(L.en(LD.q.trim()));
  const base = LD.data.leads.filter((l) => l.type !== 'partner');
  const F = {
    open: ['باز', (l) => L.isOpen(l)], buyer: ['خریدار', (l) => L.isOpen(l) && l.type === 'buyer'], seller: ['فروشنده', (l) => L.isOpen(l) && l.type === 'seller'],
    trade: ['معاوضه', (l) => L.isOpen(l) && l.type === 'trade'], inc: ['نیازسنجی ناقص', (l) => L.isOpen(l) && l.incomplete && l.incomplete.length],
    urgent: ['فوری', (l) => L.isOpen(l) && l.urgent], sms: ['فقط پیامک', (l) => L.isOpen(l) && l.smsOnly],
    deal: ['معامله شد', (l) => ['deal', 'sold'].includes(l.stage)], lost: ['منصرف', (l) => l.stage === 'lost'],
  };
  if (!F[LD.filter]) LD.filter = 'open';
  const hay = (l) => P.normalizeText(L.en(`${l.name || ''} ${l.phone || ''} ${L.phoneKey(l.phone)} ${l.instagram || ''} ${LP.wantLine(l.want)} ${(l.own && l.own.model) || ''}`));
  let list = q ? LD.data.leads.filter((l) => hay(l).includes(q)) : base.filter(F[LD.filter][1]);
  const key = (l) => { const pl = LD.plans.get(l.id); return pl ? pl.at : 1e15 - (l.createdAt || 0); };
  list.sort((a, b) => key(a) - key(b));
  const total = list.length;
  list = list.slice(0, LD.limit);
  const nxt = (l) => { const pl = LD.plans.get(l.id); if (!pl) return h('span', { class: 'muted' }, '—'); const w = pl.was || pl.at; const late = L.dayOf(w) < L.dayOf(now); return h('span', { class: `ld-nxc${late ? ' late' : ''}` }, late ? `عقب‌افتاده ${L.ago(w, now)}` : L.relDay(pl.day, now)); };
  const stage = (l) => ldChip(L.stageLabel(l), l.stage === 'lost' ? 'lost' : ['deal', 'sold'].includes(l.stage) ? 'done' : '');
  return h('div', null,
    h('div', { class: 'chips ld-filters' }, q ? h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': 'true' }, 'جستجو', h('small', null, fa(total)))
      : Object.entries(F).map(([k, [t, fn]]) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(k === LD.filter), onclick: () => { LD.filter = k; LD.limit = 80; ldDrawBody(); } }, t, h('small', null, fa(base.filter(fn).length))))),
    list.length ? h('div', { class: 'ld-rows' }, list.map((l) => h('button', { type: 'button', class: 'ld-row card', onclick: () => ldDrawer(l.id) },
      h('span', { class: 'ld-av' }, ldIni(l)),
      h('span', { class: 'ld-row-m' }, h('b', null, ldName(l), l.urgent ? h('span', { class: 'ld-dot' }) : null), h('span', { class: 'muted' }, LP.wantLine(l.want) || (l.own && l.own.model ? `ماشین خودش: ${l.own.model}` : '') || (l.request || '').slice(0, 70))),
      h('span', { class: 'ld-row-s' }, ldChip(L.TYPES[l.type] || 'خریدار', `t-${l.type || 'buyer'}`), stage(l), nxt(l)))))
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
      const body = { file: (file.files[0] && file.files[0].name) || '', rows: rows.map((r) => ldRowOf(r, source.value.trim() || 'اینستاگرام کارگزین')) };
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
    h('label', { class: 'field' }, h('span', null, 'فایل'), file),
    h('label', { class: 'field' }, h('span', null, 'منبع لیدها'), h('span', null, source, h('datalist', { id: 'ldSources3' }, SOURCES.map((s) => h('option', { value: s }))))),
    info, err,
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeOverlay }, 'انصراف'), go));
  openOverlay([scrim, box], null, { kind: 'dialog' });
}

// ---------- settings: SMS to leads, machine-intake keys ----------
async function ldSettings(body) {
  if (ldRO()) { body.replaceChildren(h('div', { class: 'empty' }, icon('alert'), h('b', null, 'آفلاین'), 'تنظیمات لید روی پنل آنلاین است.')); return; }
  body.replaceChildren(h('div', { class: 'skeleton' }));
  let st;
  try { st = await api('/api/leads/settings'); } catch (e) { body.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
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
  body.replaceChildren(h('div', { class: 'ld-settings' }, smsCard, keysCard));
}

// the menu counter: the leads due today, also when another page is open
setInterval(() => { if (!document.hidden && location.hash.split('?')[0] !== '#/leads') ldLoad().catch(() => {}); }, 120000);
setTimeout(() => ldLoad().catch(() => {}), 1500);
