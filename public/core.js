'use strict';
/* =========================================================
   Radyab — shared helpers and app data (loaded first)
   ========================================================= */

const P = globalThis.NojaParser;
const ACTIVE_RUN = ['starting', 'waiting-login', 'collecting', 'reading', 'resting', 'blocked', 'paused'];

// ---------- DOM ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value' && (tag === 'input' || tag === 'textarea' || tag === 'select')) el.value = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function icon(name, cls) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `icon${cls ? ` ${cls}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// ---------- numbers & dates ----------
/** «سه‌شنبه ۱ دی ۱۴۰۵»: weekday, day, month, year in this order. */
const faLongDate = (t = Date.now()) => { const d = new Date(t); const o = (opt) => d.toLocaleDateString('fa-IR', opt); return `${o({ weekday: 'long' })} ${o({ day: 'numeric' })} ${o({ month: 'long' })} ${o({ year: 'numeric' })}`; };
const fa = (n, opts) => (n == null || Number.isNaN(n) ? '—' : Number(n).toLocaleString('fa-IR', opts));
const faYear = (n) => fa(n, { useGrouping: false });
/** Model year as shown on an ad. A Western year also says the Persian one: «۲۰۰۱ (۱۳۸۰)». */
const yearFa = (y) => (y > 1700 ? `${faYear(y)} (${faYear(P.shamsiYear(y))})` : faYear(y));
const faDigits = (s) => String(s).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);

/** The pure digits of a money field: Persian / Arabic digits become Latin, separators and anything else go. */
const moneyDigits = (s) => String(s == null ? '' : s).replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660).replace(/\D/g, '');
const moneyGroup = (d) => String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/* The money / unit inputs live in ds-money.js (moneyField, unitField). */

function formatPrice(n) {
  if (n == null) return null;
  if (n >= 1e9) return `${fa(n / 1e9, { maximumFractionDigits: 2 })} میلیارد`;
  if (n >= 1e6) return `${fa(n / 1e6, { maximumFractionDigits: 1 })} میلیون`;
  return fa(n);
}

const DAY = 24 * 60 * 60 * 1000;
function startOfDay(t = Date.now()) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
function dayDiff(t) { return Math.round((startOfDay(t) - startOfDay()) / DAY); }
function timeFa(t) { return new Date(t).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }); }
function dateFa(t) { return new Date(t).toLocaleDateString('fa-IR', { weekday: 'long', month: 'long', day: 'numeric' }); }

/** «امروز ۱۸:۰۰»، «فردا ۱۰:۰۰»، «شنبه ۱۲ آبان ۱۰:۰۰» */
function whenFa(t) {
  const d = dayDiff(t);
  const day = d === 0 ? 'امروز' : d === 1 ? 'فردا' : d === -1 ? 'دیروز' : d === 2 ? 'پس‌فردا' : dateFa(t);
  return `${day} ${timeFa(t)}`;
}

/** «۵ دقیقه پیش»، «۲ ساعت پیش»، «دیروز» … */
function agoFa(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'لحظاتی پیش';
  if (s < 3600) return `${fa(Math.floor(s / 60))} دقیقه پیش`;
  if (s < 86400 && dayDiff(t) === 0) return `${fa(Math.floor(s / 3600))} ساعت پیش`;
  const d = -dayDiff(t);
  if (d === 1) return `دیروز ${timeFa(t)}`;
  if (d < 7) return `${fa(d)} روز پیش`;
  return new Date(t).toLocaleDateString('fa-IR', { month: 'long', day: 'numeric' });
}

// ---------- ads ----------
function safeDivarUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && /(^|\.)((divar|bama)\.ir|hamrah-mechanic\.com|khodro45\.com)$/.test(url.hostname) ? url.href : null;
  } catch (_) { return null; }
}
function safeImg(u) {
  // Divar's 200×200 thumbnails look blurry when enlarged: always the full-size photo.
  try { return new URL(u).protocol === 'https:' ? P.fullImage(u) : null; } catch (_) { return null; }
}

function conditionClass(text) {
  if (!text) return null;
  if (/تصادفی|تعویض شده|ضربه|رنگ‌?شدگی|رنگ شدگی|صافکاری|نیاز به تعمیر|خوردگی|اوراقی|لکه/.test(text)) return 'bad';
  if (/سالم|بدون رنگ|بی.?رنگ|پلمپ|تعویض نشده|اورجینال/.test(text)) return 'good';
  return null;
}

/** Body condition from the specs AND the text (see parser.bodyCondition). */
function bodyOf(p) {
  const man = !p.bodyManual && p._ad && p._ad.crm && p._ad.crm.bodyCondition;
  return (p._deal && p._deal.body) || P.bodyCondition(man ? { ...p, bodyManual: man } : p);
}
/** The body condition set by hand: [key, label, chip class], in the order of the menu. */
const BODY_MANUAL_LIST = [['clean', 'بی‌رنگ', 'good'], ['partial_paint', 'رنگ‌شدگی جزئی', 'warn'], ['full_paint', 'تمام‌رنگ', 'bad'],
  ['chassis_hit', 'شاسی ضربه‌خورده', 'bad'], ['replaced_parts', 'قطعه تعویضی', 'warn']];
