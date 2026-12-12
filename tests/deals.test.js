'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { computeDeals, modelName } = require('../src/deals');

const base = { brand: 'پژو 206 تیپ ۲', year: 1397, body: 'سالم و بی‌خط و خش', engine: 'سالم', seller: 'personal', description: '' };
const car = (token, price, mileage, extra = {}) => ({ ...base, token, price: price * 1e6, mileage, ...extra });

test('model names group the same trim', () => {
  assert.equal(modelName({ brand: 'پژو 206 تیپ ۲' }), modelName({ brand: 'پژو ۲۰۶ تیپ 2' }));
  assert.equal(modelName({ title: 'پژو ۲۰۶ تیپ ۲، مدل ۱۳۹۷' }), modelName({ brand: 'پژو 206 تیپ ۲' }));
});

test('finds the ad clearly under the usual price for the same model and year', () => {
  const posts = [
    car('a', 500, 100000), car('b', 505, 95000), car('c', 495, 105000), car('d', 510, 90000), car('e', 502, 100000), car('f', 498, 100000),
    car('deal', 430, 100000),
    car('other-year', 400, 100000, { year: 1394 }),
  ];
  const d = computeDeals(posts);
  assert.equal(d.get('deal').deal, true);
  assert.equal(d.get('deal').level, 'hot');
  assert.ok(d.get('deal').reasons[0].includes('زیر قیمت معمول'));
  assert.equal(d.get('a').deal, false);
  // three model years away: no comparison at all (only the same trim within ±2 years counts)
  assert.equal(d.get('other-year'), undefined);
});

test('mileage is taken into account', () => {
  const posts = [car('a', 500, 100000), car('b', 500, 100000), car('c', 500, 100000), car('d', 500, 100000), car('e', 500, 100000), car('f', 500, 100000),
    car('lowkm', 520, 30000), car('highkm', 470, 220000)];
  const d = computeDeals(posts);
  assert.ok(d.get('highkm').expected < 500e6, 'high mileage lowers the usual price');
  assert.equal(d.get('highkm').deal, false, 'cheap only because of mileage');
  assert.ok(d.get('lowkm').expected > 500e6);
});

test('problems and suspicious prices are not recommended', () => {
  const posts = [car('a', 500, 100000), car('b', 505, 100000), car('c', 495, 100000), car('d', 510, 100000), car('e', 498, 100000), car('f', 502, 100000),
    car('painted', 465, 100000, { body: 'دو لکه رنگ‌شدگی', engine: 'نیاز به تعمیر' }),
    car('scam', 300, 100000),
    car('loan', 420, 100000, { description: 'فروش اقساطی با ۲۰۰ میلیون پیش پرداخت' })];
  const d = computeDeals(posts);
  assert.equal(d.get('painted').deal, false);
  assert.ok(d.get('painted').warnings.some((w) => w.includes('رنگ‌شدگی')));
  assert.equal(d.get('scam').deal, false);
  assert.equal(d.get('scam').level, 'caution');
  assert.equal(d.get('loan').level, 'caution');
  assert.ok(d.get('loan').warnings[0].includes('پیش‌پرداخت'));
});

test('paint counts in the usual price, from the specs or the description', () => {
  const clean = [car('a', 500, 100000), car('b', 505, 100000), car('c', 495, 100000), car('d', 510, 100000)];
  const posts = [...clean,
    // specs say clean, the text says two pieces painted: priced like a painted car
    car('says-clean', 465, 100000, { description: 'ماشین تمیز، دو تیکه رنگ داره' }),
    car('two-tone', 400, 100000, { body: 'دوررنگ' }),
    car('no-paint', 470, 100000, { description: 'بدون رنگ و تعویضی، برگه کارشناسی گذاشتم' })];
  const d = computeDeals(posts);
  const sc = d.get('says-clean');
  assert.equal(sc.body.level, 'paint');
  assert.equal(sc.body.conflict, true);
  assert.ok(sc.expected < 480e6, 'usual price of a painted car');
  assert.equal(sc.deal, false, 'cheap only because of the paint');
  assert.match(sc.warnings[0], /در توضیحات نوشته/);
  assert.equal(d.get('two-tone').body.level, 'twoTone');
  assert.ok(d.get('two-tone').discount < 0.15, 'judged against a two-tone price, not a clean one');
  const np = d.get('no-paint');
  assert.equal(np.body.level, 'clean');
  // 6% under: «خرید خوب» (a special offer starts at 10% under)
  assert.equal(np.deal, false);
  assert.equal(np.goodBuy, true);
  assert.ok(np.warnings.some((w) => w.includes('برگهٔ کارشناسی')));
});

