/*
 * Reading a lead's request (the «comment» of a message, or what was typed) into fields:
 * type of lead, models, budget, years, mileage, gearbox, colour, body, origin, «بدون چینی»,
 * body condition, installments, city of the visit — and, for a seller or a trade, their own car.
 *
 * Rule: nothing is guessed. What is not clearly in the text stays empty, and when the request is
 * not enough to look for a car the lead gets «نیازسنجی ناقص» with the reasons.
 *
 * Model names are Divar's catalog names (src/car-models.js), the same keys the ads have, so the
 * matching (phase 2) compares like with like.
 * Works in the browser (globalThis.NojaLeadParse) and in Node (module.exports).
 */
(function (root) {
  'use strict';

  const P = root.NojaParser || (typeof require === 'function' ? require('./parser') : null);

  const en = (s) => String(s == null ? '' : s).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));

  /** Lower-case, English digits, one kind of «ی» and «ک», ZWNJ as a space, thousands written together. */
  function norm(s) {
    let t = en(s).replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/[‌‏‎]/g, ' ').toLowerCase();
    // «۱,۶۰۰,۰۰۰,۰۰۰» «۲٬۴۰۰» «۵۰٫۰۰۰» → digits together (a group of exactly 3 digits after a separator)
    t = t.replace(/(?<![\d.])\d{1,3}(?:[,٬٫.]\d{3})+(?![\d.])/g, (x) => x.replace(/[,٬٫.]/g, ''));
    return t.replace(/٫/g, '.').replace(/[ \t]+/g, ' ');
  }

  // ---------- models ----------
  // [pattern on the normalized text, Divar catalog names]. Order matters: the longer name first.
  const A = (re, names) => [re, Array.isArray(names) ? names : [names]];
  const N = '(?<!\\d)';
  const E = '(?!\\d)';
  const MODELS = [
    A(new RegExp(`پژو\\s*2008${E}|${N}2008\\s*پژو`), 'پژو 2008'),
    A(new RegExp(`(پژو\\s*)?${N}207${E}(\\s*i)?`), 'پژو 207i'),
    A(new RegExp(`(پژو\\s*)?${N}206${E}`), 'پژو 206'),
    A(new RegExp(`(پژو\\s*)?${N}405${E}`), 'پژو 405'),
    A(new RegExp(`پژو\\s*${N}301${E}`), 'پژو 301'),
    A(/پژو\s*پارس|پارس\s*(elx|lx|تیوفایو|tu5|سال|اتومات)/, 'پژو پارس'),
    A(/سمند\s*سورن/, 'سمند سورن'),
    A(/سمند/, 'سمند'),
    A(/پراید/, ['پراید', 'پراید 111', 'پراید 131', 'پراید 132', 'پراید 141', 'پراید صندوق دار', 'پراید هاچبک', 'پراید saba glxi']),
    A(/تیبا/, ['تیبا صندوق دار', 'تیبا 2 (هاچبک)']),
    A(/ساینا/, 'ساینا'),
    A(/کوئیک|کوییک/, 'کوییک'),
    A(/شاهین/, ['شاهین', 'سایپا شاهین']),
    A(/دنا/, 'دنا'),
    A(/رانا/, 'رانا'),
    A(/تارا/, ['تارا', 'تارا وی 3']),
    A(/اطلس/, 'سایپا اطلس'),
    A(/آریسان|اریسان/, ['وانت آریسان', 'وانت آریسان 2']),
    A(/(کی\s*ام\s*سی|kmc)\s*(جی\s*7|j\s*7)|(?<![a-z])j7(?![a-z\d])/, 'کی ام سی j7'),
    A(/(کی\s*ام\s*سی|kmc|تیزر)\s*(t\s*8|تی\s*8)|(?<![a-z])t8(?![a-z\d])/, 'کی ام سی t8'),
    A(/بسترن\s*(b\s*30|بی\s*30)/, 'بسترن b30'),
    A(/سانتافه/, 'هیوندای سانتافه ix 45'),
    A(/سوناتا\s*yf/, 'هیوندای سوناتا yf'),
    A(/سوناتا/, ['هیوندای سوناتا', 'هیوندای سوناتا yf', 'هیوندای سوناتا lf', 'هیوندای سوناتا nf']),
    A(/(آریزو|اریزو)\s*5\s*(fl|اف\s*ال)/, 'چری آریزو 5 اسپرت (اف ال)'),
    A(/(آریزو|اریزو)\s*5/, ['چری آریزو 5', 'چری آریزو 5 اسپرت (اف ال)', 'چری آریزو 5ie جدید', 'چری آریزو 5te']),
    A(/(آریزو|اریزو)\s*6\s*(gt|جی\s*تی)|z6/, 'فونیکس آریزو 6 جی تی (z6 gt)'),
    A(/(آریزو|اریزو)\s*6\s*پرو/, 'فونیکس آریزو 6 پرو'),
    A(/(آریزو|اریزو)\s*6/, ['چری آریزو 6', 'فونیکس آریزو 6 پرو', 'فونیکس آریزو 6 جی تی (z6 gt)']),
    A(/(آریزو|اریزو)\s*8|z8/, 'فونیکس آریزو 8 (z8)'),
    A(/تیگو\s*8\s*پرو\s*مکس/, ['فونیکس تیگو 8 پرومکس اکسلنت (f8 pro max)', 'فونیکس تیگو 8 پرو مکس آی ای (f8 pro max ie)']),
    A(/تیگو\s*8\s*پرو/, 'فونیکس تیگو 8 پرو'),
    A(/تیگو\s*7\s*پرو/, ['فونیکس تیگو 7 پرو اکسلنت', 'فونیکس تیگو 7 پرو پریمیوم']),
    A(/تیگو\s*7/, ['چری تیگو 7', 'فونیکس تیگو 7 پرو اکسلنت', 'فونیکس تیگو 7 پرو پریمیوم']),
    A(/تیگو\s*5/, 'چری تیگو 5'),
    A(/فونیکس\s*(fx|اف\s*ایکس)/, 'فونیکس fx'),
    A(/(لکسوس|لکسوز)\s*(nx|ان\s*ایکس)/, ['لکسوس nx 200t', 'لکسوس nx 260', 'لکسوس nx 300 h', 'لکسوس nx 350']),
    A(/ماکسیما/, ['نیسان ماکسیما وارداتی', 'نیسان ماکسیما مونتاژ']),
    A(/راوفور|رافور|rav\s*4/, ['تویوتا راوفور تک دیفرانسیل', 'تویوتا راوفور دو دیفرانسیل', 'تویوتا راوفور هیبرید تک دیفرانسیل', 'تویوتا راوفور هیبرید دو دیفرانسیل']),
    A(/شوال|cheval/, 'شوال 6 هیبرید'),
    A(/لاماری\s*اکو/, 'لاماری اکو'),
    A(/لاماری/, ['لاماری اکو', 'لاماری ایما', 'لاماری نئو', 'لاماری هیرکانی']),
    A(/اسپورتیج/, 'کیا اسپورتیج'),
    A(/سراتو\s*(yd|وای\s*دی)\s*فیس[\s\u200c]*لیفت/, 'کیا سراتو'), // a market name, as the next one
    A(/سراتو\s*(yd|وای\s*دی)/, 'کیا سراتو'), // a market name: parser.js gives its years
    A(/سراتو\s*(وارداتی|خارجی)/, 'کیا سراتو'),
    A(/سراتو\s*(سایپایی|سایپا|مونتاژ)/, 'کیا سراتو مونتاژ'),
    A(/سراتو/, ['کیا سراتو', 'کیا سراتو مونتاژ']),
    A(/دیگنیتی\s*پرایم/, 'دیگنیتی پرایم'),
    A(/دیگنیتی/, ['دیگنیتی پرایم', 'دیگنیتی پرستیژ']),
    A(/فیدلیتی|فیدیلیتی/, ['فیدلیتی پرایم', 'فیدلیتی پرستیژ 5 نفره', 'فیدلیتی پرستیژ 7 نفره', 'فیدلیتی elite']),
    A(/هایما\s*(s\s*7|اس\s*7)/, 'هایما s7'),
    A(/هایما\s*(s\s*8|اس\s*8|8\s*s)/, 'هایما 8s'),
    A(/هایما\s*(s\s*5|اس\s*5)/, 'هایما s5'),
    A(/جک\s*(j\s*4|جی\s*4)/, 'جک j4'),
    A(/جک\s*(s\s*5|اس\s*5)/, 'جک s5'),
    A(/جک\s*(s\s*3|اس\s*3)/, 'جک s3'),
    A(/(mg|ام\s*جی)\s*6/, 'ام جی 6'),
    A(/مزدا\s*3/, ['مزدا 3', 'مزدا 3 مونتاژ', 'مزدا 3n صندوق دار مونتاژ', 'مزدا 3n هاچبک مونتاژ']),
    A(/بیتل/, 'فولکس بیتل'),
    A(/تالیسمان|تلیسمان/, 'رنو تلیسمان'),
    A(/مگان(\s*2000)?/, ['رنو مگان', 'رنو مگان مونتاژ']), // «مگان ۲۰۰۰» is its engine, not a year
    A(/ساندرو/, ['رنو ساندرو', 'رنو ساندرو استپ وی']),
    A(/تندر\s*90|(?<![a-z])l\s*90/, 'رنو تندر 90 (l90 لوگان)'),
    A(/النترا/, ['هیوندای النترا', 'هیوندای النترا مونتاژ', 'هیوندای النترا وارداتی 1600cc', 'هیوندای النترا وارداتی 2000cc']),
    A(/توسان/, ['هیوندای توسان ix 35', 'هیوندای توسان 1.5l']),
    A(/کمری/, 'تویوتا کمری'),
    A(/کرولا/, 'تویوتا کرولا'),
    A(/(گک|جی\s*ای\s*سی)\s*امپو/, ['جی ای سی امپو', 'جی ای سی امپو هیبرید']),
    A(/(ام\s*وی\s*ام|mvm)\s*x\s*22/, ['ام وی ام x22', 'ام وی ام x22 pro']),
    A(/(ام\s*وی\s*ام|mvm)\s*x\s*33/, 'ام وی ام x33'),
    A(/(ام\s*وی\s*ام|mvm)\s*315/, ['ام وی ام 315 صندوق دار', 'ام وی ام 315 هاچبک']),
  ];
  const NEG = /حذف|نمی\s*خواهد|نمیخواد|نخواهد|نباشد|نمی\s*پذیرد|به\s*جز|غیر\s*از/;

  /** Pieces of the text: sentences and parts between «،؛:()» — a model's own piece decides «حذف». */
  const clauses = (t) => t.split(/[.؛;،,:()\n]|\s-\s|—/).map((s) => s.trim()).filter(Boolean);

  /** A market name as a wanted model: its catalog models, its years and the words it leaves out. */
  const marketItem = (e) => ({ label: P.marketLabel(e), keys: e.models.slice(), yearMin: e.yearMin, yearMax: e.yearMax, ...(e.not ? { not: e.not.slice() } : {}), ...(e.gen ? { gen: e.gen } : {}) });

  /** Models named in a text: { models: [{label, keys}], exclude: [{label, keys}], rest } (rest = text without the names). */
  function findModels(t) {
    const models = [];
    const exclude = [];
    let rest = t;
    const seen = new Set();
    const neutral = [];
    for (const cl of clauses(t)) {
      let c = cl;
      let hit = false;
      // «به استوری … درباره ساینا ۱۴۰۰ واکنش نشان داد»: a story they reacted to, not what they want
      const story = /استوری/.test(cl);
      for (const [re, names] of MODELS) {
        const g = new RegExp(re.source, 'g');
        let m;
        while ((m = g.exec(c))) {
          hit = true;
          // «سراتو وارداتی با فیس جدیدتر از سراتو سایپایی»: a comparison, not a wish
          const compared = /(تر|بهتر)\s*از\s*$/.test(c.slice(0, m.index));
          const label = names.length === 1 ? names[0] : names[0].replace(/\s*(وارداتی|مونتاژ|صندوق دار|تک دیفرانسیل)$/, '');
          const market = P && P.marketName(m[0]);
          const item = market ? marketItem(market) : { label, keys: names };
          const id = names.join('|') + (item.gen || '');
          const aboutStory = story && /درباره\s*$/.test(c.slice(0, m.index));
          if (!aboutStory && !compared && !seen.has(id)) { seen.add(id); (NEG.test(cl) ? exclude : models).push(item); }
          c = c.slice(0, m.index) + ' '.repeat(m[0].length) + c.slice(m.index + m[0].length);
          g.lastIndex = m.index + m[0].length;
        }
      }
      if (!hit) neutral.push(cl);
      rest = rest.replace(cl, c);
    }
    return { models, exclude, rest, neutral: neutral.join('، ') };
  }

  // ---------- money ----------
  const UNIT = { 'میلیارد': 1e9, 'میلیون': 1e6, 'هزار': 1e3 };
  const AMOUNT = /(\d+(?:\.\d+)?)\s*(میلیارد|میلیون|هزار)?(?:\s*و\s*(\d+(?:\.\d+)?)\s*(میلیون|هزار))?\s*(تومان|تومن|دلار|درهم|یورو)?/g;
  const TAIL = /^\s*و\s*(\d+(?:\.\d+)?)(?!\d)(?!\s*(?:سی|cc|کیلو|km|مدل|سال|هزار|میلیون|میلیارد|نفر|روز))\s*(تومان|تومن)?/i;
  /** Every sum of money in the text: { value, start, end, foreign } (a range «۳.۵ تا ۴ میلیارد» shares the unit). */
  function moneyIn(t) {
    const out = [];
    let skipUntil = 0;
    for (const m of t.matchAll(AMOUNT)) {
      if (m.index < skipUntil) continue; // the unitless tail of «۱ میلیارد و ۷۰۰», already taken
      const unit = m[2];
      let cur = m[5] || '';
      let end = m.index + m[0].length;
      let v = parseFloat(m[1]);
      if (unit) v *= UNIT[unit];
      if (m[3]) v += parseFloat(m[3]) * UNIT[m[4]];
      else if (unit === 'میلیارد' || unit === 'میلیون') {
        // «X میلیارد و Y» with Y < 1000 and no unit: Y is millions (thousands after «میلیون»): «۱ میلیارد و ۷۰۰» = 1.7 billion
        const tail = TAIL.exec(t.slice(end));
        if (tail && parseFloat(tail[1]) < 1000) {
          v += parseFloat(tail[1]) * (unit === 'میلیارد' ? 1e6 : 1e3);
          end += tail[0].length;
          skipUntil = end;
          if (!cur && tail[2]) cur = tail[2];
        }
      }
      const foreign = /دلار|درهم|یورو/.test(cur);
      const isMoney = foreign || (unit && (unit !== 'هزار' || cur)) || (cur && v >= 1e7);
      out.push({ value: v, unit, start: m.index, end, isMoney, foreign, raw: t.slice(m.index, end) });
    }
    // «۳.۵ تا ۴ میلیارد», «۶۰۰ تا ۷۰۰ میلیون»: the first number takes the unit of the second (and the other way round: «۲ میلیارد تا ۲.۵»)
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i];
      const b = out[i + 1];
      if (!a.unit && b.unit && /^\s*(تا|الی|-)\s*$/.test(t.slice(a.end, b.start))) { a.value *= UNIT[b.unit]; a.isMoney = b.isMoney; a.foreign = b.foreign; a.pair = b; }
      else if (a.unit && a.isMoney && !b.unit && b.value < 1000 && /^\s*(تا|الی|-)\s*$/.test(t.slice(a.end, b.start)) && !/^\s*(?:سی|cc|کیلو|km|مدل|سال|نفر|روز)/i.test(t.slice(b.end))) { b.value *= UNIT[a.unit]; b.unit = a.unit; b.isMoney = true; a.pair = b; }
      else if (a.isMoney && b.isMoney && /^\s*(تا|الی|-)\s*$/.test(t.slice(a.end, b.start))) a.pair = b;
    }
    return out.filter((x) => x.isMoney && x.value > 0);
  }

