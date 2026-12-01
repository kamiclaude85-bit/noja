'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/parser.js');
const { postJson, buildDataset } = require('./fixtures/mock-divar.js');

test('digit and number parsing', () => {
  assert.equal(P.toEnDigits('۱۳۹۷'), '1397');
  assert.equal(P.parseNumber('۶۵۰٬۰۰۰٬۰۰۰ تومان'), 650000000);
  assert.equal(P.parseNumber('120,000'), 120000);
  assert.equal(P.parseNumber('۱٫۲ میلیارد'), 1200000000);
  assert.equal(P.parseNumber('۴۸۵ میلیون'), 485000000);
  assert.equal(P.parseNumber('توافقی'), null);
  assert.equal(P.normalizeYear('97'), 1397);
  assert.equal(P.normalizeYear('۰۲'), 1402);
  assert.equal(P.normalizeYear('1397'), 1397);
});

test('token extraction from Divar links', () => {
  assert.equal(P.extractTokenFromHref('/v/پژو-206-تیپ-2/AaBb12Cd'), 'AaBb12Cd');
  assert.equal(P.extractTokenFromHref('https://divar.ir/v/%D9%BE%DA%98%D9%88/gZ9x_Kq-1'), 'gZ9x_Kq-1');
  assert.equal(P.extractTokenFromHref('/v/AaBb12Cd'), 'AaBb12Cd');
  assert.equal(P.extractTokenFromHref('/s/tehran/car'), null);
});

test('extracts car specs from post JSON', () => {
  const json = postJson({
    title: 'پژو ۲۰۶ تیپ ۲ مدل ۱۳۹۷', subtitle: '۲ ساعت پیش در تهران، پونک', km: 125000, year: 1397,
    color: 'سفید', price: 485000000, description: 'دست اول', businessType: 'personal', seed: 'abc',
  });
  const p = P.extractPost(json, 'abc');
  assert.equal(p.title, 'پژو ۲۰۶ تیپ ۲ مدل ۱۳۹۷');
  assert.equal(p.subtitle, '۲ ساعت پیش در تهران، پونک');
  assert.equal(p.mileage, 125000);
  assert.equal(p.year, 1397);
  assert.equal(p.color, 'سفید');
  assert.equal(p.price, 485000000);
  assert.equal(p.gearbox, 'دنده‌ای');
  assert.equal(p.fuel, 'بنزینی');
  assert.equal(p.engine, 'سالم');
  assert.equal(p.insurance, '۸ ماه');
  assert.match(p.chassis, /شاسی جلو: سالم و پلمپ/);
  assert.match(p.chassis, /شاسی عقب: سالم و پلمپ/);
  assert.equal(p.images.length, 3);
  assert.equal(p.url, 'https://divar.ir/v/abc');
  assert.equal(p.seller, 'personal');
  assert.equal(p.sellerConfidence, 'high');
});

test('negotiable price', () => {
  const p = P.extractPost(postJson({ title: 't', km: 1, year: 1397, color: 'x', price: null }), 't1');
  assert.equal(p.price, null);
  assert.equal(p.priceText, 'توافقی');
});

test('dealer detection: Divar business marker', () => {
  const p = P.extractPost(postJson({ title: 't', km: 1, year: 1397, color: 'x', price: 1, businessType: 'premium-panel' }), 't');
  assert.equal(p.seller, 'dealer');
  assert.equal(p.sellerConfidence, 'high');
});

test('dealer detection: dealership badge text', () => {
  const p = P.extractPost(postJson({ title: 't', subtitle: 'لحظاتی پیش در تهران · نمایشگاه اتوگالری ستاره', km: 1, year: 1397, color: 'x', price: 1 }), 't');
  assert.equal(p.seller, 'dealer');
  assert.equal(p.sellerConfidence, 'high');
});