/** Which of the five classes an ad falls in (by hand, else by what is read; no damage found = clean). */
function bodyClassOf(c) {
  if (!c.level || c.level === 'clean' || c.level === 'minor') return 'clean';
  return { paint: 'partial_paint', paintMany: 'full_paint', twoTone: 'full_paint', full: 'full_paint', accident: 'chassis_hit', replaced: 'replaced_parts' }[c.level] || 'clean';
}
/** «بدنه سالم» filter: clean in the specs and nothing worse written in the text. */
function bodyClean(p) { return bodyOf(p).level === 'clean'; }
/** Short body chip for cards: { cls, text, title }. */
function bodyChip(p) {
  const c = bodyOf(p);
  if (c.manual) return { cls: c.rank <= 0 ? 'good' : c.rank >= 2 ? 'bad' : '', text: `بدنه: ${c.label} (دستی)`, title: 'وضعیت بدنه را خودتان گذاشته‌اید و روی تشخیص از متن آگهی مقدم است' };
  if (!c.level) return p.body ? { cls: '', text: `بدنه: ${p.body}`, title: p.body } : null;
  if (c.conflict) return { cls: 'bad', text: `بدنه: ${c.label} (در توضیحات)`, title: `مشخصات: ${c.spec[0]}\nتوضیحات: ${c.words.join('، ')}` };
  const text = c.level === 'clean' ? `بدنه: ${p.body || c.label}` : `بدنه: ${c.label}`;
  return { cls: c.rank <= 0 ? 'good' : c.rank >= 2 ? 'bad' : '', text, title: [...c.spec, ...c.words].join('، ') };
}

// ---------- city ----------
const CITIES = [['tehran', 'تهران'], ['karaj', 'کرج'], ['mashhad', 'مشهد'], ['isfahan', 'اصفهان'], ['shiraz', 'شیراز'], ['tabriz', 'تبریز'],
  ['ahvaz', 'اهواز'], ['qom', 'قم'], ['rasht', 'رشت'], ['kermanshah', 'کرمانشاه'], ['urmia', 'ارومیه'], ['kerman', 'کرمان'], ['yazd', 'یزد'],
  ['hamedan', 'همدان'], ['qazvin', 'قزوین'], ['arak', 'اراک'], ['sari', 'ساری'], ['gorgan', 'گرگان'], ['zanjan', 'زنجان'], ['ardabil', 'اردبیل'],
  ['bandar-abbas', 'بندرعباس'], ['zahedan', 'زاهدان'], ['iran', 'سراسر ایران']];
const CITY_NAME = Object.fromEntries(CITIES);

/** The cities searched and shown (chips on the search form, remembered on this device); ['iran'] = all. */
function searchCities() {
  let list = prefs.get('radyab.cities', null);
  if (!Array.isArray(list)) list = [(prefs.get('radyab.budget2', {}) || {}).city || 'tehran']; // the single city chosen before
  list = list.filter((c) => CITY_NAME[c]);
  if (list.includes('iran')) return ['iran'];
  return list.length ? list : ['tehran'];
}
function setSearchCities(list) { prefs.set('radyab.cities', list); }
/** Their Persian names, or null for all cities. */
function chosenCityNames() { const l = searchCities(); return l.includes('iran') ? null : l.map((c) => CITY_NAME[c]); }
/** «تهران، کرج» / «همهٔ شهرها» for a search's criteria or a list of cities. */
function citiesText(list) { return list.includes('iran') ? 'همهٔ شهرها' : list.map((c) => CITY_NAME[c] || c).join('، '); }
/** The city part of a search's criteria: { city } or, for several, { city, cities }. */
function cityCriteria(list) { return list.length > 1 && !list.includes('iran') ? { city: list[0], cities: list.slice() } : { city: list[0] }; }

/** The city of an ad: from the place line («تهران، شهرری»), else from the search that found it. */
function cityOf(ad) {
  const own = P.adCity(ad.post);
  if (own) return own;
  for (const key of ad.searches || []) {
    const s = App.searches.find((x) => x.key === key);
    const c = s && s.criteria && !s.criteria.cities && s.criteria.city;
    if (c && c !== 'iran') return CITY_NAME[c] || c;
  }
  return '';
}

/**
 * «نمایش آگهی‌های کدام شهر»: '' the chosen cities (searchCities), 'all' every city, or one city's
 * name. '' again when the page is opened anew.
 */
function reviewCity() { return prefs.get('radyab.city', ''); }
function inCity(ad, city = reviewCity()) {
  if (city === 'all') return true;
  if (city) return cityOf(ad) === city;
  const names = chosenCityNames();
  return !names || names.includes(cityOf(ad));
}

/** The review filter: the chosen cities, all, or one of the cities that have ads; `onchange(city)`. */
function citySelect(onchange) {
  const cur = reviewCity();
  const counts = new Map();
  for (const a of App.ads.values()) { const c = cityOf(a); if (c) counts.set(c, (counts.get(c) || 0) + 1); }
  if (cur && cur !== 'all' && !counts.has(cur)) counts.set(cur, 0);
  const list = Array.from(counts.entries()).sort((x, y) => y[1] - x[1]);
  const chosen = searchCities();
  const names = chosenCityNames();
  return h('label', { class: 'period-sel city-sel' }, icon('pin', 'sm'), h('span', null, 'آگهی‌های:'),
    h('select', { 'aria-label': 'نمایش آگهی‌های کدام شهر', onchange: (e) => { prefs.set('radyab.city', e.target.value); onchange(e.target.value); } },
      h('option', { value: '' }, names && names.length > 2 ? `${fa(names.length)} شهر انتخابی` : citiesText(chosen)),
      names ? h('option', { value: 'all', selected: cur === 'all' }, 'همهٔ شهرها') : null,
      list.map(([c, n]) => h('option', { value: c, selected: c === cur }, `${c} (${fa(n)})`))));
}

// ---------- period («آگهی‌های تا چه مدت پیش») ----------
const PERIODS = [[10, '۱۰ روز اخیر'], [7, '۱ هفتهٔ اخیر'], [14, '۲ هفتهٔ اخیر'], [30, '۱ ماه اخیر'], [60, '۲ ماه اخیر'], [90, '۳ ماه اخیر'], [0, 'همه']];
const DEFAULT_PERIOD = 10;