test('dealers and «حواله» are listed apart, never as special offers', () => {
  const posts = [car('a', 500, 100000), car('b', 505, 100000), car('c', 495, 100000), car('d', 510, 100000), car('e', 500, 100000),
    car('dealer', 440, 100000, { seller: 'dealer' }),
    car('havaleh', 440, 100000, { title: 'حواله پژو ۲۰۶', description: 'تحویل نزدیک' })];
  const d = computeDeals(posts);
  assert.equal(d.get('dealer').level, 'dealer');
  assert.equal(d.get('dealer').deal, false);
  assert.equal(d.get('havaleh').level, 'dealer');
  assert.ok(d.get('havaleh').warnings.some((w) => w.includes('حواله')));
  assert.ok(d.get('a').expected > 499e6, 'a «حواله» price is not part of the market');
});

test('body condition words: negations and dealer boilerplate', () => {
  const P = require('../src/parser');
  const lv = (description, body = 'سالم و بی‌خط و خش') => P.bodyCondition({ body, description }).level;
  assert.equal(lv('بدون رنگ و تعویضی'), 'clean');
  assert.equal(lv('رنگ نداره، شاسی ها پلمپ'), 'clean');
  assert.equal(lv('تنوع رنگ و رنگ بندی کامل موجود'), 'clean');
  assert.equal(lv('یه لکه رنگ داره'), 'paint');
  assert.equal(lv('سه تیکه رنگ'), 'paintMany');
  assert.equal(lv('کاپوت تعویض شده'), 'replaced');
  assert.equal(lv('سینی جلو ضربه ترافیکی'), 'accident');
  assert.equal(lv('حتی ترافیکی هم نداره'), 'clean');
  assert.equal(lv('', 'رنگ‌شدگی در ۲ ناحیه'), 'paint');
  assert.equal(lv('', 'تمام‌رنگ'), 'full');
});

test('a verdict needs 5 ads of the same model, trim and year; fewer: only an approximate guide, no category', () => {
  const D = require('../src/deals');
  const same = (n, price = 500, year = 1397) => Array.from({ length: n }, (_, i) => car(`s${year}-${i}`, price + i, 100000, { year }));
  // 5 other ads of the same year: a verdict
  const five = computeDeals([...same(5), car('ad', 430, 100000)]);
  assert.equal(five.get('ad').deal, true);
  assert.equal(five.get('ad').level, 'hot');
  assert.match(five.get('ad').reasons[0], /۵ آگهی هم‌مدل، هم‌تیپ و هم‌سال/);
  // 4 of the same year and 20 a year apart: no verdict, however many near years there are
  const posts = [...same(4), ...same(10, 480, 1396), ...same(10, 520, 1398), car('ad', 400, 100000)];
  const d = computeDeals(posts);
  assert.equal(d.get('ad'), undefined, 'no verdict: no bar, no percent');
  assert.equal(d.noVerdict.get('ad').n, 4, 'the count of the same year is told');
  // ... but the approximate guide is there: the middle price of ±2 years, with the years and the count
  const g = d.noVerdict.get('ad').guide;
  assert.ok(g && g.n >= 5 && g.years[0] === 1396 && g.years[1] === 1398 && g.market > 400e6);
  // it changes no category: not a special offer, not a good buy, not «با احتیاط»
  for (const [, v] of d) { assert.equal(v.deal, false); assert.equal(v.goodBuy, false); }
  assert.ok([...d.values()].every((v) => v.level == null || v.level === 'dealer' || v.level === 'caution'));
  assert.equal([...d.keys()].includes('ad'), false);
  // the same ads with the guide switched off (one more same-year ad) only add that ad's verdict
  const more = computeDeals([...posts, ...same(1, 505, 1397)]);
  assert.ok(more.get('ad'), 'the fifth ad of its year gives it a verdict');
  // Western and Persian years are one year
  const mixed = computeDeals([...same(3, 500, 1397), ...same(2, 500, 2018), car('ad2', 430, 100000, { year: 1397 })]);
  assert.ok(mixed.get('ad2') && mixed.get('ad2').deal, '1397 and 2018 are one model year');
  // an ad with too few of its year is never in the budget picks' judged list
  assert.equal(D.budgetPicks(posts, d, { min: 0, max: 1e12 }).picks.some((x) => x.token === 'ad'), false);
});