test('dealer detection: description keywords only => likely dealer', () => {
  const p = P.extractPost(postJson({
    title: 't', km: 1, year: 1397, color: 'x', price: 1,
    description: 'نمایشگاه خودرو آرمان\nخرید و فروش انواع خودروهای صفر و کارکرده\nساعات کاری ۹ تا ۲۱',
  }), 't');
  assert.equal(p.seller, 'dealer');
  assert.equal(p.sellerConfidence, 'low');
});

test('personal ad that merely mentions a dealership stays personal', () => {
  const p = P.extractPost(postJson({
    title: 't', km: 1, year: 1397, color: 'x', price: 1,
    description: 'ماشین شخصی، از نمایشگاه خریده بودم، دو سال دستمه. کارشناسی آزاد.',
  }), 't');
  assert.equal(p.seller, 'personal');
});

test('falls back to list-card info when details are missing', () => {
  const p = P.extractPost({}, 'tok', {
    title: 'پژو ۲۰۶ مدل ۹۷', image: 'https://s100.divarcdn.com/a.jpg',
    lines: ['پژو ۲۰۶ مدل ۹۷', '۱۲۰٬۰۰۰ کیلومتر', '۴۹۰٬۰۰۰٬۰۰۰ تومان', 'لحظاتی پیش در پونک'],
  });
  assert.equal(p.title, 'پژو ۲۰۶ مدل ۹۷');
  assert.equal(p.price, 490000000);
  assert.equal(p.mileage, 120000);
  assert.equal(p.subtitle, 'لحظاتی پیش در پونک');
  assert.deepEqual(p.images, ['https://s100.divarcdn.com/a.jpg']);
});

test('criteria matching', () => {
  const base = { title: 'پژو ۲۰۶ تیپ ۲', brand: 'پژو 206 تیپ ۲', year: 1397, price: 480e6, mileage: 100000 };
  assert.equal(P.matchesCriteria(base, { yearMin: 97, yearMax: 97 }), true);
  assert.equal(P.matchesCriteria({ ...base, year: 1396 }, { yearMin: 1397, yearMax: 1397 }), false);
  assert.equal(P.matchesCriteria({ ...base, year: null }, { yearMin: 1397 }), true);
  assert.equal(P.matchesCriteria({ ...base, year: null }, { yearMin: 1397, strictYear: true }), false);
  assert.equal(P.matchesCriteria(base, { keyword: '206' }), true);
  assert.equal(P.matchesCriteria({ ...base, title: 'پژو ۲۰۷', brand: 'پژو 207' }, { keyword: '۲۰۶' }), false);
  assert.equal(P.matchesCriteria(base, { priceMax: 450e6 }), false);
  assert.equal(P.matchesCriteria(base, { mileageMax: 90000 }), false);
});

test('search URL', () => {
  const url = P.buildSearchUrl({ city: 'tehran', query: 'پژو ۲۰۶', yearMin: 97, yearMax: 97 });
  const u = new URL(url);
  assert.equal(u.pathname, '/s/tehran/car');
  assert.equal(u.searchParams.get('q'), 'پژو ۲۰۶');
  assert.equal(u.searchParams.get('production-year'), '1397-1397');
});

test('whole mock dataset classifies as expected', () => {
  const { posts } = buildDataset(40);
  const parsed = Object.entries(posts).map(([t, j]) => P.extractPost(j, t));
  const dealers = parsed.filter((p) => p.seller === 'dealer').length;
  assert.equal(dealers, 16); // kinds 3 and 4 => 2 of every 5
  assert.ok(parsed.every((p) => p.year && p.mileage));
});

