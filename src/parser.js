/*
 * Radyab — Divar car-ad parser.
 *
 * Divar changes its JSON shape from time to time, so instead of depending on
 * exact paths this parser walks the whole response and picks up anything that
 * looks like a `{title, value}` row (that is how Divar renders the spec rows:
 * کارکرد، مدل، رنگ، گیربکس، ...). Seller type (personal vs. dealer) is decided
 * from Divar's own business markers first and from description keywords last.
 *
 * Works both in the browser (attaches `NojaParser` to globalThis) and in Node
 * (module.exports) so it can be unit-tested.
 */
(function (root) {
  'use strict';

  const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

  function toEnDigits(input) {
    return String(input == null ? '' : input)
      .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
      .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
  }

  /** Lower-cased, Persian-normalized text used for matching. */
  // the same short texts (model names, trims, colors) come back thousands of times when the
  // panel judges every ad: they are kept (Nov 2026: this alone was a third of the time)
  const NORM_CACHE = new Map();
  function normalizeText(input) {
    const key = typeof input === 'string' ? input : String(input == null ? '' : input);
    const short = key.length <= 120;
    if (short) { const hit = NORM_CACHE.get(key); if (hit !== undefined) return hit; }
    const out = toEnDigits(key)
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[‌‏‎]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (short) {
      if (NORM_CACHE.size > 50000) NORM_CACHE.clear();
      NORM_CACHE.set(key, out);
    }
    return out;
  }

  /**
   * "۶۵۰٬۰۰۰٬۰۰۰ تومان" -> 650000000, "۱٫۲ میلیارد" -> 1200000000,
   * "توافقی" -> null.
   */
  function parseNumber(input) {
    if (typeof input === 'number') return Number.isFinite(input) ? input : null;
    let s = toEnDigits(input);
    if (!s) return null;
    s = s.replace(/[٬،,\s]/g, '').replace(/٫/g, '.');
    const m = s.match(/\d+(?:\.\d+)?/);
    if (!m) return null;
    let n = parseFloat(m[0]);
    if (/میلیارد/.test(s)) n *= 1e9;
    else if (/میلیون/.test(s)) n *= 1e6;
    else if (/هزار/.test(s) && n < 1e5) n *= 1e3;
    return Math.round(n);
  }

  /** "97" -> 1397, "02" -> 1402, "1397" -> 1397, "2018" -> 2018. */
  function normalizeYear(input) {
    const n = parseNumber(input);
    if (n == null) return null;
    if (n < 100) return n <= 20 ? 1400 + n : 1300 + n;
    return n;
  }

  // ---------- dates ----------
  const FA_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];

  /** Jalali (Persian) date -> [gy, gm, gd]. */
  function jalaliToGregorian(jy, jm, jd) {
    jy += 1595;
    let days = -355668 + 365 * jy + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4) + jd + (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
    let gy = 400 * Math.floor(days / 146097);
    days %= 146097;
    if (days > 36524) {
      days -= 1;
      gy += 100 * Math.floor(days / 36524);
      days %= 36524;
      if (days >= 365) days += 1;
    }
    gy += 4 * Math.floor(days / 1461);
    days %= 1461;
    if (days > 365) {
      gy += Math.floor((days - 1) / 365);
      days = (days - 1) % 365;
    }
    let gd = days + 1;
    const leap = (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
    const months = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let gm = 0;
    while (gm < 12 && gd > months[gm]) { gd -= months[gm]; gm++; }
    return [gy, gm + 1, gd];
  }

  /** «۱۷ آبان ۱۴۰۵، ۲۲:۵۶» (Tehran time) -> epoch ms, or null. */
  function parseFaDateTime(text) {
    const s = toEnDigits(text).replace(/[‌‏‎]/g, ' ');
    const m = s.match(/(\d{1,2})\s*(فروردین|اردیبهشت|خرداد|تیر|مرداد|شهریور|مهر|آبان|آذر|دی|بهمن|اسفند)\s*(\d{4})(?:\D+(\d{1,2}):(\d{2}))?/);
    if (!m) return null;
    const [gy, gm, gd] = jalaliToGregorian(Number(m[3]), FA_MONTHS.indexOf(m[2]) + 1, Number(m[1]));
    // Iran has no daylight saving time since 1401: always UTC+03:30.
    return Date.UTC(gy, gm - 1, gd, Number(m[4] || 0), Number(m[5] || 0)) - 3.5 * 3600000;
  }

  /** «۲ ساعت پیش در …» seen at time `at` -> approximate epoch ms, or null. */
  function parseRelativeAgo(text, at) {
    const s = toEnDigits(text || '');
    const MIN = 60000;
    const unit = { دقیقه: MIN, ساعت: 60 * MIN, روز: 1440 * MIN, هفته: 7 * 1440 * MIN, ماه: 30 * 1440 * MIN, سال: 365 * 1440 * MIN };
    const m = s.match(/(\d+)\s*(دقیقه|ساعت|روز|هفته|ماه|سال)\s*پیش/);
    if (m) return at - Number(m[1]) * unit[m[2]];
    // «یک ماه پیش»، «دو هفته پیش»، «هفتهٔ پیش»، «ماه پیش»، «بیش از یک ماه پیش»
    const words = { یک: 1, دو: 2, سه: 3, چهار: 4, پنج: 5, شش: 6, هفت: 7, هشت: 8, نه: 9, ده: 10 };
    const w = s.match(/(?:(یک|دو|سه|چهار|پنج|شش|هفت|هشت|نه|ده)\s*)?(دقیقه|ساعت|روز|هفته|ماه|سال)[ٔه‌\s]*پیش/);
    if (w && !/(دقایقی|ربع ساعت|نیم ساعت)\s*پیش/.test(s)) {
      const n = w[1] ? words[w[1]] : 1;
      return at - n * unit[w[2]] - (/بیش از|بیشتر از/.test(s) ? unit[w[2]] : 0);
    }
    if (/لحظاتی پیش|همین الان/.test(s)) return at;
    if (/دقایقی پیش/.test(s)) return at - 5 * MIN;
    if (/ربع ساعت پیش/.test(s)) return at - 15 * MIN;
    if (/نیم ساعت پیش/.test(s)) return at - 30 * MIN;
    if (/پریروز/.test(s)) return at - 2 * 1440 * MIN;
    if (/دیروز/.test(s)) return at - 1440 * MIN;
    return null;
  }

  /** Place part of «۲ ساعت پیش در تهران، شهرری» -> «تهران، شهرری». */
  function placeOf(subtitle) {
    const s = String(subtitle || '').trim();
    const m = s.match(/(?:پیش|دیروز|پریروز)\s+در\s+(.+)$/) || s.match(/^در\s+(.+)$/);
    return m ? m[1].trim() : s;
  }

  // ---------- value tags: recent repairs and extras that make a car worth a little more ----------
  // Each rule: words in the title/description, a short label, and roughly how much it adds to the
  // price (share of the price). Bad signs subtract. The total is capped, so extras never decide alone.
  const VALUE_RULES = [
    { key: 'tires', label: 'لاستیک نو', worth: 0.01, re: /لاستیک(?:\s*ها)?\s*(?:نو|تازه|صفر|۹۰|90|۹۵|95|تازه\s*عوض)|(?:۴|4|چهار)\s*حلقه\s*لاستیک\s*نو|لاستیک\s*(?:تعویض\s*شده|تازه\s*تعویض)/ },
    { key: 'timing', label: 'تسمه تایم تازه', worth: 0.01, re: /تسمه\s*تایم\s*(?:نو|تازه|تعویض|عوض)|(?:تعویض|عوض)\s*تسمه\s*تایم/ },
    { key: 'clutch', label: 'دیسک و صفحه نو', worth: 0.008, re: /دیسک\s*(?:و\s*)?صفحه\s*(?:نو|تازه|تعویض|عوض)|کلاچ\s*(?:نو|تعویض)/ },
    { key: 'battery', label: 'باتری نو', worth: 0.004, re: /باطری\s*(?:نو|تازه)|باتری\s*(?:نو|تازه)/ },
    { key: 'shocks', label: 'کمک‌فنر نو', worth: 0.005, re: /کمک\s*(?:فنر)?\s*(?:ها)?\s*(?:نو|تازه|تعویض)/ },
    { key: 'brakes', label: 'لنت نو', worth: 0.003, re: /لنت\s*(?:ها)?\s*(?:نو|تازه|تعویض)/ },
    { key: 'service', label: 'سرویس کامل', worth: 0.004, re: /سرویس\s*(?:کامل|دوره\s*ای)\s*(?:شده|انجام)|روغن\s*(?:و\s*)?فیلتر\s*(?:تازه|تعویض|عوض)/ },
    { key: 'sunroof', label: 'سانروف', worth: 0.01, re: /سان\s*روف|ساندروف/ },
    { key: 'rims', label: 'رینگ اسپرت', worth: 0.005, re: /رینگ\s*(?:و\s*لاستیک\s*)?اسپرت/ },
    { key: 'media', label: 'پخش تصویری', worth: 0.003, re: /پخش\s*تصویری|مانیتور|اندروید\s*(?:پلیر|ضبط)?/ },
    { key: 'sensor', label: 'دوربین/سنسور دنده‌عقب', worth: 0.003, re: /(?:سنسور|دوربین)\s*(?:دنده\s*)?عقب/ },
    { key: 'one-owner', label: 'دست اول', worth: 0.005, re: /دست\s*اول|تک\s*برگ|تک\s*مالک/ },
    // bad signs
    { key: 'tires-bad', label: 'لاستیک نیاز به تعویض', worth: -0.01, bad: true, re: /لاستیک\s*(?:ها)?\s*(?:نیاز|احتیاج)\s*به\s*تعویض|نیاز\s*به\s*(?:تعویض\s*)?لاستیک/ },
    { key: 'oil', label: 'روغن‌سوزی', worth: -0.04, bad: true, re: /روغن\s*سوز(?:ی)?|دود\s*آبی/ },
    { key: 'repair', label: 'نیاز به تعمیر', worth: -0.03, bad: true, re: /نیاز\s*به\s*(?:تعمیر|صافکاری|موتور)|نیاز\s*به\s*کار\s*(?:دارد|داره)/ },
  ];
  const VALUE_CAP = 0.05;

  /** Value tags of an ad: [{ key, label, worth, bad }]. From title, description and Divar's spec rows. */
  // ---------- options of the car, from the ad's text ----------
  // Sellers write options in their own words («۴گرم ۲ سرد», «دو گرمکن دو سردکن», «۱۰ ایربگ»,
  // «سقف پانوراما», «فیس ۲۰۱۴»). Read into { key: value }; what is not written is unknown (not «no»),
  // «بدون گرمکن» is «no».
  const NUMW = { یک: 1, دو: 2, سه: 3, چهار: 4, پنج: 5, شش: 6, هشت: 8, ده: 10 };
  const num = (s) => (s == null ? null : NUMW[s] || Number(s) || null);
  // a count on its own (not the end of «1394» or of a word)
  const N = '(?<!\\d)(\\d{1,2}|(?<![\\u0600-\\u06FF])(?:یک|دو|سه|چهار|پنج|شش|هشت|ده))';
  const OPTION_RULES = [
    // seats heated / cooled, with or without a count
    { key: 'heat', re: new RegExp(`${N}\\s*(?:صندلی\\s*)?گرم\\s*(?:کن)?(?![\\u0600-\\u06FF])`), val: (m) => num(m[1]) },
    { key: 'heat', re: /گرم\s*کن\s*(?:صندلی|صندلیها|صندلی ها)|صندلی(?:\s*ها)?\s*(?:\S+\s*)?گرم\s*کن/, val: () => true },
    { key: 'cool', re: new RegExp(`${N}\\s*(?:صندلی\\s*)?سرد\\s*(?:کن)?(?![\\u0600-\\u06FF])`), val: (m) => num(m[1]) },
    { key: 'cool', re: /سرد\s*کن\s*(?:صندلی|صندلیها|صندلی ها)?|گرم\s*کن\s*و\s*سرد\s*کن/, val: () => true },
    { key: 'heat', re: /بدون\s*(?:صندلی\s*)?گرم\s*کن/, val: () => false },
    { key: 'cool', re: /بدون\s*(?:صندلی\s*)?سرد\s*کن/, val: () => false },
    { key: 'airbags', re: /(\d{1,2})\s*(?:تا\s*)?(?:ایر\s*بگ|ایر\s*بک|کیسه\s*هوا)/, val: (m) => Number(m[1]) },
    { key: 'panorama', re: /پانوراما|پانورامیک/, val: () => true },
    { key: 'sunroof', re: /سان\s*روف|سقف\s*شیشه/, val: () => true },
    { key: 'sound', re: /اینفینیتی|infinity|jbl|بوز(?![؀-ۿ])|bose|هارمن|harman|مارک\s*لوینسون/, val: () => true },
    { key: 'memory', re: /مموری|حافظه\s*(?:دار\s*)?صندلی/, val: () => true },
    { key: 'powerSeats', re: /صندلی(?:\s*ها|\s*های)?\s*(?:جلو\s*)?برقی|برقی\s*صندلی/, val: () => true },
    { key: 'wheelHeat', re: /گرم\s*کن\s*فرمان|فرمان\s*گرم\s*کن/, val: () => true },
    { key: 'paddles', re: /شیفتر|پدال\s*شیفت/, val: () => true },
    { key: 'facelift', re: /فیس\s*(?:لیفت)?\s*(?:کامل\s*)?(20\d\d|13\d\d|14\d\d)?/, val: (m) => (m[1] ? Number(m[1]) : true) },
    // «فول» as a word of its own («سندفول» is about the papers)
    { key: 'full', re: /(?<![؀-ۿ])نیمه\s*فول/, val: () => 'half' },
    { key: 'full', re: /(?<![؀-ۿ])فول(?:\s*آپشن)?(?![؀-ۿ])|تمام\s*آپشن/, val: () => 'full' },
    { key: 'sub', re: /(?:^| )ساب(?: |$)|ساب\s*ووفر/, val: () => true },
    { key: 'camera', re: /دوربین/, val: () => true },
    { key: 'cruise', re: /کروز/, val: () => true },
    { key: 'keyless', re: /استارت\s*(?:دکمه|هوشمند)|کی\s*لس|بدون\s*سوئیچ|استارت\s*استاپ/, val: () => true },
  ];
  const optCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function optionsOf(post) {
    if (!post) return {};
    if (optCache && optCache.has(post)) return optCache.get(post);
    const text = normalizeText(`${post.title || ''} ${post.description || ''}`).replace(/[.،,؛:|✅☑️•\-]+/g, ' ');
    const out = {};
    for (const r of OPTION_RULES) {
      if (out[r.key] != null) continue;
      const m = text.match(r.re);
      if (!m) continue;
      const before = text.slice(Math.max(0, m.index - 8), m.index);
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 10);
      // «بدون گرمکن»، «سانروف ندارد»
      const no = /بدون\s*$/.test(before) || /^\s*(?:ندارد|نداره|نیست)/.test(after);
      out[r.key] = no ? false : r.val(m);
    }
    if (optCache) optCache.set(post, out);
    return out;
  }
  const OPTION_LABEL = {
    heat: (v) => (v === true ? 'گرمکن صندلی' : `${toFaDigits(v)} گرم`),
    cool: (v) => (v === true ? 'سردکن صندلی' : `${toFaDigits(v)} سرد`),
    airbags: (v) => `${toFaDigits(v)} ایربگ`,
    panorama: () => 'پانوراما', sunroof: () => 'سانروف', sound: () => 'سیستم صوتی ویژه', memory: () => 'مموری صندلی',
    powerSeats: () => 'صندلی برقی', wheelHeat: () => 'گرمکن فرمان', paddles: () => 'شیفتر', sub: () => 'ساب',
    facelift: (v) => (v === true ? 'فیس جدید' : `فیس ${toFaDigits(v)}`),
    full: (v) => (v === 'half' ? 'نیمه‌فول' : 'فول'), camera: () => 'دوربین', cruise: () => 'کروز', keyless: () => 'استارت دکمه‌ای',
  };
  /** The options an ad states, as short labels («۴ گرم», «۲ سرد», «پانوراما» …). */
  function optionLabels(post) {
    const o = optionsOf(post);
    return Object.keys(OPTION_LABEL).filter((k) => o[k] != null && o[k] !== false && o[k] !== 0).map((k) => ({ key: k, label: OPTION_LABEL[k](o[k]) }));
  }
  /**
   * Yes/no features of an ad for pricing: true (stated), false (stated not there), null (not stated).
   * More heated / cooled seats count as a feature of their own («۴ گرم» against «۲ گرم»).
   */
  function optionFeatures(post) {
    const o = optionsOf(post);
    const yes = (v) => (v == null ? null : v !== false && v !== 0);
    return {
      heat4: o.heat == null ? null : typeof o.heat === 'number' ? o.heat >= 4 : null,
      cool: yes(o.cool),
      panorama: yes(o.panorama),
      sunroof: yes(o.sunroof),
      sound: yes(o.sound),
      memory: yes(o.memory),
      airbags8: o.airbags == null ? null : o.airbags >= 8,
      facelift: yes(o.facelift),
      full: o.full == null ? null : o.full === 'full',
    };
  }

  function valueTags(post) {
    const text = normalizeText(`${post.title || ''} ${post.description || ''}`);
    const out = [];
    for (const r of VALUE_RULES) {
      const m = text.match(r.re);
      if (!m) continue;
      // «لاستیک نو نیست»، «سانروف ندارد» mean the opposite
      if (/^\s*(?:ن(?:یست|دارد|داره|دارم|میخواد)|ندارد)/.test(text.slice(m.index + m[0].length, m.index + m[0].length + 12))) continue;
      out.push({ key: r.key, label: r.label, worth: r.worth, bad: !!r.bad });
    }
    // Third-party insurance from the spec row («۱۰ ماه»): long is worth a little, none costs a little.
    const ins = post.insurance ? parseNumber(post.insurance) : null;
    if (ins != null && ins >= 9) out.push({ key: 'insurance', label: `بیمهٔ ${toFaDigits(ins)} ماه`, worth: 0.004, bad: false });
    else if (post.insurance && (/ندارد|تمام|۰|^0/.test(post.insurance) || ins === 0)) out.push({ key: 'insurance-none', label: 'بیمه ندارد', worth: -0.006, bad: true });
    return out;
  }

  /** How much the tags add (or take) as a share of the price, capped at ±5%. */
  function valueBoost(tags) {
    const sum = (tags || []).reduce((s, t) => s + t.worth, 0);
    return Math.max(-VALUE_CAP * 2, Math.min(VALUE_CAP, sum));
  }

  function toFaDigits(n) { return String(n).replace(/\d/g, (d) => FA_DIGITS[d]); }

  // ---------- body condition: paint, replaced parts, damage ----------
  // Read from Divar's spec rows AND the title/description: sellers often pick «سالم» in the specs
  // and then write «دو تیکه رنگ» in the text. The worst one counts, and a mismatch is flagged.
  // Levels, from best to worst. `factor` is the usual price of such a car against a clean one,
  // measured on Tehran asking prices (Nov 2026, same model/trim, year and km held equal):
  // 1–2 pieces painted 6–13% under, several pieces / two-tone / accident about 19–21% under.
  // Price factor of each body level against a clean car of the same trim, year and km. Re-measured
  // on 1,200 ads (Nov 2026: minor ≈1.00 n=47, paint 0.97 n=20, replaced 0.97 n=6, paintMany 0.79 n=4,
  // accident 0.88 n=12) and set halfway from the first estimate, as sellers of damaged cars ask
  // optimistically and the samples are still small.
  const BODY_LEVELS = {
    clean: { rank: 0, label: 'بدنه سالم', factor: 1 },
    minor: { rank: 1, label: 'خط و خش / صافکاری بی‌رنگ', factor: 0.99 },
    paint: { rank: 2, label: 'رنگ‌شدگی ۱ تا ۲ قطعه', factor: 0.95 },
    paintMany: { rank: 3, label: 'رنگ‌شدگی چند قطعه', factor: 0.84 },
    replaced: { rank: 3, label: 'قطعهٔ تعویضی', factor: 0.95 },
    twoTone: { rank: 4, label: 'دوررنگ', factor: 0.8 },
    full: { rank: 5, label: 'تمام‌رنگ', factor: 0.76 },
    accident: { rank: 6, label: 'تصادفی / ضربهٔ شاسی', factor: 0.85 },
  };
  // The body condition set by hand for one ad (crm.bodyCondition). It wins over anything read from the text.
  // key → [label, level of BODY_LEVELS it counts as]
  const BODY_MANUAL = {
    clean: ['بی‌رنگ', 'clean'],
    partial_paint: ['رنگ‌شدگی جزئی', 'paint'],
    full_paint: ['تمام‌رنگ', 'full'],
    chassis_hit: ['شاسی ضربه‌خورده', 'accident'],
    replaced_parts: ['قطعه تعویضی', 'replaced'],
  };
  const NUM_WORDS = { یک: 1, یه: 1, دو: 2, سه: 3, چهار: 4, چار: 4, پنج: 5, شش: 6, چند: 3, نیم: 1 };
  const PART = '(?:گلگیر|گل گیر|درب|کاپوت|سقف|صندوق|درب صندوق|ستون|رکاب|درب موتور|درب عقب|درب جلو|پشت آمپر)(?:\\s*(?:ها|های))?(?:\\s*(?:جلو|عقب|راننده|شاگرد|چپ|راست|سمت راننده|سمت شاگرد))?';
  // [regex, level]. Text is normalizeText()-ed (Latin digits, ZWNJ → space).
  const BODY_TEXT_RULES = [
    [/(?:شاسی|سینی|اتاق|اطاق)\s*(?:\S+\s*){0,2}?(?:ضربه|جوش|تعمیر|خورده|تعویض|رنگ)|(?:اتاق|اطاق)\s*(?:عوض|تعویض)|ضربه\s*(?:ی\s*)?(?:ترافیکی|شاسی)|ترافیکی|تصادفی|تصادف\s*(?:داشته|کرده|سنگین|جزئی|جزیی|از)|اوراقی|چپ\s*کرده|چپی/, 'accident'],
    // the car's frame at the front or back («سینی سرشاسی سمت شاگرد و پل رادیات خوردگی دارد»): a
    // few words may come between, within one sentence (audit, Nov 2026: read as scratches before)
    [/(?:سر\s*شاسی|شاسی|سینی|پل\s*(?:رادیات|جلو|عقب)|کف\s*صندوق)\s*(?:[^\s.،:!؟]+\s*){0,5}?(?:ضربه|جوش|تعمیر|خوردگی|خورد|خورده)/, 'accident'],
    [/تمام\s*رنگ|فول\s*رنگ|کامل\s*رنگ/, 'full'],
    [/دور\s*رنگ/, 'twoTone'],
    // «۲ تیکه رنگ»، also «۳ الی ۴ لکه رنگ» / «سه چار لکه» (the larger number counts)
    // (one or two digits only: «فیس 2014، 2 تیکه رنگ» is two spots, not 2014)
    // (where on the car may come between: «سه تیکه جلو رنگ»، «دو تیکه سمت راننده رنگ»)
    [/(?<!\d)(\d{1,2}|یک|یه|دو|سه|چهار|چار|پنج|شش|چند|نیم)(?:\s*(?:الی|تا|یا|-|\/|و)?\s*(\d{1,2}|دو|سه|چهار|چار|پنج|شش))?\s*(?:تا\s*)?(?:تیکه|تکه|لکه|قطعه|جا|ناحیه|درب|در|گلگیر)\s*(?:ی\s*)?(?:(?:جلو|عقب|راننده|شاگرد|چپ|راست|سمت|بغل|کنار|طرف|و)\s*){0,3}(?:رنگ|تعویض)/, 'count'],
    [new RegExp(`${PART}\\s*(?:\\S+\\s*){0,3}?(?:تعویض|تعویضی|عوض)`), 'replaced'],
    [/تعویضی/, 'replaced'],
    [new RegExp(`${PART}\\s*(?:\\S+\\s*)?(?:رنگ|لکه)`), 'paint'],
    [/لکه\s*رنگ|رنگ\s*(?:داره|دارد|داری|شده|خورده|داشته)|صافکاری\s*(?:و\s*)?رنگ|بتونه/, 'paint'],
    [/خط\s*و\s*خش|خط\s*خش|لیسه|صافکاری\s*(?:بی|بدون)\s*رنگ|صافکاری/, 'minor'],
  ];
  // «بدون رنگ و تعویضی»، «بی‌رنگ»، «رنگ نداره»، «تصادف نداشته» mean the opposite.
  // whole words only: the «نه» at the end of «هیچگونه» is not «no»
  // A «بدون» list goes on with «و»: «بدون هیچگونه رنگ ولکه وغوری وصافکاری» — every item of it
  // is «no» (up to three words, then words that start with «و», but not «ولی»/«وگرنه»).
  // Never past a comma or full stop: «بی خط و خش، گلگیر جلو رنگ» has paint.
  // The long form only when the word itself is joined on with «و» («… وغوری وصافکاری»), so
  // «بدون سر و صدا و ایراد دو سه لکه رنگ داره» still has paint.
  // (letters only before «بدون»: «،بدون» after a comma is still «بدون»)
  const BODY_NEG_BEFORE = /(?<![ء-يپچژکگی])و?(?:بدون|بی|فاقد|عدم|نه|هیچ)\s*(?:(?:[^\s،,.؛;!؟?]+\s*){0,3}|(?:[^\s،,.؛;!؟?]+\s*){0,3}(?:و(?!لی|لیکن|گرنه)\s*[^\s،,.؛;!؟?]+\s*){1,6}و\s*)$/;
  // a list of body words only, even with commas: «بدون رنگ ،لیسه ، خط و خش و قلمگیری»
  // (only for a defect word itself, not a named part: «بی خط و خش، گلگیر جلو رنگ» has paint; and
  // not when it is said where or how much: «بدون رنگ، لیسه جزئی درب» has a scuff — DEFECT_AFTER)
  const BODY_NEG_DEFECTS = /(?<![ء-يپچژکگی])و?(?:بدون|بی|فاقد|هیچ)(?:گونه)?(?:\s*[،,]|\s*و(?![ء-يپچژکگی])|\s*(?:رنگ|رنگی|لیسه|خط|خش|وخش|صافکاری|تعویض|تعویضی|ضربه|قلمگیری|لکه|ولکه|تصادف|غوری|وغوری|pdr|پی|دی|ار)(?![ء-يپچژکگی]))+\s*$/;
  const DEFECT_WORD = /^(?:رنگ|لیسه|خط|صافکاری|لکه|قلمگیری|بتونه)/;
  const DEFECT_AFTER = /^\s*(?:جزئی|جزیی|کوچک|ریز|دارد|داره|داشته|روی|رو|سمت|در|درب|گلگیر|کاپوت|سپر|صندوق|سقف)/;
  const BODY_NEG_AFTER = /^\s*(?:و\s*\S+\s*)?(?:هم\s*|اصلا\s*)?(?:ن(?:داره|دارد|داشته|یست|خورده|شده|دیده)|ندارد|کاملا\s*سالم|سالم)/;
  // the phrase goes on as a list («… یا …») that ends in «وجود ندارد / نداره / نیست», with no «دارد» before it
  const BODY_LIST_NEG = /^\s*(?:یا|و|،)(?:(?!(?:^|\s)(?:دارد|داره|ولی|اما)(?:[\s.،!؟?]|$))[^!؟?])*?(?:وجود\s*)?(?:ندارد|نداره|نیست|ندیده|نخورده)/;
  // Words a dealership writes about its stock or terms, not about this car.
  const BODY_NOISE = /رنگ\s*بندی|رنگبندی|تنوع\s*(?:در\s*)?(?:انتخاب\s*)?رنگ|رنگ\s*های\s*(?:متنوع|مختلف)|رنگ\s*دلخواه|(?:بدنه|بیمه\s*بدنه)\s*و\s*رنگ|کارشناسی\s*(?:فنی|بدنه|رنگ)|(?:ضمانت|تخفیف|بیمه)\s*(?:\S+\s*)?(?:رنگ|بدنه)|(?:تعویضی|تعویض)\s*(?:ها\s*)?[(\s]*(?:دیسک|صفحه|لنت|تسمه|روغن|فیلتر|باطری|باتری|لاستیک|کلاچ|شمع|واتر|پمپ)/;
  // (the last: replaced wear parts — «تعویضی‌ها (دیسک و صفحه…)» — not body panels)
  // (until Nov 2026 any «بیمه» nearby hid the paint: «کامل رنگ، بیمه تا برج ۱۲» read as clean)
  // «برگه کارشناسی گذاشتم»: the inspection sheet is in the photos (the bot does not read photos).
  const SHEET_RE = /(?:برگه|برگ|فرم|عکس|تصویر)\s*(?:ی\s*)?(?:ها\s*ی?\s*)?کارشناسی/;

  function levelOfSpec(body, chassis) {
    const b = normalizeText(body);
    const c = normalizeText(chassis);
    const out = [];
    if (/ضربه|رنگ ?شده|تعمیر|جوش/.test(c)) out.push({ level: 'accident', text: chassis });
    if (!b || /تعیین ?نشده/.test(b)) return out;
    if (/^سالم/.test(b)) out.push({ level: 'clean', text: body });
    else if (/تصادفی|اوراقی/.test(b)) out.push({ level: 'accident', text: body });
    else if (/تمام ?رنگ/.test(b)) out.push({ level: 'full', text: body });
    else if (/دور ?رنگ/.test(b)) out.push({ level: 'twoTone', text: body });
    else if (/رنگ ?شدگی|رنگ شده/.test(b)) {
      const n = Number((b.match(/(\d+)/) || [])[1]) || 1;
      out.push({ level: n >= 3 ? 'paintMany' : 'paint', text: body, count: n });
    } else if (/خط|خش|صافکاری|بی ?رنگ/.test(b)) out.push({ level: 'minor', text: body });
    // expert reports (همراه مکانیک، خودرو۴۵) also count replaced panels: «…، تعویض ۲ قطعه»
    if (/تعویض/.test(b)) out.push({ level: 'replaced', text: body });
    return out;
  }

  /** Paint / replacement / damage words in a text: [{ level, text, count }]. */
  function bodyWordsIn(raw) {
    // common spellings: «رنک» for «رنگ», «زربه» for «ضربه», «۳الی۴لکه» run together
    const text = normalizeText(raw).replace(/رنک/g, 'رنگ').replace(/زربه/g, 'ضربه')
      .replace(/(\d)(?=[؀-ۿ])/g, '$1 ').replace(/([؀-ۿ])(?=\d)/g, '$1 ');
    const found = [];
    for (const [re0, kind] of BODY_TEXT_RULES) {
      const re = new RegExp(re0.source, 'g');
      let m;
      while ((m = re.exec(text))) {
        const at = m.index;
        const end = at + m[0].length;
        const before = text.slice(Math.max(0, at - 48), at); // long enough for a «بدون … و … و …» list
        const around = text.slice(Math.max(0, at - 20), end + 20);
        if (BODY_NEG_BEFORE.test(before) || BODY_NEG_AFTER.test(text.slice(end, end + 16))) continue;
        if (DEFECT_WORD.test(m[0]) && BODY_NEG_DEFECTS.test(before) && !DEFECT_AFTER.test(text.slice(end, end + 12))) continue;
        // a list said «no» at its end: «کوچک‌ترین زدگی یا خط و خش یا … روی بدنه وجود نداره»
        if (BODY_LIST_NEG.test(text.slice(end, end + 80).split('\n')[0])) continue;
        if (BODY_NOISE.test(around)) continue;
        // «سینی پلمپ بدون رنگ»: the phrase itself says it is fine
        if (/بدون|فاقد|پلمپ|پلمب|سالم|\sبی\s|بیرنگ/.test(` ${m[0]} `)) continue;
        // «گلگیر عقب تمام رنگ» is one part painted, not the whole car
        if (kind === 'full' && new RegExp(`${PART}\\s*(?:\\S+\\s*){0,2}$`).test(before)) {
          if (!found.some((f) => at < f.end && end > f.at)) found.push({ level: 'paint', text: text.slice(at, end), at, end });
          continue;
        }
        // a phrase already taken by a stronger rule («دو تیکه رنگ» is not also «رنگ داره»)
        if (found.some((f) => at < f.end && end > f.at)) continue;
        let level = kind;
        let count;
        if (kind === 'count') {
          // more than 12 is not a number of spots but a model year or the like («مدل 96 گلگیر
          // سمت عقب رنگ»): one painted part
          const n = (s) => { const v = s == null ? 0 : /^\d+$/.test(s) ? Number(s) : NUM_WORDS[s] || 1; return v > 12 ? 1 : v; };
          count = Math.max(n(m[1]), n(m[2])) || 1;
          level = /تعویض/.test(m[0]) ? 'replaced' : count >= 3 ? 'paintMany' : 'paint';
        }
        found.push({ level, text: text.slice(at, end), count, at, end });
      }
    }
    return found.map(({ level, text: t, count }) => ({ level, text: t, count }));
  }

  /**
   * Body condition of an ad from specs + title + description:
   * { level, label, factor, rank, spec[], words[], conflict, sheet }.
   * `conflict`: the specs say better than the text does.
   */
  function bodyCondition(post) {
    const man = post.bodyManual && BODY_MANUAL[post.bodyManual];
    if (man) {
      const ML = BODY_LEVELS[man[1]];
      return { level: man[1], label: man[0], factor: ML.factor, rank: ML.rank, spec: [], words: [], conflict: false, sheet: false, manual: post.bodyManual };
    }
    const spec = levelOfSpec(post.body, post.chassis);
    const words = bodyWordsIn(`${post.title || ''}\n${post.description || ''}`);
    let worst = null;
    for (const x of [...spec, ...words]) if (!worst || BODY_LEVELS[x.level].rank > BODY_LEVELS[worst.level].rank) worst = x;
    const level = worst ? worst.level : null;
    const specWorst = spec.reduce((r, x) => Math.max(r, BODY_LEVELS[x.level].rank), -1);
    const textWorst = words.reduce((r, x) => Math.max(r, BODY_LEVELS[x.level].rank), -1);
    const L = level ? BODY_LEVELS[level] : null;
    return {
      level,
      label: L ? L.label : 'نامشخص',
      factor: L ? L.factor : 1,
      rank: L ? L.rank : -1,
      spec: spec.map((x) => x.text),
      words: words.map((x) => x.text),
      conflict: specWorst >= 0 && textWorst > specWorst && textWorst >= BODY_LEVELS.paint.rank,
      sheet: SHEET_RE.test(normalizeText(post.description)),
    };
  }

  // ---------- car model ----------
  // Makes that Divar writes before the model («پژو 206 تیپ ۲»); otherwise the first word is the model («شاهین G»).
  const MAKES = ['پژو', 'سایپا', 'ایران', 'ایران‌خودرو', 'رنو', 'کیا', 'هیوندای', 'تویوتا', 'نیسان', 'مزدا', 'میتسوبیشی', 'سوزوکی', 'هوندا',
    'بنز', 'بی‌ام‌و', 'ب‌ام‌و', 'فولکس', 'فولکس‌واگن', 'شورولت', 'فورد', 'لکسوس', 'جک', 'چری', 'ام‌وی‌ام', 'هایما', 'لیفان', 'جیلی', 'بسترن',
    'دانگ‌فنگ', 'دنگ‌فنگ', 'بایک', 'کی‌ام‌سی', 'فیدلیتی', 'دیگنیتی', 'سانگ‌یانگ', 'تارا', 'آریسان', 'زامیاد', 'مدیران', 'کرمان', 'لاماری', 'جیپ', 'لندرور', 'پورشه', 'آئودی', 'ولوو', 'سیتروئن'];

  /**
   * A Divar search address for a catalog entry's `path` (divar-cars.json): «peugeot/206», or
   * «?brand_model=…» for an entry Divar has no address for yet. `q`: more filters.
   */
  function divarCarUrl(city, path, q) {
    // one address can carry several cities: «/s/iran/car?cities=1,3» (checked on the site)
    const list = [].concat(city || []).filter(Boolean);
    const many = list.length > 1 && !list.includes('iran') && list.every((c) => DIVAR_CITY_ID[c]);
    const where = many ? 'iran' : list[0] || 'tehran';
    const own = String(path || '');
    const byName = own.startsWith('?');
    const all = new URLSearchParams(byName ? own : '');
    for (const [k, v] of new URLSearchParams(q || '')) all.set(k, v);
    if (many) all.set('cities', list.map((c) => DIVAR_CITY_ID[c]).join(','));
    const qs = all.toString();
    const tail = !own || byName ? '' : `/${own.split('/').map(encodeURIComponent).join('/')}`;
    return `https://divar.ir/s/${encodeURIComponent(where)}/car${tail}${qs ? `?${qs}` : ''}`;
  }

  /** Divar's own numbers for the cities of the panel (api.divar.ir/v8/places/cities). */
  const DIVAR_CITY_ID = { tehran: 1, karaj: 2, mashhad: 3, isfahan: 4, tabriz: 5, shiraz: 6, ahvaz: 7, qom: 8, kermanshah: 9, urmia: 10,
    zahedan: 11, rasht: 12, kerman: 13, hamedan: 14, arak: 15, yazd: 16, ardabil: 17, 'bandar-abbas': 18, qazvin: 19, zanjan: 20, gorgan: 21, sari: 22 };

  /** The city an ad is in, from its address line («پریروز در تربت‌حیدریه، ...» → «تربت‌حیدریه»; a Tehran neighbourhood → «تهران»). '' unknown. */
  function adCity(post) {
    if (!post) return '';
    if (post.city) return post.city;
    const s = String(post.subtitle || '').trim();
    if (!/(^|\s)در\s/.test(s) && /پیش|دیروز|پریروز|لحظاتی|دقایقی|نمایشگاه/.test(s)) return ''; // a time with no place
    const c = placeOf(s).split('،')[0].trim();
    return /فرصت/.test(c) ? '' : c; // Khodro45's «در فرصت طلایی» is no place
  }

  // ---------- market names ----------
  // What people call a car → the catalog models and model years it means. One small table:
  // these built-in rows, plus the rows users saved («یادت بماند», kept on the server).
  const MARKET_SEED = [
    // imported third generation; Saipa's «مونتاژ» is another generation (TD) and is not included
    // `gen`: the site's official trim decides; the years are only for ads that name no official trim
    { name: 'سراتو YD', also: ['سراتو وای دی'], label: 'کیا سراتو YD', models: ['کیا سراتو'], yearMin: 2014, yearMax: 2018, not: ['کوپه'], gen: 'yd' },
    { name: 'سراتو YD فیس‌لیفت', also: ['سراتو وای دی فیس‌لیفت'], label: 'کیا سراتو YD فیس‌لیفت', models: ['کیا سراتو'], yearMin: 2014, yearMax: 2018, not: ['کوپه'], gen: 'ydf' },
    // Saipa's assembled one: its own catalog name, and the «کیا سراتو» ads that say Saipa / montage
    // (modelOf). `scan`: the site lists such ads are found in. No years of its own.
    { name: 'سراتو سایپا', also: ['سراتو سایپایی', 'سراتو مونتاژ'], label: 'کیا سراتو سایپا', models: ['کیا سراتو مونتاژ'], scan: ['کیا سراتو مونتاژ', 'کیا سراتو'] },
  ];
  let savedNames = [];
  /** The rows saved by users; a row that is not well formed is left out. */
  function setMarketNames(list) { savedNames = (list || []).map(cleanMarketName).filter(Boolean); }
  const marketList = () => MARKET_SEED.concat(savedNames);
  /** A row as it may be kept: { id?, name, label?, models, yearMin, yearMax, not? } or null. */
  function cleanMarketName(e, anyYears) {
    if (!e || typeof e !== 'object') return null;
    const text = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 60);
    const models = (Array.isArray(e.models) ? e.models : []).map(text).filter(Boolean).slice(0, 3);
    const name = text(e.name);
    const yearMin = normalizeYear(e.yearMin);
    const yearMax = normalizeYear(e.yearMax);
    if (name.length < 2 || !models.length || (!anyYears && (!yearMin || !yearMax)) || (yearMin && yearMax && ((yearMin > 1700) !== (yearMax > 1700) || yearMin > yearMax))) return null;
    const out = { name, models, yearMin, yearMax };
    if (e.id) out.id = text(e.id);
    if (e.label) out.label = text(e.label);
    if (Array.isArray(e.not) && e.not.length) out.not = e.not.map(text).filter(Boolean).slice(0, 5);
    if (e.gen === 'yd' || e.gen === 'ydf') out.gen = e.gen;
    return out;
  }
  const marketFold = (t) => normalizeText(String(t || '').replace(/\([^)]*\)/g, ' ')).toLowerCase().replace(/\u200c/g, ' ')
    .replace(/وای ?دی/g, 'yd').replace(/[\s\-_./،,+]+/g, '');
  // the name as typed, and with the make in front («کیا سراتو YD»)
  const marketForms = (e) => {
    const make = e.models[0].split(' ')[0];
    return [e.name, ...(e.also || [])].flatMap((n) => [n, `${make} ${n}`]).concat(e.label || []).map(marketFold);
  };
  /** The row a whole typed name (or a chip's label) means, or null. */
  function marketName(text) {
    const q = marketFold(text);
    return (q && marketList().find((e) => marketForms(e).includes(q))) || null;
  }
  /** Rows to suggest while a name is being typed («سراتو» → «سراتو YD»). */
  function marketSuggest(text) {
    const q = marketFold(text);
    if (q.length < 3) return [];
    return marketList().filter((e) => q !== marketFold(e.models[0].split(' ')[0]) && marketForms(e).some((f) => f.startsWith(q)));
  }
  const marketLabel = (e) => (e.yearMin ? `${e.label || e.name} (${toFaDigits(e.yearMin)}–${toFaDigits(e.yearMax)})` : e.label || e.name);
  const westYear = (y) => (y > 1700 ? y : y + 621);
  /** The years to search: the row's, narrowed by what the user typed; null when the two do not meet. */
  function marketYears(e, userMin, userMax) {
    if (!e.yearMin) return { min: userMin || null, max: userMax || null }; // a row with no years: only what was typed
    const own = (v) => (v == null ? null : e.yearMin > 1700 ? westYear(v) : shamsiYear(v));
    const min = Math.max(e.yearMin, own(userMin) || e.yearMin);
    const max = Math.min(e.yearMax, own(userMax) || e.yearMax);
    return min > max ? null : { min, max };
  }
  // Cerato generations. A search, lead or chip saved before `gen` was kept is the YD row it came from.
  const genOf = (e) => e.gen || (e.models.length === 1 && e.models[0] === 'کیا سراتو' && (e.not || []).includes('کوپه')
    && (!e.yearMin || (e.yearMin >= 2014 && e.yearMax <= 2018)) ? 'yd' : '');
  /** The official trim an ad names: 'yd', 'ydf' (facelift), 'other' (another of Divar's trims), '' none. */
  function ceratoTrim(post) {
    const t = normalizeText(modelOf(post).trim);
    if (/(^| )(yd|وای ?دی)( |$)/.test(t)) return /فیس ?لیفت|facelift/.test(t) ? 'ydf' : 'yd';
    return /gt ?(line|لاین)/.test(t) || (/اتومات|دنده/.test(t) && /(1600|1800|2000)|1[.٫][68]/.test(t)) ? 'other' : '';
  }

  /**
   * The catalog's own trim entries of a market name that the site has an official trim for
   * («کیا سراتو YD اتوماتیک ۲۰۰۰», its `path` is «?brand_model=…»): searched first. items: { fa, path }.
   */
  function officialTrims(market, items) {
    const gen = market ? genOf(market) : '';
    if (!gen) return [];
    const models = market.models.map((m) => modelOf({ brand: m }).key);
    return (items || []).filter((x) => x.path && models.includes(modelOf({ brand: x.fa }).key) && ceratoTrim({ brand: x.fa }) === gen);
  }

  /**
   * Is the ad this car? Its model must be one of the row's, without the words the row leaves out,
   * and its year (when the row has years) inside them; an ad with no year passes unless `strict`.
   */
  function marketMatch(post, e, strict) {
    if (!post || !e) return false;
    const key = modelOf(post).key;
    if (!e.models.some((m) => modelOf({ brand: m }).key === key)) return false;
    const hay = normalizeText(`${post.brand || ''} ${post.title || ''}`);
    if ((e.not || []).some((w) => hay.includes(normalizeText(w)))) return false;
    const gen = genOf(e);
    if (gen) {
      const trim = ceratoTrim(post);
      if (trim) {
        if (trim !== gen) return false;
        if (e.yearMin === 2014 && e.yearMax === 2018) return true; // the trim says it; only years the user typed narrow it
      } else if (/فیس ?لیفت|facelift/.test(hay) !== (gen === 'ydf')) return false;
    }
    if (!e.yearMin && !e.yearMax) return true;
    if (post.year == null) return !strict;
    const y = westYear(post.year);
    return (!e.yearMin || y >= westYear(e.yearMin)) && (!e.yearMax || y <= westYear(e.yearMax));
  }

  /** A price floor or ceiling no car has (a billion typed as «6»): the message to show, else ''. */
  const MIN_CAR_PRICE = 50e6;
  function priceError(c) {
    const l = limitsOf(c);
    const bad = [l.priceMin, l.priceMax].find((v) => v != null && v < MIN_CAR_PRICE);
    return bad == null ? '' : `قیمت ${toFaDigits(bad.toLocaleString('en-US'))} تومان برای خودرو خیلی کم است (کمتر از ۵۰ میلیون). مبلغ را دوباره وارد کنید؛ مثلاً برای ۶ میلیارد بنویسید ۶.`;
  }

  // Model names Bama writes differently from Divar (normalized Bama name → Divar's).
  const MODEL_ALIASES = {
    'پژو 207': 'پژو 207i',
  };
  /** «پژو 207» (Bama) → «پژو 207i» (Divar); other names as they are. */
  function divarModelName(name) {
    const n = normalizeText(name);
    for (const [from, to] of Object.entries(MODEL_ALIASES)) if (n === from || n.startsWith(`${from} `)) return to + String(name).trim().slice(from.length);
    return String(name).trim();
  }

  /** Which car model an ad is: { key, label, trim }. Uses Divar's breadcrumbs when read, else «برند و مدل». */
  // Models whose second word is a different vehicle (پیکان وانت / پیکان سواری).
  const WITH_BODY = ['پیکان'];
  // The same name gives the same model: pricing asks this for every ad many times over (each
  // market is built again for each ad), so the answer is kept by the ad's name.
  const modelCache = new Map();
  function modelOf(post) {
    const raw = String(post.brand || (post.make ? `${post.make} ${post.model || ''} ${post.trim || ''}` : ''));
    let m = modelCache.get(raw);
    if (!m) {
      if (modelCache.size > 20000) modelCache.clear();
      m = modelOfName(raw);
      modelCache.set(raw, m);
    }
    // a «کیا سراتو» whose ad says it is Saipa's is the assembled car, a different one: every price
    // analysis and every search then keeps the two apart
    if (m.key === 'کیا سراتو' && saipaCerato(post)) return { key: 'کیا سراتو مونتاژ', label: 'کیا سراتو مونتاژ', trim: m.trim.replace(/(?:^|\s)(?:سایپایی|سایپا|مونتاژ)(?=\s|$)/g, '').trim() };
    return { ...m };
  }
  // In the ad's name any «سایپا» or «مونتاژ» says so. In the description only words that name this car
  // that way: «معاوضه با سایپا» and «مونتاژ نیست» say nothing about it.
  const NOT_SO = '(?!\\s*(?:نیست|نبوده|نمی))';
  const SAIPA_TEXT = new RegExp(`(?<!با )سراتو(?: (?:\\d{3,4}(?: ?cc)?|اتومات(?:یک)?|آپشنال))? ?(?:سایپایی|سایپا|مونتاژ)${NOT_SO}|مونتاژ (?:شرکت )?سایپا${NOT_SO}|سایپا مونتاژ${NOT_SO}`);
  function saipaCerato(post) {
    const name = normalizeText(`${post.brand || ''} ${post.model || ''} ${post.trim || ''} ${post.title || ''}`);
    if (/سایپا|مونتاژ/.test(name)) return true;
    return !!post.description && SAIPA_TEXT.test(normalizeText(post.description).replace(/\u200c/g, ' ').replace(/\s+/g, ' '));
  }
  function modelOfName(raw) {
    // «برند و مدل» is the most consistent source (Divar's breadcrumbs sometimes skip a level:
    // «شاهین › G», «کیا › نسل دوم»); breadcrumbs are used only when it is missing.
    const brand = raw
      // a link's text read along with the name: «… بنزینیآگهی‌های بیشتر برای سمند …»
      .replace(/آگهی(?:‌|\s)?های بیشتر برای.*$/, '')
      // how the car is sold, not part of its name (Bama, Hamrah Mechanic): «پیش فروش …», «حواله …», «صفر کیلومتر …»
      .replace(/^\s*(?:پیش(?:‌|\s)?فروش|حواله|صفر(?:\s*کیلومتر)?)\s+/, '')
      .replace(/هاچ\s+بک/g, 'هاچبک')
      .replace(/\s+/g, ' ').trim();
    if (!brand) return { key: '', label: 'نامشخص', trim: '' };
    // The model from Divar's own catalog (car-models.js): the longest catalog name the ad's name
    // starts with («سمند سورن پلاس XU7P» → «سمند سورن», «شاهین G» → «شاهین»). Bama, Hamrah
    // Mechanic and Khodro45 names are already in Divar's words, so all four sites meet here.
    const norm = normalizeText(brand).split(' ').filter(Boolean);
    const hit = catalogModelOf(norm);
    // the catalog name's words in another order («هیوندای سوناتا چهار سیلندر اتوماتیک YF» →
    // «هیوندای سوناتا YF», longer than the «هیوندای سوناتا» it starts with), or, with no catalog
    // name at its start, only a shared start («فونیکس تیگو 7 پرو مکس (F7)» → «فونیکس تیگو 7 پرو مکس»)
    const loose = catalogLooseOf(norm, !!hit);
    if (loose && (!hit || loose.split(' ').length > hit.split(' ').length)) {
      {
        const orig = brand.split(' ');
        const byNorm = new Map(orig.map((o) => [normalizeText(o), o]));
        const used = new Set(loose.split(' '));
        return { key: loose, label: loose.split(' ').map((x) => byNorm.get(x) || x).join(' '), trim: orig.filter((o) => !used.has(normalizeText(o))).join(' ') };
      }
    }
    if (hit) {
      // the label and trim in the ad's own spelling («جک S5», not «جک s5»)
      const n = hit.split(' ').length;
      const orig = brand.split(' ');
      let used = 0; let i = 0;
      while (i < orig.length && used < n) { used += normalizeText(orig[i]).split(' ').filter(Boolean).length; i++; }
      if (used === n) return { key: hit, label: orig.slice(0, i).join(' '), trim: orig.slice(i).join(' ') };
      return { key: hit, label: norm.slice(0, n).join(' '), trim: norm.slice(n).join(' ') };
    }
    // not in the catalog: the make and the first word after it
    const words = brand.split(' ');
    const n = words.length >= 2 && (MAKES.includes(words[0]) || WITH_BODY.includes(words[0])) ? 2 : 1;
    return { key: normalizeText(words.slice(0, n).join(' ')), label: words.slice(0, n).join(' '), trim: words.slice(n).join(' ') };
  }

  // Divar's catalog models, by first word, longest first (see car-models.js).
  let CATALOG_INDEX = null;
  function catalogModelOf(words) {
    if (!CATALOG_INDEX) {
      let list = root.NojaCarModels;
      if (!list && typeof require === 'function') { try { list = require('./car-models'); } catch (_) { list = []; } }
      CATALOG_INDEX = new Map();
      for (const name of list || []) {
        const w = normalizeText(name).split(' ').filter(Boolean);
        if (!w.length) continue;
        if (!CATALOG_INDEX.has(w[0])) CATALOG_INDEX.set(w[0], []);
        CATALOG_INDEX.get(w[0]).push(w);
      }
      for (const arr of CATALOG_INDEX.values()) arr.sort((a, b) => b.length - a.length);
    }
    for (const w of CATALOG_INDEX.get(words[0]) || []) {
      if (w.length <= words.length && w.every((x, i) => words[i] === x)) return w.join(' ');
    }
    return null;
  }
  /** Looser: all of a catalog name's words in the ad's name (same first two), or the longest shared start of 3+ words. */
  function catalogLooseOf(words, subsetOnly) {
    const list = CATALOG_INDEX && CATALOG_INDEX.get(words[0]);
    if (!list || words.length < 2) return null;
    const have = new Set(words);
    for (const w of list) if (w.length >= 3 && w[1] === words[1] && w.every((x) => have.has(x))) return w.join(' ');
    if (subsetOnly) return null;
    let best = 0;
    for (const w of list) {
      let i = 0;
      while (i < w.length && i < words.length && w[i] === words[i]) i++;
      if (i > best) best = i;
    }
    return best >= 3 ? words.slice(0, best).join(' ') : null;
  }


  /** Extract the post token from a Divar post link (/v/<slug>/<token>). */
  function extractTokenFromHref(href) {
    if (!href) return null;
    let path = String(href);
    try {
      path = new URL(path, 'https://divar.ir').pathname;
    } catch (_) { /* keep raw */ }
    const m = path.match(/\/v\/(?:[^/]*\/)?([A-Za-z0-9_-]{5,})\/?$/);
    return m ? m[1] : null;
  }

  function walk(node, visit, depth, key) {
    if (node == null || depth > 80) return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, visit, depth + 1, key);
      return;
    }
    if (typeof node === 'object') {
      visit(node, key);
      for (const k of Object.keys(node)) walk(node[k], visit, depth + 1, k);
    }
  }

  // Spec labels -> normalized field names. Order matters: first match wins.
  const FIELD_RULES = [
    { key: 'mileage', test: (l) => l.includes('کارکرد') },
    { key: 'year', test: (l) => l.includes('سال تولید') || l === 'مدل' || l.startsWith('مدل (') || l === 'سال' },
    { key: 'color', test: (l) => l.startsWith('رنگ') },
    { key: 'brand', test: (l) => l.includes('برند') || l.includes('تیپ') },
    { key: 'fuel', test: (l) => l.includes('سوخت') },
    { key: 'engine', test: (l) => l.includes('موتور') },
    { key: 'chassis', test: (l) => l.includes('شاسی') },
    { key: 'body', test: (l) => l.includes('بدنه') },
    { key: 'insurance', test: (l) => l.includes('بیمه') },
    { key: 'gearbox', test: (l) => l.includes('گیربکس') },
    { key: 'exchange', test: (l) => l.includes('معاوضه') },
    { key: 'price', test: (l) => l.includes('قیمت') },
  ];

  // Words that, in a short label/badge (not the free-text description),
  // mean the ad belongs to a car dealership.
  const STRONG_DEALER_RE = /نمایشگاه|اتو\s?گالری|گالری\s?(خودرو|اتومبیل)|فروشگاه خودرو|خودرو\s?سرا|اتو\s?سرویس/;

  // Weak signals in the description. Score >= DEALER_SCORE_THRESHOLD => "likely dealer".
  const DESCRIPTION_KEYWORDS = [
    ['نمایشگاه', 2], ['اتوگالری', 2], ['اتو گالری', 2], ['گالری', 1],
    ['خرید و فروش', 2], ['انواع خودرو', 2], ['انواع خودروهای', 2], ['ساعات کاری', 2],
    ['همکار', 1], ['لیزینگ', 1], ['اقساط', 1], ['اقساطی', 1], ['تحویل فوری', 1],
    ['کارشناسی رایگان', 1], ['سالن', 1], ['مشاوره رایگان', 1], ['امانی', 2],
    ['تعویض پلاک', 1], ['پذیرش', 1],
  ];
  const DEALER_SCORE_THRESHOLD = 3;

  const BUSINESS_KEY_RE = /(^|_|-)(business|seller|user|owner|poster|advertiser)[_-]?(type|kind|role)$/i;
  const BUSINESS_REF_KEY_RE = /(shop|dealer|dealership|business|store|agency)[_-]?(name|ref|id|token|slug|title|uuid)$/i;
  const PERSONAL_VALUE_RE = /^(personal|individual|private|person|شخصی)$/i;
  const IMAGE_RE = /^https?:\/\/[^\s"']*divarcdn[^\s"']*\.(jpe?g|webp|png)(\?[^\s"']*)?$/i;

  /**
   * Divar's page gives the first photos in full size and the rest as 200×200 thumbnails
   * (…/webp_thumbnail/…). The same path with «post» is the full photo.
   */
  function fullImage(u) {
    return typeof u === 'string' ? u.replace(/(divarcdn\.com\/static\/(?:photo\/)?(?:neda\/)?)(webp_)?thumbnail\//, '$1$2post/') : u;
  }

  function asText(v) {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    return '';
  }

  /**
   * Turn a Divar post JSON (API `posts-v2/web/<token>` response, or synthetic
   * rows built from the HTML page) into a flat car object.
   */
  function extractPost(json, token, listInfo) {
    const rows = []; // [{label, value}]
    const images = [];
    const imageSet = new Set();
    let title = '';
    let subtitle = '';
    let description = '';
    const strongDealer = [];
    const personalMarks = [];
    const shortTexts = [];

    walk(json, (obj) => {
      const wt = typeof obj.widget_type === 'string' ? obj.widget_type : '';
      const data = obj.data && typeof obj.data === 'object' ? obj.data : null;

      if (wt === 'LEGEND_TITLE_ROW' && data) {
        if (!title && asText(data.title)) title = asText(data.title);
        if (!subtitle && asText(data.subtitle)) subtitle = asText(data.subtitle);
      }
      if (wt === 'DESCRIPTION_ROW' && data && !description) description = asText(data.text);
      if (wt && /BUSINESS|DEALERSHIP|SHOP_|STORE_/i.test(wt)) strongDealer.push(`ویجت فروشگاهی سایت (${wt})`);

      const label = asText(obj.title);
      const value = asText(obj.value);
      if (label && value && label.length <= 50 && value.length <= 150) rows.push({ label, value });

      for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (Array.isArray(v)) {
          for (const s of v) {
            if (typeof s === 'string' && IMAGE_RE.test(s.trim()) && !imageSet.has(s.trim())) {
              imageSet.add(s.trim());
              images.push(s.trim());
            }
          }
          continue;
        }
        if (typeof v !== 'string') continue;
        const val = v.trim();
        if (!val) continue;
        if (BUSINESS_KEY_RE.test(k)) {
          if (PERSONAL_VALUE_RE.test(val)) personalMarks.push(`${k}=${val}`);
          else if (!/^(none|null|unknown|undefined)$/i.test(val)) strongDealer.push(`نوع آگهی‌دهنده در سایت: ${val}`);
        } else if (BUSINESS_REF_KEY_RE.test(k)) {
          strongDealer.push(`آگهی متصل به کسب‌وکار (${k})`);
        }
        if (IMAGE_RE.test(val) && !imageSet.has(val)) {
          imageSet.add(val);
          images.push(val);
        }
        if (/^(title|subtitle|label|text|value|badge|tag|caption|name)$/i.test(k) && val.length <= 80) shortTexts.push(val);
      }
    }, 0, '');

    if (json && typeof json === 'object') {
      const seo = json.seo && typeof json.seo === 'object' ? json.seo : {};
      const share = json.share && typeof json.share === 'object' ? json.share : {};
      if (!title) title = asText(seo.title) || asText(share.title);
      if (!description) description = asText(seo.description);
    }

    const post = {
      token,
      url: `https://divar.ir/v/${token}`,
      title,
      subtitle,
      description,
      images: images.map(fullImage).slice(0, 12),
      fields: {},
      price: null,
      priceText: '',
      mileage: null,
      mileageText: '',
      year: null,
      yearText: '',
      color: '',
      brand: '',
      fuel: '',
      engine: '',
      chassis: '',
      body: '',
      insurance: '',
      gearbox: '',
      exchange: '',
    };

    const chassisParts = [];
    for (const { label, value } of rows) {
      if (!(label in post.fields)) post.fields[label] = value;
      const l = normalizeText(label);
      const rule = FIELD_RULES.find((r) => r.test(l));
      if (!rule) continue;
      switch (rule.key) {
        case 'mileage':
          if (!post.mileageText) { post.mileageText = value; post.mileage = parseNumber(value); }
          break;
        case 'year':
          if (!post.yearText) { post.yearText = value; post.year = normalizeYear(value); }
          break;
        case 'price': {
          // Prefer "قیمت پایه"/"قیمت کل"; ignore per-installment prices.
          if (/قسط|پیش/.test(l)) break;
          if (!post.priceText || /پایه|کل/.test(l)) {
            post.priceText = value;
            post.price = parseNumber(value);
          }
          break;
        }
        case 'chassis': {
          const part = l === 'وضعیت شاسی ها' || l === 'شاسی' ? value : `${label.replace(/وضعیت\s*/, '')}: ${value}`;
          if (!chassisParts.includes(part)) chassisParts.push(part);
          break;
        }
        default:
          if (!post[rule.key]) post[rule.key] = value;
      }
    }
    post.chassis = chassisParts.join('، ');

    // Divar's breadcrumbs: پژو › 206 › تیپ ۲ (exact model and trim).
    const crumbs = json && Array.isArray(json.crumbs) ? json.crumbs.map(asText).filter(Boolean) : [];
    if (crumbs.length >= 2) {
      post.make = crumbs[0];
      post.model = crumbs[1];
      post.trim = crumbs.slice(2).join(' ');
    }
    // «انتشار آگهی: ۱۷ آبان ۱۴۰۵، ۲۲:۵۶» and «آخرین نردبان: …» from the time/place row.
    const pub = json && json.publishInfo && typeof json.publishInfo === 'object' ? json.publishInfo : {};
    const publishedAt = pub.published ? parseFaDateTime(pub.published) : null;
    if (publishedAt) { post.publishedAt = publishedAt; post.publishedText = asText(pub.published); }
    const bumpedAt = pub.bumped ? parseFaDateTime(pub.bumped) : null;
    if (bumpedAt) post.bumpedAt = bumpedAt;

    // Fallbacks from the search-list card the content script saw.
    if (listInfo) {
      if (!post.title && listInfo.title) post.title = listInfo.title;
      if (!post.images.length && listInfo.image) post.images.push(listInfo.image);
      const lines = Array.isArray(listInfo.lines) ? listInfo.lines : [];
      if (post.price == null && !post.priceText) {
        const priceLine = lines.find((x) => /تومان/.test(x));
        if (priceLine) { post.priceText = priceLine; post.price = parseNumber(priceLine); }
      }
      if (post.mileage == null) {
        const kmLine = lines.find((x) => /کارکرد|کیلومتر/.test(x));
        if (kmLine) { post.mileageText = kmLine; post.mileage = parseNumber(kmLine); }
      }
      if (!post.subtitle) {
        const when = lines.find((x) => /پیش|لحظاتی|دقایقی|دیروز/.test(x));
        if (when) post.subtitle = when;
      }
      lines.forEach((x) => { if (x.length <= 80) shortTexts.push(x); });
    }
    if (!post.priceText && /توافقی/.test(JSON.stringify(rows))) post.priceText = 'توافقی';

    // ---- Seller classification ----
    const descNorm = normalizeText(post.description);
    for (const t of shortTexts) {
      if (descNorm && descNorm.includes(normalizeText(t)) && t.length > 15) continue; // part of the description
      if (STRONG_DEALER_RE.test(t)) strongDealer.push(`برچسب «${t}»`);
    }
    classifySeller(post, { strongDealer, personalMarks });
    estimatePublished(post, Date.now());
    fixMileage(post);
    return post;
  }

  /**
   * When the exact «انتشار آگهی» date was not on the page (or the ad was saved before it was read),
   * estimate it from «۲ ساعت پیش» and the time it was read. Marked `publishedApprox`.
   */
  function estimatePublished(post, readAt) {
    if (!post || post.publishedAt || !readAt) return post;
    const t = parseRelativeAgo(post.subtitle, readAt);
    if (t) { post.publishedAt = t; post.publishedApprox = true; }
    return post;
  }

  // Selling on installments / with financing terms (اقساط، بدون ضامن، شرایطی…) is what car
  // dealerships do: an ad that offers it is a dealer's ad, even without a dealership badge.
  const INSTALLMENT_RE = /(نقد\s*و\s*)?(اقساط(ی)?|قسطی|ضامن|شرایطی|لیزینگ|پیش\s*پرداخت|تسهیلات|چک\s*صیادی|بدون\s*چک)/g;
  // «اقساط نداریم»، «قسطی نمی‌فروشم»… mean the opposite.
  const NEGATION_RE = /^\s*(هم\s*)?(ن(داریم|دارد|دارم|یست|میشه|می\s*شود|می\s*فروشم|می\s*دهم|میدم)|ممنوع)/;
  // Divar's own spec row for it («امکان خرید قسطی: دارد»).
  const INSTALLMENT_FIELD_RE = /قسط|اقساط/;

  /** Installment / financing words in the title and description, ignoring negated ones. */
  function installmentWords(text) {
    const s = normalizeText(text);
    const found = [];
    let m;
    INSTALLMENT_RE.lastIndex = 0;
    while ((m = INSTALLMENT_RE.exec(s))) {
      if (NEGATION_RE.test(s.slice(m.index + m[0].length, m.index + m[0].length + 20))) continue;
      if (!found.includes(m[0])) found.push(m[0]);
    }
    return found;
  }

  /**
   * Decide personal vs. dealer from what is in the post. Also used on ads saved earlier, so a
   * new rule applies to them too (`known`: dealer marks seen when the page was read).
   */
  function classifySeller(post, known = {}) {
    const strongDealer = known.strongDealer || [];
    const personalMarks = known.personalMarks || [];
    const descNorm = normalizeText(post.description);

    let score = 0;
    const weak = [];
    for (const [word, weight] of DESCRIPTION_KEYWORDS) {
      if (descNorm.includes(normalizeText(word))) { score += weight; weak.push(word); }
    }
    const installment = installmentWords(`${post.title || ''}\n${post.description || ''}`);
    const fields = post.fields || {};
    const installmentField = Object.keys(fields).find((k) => INSTALLMENT_FIELD_RE.test(k) && /^\s*(دارد|بله)\s*$/.test(fields[k]));

    let seller;
    let confidence;
    let reasons;
    if (strongDealer.length) {
      seller = 'dealer'; confidence = 'high'; reasons = unique(strongDealer);
    } else if (/حواله/.test(normalizeText(`${post.title || ''} ${post.description || ''}`))) {
      // Whoever sells a «حواله» (a car not yet delivered) is almost always a dealer or a middleman.
      seller = 'dealer'; confidence = 'medium';
      reasons = ['حواله می‌فروشد (ماشین هنوز تحویل نشده)؛ معمولاً نمایشگاه یا واسطه'];
    } else if (installment.length || installmentField) {
      seller = 'dealer'; confidence = 'medium';
      reasons = [];
      if (installment.length) reasons.push(`فروش اقساطی/شرایطی: ${installment.join('، ')}`);
      if (installmentField) reasons.push(`در مشخصات آگهی: «${installmentField}: ${fields[installmentField]}»`);
    } else if (personalMarks.length) {
      seller = 'personal'; confidence = 'high'; reasons = ['سایت این آگهی را شخصی علامت زده است'];
    } else if (score >= DEALER_SCORE_THRESHOLD) {
      seller = 'dealer'; confidence = 'low';
      reasons = [`کلمات نمایشگاهی در توضیحات: ${weak.join('، ')}`];
    } else {
      seller = 'personal'; confidence = 'medium';
      reasons = ['نشانه‌ای از نمایشگاه یا کسب‌وکار پیدا نشد'];
      if (weak.length) reasons.push(`کلمات مشکوک (کم‌اهمیت): ${weak.join('، ')}`);
    }
    post.seller = seller;
    post.sellerConfidence = confidence;
    post.sellerReasons = reasons;
    post.dealerScore = score;
    return post;
  }

  /**
   * Re-apply the seller rule to an ad saved earlier. A sure dealer stays a dealer (its badge
   * is not stored); everything else is decided again from title, description and specs.
   */
  function reclassifySaved(post) {
    if (!post) return post;
    if (post.seller === 'dealer' && post.sellerConfidence === 'high') return post;
    return classifySeller(post);
  }

  function unique(arr) {
    return Array.from(new Set(arr));
  }

  // ---------- what belongs in a search ----------
  /**
   * Western year -> Persian year (2001 -> 1380); a Persian year stays as it is. Divar shows
   * imported cars by their Western year only, while sellers and buyers say «مدل ۸۰».
   */
  function shamsiYear(y) {
    return y != null && y > 1700 ? y - 621 : y;
  }

  /**
   * Mileage written in thousands («کارکرد ۲۵۰» for 250,000 km) on a car two or more years old:
   * read as 250 km it made a 10-year-old car look almost new, and its price a bargain (Nov 2026).
   * Changes the post in place; a zero-km or a new car is left alone.
   */
  function fixMileage(post, now = Date.now()) {
    if (!post || !(post.mileage > 0) || post.mileage >= 1000 || !post.year) return post;
    const age = (new Date(now).getFullYear() - 621) - shamsiYear(post.year);
    if (age >= 2) { post.mileage *= 1000; post.mileageInThousands = true; }
    return post;
  }

  /**
   * Yearly mileage: km ÷ age (model year to now, half a year added: a car is sold through its
   * model year). Usual in Iran is 15–20 thousand a year; the ads here have a middle of about 13.
   * Returns { perYear, level: low|normal|high|veryHigh, label } or null (unknown, or 0 km).
   */
  const USAGE_LEVELS = [[8000, 'low', 'کم‌کار'], [20000, 'normal', 'کارکرد معقول'], [30000, 'high', 'پرکار'], [Infinity, 'veryHigh', 'خیلی پرکار']];
  /** The age of a car in years (half a year at least, +0.5 for the part of its year gone), from its Persian or Western model year. */
  function carAge(post, now = Date.now()) {
    const d = new Date(now);
    // the Persian year starts around 21 March
    const curYear = d.getFullYear() - (d.getMonth() > 2 || (d.getMonth() === 2 && d.getDate() >= 21) ? 621 : 622);
    return Math.max(0.5, curYear - shamsiYear(post.year) + 0.5);
  }
  function usageRate(post, now = Date.now()) {
    if (!post || post.mileage == null || post.mileage < 1000 || !post.year) return null;
    const age = carAge(post, now);
    const perYear = post.mileage / age;
    const [, level, label] = USAGE_LEVELS.find(([max]) => perYear < max);
    return { perYear: Math.round(perYear), level, label };
  }

  /**
   * The bounds of a year search, read one way: { min, max, western, mixed }.
   * A bound above 1700 is a Western year. If either bound is Western the search is a Western-year one
   * (the other bound, if it is a Persian year, is read as Western: +621) and `mixed` says so.
   */
  function yearBounds(min, max) {
    const west = (v) => v != null && v > 1700;
    const western = west(min) || west(max);
    const mixed = western && min != null && max != null && west(min) !== west(max);
    const lift = (v) => (v == null ? null : western && !west(v) ? v + 621 : v);
    return { min: lift(min), max: lift(max), western, mixed };
  }
  /** The warning for a search whose two year bounds are not in the same calendar, or ''. */
  function yearWarning(min, max) {
    return yearBounds(min, max).mixed ? 'سال «از» و «تا» یکی میلادی و یکی شمسی است؛ جستجو میلادی حساب شد (سال شمسی + ۶۲۱).' : '';
  }

  /**
   * Is the model year inside the range? A Western-year search (a bound above 1700) takes only ads whose
   * year is Western too; a Persian-year search takes both (a Western year is converted).
   */
  function yearInRange(year, min, max) {
    if (year == null) return true;
    const b = yearBounds(min, max);
    if (b.western) {
      if (year < 1700) return false;
      return !(b.min != null && year < b.min) && !(b.max != null && year > b.max);
    }
    const y = shamsiYear(year);
    if (min != null && y < shamsiYear(min)) return false;
    if (max != null && y > shamsiYear(max)) return false;
    return true;
  }

  /**
   * A price nobody means («۱٬۰۰۰ تومان», «۱۱۱٬۱۱۱٬۱۱۱», «۱۲۳٬۴۵۶٬۷۸۹»): the seller typed
   * something only to fill the box. No car costs less than ten million tomans.
   */
  function fakePrice(n) {
    if (typeof n !== 'number' || !(n > 0)) return false;
    if (n < 10e6) return true;
    const s = String(Math.round(n));
    return /^(\d)\1+$/.test(s) || '1234567890123'.startsWith(s);
  }

  // «2 در», «۴در», «دو درب», «دودر». A number right after it («۴ در ۴») means four-wheel drive,
  // unless it counts cylinders («2 در 4 سیلندر»).
  const DOORS_RE = /(?:(?:^|[^\d])([2-5])|(?:^|[^آ-ی])(دو|سه|چهار|پنج))\s*درب?(?![آ-ی])(\s*(?:[2-5]|دو|چهار)(?![\dآ-ی])(?!\s*س))?/g;
  const DOOR_WORDS = { دو: 2, سه: 3, چهار: 4, پنج: 5 };

  /** How many doors the text names, or null. */
  function doorsOf(text) {
    const s = normalizeText(text);
    DOORS_RE.lastIndex = 0;
    let m;
    while ((m = DOORS_RE.exec(s))) {
      if (!m[3]) return m[1] ? Number(m[1]) : DOOR_WORDS[m[2]];
    }
    return null;
  }

  /**
   * What a search is really after: the door count it names («پاترول 2 در»), and the words of
   * its name that most of the ads it found carry in «برند و مدل» («پاترول»). Divar's own search
   * also returns look-alikes (the 4-door, «پاژن», a «پرادو» with «پاترول» in its title).
   * A word is only used when more than half of the ads have it, so a search can never lose
   * most of its ads to this rule (a nickname like «ال نود» is simply not used).
   */
  function searchRule(c, posts) {
    const q = normalizeText(c && c.query);
    if (!q) return null;
    const doors = doorsOf(q);
    const brands = (posts || []).map((p) => normalizeText(p && p.brand)).filter(Boolean);
    const words = brands.length < 4 ? [] : q.replace(DOORS_RE, ' ').split(' ')
      .filter((w) => w.length >= 3 && !/\d/.test(w) && brands.filter((b) => b.includes(w)).length > brands.length / 2);
    return doors || words.length ? { doors, words } : null;
  }

  /**
   * The limits a search was given: { priceMin, priceMax, yearMin, yearMax, mileageMax } (null = none).
   * From the criteria's own fields, else its budget range, else the filters in its Divar link.
   * Divar pads a short result list with «آگهی‌های مشابه» that ignore the filters; these limits
   * are how such ads are told apart.
   */
  function limitsOf(c) {
    const out = { priceMin: null, priceMax: null, yearMin: null, yearMax: null, mileageMax: null };
    if (!c) return out;
    const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
    let url = null;
    try { url = c.searchUrl ? new URL(c.searchUrl).searchParams : null; } catch (_) { url = null; }
    const pair = (k) => { const m = url && /^(\d*)-(\d*)$/.exec(url.get(k) || ''); return m ? [num(m[1]), num(m[2])] : [null, null]; };
    const price = pair('price'); const year = pair('production-year'); const km = pair('usage');
    out.priceMin = num(c.priceMin) || (c.budget ? num(c.budget.min) : null) || price[0];
    out.priceMax = num(c.priceMax) || (c.budget ? num(c.budget.max) : null) || price[1];
    out.yearMin = (c.yearMin ? normalizeYear(c.yearMin) : null) || year[0];
    out.yearMax = (c.yearMax ? normalizeYear(c.yearMax) : null) || year[1];
    out.mileageMax = num(c.mileageMax) || km[1];
    // a market name picked (c.only), or typed as the query of an older saved search: that car only
    const only = c.only ? cleanMarketName({ name: 'only', ...c.only }, true) : c.query ? marketName(c.query) : null;
    if (only) {
      out.only = { models: only.models, not: only.not };
      out.yearMin = out.yearMin || only.yearMin;
      out.yearMax = out.yearMax || only.yearMax;
    }
    return out;
  }

  /**
   * The year rule of a search. A market-name search («سراتو YD») names one model, so a Persian year
   * is converted and counted too; every other search is read as yearInRange reads it.
   */
  function yearOk(year, min, max, market) {
    if (year == null || !market) return yearInRange(year, min, max);
    const y = westYear(year);
    return (min == null || y >= westYear(min)) && (max == null || y <= westYear(max));
  }

  /** True when a known price, year or mileage of the ad is outside those limits (unknown values pass). */
  function outOfLimits(post, lim) {
    if (!post || !lim) return false;
    const p = post.price;
    if (typeof p === 'number' && p > 0 && ((lim.priceMin && p < lim.priceMin) || (lim.priceMax && p > lim.priceMax))) return true;
    if (post.year != null && !yearOk(post.year, lim.yearMin, lim.yearMax, !!lim.only)) return true;
    if (lim.mileageMax && post.mileage != null && post.mileage > lim.mileageMax) return true;
    return false;
  }

  /**
   * Why an ad does not belong in a search's results: 'price' (a made-up price), 'range' (outside
   * the search's price, year or mileage limits), 'model' (another car or another door count),
   * or null when it belongs. `rule` comes from searchRule, `lim` from limitsOf.
   */
  function offReason(post, rule, lim) {
    if (!post) return null;
    if (fakePrice(post.price)) return 'price';
    if (lim && outOfLimits(post, lim)) return 'range';
    if (lim && lim.only) {
      if (post.brand ? !marketMatch(post, { models: lim.only.models, not: lim.only.not, gen: genOf(lim.only) }) : lim.only.models.includes('کیا سراتو') && saipaCerato(post)) return 'model';
    }
    if (!rule) return null;
    if (rule.doors) {
      const d = doorsOf(post.brand) || doorsOf(post.title);
      if (d && d !== rule.doors) return 'model';
    }
    const brand = normalizeText(post.brand);
    if (brand && rule.words.some((w) => !brand.includes(w))) return 'model';
    return null;
  }

  /**
   * True when the post fits the user's criteria. Unknown values are kept.
   * `rule` (searchRule with the search's ads) is optional; without it only the door count is checked.
   */
  function matchesCriteria(post, c, rule) {
    if (!c) return true;
    const yMin = c.yearMin ? normalizeYear(c.yearMin) : null;
    const yMax = c.yearMax ? normalizeYear(c.yearMax) : null;
    if (post.year != null) {
      if (!yearOk(post.year, yMin, yMax, !!limitsOf(c).only)) return false;
    } else if (c.strictYear && (yMin != null || yMax != null)) {
      return false;
    }
    if (offReason(post, rule === undefined ? searchRule(c, []) : rule, limitsOf(c))) return false;
    if (c.keyword) {
      const hay = normalizeText(`${post.title} ${post.brand}`);
      const words = normalizeText(c.keyword).split(' ').filter(Boolean);
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  /** Build the Divar search URL for cars. */
  function buildSearchUrl(c) {
    const params = new URLSearchParams();
    if (c && c.query) params.set('q', c.query);
    const yMin = c && c.yearMin ? normalizeYear(c.yearMin) : null;
    const yMax = c && c.yearMax ? normalizeYear(c.yearMax) : null;
    if (yMin || yMax) params.set('production-year', `${yMin || ''}-${yMax || ''}`);
    const pMin = c && c.priceMin ? Number(c.priceMin) : null;
    const pMax = c && c.priceMax ? Number(c.priceMax) : null;
    if (pMin || pMax) params.set('price', `${pMin || ''}-${pMax || ''}`);
    return divarCarUrl(c && (c.cities || c.city), '', params.toString());
  }

  function median(nums) {
    const a = nums.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((x, y) => x - y);
    if (!a.length) return null;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
  }

  const api = {
    fixMileage,
    toEnDigits,
    normalizeText,
    parseNumber,
    normalizeYear,
    extractTokenFromHref,
    extractPost,
    classifySeller,
    reclassifySaved,
    installmentWords,
    parseFaDateTime,
    parseRelativeAgo,
    jalaliToGregorian,
    estimatePublished,
    placeOf,
    adCity,
    officialTrims,
    DIVAR_CITY_ID,
    modelOf,
    divarModelName,
    MODEL_ALIASES,
    valueTags,
    optionsOf,
    optionLabels,
    optionFeatures,
    valueBoost,
    bodyCondition,
    BODY_MANUAL,
    fullImage,
    bodyWordsIn,
    BODY_LEVELS,
    shamsiYear,
    usageRate,
    carAge,
    yearInRange,
    yearBounds,
    yearWarning,
    fakePrice,
    doorsOf,
    searchRule,
    offReason,
    limitsOf, setMarketNames, cleanMarketName, marketName, marketSuggest, marketLabel, marketYears, marketMatch, priceError, divarCarUrl,
    outOfLimits,
    matchesCriteria,
    buildSearchUrl,
    median,
  };

  root.NojaParser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
