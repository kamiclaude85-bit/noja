/*
 * «پیگیری لید» → ads: the active ads that fit what a buyer wants, best offer first.
 *
 * No price logic of its own: an ad's usual price and how good its price is come from deals.js
 * (computeDeals / priceVerdict), and «active» is deals.js lifeOf — the same answers as
 * «پیشنهاد ویژه». A buyer with no model goes through «خرید با بودجه» (budgetPicks).
 *
 * Used by the panels (the lead's card) and by the bot (src/leadbot.js), which sends the matched
 * ads to the host so a buyer becomes «فوری» when a new good ad fits.
 * Works in the browser (globalThis.NojaLeadMatch) and in Node (module.exports).
 */
(function (root) {
  'use strict';

  const P = root.NojaParser || (typeof require === 'function' ? require('./parser') : null);
  const D = root.NojaDeals || (typeof require === 'function' ? require('./deals') : null);

  // ---------- what kind of car an ad is (moved here from public/core.js carClass) ----------
  const IRAN_MAKES = ['پژو', 'سمند', 'دنا', 'رانا', 'پراید', 'تیبا', 'ساینا', 'کوییک', 'شاهین', 'سایپا', 'زامیاد', 'تارا', 'آریسان', 'وانت آریسان', 'پیکان', 'ری را', 'ایران خودرو', 'ریسپکت', 'نیسان آبی']
    .map((x) => P.normalizeText(x));
  const ASSEMBLED_MAKES = ['فونیکس', 'ام وی ام', 'جک', 'کی ام سی', 'بسترن', 'هایما', 'دیگنیتی', 'فیدلیتی', 'لاماری', 'آریو'].map((x) => P.normalizeText(x));
  // For «بدون چینی»: makes from China, and Iranian names on a Chinese base (made here from a Chinese
  // car: KMC = JAC/Kaiyi, فونیکس/ام وی ام = Chery, دیگنیتی/فیدلیتی = Brilliance/Changan, …).
  // Names as in Divar's catalog (src/car-models.js); «ون …», «وانت …», «پیکاپ …» are read without that word.
  const CHINESE_MAKES = [
    // made in China
    'چری', 'جیلی', 'چانگان', 'چانگهه', 'بایک', 'برلیانس', 'لیفان', 'هاوال', 'گریت وال', 'بی وای دی', 'دانگ فنگ', 'جی ای سی', 'گک', 'ام جی',
    'بسترن', 'بستیون', 'هایما', 'دایون', 'ریگان', 'هن تنگ', 'سوئیست', 'لوکانو', 'نتا', 'زوتی', 'بورگوارد', 'جتور', 'ونوسیا', 'وویا', 'لیپ موتور',
    'آواتار', 'آی ام', 'ایکس پنگ', 'اوشان', 'بیسو', 'دامای', 'هونگچی', 'رووی', 'اس دبلیو ام', 'اسکای ول', 'فوتون', 'جی ام سی', 'سینوگلد', 'لونا',
    'اینرودز', 'ایرس', 'ارس', 'بی ای دبلیو', 'جوی لانگ', 'دییر', 'ریچ', 'گینگ لینگ', 'فاو', 'مکسوس', 'نامی', 'هافی لوبو', 'هیوسو', 'زد ایکس اتو',
    // Iranian names on a Chinese base
    'کی ام سی', 'فونیکس', 'ام وی ام', 'جک', 'دیگنیتی', 'فیدلیتی', 'لاماری', 'آریو', 'شوال', 'اکستریم', 'مکث موتور', 'فردا', 'وی جی وی',
  ].map((x) => P.normalizeText(x));
  // not sure (left out until confirmed): Persian names whose base is unclear; لوکسژن is Taiwanese
  const CHINESE_UNSURE = ['آرتابان', 'اونترا', 'اینوی', 'بی ای سی', 'تیگارد', 'تیسان', 'راین', 'سیناد', 'کاپرا', 'لاماکو', 'مارس', 'ریسپکت', 'ری را'];
  const startsWithAny = (k, list) => list.some((b) => k === b || k.startsWith(`${b} `));
  const bare = (k) => P.normalizeText(k).replace(/^(ون|وانت|پیکاپ)\s+/, '');
  // the list in use: CHINESE_MAKES unless «تنظیمات ← پیگیری لید» has its own (setChineseMakes)
  let chineseNow = CHINESE_MAKES;
  const isChinese = (k) => startsWithAny(bare(k), chineseNow);
  const memo = new Map();
  /** Use another list of Chinese makes (null or empty: the default). Returns the list in use. */
  function setChineseMakes(list) {
    const next = Array.isArray(list) && list.length ? Array.from(new Set(list.map((x) => P.normalizeText(String(x || '')).trim()).filter(Boolean))) : CHINESE_MAKES;
    if (next.join('|') !== chineseNow.join('|')) { chineseNow = next; memo.clear(); }
    return chineseNow;
  }
  /** Is a make name in Divar's catalog (src/car-models.js)? «ون جک» counts for «جک». */
  function inCatalog(make) {
    const m = P.normalizeText(String(make || '')).trim();
    const models = root.NojaCarModels || (typeof require === 'function' ? require('./car-models') : []);
    return !!m && models.some((x) => { const k = bare(x); return k === m || k.startsWith(`${m} `); });
  }
  /** { origin: ایرانی | مونتاژ | وارداتی, body: سدان | شاسی‌بلند | هاچبک | وانت | ون, chinese } */
  function classOf(p) {
    const m = P.modelOf(p);
    const ck = `${m.key}|${m.trim}|${p.brand || ''}|${p.year > 1900 ? 'w' : 's'}`;
    let c = memo.get(ck);
    if (c) return c;
    const name = P.normalizeText(`${m.label} ${m.trim} ${p.brand || ''}`);
    const k = m.key;
    const origin = /مونتاژ/.test(name) ? 'مونتاژ'
      : startsWithAny(k, ASSEMBLED_MAKES) ? 'مونتاژ'
        : p.year > 1900 || /وارداتی/.test(name) ? 'وارداتی'
          : startsWithAny(k, IRAN_MAKES) ? 'ایرانی' : 'مونتاژ';
    const body = /وانت|پیکاپ|پادرا|(^| )z ?2[48]( |$)|اکستند|کارون|دو کابین|تک کابین/.test(name) ? 'وانت'
      : /(^| )ون( |$)/.test(name) ? 'ون'
        : /(^| )sd( |$)|صندوق/.test(name) ? 'سدان'
          : /تیگو|(^| )x(22|33|55|60|70|5|7)( |$)|ix ?35|ix ?55|توسان|سانتافه|اسپورتیج|سورنتو|(^| )fx( |$)|جک s5|h30|کراس|cs ?35|cs ?55|راوفور|پاترول|لندکروزر|پرادو|bx ?\d|هاوال|t77|t99|ایگل|(^| )t8( |$)|جک j4|سمند x7|کاپرا|مونجارو|کوراندو|رکستون|تیوولی|پالیسید|کونا|cx ?\d|qx|q5|q7|گرند ویتارا|جیمنی|کیکس|قشقایی|ایکس تریل|مورانو|تاهو|شاسی/.test(name) ? 'شاسی‌بلند'
            : /(^| )206( |$)|207|i20|i10|تیبا 2|کوییک|پراید 111|پراید 141|هاچبک|ساندرو|ریو|پیکانتو|ام جی 3|315 هاچ|گلف|پولو|یاریس/.test(name) ? 'هاچبک'
              : 'سدان';
    c = { origin, body, chinese: isChinese(k) };
    if (memo.size > 20000) memo.clear();
    memo.set(ck, c);
    return c;
  }

  const ORIGIN_FA = { iranian: 'ایرانی', assembled: 'مونتاژ', imported: 'وارداتی' };
  const BODY_FA = { 'سدان': 'سدان', 'شاسی‌بلند': 'شاسی‌بلند', 'نیم‌شاسی': 'شاسی‌بلند', 'هاچ‌بک': 'هاچبک', 'وانت': 'وانت', 'ون': 'ون', 'کوپه': 'سدان' };
  // «بدنه» of a lead → the worst body level of BODY_LEVELS (parser.js) that is still fine
  const BODY_MAX = { clean: 1, spot: 2, tworound: 4 };
  const shamsi = (y) => (y > 1700 ? y - 621 : y);
  const norm = (s) => P.normalizeText(String(s || '')).replace(/\s+/g, '');

  const keysOf = (list) => new Set((list || []).flatMap((m) => m.keys || []));
  const CITY_NAMES = ['تهران', 'کرج', 'مشهد', 'اصفهان', 'شیراز', 'تبریز', 'اهواز', 'قم', 'رشت', 'کرمانشاه', 'ارومیه', 'کرمان', 'یزد', 'همدان', 'قزوین', 'اراک', 'ساری', 'گرگان', 'زنجان', 'اردبیل', 'بندرعباس', 'زاهدان'];

  /** A model asked for by a market name («سراتو YD») also has that name's years. */
  const wantedCar = (p, w) => {
    const k = P.modelOf(p).key;
    return (w.models || []).some((m) => {
      if (!(m.keys || []).includes(k)) return false;
      // the online panel keeps a wanted model as its label and keys only: the name is read back from the label
      const n = m.yearMin ? m : (m.label && P.marketName(m.label));
      return !n || !n.yearMin || P.marketMatch(p, { models: m.keys, yearMin: n.yearMin, yearMax: n.yearMax, not: n.not, gen: n.gen }, true);
    });
  };

  /** Does an ad meet the lead's conditions (all but model and price)? */
  function fits(p, w) {
    const ys = p.year ? shamsi(p.year) : null;
    if (w.yearMin && (ys == null || ys < shamsi(w.yearMin))) return false;
    if (w.yearMax && (ys == null || ys > shamsi(w.yearMax))) return false;
    if (w.kmMax && p.mileage != null && p.mileage > w.kmMax) return false;
    if (w.gearbox) {
      // the ad's gearbox field, or its title when the field is empty («دنا … اتومات», «۲۰۷ دنده‌ای»)
      const g = norm(p.gearbox);
      const t = norm(p.title);
      const auto = g ? /اتومات|automatic|cvt|dct/.test(g) : /اتومات|اتوماتیک|automatic|cvt/.test(t) ? true : /دنده(ای)?|دستی|manual/.test(t) ? false : null;
      if (auto != null && (w.gearbox === 'اتوماتیک' ? !auto : auto)) return false;
    }
    if (w.colors && w.colors.length && p.color) {
      const c = norm(p.color);
      if (!w.colors.some((x) => c.includes(norm(x)))) return false;
    }
    const cls = (w.body && w.body.length) || (w.noBody && w.noBody.length) || (w.origin && w.origin.length) || w.noChinese ? classOf(p) : null;
    if (w.body && w.body.length && !w.body.some((b) => BODY_FA[b] === cls.body)) return false;
    if (w.noBody && w.noBody.some((b) => BODY_FA[b] === cls.body)) return false;
    if (w.origin && w.origin.length && !w.origin.some((o) => ORIGIN_FA[o] === cls.origin)) return false;
    if (w.noChinese && cls.chinese) return false;
    if (w.exclude && w.exclude.length && keysOf(w.exclude).has(P.modelOf(p).key)) return false;
    if (w.bodyCond && BODY_MAX[w.bodyCond] != null) {
      const lv = P.bodyCondition(p).level;
      if (lv && P.BODY_LEVELS[lv] && P.BODY_LEVELS[lv].rank > BODY_MAX[w.bodyCond]) return false;
    }
    return true;
  }

  /**
   * The price band of a lead (toman, as the ad prices): tolerance = 2% of the top, between 10M and 100M.
   * Only a top: [max − tol, max + tol]; a bottom and a top: [min − tol, max + tol]. No top: { lo: min, hi: null }.
   */
  function priceBand(w) {
    let max = Math.max(Number(w && w.priceMax) || 0, 0); // a negative budget is no budget
    let min = Math.max(Number(w && w.priceMin) || 0, 0);
    if (max && min > max) [min, max] = [max, min]; // typed the other way round
    if (!max) return { lo: min, hi: null, tol: 0 };
    const tol = Math.min(Math.max(0.02 * max, 10e6), 100e6);
    return { lo: Math.max((min || max) - tol, 0), hi: max + tol, tol };
  }

  /**
   * The ads for one lead.
   * posts: market posts (deals.marketPost), deals: computeDeals(posts) Map, opts: { now, life, guide, limit }.
   * Returns { mode: models | budget, items: [{ token, post, deal, pct, zone, good }], total, good, insufficient, noActive, usual } or null.
   *   pct: price against the usual price (−0.07 = 7% under); good: «عالی» or «خوب» and not «با احتیاط».
   *   When no active ad fits, one of two labels:
   *     insufficient («بودجه ناکافی»): the model's usual price (deals.js) in the lead's years is above the budget;
   *     noActive («آگهی فعال نداریم»): the usual price is within the budget, or there is none — the market has no ad now.
   */
  // Cargozin works for a buyer only after a confirmed prepayment or a signed contract: the bot's full list and its auto-search are for these stages
  const FULL_STAGES = ['active', 'visit', 'inspect'];
  // the stage sets live in leads.js (loaded after this file in the browser, so read when used)
  const LL = () => root.NojaLeads || (typeof require === 'function' ? require('./leads') : null);
  /** Paid (the host's flag) and in a working stage. A lead without the flag (old callers, the PC) keeps the full list. */
  function fullAccess(lead) {
    if (!lead || lead.paid === undefined) return true;
    return !!lead.paid && FULL_STAGES.includes(LL().normStage(lead.stage || 'new'));
  }
  const isPersonal = (p) => !!p && p.seller !== 'dealer' && p.source !== 'hamrah' && p.source !== 'k45';

  function matchLead(lead, posts, deals, { now = Date.now(), life = null, guide = null, limit = 10 } = {}) {
    const w = lead && lead.want;
    if (!w || !lead || lead.type === 'seller' || lead.type === 'partner') return null;
    const keys = keysOf(w.models);
    const band = priceBand(w);
    const max = band.hi;
    const min = band.lo;
    if (!keys.size && !max) return null;
    const active = posts.filter((p) => p && !p.removed && p.price > 0 && !P.fakePrice(p.price) && D.lifeOf(p, now, life).status === 'active');
    let cand;
    let mode;
    if (keys.size) {
      mode = 'models';
      cand = active.filter((p) => keys.has(P.modelOf(p).key) && wantedCar(p, w) && (!max || p.price <= max) && p.price >= min);
    } else {
      // no model: «خرید با بودجه» over the active ads
      mode = 'budget';
      cand = D.budgetPicks(active, deals, { min, max, kmMax: w.kmMax || null }).picks.map((x) => x.post);
    }
    cand = cand.filter((p) => !D.isInstallment(p) && !D.isBuyAd(p) && fits(p, w));
    const full = fullAccess(lead);
    if (!full) { cand = cand.filter(isPersonal); limit = Math.min(limit, 10); } // not paid yet: at most 10 personal ads
    // the city of the visit, when it is a city (not a province): ads of other cities are left out (unknown place stays)
    const cities = String(w.visitCity || '').split(/[،,]/).map((x) => x.trim()).filter((x) => CITY_NAMES.includes(x));
    if (cities.length) cand = cand.filter((p) => { const c = P.placeOf(p.subtitle).split('،')[0].trim(); return !c || cities.includes(c); });
    const items = cand.map((p) => {
      const d = deals.get(p.token) || null;
      const pct = d && d.expected ? (p.price - d.expected) / d.expected : null;
      const v = d && d.expected ? D.priceVerdict(p.price, d.expected, d.fairTop) : null;
      const zone = v ? v.zone : null;
      return { token: p.token, post: p, deal: d, pct, zone, good: !!(d && !d.caution && (zone === 'great' || zone === 'good')) };
    });
    // best offer first: a known price under its usual one, then the rest; «با احتیاط» and unknown last
    const rank = (x) => (x.deal ? (x.deal.caution || x.zone === 'suspect' ? 1 : 0) : 2);
    items.sort((a, b) => rank(a) - rank(b) || (a.pct == null ? 1 : b.pct == null ? -1 : a.pct - b.pct) || a.post.price - b.post.price);
    let insufficient = null;
    let usual = null;
    if (mode === 'models' && max) {
      // the usual price of the model in the years asked for (deals.js «قیمت‌یاب»)
      const g = (guide || D.priceGuide(posts, { now, life })).filter((x) => keys.has(x.modelKey) && wantedCar({ brand: x.modelKey, year: x.year }, w) && x.enough && x.market
        && (!w.yearMin || shamsi(x.year) >= shamsi(w.yearMin)) && (!w.yearMax || shamsi(x.year) <= shamsi(w.yearMax)));
      if (g.length) {
        const lo = g.reduce((a, b) => (b.market < a.market ? b : a));
        usual = { price: lo.market, label: lo.label, year: lo.year };
        if (!items.length && lo.market > max) insufficient = usual;
      }
    }
    const noActive = !items.length && !insufficient;
    return { mode, items: items.slice(0, limit), total: items.length, good: items.filter((x) => x.good), insufficient, noActive, usual, full };
  }

  /** The models of a lead that no saved search covers (from the ads each search has read). */
  function uncovered(lead, coveredKeys) {
    const w = lead && lead.want;
    if (!w || !w.models) return [];
    return w.models.filter((m) => (m.keys || []).length && !(m.keys || []).some((k) => coveredKeys.has(k)));
  }

  /** A link as people read it (Divar's Persian slugs unescaped: shorter in an SMS too). */
  const readableUrl = (u) => { try { return decodeURI(u || ''); } catch (_) { return u || ''; } };

  /** The short link of a Divar ad: divar.ir/v/<token> (Divar opens the ad from its token alone). Other sites: none. */
  function shortLink(p) {
    if (!p || !/^[A-Za-z0-9_-]{4,32}$/.test(p.token || '') || (p.source && p.source !== 'divar') || !/(^|[./])divar\.ir\//.test(String(p.url || 'divar.ir/'))) return '';
    return `https://divar.ir/v/${p.token}`;
  }

  /**
   * A short text for the customer, one ad a few lines: model and trim, year, mileage, body, price,
   * neighbourhood and how the price stands. No link unless withLink — the customer should not go to
   * the seller directly; with it, only Divar's short link (divar.ir/v/<token>), nothing for other sites.
   */
  function sendText(items, { withLink = false, fa = (s) => String(s).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]) } = {}) {
    const price = (v) => (v >= 1e9 ? `${fa(+(v / 1e9).toFixed(3))} میلیارد`.replace('.', '٫') : `${fa(Math.round(v / 1e6))} میلیون`);
    return items.map((x, i) => {
      const p = x.post;
      const m = P.modelOf(p);
      const name = [m.label, m.trim].filter(Boolean).join(' ') || p.title;
      const bc = P.bodyCondition(p);
      // «بدنه سالم» → «بدنه: سالم»
      const body = (bc.level && P.BODY_LEVELS[bc.level] ? P.BODY_LEVELS[bc.level].label : (p.body || '')).replace(/^بدنه\s+/, '');
      // «تهران، صادقیه» → the neighbourhood; only a city → the city
      const place = P.placeOf(p.subtitle).split('،').map((s) => s.trim()).filter(Boolean);
      const where = place.length > 1 ? `محله: ${place.slice(1).join('، ')}` : place[0] ? `شهر: ${place[0]}` : '';
      const km = p.mileage == null ? '' : p.mileage < 1000 ? 'صفر کیلومتر' : `${fa(Math.round(p.mileage / 1000))} هزار کیلومتر`;
      const specs = [p.year ? `مدل ${fa(p.year)}` : '', km, body ? `بدنه: ${body}` : ''].filter(Boolean).join('، ');
      const vs = x.pct == null ? '' : x.pct < -0.005 ? ` (${fa(Math.round(-x.pct * 100))}٪ زیر قیمت معمول)` : x.pct > 0.005 ? ` (${fa(Math.round(x.pct * 100))}٪ بالاتر از قیمت معمول)` : ' (هم‌قیمت بازار)';
      const link = withLink ? shortLink(p) : '';
      return [`${fa(i + 1)}. ${name}`, specs, `قیمت: ${price(p.price)} تومان${vs}`, where, link].filter(Boolean).join('\n');
    }).join('\n\n');
  }

  /**
   * What the bot sends to the host for each open buyer: { leadId: { tokens, good: [{ t, f }] } }
   * (f = when the ad was first seen; the host makes the lead «فوری» for a good ad newer than it knew).
   */
  function matchesPayload(leads, posts, deals, { now = Date.now(), life = null, guide = null, onMatch = null } = {}) {
    const out = {};
    const g = guide || D.priceGuide(posts, { now, life });
    for (const l of leads) {
      if (!l || l.deleted || LL().isClosed(l) || !['buyer', 'trade', undefined].includes(l.type)) continue;
      const m = matchLead(l, posts, deals, { now, life, guide: g, limit: 30 });
      if (!m) continue;
      if (onMatch) onMatch(l, m);
      // p: the current price of each matched ad (the host sees a drop against the last one it saw)
      out[l.id] = { tokens: m.items.map((x) => x.token), good: m.good.map((x) => ({ t: x.token, f: x.post.firstSeenAt || 0 })), p: Object.fromEntries(m.items.map((x) => [x.token, x.post.price])) };
    }
    return out;
  }

  // ---------- «بخش مشتری» of an active case (host/lib/casework.php keeps the states; the matching is here, once) ----------
  const NEAR_CITIES = ['تهران', 'کرج', 'شهریار', 'اسلامشهر', 'ری', 'قدس', 'ورامین', 'پردیس', 'بومهن', 'رباط کریم', 'ملارد', 'پاکدشت', 'دماوند', 'نسیم‌شهر', 'نسیم شهر', 'گلستان', 'صفادشت', 'فشافویه'];
  const FLAGS = [['تصادف', /تصادف/], ['ضربه', /ضربه/], ['سینی', /سینی/], ['شاسی', /شاسی/], ['کف صندوق', /کف\s*صندوق/], ['رنگ‌شدگی', /رنگ\s*(?:شدگی|شده)|دوررنگ|تمام\s*رنگ/]];
  const NUM_FA = { یک: 1, دو: 2, سه: 3, چهار: 4, پنج: 5, شش: 6 };
  /** «2 لکه رنگ», «رنگ ۳ قطعه», «یک رنگ»: the number of painted panels the text says, or null (the text is never trusted, only a hint). */
  function paintCount(text) {
    const t = P.normalizeText(String(text || ''));
    if (/بدون\s*(?:هیچ\s*)?رنگ|بی\s*رنگ|(?:کاملا|کاملاً)?\s*(?:تمام\s*)?پلمپ/.test(t)) return 0;
    const m = t.match(/(\d+|یک|دو|سه|چهار|پنج|شش)\s*(?:لکه|قطعه|ور|المان|نقطه)?\s*رنگ/) || t.match(/رنگ\s*(?:در|روی)?\s*(\d+)\s*(?:لکه|قطعه|ور|المان|نقطه)/);
    if (!m) return null;
    const v = /^\d+$/.test(m[1]) ? Number(m[1]) : NUM_FA[m[1]];
    return v == null || v > 20 ? null : v;
  }
  const trimWanted = (t) => { const s = norm(t); return !s ? '' : /^\d+$/.test(s) ? `تیپ${s}` : s; };

  /**
   * The ads for one case: the lead matcher plus what only a case needs. Nothing is hidden because of its text:
   * an ad whose text hints at a hit/paint, or whose trim is unknown, only goes lower. Wrong trim and a city far away are left out.
   * want: { models, priceMin, priceMax, yearMin, minYear, kmMax, trim, maxPaintedPanels, visitCity, … }.
   * Returns { items: [{ token, post, deal, pct, zone, good, hints, paint, trimUnknown, inB }], total } (best first), or null.
   */
  function matchCase(want, posts, deals, { now = Date.now(), life = null } = {}) {
    const w0 = want || {};
    const w = { ...w0, visitCity: '' };
    if (w0.minYear && (!w.yearMin || shamsi(w0.minYear) > shamsi(w.yearMin))) w.yearMin = w0.minYear;
    const r = matchLead({ type: 'buyer', want: w }, posts, deals, { now, life, limit: 1e6 });
    if (!r) return null;
    const cities = (w0.visitCity ? String(w0.visitCity).split(/[،,]/).map((x) => x.trim()).filter(Boolean) : NEAR_CITIES);
    const tw = trimWanted(w0.trim);
    const maxPaint = w0.maxPaintedPanels == null ? 1 : Number(w0.maxPaintedPanels);
    const min = Number(w0.priceMin) || 0;
    const max = Number(w0.priceMax) || 0;
    const items = [];
    for (const x of r.items) {
      const p = x.post;
      const place = P.placeOf(p.subtitle).split('،')[0].trim();
      if (place && !cities.includes(place)) continue;
      let trimUnknown = false;
      if (tw) {
        const t = norm(P.modelOf(p).trim);
        if (!t) { trimUnknown = !norm(p.title).includes(tw); } else if (!t.includes(tw)) continue;
      }
      const text = `${p.title || ''} ${p.description || p.desc || ''}`;
      const hints = FLAGS.filter(([, re]) => re.test(text)).map(([n]) => n);
      const paint = paintCount(text);
      if (paint != null && paint > maxPaint && !hints.includes('رنگ‌شدگی')) hints.push(`${paint} رنگ`);
      const penalty = (trimUnknown ? 1 : 0) + hints.length * 2;
      items.push({ ...x, hints, paint, trimUnknown, inB: p.price > 0 && (!max || p.price <= max) && p.price >= min, penalty });
    }
    items.sort((a, b) => a.penalty - b.penalty); // stable: the matcher's best-offer order stays inside a level
    return { items, total: items.length };
  }

  /**
   * The case's lists from the matched items and the host's per-ad states ({ token: { state, reason } }):
   * a rejected ad is never in «گزینه‌ها» (it stays in «رد شده‌ها», even when it no longer matches, and can be restored); the rest keep their order.
   */
  function splitByState(items, states, rejectedPosts = []) {
    const st = states || {};
    const options = [];
    const rejected = [];
    const seen = new Set();
    for (const x of items || []) {
      const s = st[x.token];
      seen.add(x.token);
      if (s && s.state === 'rejected') rejected.push({ ...x, state: 'rejected', reason: s.reason || '' });
      else options.push({ ...x, state: (s && s.state) || 'new' });
    }
    for (const p of rejectedPosts) if (p && !seen.has(p.token) && st[p.token] && st[p.token].state === 'rejected') rejected.push({ token: p.token, post: p, state: 'rejected', reason: st[p.token].reason || '' });
    return { options, rejected };
  }

  /** «چرا چیزی پیدا نشد؟»: how many ads fit with each filter let go, one at a time. */
  function relaxedCounts(want, posts, deals, opts) {
    const w = want || {};
    const n = (x) => { const r = matchCase(x, posts, deals, opts); return r ? r.total : 0; };
    return {
      asked: n(w),
      noBudget: n({ ...w, priceMin: 0, priceMax: 0 }),
      noYear: n({ ...w, yearMin: 0, minYear: 0, yearMax: 0 }),
      noKm: n({ ...w, kmMax: 0 }),
      noTrim: n({ ...w, trim: '' }),
    };
  }

  const api = { splitByState, matchCase, relaxedCounts, paintCount, NEAR_CITIES, priceBand, classOf, isChinese, setChineseMakes, inCatalog, chineseMakes: () => chineseNow.slice(), fits, matchLead, fullAccess, uncovered, sendText, matchesPayload, readableUrl, shortLink, CHINESE_MAKES, CHINESE_UNSURE };
  root.NojaLeadMatch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