test('installments, guarantor, «شرایطی» … mean a dealer; negated ones do not', () => {
  const base = { title: 'پژو ۲۰۶ مدل ۹۷', description: 'دست اول، بی رنگ', fields: {} };
  const seller = (over) => P.classifySeller({ ...base, ...over });

  assert.equal(seller({}).seller, 'personal');
  for (const title of ['شاهین g مدل ۱۴۰۲ سانروف دار بیرنگ اقساط بدون ضامن', 'دنا پلاس شرایطی', 'تیبا ۹۹ فروش قسطی']) {
    const p = seller({ title });
    assert.equal(p.seller, 'dealer', title);
    assert.equal(p.sellerConfidence, 'medium');
    assert.match(p.sellerReasons[0], /اقساطی\/شرایطی/);
  }
  assert.equal(seller({ description: 'نقد و اقساط با حداقل پیش پرداخت' }).seller, 'dealer');
  assert.equal(seller({ fields: { 'امکان خرید قسطی': 'دارد' } }).seller, 'dealer');
  assert.equal(seller({ fields: { 'امکان خرید قسطی': 'ندارد' } }).seller, 'personal');
  // A private seller saying "no installments":
  assert.equal(seller({ description: 'فقط نقد، اقساط نداریم' }).seller, 'personal');
  assert.equal(seller({ description: 'قسطی نمی‌فروشم' }).seller, 'personal');
});

test('saved ads get the new seller rule; sure dealers stay dealers', () => {
  const old = { title: 'شاهین اقساط بدون ضامن', description: '', fields: {}, seller: 'personal', sellerConfidence: 'medium', sellerReasons: [] };
  assert.equal(P.reclassifySaved(old).seller, 'dealer');
  const sure = { title: 'پژو', description: '', fields: {}, seller: 'dealer', sellerConfidence: 'high', sellerReasons: ['برچسب «نمایشگاه در فردوس»'] };
  assert.deepEqual(P.reclassifySaved({ ...sure }).sellerReasons, ['برچسب «نمایشگاه در فردوس»']);
});

test('Persian dates, «X پیش», place and car model', () => {
  assert.deepEqual(P.jalaliToGregorian(1405, 8, 18), [2026, 11, 9]);
  assert.deepEqual(P.jalaliToGregorian(1404, 1, 1), [2025, 3, 21]);
  assert.deepEqual(P.jalaliToGregorian(1403, 12, 30), [2025, 3, 20]);
  assert.equal(new Date(P.parseFaDateTime('۱ فروردین ۱۴۰۵، ۰۰:۰۰')).toISOString(), '2026-03-20T20:30:00.000Z');
  assert.equal(P.parseFaDateTime('بدون تاریخ'), null);
  const at = Date.UTC(2026, 10, 9, 12);
  assert.equal(P.parseRelativeAgo('۳ ساعت پیش در تهران', at), at - 3 * 3600000);
  assert.equal(P.parseRelativeAgo('۲ هفته پیش', at), at - 14 * 86400000);
  assert.equal(P.parseRelativeAgo('دیروز در تهران', at), at - 86400000);
  assert.equal(P.parseRelativeAgo('نمایشگاه در فردوس', at), null);
  assert.equal(P.placeOf('۲ ساعت پیش در تهران، شهرری'), 'تهران، شهرری');
  assert.equal(P.placeOf('نمایشگاه در فردوس'), 'نمایشگاه در فردوس');
  // Saved ads without the exact date get an estimate, marked as such.
  const saved = P.estimatePublished({ subtitle: '۶ ساعت پیش در تهران، نارمک' }, at);
  assert.equal(saved.publishedAt, at - 6 * 3600000);
  assert.equal(saved.publishedApprox, true);
  // Model groups: same model whether read with breadcrumbs or from «برند و مدل».
  assert.equal(P.modelOf({ brand: 'شاهین G' }).key, P.modelOf({ brand: 'شاهین G CVT', make: 'سایپا', model: 'شاهین', trim: 'G CVT' }).key);
  assert.deepEqual(P.modelOf({ brand: 'پژو 206 SD V8' }), { key: 'پژو 206', label: 'پژو 206', trim: 'SD V8' });
  assert.equal(P.modelOf({}).label, 'نامشخص');
});