test('needs enough similar ads', () => {
  const d = computeDeals([car('a', 500, 1), car('b', 400, 1), car('c', 500, 1)]);
  assert.equal(d.size, 0);
});

test('price guide: buy / market / sell per model, trim and year; installments left out', () => {
  const D = require('../src/deals.js');
  const mk = (i, price, extra = {}) => ({ token: `t${i}`, brand: 'شاهین G', year: 1401, price, mileage: 60000 + i * 5000, title: 'شاهین', description: '', ...extra });
  const posts = [2350, 2370, 2400, 2410, 2420, 2450, 2470, 2570].map((m, i) => mk(i, m * 1e6));
  posts.push(mk(20, 1200e6, { description: 'اقساط بدون ضامن، پیش پرداخت' })); // down payment: left out
  posts.push(mk(21, 4000e6)); // far off: left out
  posts.push({ ...mk(30, 2600e6), year: 1402 }, { ...mk(31, 2620e6), year: 1402 }); // too few
  const g = D.priceGuide(posts);
  const y1401 = g.find((x) => x.year === 1401);
  assert.equal(y1401.n, 8);
  assert.equal(y1401.enough, true);
  assert.equal(y1401.sure, true);
  assert.equal(y1401.market, 2415e6);
  assert.ok(y1401.buyGood < y1401.market && y1401.market < y1401.sellList);
  assert.ok(y1401.sellFast >= y1401.buyGood && y1401.sellFast < y1401.market);
  assert.equal(y1401.buyGood % 5e6, 0, 'rounded to 5 million');
  const y1402 = g.find((x) => x.year === 1402);
  assert.equal(y1402.enough, false, 'two ads are not enough');
  assert.equal(g[0].year, 1401, 'cards with enough ads come first');
  // My car: more km or paint lowers the price; low km raises it.
  const base = D.myCarPrice(y1401, { body: 'clean' });
  assert.ok(D.myCarPrice(y1401, { mileage: 150000, body: 'clean' }).sellList < base.sellList);
  assert.ok(D.myCarPrice(y1401, { body: 'paint' }).sellList < base.sellList);
  assert.ok(D.myCarPrice(y1401, { mileage: 20000, body: 'clean' }).sellList > base.sellList);
});

test('budget: best buys judged against their own model + year; gaps listed for follow-up searches', () => {
  const D = require('../src/deals.js');
  const { followUpSearches } = require('../src/budget.js');
  const mk = (i, brand, year, price, extra = {}) => ({ token: `b${i}`, brand, year, price, mileage: 100000, title: brand, description: '', seller: 'personal', body: 'سالم و بی‌خط و خش', ...extra });
  const posts = [
    ...[960, 990, 1000, 1010, 1020, 1040].map((m, i) => mk(i, 'پژو 206 تیپ ۵', 1397, m * 1e6)),
    mk(10, 'پژو 206 تیپ ۵', 1397, 900e6, { description: 'لاستیک نو، تسمه تایم تازه' }), // cheapest + extras
    mk(11, 'پژو 206 تیپ ۵', 1397, 930e6, { body: 'رنگ‌شدگی در ۳ ناحیه' }),
    mk(12, 'پراید 131 SE', 1399, 950e6), // no comparables
    mk(13, 'پژو 206 تیپ ۵', 1397, 500e6, { description: 'اقساط بدون ضامن' }), // out of range
  ];
  const guide = D.priceGuide(posts);
  const r = D.budgetPicks(posts, guide, { min: 850e6, max: 1000e6 });
  assert.equal(r.picks[0].token, 'b10', 'cheapest healthy one with extras ranks first');
  assert.match(r.picks[0].reasons.join(' '), /زیر قیمت/);
  assert.match(r.picks[0].reasons.join(' '), /لاستیک نو/);
  assert.ok(r.picks.find((x) => x.token === 'b11').score < r.picks[0].score, 'paint lowers the score');
  assert.ok(!r.picks.some((x) => x.post.price > 1000e6), 'over budget left out');
  assert.equal(r.missing.length, 1);
  assert.equal(r.missing[0].label, 'پراید 131'); // the model from Divar's catalog
  // After the price-range search, the bot lines up a search for the model without comparables.
  const store = { db: { ads: Object.fromEntries(posts.map((p) => [p.token, { post: p }])) } };
  const run = { criteria: { city: 'tehran', maxAgeDays: 30, speed: 'slow', batch: 'abc123', budget: { min: 850e6, max: 1000e6 } } };
  const more = followUpSearches(store, run);
  assert.deepEqual(more.map((c) => [c.query, c.yearMin, c.yearMax, c.batch]), [['پراید 131', 1399, 1399, 'abc123']]);
});

