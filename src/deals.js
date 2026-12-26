/*
 * Prices: «پیشنهاد ویژه», «قیمت‌یاب» and the best buys of «جستجوی ماشین» all use ONE rule,
 * so a car shows the same percent everywhere and on every device:
 *
 *   1. The market of a model + trim + model year is the middle asking price of its ads from the
 *      last MARKET_DAYS days (any city), each price turned into "as if the body were clean"
 *      (a painted car's price is divided by its body factor). Installment / «حواله» prices
 *      and accident cars are left out of the market.
 *   2. The usual price of one ad = that market (without the ad itself), moved for its mileage,
 *      times its own body factor (paint, replaced parts…, read from the specs AND the text).
 *   3. Its percent = how far its price is under that usual price.
 *
 * Dealers and «حواله» are never a special offer (listed apart). Accident cars, prices that
 * look too low and installment prices are «با احتیاط».
 *
 * Works in the browser (globalThis.NojaDeals) and in Node (module.exports).
 */
(function (root) {
  'use strict';

  const P = root.NojaParser || (typeof require === 'function' ? require('./parser') : null);
  const DAY = 864e5;
  // The market is the asking prices of the last 2 weeks (14 days); a model + trim + year with fewer
  // than 8 ads in that time looks back up to 30 days, and says so («تقریبی»). The date of a price is
  // the last time the ad was seen (or read) at that price (see refOf), not its publish date. Older
  // prices count less (half-life 7 days) and only the gap from that date to today is moved with the
  // price index of their model (an ad seen today at its price is not moved at all).
  const WINDOW_DAYS = 14;
  const WIDE_DAYS = 30;
  const WIDE_MIN = 6; // 5 other ads and the ad itself: fewer in the last 14 days, the group looks back up to 30
  const HALF_LIFE = 7;
  const MARKET_DAYS = WIDE_DAYS;
  const DEAL_MIN = 0.05; // at least 5% under the usual price (after extras / problems)
  // «پیشنهاد ویژه» from 10% under (Nov 2026: from 5%, a third of a model's ads were «ویژه»);
  // 5 to 10% under is «خرید خوب»
  const SPECIAL_MIN = 0.10;
  const HOT_MIN = 0.12;
  const TOO_CHEAP = 0.3; // more than 30% under: suspicious
  const ABSURD = 0.5; // more than half under: the price is not the car's price
  const STRICT_MIN = 0.15; // from 15% under, an ad must say enough about itself to be a special offer
  const GUIDE_MIN = 5; // fewer ads of the same model, trim and year: no verdict and no price guide (only an approximate guide, info)
  const GUIDE_SURE = 5;
  const MAD_Z = 3.5; // a price more than this many (scaled) MADs from the group's middle is an outlier (modified z-score)
  const MAD_FLOOR = 0.2; // ...but never tighter than ±20% of the middle (a group of equal prices keeps them)
  const MAD_MIN = 8; // fewer ads than this in the group: the older fixed band instead of MAD
  const WIDEN_MIN = 3; // same model + year, every trim together: this many ads give an approximate guide
  // «وام» as a word of its own: «میخوام» («I want») is not a loan
  const INSTALLMENT_RE = /پیش\s?پرداخت|اقساط|قسطی|(?<![؀-ۿ])وام(?![؀-ۿ])|لیزینگ|بیعانه|ضامن|شرایطی|چک\s?(صیادی|ماهانه)/;
  const HAVALEH_RE = /حواله/;

  /** A price that can be compared: there is one, and it is not a made-up one («۱٬۰۰۰ تومان»). */
  // Prices are in toman. A price under 200 million or above 20 billion toman is not a real car price: it never joins a market
  // or the index, and the ad is flagged «قیمت نامعتبر» (kept, not deleted). (An ad with no price at all is not flagged.)
  // parser.fakePrice (repeated digits, under 10 million) stays as it was.
  const MIN_PRICE = 200e6;
  const MAX_PRICE = 20e9;
  const invalidPrice = (p) => !!p && p.price > 0 && (p.price < MIN_PRICE || p.price > MAX_PRICE);
  const realPrice = (p) => !!p && p.price > 0 && p.price >= MIN_PRICE && p.price <= MAX_PRICE && !P.fakePrice(p.price);
  const textOf = (p) => `${p.title || ''} ${p.description || ''} ${p.priceText || ''}`;
  const isInstallment = (p) => INSTALLMENT_RE.test(textOf(p));
  const isHavaleh = (p) => HAVALEH_RE.test(P.normalizeText(`${p.title || ''} ${p.description || ''}`));
  // Someone who buys cars, not one car for sale: «خریدار خودروهای تصادفی»، «خرید با بالاترین
  // قیمت»… The price in such an ad is not a car's price (audit, Nov 2026).
  const BUY_AD_RE = /خریدار\s*(?:خودرو|ماشین|تصادفی|انواع|نقدی|فوری|شما)|خریداریم|می\s*خریم|میخریم|(?:بالاترین|بهترین|بیشترین)\s*قیمت\s*(?:خرید|خریدار|می|را)|خرید\s*(?:نقدی|فوری)\s*(?:انواع|خودرو|ماشین)|خرید\s*و\s*فروش\s*(?:با|به)?\s*(?:بالاترین|بهترین|نقد)|کارشناسی\s*و\s*خرید/;
  const isBuyAd = (p) => BUY_AD_RE.test(P.normalizeText(`${p.title || ''} ${p.description || ''}`));
  // «خرید و فروش …» in a seller's own words: a car trader, whatever box the seller ticked
  const isTrader = (p) => /خرید\s*و\s*فروش|نمایشگاه|اتو\s*گالری|عاملیت|نمایندگی\s*(?:مجاز|فروش)/.test(P.normalizeText(`${p.title || ''} ${p.description || ''}`));
  // The trim in the title against the trim chosen in the specs: «۲۰۶ تیپ ۳» filed under «تیپ ۲»
  const tipOf = (s) => { const m = P.normalizeText(s || '').match(/تیپ\s*(\d)(?!\d)/); return m ? m[1] : null; };
  const tipConflict = (p) => { const a = tipOf(p.title); const b = tipOf(p.brand); return a && b && a !== b ? { title: a, spec: b } : null; };

  // Body condition is read once per ad object.
  const bodyCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function condOf(p) {
    if (!bodyCache) return P.bodyCondition(p);
    let c = bodyCache.get(p);
    if (!c) { c = P.bodyCondition(p); bodyCache.set(p, c); }
    return c;
  }

  function badness(text) {
    if (!text) return null;
    if (/تصادفی|تعویض شده|ضربه|رنگ‌?شدگی|رنگ شدگی|صافکاری|نیاز به تعمیر|خوردگی|اوراقی|لکه/.test(text)) return 'bad';
    if (/سالم|بدون رنگ|بی.?رنگ|پلمپ|تعویض نشده|اورجینال/.test(text)) return 'good';
    return null;
  }

  // ---------- trims, their kind, and the new-car price ----------
  /**
   * One name per trim, whatever the word order the site wrote it in: Divar's «پلاس 5 دنده ساده EF7»
   * and Bama's «پلاس EF7 5 دنده ساده» are the same trim (the words of each site's own catalog, sorted).
   */
  //   - the gearbox words are replaced by the ad's gearbox («G» with a manual gearbox on Divar =
  //     Bama's «G دنده ای دنده ای»; Bestern «» automatic = Bama's «اتوماتیک»);
  //   - words that do not tell trims apart go: the usual fuel («بنزینی»), «تیپ», the engine size in
  //     litres («2.0 لیتر»), a word written twice; «5 دنده» / «6 دنده» (the speeds) stay.
  const GEAR_WORD = /^(دنده|دستی|ای|اتوماتیک|اتومات|cvt|dct|at|mt|automatic|manual)$/;
  // «فول» says the options, not the trim («۲۰۶ تیپ ۵ فول» is «تیپ ۵»; options are priced apart)
  const FILLER = /^(تیپ|بنزینی|بنزین|لیتر|فول)$/;
  // Pure on their text and asked again and again while pricing: kept by text.
  const memo = (fn) => { const c = new Map(); return (s) => { const k = s == null ? '' : String(s); let v = c.get(k); if (v === undefined) { if (c.size > 20000) c.clear(); v = fn(k); c.set(k, v); } return v; }; };
  const gearOf = memo((s) => {
    const t = P.normalizeText(s || '').toLowerCase();
    return /اتومات|automatic|cvt|dct|(^| )at( |$)/.test(t) ? 'auto' : /دنده|دستی|manual|(^| )mt( |$)/.test(t) ? 'manual' : '';
  });
  const trimWords = memo((trim) => {
    let s = P.normalizeText(trim).toLowerCase().replace(/٫/g, '.').replace(/[()«»"'،,]/g, ' ');
    s = s.replace(/(\d)\s*دنده/g, ' $1speed ').replace(/\d+(\.\d+)?\s*لیتر/g, ' ');
    return [...new Set(s.split(' ').filter((w) => w && !GEAR_WORD.test(w) && !FILLER.test(w)))].sort().join(' ');
  });
  // The site's catalog name says the gearbox best («G CVT», «اتوماتیک TU5P»: sellers sometimes pick
  // the wrong one in the gearbox box); then the gearbox box; then what most ads of the trim have.
  function trimKey(trim, gearbox = '', usual = '') {
    const gear = gearOf(trim) || gearOf(gearbox) || usual;
    return `${trimWords(trim)}${gear ? `|${gear}` : ''}`;
  }
  // ads with no gearbox at all (Khodro45): the gearbox most ads of the same model and trim have
  const usualGear = new Map();
  function learnGears(posts) {
    kindCache.clear();
    trimMemo = new WeakMap();
    if (newIndex) newIndex = new WeakMap(); // the list's gearboxes may lean on usualGear
    const count = new Map();
    for (const p of posts || []) {
      const m = P.modelOf(p);
      const g = gearOf(m.trim) || gearOf(p.gearbox);
      if (!g) continue;
      const k = `${m.key}|${trimWords(m.trim)}`;
      const c = count.get(k) || { auto: 0, manual: 0 };
      c[g]++;
      count.set(k, c);
    }
    for (const [k, c] of count) usualGear.set(k, c.auto > c.manual ? 'auto' : 'manual');
  }
  /** The trim of an ad, as above. */
  // asked many times for each ad while judging; renewed with the gearboxes (learnGears)
  let trimMemo = new WeakMap();
  const trimOf = (p) => {
    let t = trimMemo.get(p);
    if (t === undefined) { t = trimOfRaw(p); trimMemo.set(p, t); }
    return t;
  };
  const trimOfRaw = (p) => {
    const m = P.modelOf(p);
    // no «تیپ N» in the specs but one in the title («پژو 206» / «۲۰۶ تیپ ۵ مدل ۹۶»): the title's
    const t = /تیپ\s*\d/.test(P.normalizeText(m.trim)) ? null : tipOf(p.title);
    const trim = t ? `${m.trim} تیپ ${t}` : m.trim;
    return trimKey(trim, p.gearbox, usualGear.get(`${m.key}|${trimWords(trim)}`) || '');
  };

  /** Gearbox and engine of an ad (or of a new-car row): { gear: 'auto' | 'manual' | '', turbo }. */
  const kindCache = new Map();
  function kindOf(p) {
    const ck = `${p.brand || ''}|${p.make || ''}|${p.model || ''}|${p.trim || ''}|${p.title || ''}|${p.gearbox || ''}`;
    const hit = kindCache.get(ck);
    if (hit) return hit;
    const m = P.modelOf(p);
    const t = P.normalizeText(`${m.trim} ${p.title || ''}`).toLowerCase();
    if (kindCache.size > 20000) kindCache.clear();
    const k = { gear: gearOf(m.trim) || gearOf(p.gearbox) || usualGear.get(`${m.key}|${trimWords(m.trim)}`) || '', turbo: /توربو|turbo|(^| )tc( |$)/.test(t) };
    kindCache.set(ck, k);
    return k;
  }
  /** Same gearbox (when both are known) and the same engine (turbo or not): comparable trims. */
  const sameKind = (a, b) => {
    const x = kindOf(a); const y = kindOf(b);
    return (!x.gear || !y.gear || x.gear === y.gear) && x.turbo === y.turbo;
  };

  const NEW_DROP = 0.04; // a used car loses about 4% a year against today's new price (ceiling only)
  /**
   * Today's new-car price of this ad's model and kind (same gearbox and engine), from Bama's daily
   * «قیمت روز خودرو» list (market prices, not dealers' ads): { min, max, year } of the newest year.
   */
  // Bama's list read once (model, gearbox, engine of each row), not again for every ad; and the
  // answer kept per model + kind (it took ~5 s when the panel opened).
  let newIndex = typeof WeakMap === 'function' ? new WeakMap() : null;
  function newCarIndex(items) {
    let ix = newIndex && newIndex.get(items);
    if (ix) return ix;
    ix = { rows: new Map(), answers: new Map() };
    for (const r of items) {
      if (r.kind !== 'بازار' || !(r.price > 0)) continue;
      const row = { brand: `${P.divarModelName(`${r.make} ${r.model}`)} ${r.trim || ''}`, title: r.note || '' };
      const key = P.modelOf(row).key;
      const rk = kindOf(row);
      if (!ix.rows.has(key)) ix.rows.set(key, []);
      ix.rows.get(key).push({ ...r, year: P.shamsiYear(r.year), gear: rk.gear, turbo: rk.turbo });
    }
    if (newIndex) newIndex.set(items, ix);
    return ix;
  }
  function newCarFor(p, items) {
    if (!items || !items.length) return null;
    const m = P.modelOf(p);
    const k = kindOf(p);
    if (!k.gear) return null;
    const ix = newCarIndex(items);
    const ak = `${m.key}|${k.gear}|${k.turbo}`;
    if (ix.answers.has(ak)) return ix.answers.get(ak);
    const rows = (ix.rows.get(m.key) || []).filter((r) => r.gear === k.gear && r.turbo === k.turbo);
    let out = null;
    if (rows.length) {
      const year = Math.max(...rows.map((r) => r.year));
      const newest = rows.filter((r) => r.year === year);
      out = { min: Math.min(...newest.map((r) => r.price)), max: Math.max(...newest.map((r) => r.price)), year };
    }
    ix.answers.set(ak, out);
    return out;
  }

  /** The most a used car of this model year should cost: today's new price less ~4% a year. */
  function newCarCeiling(p, nc) {
    if (!nc) return null;
    const age = nc.year - P.shamsiYear(p.year);
    return age >= 1 ? Math.round(nc.max * (1 - NEW_DROP) ** age) : null;
  }

  /** «پژو 206 تیپ ۲» → "پژو 206 تیپ 2". Falls back to the title without «مدل …». */
  function modelName(p) {
    const raw = p.brand || String(p.title || '').replace(/[،,]?\s*مدل\s*[\d۰-۹]+.*$/, '');
    return P.normalizeText(raw).replace(/[«»"'()]/g, '').trim();
  }
  function groupKey(p) {
    const m = P.modelOf(p);
    return `${m.key}|${trimOf(p)}|${P.shamsiYear(p.year)}`; // 1397 and 2018 are one model year
  }

  function median(a) {
    const s = a.slice().sort((x, y) => x - y);
    if (!s.length) return null;
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /** Least-squares slope of price on mileage (toman per km), or null. */
  /**
   * Price per km: the median slope of all pairs of ads at least 5,000 km apart (Theil–Sen), so a
   * zero-km or a worn-out ad cannot swing it. At most 3% of the price per 10,000 km; more km never
   * makes a car dearer (null: the usual 1%).
   */
  function slope(points, level) {
    if (points.length < 6) return null;
    // a big model (600 ads of 206) is plenty with 150 of them, spread over the mileage: the pairs
    // grow with the square, and this was the slowest step of the panel (Nov 2026)
    if (points.length > 150) {
      const sorted = points.slice().sort((a, b) => a[0] - b[0]);
      const step = sorted.length / 150;
      points = Array.from({ length: 150 }, (_, i) => sorted[Math.floor(i * step)]);
    }
    const s = [];
    for (let i = 0; i < points.length; i++) {
      for (let k = i + 1; k < points.length; k++) {
        const dx = points[k][0] - points[i][0];
        if (Math.abs(dx) >= 5000) s.push((points[k][1] - points[i][1]) / dx);
      }
    }
    if (s.length < 5) return null;
    const b = median(s);
    if (!(b < 0)) return null;
    return level ? Math.max(b, (-0.03 * level) / 1e4) : b;
  }

  // one formatter each (toLocaleString builds a new one on every call)
  const FA0 = new Intl.NumberFormat('fa-IR');
  const FA_B = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 2 });
  const FA_M = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 0 });
  const fa = (n) => FA0.format(Number(n));
  function priceFa(n) {
    if (n >= 1e9) return `${FA_B.format(n / 1e9)} میلیارد`;
    return `${FA_M.format(n / 1e6)} میلیون`;
  }

  function quantile(sorted, f) {
    const i = (sorted.length - 1) * f;
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }
  /** Round to 5 million toman (prices are quoted that way). */
  const round5m = (n) => Math.round(n / 5e6) * 5e6;

  // ---------------------------------------------------------------------------
  // The life of an ad: active (seen or read in the last 3 days), old (3 to 14 days not seen), archived
  // (confirmed removed from the site, or more than 7 days not seen). The two numbers are set in
  // «تنظیمات ← ربات». Used by the bot and the panel alike, so both give the same answer.
  // ---------------------------------------------------------------------------
  const LIFE_DEFAULT = { activeDays: 3, oldDays: 7 };
  // An ad listed (published) more than this many days ago is «قدیمی»: out of deals and market numbers,
  // kept in the archive. Good-priced cars sell fast and prices move a lot, so an older ad is no guide.
  const LIST_DAYS = 10;
  function cleanLife(l) {
    const a = Math.round(Number(l && l.activeDays));
    const activeDays = a >= 1 && a <= 30 ? a : LIFE_DEFAULT.activeDays;
    const o = Math.round(Number(l && l.oldDays));
    const oldDays = o > activeDays && o <= 120 ? o : Math.max(LIFE_DEFAULT.oldDays, activeDays + 1);
    return { activeDays, oldDays };
  }
  /** When an ad was last seen on its site (in a list or opened). Ads from before it was kept: when last read. */
  const seenAtOf = (a) => (a && (a.lastSeenAt || a.lastReadAt || a.firstSeenAt || (a.post && a.post.publishedAt) || a.publishedAt)) || 0;
  /**
   * a: a stored ad ({ removed, lastSeenAt, lastReadAt, firstSeenAt, crm, post }) or a market post (see marketPost).
   * Returns { status: 'active' | 'old' | 'archived', tracked, removed, days, seenAt, reason }.
   * tracked: followed up (it never hides from the follow-up page, whatever its status).
   */
  function lifeOf(a, now = Date.now(), cfg = null, activeStages = null) {
    const c = cleanLife(cfg);
    const seenAt = seenAtOf(a);
    const days = seenAt ? Math.max(0, (now - seenAt) / DAY) : Infinity;
    const removed = !!(a && a.removed);
    const tracked = a && a.tracked != null ? !!a.tracked : !!(a && a.crm && activeStages && activeStages.includes(a.crm.stage));
    const pub = (a && ((a.post && a.post.publishedAt) || a.publishedAt)) || 0;
    const aged = !removed && pub > 0 && (now - pub) / DAY > (cfg && cfg.listDays > 0 ? cfg.listDays : LIST_DAYS);
    const status = removed || aged ? 'archived' : days <= c.activeDays ? 'active' : days <= c.oldDays ? 'old' : 'archived';
    return { status, tracked, removed, days: Number.isFinite(days) ? Math.floor(days) : null, seenAt, reason: removed ? 'removed' : aged ? 'aged' : status === 'archived' ? 'stale' : null };
  }
  /**
   * A stored ad as a post for the market code: the post with when it was seen, its price history
   * (the price index takes a sample at each new price) and whether it is followed up.
   */
  function marketPost(a, activeStages = null) {
    const ph = Array.isArray(a.priceHistory) ? a.priceHistory : [];
    return {
      ...a.post, removed: a.removed || null,
      priceHistory: ph, priceSince: ph.length ? ph[ph.length - 1].t || null : null,
      lastSeenAt: a.lastSeenAt || a.lastReadAt || a.firstSeenAt || null, lastReadAt: a.lastReadAt || null, firstSeenAt: a.firstSeenAt || (a.post && a.post.firstSeenAt) || null,
      tracked: !!(a.crm && activeStages && activeStages.includes(a.crm.stage)),
      bodyManual: (a.crm && a.crm.bodyCondition) || null, // set by hand: wins over the text (parser.bodyCondition)
    };
  }
  /**
   * The date of an ad's price: the last time it was seen or read at this price — when last seen, or
   * when the price last changed if that is later. Not the publish date (an ad published 40 days ago
   * and seen today at its price is today's price). Old data with no «last seen»: last read, first seen.
   */
  const refOf = (p) => Math.max(p.lastSeenAt || p.lastReadAt || p.firstSeenAt || p.publishedAt || 0, p.priceSince || 0);

  // ---------------------------------------------------------------------------
  // Price index (like-for-like): each new ad and each price change is a sample — its price, as if
  // clean and at the usual mileage, divided by the usual price of its own model + trim + year over the
  // last 60 days. So a day of only old years, or of only high-mileage cars, does not move it. The
  // day's index of a model + trim is the middle of that day's samples (5 at least; otherwise the
  // model's, then the brand's, then the whole market's), then the mean of the last 7 days.
  // A price is moved to today with index(today) / index(the date of the price) (see refOf).
  // ---------------------------------------------------------------------------
  const INDEX_DAYS = 60;
  const IDX_DAY_MIN = 5;
  const IDX_AVG = 7;
  const IDX_LOOKBACK = 30; // a day with no index looks back this far for the last one
  // local days (the bot and the panel are both in Iran: a day starts at local midnight)
  const dayNo = (t) => Math.floor((t - new Date(t).getTimezoneOffset() * 60000) / DAY);
  const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
  const brandWord = (key) => String(key || '').split(' ')[0];
  const chainOf = (p) => { const m = P.modelOf(p); return ['t:' + m.key + '|' + trimOf(p), 'm:' + m.key, 'b:' + brandWord(m.key), 'a']; };
  /** The scopes a series of one scope falls back to («m:…» → model, brand, all). */
  const chainFrom = (sc) => {
    if (sc === 'a') return ['a'];
    if (sc.startsWith('b:')) return [sc, 'a'];
    const key = sc.startsWith('t:') ? sc.slice(2).split('|')[0] : sc.slice(2);
    return [...(sc.startsWith('t:') ? [sc] : []), 'm:' + key, 'b:' + brandWord(key), 'a'];
  };
  /** The prices an ad had and when: its price history, else its price on the day it came out. */
  function priceEvents(p) {
    const ph = Array.isArray(p.priceHistory) ? p.priceHistory.filter((e) => e && e.price > 0 && e.t && !P.fakePrice(e.price)) : [];
    if (ph.length) return ph;
    const t = p.publishedAt || p.firstSeenAt;
    return t ? [{ t, price: p.price }] : [];
  }
  let idxMemo = null;
  function buildIndex(posts, now) {
    if (idxMemo && idxMemo.posts === posts && Math.abs(idxMemo.now - now) < 60000) return idxMemo.idx;
    // 1. samples by model + trim + year
    const groups = new Map();
    for (const p of posts) {
      if (!realPrice(p) || !p.year || isInstallment(p) || isHavaleh(p) || isBuyAd(p) || condOf(p).level === 'accident') continue;
      for (const e of priceEvents(p)) {
        if (now - e.t > INDEX_DAYS * DAY || e.t > now + DAY) continue;
        const q = e.price === p.price ? p : { ...p, price: e.price };
        if (q !== p && bodyCache) bodyCache.set(q, condOf(p));
        const k = groupKey(p);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push({ q, t: e.t, chain: null, p });
      }
    }
    // 2. each sample against its group's usual price (clean, at the usual mileage)
    const days = new Map(); // scope → Map(day → ratios)
    const totals = new Map();
    for (const list of groups.values()) {
      const g = guideFor(list.map((x) => x.q));
      if (!g.enough || !g.marketRaw) continue;
      const chain = chainOf(list[0].p);
      for (const x of list) {
        const clean = x.q.price / condOf(x.q).factor;
        const atMed = x.q.mileage != null && g.medKm != null ? Math.min(clean * 1.2, Math.max(clean * 0.8, clean + g.perKm * (g.medKm - x.q.mileage))) : clean;
        const ratio = atMed / g.marketRaw;
        if (ratio < 0.6 || ratio > 1.6) continue;
        const d = dayNo(x.t);
        for (const sc of chain) {
          if (!days.has(sc)) days.set(sc, new Map());
          const m = days.get(sc);
          if (!m.has(d)) m.set(d, []);
          m.get(d).push(ratio);
          totals.set(sc, (totals.get(sc) || 0) + 1);
        }
      }
    }
    const today = dayNo(now);
    // 3. a day's value: the first scope of the chain with 5 samples that day
    const dailyMemo = new Map();
    const daily = (chain, d) => {
      const key = chain[0] + '@' + d;
      if (dailyMemo.has(key)) return dailyMemo.get(key);
      let v = null;
      for (const sc of chain) {
        const r = days.get(sc) && days.get(sc).get(d);
        if (r && r.length >= IDX_DAY_MIN) { v = median(r); break; }
      }
      dailyMemo.set(key, v);
      return v;
    };
    // 4. the index of a day: the mean of the last 7 days' values (a day with none: the last one before it)
    const levelMemo = new Map();
    const level = (chain, d) => {
      const key = chain[0] + '#' + d;
      if (levelMemo.has(key)) return levelMemo.get(key);
      let v = null;
      for (let back = 0; back <= IDX_LOOKBACK && v == null; back++) {
        const vals = [];
        for (let x = d - back - IDX_AVG + 1; x <= d - back; x++) { const y = daily(chain, x); if (y != null) vals.push(y); }
        if (vals.length) v = vals.reduce((s1, y) => s1 + y, 0) / vals.length;
      }
      levelMemo.set(key, v);
      return v;
    };
    const idx = {
      /** { f, scope }: the number that brings this ad's price to today's level (1: none), or null with no date. */
      factor(p) {
        const ref = refOf(p);
        if (!ref) return null;
        const rd = dayNo(ref);
        if (rd >= today) return { f: 1, scope: null };
        const chain = chainOf(p);
        const a = level(chain, today); const b = level(chain, rd);
        if (!a || !b) return { f: 1, scope: null };
        return { f: Math.min(1.25, Math.max(0.8, a / b)), scope: chain[0] };
      },
      /** The index of a scope on a day (the samples' scale: about 1), or null. */
      level(sc, d = today) { return level(chainFrom(sc), d); },
      /** The change of a scope's index over the last `n` days (1.05 = 5% up), or null. */
      change(sc, n) { const a = level(chainFrom(sc), today); const b = level(chainFrom(sc), today - n); return a && b ? a / b : null; },
      /** The index of a scope («m:<model key>», «b:<brand>», «a»), the first day = 100: [{ day, v }] or null. */
      series(sc) {
        const chain = chainFrom(sc);
        const out = [];
        for (let d = today - INDEX_DAYS + IDX_AVG; d <= today; d++) { const v = level(chain, d); if (v != null) out.push({ day: dayStr(d), v }); }
        if (out.length < 2) return null;
        const v0 = out[0].v;
        return out.map((x) => ({ day: x.day, v: Math.round((x.v / v0) * 1000) / 10 }));
      },
      /** Every model with samples: [{ model, n }], the biggest first. */
      models() {
        const out = [];
        for (const [sc, n] of totals) if (sc.startsWith('m:') && n >= 12) out.push({ model: sc.slice(2), n });
        return out.sort((x, y) => y.n - x.n);
      },
      /** How many samples a scope has (all days). */
      samples(sc) { return totals.get(sc) || 0; },
    };
    idxMemo = { posts, now, idx };
    return idx;
  }
  /** Weighted quantile of [{ v, w }] sorted by v (equal weights: the usual interpolation between the middles). */
  function wquant(pairs, f) {
    const total = pairs.reduce((a, x) => a + x.w, 0);
    let cum = 0;
    const mids = pairs.map((x) => { const m = (cum + x.w / 2) / total; cum += x.w; return m; });
    if (f <= mids[0]) return pairs[0].v;
    if (f >= mids[mids.length - 1]) return pairs[pairs.length - 1].v;
    let i = 0;
    while (mids[i + 1] < f) i++;
    return pairs[i].v + ((pairs[i + 1].v - pairs[i].v) * (f - mids[i])) / (mids[i + 1] - mids[i]);
  }

  /** Ads whose price can be part of a market: real cash price of a car you can see, recent enough. */
  // A zero-km / new car (500 km or less, or «صفر» in its title) is priced apart: never in a used car's market.
  const isZeroKm = (p) => (p.mileage != null && p.mileage <= 500) || /صفر/.test(String(p.title || ''));
  function marketable(p, now) {
    return realPrice(p) && p.year && !isZeroKm(p) && !isInstallment(p) && !isHavaleh(p) && !isBuyAd(p) && condOf(p).level !== 'accident'
      && (!refOf(p) || now - refOf(p) <= WIDE_DAYS * DAY);
  }

  /**
   * Market of one group (already marketable ads). Prices are "as if clean" (price / body factor).
   * Far-off prices are left out.
   */
  function guideFor(list, minAds = GUIDE_MIN) {
    const clean = (p) => p.price / condOf(p).factor;
    // outliers out first (median of the group, then MAD band), the guide's middle is taken from what is left
    const med0 = median(list.map(clean));
    const mad = med0 ? median(list.map((p) => Math.abs(clean(p) - med0))) : 0;
    // MAD needs a sample: a group of fewer than MAD_MIN ads keeps the fixed band (25% under to 35% over the middle)
    const half = med0 ? Math.max(MAD_Z * 1.4826 * mad, MAD_FLOOR * med0) : 0;
    const keep = list.length >= MAD_MIN ? (p) => Math.abs(clean(p) - med0) <= half && clean(p) > med0 * 0.5 && clean(p) < med0 * 2
      : (p) => clean(p) > med0 * 0.75 && clean(p) < med0 * 1.35;
    const used = med0 ? list.filter(keep) : [];
    if (used.length < minAds) return { n: used.length, enough: false };
    const raw = used.map(clean).sort((a, b) => a - b);
    const rough = quantile(raw, 0.5);
    const kms = used.filter((p) => p.mileage != null);
    const medKm = kms.length ? median(kms.map((p) => p.mileage)) : null;
    // mileage: the median of pairwise slopes (one zero-km ad cannot swing it), 0–3% per 10,000 km
    const b = slope(kms.map((p) => [p.mileage, clean(p)]), rough) ?? -rough * 1e-6; // else ~1% per 10,000 km
    // every ad seen at the group's usual mileage before the middle price is taken
    const atMed = (p) => (p.mileage != null && medKm != null
      ? Math.min(clean(p) * 1.2, Math.max(clean(p) * 0.8, clean(p) + b * (medKm - p.mileage))) : clean(p));
    // older prices count less (half-life): weights only when the ads say when they were seen
    const weighted = used.some((p) => p._w != null);
    const pw = used.map((p) => ({ v: atMed(p), w: p._w != null ? p._w : 1 })).sort((a, c) => a.v - c.v);
    const prices = pw.map((x) => x.v);
    const Q = (fr) => (weighted ? wquant(pw, fr) : quantile(prices, fr));
    const market = Q(0.5);
    // prices moved to today's level: how many days old they are, and by how much (for «چرا؟»)
    const moved = used.filter((p) => p._f != null && Math.abs(p._f - 1) >= 0.02);
    const timeNote = moved.length >= 2 ? (() => {
      const pct = Math.round((moved.reduce((a, p) => a + p._f, 0) / moved.length - 1) * 100);
      return pct ? { days: Math.round(median(moved.map((p) => p._age || 0))), pct, n: moved.length } : null;
    })() : null;
    return {
      // the middle half of the prices: how spread the market is (one odd ad does not count)
      q1: Q(0.25),
      q3: Q(0.75),
      wide: used.filter((p) => p._wide).length * 2 > used.length,
      timeNote,
      n: used.length,
      skipped: list.length - used.length,
      enough: true,
      sure: used.length >= GUIDE_SURE,
      min: raw[0],
      max: raw[raw.length - 1],
      marketRaw: market,
      // «خرید خوب» is the same line as on the price bar (3% under the usual price), everywhere.
      buyGood: round5m(market * ZONES.good),
      market: round5m(market),
      sellList: round5m(Math.max(market * 1.02, Q(0.6))),
      // never below «خرید خوب»: selling fast should still beat a good buy
      sellFast: round5m(Math.max(market * ZONES.good, Math.min(market * 0.98, Q(0.35)))),
      medKm,
      perKm: b,
      painted: used.filter((p) => condOf(p).rank >= 2).length,
      tokens: used.map((p) => p.token),
    };
  }

  /**
   * The same car in Divar and Bama (or posted twice): same model, model year, mileage within
   * 2,000 km and price within 3%. Returns Map token → the other ad's token (other site only).
   */
  const sameCarKey = (p) => `${P.modelOf(p).key}|${P.shamsiYear(p.year)}`;
  /** Two ads of the same model and year (see sameCarKey) from different sites, same car? */
  // A real cross-post has the same trim and colour, the same km (a typo at most) and nearly the same
  // price. Round mileages (70,000) are common, so with them the price must match almost exactly;
  // otherwise two different cars of a popular model would be counted once (audit, Nov 2026).
  const sameCar = (a, b) => {
    if ((a.source || 'divar') === (b.source || 'divar')) return false;
    if (trimOf(a) !== trimOf(b)) return false;
    if (a.color && b.color && P.normalizeText(a.color) !== P.normalizeText(b.color)) return false;
    const dk = Math.abs((a.mileage || 0) - (b.mileage || 0));
    const dp = Math.abs(a.price - b.price) / Math.max(a.price, b.price);
    return dk <= 100 && dp <= ((a.mileage || 0) % 1000 === 0 ? 0.005 : 0.015);
  };
  /**
   * The same ad posted again on the same site (a new address, the seller's very own words): the same
   * description, price and mileage. Not a dealer's stock, whose cars differ in km or text (Nov 2026:
   * a 207 showed twice among the special offers).
   */
  const descSig = (p) => P.normalizeText(String(p.description || '')).slice(0, 160);
  const reposted = (a, b) => (a.source || 'divar') === (b.source || 'divar')
    && a.price === b.price && a.mileage === b.mileage && descSig(a).length >= 30 && descSig(a) === descSig(b);
  function crossDuplicates(posts) {
    const out = new Map();
    const buckets = new Map();
    for (const p of posts) {
      if (!realPrice(p) || !p.year || p.mileage == null) continue;
      const k = sameCarKey(p);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(p);
    }
    // one twin per ad
    for (const list of buckets.values()) {
      for (const a of list) {
        if (out.has(a.token)) continue;
        const b = list.find((x) => x !== a && !out.has(x.token) && (sameCar(a, x) || reposted(a, x)));
        if (b) { out.set(a.token, b.token); out.set(b.token, a.token); }
      }
    }
    return out;
  }

  // An archived ad (removed from the site, or not seen for more than «oldDays») is not part of any
  // market: its price may be gone, so it is left out of the usual price, the index and the lead matches.
  let liveMemo = null;
  function liveOnly(posts, now, life) {
    const k = JSON.stringify(cleanLife(life));
    if (liveMemo && liveMemo.posts === posts && liveMemo.k === k && Math.abs(liveMemo.now - now) < 60000) return liveMemo.out;
    // (an ad with no date at all is not known to be old: it stays)
    const out = posts.filter((p) => !(p && (p.removed || seenAtOf(p)) && lifeOf(p, now, life).status === 'archived'));
    liveMemo = { posts, k, now, out };
    return out;
  }

  function marketGroups(posts, now, allTrims = false, life = null) {
    const all = posts;
    posts = liveOnly(posts, now, life);
    learnGears(posts);
    const idx = buildIndex(all, now); // the index is a history: dated samples of archived ads count too
    const groups = new Map();
    // A car advertised on both Divar and Bama counts once in a market. (Two ads on the same site
    // with the same mileage and price are usually two cars, e.g. a dealer's stock.)
    const counted = new Map();
    const paired = new Set();
    for (const p of posts) {
      if (!marketable(p, now)) continue;
      const dk = p.mileage != null ? sameCarKey(p) : null;
      if (dk) {
        const seen = counted.get(dk) || [];
        const twin = seen.find((x) => !paired.has(x.token) && sameCar(x, p));
        if (twin) { paired.add(twin.token); continue; }
        seen.push(p);
        counted.set(dk, seen);
      }
      const m = P.modelOf(p);
      // allTrims: one market per model and year, every trim together («همهٔ تیپ‌ها»)
      const key = allTrims ? `${m.key}||${P.shamsiYear(p.year)}` : groupKey(p);
      if (!groups.has(key)) groups.set(key, { key, modelKey: m.key, label: m.label, trim: allTrims ? '' : m.trim, trimKey: allTrims ? '' : trimOf(p), year: P.shamsiYear(p.year), rawYear: p.year, list: [] });
      // an ad that says when it was seen: its price moved to today's level, and its weight by age
      let q = p;
      const ref = refOf(p);
      if (ref) {
        const age = Math.max(0, (now - ref) / DAY);
        const fx = idx.factor(p);
        q = { ...p, _w: 0.5 ** (age / HALF_LIFE), _age: age };
        if (fx && fx.f !== 1) { q.price = p.price * fx.f; q._f = fx.f; }
        if (bodyCache) bodyCache.set(q, condOf(p));
      }
      groups.get(key).list.push(q);
    }
    // the last 14 days (from the date of each price); a group with fewer than 8 ads looks back up to 30 days («تقریبی»)
    for (const g of groups.values()) {
      const recent = g.list.filter((q) => (q._age || 0) <= WINDOW_DAYS);
      if (recent.length >= WIDE_MIN || recent.length === g.list.length) g.list = recent;
      else for (const q of g.list) if (q._age != null) q._wide = true;
    }
    return groups;
  }

  /** The usual price of this ad: market (clean) → its mileage → its body. */
  function usualPrice(p, g) {
    let clean = g.marketRaw;
    if (p.mileage != null && g.medKm != null) clean = Math.min(clean * 1.2, Math.max(clean * 0.8, clean + g.perKm * (p.mileage - g.medKm)));
    return clean * condOf(p).factor;
  }

  /** Judge one ad against its market (built without the ad itself). */
  function judge(p, g) {
    const c = condOf(p);
    let expected = usualPrice(p, g);
    // its written options, as much as they are worth in this model's ads
    const opt = optionAdjust(p);
    expected *= opt.factor;
    // never more than today's new price of the same kind, less ~4% a year (Bama's daily list)
    const nc = g.newCar || null;
    const ceiling = newCarCeiling(p, nc);
    const capped = ceiling && expected > ceiling;
    if (capped) expected = ceiling;
    const discount = (expected - p.price) / expected;
    const reasons = [];
    const warnings = [];
    let score = discount;
    const basis = `بر اساس ${fa(g.n)} آگهی هم‌مدل، هم‌تیپ و هم‌سال`;
    const timeBasis = g.wide ? `، ${fa(WIDE_DAYS)} روز اخیر — بازهٔ زمانی تقریبی` : `، ${fa(WINDOW_DAYS)} روز اخیر`;
    if (g.timeNote) reasons.push(`قیمت‌های ${fa(g.timeNote.days)} روز پیش ${fa(Math.abs(g.timeNote.pct))}٪ ${g.timeNote.pct > 0 ? 'بالاتر' : 'پایین‌تر'} حساب شده‌اند (قیمت بازار این مدل تغییر کرده)`);
    if (capped) reasons.push(`قیمت معمول به قیمت صفر محدود شد: صفر ${nc.year} امروز ${priceFa(nc.max)}، منهای حدود ۴٪ برای هر سال`);
    if (discount > 0.005) reasons.push(`${fa(Math.round(discount * 100))}٪ زیر قیمت معمول (${priceFa(Math.round(expected))}، از روی ${basis}${timeBasis})`);
    else if (discount < -0.005) warnings.push(`${fa(Math.round(-discount * 100))}٪ گران‌تر از هم‌مدل‌ها`);
    if (opt.notes.length) reasons.push(`آپشن‌ها در قیمت معمول حساب شد (${opt.notes.join('، ')})`);
    if (p.mileage != null && g.medKm && p.mileage < g.medKm * 0.8) reasons.push(`کارکرد کم (${fa(Math.round(p.mileage / 1000))} هزار، معمول ${fa(Math.round(g.medKm / 1000))} هزار)`);

    // Body: already in the usual price; say so, and flag a seller who says two things.
    if (c.conflict) warnings.unshift(`در مشخصات «${c.spec[0]}» آمده، ولی در توضیحات نوشته: «${c.words.join('»، «')}»`);
    if (c.level === 'clean') reasons.push('بدنه سالم');
    else if (c.level) {
      const off = Math.round((1 - c.factor) * 100);
      warnings.push(`بدنه: ${c.label}${c.spec.length && !c.conflict ? ` («${c.spec[0]}»)` : ''} — قیمت معمولش ${fa(off)}٪ کمتر حساب شد`);
    }
    if (c.sheet) warnings.push('برگهٔ کارشناسی در عکس‌هاست — قبل از تماس ببینید');
    if (badness(p.engine) === 'bad') { score -= 0.1; warnings.push(`موتور: ${p.engine}`); }

    // Recent repairs and extras (لاستیک نو، تسمه تایم…) add a little; bad signs take away.
    const tags = P.valueTags ? P.valueTags(p) : [];
    score += P.valueBoost ? P.valueBoost(tags) : 0;
    const good = tags.filter((t) => !t.bad).map((t) => t.label);
    if (good.length) reasons.push(good.join('، '));
    for (const t of tags.filter((x) => x.bad)) warnings.push(t.label);

    const havaleh = isHavaleh(p);
    const buyAd = isBuyAd(p);
    const dealer = p.seller === 'dealer' || havaleh || buyAd || isTrader(p);
    if (buyAd) warnings.unshift('آگهی خرید یا دلالی است («خریدار…»، «بالاترین قیمت…»)، نه فروش همین ماشین؛ قیمتش واقعی نیست');
    if (havaleh) warnings.push('حواله است، نه ماشین تحویلی؛ احتمالاً واسطه یا نمایشگاه');
    else if (p.source === 'hamrah' || p.source === 'k45') warnings.push(`فروش از ${p.source === 'hamrah' ? 'همراه مکانیک' : 'خودرو۴۵'} (کارشناسی‌شده)`);
    else if (dealer) warnings.push('نمایشگاهی');
    else reasons.push('فروشنده شخصی');

    const installment = isInstallment(p);
    const tooCheap = discount > TOO_CHEAP;
    const accident = c.level === 'accident';
    if (installment) warnings.unshift('قیمت احتمالاً پیش‌پرداخت یا اقساطی است');
    // under half the usual price (3 billion → 300 million): not a bargain, the price is not real
    if (discount > ABSURD) warnings.unshift(`کمتر از نصف قیمت معمول (${fa(Math.round(discount * 100))}٪ پایین‌تر)؛ تقریباً حتماً پیش‌پرداخت، قسطی، قیمت اشتباه یا کلاهبرداری است`);
    else if (tooCheap) warnings.unshift('خیلی ارزان‌تر از بقیه؛ ممکن است تصادفی، پیش‌پرداخت یا کلاهبرداری باشد');
    if (accident) warnings.unshift('تصادفی یا ضربهٔ شاسی');
    const tip = tipConflict(p);
    if (tip) warnings.unshift(`در عنوان «تیپ ${fa(tip.title)}» آمده ولی در مشخصات «تیپ ${fa(tip.spec)}»؛ قیمت معمول شاید برای تیپ دیگری باشد`);
    // Far under the usual price: only an ad that says enough about itself is a special offer —
    // the body written in the specs (not «نامشخص»), a few words of description and photos, and
    // nothing above (accident, installment, dealer). Otherwise «با احتیاط», with the reason.
    const doubts = [];
    if (discount >= STRICT_MIN) {
      if (!c.spec.length) doubts.push('وضعیت بدنه در مشخصات نیامده');
      if (String(p.description || '').replace(/\s+/g, ' ').trim().length < 40) doubts.push('توضیحات خیلی کم است');
      if (Array.isArray(p.images) && p.images.length < 3) doubts.push('عکس کم دارد');
      if (c.level && c.level !== 'clean' && c.level !== 'minor' && c.level !== 'paint') doubts.push(`بدنه: ${c.label}`);
      // after the plainer reasons above (installment, accident…), which say more
      if (doubts.length) warnings.splice([installment, tooCheap, accident, tip].filter(Boolean).length, 0, `${fa(Math.round(discount * 100))}٪ زیر قیمت معمول است ولی ${doubts.join('، ')}؛ قبل از تماس با دقت بررسی کنید`);
    }
    const cheap = score >= DEAL_MIN;
    const caution = (installment || tooCheap || accident || doubts.length) && discount > DEAL_MIN;
    // (a verdict only comes from 5 or more ads of the same model, trim and year: see marketFor)
    // An ad that buys cars or whose trim is unsure is in no list.
    let level = null;
    if (buyAd || tip) level = null;
    else if (caution) level = 'caution';
    else if (cheap && dealer) level = 'dealer';
    else if (cheap) level = score >= HOT_MIN ? 'hot' : score >= SPECIAL_MIN ? 'good' : 'buy';
    return {
      model: g.key, peers: g.n, sure: true, approx: null, timeApprox: !!g.wide, timeNote: g.timeNote || null, installment, expected: Math.round(expected), discount, score,
      // what it was compared with: the asking prices (as if clean) and the usual mileage
      range: [Math.round(g.min), Math.round(g.max)], medKm: g.medKm, newCar: nc, capped: !!capped,
      // how spread the comparable prices are (middle half), and where «معقول» ends for this market:
      // 4% over the usual price, or the top of the middle half when the market itself is wider (≤8%)
      spread: g.q1 && g.q3 ? (g.q3 - g.q1) / g.marketRaw : null,
      fairTop: g.q3 ? Math.min(1.08, Math.max(ZONES.fair, g.q3 / g.marketRaw + 0.01)) : ZONES.fair,
      level, deal: level === 'hot' || level === 'good', goodBuy: level === 'buy', caution: level === 'caution', dealer,
      body: c, reasons, warnings, options: opt.notes.length ? { factor: opt.factor, notes: opt.notes } : null,
    };
  }

  /**
   * posts: parsed posts (token, price, year, mileage, brand, title, body, engine, chassis, seller, description).
   * Returns Map token → { model, peers, expected, discount, score, level, deal, caution, dealer, body, reasons[], warnings[] }
   * for every ad that has enough comparable ads. level: hot | good | dealer | caution | null.
   */
  // One model year newer is dearer by the model's own step, measured from its ads (the middle price
  // of neighbouring years, same trim, 3+ ads each); otherwise 5% (the middle of 22 measured pairs,
  // Nov 2026: 0–10%). Used only to bring other years' ads to this ad's year.
  const YEAR_STEP = 0.05;
  const yearSteps = new Map();
  function learnYearSteps(groups) {
    yearSteps.clear();
    const byTrim = new Map();
    for (const g of groups.values()) {
      if (g.list.length < 3) continue;
      const k = `${g.modelKey}|${trimOf(g.list[0])}`;
      if (!byTrim.has(k)) byTrim.set(k, new Map());
      byTrim.get(k).set(P.shamsiYear(g.year), median(g.list.map((p) => p.price / condOf(p).factor)));
    }
    const steps = new Map();
    for (const [k, ys] of byTrim) {
      const years = Array.from(ys.keys()).sort((a, b) => a - b);
      for (let i = 1; i < years.length; i++) {
        const s = (ys.get(years[i]) / ys.get(years[i - 1])) ** (1 / (years[i] - years[i - 1])) - 1;
        const mk = k.split('|')[0];
        if (!steps.has(mk)) steps.set(mk, []);
        steps.get(mk).push(s);
      }
    }
    for (const [mk, s] of steps) yearSteps.set(mk, Math.min(0.12, Math.max(0, median(s))));
  }

  // Options written in the ad («۴ گرم»، «پانوراما»، «فیس جدید»…): what each is worth is measured
  // per model from its own ads — each ad's price against the middle of its model, trim and year
  // (3+ ads), those that state the option against the rest. Used only with 4+ ads on each side,
  // 0–12% each, all together at most ±15%. An option not written in the ad changes nothing.
  const OPT_MIN = 4;
  const OPT_MAX = 0.12;
  const OPT_TOTAL = 0.15;
  const OPTION_FA = {
    heat4: '۴ گرم', cool: 'سردکن صندلی', panorama: 'پانوراما', sunroof: 'سانروف', sound: 'سیستم صوتی ویژه',
    memory: 'مموری صندلی', airbags8: '۸+ ایربگ', facelift: 'فیس جدید', full: 'فول',
  };
  const optionPremiums = new Map(); // model key → { feature: { r, share, yes, no } }
  function learnOptionPremiums(groups) {
    optionPremiums.clear();
    if (!P.optionFeatures) return;
    const byModel = new Map();
    for (const g of groups.values()) {
      if (g.list.length < 3) continue;
      const mid = median(g.list.map((p) => p.price / condOf(p).factor));
      if (!byModel.has(g.modelKey)) byModel.set(g.modelKey, []);
      for (const p of g.list) byModel.get(g.modelKey).push({ rel: p.price / condOf(p).factor / mid, f: P.optionFeatures(p) });
    }
    for (const [mk, rows] of byModel) {
      const out = {};
      for (const k of Object.keys(OPTION_FA)) {
        const yes = rows.filter((x) => x.f[k] === true);
        const no = rows.filter((x) => x.f[k] !== true);
        if (yes.length < OPT_MIN || no.length < OPT_MIN) continue;
        const r = median(yes.map((x) => x.rel)) / median(no.map((x) => x.rel));
        out[k] = { r: Math.min(1 + OPT_MAX, Math.max(1, r)), raw: r, share: yes.length / rows.length, yes: yes.length, no: no.length };
      }
      if (Object.keys(out).length) optionPremiums.set(mk, out);
    }
  }
  /**
   * How much this ad's written options move its usual price: { factor, notes[] }.
   * The market median already holds the usual share of each option, so an ad with it is
   * r^(1 − share) dearer, one that says it has not r^(−share) cheaper.
   */
  function optionAdjust(p) {
    const prem = optionPremiums.get(P.modelOf(p).key);
    if (!prem || !P.optionFeatures) return { factor: 1, notes: [] };
    const f = P.optionFeatures(p);
    const notes = [];
    const ups = [];
    const downs = [];
    for (const [k, v] of Object.entries(prem)) {
      if (f[k] == null || v.r <= 1.005) continue;
      const m = v.r ** ((f[k] ? 1 : 0) - v.share);
      (m >= 1 ? ups : downs).push(Math.log(m));
      const pc = Math.round((m - 1) * 100);
      if (pc) notes.push(`${OPTION_FA[k]}${f[k] ? '' : ' ندارد'}: ${pc > 0 ? '+' : '−'}${fa(Math.abs(pc))}٪`);
    }
    // options go together («فول» usually means «۴ گرم» and «مموری» too), so the biggest one
    // counts in full and the others at half — not each one again
    const sum = (a) => { a.sort((x, y) => Math.abs(y) - Math.abs(x)); return a.reduce((s, x, i) => s + (i ? x / 2 : x), 0); };
    let factor = Math.exp(sum(ups) + sum(downs));
    factor = Math.min(1 + OPT_TOTAL, Math.max(1 - OPT_TOTAL, factor));
    return { factor, notes };
  }

  // A verdict (the price bar, the percent, special offers, good buys, «با احتیاط») comes only from
  // DEAL_PEERS or more other ads of the same model, trim and year (Persian and Western years are one
  // year: shamsiYear), in the last 14 days — up to 30 when there are fewer, marked «بازهٔ زمانی تقریبی».
  // With fewer there is no verdict at all, only an approximate guide (information, never a category).
  const DEAL_PEERS = 5;
  // Mileage in the same range: within 50,000 km, or 75% of the larger of the two if that is more
  // (30,000 and 100,000 km are alike, 20,000 and 200,000 are not). An ad with no mileage written is kept.
  const comparableKm = (p, q) => p.mileage == null || q.mileage == null || Math.abs(p.mileage - q.mileage) <= Math.max(50000, 0.75 * Math.max(p.mileage, q.mileage));

  /** Ads of other model years with their prices moved to year `y` (Persian), by the model's own yearly step. */
  function movedTo(qs, y, modelKey) {
    const step = yearSteps.has(modelKey) ? yearSteps.get(modelKey) : YEAR_STEP;
    return qs.map((q) => {
      const c = { ...q, price: q.price * (1 + step) ** (y - P.shamsiYear(q.year)) };
      if (bodyCache) bodyCache.set(c, condOf(q));
      return c;
    });
  }
  /**
   * The approximate guide of a model and trim for a year with too few ads of its own: the middle price of
   * the same model and trim in the years ±2 (prices moved to `y`), or null. Information only:
   * { market, n, years: [first, last] (Persian), exact: how many ads of the year itself }.
   */
  function nearbyGuide(modelKey, trim, y, qs, exact) {
    const pool = qs.filter((q) => trimOf(q) === trim && Math.abs(P.shamsiYear(q.year) - y) <= 2);
    const g = guideFor(movedTo(pool, y, modelKey));
    if (!g.enough) return null;
    const ys = pool.map((q) => P.shamsiYear(q.year));
    return { market: g.market, n: g.n, years: [Math.min(...ys), Math.max(...ys)], exact };
  }

  /**
   * Last resort for a model + year with too few ads of its own trim: every trim of that model and year together, at least
   * WIDEN_MIN ads. Approximate and information only. { market, n, years, exact, allTrims: true } or null.
   */
  function widenedGuide(modelKey, y, qs, exact) {
    const pool = qs.filter((q) => P.shamsiYear(q.year) === y);
    const g = guideFor(pool, WIDEN_MIN);
    if (!g.enough) return null;
    return { market: g.market, n: g.n, years: [y, y], exact, allTrims: true };
  }

  /** The market one ad is judged against: { ...guide } from its exact group, or { insufficient, n, guide }. */
  function marketFor(p, exactList, modelList) {
    const y = P.shamsiYear(p.year);
    const own = (exactList || []).filter((q) => q.token !== p.token && comparableKm(p, q));
    const exact = guideFor(own);
    if (exact.enough && exact.n >= DEAL_PEERS) return exact;
    const others = (modelList || []).filter((q) => q.token !== p.token && comparableKm(p, q));
    return { insufficient: true, n: own.length, guide: nearbyGuide(P.modelOf(p).key, trimOf(p), y, others, own.length) || widenedGuide(P.modelOf(p).key, y, others, own.length) };
  }

  function computeDeals(posts, { now = Date.now(), newPrices = null, life = null, ignoreLife = false } = {}) {
    // ads saved before mileage in thousands was read right (parser.fixMileage)
    if (P.fixMileage) for (const p of posts) P.fixMileage(p, now);
    const groups = marketGroups(posts, now, false, life);
    learnYearSteps(groups);
    learnOptionPremiums(groups);
    const byModel = new Map();
    for (const g of groups.values()) {
      if (!byModel.has(g.modelKey)) byModel.set(g.modelKey, []);
      byModel.get(g.modelKey).push(...g.list);
    }
    const out = new Map();
    // ads with fewer than 5 of the same model, trim and year: no verdict, only the count and an approximate guide
    out.noVerdict = new Map();
    for (const p of posts) {
      if (!realPrice(p) || p.removed || !p.year) continue;
      const key = groupKey(p);
      const g0 = groups.get(key);
      const g = marketFor(p, g0 && g0.list, byModel.get(P.modelOf(p).key));
      if (g.insufficient) { out.noVerdict.set(p.token, { n: g.n, guide: g.guide }); continue; }
      const d = judge(p, { ...g, key, newCar: newCarFor(p, newPrices) });
      if (life) {
        // an ad not seen for a while is never an offer (its price may be gone); it still has its price bar
        d.life = lifeOf(p, now, life).status;
        if (d.life !== 'active' && !ignoreLife) { d.level = null; d.deal = false; d.goodBuy = false; d.caution = false; }
      }
      out.set(p.token, d);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // «قیمت‌یاب» — price guide for one model + trim + year (for a clean body).
  //   buyGood  : a quarter of the ads are cheaper (buying up to this is a good buy)
  //   market   : the middle price (median)
  //   sellList : what to write in your ad (a little above the middle, room to bargain)
  //   sellFast : a little under the middle, to sell quickly
  // ---------------------------------------------------------------------------
  /** Body condition of «ماشین خودم» → price factor (same factors as the ads). */
  const BODY_FACTORS = { clean: 1, scratches: P.BODY_LEVELS.minor.factor, paint: P.BODY_LEVELS.paint.factor, accident: P.BODY_LEVELS.accident.factor };

  /**
   * Price guide for every model + trim + year with enough ads.
   * posts: parsed posts (removed ones count too: they were on sale at that price).
   * Returns [{ key, modelKey, label, trim, year, ...guideFor }] sorted by model size, then year.
   */
  function priceGuide(posts, { now = Date.now(), allTrims = false, life = null } = {}) {
    const groups = marketGroups(posts, now, allTrims, life);
    learnYearSteps(groups);
    const sizes = new Map();
    for (const g of groups.values()) sizes.set(g.modelKey, (sizes.get(g.modelKey) || 0) + g.list.length);
    const byModel = new Map();
    for (const g of groups.values()) { if (!byModel.has(g.modelKey)) byModel.set(g.modelKey, []); byModel.get(g.modelKey).push(...g.list); }
    return Array.from(groups.values())
      .map((g) => {
        const own = guideFor(g.list);
        // too few ads of its own year: no numbers, only an approximate guide of the years around (info)
        const near = !own.enough && !allTrims ? nearbyGuide(g.modelKey, trimOf(g.list[0]), P.shamsiYear(g.year), byModel.get(g.modelKey) || [], g.list.length) : null;
        return { key: g.key, modelKey: g.modelKey, label: g.label, trim: g.trim, trimKey: g.trimKey, rawYear: g.rawYear, year: g.year, total: g.list.length, ...own, ...(near ? { nearby: near } : {}) };
      })
      .sort((a, b) => sizes.get(b.modelKey) - sizes.get(a.modelKey) || a.modelKey.localeCompare(b.modelKey)
        || Number(b.enough) - Number(a.enough) || b.year - a.year || b.n - a.n);
  }

  /** «ماشین خودم»: the guide adjusted for its mileage and body. */
  function myCarPrice(g, { mileage, body } = {}) {
    if (!g || !g.enough) return null;
    const f = BODY_FACTORS[body] || 1;
    let kmDelta = 0;
    if (mileage != null && g.medKm != null) kmDelta = g.perKm * (mileage - g.medKm);
    const adj = (n) => round5m(Math.min(n * 1.2, Math.max(n * 0.8, n + kmDelta)) * f);
    return { sellList: adj(g.sellList), sellFast: adj(g.sellFast), market: adj(g.market), buyGood: adj(g.buyGood) };
  }

  // ---------------------------------------------------------------------------
  // Best buys in a price range («جستجوی ماشین»): the same judgement as «پیشنهاد ویژه»
  // (pass its Map, or it is worked out here), filtered to the range. Cars without enough
  // comparables are listed apart, so the bot can gather their same-model ads.
  // ---------------------------------------------------------------------------
  function budgetPicks(posts, deals, { min, max, personalOnly = false, kmMax = null } = {}) {
    const judged = deals instanceof Map ? deals : computeDeals(posts);
    const inRange = posts.filter((p) => realPrice(p) && !p.removed && p.price <= max && p.price >= (min || 0)
      && (!personalOnly || (p.seller !== 'dealer' && !isHavaleh(p))) && (kmMax == null || p.mileage == null || p.mileage <= kmMax));
    const picks = [];
    const missing = new Map();
    for (const p of inRange) {
      const d = judged.get(p.token);
      if (!d) {
        const m = P.modelOf(p);
        const mk = `${m.key}|${p.year || ''}`;
        const x = missing.get(mk) || { modelKey: m.key, label: m.label, year: p.year || null, count: 0 };
        x.count++;
        missing.set(mk, x);
        continue;
      }
      picks.push({ token: p.token, post: p, ...d });
    }
    picks.sort((a, b) => Number(a.caution) - Number(b.caution) || b.score - a.score);
    return {
      total: inRange.length,
      picks,
      missing: Array.from(missing.values()).sort((a, b) => b.count - a.count),
    };
  }

  // ---------------------------------------------------------------------------
  // Buy advice for one ad, from its usual price (same model/trim/year, its km and body):
  //   great ≤ 8% under · good ≤ 3% under · fair up to 4% over · above that: expensive.
  // ---------------------------------------------------------------------------
  const ZONES = { great: 0.92, good: 0.97, fair: 1.04 };
  function priceVerdict(price, expected, fairTop = ZONES.fair) {
    if (!(price > 0) || !(expected > 0)) return null;
    const great = round5m(expected * ZONES.great);
    const good = round5m(expected * ZONES.good);
    const fair = round5m(expected * fairTop);
    // far under the usual price is not «عالی» but suspicious
    const zone = price < expected * (1 - TOO_CHEAP) ? 'suspect' : price <= great ? 'great' : price <= good ? 'good' : price <= fair ? 'fair' : 'high';
    return { zone, great, good, fair, expected: round5m(expected), diff: price - expected };
  }

  /**
   * How long a model's ads stayed on the market, from its archived ads (removed from the site, or
   * not seen for long): Map model key → { n, median } in days (3 ads or more).
   */
  function marketDays(ads, { now = Date.now(), life = null } = {}) {
    const by = new Map();
    for (const a of ads) {
      const p = a && a.post;
      if (!p || !p.year || lifeOf(a, now, life).status !== 'archived') continue;
      const start = p.publishedAt || a.firstSeenAt;
      const end = a.removed || seenAtOf(a);
      const days = start && end ? (end - start) / DAY : null;
      if (days == null || days < 0 || days > 365) continue;
      const k = P.modelOf(p).key;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(days);
    }
    const out = new Map();
    for (const [k, v] of by) if (v.length >= 3) out.set(k, { n: v.length, median: Math.round(median(v)) });
    return out;
  }
  // ---------------------------------------------------------------------------
  // The mileage label («کم‌کار / کارکرد معقول / پرکار»): against the median mileage of the active ads of
  // the same make + model + trim, ±1 year (5 or more); else against the car's age × 18,000 km a year.
  // «معقول» is 70% to 130% of that. Archived, zero-km and doubtful mileages never count in the median.
  // ---------------------------------------------------------------------------
  const USAGE_PER_YEAR = 18000;
  const USAGE_LOW = 0.7;
  const USAGE_HIGH = 1.3;
  const USAGE_PEERS = 5;
  /** The mileages of the live ads, by model + trim: { by: Map(key → [{ y (Persian year), km, token }]) }. */
  function usageIndex(posts, { now = Date.now(), life = null } = {}) {
    const by = new Map();
    for (const q of liveOnly(posts, now, life)) {
      if (!q || q.removed || !q.year || q.mileage == null || q.mileage < 1000 || isZeroKm(q)) continue;
      // doubtful: more than 60,000 km a year is a typing slip, not a car
      if (q.mileage / P.carAge(q, now) > 60000) continue;
      const k = `${P.modelOf(q).key}|${trimOf(q)}`;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push({ y: P.shamsiYear(q.year), km: q.mileage, token: q.token });
    }
    return { by };
  }
  /** { level: low | normal | high, label, perYear, base, basis: 'market' | 'age', n } for one ad, or null with no usable mileage. */
  function usageOf(index, p, now = Date.now()) {
    if (!p || p.mileage == null || p.mileage < 1000 || !p.year) return null;
    const age = P.carAge(p, now);
    const y = P.shamsiYear(p.year);
    const peers = ((index && index.by.get(`${P.modelOf(p).key}|${trimOf(p)}`)) || []).filter((x) => x.token !== p.token && Math.abs(x.y - y) <= 1);
    const market = peers.length >= USAGE_PEERS;
    const base = market ? median(peers.map((x) => x.km)) : age * USAGE_PER_YEAR;
    const r = p.mileage / base;
    const level = r < USAGE_LOW ? 'low' : r <= USAGE_HIGH ? 'normal' : 'high';
    return { level, label: level === 'low' ? 'کم‌کار' : level === 'normal' ? 'کارکرد معقول' : 'پرکار', perYear: Math.round(p.mileage / age), base: Math.round(base), basis: market ? 'market' : 'age', n: peers.length };
  }

  // ---------------------------------------------------------------------------
  // A price change, worded for the panel, the phone message and the host (the same rule in
  // host/lib/notify.php price_change): under 1% is no change; both prices with up to two decimals
  // (billions: «۱٫۹۴ ← ۱٫۸۶»); if they still read the same, the difference in millions («۸۰ میلیون ارزان‌تر شد»).
  // ---------------------------------------------------------------------------
  const PRICE_CHANGE_MIN = 0.01;
  /** { down, pct, from, to, same, text } for a change worth telling, or null (no price, same price, under 1%). */
  function priceChange(from, to) {
    if (!(from > 0) || !(to > 0) || from === to) return null;
    const pct = Math.abs(to - from) / from;
    if (pct < PRICE_CHANGE_MIN) return null;
    const down = to < from;
    const two = (v) => Math.round(v * 100) / 100;
    const show = (n) => (n >= 1e9 ? { v: two(n / 1e9), unit: 'میلیارد' } : { v: two(n / 1e6), unit: 'میلیون' });
    const a = show(from);
    const b = show(to);
    const fmt = (x) => `${Number(x.v).toLocaleString('fa-IR', { maximumFractionDigits: 2 })} ${x.unit}`;
    const same = a.unit === b.unit && a.v === b.v;
    const diffM = Math.max(1, Math.round(Math.abs(to - from) / 1e6));
    const num = (x) => Number(x.v).toLocaleString('fa-IR', { maximumFractionDigits: 2 });
    // «۱٫۹۴ ← ۱٫۸۶ میلیارد» (the unit once when it is the same)
    const text = same ? `${diffM.toLocaleString('fa-IR')} میلیون ${down ? 'ارزان‌تر' : 'گران‌تر'} شد` : a.unit === b.unit ? `${num(a)} ← ${num(b)} ${a.unit}` : `${fmt(a)} ← ${fmt(b)}`;
    return { down, pct, from: fmt(a), to: fmt(b), same, text };
  }

  /** The price index of every model: { series(scope), models(), factor(post) } (see buildIndex). */
  function priceIndex(posts, { now = Date.now(), life = null } = {}) {
    // the index is a history: the dated price samples of archived ads count too (they never touch
    // the current usual price, which stays live-only)
    learnGears(liveOnly(posts, now, life));
    return buildIndex(posts, now);
  }

  const api = { MIN_PRICE, MAX_PRICE, WIDEN_MIN, invalidPrice, realPrice, guideFor, DEAL_PEERS, priceChange, usageIndex, usageOf, lifeOf, cleanLife, LIFE_DEFAULT, LIST_DAYS, marketPost, seenAtOf, priceIndex, marketDays, WINDOW_DAYS, WIDE_DAYS, computeDeals, crossDuplicates, optionPremiums: () => optionPremiums, optionAdjust, OPTION_FA, trimKey, trimOf, kindOf, newCarFor, newCarCeiling, priceVerdict, ZONES, isInstallment, marketable: (p, now = Date.now()) => marketable(p, now), modelName, priceGuide, myCarPrice, budgetPicks, isHavaleh, isBuyAd, tipConflict, BODY_FACTORS, DEAL_MIN, SPECIAL_MIN, HOT_MIN, TOO_CHEAP, MARKET_DAYS };
  root.NojaDeals = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