test('«X پیش» in words, for the «آگهی‌های تا چه مدت پیش» period', () => {
  const at = Date.UTC(2026, 10, 9, 12);
  const days = (s) => Math.round((at - P.parseRelativeAgo(s, at)) / 86400000);
  assert.equal(days('یک ماه پیش در تهران'), 30);
  assert.equal(days('دو هفته پیش'), 14);
  assert.equal(days('هفتهٔ پیش در کرج'), 7);
  assert.ok(days('بیش از یک ماه پیش') > 30);
  assert.equal(days('۳ هفته پیش'), 21);
  assert.equal(P.parseRelativeAgo('نردبان شده', at), null, 'bumped ads have no time');
  assert.equal(P.parseRelativeAgo('دقایقی پیش', at), at - 5 * 60000);
});

test('value tags: recent repairs and extras from the ad text; negations and bad signs', () => {
  const tags = (description, extra = {}) => P.valueTags({ title: '', description, ...extra }).map((t) => t.key);
  assert.deepEqual(tags('چهار حلقه لاستیک نو، تسمه تایم تازه عوض شده، باتری نو'), ['tires', 'timing', 'battery']);
  assert.deepEqual(tags('سانروف دار، رینگ اسپرت، دوربین دنده عقب'), ['sunroof', 'rims', 'sensor']);
  assert.deepEqual(tags('لاستیک نو نیست. سانروف ندارد'), [], 'negated');
  assert.deepEqual(tags('لاستیک ها نیاز به تعویض دارد'), ['tires-bad']);
  assert.deepEqual(tags('کمی روغن سوزی دارد'), ['oil']);
  assert.deepEqual(tags('', { insurance: '۱۱ ماه' }), ['insurance']);
  const boost = P.valueBoost(P.valueTags({ description: 'لاستیک نو تسمه تایم نو دیسک و صفحه نو سانروف رینگ اسپرت باتری نو کمک فنر نو لنت نو دست اول' }));
  assert.equal(boost, 0.05, 'capped at 5%');
  assert.ok(P.valueBoost(P.valueTags({ description: 'روغن سوزی دارد، نیاز به تعمیر' })) < 0);
});

test('model year: a Western year («۲۰۰۱») and a Persian one («۱۳۸۰») are the same year', () => {
  assert.equal(P.shamsiYear(2001), 1380);
  assert.equal(P.shamsiYear(1378), 1378);
  assert.equal(P.shamsiYear(null), null);
  assert.ok(P.yearInRange(2001, 1376, 1380));
  assert.ok(P.yearInRange(1997, 1376, 1380));
  assert.ok(!P.yearInRange(2002, 1376, 1380));
  assert.ok(!P.yearInRange(1996, 1376, 1380));
  assert.ok(P.yearInRange(1999, 1997, 2001), 'a range typed in Western years takes Western-year ads');
  assert.ok(!P.yearInRange(1379, 1997, 2001), '…and not Persian-year ads');
  assert.ok(P.yearInRange(null, 1376, 1380), 'unknown year is kept');
  const c = { query: 'پاترول 2 در', yearMin: 76, yearMax: 80 };
  assert.ok(P.matchesCriteria({ year: 2000, price: 2e9, brand: 'نیسان پاترول 2 در 4 سیلندر', title: 'پاترول مدل ۷۹' }, c));
  assert.ok(!P.matchesCriteria({ year: 2003, price: 2e9, brand: 'نیسان پاترول 2 در 4 سیلندر', title: 'پاترول' }, c));
});

test('a made-up price («۱٬۰۰۰ تومان») is not a price', () => {
  for (const n of [1000, 2000000, 9999999, 111111111, 1234567890]) assert.ok(P.fakePrice(n), String(n));
  for (const n of [10000000, 245000000, 1290000000, 2200000000, null, undefined, 0]) assert.ok(!P.fakePrice(n), String(n));
  assert.equal(P.offReason({ price: 1000, brand: 'نیسان پاترول 2 در 4 سیلندر' }, null), 'price');
});