test('search queue: waits for the bot, keeps order, holds at the daily cap, drops a stopped batch', () => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  const { Cloud } = require('../src/cloud.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-queue-'));
  let today = 0;
  const started = [];
  const scanner = { busy: false, free: () => !scanner.busy, start: (c) => { started.push(c.query); return { id: 'x' }; } };
  const cloud = new Cloud({ store: { dailyCount: () => today, capFor: () => 300 }, scanner, dataDir: dir });
  cloud.enqueue([{ query: 'a', batch: 'b1' }, { query: 'b', batch: 'b1' }, { query: 'c', batch: 'b2' }]);
  scanner.busy = true; cloud.startPending(); assert.deepEqual(started, [], 'waits while busy');
  scanner.busy = false; cloud.startPending(); assert.deepEqual(started, ['a']);
  today = 300; cloud.startPending(); assert.deepEqual(started, ['a'], 'holds at the daily cap');
  today = 0; cloud.dropBatch('b1'); cloud.startPending(); assert.deepEqual(started, ['a', 'c'], 'the stopped batch is dropped');
  // kept on disk
  assert.deepEqual(new Cloud({ store: { dailyCount: () => 0, capFor: () => 300 }, scanner, dataDir: dir }).pending.length, 0);
});

test('search queue: a Bama search starts while a Divar one runs; each site keeps its order', () => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  const { Cloud } = require('../src/cloud.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-queue2-'));
  const busy = { divar: true, bama: false };
  const started = [];
  const site = (c) => (c.source === 'bama' ? 'bama' : 'divar');
  const scanner = { free: (c) => !busy[site(c)], start: (c) => { started.push(c.query); busy[site(c)] = true; return { id: c.query }; } };
  const cloud = new Cloud({ store: { dailyCount: () => 0, capFor: () => 300 }, scanner, dataDir: dir });
  cloud.enqueue([{ query: 'd1' }, { query: 'b1', source: 'bama' }, { query: 'd2' }, { query: 'b2', source: 'bama' }]);
  cloud.startPending();
  assert.deepEqual(started, ['b1'], 'Divar busy: the first Bama search starts');
  busy.divar = false; busy.bama = false; cloud.startPending();
  assert.deepEqual(started, ['b1', 'd1', 'b2'], 'one of each, in their order');
  assert.deepEqual(cloud.pending.map((c) => c.query), ['d2']);
});

test('daily cap: each site has its own, set in the settings; a full site does not hold the others', () => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  const { Store } = require('../src/store.js');
  const { Cloud } = require('../src/cloud.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-caps-'));
  const store = new Store(dir);
  assert.deepEqual(store.caps(), { divar: 5000, bama: 5000, hamrah: 5000, k45: 5000 });
  assert.deepEqual(store.setCaps({ divar: 2, bama: '5', hamrah: 0, k45: 99999 }), { divar: 2, bama: 5, hamrah: 5000, k45: 5000 });
  store.countView('divar'); store.countView('divar'); store.countView('bama');
  assert.equal(store.dailyCount('divar'), 2);
  assert.equal(store.dailyCount('bama'), 1);
  assert.equal(store.dailyCount(), 3);
  assert.deepEqual(store.dailyCounts(), { divar: 2, bama: 1 });
  const started = [];
  const scanner = { free: () => true, start: (c) => { started.push(c.query); return { id: c.query }; } };
  const cloud = new Cloud({ store, scanner, dataDir: dir });
  cloud.enqueue([{ query: 'd1' }, { query: 'b1', source: 'bama' }]);
  cloud.startPending();
  assert.deepEqual(started, ['b1'], 'the first site is at its cap of 2; Bama (1 of 5) goes on');
  // the caps travel to the online panel as a hidden saved search
  assert.ok(store.db.searches.__caps.criteria.hidden);
});