/** The period chosen for reviewing ads (days, 0 = all); remembered on this device. */
function reviewPeriod() { const v = Number(prefs.get('radyab.period', DEFAULT_PERIOD)); return PERIODS.some(([d]) => d === v) ? v : DEFAULT_PERIOD; }

/** In the chosen period? Ads you are following up always count, and so do ads with no known date. */
function inPeriod(ad, days = reviewPeriod()) {
  if (!days) return true;
  if (ad.crm && App.meta.activeStages.includes(ad.crm.stage)) return true;
  const t = ad.post && ad.post.publishedAt;
  return !t || Date.now() - t <= days * DAY;
}

/** «بازهٔ زمانی» select; `onchange(days)`. */
function periodSelect(onchange) {
  const cur = reviewPeriod();
  return h('label', { class: 'period-sel' }, icon('clock', 'sm'),
    h('select', { 'aria-label': 'بازهٔ زمانی', onchange: (e) => { prefs.set('radyab.period', Number(e.target.value)); onchange(Number(e.target.value)); } },
      PERIODS.map(([d, t]) => h('option', { value: d, selected: d === cur }, t))));
}

// ---------- publish time & place ----------
/** «۱۷ آبان ۱۴۰۵، ۲۲:۵۶» */
function dateTimeFa(t) {
  return new Date(t).toLocaleString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** For an estimated time: «حدود ۵ ساعت پیش», «حدود ۳ روز پیش» (no false minutes). */
function roughAgoFa(t) {
  const hrs = Math.max(0, (Date.now() - t) / 3600000);
  if (hrs < 1) return 'کمتر از یک ساعت پیش';
  if (hrs < 24) return `حدود ${fa(Math.round(hrs))} ساعت پیش`;
  const d = Math.round(hrs / 24);
  return d < 30 ? `حدود ${fa(d)} روز پیش` : `حدود ${fa(Math.round(d / 30))} ماه پیش`;
}

/** «انتشار: ۲ روز پیش» (+ «نردبان: …» when bumped later), with the exact date on hover. */
function publishedLine(p, cls = 'where') {
  const place = P.placeOf(p.subtitle);
  const bits = [];
  if (place) bits.push(h('span', null, icon('pin', 'sm'), place));
  if (p.publishedAt) {
    const exact = `${dateTimeFa(p.publishedAt)}${p.publishedApprox ? ' (تقریبی)' : ''}`;
    bits.push(h('span', { class: 'pub', title: `انتشار آگهی: ${exact}` }, icon('clock', 'sm'), `انتشار ${p.publishedApprox ? roughAgoFa(p.publishedAt) : agoFa(p.publishedAt)}`));
  }
  if (p.bumpedAt && (!p.publishedAt || p.bumpedAt - p.publishedAt > 3600000)) {
    bits.push(h('span', { class: 'pub', title: `آخرین نردبان: ${dateTimeFa(p.bumpedAt)}` }, `نردبان ${agoFa(p.bumpedAt)}`));
  }
  return bits.length ? h('div', { class: cls }, bits) : null;
}

// Where ads are read from, and the two companies that inspect and sell cars themselves.
// (the first site is not named in the panel: «آگهی‌ها» on its tag, «سایت» in sentences)
const SITE_FA = { divar: 'آگهی‌ها', bama: 'باما', hamrah: 'همراه مکانیک', k45: 'خودرو۴۵' };
/** «در سایت» for the first site, «در باما» … for the others. */
const siteIn = (source) => (source && source !== 'divar' && SITE_FA[source] ? SITE_FA[source] : 'سایت');
const isCompanyAd = (p) => !!p && (p.source === 'hamrah' || p.source === 'k45');
/** «شخصی», «نمایشگاهی», or the company («hamrah», «k45») for the seller filter. */
const sellerKind = (p) => (isCompanyAd(p) ? p.source : p.seller);

function sellerLabel(p) {
  if (isCompanyAd(p)) return `${SITE_FA[p.source]} · کارشناسی‌شده`;
  if (p.seller === 'dealer') return p.sellerConfidence === 'high' ? 'نمایشگاهی' : 'احتمالاً نمایشگاهی';
  return 'شخصی';
}
function sellerBadge(p) {
  if (isCompanyAd(p)) return h('span', { class: `seller company ${p.source}`, title: `این ماشین را ${SITE_FA[p.source]} کارشناسی کرده و خودش می‌فروشد` }, icon('check'), sellerLabel(p));
  return h('span', { class: `seller ${p.seller}`, title: (p.sellerReasons || []).join('\n') },
    icon(p.seller === 'dealer' ? 'store' : 'user'), sellerLabel(p));
}

function describeCriteria(c) {
  if (!c) return 'جستجو';
  if (c.trackOnly) return 'بررسی روزانهٔ آگهی‌های پیگیری';
  const parts = [];
  const lim = P.limitsOf(c);
  if (c.query) parts.push(c.query);
  else if (c.searchUrl && SITE_FA[c.source] && c.source !== 'divar') parts.push(`جستجوی ${SITE_FA[c.source]}`);
  else if (c.searchUrl) {
    // A search made from Divar's own pages: name the car from the address («…/car/pride/132» → «پراید 132»).
    let path = '';
    try {
      const u = new URL(c.searchUrl);
      path = decodeURIComponent(u.pathname).split('/car/')[1] || '';
      // an entry Divar has no address for yet is named in «?brand_model=»
      if (!path && u.searchParams.get('brand_model')) path = `?brand_model=${encodeURIComponent(u.searchParams.get('brand_model'))}`;
    } catch (_) { path = ''; }
    const item = path && typeof catalogItems === 'function' ? catalogItems().find((i) => i.path === path) : null;
    parts.push(item ? item.fa : path ? 'جستجوی آگهی‌ها' : 'همهٔ خودروها');
  } else if (lim.priceMin || lim.priceMax) parts.push('همهٔ خودروها');
  if (lim.yearMin || lim.yearMax) {
    parts.push(lim.yearMin === lim.yearMax ? `مدل ${faYear(lim.yearMin)}` : `مدل ${lim.yearMin ? faYear(lim.yearMin) : '…'} تا ${lim.yearMax ? faYear(lim.yearMax) : '…'}`);
  }
  if (lim.priceMin || lim.priceMax) {
    parts.push(lim.priceMin && lim.priceMax ? `${formatPrice(lim.priceMin)} تا ${formatPrice(lim.priceMax)}`
      : lim.priceMin ? `از ${formatPrice(lim.priceMin)}` : `تا ${formatPrice(lim.priceMax)}`);
  }
  if (lim.mileageMax) parts.push(`تا ${fa(Math.round(lim.mileageMax / 1000))} هزار کیلومتر`);
  return parts.join('، ') || 'جستجو';
}

// ---------- local prefs (per browser) ----------
const prefs = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* ignore */ } },
};