test('door count: «2 در», «چهار درب», and «۴ در ۴» is four-wheel drive', () => {
  const d = P.doorsOf;
  assert.equal(d('نیسان پاترول 2 در 4 سیلندر'), 2);
  assert.equal(d('نیسان پاترول 4 در 6 سیلندر'), 4);
  assert.equal(d('پاترول ۴در ۴سیلندر موتور z'), 4);
  assert.equal(d('پاترول2در77تمام فابریک'), 2);
  assert.equal(d('پاترول چهار درب چهار سیلندر'), 4);
  assert.equal(d('پاترول دودر'), 2);
  assert.equal(d('دو درب'), 2);
  assert.equal(d('پاترول ۴ در ۴'), null);
  assert.equal(d('چهار در چهار'), null);
  assert.equal(d('هر دو درصد'), null);
  assert.equal(d('پژو 206 تیپ 2'), null);
  assert.equal(d(''), null);
  assert.equal(d(null), null);
});

test('a search keeps its own car: «پاترول 2 در» drops the 4-door, «پاژن» and a «پرادو»', () => {
  const two = { brand: 'نیسان پاترول 2 در 4 سیلندر', title: 'پاترول ۷۹', price: 2e9 };
  const posts = [two, two, two, two,
    { brand: 'نیسان پاترول 4 در 4 سیلندر', title: 'پاترول ۷۷ سالم', price: 2e9 },
    { brand: 'پاژن 2 در', title: 'پاژن موتور پاترول', price: 1e9 },
    { brand: 'تویوتا پرادو ۴ در ۴ سلیندر', title: 'پرادو ۲۰۰۱، پاترول', price: 5e9 }];
  const rule = P.searchRule({ query: 'پاترول 2 در' }, posts);
  assert.deepEqual(rule, { doors: 2, words: ['پاترول'] });
  assert.deepEqual(posts.map((p) => P.offReason(p, rule)), [null, null, null, null, 'model', 'model', 'model']);
  assert.equal(P.offReason({ brand: '', title: 'پاترول دو در مدل ۸۰', price: 2e9 }, rule), null, 'no brand field: the title decides');
  assert.equal(P.offReason({ brand: '', title: 'پاترول چهار در', price: 2e9 }, rule), 'model');

  // A nickname that is not in «برند و مدل» is not used, so nothing is lost.
  const l90 = [1, 2, 3, 4, 5].map(() => ({ brand: 'رنو تندر 90 E2', title: 'ال نود', price: 6e8 }));
  assert.equal(P.searchRule({ query: 'ال نود' }, l90), null);
  // Too few ads to judge by: only the door count.
  assert.deepEqual(P.searchRule({ query: 'پاترول 2 در' }, posts.slice(0, 2)), { doors: 2, words: [] });
  assert.equal(P.searchRule({ query: '' }, posts), null);
  assert.equal(P.searchRule(null, posts), null);
});

test('options are read from the ad text, with counts and «بدون»', () => {
  const o = (t) => P.optionsOf({ title: t });
  assert.deepEqual(o('سوناتا فول 4گرم 2 سرد'), { heat: 4, cool: 2, full: 'full' });
  assert.deepEqual(o('صندلیها4گرم و2سرد'), { heat: 4, cool: 2 });
  assert.deepEqual(o('دو گرمکن دو سردکن'), { heat: 2, cool: 2 });
  assert.equal(o('بدون گرمکن صندلی').heat, false);
  assert.equal(o('سقف پانوراما ندارد').panorama, false);
  // «سندفول» is about the papers, and «1394 گرم» is not a count of seats
  assert.deepEqual(o('2برگ سندفول کامل'), {});
  assert.deepEqual(o('چهار سیلندر 1394 گرم'), {});
  assert.equal(o('نیمه فول').full, 'half');
  assert.deepEqual(P.optionLabels({ title: 'فول 4گرم پانوراما' }).map((x) => x.label), ['۴ گرم', 'پانوراما', 'فول']);
  // not written: unknown, not «no»
  assert.equal(P.optionFeatures({ title: 'سوناتا' }).panorama, null);
});