test('scanner pool: one bot per site', () => {
  const { ScannerPool } = require('../src/pool');
  const pool = new ScannerPool({ context: null, store: {} });
  const fake = (id) => ({ id, criteria: {} });
  pool.scanners.divar.current = fake('r1'); pool.scanners.divar.current.status = 'reading';
  assert.equal(pool.free({ source: 'bama' }), true);
  assert.equal(pool.free({}), false);
  assert.equal(pool.runById('r1').id, 'r1');
  assert.equal(pool.byRun('nope'), null);
  assert.deepEqual(pool.runs.map((r) => r.id), ['r1']);
});

test('one trim whatever the word order; manuals never priced against automatics or turbos', () => {
  const D = require('../src/deals');
  assert.equal(D.trimKey('پلاس 5 دنده ساده EF7'), D.trimKey('پلاس EF7 5 دنده ساده'));
  const dena = (token, price, year, brand, gearbox) => ({ ...base, token, price: price * 1e6, mileage: 60000, year, brand, gearbox });
  const posts = [
    // the same manual trim, written both ways, a few years around
    dena('m1', 2500, 1401, 'دنا پلاس EF7 5 دنده ساده', 'دنده‌ای'), dena('m2', 2750, 1401, 'دنا پلاس EF7 5 دنده ساده', 'دنده‌ای'),
    dena('m3', 2400, 1401, 'دنا پلاس 5 دنده ساده EF7', 'دنده‌ای'), dena('m4', 2700, 1401, 'دنا پلاس EF7 5 دنده ساده', 'دنده‌ای'),
    dena('m5', 2600, 1401, 'دنا پلاس EF7 5 دنده ساده', 'دنده‌ای'),
    dena('ad', 2650, 1401, 'دنا پلاس 5 دنده ساده EF7', 'دنده‌ای'),
    // many automatic turbos of the same year (much dearer)
    ...[3050, 3100, 3080, 3120, 3200, 2950, 3020].map((p, i) => dena(`at${i}`, p, 1401, 'دنا پلاس EF7 اتوماتیک توربو آپشنال', 'اتوماتیک')),
  ];
  const d = computeDeals(posts).get('ad');
  assert.ok(d.expected > 2.55e9 && d.expected < 2.8e9, `usual price from manuals only (${d.expected})`);
  assert.equal(d.level, null, 'not a special offer');
  assert.equal(D.kindOf(posts[0]).gear, 'manual');
  assert.deepEqual(D.kindOf(posts[6]), { gear: 'auto', turbo: true });
});

test('a used car is never priced above today\'s new car of its kind (less ~4% a year)', () => {
  const newPrices = [
    { make: 'دنا', model: 'پلاس EF7P', trim: '6 دنده', year: 1405, kind: 'بازار', price: 3330000000 },
    { make: 'دنا', model: 'پلاس EF7P', trim: '6 دنده', year: 1405, kind: 'بازار', price: 3250000000 },
    { make: 'دنا', model: 'پلاس EF7', trim: 'اتوماتیک توربو آپشنال', year: 1405, kind: 'بازار', price: 4400000000 },
    { make: 'دنا', model: 'پلاس EF7P', trim: '6 دنده', year: 1405, kind: 'کارخانه', price: 2083000000 },
  ];
  // only inflated asking prices of a manual 1401: the usual price is held at the new price less 4 years
  const posts = [3300, 3350, 3400, 3380, 3420, 3360].map((p, i) => ({ ...base, token: `x${i}`, price: p * 1e6, mileage: 60000, year: 1401, brand: 'دنا پلاس 5 دنده ساده EF7', gearbox: 'دنده‌ای' }));
  const d = computeDeals(posts, { newPrices }).get('x0');
  assert.deepEqual(d.newCar, { min: 3250000000, max: 3330000000, year: 1405 }); // manual rows, market prices only
  assert.equal(d.capped, true);
  assert.equal(d.expected, Math.round(3330000000 * 0.96 ** 4));
  // without the list: as before
  assert.equal(computeDeals(posts).get('x0').capped, false);
});

