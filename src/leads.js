/*
 * «پیگیری لید»: customers who want a service from us (buy, price/sell, trade, partners).
 * The rules of Noja's lead follow-up (assets/followup.js), brought over:
 *   every open lead always has a dated next step, and the program works it out from the data
 *   — nobody has to mark anything.
 *
 * Leads live on the host only (host/lib/leads.php). A change is sent as a patch
 * ({set, unset, notes, sms}), so two people writing at once never overwrite each other: the host
 * applies the patch to its newest copy and joins the notes by id. Times of notes and of creation
 * are the host's clock.
 *
 * Works in the browser (globalThis.NojaLeads) and in Node (module.exports).
 */
(function (root) {
  'use strict';

  const DAY = 864e5;
  const HOUR = 36e5;

  const TYPES = { buyer: 'خریدار', seller: 'فروشنده / قیمت‌گذاری', trade: 'معاوضه', partner: 'همکار' };
  // the buyer path (Cargozin is the buyer's agent): work starts only after a confirmed prepayment or a signed contract
  const BUY_STAGES = [['new', 'تازه'], ['feasibility', 'امکان‌سنجی'], ['await_pay', 'منتظر پیش‌پرداخت/قرارداد'], ['active', 'فعال'], ['visit', 'بازدید'],
    ['inspect', 'کارشناسی'], ['sale', 'مبایعه‌نامه'], ['transfer', 'انتقال سند و تحویل'], ['settled', 'تسویه شد']];
  const PAID_STAGES = ['active', 'visit', 'inspect', 'sale', 'transfer', 'settled']; // these need a payment or a contract
  const STAGE_MAP = { needs: 'feasibility', sent: 'active', deal: 'settled' }; // old keys, mapped on read; stored data is never rewritten in bulk
  const normStage = (st) => STAGE_MAP[st] || st;
  const SELL_STAGES = [['new', 'تازه'], ['priced', 'قیمت‌گذاری شد'], ['listed', 'فایل شد'], ['sold', 'فروخته شد']];
  const LOST = 'lost';
  // «تحویل پرونده»: the buyer paid and the lead was handed to a case (page «پرونده‌ها»). Closed; set only by the handoff button, never by a patch.
  const HANDED = 'handed';
  const DEAL_DONE = ['settled', 'deal', 'sold'];
  const SALE_PLUS = ['sale', 'transfer', ...DEAL_DONE]; // a lead that reached the deal: never hard-deleted
  const CLOSED = [...DEAL_DONE, LOST, HANDED];

  // «جواب نداد»: 6 tries in 7 days — the same day, 3 hours later the same day, then day 1, 2, 4 and 7
  // after the first unanswered call; then once a month. (Noja: 6 tries in 2 weeks; the car market is faster.)
  const CAD = [0, 0, 1, 2, 4, 7]; // day of try k+1, counted from the first unanswered call (k = tries so far)
  const RETRY_HOURS = 3;          // try 2: this many hours after try 1
  const SMS_AT = [2, 4];          // an SMS to the lead after the 2nd and the 4th unanswered call
  const MONTHLY = 30;
  const PER_DAY = 8;              // old overdue leads come back to the queue this many a day
  const INTERVAL = { new: 1, feasibility: 2, await_pay: 1, active: 1, visit: 1, inspect: 1, sale: 2, transfer: 2, needs: 2, sent: 1, priced: 2, listed: 3 }; // days to the next step after a talk, by stage
  const RANK = { urgent: 0, timed: 1, later: 1, set: 1, new: 2, na: 3, stage: 4, recall: 5 }; // promised calls (a set time or day) stay above the rest
  const PROMISED = ['timed', 'later', 'set'];
  const LOST_REASONS = ['بودجه جور نیست', 'از جای دیگر خرید', 'فعلاً نمی‌خرد', 'شرایط ما را نپذیرفت', 'شمارهٔ اشتباه', 'سایر'];
  const NA_RE = /(^|\s)ج\s*\.?\s*ن(\s|\.|$)|جواب\s*ن(داد|میده|می‌ده)|پاسخ\s*نداد|خاموش|در\s*دسترس\s*نیست|اشغال/;
  const WD = ['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'];
  const MN = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
  const CHIPS = [['فردا', 1], ['۲ روز', 2], ['۳ روز', 3], ['یک هفته', 7], ['دو هفته', 14], ['یک ماه', 30]];
  const HCHIPS = [['۱ ساعت دیگر', 'h1'], ['۲ ساعت', 'h2'], ['۳ ساعت', 'h3'], ['عصر امروز', 't18']];

  // ---------- days (local time) ----------
  const off = (t) => new Date(t).getTimezoneOffset() * 60000;
  const dayOf = (t) => Math.floor((t - off(t)) / DAY);
  function dayStart(o) { const t = o * DAY; return t + off(t); }
  function atHour(t, h, m = 0) { const d = new Date(t); d.setHours(h, m, 0, 0); return d.getTime(); }
  const wdIdx = (t) => (new Date(t).getDay() + 1) % 7; // Saturday = 0
  const fa = (s) => String(s).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
  const en = (s) => String(s == null ? '' : s).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));

  let JFMT = null;
  /** Jalali {y, m, d} of a time. */
  function jalali(t) {
    if (!JFMT) JFMT = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric' });
    const parts = {};
    for (const p of JFMT.formatToParts(new Date(t))) parts[p.type] = p.value;
    return { y: parseInt(parts.year, 10), m: parseInt(parts.month, 10), d: parseInt(parts.day, 10) };
  }
  const jd = (t) => { const j = jalali(t); return fa(`${j.d} ${MN[j.m - 1]}`); };
  function monthEnd(now) { const m = jalali(now).m; let o = dayOf(now); while (jalali(dayStart(o + 1) + 12 * HOUR).m === m) o++; return o; }
  function relDay(o, now) {
    const k = o - dayOf(now);
    if (k === 0) return 'امروز'; if (k === 1) return 'فردا'; if (k === -1) return 'دیروز';
    if (k < 0) return `${fa(-k)} روز پیش`;
    if (k < 7) return WD[wdIdx(dayStart(o) + 12 * HOUR)];
    return jd(dayStart(o) + 12 * HOUR);
  }
  /** «۱۰ دقیقه پیش» · «۳ ساعت پیش» · then days. */
  const agoFine = (t, now) => { const m = Math.max(0, Math.floor((now - t) / 60000)); if (m < 1) return 'لحظاتی پیش'; if (m < 60) return `${fa(m)} دقیقه پیش`; const hh = Math.floor(m / 60); if (hh < 24) return `${fa(hh)} ساعت پیش`; return `${fa(Math.floor(hh / 24))} روز پیش`; };
  const ago = (t, now) => { const k = dayOf(now) - dayOf(t); return k <= 0 ? 'امروز' : k === 1 ? 'دیروز' : `${fa(k)} روز پیش`; };
  const clock = (t) => { const d = new Date(t); return fa(`${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`); };

  // ---------- reading a date from a note ----------
  /** «ماه بعد»، «۲ هفته دیگه»، «شنبه»، «فردا»… → { d: days from `base`, m: the words }, or null. */
  function parseDays(text, base) {
    const t = en(text || '');
    if (!t.trim()) return null;
    const b = base == null ? Date.now() : base;
    const R = (re, d) => { const x = t.match(re); return x ? { d: typeof d === 'function' ? d(x) : d, m: x[0].trim() } : null; };
    const nums = () => {
      const U = { 'روز': 1, 'هفته': 7, 'ماه': 30 };
      let best = null;
      for (const x of t.matchAll(/(\d+)\s*(روز|هفته|ماه)/g)) {
        const d = +x[1] * U[x[2]];
        if (d > 0 && d <= 400 && (!best || d > best.d)) best = { d, m: x[0].trim() };
      }
      return best;
    };
    const r = R(/پس\s*فردا/, 2) || nums()
      || R(/(دو)\s*ماه/, 60) || R(/(سه)\s*ماه/, 90)
      || R(/(یک|یه)\s*ماه|ماه\s*(بعد|دیگه|دیگر|آینده)/, 30)
      || R(/(دو)\s*هفته/, 14)
      || R(/(یک|یه)\s*هفته|هفته\s*(بعد|دیگه|دیگر|آینده)/, 7)
      || R(/آخر\s*ماه|اواخر\s*ماه/, () => Math.max(1, monthEnd(b) - dayOf(b)))
      || R(/فردا/, 1)
      || R(/(یکشنبه|یک\s*شنبه|دوشنبه|سه\s*‌?\s*شنبه|چهارشنبه|پنج\s*‌?\s*شنبه|شنبه|جمعه)/, (x) => {
        const i = WD.map((w) => w.replace(/‌/g, '')).indexOf(x[1].replace(/[\s‌]/g, ''));
        return i < 0 ? 1 : (((i - wdIdx(b)) + 7) % 7 || 7);
      })
      || null;
    if (r) r.m = fa(r.m);
    return r;
  }
  /** A time later today (or null if past or after midnight). */
  function todayAt(at, now) { const end = atHour(now, 23, 59); return at > now && at <= end ? at : null; }
  /** «h2» = 2 hours from now, «t18» = 18:00 today. */
  function atOf(code, now) {
    const m = /^([ht])(\d+)$/.exec(code || '');
    if (!m) return null;
    if (m[1] === 'h') return todayAt(now + m[2] * HOUR, now);
    return todayAt(atHour(now, +m[2]), now);
  }
  /** «۲ ساعت دیگه»، «ساعت ۶»، «عصر»… → { d: 0, at, m } for a call later today, or null. */
  function parseHour(text, now) {
    const t = en(text || '');
    const N = now == null ? Date.now() : now;
    let x = t.match(/(\d+|یک|یه|دو|سه|نیم)\s*ساعت\s*(دیگه|دیگر|بعد)/);
    if (x) {
      const hrs = { 'یک': 1, 'یه': 1, 'دو': 2, 'سه': 3, 'نیم': 0.5 }[x[1]] || +x[1];
      const a = todayAt(N + hrs * HOUR, N);
      return a ? { d: 0, at: a, m: fa(x[0].trim()) } : null;
    }
    x = t.match(/ساعت\s*(\d{1,2})(?:\s*[:٫.]\s*(\d{2}))?/);
    if (x) {
      let hr = +x[1];
      const mi = +(x[2] || 0);
      if (hr < 8) hr += 12; // «ساعت ۶» = 18:00
      if (atHour(N, hr, mi) <= N && hr < 12) hr += 12;
      const a = hr < 24 ? todayAt(atHour(N, hr, mi), N) : null;
      return a ? { d: 0, at: a, m: fa(x[0].trim()) } : null;
    }
    x = t.match(/بعد\s*از\s*ظهر|بعدازظهر|عصر|امشب|(^|\s)شب(\s|$)/);
    if (x) {
      const a = todayAt(atHour(N, /عصر/.test(x[0]) ? 18 : /شب/.test(x[0]) ? 20 : 16), N);
      return a ? { d: 0, at: a, m: fa(x[0].trim()) } : null;
    }
    return null;
  }

  // ---------- stages ----------
  const stagesOf = (type, sell) => (type === 'seller' || sell ? SELL_STAGES : BUY_STAGES);
  function stageLabel(lead, sell) {
    const st = sell ? normStage(lead.sellStage || 'new') : stageOf(lead);
    if (st === LOST) return 'منصرف';
    if (st === HANDED) return 'تحویل پرونده';
    const s = stagesOf(lead.type, sell).find((x) => x[0] === st);
    return s ? s[1] : st;
  }
  const isPartner = (lead) => lead && lead.type === 'partner';
  const isClosed = (lead) => !!lead && CLOSED.includes(normStage(lead.stage || 'new'));
  /** A confirmed prepayment (or fee), or a signed in-person contract. */
  const isPaid = (lead) => !!lead && (!!lead.contractSigned || (Array.isArray(lead.payments) && lead.payments.some((p) => p && p.status === 'confirmed' && (p.kind === 'prepay' || p.kind === 'fee'))));
  /**
   * Before phase 2A a buyer could be «active» or later with no payment: such a lead is shown and treated as «await_pay»
   * (settled / lost stay). The host does the same on read and sets lead.legacyUnpaid; this works on any copy.
   */
  const LEGACY_STAGES = ['active', 'visit', 'inspect', 'sale', 'transfer'];
  const legacyUnpaid = (lead) => !!lead && lead.type !== 'seller' && lead.type !== 'partner' && !isPaid(lead)
    && (lead.legacyUnpaid === true || LEGACY_STAGES.includes(normStage(lead.stage || 'new')));
  /** The buyer stage as it counts now: old keys mapped, unpaid «active or later» = await_pay. */
  const stageOf = (lead) => (legacyUnpaid(lead) ? 'await_pay' : normStage((lead && lead.stage) || 'new'));
  const PAY_BLOCK = 'برای رفتن به این مرحله پیش‌پرداخت تأییدشده یا قرارداد حضوری امضاشده لازم است.';
  /**
   * What may still be given back: confirmed prepay/fee − confirmed refunds − the value of the services already done
   * (its own cost, else the fixed price of the item in the price list; never below 0). Shown only; no automatic action.
   */
  function refundable(lead, items = []) {
    const sum = (kinds) => (lead.payments || []).filter((p) => p && p.status === 'confirmed' && kinds.includes(p.kind)).reduce((a, p) => a + (Number(p.amount) || 0), 0);
    const done = (lead.servicesDone || []).reduce((a, d) => {
      if (Number.isFinite(Number(d.cost)) && d.cost !== '' && d.cost != null) return a + Number(d.cost);
      const it = items.find((x) => x.code === d.code);
      return a + (it && it.kind === 'fixed' && Number(it.value) > 0 ? Number(it.value) : 0);
    }, 0);
    return Math.max(0, sum(['prepay', 'fee']) - sum(['refund']) - done);
  }
  const isOpen = (lead) => !!lead && !isPartner(lead) && !isClosed(lead) && !lead.deleted;
  // «in a case» (handed over by itself, host/lib/casework.php): still open for its money, but out of the follow-up queue and the lists
  const isQueued = (lead) => isOpen(lead) && !lead.inCase;

  // ---------- inspection (کارشناسی کارنامه) ----------
  const DECISION_MS = 48 * HOUR; // contract clause 5-2: the buyer decides within 48 hours of the report
  /**
   * Saving an inspection: the inspection itself, a done service K1 (so the refundable amount goes down), the stage «inspect»
   * and the decision deadline (report given + 48 h). { set, unset, notes } for the lead patch; { blocked, msg } if unpaid.
   * i: { carTitle, visitId?, at, cost?, reportUrl, result: ok|issues|reject, reportGivenAt?, note }; items: the price list.
   */
  function inspectionPatch(lead, i, items = [], now = Date.now()) {
    if (!isPaid(lead)) return { blocked: true, msg: PAY_BLOCK };
    const k1 = items.find((x) => x.code === 'K1');
    const given = Number(i.reportGivenAt) > 0 ? Number(i.reportGivenAt) : null;
    const cost = i.cost !== '' && i.cost != null && Number.isFinite(Number(i.cost)) ? Number(i.cost) : (k1 && k1.kind === 'fixed' && Number(k1.value) > 0 ? Number(k1.value) : 0);
    const at = Number(i.at) > 0 ? Number(i.at) : now;
    const insp = { id: `I${now.toString(36)}`, carTitle: String(i.carTitle || ''), at, cost, reportUrl: String(i.reportUrl || ''), result: ['ok', 'issues', 'reject'].includes(i.result) ? i.result : 'ok', note: String(i.note || '') };
    if (i.visitId) insp.visitId = i.visitId;
    if (given) { insp.reportGivenAt = given; insp.decisionDeadline = given + DECISION_MS; }
    const set = { inspections: [...(lead.inspections || []), insp], servicesDone: [...(lead.servicesDone || []), { code: 'K1', at, cost }] };
    const order = BUY_STAGES.map((x) => x[0]);
    if (order.indexOf(stageOf(lead)) < order.indexOf('inspect')) set.stage = 'inspect';
    if (insp.decisionDeadline) set.decisionDeadline = insp.decisionDeadline;
    const label = { ok: 'سالم', issues: 'دارای ایراد', reject: 'رد شد' }[insp.result];
    return { set, unset: [], notes: [{ id: noteId(), t: now, kind: 'event', text: `کارشناسی «${insp.carTitle}» ثبت شد — ${label}` }], inspection: insp };
  }

  // ---------- the next step of a lead ----------
  /** Contact attempts and talks, oldest first. */
  const callsOf = (lead) => (lead.notes || []).filter((n) => n && n.kind === 'call').sort((a, b) => a.t - b.t);
  const isNa = (n) => !!n.na || NA_RE.test(n.text || '');
  function naStreak(lead) {
    const calls = callsOf(lead);
    let k = 0;
    for (let i = calls.length - 1; i >= 0 && isNa(calls[i]); i--) k++;
    return { k, first: k ? calls[calls.length - k].t : null, last: calls.length ? calls[calls.length - 1] : null };
  }
  /** When to try again after the k-th unanswered call (made at `now`): { nextCall, callRetryAt? }. */
  function nextAfterNa(k, first, now) {
    if (k >= 6) return { nextCall: dayStart(dayOf(now) + MONTHLY) };
    if (k === 1) {
      const at = todayAt(now + RETRY_HOURS * HOUR, now);
      return at ? { nextCall: dayStart(dayOf(now)), callRetryAt: at } : { nextCall: dayStart(dayOf(now) + 1) };
    }
    return { nextCall: dayStart(Math.max(dayOf(now) + 1, dayOf(first) + CAD[k])) };
  }

  /**
   * { at, day, kind, why, k, wait } — the dated next step of an open lead; null for a closed lead
   * or a partner (partners have no call queue).
   */
  function plan(lead, now = Date.now()) {
    if (!isQueued(lead) || (!lead.name && !lead.phone)) return null;
    const T = dayOf(now);
    const { k, first, last } = naStreak(lead);
    const base = { k, first };
    const naWhy = () => (k >= 6 ? `${fa(k)} بار جواب نداد · بازگشت ماهانه` : `جواب نداد · تلاش ${fa(k + 1)} از ۶`);
    const done = (at, kind, why, extra) => Object.assign(base, { at, day: dayOf(at), kind, why }, extra || {});
    if (lead.urgent) return done(now, 'urgent', lead.urgentWhy ? `فوری · ${lead.urgentWhy}` : 'فوری');
    const nc = Number(lead.nextCall) || null;
    if (nc) {
      const ncDay = dayOf(nc);
      const wait = !!lead.callRetryAt && ncDay === T && now < lead.callRetryAt;
      if (k) return done(nc, k >= 6 ? 'recall' : 'na', wait ? `جواب نداد · ساعت ${clock(lead.callRetryAt)} دوباره` : naWhy(), { wait });
      if (lead.callRetryAt && ncDay === T) return done(nc, 'timed', `${wait ? 'قرار امروز ساعت ' : 'وقت تماس · ساعت '}${clock(lead.callRetryAt)}`, { wait });
      if (lead.nextWhy) return done(nc, 'later', `گفته بود «${lead.nextWhy}»`);
      return done(nc, 'set', lead.nextLabel || 'قرار تماس');
    }
    if (!last) {
      const c = Number(lead.createdAt) || now;
      return done(c, 'new', dayOf(c) >= T ? 'لید تازه · امروز ثبت شد' : `لید تازه · ${ago(c, now)} ثبت شد، هنوز تماسی نگرفته`);
    }
    if (k) {
      const n = nextAfterNa(k, first, last.t);
      return done(n.callRetryAt || n.nextCall, k >= 6 ? 'recall' : 'na', naWhy());
    }
    return done(dayStart(dayOf(last.t) + (INTERVAL[lead.stage || 'new'] || 2)), 'stage', `پیگیری · ${stageLabel(lead)}`);
  }

  /** The plan of every lead: Map id → plan. Old overdue leads are spread PER_DAY a day from today. */
  function buildPlans(leads, now = Date.now()) {
    const T = dayOf(now);
    const P = new Map();
    const old = [];
    for (const l of leads) {
      const pl = plan(l, now);
      if (!pl) continue;
      P.set(l.id, pl);
      if (pl.day < T - 7 && pl.kind !== 'urgent') old.push(l);
    }
    const prog = (l) => { const i = BUY_STAGES.findIndex((s) => s[0] === stageOf(l)); return i < 0 ? 0 : i; };
    old.sort((a, b) => prog(b) - prog(a) || P.get(a.id).at - P.get(b.id).at);
    old.forEach((l, i) => { const pl = P.get(l.id); pl.was = pl.at; pl.day = T + Math.floor(i / PER_DAY); pl.at = dayStart(pl.day); pl.spread = true; });
    return P;
  }

  /** Newest lead first: by created time, then id; a lead without a created time goes last. */
  const byNewest = (a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || String(b.id || '').localeCompare(String(a.id || ''));

  const QGROUP_RANK = { urgent: 0, today: 1, fresh: 2, behind: 3, na: 4, stage: 5, recall: 6 };
  /** The queue group of a plan: urgent | today (promised for today) | fresh | behind (promised on an earlier day) | na | stage | recall. */
  function queueGroup(pl, T) {
    if (!pl) return 'stage';
    if (pl.kind === 'urgent') return 'urgent';
    if (PROMISED.includes(pl.kind)) return pl.spread || pl.day < T ? 'behind' : 'today';
    return QGROUP_RANK[pl.kind] != null ? pl.kind : (pl.kind === 'new' ? 'fresh' : 'stage');
  }

  /** Today's queue: { due, wait } — urgent first, then timed calls and new leads, then unanswered, then the rest. */
  function queue(leads, plans, now = Date.now()) {
    const T = dayOf(now);
    const due = [];
    const wait = [];
    for (const l of leads) {
      const pl = plans.get(l.id);
      if (!pl || pl.day > T) continue;
      (pl.wait ? wait : due).push(l);
    }
    // the groups: urgent → calls promised for TODAY → new leads → promised on earlier days («عقب‌افتاده») → unanswered → the rest.
    // cash buyers, then trades, then the rest decide the order INSIDE a group only, never across groups
    const grp = (l) => (l.want && l.want.cash ? 0 : l.type === 'trade' ? 1 : 2);
    const g = (l) => QGROUP_RANK[queueGroup(plans.get(l.id), T)];
    const at = (l) => { const p = plans.get(l.id); return p.was != null ? p.was : p.at; };
    due.sort((a, b) => {
      const ga = g(a);
      const gb = g(b);
      if (ga !== gb) return ga - gb;
      const same = grp(a) - grp(b);
      if (same) return same;
      if (ga === 1) return at(a) - at(b) || byNewest(a, b); // promised for today: by their time
      if (ga === 3) return at(a) - at(b) || byNewest(a, b); // behind: the oldest first
      return byNewest(a, b); // everything else: newest first
    });
    wait.sort((a, b) => (a.callRetryAt || 0) - (b.callRetryAt || 0));
    return { due, wait };
  }

  /** The order of the lead lists (not of today's queue): newest created, nearest next call (none last), latest activity. */
  const SORTS = [['new', 'تازه‌ترین ثبت'], ['call', 'نزدیک‌ترین تماس'], ['active', 'آخرین فعالیت']];
  const callAt = (pl) => (pl ? pl.was || pl.at : null);
  const activityAt = (l) => (l.notes || []).reduce((m, n) => Math.max(m, Number(n.t) || 0), Number(l.createdAt) || 0);
  function sortLeads(list, mode, plans) {
    const at = (l) => { const t = callAt(plans && plans.get(l.id)); return t == null ? Infinity : t; };
    const by = mode === 'call' ? (a, b) => (at(a) === at(b) ? 0 : at(a) < at(b) ? -1 : 1) : mode === 'active' ? (a, b) => activityAt(b) - activityAt(a) : () => 0;
    return list.slice().sort((a, b) => by(a, b) || byNewest(a, b));
  }

  // ---------- actions ----------
  let seq = 0;
  const noteId = () => `n${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  /**
   * Days to the next step: what was picked (a chip), otherwise read from the note, otherwise the
   * stage's default. { d, at?, src: 'pick' | 'auto' | 'stage', m? }
   */
  function nextOf(lead, { text = '', pick = null, stage = null } = {}, now = Date.now()) {
    if (typeof pick === 'string') { const at = atOf(pick, now); if (at) return { d: 0, at, src: 'pick' }; }
    else if (pick != null) return { d: pick, src: 'pick' };
    const a = text ? (parseDays(text, now) || parseHour(text, now)) : null;
    if (a) return { d: a.d, at: a.at, src: 'auto', m: a.m };
    return { d: INTERVAL[stage || lead.stage || 'new'] || 2, src: 'stage' };
  }

  /**
   * One button of the lead card → a patch for the host, and a short message. kinds:
   *  na (جواب نداد) · talk (صحبت شد) · adv (مرحلهٔ بعد) · sent (گزینه فرستادم) · visit (قرار بازدید)
   *  · sms (پیامک فرستادم) · lost (منصرف) · reopen · note (only a note) · stage (pick a stage).
   */
  function act(lead, kind, { text = '', pick = null, stage = null, sell = false, reason = '', reasonNote = '' } = {}, now = Date.now()) {
    const extra = String(text || '').trim();
    const patch = { set: {}, unset: [], notes: [] };
    const add = (label, o) => patch.notes.push(Object.assign({ id: noteId(), t: now, kind: 'call', text: extra ? `${label} — ${extra}` : label }, o || {}));
    const event = (txt) => patch.notes.push({ id: noteId(), t: now, kind: 'event', text: txt });
    const clearUrgent = () => { patch.set.urgent = false; patch.unset.push('urgentWhy'); };
    const schedule = (r) => {
      if (r.at) { patch.set.nextCall = dayStart(dayOf(now)); patch.set.callRetryAt = r.at; }
      else { patch.set.nextCall = dayStart(dayOf(now) + Math.max(0, r.d)); patch.unset.push('callRetryAt'); }
      if (r.src === 'auto' && r.m) patch.set.nextWhy = r.m; else patch.unset.push('nextWhy');
      patch.unset.push('nextLabel');
    };
    const when = (r) => (r.at ? `ساعت ${clock(r.at)} امروز` : relDay(dayOf(now) + r.d, now));
    const path = stagesOf(lead.type, sell);
    const cur = sell ? normStage(lead.sellStage || 'new') : stageOf(lead);
    const stageKey = sell ? 'sellStage' : 'stage';
    let msg = '';

    if (kind === 'na') {
      const { k: k0, first } = naStreak(lead);
      const k = k0 + 1;
      add(`جواب نداد (بار ${fa(k)})`, { na: true });
      const n = nextAfterNa(k, k0 ? first : now, now);
      patch.set.nextCall = n.nextCall;
      if (n.callRetryAt) patch.set.callRetryAt = n.callRetryAt; else patch.unset.push('callRetryAt');
      patch.unset.push('nextWhy', 'nextLabel');
      clearUrgent();
      if (pick != null) { const r = nextOf(lead, { pick }, now); schedule(r); msg = r.at ? `ساعت ${clock(r.at)} دوباره در صف` : `تماس بعدی ${when(r)}`; if (SMS_AT.includes(k)) patch.sms = { attempt: k }; return { patch, msg: SMS_AT.includes(k) ? msg + ' · پیامک «تماس گرفتیم» می‌رود' : msg }; }
      msg = n.callRetryAt ? `ساعت ${clock(n.callRetryAt)} دوباره در صف` : k >= 6 ? `به بازگشت ماهانه رفت (${relDay(dayOf(n.nextCall), now)})` : `تلاش بعدی ${relDay(dayOf(n.nextCall), now)}`;
      if (SMS_AT.includes(k)) { patch.sms = { attempt: k }; msg += ' · پیامک «تماس گرفتیم» می‌رود'; }
      return { patch, msg };
    }
    if (kind === 'lost') {
      const why = String(reason || '').trim();
      const whyNote = String(reasonNote || '').trim();
      if (!LOST_REASONS.includes(why)) return { patch: null, msg: 'دلیل انصراف را انتخاب کن.', blocked: true };
      if (why === 'سایر' && !whyNote) return { patch: null, msg: 'برای «سایر» یک توضیح کوتاه بنویس.', blocked: true };
      add(`منصرف شد · ${why}${why === 'سایر' ? `: ${whyNote}` : ''}`);
      patch.set.stage = LOST; patch.set.prevStage = lead.stage || 'new';
      patch.set.lostReason = why; if (whyNote) patch.set.lostNote = whyNote; else patch.unset.push('lostNote');
      patch.unset.push('nextCall', 'callRetryAt', 'nextWhy', 'nextLabel');
      clearUrgent();
      return { patch, msg: 'لید بسته شد' };
    }
    if (kind === 'reopen') {
      event('دوباره باز شد');
      patch.unset.push('lostReason', 'lostNote');
      patch.set.stage = lead.prevStage && !CLOSED.includes(lead.prevStage) ? lead.prevStage : 'new';
      patch.set.nextCall = dayStart(dayOf(now));
      return { patch, msg: 'لید دوباره باز شد' };
    }
    if (kind === 'note') {
      if (!extra) return { patch: null, msg: '' };
      patch.notes.push({ id: noteId(), t: now, kind: 'note', text: extra });
      return { patch, msg: 'یادداشت ثبت شد' };
    }
    if (kind === 'stage') {
      if (!stage || stage === cur) return { patch: null, msg: '' };
      if (!sell && PAID_STAGES.includes(stage) && !PAID_STAGES.includes(cur) && !isPaid(lead)) return { patch: null, msg: PAY_BLOCK, blocked: true };
      patch.set[stageKey] = stage;
      event(`مرحله: ${(path.find((s) => s[0] === stage) || [0, stage])[1]}`);
      return { patch, msg: `مرحله: ${(path.find((s) => s[0] === stage) || [0, stage])[1]}` };
    }
    // a talk (or an SMS for an SMS-only lead): note + the next dated step
    let label;
    let toStage = null;
    if (kind === 'talk') label = 'صحبت شد';
    else if (kind === 'sms') label = 'پیامک فرستادم';
    else if (kind === 'adv') {
      const i = path.findIndex((s) => s[0] === cur);
      const ns = path[i + 1];
      if (!ns) return { patch: null, msg: '' };
      if (!sell && PAID_STAGES.includes(ns[0]) && !PAID_STAGES.includes(cur) && !isPaid(lead)) return { patch: null, msg: PAY_BLOCK, blocked: true };
      toStage = ns[0];
      label = `رفت به مرحلهٔ «${ns[1]}»`;
    } else if (kind === 'sent') {
      label = 'گزینه فرستاده شد';
      if (isPaid(lead) && path.findIndex((s) => s[0] === cur) < path.findIndex((s) => s[0] === 'active')) toStage = 'active'; // unpaid: only the note
    } else if (kind === 'visit') {
      label = 'قرار بازدید';
      if (isPaid(lead) && path.findIndex((s) => s[0] === cur) < path.findIndex((s) => s[0] === 'visit')) toStage = 'visit';
    } else return { patch: null, msg: '' };
    const r = nextOf(lead, { text: extra, pick, stage: toStage || cur }, now);
    add(r.at ? `${label} · تماس دوباره ساعت ${clock(r.at)}` : label);
    if (toStage) { patch.set[sell ? 'sellStage' : 'stage'] = toStage; msg = `مرحله: ${(path.find((s) => s[0] === toStage) || [])[1]} · `; }
    schedule(r);
    if (kind === 'visit') patch.set.nextLabel = 'قرار بازدید';
    clearUrgent();
    msg += r.at ? `ساعت ${clock(r.at)} دوباره در صف` : `قدم بعدی ${when(r)}`;
    return { patch, msg };
  }

  /** Apply a patch to a lead (the same rule as host/lib/leads.php lead_apply_patch). */
  function applyPatch(lead, patch) {
    if (!patch) return lead;
    const out = Object.assign({}, lead);
    for (const [k, v] of Object.entries(patch.set || {})) out[k] = v;
    for (const k of patch.unset || []) delete out[k];
    if (patch.notes && patch.notes.length) {
      const have = new Set((out.notes || []).map((n) => n.id));
      out.notes = (out.notes || []).concat(patch.notes.filter((n) => n && !have.has(n.id)));
    }
    return out;
  }

  // ---------- phones ----------
  /** 09xxxxxxxxx, or '' if it is not an Iranian mobile. */
  function phoneKey(v) {
    let s = en(v).replace(/[^\d+]/g, '');
    if (s.startsWith('+98')) s = `0${s.slice(3)}`;
    else if (s.startsWith('0098')) s = `0${s.slice(4)}`;
    else if (/^98\d{10}$/.test(s)) s = `0${s.slice(2)}`;
    else if (/^9\d{9}$/.test(s)) s = `0${s}`;
    return /^09\d{9}$/.test(s) ? s : '';
  }

  // ---------- working hours, health, reports ----------
  const WORK_DEFAULT = { days: [6, 0, 1, 2, 3, 4], from: 9, to: 20 }; // Saturday to Thursday (getDay: 0 = Sunday)
  const ALERT_HOURS = 4;
  /** Working time (ms) between two times (the same rule as host/lib/leads.php lead_work_ms). */
  function workMs(from, to, w = WORK_DEFAULT) {
    if (!(to > from)) return 0;
    const d = new Date(from);
    d.setHours(0, 0, 0, 0);
    let total = 0;
    for (let i = 0; i < 120 && d.getTime() < to; i++) {
      if (w.days.includes(d.getDay())) {
        const a = new Date(d); a.setHours(w.from, 0, 0, 0);
        const b = new Date(d); if (w.to >= 24) { b.setDate(b.getDate() + 1); b.setHours(0, 0, 0, 0); } else b.setHours(w.to, 0, 0, 0);
        const s = Math.max(a.getTime(), from);
        const e = Math.min(b.getTime(), to);
        if (e > s) total += e - s;
      }
      d.setDate(d.getDate() + 1);
    }
    return total;
  }
  const firstCall = (l) => { const c = callsOf(l); return c.length ? c[0] : null; };

  /** The health of the follow-up (the «سلامت» tab). */
  function health(leads, plans, now = Date.now(), w = WORK_DEFAULT) {
    const open = leads.filter(isQueued);
    const T = dayOf(now);
    const noStep = open.filter((l) => (l.name || l.phone) && !plans.get(l.id)).length;
    const uncalled = open.filter((l) => !callsOf(l).length);
    const late4h = uncalled.filter((l) => !l.imported && workMs(Number(l.createdAt) || now, now, w) >= ALERT_HOURS * HOUR);
    const recent = leads.filter((l) => !l.imported && l.type !== 'partner' && Number(l.createdAt) >= now - 30 * DAY);
    const firsts = recent.map((l) => { const c = firstCall(l); return c ? (c.t - l.createdAt) / HOUR : null; }).filter((x) => x != null && x >= 0);
    return {
      open: open.length, noStep, uncalled: uncalled.length, late4h,
      avgFirstHours: firsts.length ? firsts.reduce((a, b) => a + b, 0) / firsts.length : null, measured: firsts.length,
      overdue7: open.filter((l) => { const pl = plans.get(l.id); return pl && L_was(pl) < T - 7; }).length,
      recall: open.filter((l) => { const pl = plans.get(l.id); return pl && pl.kind === 'recall'; }).length,
    };
  }
  const L_was = (pl) => dayOf(pl.was || pl.at);

  /** By source and by type: count, contacted, deal, lost, conversion — leads registered since `since`. */
  function report(leads, since = 0) {
    const rows = (keyOf) => {
      const m = new Map();
      for (const l of leads) {
        if (l.type === 'partner' || (Number(l.createdAt) || 0) < since) continue;
        const k = keyOf(l) || '—';
        const r = m.get(k) || { key: k, n: 0, called: 0, deal: 0, lost: 0 };
        r.n++;
        if (callsOf(l).length) r.called++;
        if (DEAL_DONE.includes(normStage(l.stage))) r.deal++;
        if (l.stage === LOST) r.lost++;
        m.set(k, r);
      }
      return Array.from(m.values()).map((r) => ({ ...r, conv: r.n ? r.deal / r.n : 0 })).sort((a, b) => b.n - a.n);
    };
    const lostBy = new Map();
    for (const l of leads) {
      if (l.type === 'partner' || l.stage !== LOST || (Number(l.createdAt) || 0) < since) continue;
      const k = LOST_REASONS.includes(l.lostReason) ? l.lostReason : 'ثبت نشده'; // the case's «منصرف شد» and an empty reason are both «ثبت نشده»
      lostBy.set(k, (lostBy.get(k) || 0) + 1);
    }
    const byLostReason = Array.from(lostBy, ([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n);
    return { bySource: rows((l) => l.source), byType: rows((l) => TYPES[l.type || 'buyer']), byLostReason };
  }

  const BUDGET_BANDS = [[0, 5e8, 'تا ۵۰۰ میلیون'], [5e8, 1e9, '۵۰۰ م تا ۱ میلیارد'], [1e9, 2e9, '۱ تا ۲ میلیارد'], [2e9, 3e9, '۲ تا ۳ میلیارد'],
    [3e9, 5e9, '۳ تا ۵ میلیارد'], [5e9, 1e10, '۵ تا ۱۰ میلیارد'], [1e10, Infinity, 'بیش از ۱۰ میلیارد']];
  /** Demand of the last 30 days: the most wanted models and budget bands (buyers and trades). */
  function demand(leads, now = Date.now(), days = 30) {
    const recent = leads.filter((l) => l.want && l.type !== 'seller' && l.type !== 'partner' && (Number(l.createdAt) || 0) >= now - days * DAY);
    const models = new Map();
    for (const l of recent) for (const m of l.want.models || []) models.set(m.label, (models.get(m.label) || 0) + 1);
    const bands = BUDGET_BANDS.map(([a, b, label]) => ({ label, n: recent.filter((l) => l.want.priceMax && l.want.priceMax > a && l.want.priceMax <= b).length }));
    return {
      leads: recent.length,
      models: Array.from(models, ([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n).slice(0, 12),
      bands, noBudget: recent.filter((l) => !l.want.priceMax).length, noModel: recent.filter((l) => !(l.want.models || []).length).length,
    };
  }

  const api = {
    WORK_DEFAULT, ALERT_HOURS, workMs, health, report, demand, BUDGET_BANDS,
    TYPES, LOST_REASONS, BUY_STAGES, SELL_STAGES, LOST, HANDED, DEAL_DONE, SALE_PLUS, CLOSED, CAD, RETRY_HOURS, SMS_AT, MONTHLY, PER_DAY, INTERVAL, RANK, WD, MN, CHIPS, HCHIPS, NA_RE,
    DAY, HOUR, dayOf, dayStart, atHour, jalali, jd, relDay, ago, agoFine, queueGroup, clock, fa, en,
    parseDays, parseHour, atOf, nextOf, nextAfterNa, naStreak, callsOf, isNa,
    stagesOf, stageLabel, normStage, stageOf, legacyUnpaid, inspectionPatch, DECISION_MS, isPaid, refundable, PAID_STAGES, isOpen, isQueued, isClosed, isPartner, plan, buildPlans, queue, byNewest, SORTS, sortLeads, callAt, act, applyPatch, phoneKey, noteId,
  };
  root.NojaLeads = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