test('a list of body problems that ends in «وجود نداره» is a clean body', () => {
  const lv = (d) => P.bodyCondition({ body: 'سالم و بی‌خط و خش', description: d }).level;
  assert.equal(lv('کوچک ترین زدگی یا قری یا خط و خش یا .... روی بدنه وجود نداره'), 'clean');
  assert.equal(lv('خط و خش داره ولی رنگ نداره'), 'minor');
  assert.equal(lv('دو لکه رنگ و خط و خش جزئی دارد. تعویض نداره'), 'paint');
});

test('«نه» inside a word is not «no»', () => {
  assert.equal(P.bodyCondition({ description: 'هیچگونه تصادفی نداشته فقط کاپوت رنگه' }).level, 'paint');
  assert.equal(P.bodyCondition({ description: 'بی رنگ و بی خط و خش' }).level, null);
  assert.equal(P.bodyCondition({ description: 'بدنه سالم وبدون خط و خش' }).level, null);
});

test('body: «رنک», «۳ الی ۴ لکه», frame damage a few words away, and «بیمه» nearby', () => {
  const lv = (d) => P.bodyCondition({ description: d }).level;
  assert.equal(lv('پژو206مدل 87کامل رنک بیمه تابرج 12'), 'full');
  assert.equal(lv('3الی4لکه رنگ'), 'paintMany');
  assert.equal(lv('فیس ۲۰۱۴ ۲ تیکه رنک گلگیر جلو'), 'paint');
  assert.equal(lv('سینی سرشاسی سمت شاگرد و پل رادیات خوردگی دارد'), 'accident');
  assert.equal(lv('شاسی ها و سینی ها سالم و پلمپ.بدون کوچکترین ضربه'), null);
  assert.equal(lv('داخل اتاق تمیز. ماشین سه چارلکه رنگ داره'), 'paintMany');
});

test('paint count with where on the car in between: «سه تیکه جلو رنگ»', () => {
  const lv = (d) => P.bodyCondition({ description: d }).level;
  assert.equal(lv('سه تیکه جلو رنگ بقیه بی عیب'), 'paintMany');
  assert.equal(lv('دو تیکه سمت راننده رنگ'), 'paint');
  assert.equal(lv('سه تیکه جلو بی رنگ'), null);
  assert.equal(lv('مدل 96 گلگیر سمت عقب رنگ'), 'paint', 'a model year is not a count');
});

test('«بدون …» lists: long with «و», with commas of body words; not past a named part or a full stop', () => {
  const lv = (d) => P.bodyCondition({ description: d }).level;
  assert.equal(lv('بدون هیچگونه رنگ ولکه وغوری وصافکاری شاسی ها کاملا فابریک'), null);
  assert.equal(lv('بدون رنگ ،لیسه ، خط و خش و قلمگیری'), null);
  assert.equal(lv('خودرو بیرنگ ،بدون خط وخش ،سند تک برگ'), null);
  assert.equal(lv('زاپاس نو بی خط و خش، تعویضی ها (دیسک و صفحه،باطری) نو'), null, 'replaced wear parts are not body');
  assert.equal(lv('بدون سر و صدا و ایراد دو سه لکه رنگ جزئی داره'), 'paintMany');
  assert.equal(lv('بی خط و خش، گلگیر جلو رنگ'), 'paint');
  assert.equal(lv('وضعیت بدنه: بدون رنگ، لیسه جزئی درب'), 'minor');
  assert.equal(lv('بدون تصادف. کاپوت رنگ شده'), 'paint');
  assert.equal(lv('بدون رنگ ولی گلگیر جلو صافکاری شده'), 'minor');
});