test('a new-car list read only partly keeps the other makes and is read again', () => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  const { Store } = require('../src/store.js');
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-np-')));
  const row = (make, i) => ({ make, model: `m${i}`, trim: '', year: 1405, kind: 'بازار', price: 1e9 + i });
  store.setBamaPrices([...Array.from({ length: 300 }, (_, i) => row('آ', i)), ...Array.from({ length: 200 }, (_, i) => row('دنا', i))]);
  assert.ok(store.bamaPricesAt() > 0, 'full list: done for today');
  store.setBamaPrices(Array.from({ length: 100 }, (_, i) => row('آ', i))); // cut short after the first make
  const items = store.db.searches.__bama_prices.criteria.bamaPrices.items;
  assert.equal(items.filter((r) => r.make === 'دنا').length, 200, 'the makes not reached are kept');
  assert.equal(store.bamaPricesAt(), 0, 'read again at the next Bama search');
});

test('models from Divar\'s catalog: real models apart, trim-level entries folded into their car', () => {
  const P = require('../src/parser');
  const key = (b) => P.modelOf({ brand: b }).key;
  assert.equal(key('سمند سورن پلاس XU7P بنزینی'), 'سمند سورن');
  assert.equal(key('سمند LX ساده'), 'سمند');
  assert.equal(key('شاهین G'), key('شاهین GL دنده ای'));
  assert.equal(key('پراید 131 SE'), 'پراید 131');
  assert.notEqual(key('پراید 131 SE'), key('پراید وانت 151 GX'));
  assert.notEqual(key('تیبا 2 (هاچبک) EX'), key('تیبا صندوق‌دار'));
  assert.equal(key('دنا پلاس EF7 اتوماتیک توربو'), 'دنا');
  assert.equal(P.modelOf({ brand: 'جک S5 2.0 لیتر اتوماتیک' }).label, 'جک S5'); // shown as written
  assert.equal(key('سمند سورن پلاس XU7P بنزینیآگهی‌های بیشتر برای سمند سورن'), 'سمند سورن');
});

test('audit fixes: one zero-km ad does not swing the mileage effect; the year step is learned; «معقول» follows the market', () => {
  const D = require('../src/deals');
  const mk = (t, price, km, year = 1403, extra = {}) => ({ ...base, brand: 'دنا پلاس EF7 اتوماتیک توربو آپشنال', gearbox: 'اتوماتیک', token: t, price: price * 1e6, mileage: km, year, ...extra });
  // used cars lose ~1% per 10,000 km; two zero-km ads asked far higher
  const used = [20, 25, 30, 35, 40, 45, 50, 55].map((k, i) => mk(`u${i}`, 3700 - k * 3.7, k * 1000));
  const posts = [...used, mk('z1', 4200, 0), mk('z2', 4150, 50), mk('ad', 3550, 30000)];
  const d = D.computeDeals(posts).get('ad');
  // at 30,000 km the others ask about 3,590: the usual price stays close to it (not pulled up by the two new ones)
  assert.ok(d.expected > 3.55e9 && d.expected < 3.66e9, `usual price ${d.expected}`);
  // the year step of this model is measured from its own ads: +10% from 1402 to 1403
  const older = [3240, 3250, 3260, 3270].map((p, i) => mk(`o${i}`, p, 30000, 1402));
  const lone = mk('lone', 3000, 30000, 1401);
  const d2 = D.computeDeals([...used, ...older, lone]);
  assert.equal(d2.get('lone'), undefined, 'one ad of 1401: no verdict');
  const ag = d2.noVerdict.get('lone').guide;
  assert.ok(ag && ag.years[0] === 1402 && ag.years[1] === 1403, 'the approximate guide of the years around');
  // «معقول» reaches at least 4% over the usual price, more when the market itself is wider (max 8%)
  assert.ok(d.fairTop >= 1.04 && d.fairTop <= 1.08);
  assert.equal(D.priceVerdict(3.762e9, 3.6e9).zone, 'high'); // 4.5% over
  assert.equal(D.priceVerdict(3.762e9, 3.6e9, 1.06).zone, 'fair'); // a wider market: still «معقول»
});