// ---------- server ----------
let csrfToken = '';
async function csrfHeaders(method) {
  if (method === 'GET' || method === 'HEAD') return {};
  if (!csrfToken) {
    try { const r = await fetch('/api/me'); if (r.ok) csrfToken = (await r.json()).csrf || ''; } catch (_) { /* the request below reports it */ }
  }
  return csrfToken ? { 'x-csrf-token': csrfToken } : {};
}

async function api(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const headers = Object.assign({}, opts.body !== undefined ? { 'content-type': 'application/json' } : {}, await csrfHeaders(method));
  const res = await fetch(path, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: opts.body !== undefined ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if ((res.status === 403 && body.csrf) || res.status === 401) csrfToken = ''; // a new session: the token is fetched again
  // Online panel (on the host): not signed in yet, or the session ended.
  if (res.status === 401 && typeof showLogin === 'function') showLogin();
  if (res.status === 503 && body.setup) { location.href = 'setup.php'; }
  // a temporary password: nothing works until it is changed (access.js)
  if (res.status === 403 && body.mustChange && typeof showMustChange === 'function') showMustChange();
  if (!res.ok) { const e = new Error(body.error || `HTTP ${res.status}`); e.body = body; e.status = res.status; throw e; }
  return body;
}

/**
 * Start a search. On the PC the bot starts right away (→ live view). On the online panel the
 * search goes to the bot through a queue: it starts when the PC is on.
 */
// ---------- what was sent to the bot and has not happened yet ----------
const LATE_MSG = 'ربات جواب نداده؛ لپ‌تاپ روشن است؟';
const SENT = new Map(); // key -> { label, done(), at, ok }
const WAITING = new Map(); // queue item the bot has not taken: id -> { at, late }
const spinner = () => h('span', { class: 'spin', 'aria-hidden': 'true' });
/** The disabled button that stands where the pressed one was, until the state really changes. */
function waitBtn(label, cls = '') { return h('button', { class: `btn sm ${cls}`, type: 'button', disabled: true }, spinner(), label); }

/** Send a command once: nothing else is sent under the same key until it has happened (or 30 s passed). */
async function sendOnce(key, entry, request) {
  if (SENT.has(key)) return;
  const e = { ...entry, at: Date.now(), ok: false };
  SENT.set(key, e);
  App.emit('sent');
  try { await request(); e.ok = true; await App.refreshState(); } catch (err) { SENT.delete(key); toast(err.message, 'err'); }
  checkSent(true);
}

function checkSent(redraw) {
  let changed = !!redraw;
  let late = false;
  for (const [key, e] of SENT) {
    if (!e.ok) continue;
    if (e.done()) { SENT.delete(key); changed = true; } else if (Date.now() - e.at > 30000) { SENT.delete(key); changed = true; late = true; }
  }
  const ids = new Set();
  for (const q of App.queue || []) {
    if (!q.sending) continue;
    ids.add(q.id);
    const w = WAITING.get(q.id) || { at: Date.now(), late: false };
    WAITING.set(q.id, w);
    if (!w.late && Date.now() - w.at > 30000) { w.late = true; changed = true; late = true; }
  }
  for (const id of WAITING.keys()) if (!ids.has(id)) WAITING.delete(id);
  if (late) toast(LATE_MSG, 'err');
  if (changed) App.emit('sent');
}
setInterval(() => checkSent(false), 1000);

const SCANNING = new Set(); // searches on their way (a second press does nothing)
async function startScan(criteria) {
  const sig = JSON.stringify(criteria);
  if (SCANNING.has(sig)) return;
  SCANNING.add(sig);
  const at = document.activeElement;
  const b = at && at.tagName === 'BUTTON' && !at.disabled ? at : null;
  const kids = b ? Array.from(b.childNodes) : null;
  if (b) { b.disabled = true; b.replaceChildren(spinner(), 'در حال ارسال…'); }
  try { await sendScan(criteria); } finally {
    SCANNING.delete(sig);
    if (b) { b.disabled = false; b.replaceChildren(...kids); }
  }
}

async function sendScan(criteria) {
  const r = await api('/api/scan', { method: 'POST', body: criteria });
  if (r.queued) {
    toast(App.bot.online ? 'جستجو برای ربات فرستاده شد.' : 'کامپیوتر خاموش است؛ جستجو در صف ماند و با روشن شدن ربات شروع می‌شود.');
    await App.refreshState();
    location.hash = '#/runs';
  } else {
    location.hash = `#/run/${r.id}`;
  }
}

// ---------- toast ----------
function toast(text, kind) {
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h('div', { class: `toast${kind ? ` ${kind}` : ''}` }, kind === 'err' ? icon('alert', 'sm') : icon('check', 'sm'), text);
  box.append(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 3200);
}

// =========================================================
// App data: bot state + ad memory with follow-up (synced from the server)
// =========================================================
const App = {
  state: { loggedIn: null, runs: [], busy: null, today: 0, dailyLimit: 5000 },
  version: 0,
  ads: new Map(), // token -> { token, post, crm, removed, firstSeenAt, lastReadAt, priceHistory, searches }
  deals: new Map(), // token -> special-offer analysis (see src/deals.js)
  guide: [], // «قیمت‌یاب»: buy / market / sell per model + trim + year (see src/deals.js)
  searches: [],
  meta: { stages: {}, activeStages: [], rejectReasons: [], callResults: {} },
  listeners: new Set(),
  offline: false,
  // Online panel only: the panel runs on the host, the bot on the PC.
  host: false,
  bot: { online: false, lastSeenAt: null },
  queue: [],
};

/** «قیمت‌یاب» numbers: the same market the special offers use. */
App.computeGuide = () => {
  // Same market for everyone: the last two months, every city (see src/deals.js), not this device's filters.
  const posts = App.marketPosts || Array.from(App.ads.values()).filter((a) => a.post).map((a) => globalThis.NojaDeals.marketPost(a, App.meta && App.meta.activeStages));
  App.guide = globalThis.NojaDeals.priceGuide(posts, { life: App.life });
  App.guideAll = globalThis.NojaDeals.priceGuide(posts, { allTrims: true, life: App.life }); // «همهٔ تیپ‌ها»
};

App.onChange = (fn) => { App.listeners.add(fn); return () => App.listeners.delete(fn); };
App.emit = (what) => { for (const fn of App.listeners) { try { fn(what); } catch (e) { console.error(e); } } };

let stateSig = '';
App.refreshState = async () => {
  try {
    const fresh = await api(App.idle && App.idle() ? '/api/state?idle=1' : '/api/state');
    // (the bot's «last seen» moves at every check-in: alone it is no change)
    const sig = JSON.stringify(fresh, (k, v) => (k === 'lastSeenAt' && fresh.bot && fresh.bot.online ? 0 : v)) + (App.offline ? '|off' : '');
    const same = sig === stateSig;
    stateSig = sig;
    App.state = { ...App.state, ...fresh };
    App.offline = false;
    if (same) return; // nothing changed: do not redraw the pages (that was the 15-second jump)
    App.host = App.state.mode === 'host';
    App.queue = App.state.queue || []; // searches waiting their turn (phone, «خرید با بودجه»)
    if (App.host) App.bot = App.state.bot || { online: false, lastSeenAt: null };
  } catch (_) {
    App.offline = true;
  }
  App.emit('state');
};

/**
 * Leaves out what Divar's search returned but nobody asked for: a made-up price («۱٬۰۰۰ تومان»),
 * and for each search the look-alikes (the 4-door in «پاترول 2 در», «پاژن»). Nothing is deleted:
 * the ads stay in memory, and an ad you have followed up (a stage, a note) always stays on screen.
 * Sets `count` and `hidden` on each search, and App.rules (search key → its rule).
 */
App.relevant = (ads, searches) => {
  const mine = new Map(searches.map((s) => [s.key, []]));
  for (const a of ads) for (const k of a.searches || []) if (mine.has(k)) mine.get(k).push(a.post);
  App.rules = new Map(searches.map((s) => [s.key, P.searchRule(s.criteria, mine.get(s.key))]));
  const limits = new Map(searches.map((s) => [s.key, P.limitsOf(s.criteria)]));
  const hidden = new Map();
  const out = [];
  for (const a of ads) {
    const all = a.searches || [];
    const fake = !a.crm && P.fakePrice(a.post.price);
    const fits = a.crm ? all : fake ? [] : all.filter((k) => !P.offReason(a.post, App.rules.get(k), limits.get(k)));
    for (const k of all) if (!fits.includes(k)) hidden.set(k, (hidden.get(k) || 0) + 1);
    if (fits.length ? true : !all.length && !fake) out.push(fits.length === all.length ? a : { ...a, searches: fits });
  }
  for (const s of searches) { s.hidden = hidden.get(s.key) || 0; s.count = Math.max(0, mine.get(s.key).length - s.hidden); }
  return out;
};

/** The run page: the same rule for the ads one search read. */
App.relevantPosts = (posts, criteria) => {
  const rule = P.searchRule(criteria, posts);
  const lim = P.limitsOf(criteria);
  // only the search's own cities (the site pads a short list with other cities' ads); a
  // country-wide search (collecting for the usual price) shows the chosen ones
  const c = criteria || {};
  const own = c.cities || (c.city && c.city !== 'iran' ? [c.city] : null);
  const names = own ? own.map((x) => CITY_NAME[x]).filter(Boolean) : (c.fill ? chosenCityNames() : null);
  const here = (p) => { const city = P.adCity(p); return !names || !names.length || !city || names.includes(city); };
  return posts.filter((p) => (App.ads.get(p.token) || {}).crm || (here(p) && !P.offReason(p, rule, lim)));
};

// The online panel sends the live ads first (scope=live), then only what changed (since=); the archived
// ones (listed over 10 days ago, removed, long unseen) come on demand (App.ensureArchive) for the pages
// that analyse them. The laptop server sends everything at once and the answer has no «scope».
App.rawAds = new Map();
App.archiveLoaded = false;
/**
 * The ads come a page at a time (limit + after, 300 each), never as one 16 MB answer: a short read each,
 * so a colleague's save or the bot's check-in never waits behind a long one. The first page carries the
 * version, the searches and the lists; the ads of every page are put together. The laptop server ignores
 * `limit` and answers everything in the first page (no `next`), which ends the loop.
 */
App.fetchAdPages = async (query, onPage, pageSize = 300) => {
  let first = null;
  const ads = [];
  let after = '';
  for (let n = 0; n < 1000; n++) {
    const r = await api(`/api/ads?${query}&limit=${pageSize}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
    if (!first) { first = r; if (r.unchanged) return r; }
    for (const a of r.ads) ads.push(a);
    if (onPage) onPage(n + 1, ads.length);
    if (!r.next) break;
    after = r.next;
  }
  return { ...first, ads };
};
let adsFullAt = 0;
let adsBusy = null;
App.refreshAds = async (force) => {
  if (typeof canAds === 'function' && !canAds()) return false; // the user may not read the ads
  if (adsBusy) return adsBusy;
  adsBusy = App.loadAds(force).finally(() => { adsBusy = null; });
  return adsBusy;
};
// the archive load: one at a time (opening the page again joins it), with progress, and a failure the pages can show
App.archiveState = { loading: false, pages: 0, ads: 0, error: '' };
let archiveJob = null;
App.ensureArchive = () => {
  if (App.archiveLoaded || (typeof canAds === 'function' && !canAds())) return Promise.resolve(false);
  if (archiveJob) return archiveJob;
  const st = App.archiveState;
  st.loading = true; st.pages = 0; st.ads = 0; st.error = '';
  archiveJob = (async () => {
    try {
      const r = await App.fetchAdPages('scope=old', (pages, ads) => { st.pages = pages; st.ads = ads; App.emit('archive-progress'); }, 1000);
      // a live entry (it may have been followed up since the archive page was cut) wins over the archived one
      for (const a of r.ads) if (a.post && !App.rawAds.has(a.token)) { P.fixMileage(a.post); App.rawAds.set(a.token, a); }
      App.archiveLoaded = true;
      App.archiveN = r.ads.length;
      App.deriveAds(r);
      App.emit('archive'); // the pages that analyse the archive redraw once, with it
      return true;
    } catch (e) {
      st.error = (e && e.message) || 'بارگیری آرشیو نشد';
      App.emit('archive-error');
      return false;
    } finally { st.loading = false; archiveJob = null; }
  })();
  return archiveJob;
};
/**
 * The online panel's market pages draw NO numbers until the archive is in (they would change when it arrives): a calm card with
 * the progress instead, or the error and a retry. Returns true when the card was drawn. The laptop server (no scope) is never gated.
 */
App.archiveGate = (view, title) => {
  if (App.archiveLoaded || !App.scoped || (typeof canAds === 'function' && !canAds())) return false;
  const st = App.archiveState;
  const text = () => (st.ads ? `${fa(st.ads)} آگهی تا اینجا بارگیری شد…` : 'در حال شروع…');
  const body = st.error
    ? [h('p', { class: 'form-error', role: 'alert' }, st.error), h('button', { class: 'btn primary', type: 'button', onclick: () => { App.ensureArchive(); if (PAGE.update) PAGE.update(); } }, 'تلاش دوباره')]
    : [h('p', { class: 'muted' }, 'در حال بارگیری آرشیو برای تحلیل دقیق…'), h('p', { class: 'muted num', id: 'archiveProg' }, text()), h('div', { class: 'skeleton' })];
  view.replaceChildren(h('div', { class: 'page' }, h('h2', null, title), h('section', { class: 'card archive-wait', role: 'status', style: 'padding:18px;display:grid;gap:10px' }, body)));
  if (!st.error) App.ensureArchive();
  return true;
};
App.onChange((what) => {
  if (what !== 'archive-progress') return;
  const el = document.getElementById('archiveProg');
  if (el) el.textContent = App.archiveState.ads ? `${fa(App.archiveState.ads)} آگهی تا اینجا بارگیری شد…` : 'در حال شروع…';
});
App.loadAds = async (force) => {
  try {
    // a delta when we hold the ads; the whole live set at the start, on demand (force) and every 10 minutes
    const wantDelta = !force && App.version && App.rawAds.size && Date.now() - adsFullAt < 10 * 60 * 1000;
    const r = await App.fetchAdPages(`scope=live${wantDelta ? `&since=${App.version}` : ''}`);
    // the online panel answers with a scope; the laptop server sends everything at once (no scope)
    if (r.scope !== undefined || !r.unchanged) App.scoped = r.scope !== undefined;
    if (r.unchanged) return false;
    // the full reload every 10 minutes: when the version is the same nothing was written, so no redraw
    if (!force && !r.delta && App.version && r.version === App.version && App.rawAds.size) { adsFullAt = Date.now(); return false; }
    App.version = r.version;
    for (const a of r.ads) if (a.post) P.fixMileage(a.post);
    if (r.delta) {
      for (const a of r.ads) App.rawAds.set(a.token, a);
    } else {
      // the archive already loaded stays (live entries win); it is not thrown away every 10 minutes
      const had = App.archiveLoaded;
      App.rawAds = AdsMerge.keepArchive(had ? App.rawAds : null, r.ads);
      App.archiveLoaded = r.scope !== 'live' || had;
      adsFullAt = Date.now();
    }
    App.deriveAds(r);
    App.emit('ads');
    if (!r.delta && !App.archiveLoaded && App.wantArchive) App.ensureArchive();
    return true;
  } catch (_) {
    return false;
  }
};
App.wantArchive = false;
/** Everything the pages read, from the ads held (rawAds) and the answer's searches and settings. */
App.deriveAds = (r) => {
  {
    const all = Array.from(App.rawAds.values());
    const ads = App.relevant(all, r.searches);
    App.ads = new Map(ads.map((a) => [a.token, a]));
    // The market is every ad read, also the ones a search hides from its list (a «دنا پلاس توربو»
    // search on Bama also brings the plain manuals): the prices are the same as the bot's.
    // with when each was last seen and whether it is followed up: the market weighs and ages them (deals.js)
    App.marketPosts = all.filter((a) => a.post).map((a) => globalThis.NojaDeals.marketPost(a, r.activeStages));
    App.marketRecords = all.filter((a) => a.post); // with their price history, for «تحلیل بازار»
    // Bama's new-car prices travel as a hidden entry of the searches list.
    const hidden = r.searches.find((s) => s.criteria && s.criteria.hidden && s.criteria.bamaPrices);
    App.bamaPrices = hidden ? hidden.criteria.bamaPrices : null;
    // The daily price check's switch and last check: also a hidden entry (see daily.js).
    App.dailyCheck = r.searches.find((s) => s.criteria && s.criteria.hidden && s.criteria.dailyCheck) || null;
    // the daily cap of each site (see «تنظیمات»), also a hidden entry
    const capsEntry = r.searches.find((s) => s.criteria && s.criteria.hidden && s.criteria.caps);
    App.caps = capsEntry ? capsEntry.criteria.caps : null;
    // how long an ad stays «فعال» / «قدیمی» (days not seen), also a hidden entry
    const lifeEntry = r.searches.find((s) => s.criteria && s.criteria.hidden && s.criteria.life);
    App.life = globalThis.NojaDeals.cleanLife(lifeEntry && lifeEntry.criteria.life);
    App.searches = r.searches.filter((s) => !(s.criteria && (s.criteria.hidden || s.criteria.caseSearch))).sort((a, b) => (b.lastRunAt || 0) - (a.lastRunAt || 0));
    App.meta = { stages: r.stages, activeStages: r.activeStages, rejectReasons: r.rejectReasons, callResults: r.callResults };
    // with Bama's new-car prices of the day: a used car's usual price is never above them
    App.deals = globalThis.NojaDeals.computeDeals(App.marketPosts, { newPrices: App.bamaPrices && App.bamaPrices.items, life: App.life });
    App.dups = globalThis.NojaDeals.crossDuplicates(App.marketPosts);
    App.usage = globalThis.NojaDeals.usageIndex(App.marketPosts, { life: App.life }); // the mileage label's basis
    App.computeGuide();
  }
};

/** Run a follow-up action on an ad and update local data. */
App.crm = async (token, body) => {
  try {
    const r = await api(`/api/ads/${encodeURIComponent(token)}/crm`, { method: 'POST', body });
    const ad = App.ads.get(token);
    if (ad) ad.crm = r.crm;
    App.version = r.version;
    App.emit('ads');
    return r.crm;
  } catch (e) {
    toast(e.message, 'err');
    throw e;
  }
};

// ---------- derived follow-up info (computed, never stored: Noja's rule) ----------
function stageOf(ad) { return (ad && ad.crm && ad.crm.stage) || 'new'; }
function stageLabel(stage) { return App.meta.stages[stage] || stage; }
const FINAL_STAGES = ['bought', 'rejected'];

/**
 * The life of a stored ad: { status: 'active' | 'old' | 'archived', tracked, removed, days, seenAt }.
 * The same function as the bot's (src/deals.js lifeOf), so both give the same answer.
 */
function lifeOfAd(ad) {
  return ad ? globalThis.NojaDeals.lifeOf(ad, Date.now(), App.life, App.meta && App.meta.activeStages) : null;
}

function adFlags(ad) {
  const now = Date.now();
  const c = (ad && ad.crm) || {};
  const stage = stageOf(ad);
  const open = !FINAL_STAGES.includes(stage) && !(ad && ad.removed);
  const f = {
    stage,
    sold: !!(ad && ad.removed),
    callDue: open && c.nextCallAt && c.nextCallAt <= now,
    callToday: open && c.nextCallAt && dayDiff(c.nextCallAt) <= 0,
    visitToday: stage === 'visit' && c.visitAt && dayDiff(c.visitAt) === 0,
    visitTomorrow: stage === 'visit' && c.visitAt && dayDiff(c.visitAt) === 1,
    visitOverdue: stage === 'visit' && c.visitAt && c.visitAt < now - 2 * 60 * 60 * 1000,
    missed: c.missed || 0,
    priceDrop: null,
    isNewToday: stage === 'new' && ad && ad.firstSeenAt && dayDiff(ad.firstSeenAt) === 0,
    life: lifeOfAd(ad),
  };
  const ph = (ad && ad.priceHistory) || [];
  if (ph.length >= 2) {
    const last = ph[ph.length - 1];
    const prev = ph[ph.length - 2];
    if (last.price < prev.price && now - last.t < 7 * DAY) f.priceDrop = { from: prev.price, to: last.price, t: last.t };
  }
  return f;
}

// ---------- where a car is made, and its body («ساخت» / «بدنه» filters) ----------
// Divar has neither, so they are worked out here: «مونتاژ» or «وارداتی» in the name, a Western
// model year (Divar writes imported cars that way), Iran's own makes; the body from the model.
// The rules live in src/leadmatch.js (classOf), shared with «پیگیری لید» and the bot.
/** { origin: 'ایرانی' | 'مونتاژ' | 'وارداتی', body: 'سدان' | 'هاچبک' | 'شاسی‌بلند' | 'وانت' | 'ون', chinese } */
function carClass(p) { return globalThis.NojaLeadMatch.classOf(p); }

/** Post enriched with its follow-up data, for lists. */
function enrich(post) {
  const ad = App.ads.get(post.token);
  const cc = carClass(post);
  return { ...post, _ad: ad || null, _f: adFlags(ad), _life: lifeOfAd(ad), _deal: App.deals.get(post.token) || null, _noDeal: (App.deals.noVerdict && App.deals.noVerdict.get(post.token)) || null, _origin: cc.origin, _body: cc.body };
}

/** «پیشنهاد ویژه» / «با احتیاط» badge for an ad, or null. */
/**
 * Bama's new-car prices of one model (Divar's model key), as
 * [{ trim, trimKey, year, note, kind, price, change }], newest year first.
 */
function bamaNewPrices(modelKey) {
  const bp = App.bamaPrices;
  if (!bp || !bp.items) return [];
  const out = [];
  for (const r of bp.items) {
    const m = P.modelOf({ brand: `${P.divarModelName(`${r.make} ${r.model}`)} ${r.trim || ''}` });
    if (m.key !== modelKey) continue;
    out.push({ ...r, trim: m.trim || r.trim, trimKey: P.normalizeText(m.trim) }); // «S دنده ای بنزینی», not just «دنده ای بنزینی»
  }
  return out.sort((a, b) => b.year - a.year || a.trim.localeCompare(b.trim));
}

/** The best Bama new-car row for an ad (same model and year; the trim with most words in common). */
function bamaNewPriceFor(p, kind = 'بازار') {
  const m = P.modelOf(p);
  const rows = bamaNewPrices(m.key).filter((r) => r.kind === kind && P.shamsiYear(r.year) === P.shamsiYear(p.year));
  if (!rows.length) return null;
  const words = P.normalizeText(`${m.trim} ${p.title || ''}`).split(' ').filter(Boolean);
  const has = (w) => words.some((x) => x === w || (w.length > 2 && (x.startsWith(w) || w.startsWith(x)) && x.length > 2));
  // words of the trim the ad also has count for it, words it does not have («پانوراما») against it
  const score = (r) => {
    const rw = P.normalizeText(r.trim).split(' ').filter(Boolean);
    const hit = rw.filter(has).length;
    return hit * 2 - (rw.length - hit) * 3;
  };
  return rows.slice().sort((a, b) => score(b) - score(a) || a.price - b.price)[0];
}

/** Where the ad was read: «دیوار» or «باما», and «· در باما هم هست» when the same car is on both. */
function sourceChip(p) {
  const other = App.dups && App.dups.get(p.token);
  const src = SITE_FA[p.source] ? p.source : 'divar';
  const oa = other && App.ads.get(other);
  const osrc = oa && oa.post ? (SITE_FA[oa.post.source] ? oa.post.source : 'divar') : (src === 'divar' ? 'bama' : 'divar');
  // the same ad posted twice on one site (deals.js reposted) or the same car on two sites
  const again = other && osrc === src;
  const text = `${SITE_FA[src]}${other ? (again ? ' · دوبار آگهی شده' : ` · در ${SITE_FA[osrc]} هم هست`) : ''}`;
  const title = again ? `فروشنده همین آگهی را دوبار در ${SITE_FA[src]} گذاشته (همان توضیحات، قیمت و کارکرد)؛ یک ماشین است.`
    : other ? 'همین ماشین (همان مدل، سال، کارکرد و قیمت) در دو سایت آگهی شده؛ در قیمت‌ها یک بار حساب می‌شود.' : `این آگهی از ${SITE_FA[src]} خوانده شده`;
  return h('span', { class: `src-tag ${src}`, title }, text);
}

/**
 * «کم‌کار / کارکرد معقول / پرکار» chip from the yearly mileage; on the ad page with the number.
 */
/** The mileage label of an ad: against its own make + model + trim, ±1 year (deals.js usageOf). */
function usageFor(p) { return App.usage ? globalThis.NojaDeals.usageOf(App.usage, p) : P.usageRate(p); }
function usageChip(p, long) {
  const u = usageFor(p);
  if (!u) return null;
  const per = `حدود ${fa(Math.round(u.perYear / 1000))} هزار کیلومتر در سال`;
  const basis = u.basis === 'market' ? `معقول: ۷۰٪ تا ۱۳۰٪ میانهٔ ${fa(u.n)} آگهی هم‌مدل (${fa(Math.round(u.base / 1000))} هزار)` : `معقول: ۷۰٪ تا ۱۳۰٪ سن × ۱۸ هزار (${fa(Math.round(u.base / 1000))} هزار)`;
  return h('span', { class: `use-tag u-${u.level}`, title: `${per}\n${basis}` }, long ? `${u.label} — ${per}` : u.label);
}

function dealBadge(deal, long) {
  if (!deal || !deal.level) return null;
  const pct = fa(Math.round(deal.discount * 100));
  if (deal.level === 'dealer') {
    return h('span', { class: 'deal-badge dealer', title: deal.warnings.join('\n') }, icon('store', 'sm'), long ? `${pct}٪ زیر قیمت معمول — نمایشگاهی` : 'ارزان — نمایشگاهی');
  }
  if (deal.level === 'caution') {
    return h('span', { class: 'deal-badge caution', title: deal.warnings.join('\n') }, icon('alert', 'sm'), long ? `${pct}٪ ارزان‌تر — با احتیاط` : 'با احتیاط');
  }
  if (deal.level === 'buy') {
    return h('span', { class: 'deal-badge buy', title: deal.reasons.join('\n') }, icon('check', 'sm'), long ? `خرید خوب — ${pct}٪ زیر قیمت معمول` : 'خرید خوب');
  }
  return h('span', { class: `deal-badge ${deal.level}`, title: deal.reasons.join('\n') }, icon('flame', 'sm'),
    long ? `پیشنهاد ویژه — ${pct}٪ زیر قیمت معمول` : 'پیشنهاد ویژه');
}

function stageChip(stage, extra) {
  return h('span', { class: `stage s-${stage}` }, stageLabel(stage), extra || null);
}