test('model names: words in another order, «پیش فروش» / «حواله» / «صفر کیلومتر», shared start', () => {
  const P = require('../src/parser');
  const key = (b) => P.modelOf({ brand: b }).key;
  assert.strictEqual(key('هیوندای سوناتا چهار سیلندر اتوماتیک YF'), 'هیوندای سوناتا yf');
  assert.strictEqual(key('پیش فروش فونیکس آریزو 8 (Z8) اکسلنت'), 'فونیکس آریزو 8 (z8)');
  assert.strictEqual(key('حواله تارا دنده ای V1 پلاس 6 سرعته'), 'تارا');
  assert.strictEqual(key('صفر کیلومتر هیوندای سوناتا'), 'هیوندای سوناتا');
  assert.strictEqual(key('ام وی ام 315 هاچ بک پلاس اتوماتیک'), 'ام وی ام 315 هاچبک');
  assert.strictEqual(key('ام‌وی‌ام X33 اتوماتیک'), key('ام وی ام X33 کراس'));
  assert.strictEqual(key('پژو 206 تیپ 2'), 'پژو 206');
  assert.strictEqual(P.modelOf({ brand: 'هیوندای سوناتا چهار سیلندر اتوماتیک YF' }).label, 'هیوندای سوناتا YF');
});

test('mileage written in thousands on an older car («کارکرد ۲۵۰»), not on a new one', () => {
  const P = require('../src/parser');
  const now = new Date(2026, 10, 28).getTime(); // 1405
  assert.strictEqual(P.fixMileage({ mileage: 250, year: 1394 }, now).mileage, 250000);
  assert.strictEqual(P.fixMileage({ mileage: 188, year: 2014 }, now).mileage, 188000);
  assert.strictEqual(P.fixMileage({ mileage: 250, year: 1405 }, now).mileage, 250);
  assert.strictEqual(P.fixMileage({ mileage: 0, year: 1390 }, now).mileage, 0);
  assert.strictEqual(P.fixMileage({ mileage: 120000, year: 1390 }, now).mileage, 120000);
  const twice = P.fixMileage(P.fixMileage({ mileage: 44, year: 1402 }, now), now);
  assert.strictEqual(twice.mileage, 44000);
});

test('a Western-year search takes only Western-year ads; a Persian-year search takes both', () => {
  const ok = (year, c) => P.matchesCriteria({ title: 'x', brand: 'پژو 206', year }, c, null);
  // 2015 does not bring a 1394 ad (the same car in the other calendar)
  assert.equal(ok(1394, { yearMin: 2015, yearMax: 2015 }), false);
  assert.equal(ok(2015, { yearMin: 2015, yearMax: 2015 }), true);
  assert.equal(P.yearInRange(1394, 2015, 2015), false);
  // 2015 to 2017: only Western years
  assert.deepEqual([1395, 1396, 2014, 2015, 2016, 2017, 2018].map((y) => P.yearInRange(y, 2015, 2017)), [false, false, false, true, true, true, false]);
  // 1394 to 1396: as before, both calendars (a Western year is converted)
  assert.deepEqual([1393, 1394, 1395, 1396, 1397, 2015, 2016, 2017, 2018].map((y) => P.yearInRange(y, 1394, 1396)), [false, true, true, true, false, true, true, true, false]);
  // two calendars in one search: read as a Western-year one, with a warning
  assert.equal(P.yearInRange(1395, 2015, 1396), false);
  assert.equal(P.yearInRange(2017, 2015, 1396), true, '1396 + 621 = 2017');
  assert.equal(P.yearInRange(2018, 2015, 1396), false);
  assert.match(P.yearWarning(2015, 1396), /میلادی و یکی شمسی/);
  assert.equal(P.yearWarning(2015, 2017), '');
  assert.equal(P.yearWarning(1394, 1396), '');
  // the address sent to Divar keeps the years as given
  assert.match(P.buildSearchUrl({ city: 'tehran', yearMin: 2015, yearMax: 2017 }), /production-year=2015-2017/);
  // a search by its Divar link: the same rule from the link's years
  assert.equal(P.outOfLimits({ year: 1394, price: 5e8 }, P.limitsOf({ searchUrl: 'https://divar.ir/s/tehran/car?production-year=2015-2017' })), true);
});