test('options count in the usual price only when the ads show their worth', () => {
  const sonata = (token, price, desc) => ({ ...base, brand: 'هیوندای سوناتا YF', year: 2012, token, price: price * 1e6, mileage: 150000, description: desc });
  const posts = [];
  for (let i = 0; i < 6; i++) posts.push(sonata(`p${i}`, 6000 + i * 10, 'پانوراما'));
  for (let i = 0; i < 6; i++) posts.push(sonata(`n${i}`, 5700 + i * 10, 'تمیز'));
  posts.push(sonata('x', 5900, 'سقف پانوراما سالم'), sonata('y', 5900, 'بی رنگ'));
  const d = computeDeals(posts);
  assert.ok(d.get('x').options, 'with panorama: adjusted');
  assert.ok(d.get('x').expected > d.get('y').expected);
  assert.equal(d.get('y').options, null, 'not written: unchanged');
  // too few ads with the option: nothing is added
  const few = computeDeals(posts.filter((p) => !/^p[2-5]/.test(p.token)));
  assert.equal(few.get('x').options, null);
});

test('audit Nov 2026: buy-ads, trim mix-ups and far-too-cheap ads are not special offers', () => {
  const desc = 'ماشین تمیز، فنی سالم، بیمه یک سال، معاینه دارد، لاستیک ها نو، سند تک برگ';
  const imgs = ['a', 'b', 'c', 'd'];
  const market = Array.from({ length: 6 }, (_, i) => car(`m${i}`, 500 + i * 2, 100000, { description: desc, images: imgs, body: 'سالم و بی‌خط و خش' }));
  const posts = [
    ...market,
    car('buyer', 300, 100000, { title: 'خریدار خودروهای تصادفی با بالاترین قیمت', description: desc, images: imgs }),
    car('tip', 410, 100000, { title: '۲۰۶ تیپ ۵ مدل ۹۷', description: desc, images: imgs }),
    car('thin', 410, 100000, { description: 'فروشی', images: ['a'] }),
    car('frame', 440, 100000, { description: `${desc}. سینی سرشاسی سمت شاگرد و پل رادیات خوردگی دارد`, images: imgs }),
    car('fine', 420, 100000, { description: desc, images: imgs, body: 'سالم و بی‌خط و خش' }),
  ];
  const d = computeDeals(posts);
  assert.equal(d.get('buyer').level, null, 'a buyer, not a car');
  assert.ok(d.get('buyer').warnings.some((w) => w.includes('آگهی خرید')));
  assert.equal(d.get('tip').level, null, 'title says another trim');
  assert.ok(d.get('tip').warnings.some((w) => w.includes('تیپ ۵')));
  assert.equal(d.get('thin').level, 'caution', 'far under the price with little said: checked first');
  assert.equal(d.get('frame').body.level, 'accident', 'damage to the frame is an accident');
  assert.equal(d.get('fine').level, 'hot', 'a well-described clean car far under the price stays an offer');
});

test('«میخوام» is not «وام»: not an installment ad', () => {
  const { isInstallment } = require('../src/deals');
  assert.equal(isInstallment({ description: 'وقت تعمیرات رو ندارم میخوام همینجوری رد کنم بره' }), false);
  assert.equal(isInstallment({ description: 'امکان وام بانکی' }), true);
});

test('far under the usual price is suspicious, never a bargain — also against an approximate price', () => {
  const { priceVerdict } = require('../src/deals');
  assert.equal(priceVerdict(300e6, 3000e6).zone, 'suspect');
  assert.equal(priceVerdict(2000e6, 3000e6).zone, 'suspect');
  assert.equal(priceVerdict(2700e6, 3000e6).zone, 'great');
  // ten ads of one model around 3 billion, and one at 300 million
  const posts = Array.from({ length: 10 }, (_, i) => car(`p${i}`, 3000 + i * 10, 100000));
  posts.push(car('cheap', 300, 100000));
  const d = computeDeals(posts).get('cheap');
  assert.equal(d.deal, false);
  assert.equal(d.level, 'caution');
  assert.match(d.warnings[0], /کمتر از نصف قیمت معمول/);
});