/** The sentence (or bracketed part) around [a, b): a «.» between two digits is a decimal point, not an end. */
  function sentenceAt(t, a, b) {
    const stop = (i) => /[()—؛]/.test(t[i]) || (t[i] === '.' && !(/\d/.test(t[i - 1] || '') && /\d/.test(t[i + 1] || '')));
    let s = a;
    while (s > 0 && !stop(s - 1)) s--;
    let e = b;
    while (e < t.length && !stop(e)) e++;
    return t.slice(s, e);
  }

  // ---------- the rest ----------
  const COLORS = ['سفید', 'مشکی', 'نقره ای', 'نقره‌ای', 'طوسی', 'خاکستری', 'قرمز', 'آبی', 'سرمه ای', 'سبز', 'زرد', 'نوک مدادی', 'بژ', 'قهوه ای', 'زرشکی', 'دلفینی', 'یشمی', 'نارنجی', 'بنفش', 'تیتانیوم'];
  const BODIES = [['سدان', /سدان/], ['شاسی‌بلند', /شاسی\s*بلند|کراس\s*اور|suv/], ['نیم‌شاسی', /نیم\s*شاسی/], ['هاچ‌بک', /هاچ\s*بک/], ['وانت', /وانت|پیکاپ/], ['کوپه', /کوپه/], ['ون', /(^|\s)ون(\s|$)/]];
  const CITIES = ['تهران', 'کرج', 'مشهد', 'اصفهان', 'شیراز', 'تبریز', 'اهواز', 'قم', 'رشت', 'کرمان', 'یزد', 'ارومیه', 'همدان', 'اراک', 'زاهدان', 'بندرعباس', 'قزوین', 'کرمانشاه', 'ساری', 'گرگان', 'سنندج', 'اردبیل', 'زنجان', 'بوشهر', 'خرم آباد', 'بیرجند', 'سمنان', 'یاسوج', 'شهرکرد', 'ایلام', 'بجنورد', 'کیش', 'قشم', 'هرمزگان', 'فارس', 'خوزستان', 'گیلان', 'مازندران', 'خراسان'];
  const SHAMSI_NOW = (() => { try { return parseInt(new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', { year: 'numeric' }).format(new Date()), 10); } catch (_) { return 1405; } })();

  const yearOk = (y) => (y >= 1340 && y <= SHAMSI_NOW + 1) || (y >= 1970 && y <= SHAMSI_NOW + 622);
  const year2 = (n) => { const v = n < 100 ? (n <= 20 ? 1400 + n : 1300 + n) : n; return yearOk(v) ? v : null; };

  /** Years: «مدل ۱۴۰۲ تا ۱۴۰۴», «مدل ۱۴۰۱ به بالا», «حداکثر مدل ۱۴۰۳», «سال ۲۰۰۹ به بالا», «کارکرد زیر ۱۰ سال». */
  function yearsIn(t) {
    let m = t.match(/(?:مدل|سال(?:\s*تولید|\s*ساخت)?)\s*(?:از\s*)?(\d{2,4})\s*(?:تا|الی|-)\s*(\d{2,4})/);
    if (m) { const a = year2(+m[1]); const b = year2(+m[2]); if (a && b) return { yearMin: Math.min(a, b), yearMax: Math.max(a, b) }; }
    m = t.match(/(?:مدل|سال(?:\s*تولید|\s*ساخت)?)\s*(?:بالای|بالاتر\s*از)\s*(\d{2,4})/) || t.match(/(?:مدل|سال(?:\s*تولید|\s*ساخت)?)\s*(\d{2,4})\s*(?:به\s*(?:بالا|بعد)|و\s*بالاتر|به\s*بالاتر)/);
    if (m) { const a = year2(+m[1]); if (a) return { yearMin: a, yearMax: null }; }
    m = t.match(/(?:حداکثر|تا)\s*(?:مدل|سال)\s*(\d{2,4})/);
    if (m) { const a = year2(+m[1]); if (a) return { yearMin: null, yearMax: a }; }
    m = t.match(/(?:کارکرد|عمر)\s*(?:زیر|کمتر\s*از|حداکثر)\s*(\d{1,2})\s*سال/) || t.match(/حداکثر\s*(?:\d+\s*تا\s*)?(\d{1,2})\s*سال\s*کارکرد/);
    if (m) return { yearMin: SHAMSI_NOW - +m[1], yearMax: null, fromAge: true };
    m = t.match(/(?:مدل|سال(?:\s*تولید|\s*ساخت)?)\s*(\d{2,4})(?!\s*(?:سی|cc|هزار|میلیون|میلیارد))/);
    if (m) { const a = year2(+m[1]); if (a) return { yearMin: a, yearMax: a }; }
    return null;
  }
  /** A year right after a model name: «سانتافه ۲۰۱۲», «پانوراما ۱۴۰۳». */
  function yearNearModel(t) {
    const m = t.match(/(?:^|\s)(1[34]\d\d|19[7-9]\d|20[0-3]\d)(?!\d)(?!\s*(?:سی|cc|هزار|میلیون|میلیارد|تومان))/);
    return m && yearOk(+m[1]) ? +m[1] : null;
  }

  /** «کارکرد زیر ۲۰۰ هزار کیلومتر» → 200000; «کارکرد «۹۰۰ تا»» → ambiguous. */
  function kmIn(t) {
    let m = t.match(/(\d+(?:\.\d+)?)\s*(هزار)?\s*(?:کیلومتر|کیلو\s*متر|km)/);
    if (!m) m = t.match(/کارکرد\s*(?:زیر|کمتر\s*از|حداکثر|حدود|تا)?\s*(\d+(?:\.\d+)?)\s*(هزار)(?!\s*تومان)/);
    if (m) {
      let v = parseFloat(m[1]) * (m[2] ? 1000 : 1);
      if (!m[2] && v < 1000 && !/کیلومتر/.test(m[0])) return { ambiguous: true };
      if (!m[2] && v > 0 && v < 1000) v *= 1000; // «۱۴۰ کیلومتر» on a used car is thousands
      return { km: Math.round(v) };
    }
    if (/کارکرد\s*[«"]?\s*\d+\s*تا/.test(t)) return { ambiguous: true };
    return null;
  }

  function gearIn(t) {
    const auto = /اتوماتیک|اتومات|automatic|(^|\s)at(\s|$)/.test(t);
    const man = /دنده\s*ای|دنده\s*دستی|گیربکس\s*دستی|(^|\s)دستی|دنده\s*معمولی/.test(t);
    if (/(دنده|گیربکس)[^.،؛]{0,25}(فرقی\s*ندارد|مهم\s*نیست|آزاد)|(دنده|دستی)\s*یا\s*(اتوماتیک|اتومات)|(اتوماتیک|اتومات)\s*یا\s*(دنده|دستی)/.test(t)) return '';
    if (auto && !man) return 'اتوماتیک';
    if (man && !auto) return 'دنده‌ای';
    return '';
  }

  function colorsIn(t) {
    const c = t.replace(/داخل(ی)?\s*\S+(\s*(یا|و)\s*\S+)?/g, ' ').replace(/رنگ\s*(بدنه|شدگی)/g, ' ');
    if (/رنگ\s*(آزاد|مهم\s*نیست|فرقی\s*ندارد)/.test(c)) return [];
    const out = [];
    for (const col of COLORS) {
      const re = new RegExp(`(^|\\s)${col.replace(/\s/g, '\\s*')}(\\s|$|[،.,؛)])`);
      if (re.test(c)) { const v = col.replace(' ', '‌'); if (!out.includes(v)) out.push(v); }
    }
    return out;
  }

  function bodiesIn(t) {
    const want = [];
    const no = [];
    for (const cl of clauses(t)) {
      const hits = BODIES.filter(([, re]) => re.test(cl)).map(([k]) => k);
      if (!hits.length) continue;
      if (/فرقی\s*ندارد|آزاد|بدون\s*(محدودیت|تعصب)|مهم\s*نیست/.test(cl)) continue;
      for (const k of hits) (NEG.test(cl) ? no : want).push(k);
    }
    // «نوع بدنه (سدان یا شاسی‌بلند) و دنده فرقی ندارد»: the «فرقی ندارد» is in the next piece
    if (/نوع\s*بدنه[^.؛]{0,40}فرقی\s*ندارد|نوع\s*بدنه\s*آزاد|بدون\s*محدودیت\s*نوع\s*بدنه/.test(t)) return { body: [], noBody: no };
    return { body: [...new Set(want)], noBody: [...new Set(no)] };
  }

  function originIn(t) {
    const o = [];
    if (/غیر\s*(داخلی|تولید\s*داخل)|وارداتی|خارجی|ژاپنی|کره\s*ای|آلمانی/.test(t)) o.push('imported');
    if (/(^|\s)(ایرانی|داخلی)(\s|$)/.test(t) && !/غیر\s*داخلی/.test(t)) o.push('iranian');
    if (/مونتاژ/.test(t) && !o.includes('assembled')) o.push('assembled');
    return o;
  }

  function bodyCondIn(t) {
    if (/رنگ\s*شدگی\s*مجاز|رنگ\s*داشته\s*باشد\s*اشکالی\s*ندارد|رنگ\s*بدنه\s*مهم\s*نیست|رنگ\s*شدگی[^.،؛]{0,20}اهمیتی\s*ندارد/.test(t)) return 'any';
    if (/بدون\s*رنگ|بی\s*رنگ|بدون\s*رنگ\s*و\s*ضربه/.test(t)) return 'clean';
    if (/دور\s*رنگ/.test(t)) return 'tworound';
    if (/لکه\s*رنگ|لکه/.test(t)) return 'spot';
    return '';
  }

  /** A seller's or a trader's own car, from the pieces that talk about it. */
  const OWN = /معاوضه\s*با|دارای|خودروی\s*فعلی|ارزش\s*گذاری|قیمت\s*فروش/;
  function ownPieces(t) {
    const out = [];
    for (const s of t.split(/[.؛\n]/)) {
      for (const cl of s.split(/[()]/).map((x) => x.trim()).filter(Boolean)) {
        if (OWN.test(cl) || (/(^|\s)دارد(\s|$)/.test(cl) && !/خرید|دنبال|درخواست|قصد\s*خرید|منتظر/.test(cl))) out.push(cl);
      }
    }
    return out;
  }
  function ownCar(text) {
    const f = findModels(text);
    const y = yearsIn(f.rest) || (yearNearModel(f.rest) ? { yearMin: yearNearModel(f.rest) } : null);
    const k = kmIn(f.rest);
    const body = (text.match(/(اتاق\s*تعویض|بدون\s*رنگ|بی\s*رنگ|دور\s*رنگ|\d\s*لکه\s*رنگ|تصادفی|سالم)/) || [])[1] || '';
    return {
      model: f.models[0] ? f.models[0].label : '', keys: f.models[0] ? f.models[0].keys : [],
      year: y ? y.yearMin || y.yearMax || null : null, km: k && k.km ? k.km : null, kmUnclear: !!(k && k.ambiguous), body: body.replace(/\s+/g, ' '),
    };
  }

  function typeOf(t) {
    if (/همکاری|اتوگالری|(^|\s)نمایشگاه\s*(دار|ماشین|خودرو)|دریافت\s*فایل\s*خودرو/.test(t)) return 'partner';
    if (/معاوضه|قصد\s*تعویض|تعویض\s*(خودرو|ماشین)|خودروی\s*فعلی|به\s*علاوه[^.]{0,30}نقد/.test(t)) return 'trade';
    if (/قیمت\s*فروش|ارزش\s*گذاری|قیمت\s*منصفانه|قصد\s*فروش|می\s*خواهد\s*(بفروشد|بفروشه)|فروش\s*(خودرو|ماشین)\s*(خود|ش)/.test(t)) return 'seller';
    return 'buyer';
  }

  /**
   * The request text → { type, name, want, own, smsOnly, callTomorrow, urgent, visitCity, incomplete: [reasons] }.
   * want: { models, exclude, priceMin, priceMax, cash, yearMin, yearMax, kmMax, gearbox, colors, body, noBody,
   *         origin, noChinese, bodyCond, installment, visitCity }
   */
  function parseRequest(raw) {
    const text = String(raw || '');
    const t = norm(text);
    const type = typeOf(t);
    const incomplete = [];
    const out = { type, want: null, own: null, smsOnly: false, callTomorrow: false, urgent: false, name: '', incomplete };

    const nm = text.match(/به\s*نام\s*([^\s:،,؛.()]+)/);
    if (nm) out.name = nm[1];
    out.smsOnly = /بلندگو(ی)?\s*گوشی[^.؛]{0,15}خراب|فقط\s*پیامک|درخواست\s*پیامک|پیامکی\s*\/?\s*پیام|تماس\s*نگیرید|پیامک\s*(بدهید|بزنید|ارسال\s*شود)/.test(t);
    out.callTomorrow = /تماس\s*(در\s*)?فردا|فردا\s*تماس/.test(t);
    out.urgent = /فوری\s*پیگیری|لطفا\s*فوری|لطفاً\s*فوری/.test(t);
    if (/مبهم|نیاز\s*به\s*(تایید|تأیید|شفاف)|نیازمند\s*شفاف/.test(t)) incomplete.push('متن پیام مبهم است');

    if (type === 'partner') return out;

    // the seller's / trader's own car: from its own pieces, and those pieces leave the «want» text
    let wantText = t;
    if (type === 'seller' || type === 'trade') {
      const pieces = ownPieces(t);
      const own = ownCar(pieces.join('. ') || (type === 'seller' ? t : ''));
      out.own = own;
      for (const p of pieces) wantText = wantText.replace(p, ' ');
      if (!own.model) incomplete.push('ماشین خودش معلوم نیست');
      else if (!own.year) incomplete.push('سال ماشین خودش');
      if (own.kmUnclear) incomplete.push('کارکرد ماشین خودش مبهم است');
      if (type === 'seller') return out;
    }

    const f = findModels(wantText);
    const w = {
      models: f.models, exclude: f.exclude, priceMin: null, priceMax: null, cash: null, yearMin: null, yearMax: null, kmMax: null,
      gearbox: '', colors: [], body: [], noBody: [], origin: [], noChinese: false, bodyCond: '', installment: false, visitCity: '',
    };
    out.want = w;
    const rest = f.rest;

    // budget
    const money = moneyIn(rest);
    const cashM = rest.match(/به\s*علاوه\s*/);
    const budget = [];
    for (let i = 0; i < money.length; i++) {
      const m = money[i];
      const before = rest.slice(Math.max(0, m.start - 30), m.start);
      if (/قسط|ماهی|ماهانه/.test(before + rest.slice(m.end, m.end + 12))) { w.installment = true; continue; }
      if (/پیش\s*پرداخت/.test(before)) { w.installment = true; continue; }
      // «(حدوداً ۵٫۵ و ۱ تا ۱٫۵ میلیارد مبهم بود)»: the text itself says the sum is unclear
      const sentence = sentenceAt(rest, m.start, m.end);
      if (/مبهم|نامشخص|تایید\s*دقیق|تأیید\s*دقیق/.test(sentence)) { incomplete.push('بودجه مبهم است'); continue; }
      if (cashM && m.start > cashM.index && m.start - cashM.index < 30 && /نقد/.test(rest.slice(m.end, m.end + 15))) { w.cash = m.value; continue; }
      budget.push(m);
    }
    if (budget.some((m) => m.foreign)) incomplete.push('بودجه به ارز است');
    const tm = budget.filter((m) => !m.foreign);
    if (tm.length) {
      const r = tm.find((m) => m.pair && tm.includes(m.pair));
      if (r) { const b = r.pair; w.priceMin = Math.min(r.value, b.value); w.priceMax = Math.max(r.value, b.value); }
      else w.priceMax = tm[0].value;
      const others = tm.filter((m) => m !== r && (!r || m !== r.pair));
      if (others.length > (r ? 0 : 1)) {
        const vals = new Set(others.map((m) => m.value));
        if (vals.size > 1 || (r && others.length)) { w.priceMax = Math.max(w.priceMax, ...others.map((m) => m.value)); incomplete.push('برای مدل‌ها بودجه‌های جدا گفته'); }
      }
    }
    // Sanity guard: an impossible range (max over 30 billion toman, or min over max) is not saved as a filter
    let budgetGuard = false;
    if (w.priceMax > 30e9 || (w.priceMin && w.priceMin > w.priceMax)) {
      w.priceMin = null; w.priceMax = null; budgetGuard = true;
      incomplete.push('بودجه نامشخص — بازبینی شود');
    }
    if (/قسطی|اقساط|قسط/.test(rest)) w.installment = true;

    // With two models or more, a year, gearbox or body condition said next to one of them is that
    // model's alone («MG 6 GT مدل ۲۰۱۶، مزدا ۳ …»): only the pieces naming no model count for all.
    const many = f.models.length > 1;
    const common = many ? f.neutral : rest;
    const y = yearsIn(common) || (f.models.length === 1 && yearNearModel(rest) ? { yearMin: yearNearModel(rest), yearMax: yearNearModel(rest) } : null);
    if (y && !(many && y.yearMin && y.yearMin === y.yearMax)) { w.yearMin = y.yearMin; w.yearMax = y.yearMax; }
    const k = kmIn(rest);
    if (k && k.km) w.kmMax = k.km;
    if (k && k.ambiguous) incomplete.push('کارکرد مبهم است');
    w.gearbox = gearIn(common);
    w.colors = colorsIn(common);
    const b = bodiesIn(rest);
    w.body = b.body; w.noBody = b.noBody;
    w.origin = originIn(rest);
    w.noChinese = /غیر\s*چینی|بدون\s*چینی|چینی\s*نباشد|چینی\s*نمی\s*خواهد/.test(rest);
    w.bodyCond = bodyCondIn(common);
    w.visitCity = CITIES.filter((c) => new RegExp(`(^|\\s)${c.replace(/\s/g, '\\s*')}(\\s|$|[،.,؛)])`).test(rest)).join('، ');
    out.visitCity = w.visitCity;

    if (!w.priceMax && !(type === 'trade' && (w.models.length || w.cash))) {
      if (!budgetGuard && !incomplete.includes('بودجه به ارز است')) incomplete.push('بودجه معلوم نیست');
    }
    if (!w.models.length && !w.priceMax) incomplete.push('مدل یا بودجه‌ای نگفته');
    if (type === 'trade' && !w.models.length && !w.priceMax && !w.body.length) incomplete.push('ماشینی که می‌خواهد معلوم نیست');
    out.incomplete = [...new Set(incomplete)];
    return out;
  }

  /** A short Persian line of a want: «پژو ۲۰۶ · تا ۲٫۵ میلیارد · ۱۳۹۸ به بالا · دنده‌ای». */
  function wantLine(w) {
    if (!w) return '';
    const faN = (s) => String(s).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
    const price = (v) => (v >= 1e9 ? `${faN(+(v / 1e9).toFixed(2))} میلیارد` : `${faN(Math.round(v / 1e6))} میلیون`).replace('.', '٫');
    const parts = [];
    if (w.models && w.models.length) parts.push(w.models.map((m) => m.label).join('، '));
    if (w.priceMin && w.priceMax) parts.push(`${price(w.priceMin)} تا ${price(w.priceMax)}`);
    else if (w.priceMax) parts.push(`تا ${price(w.priceMax)}`);
    if (w.yearMin && w.yearMax) parts.push(w.yearMin === w.yearMax ? `مدل ${faN(w.yearMin)}` : `${faN(w.yearMin)} تا ${faN(w.yearMax)}`);
    else if (w.yearMin) parts.push(`${faN(w.yearMin)} به بالا`);
    else if (w.yearMax) parts.push(`تا ${faN(w.yearMax)}`);
    if (w.kmMax) parts.push(`کارکرد تا ${faN(Math.round(w.kmMax / 1000))} هزار`);
    if (w.gearbox) parts.push(w.gearbox);
    return parts.join(' · ');
  }

  // ---------- a request as lead fields, a row of an Excel export as an incoming lead ----------
  const LS = () => root.NojaLeads || (typeof require === 'function' ? require('./leads') : null);
  const XL = () => root.NojaXlsx || (typeof require === 'function' ? require('./xlsx') : null);

  /** The fields read from a request, as the `set` of a patch (base: when it was said, for «فردا»). */
  function fieldsOf(text, base) {
    const p = parseRequest(text || '');
    const set = { type: p.type, incomplete: p.incomplete, parsed: true };
    if (p.want) set.want = p.want;
    if (p.own) set.own = p.own;
    if (p.smsOnly) set.smsOnly = true;
    if (p.urgent) { set.urgent = true; set.urgentWhy = 'در پیام خواسته'; }
    if (p.callTomorrow && LS()) { const S = LS(); set.nextCall = S.dayStart(S.dayOf(base || Date.now()) + 1); set.nextLabel = 'خودش گفته بود فردا تماس'; }
    if (p.name) set.name = p.name;
    return set;
  }

  /**
   * A row of the messages export (full_name, username, phone_number, comment, platform, id,
   * contact_id, channel_id, created_at) → an incoming lead for the host (POST /api/leads/import).
   * created_at is the lead's time; the note id comes from the row id, so the same file twice adds nothing.
   */
  function importRow(r, source) {
    const s = (v) => String(v == null ? '' : v).trim();
    const createdAt = XL() ? XL().excelTime(r.created_at) : null;
    const request = s(r.comment);
    const ext = [];
    if (s(r.id)) ext.push(`id:${s(r.id)}`);
    if (s(r.contact_id)) ext.push(`contact:${s(r.contact_id)}`);
    const fields = fieldsOf(request, createdAt || Date.now());
    const urgent = !!fields.urgent;
    delete fields.urgent; delete fields.urgentWhy;
    const name = s(r.full_name) || fields.name || '';
    delete fields.name;
    const rowId = s(r.id).replace(/[^A-Za-z0-9_-]/g, '');
    return {
      phone: s(r.phone_number || r.phone), name, instagram: s(r.username), request, source: s(r.platform) || source || 'اینستاگرام کارگزین',
      extIds: ext.filter((x) => /^[a-z]+:[A-Za-z0-9:._-]{1,80}$/.test(x)), createdAt, noteId: rowId ? `x:${rowId}`.slice(0, 48) : undefined, urgent, fields,
    };
  }

  const api = { parseRequest, wantLine, norm, findModels, marketItem, moneyIn, MODELS, fieldsOf, importRow };
  root.NojaLeadParse = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