test('the same ad posted twice on one site is one car; a dealer’s two cars are not', () => {
  const { crossDuplicates } = require('../src/deals');
  const desc = 'با سلام ماشین فوق تک برگ سند کم کارکرد همچنین بیمه کامل دارد';
  const a = car('a1', 2295, 48000, { description: desc });
  const b = car('a2', 2295, 48000, { description: desc });
  const c = car('a3', 2295, 48000, { description: 'نمایشگاه ما: ماشین دوم با همین قیمت و کارکرد ولی متن دیگر' });
  const d = crossDuplicates([a, b, c]);
  assert.equal(d.get('a1'), 'a2');
  assert.equal(d.get('a3'), undefined);
});

test('price guide: 5 ads of the same model, trim and year give numbers; fewer give the count and an approximate guide only', () => {
  const D = require('../src/deals');
  const mk = (n, price, year) => Array.from({ length: n }, (_, i) => car(`g${year}-${i}`, price + i, 100000, { year }));
  const g = D.priceGuide([...mk(4, 500, 1397), ...mk(10, 480, 1396), ...mk(10, 520, 1398)]);
  const y97 = g.find((x) => x.year === 1397);
  assert.equal(y97.enough, false, '4 ads of its own year: no numbers');
  assert.equal(y97.total, 4);
  assert.ok(y97.nearby && y97.nearby.years[0] === 1396 && y97.nearby.years[1] === 1398 && y97.nearby.n >= 5, 'the approximate guide of ±2 years');
  assert.equal(g.find((x) => x.year === 1396).enough, true);
  assert.equal(g.find((x) => x.year === 1396).sure, true);
  // Persian and Western years are one group
  const mixed = D.priceGuide([...mk(3, 500, 1397), ...mk(2, 500, 2018)]);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].enough, true);
});

test('price rules: an invalid price, a far outlier, a removed ad and too few ads (the calculation only)', () => {
  const D = require('../src/deals');
  const peers = [500, 505, 495, 510, 502, 498, 503, 497, 501, 499].map((p, i) => car('p' + i, p, 100000));
  // a price above 20 billion toman is invalid: flagged, and never part of the market
  const huge = car('huge', 49e6, 100000); // 49 trillion toman
  assert.equal(D.invalidPrice(huge), true);
  assert.equal(D.invalidPrice(car('ok', 500, 1)), false);
  assert.equal(D.realPrice(huge), false);
  // under 200 million toman is invalid too (floor), 200 million itself is fine; no price at all is not «invalid»
  assert.equal(D.invalidPrice(car('cheap', 199, 1)), true);
  assert.equal(D.realPrice(car('cheap', 199, 1)), false);
  assert.equal(D.invalidPrice(car('edge', 200, 1)), false);
  assert.equal(D.invalidPrice({ price: 0 }), false);
  // a far outlier (inside the cap) does not move the middle; the guide counts one ad less
  const g = D.guideFor([...peers, car('odd', 5000, 100000)].map((p) => ({ ...p, mileage: 100000 })));
  assert.equal(g.n, 10, 'the 5-billion ad is left out');
  assert.ok(Math.abs(g.market - 500e6) < 6e6, `the middle stays near 500M, got ${g.market}`);
  // a removed ad is never in the live market (it only stays in history)
  const gone = car('gone', 300, 100000, { removed: Date.now() });
  const out = D.computeDeals([...peers, gone, car('mine', 450, 100000)], { life: { activeDays: 3, oldDays: 7 } });
  assert.ok(out.has('mine'));
  assert.ok(!out.get('mine').reasons.some((r) => /۱۱ آگهی/.test(r)), 'the removed ad is not counted');
  // too few ads: no verdict; but 3 ads of the model + year in other trims give an approximate guide, marked
  const few = [car('x1', 500, 100000), car('x2', 510, 100000, { brand: 'پژو 206 تیپ ۳' }), car('x3', 490, 100000, { brand: 'پژو 206 تیپ ۵' }), car('x4', 505, 100000, { brand: 'پژو 206 تیپ ۶' })];
  const r = D.computeDeals(few);
  const nv = r.noVerdict.get('x1');
  assert.ok(nv && !r.has('x1'), 'fewer than 5 of its own trim: no verdict');
  assert.ok(nv.guide && nv.guide.allTrims === true && nv.guide.n >= 3, 'the widened guide says it covers every trim');
});
