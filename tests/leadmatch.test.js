/*
 * «پیگیری لید» → ads: matching a buyer's specs, only active ads (never old or archived ones),
 * best offer first with deals.js prices, «بودجه ناکافی», buyers with no model, and what the bot sends.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/deals');
const M = require('../src/leadmatch');
const L = require('../src/leads');

const DAY = 864e5;
const NOW = Date.UTC(2026, 10, 29, 12);
const LIFE = D.cleanLife(null); // active: seen in the last 3 days; archived: removed or 14 days unseen
const base = { brand: 'پژو 206 تیپ ۲', year: 1397, body: 'سالم و بی‌خط و خش', engine: 'سالم', chassis: 'سالم', seller: 'personal', description: '', mileage: 100000, gearbox: 'دنده ای', color: 'سفید' };
let n = 0;
const car = (priceM, extra = {}) => {
  n++;
  const token = extra.token || `tok${String(n).padStart(4, '0')}`;
  return { ...base, token, title: `پژو ۲۰۶ تیپ ۲ مدل ۱۳۹۷ (${n})`, url: `https://divar.ir/v/x/${token}`, price: priceM * 1e6, lastSeenAt: NOW - 3600e3, firstSeenAt: NOW - 2 * DAY, ...extra };
};
// a market of the same model and year (enough for a usual price), plus ads that must never come
function market() {
  const posts = [700, 710, 720, 730, 740, 750, 760, 770, 780, 790, 800, 810].map((p) => car(p));
  posts.push(car(640, { token: 'cheapNew', firstSeenAt: NOW - 3600e3 }));                 // a good price, just seen
  posts.push(car(600, { token: 'oldAd', lastSeenAt: NOW - 6 * DAY }));                     // «قدیمی»: 6 days unseen
  posts.push(car(590, { token: 'staleAd', lastSeenAt: NOW - 20 * DAY }));                  // archived: 20 days unseen
  posts.push(car(580, { token: 'gone', removed: NOW - DAY }));                             // archived: removed from the site
  posts.push(car(720, { token: 'auto206', title: 'پژو ۲۰۶ اتوماتیک مدل ۱۳۹۷', gearbox: 'اتوماتیک' }));
  posts.push(car(730, { token: 'red206', color: 'قرمز' }));
  posts.push(car(700, { token: 'painted', body: 'دو لکه رنگ شدگی' }));
  for (const p of [900, 920, 940, 960, 980, 1000]) posts.push(car(p, { brand: 'چری تیگو 5', title: `چری تیگو ۵ (${p})`, year: 1398, gearbox: 'اتوماتیک' }));
  for (const p of [880, 890, 900, 910, 920, 930]) posts.push(car(p, { brand: 'دنا پلاس', title: `دنا پلاس (${p})`, year: 1399, gearbox: 'دنده ای' }));
  return posts;
}
const setup = () => { const posts = market(); return { posts, deals: D.computeDeals(posts, { now: NOW, life: LIFE }) }; };
const lead = (want, extra = {}) => ({ id: 'L00000000000001', type: 'buyer', stage: 'new', want: { models: [], exclude: [], colors: [], body: [], noBody: [], origin: [], ...want }, ...extra });
const M206 = [{ label: 'پژو 206', keys: ['پژو 206'] }];

test('a buyer gets only active ads of the models, years and budget asked for, best offer first', () => {
  const { posts, deals } = setup();
  const m = M.matchLead(lead({ models: M206, priceMin: 1, priceMax: 760e6, yearMin: 1397, yearMax: 1397 }), posts, deals, { now: NOW, life: LIFE });
  const tokens = m.items.map((x) => x.token);
  assert.equal(m.mode, 'models');
  for (const t of ['oldAd', 'staleAd', 'gone']) assert.ok(!tokens.includes(t), `${t}: old and archived ads never come, even if cheaper`);
  assert.ok(m.items.every((x) => x.post.price <= 775.2e6 && x.post.brand.startsWith('پژو 206')));
  assert.equal(tokens[0], 'cheapNew', 'the best offer first');
  assert.ok(m.items[0].pct < -0.05, 'its price against the usual one (deals.js)');
  assert.equal(m.items[0].good, true);
  const pcts = m.items.filter((x) => x.pct != null && !(x.deal && x.deal.caution)).map((x) => x.pct);
  assert.deepEqual(pcts, pcts.slice().sort((a, b) => a - b));
  assert.ok(m.items.length <= 10);
  // the deal of each ad is the very one of «پیشنهاد ویژه» (no price logic of its own)
  assert.equal(m.items[0].deal, deals.get('cheapNew'));
});

test('the buyer\'s conditions: gearbox, colour, body condition, excluded models, «بدون چینی»', () => {
  const { posts, deals } = setup();
  const get = (w) => M.matchLead(lead(w), posts, deals, { now: NOW, life: LIFE, limit: 50 }).items.map((x) => x.token);
  assert.ok(get({ models: M206, priceMin: 1, priceMax: 9e8, gearbox: 'اتوماتیک' }).every((t) => t === 'auto206'));
  assert.ok(!get({ models: M206, priceMin: 1, priceMax: 9e8, gearbox: 'دنده‌ای' }).includes('auto206'));
  assert.ok(!get({ models: M206, priceMin: 1, priceMax: 9e8, colors: ['سفید'] }).includes('red206'));
  assert.ok(!get({ models: M206, priceMin: 1, priceMax: 9e8, bodyCond: 'clean' }).includes('painted'), '«بی‌رنگ»: no painted body');
  // no model: «خرید با بودجه» over every model in the budget
  const any = get({ priceMin: 1, priceMax: 1e9 });
  assert.ok(any.some((t) => posts.find((p) => p.token === t).brand === 'چری تیگو 5'));
  assert.ok(any.some((t) => posts.find((p) => p.token === t).brand === 'دنا پلاس'));
  assert.ok(!get({ priceMin: 1, priceMax: 1e9, noChinese: true }).some((t) => posts.find((p) => p.token === t).brand === 'چری تیگو 5'), '«بدون چینی»');
  assert.ok(!get({ priceMin: 1, priceMax: 1e9, exclude: M206 }).some((t) => posts.find((p) => p.token === t).brand.startsWith('پژو 206')), 'excluded model');
  assert.equal(M.matchLead(lead({ priceMin: 1, priceMax: 1e9 }), posts, deals, { now: NOW, life: LIFE }).mode, 'budget');
  assert.equal(M.matchLead(lead({}), posts, deals, { now: NOW, life: LIFE }), null, 'no model and no budget: nothing to match');
  assert.equal(M.matchLead(lead({ priceMin: 1, priceMax: 1e9 }, { type: 'seller' }), posts, deals, { now: NOW, life: LIFE }), null);
});

test('«بودجه ناکافی»: no active ad in the budget and the usual price is above it', () => {
  const { posts, deals } = setup();
  const m = M.matchLead(lead({ models: M206, priceMax: 300e6, yearMin: 1397 }), posts, deals, { now: NOW, life: LIFE });
  assert.equal(m.items.length, 0);
  assert.ok(m.insufficient, 'labelled');
  assert.equal(m.noActive, false, 'only one of the two labels');
  assert.ok(m.insufficient.price > 650e6 && m.insufficient.price < 800e6, 'with the usual price of the model next to it');
  const ok = M.matchLead(lead({ models: M206, priceMin: 1, priceMax: 760e6 }), posts, deals, { now: NOW, life: LIFE });
  assert.equal(ok.insufficient, null);
  assert.equal(ok.noActive, false, 'there are ads: no label');
});

test('«آگهی فعال نداریم»: the usual price is within the budget, or there is none, but no active ad fits', () => {
  const { posts, deals } = setup();
  // the budget covers the usual price; only no ad of this colour is on the market now
  const inBudget = M.matchLead(lead({ models: M206, priceMax: 900e6, yearMin: 1397, colors: ['زرد'] }), posts, deals, { now: NOW, life: LIFE });
  assert.equal(inBudget.items.length, 0);
  assert.equal(inBudget.insufficient, null);
  assert.equal(inBudget.noActive, true);
  assert.ok(inBudget.usual && inBudget.usual.price <= 900e6, 'the usual price, within the budget');
  // a model never seen: no usual price at all
  const unseen = M.matchLead(lead({ models: [{ label: 'هایما s7', keys: ['هایما s7'] }], priceMax: 2e9 }), posts, deals, { now: NOW, life: LIFE });
  assert.deepEqual([unseen.items.length, unseen.insufficient, unseen.noActive, unseen.usual], [0, null, true, null]);
  // no model, a budget nothing fits
  const budget = M.matchLead(lead({ priceMax: 100e6 }), posts, deals, { now: NOW, life: LIFE });
  assert.deepEqual([budget.mode, budget.noActive, budget.insufficient], ['budget', true, null]);
});

test('the city of the visit: ads of other cities are left out (an ad with no place stays)', () => {
  const { posts } = setup();
  const more = posts.concat([car(700, { token: 'inMashhad', subtitle: 'مشهد، احمدآباد' }), car(700, { token: 'inTehran', subtitle: 'تهران، صادقیه' })]);
  const deals = D.computeDeals(more, { now: NOW, life: LIFE });
  const get = (city) => M.matchLead(lead({ models: M206, priceMin: 1, priceMax: 9e8, visitCity: city }), more, deals, { now: NOW, life: LIFE, limit: 50 }).items.map((x) => x.token);
  assert.ok(get('مشهد').includes('inMashhad'));
  assert.ok(!get('مشهد').includes('inTehran'));
  assert.ok(get('هرمزگان، فارس').includes('inTehran'), 'a province is not a city: no filter');
});

test('what the bot sends: matched and good ads with when each was first seen; the text for the customer', () => {
  const { posts, deals } = setup();
  const leads = [lead({ models: M206, priceMin: 1, priceMax: 760e6 }), lead({ priceMin: 1, priceMax: 1e9 }, { id: 'L00000000000002' }), lead({ models: M206, priceMin: 1, priceMax: 9e8 }, { id: 'L00000000000003', stage: 'lost' })];
  const pay = M.matchesPayload(leads, posts, deals, { now: NOW, life: LIFE });
  assert.deepEqual(Object.keys(pay).sort(), ['L00000000000001', 'L00000000000002'], 'closed leads are left out');
  const g = pay.L00000000000001.good.find((x) => x.t === 'cheapNew');
  assert.equal(g.f, NOW - 3600e3);
  assert.ok(!pay.L00000000000001.tokens.includes('oldAd'));
  const m = M.matchLead(leads[0], posts, deals, { now: NOW, life: LIFE });
  // the text for the customer: no link by default (the customer should not reach the seller directly)
  const top = m.items.slice(0, 2).map((x) => ({ ...x, post: { ...x.post, subtitle: 'تهران، صادقیه', body: 'دو لکه رنگ شدگی' } }));
  const text = M.sendText(top);
  assert.ok(!/http|divar/.test(text), 'no link at all');
  assert.match(text, /^۱\. پژو 206 تیپ ۲\n/, 'model and trim');
  assert.match(text, /مدل ۱۳۹۷، ۱۰۰ هزار کیلومتر، بدنه: رنگ‌شدگی ۱ تا ۲ قطعه/);
  assert.match(text, /قیمت: ۶۴۰ میلیون تومان \([۰-۹]+٪ زیر قیمت معمول\)/);
  assert.match(text, /محله: صادقیه/);
  // «با لینک»: Divar's short link with the token only; an ad of another site gets none
  const withLink = M.sendText([top[0], { ...top[1], post: { ...top[1].post, source: 'bama', url: 'https://bama.ir/car/detail-x' } }], { withLink: true });
  assert.match(withLink, /\nhttps:\/\/divar\.ir\/v\/cheapNew(\n|$)/);
  assert.equal((withLink.match(/https?:/g) || []).length, 1);
  assert.equal(M.shortLink({ token: 'waNAYtcj', url: 'https://divar.ir/v/%D8%AF/waNAYtcj' }), 'https://divar.ir/v/waNAYtcj');
  assert.equal(M.shortLink({ token: 'abc', url: 'https://divar.ir/v/x/abc' }), '', 'not a token');
  // the models no saved search covers
  assert.deepEqual(M.uncovered(lead({ models: [...M206, { label: 'دنا', keys: ['دنا'] }] }), new Set(['پژو 206'])).map((x) => x.label), ['دنا']);
  // the class of a car: shared with the panel's «ساخت» filter
  assert.equal(M.classOf({ brand: 'چری تیگو 5', year: 1398 }).chinese, true);
  assert.equal(M.classOf({ brand: 'پژو 206 تیپ ۲', year: 1397 }).origin, 'ایرانی');
});

test('«بدون چینی»: Chinese makes and Iranian names on a Chinese base', () => {
  const P = require('../src/parser');
  const chinese = (name) => M.isChinese(P.modelOf({ brand: name }).key);
  for (const name of ['کی ام سی j7', 'کی ام سی t8', 'فونیکس آریزو 6 پرو', 'فونیکس fx', 'دیگنیتی پرایم', 'فیدلیتی پرایم', 'هایما s7', 'ام وی ام x22', 'جک s5',
    'لاماری اکو', 'شوال 6 هیبرید', 'آریو اتوماتیک 1600cc', 'مکث موتور تیارا', 'وی جی وی یو 75', 'ون جک', 'پیکاپ ریچ دوکابین', 'ام جی 6', 'بسترن b30']) {
    assert.equal(chinese(name), true, name);
  }
  for (const name of ['پژو 206', 'دنا', 'شاهین', 'تارا', 'کیا سراتو', 'تویوتا کمری', 'کی جی موبیلیتی رکستون', 'لوکسژن u6', 'ون تویوتا']) {
    assert.equal(chinese(name), false, name);
  }
  // the list can be changed («تنظیمات ← پیگیری لید»): a make taken out or added counts at once; null = default
  M.setChineseMakes(M.CHINESE_MAKES.filter((x) => x !== 'جک').concat(['کاپرا']));
  assert.equal(chinese('جک s5'), false);
  assert.equal(chinese('کاپرا تک کابین'), true);
  M.setChineseMakes(null);
  assert.equal(chinese('جک s5'), true);
  assert.equal(chinese('کاپرا تک کابین'), false, 'unsure makes stay out by default');
  assert.equal(M.inCatalog('کی‌ام‌سی'), true);
  assert.equal(M.inCatalog('تسلا'), false);
  // every make of Divar's catalog that the list names is really in the catalog (no typo leaves one out)
  const catalog = require('../src/car-models').map((x) => P.normalizeText(x).replace(/^(ون|وانت|پیکاپ)\s+/, ''));
  for (const make of M.CHINESE_MAKES) assert.ok(catalog.some((k) => k === make || k.startsWith(`${make} `)), `${make} is in car-models.js`);
});

test('working hours, health and reports', () => {
  const at = (d, hr) => new Date(2026, 10, d, hr).getTime(); // 26 Nov 2026 is a Thursday, 27 a Friday
  assert.equal(L.workMs(at(28, 10), at(28, 16)) / 3600e3, 6);
  assert.equal(L.workMs(at(26, 18), at(28, 11)) / 3600e3, 4, 'Thursday 18–20, no Friday, Saturday 9–11');
  assert.equal(L.workMs(at(27, 9), at(27, 20)), 0, 'Friday is off');
  const now = at(30, 15);
  const leads = [
    { id: 'a', name: 'الف', type: 'buyer', stage: 'new', createdAt: at(30, 9), notes: [], source: 'اینستاگرام کارگزین', want: { models: M206, priceMax: 7e8 } },
    { id: 'b', name: 'ب', type: 'buyer', stage: 'new', createdAt: at(30, 9), notes: [], imported: true, source: 'اینستاگرام کارگزین', want: { models: M206, priceMax: 2.5e9 } },
    { id: 'c', name: 'پ', type: 'seller', stage: 'sold', createdAt: at(29, 10), notes: [{ id: 'x', t: at(29, 12), kind: 'call', text: 'صحبت شد' }], source: 'دستی' },
    { id: 'd', name: 'ت', type: 'buyer', stage: 'lost', createdAt: at(29, 10), notes: [{ id: 'y', t: at(29, 11), kind: 'call', text: 'صحبت شد' }], source: 'دستی', want: { models: [], priceMax: 3e9 } },
  ];
  const plans = L.buildPlans(leads, now);
  const hl = L.health(leads, plans, now);
  assert.equal(hl.noStep, 0, 'every open lead has a next step');
  assert.equal(hl.uncalled, 2);
  assert.deepEqual(hl.late4h.map((l) => l.id), ['a'], 'an imported lead is not counted');
  assert.equal(hl.avgFirstHours, 1.5, '(2 h + 1 h) / 2');
  const r = L.report(leads, 0);
  const src = Object.fromEntries(r.bySource.map((x) => [x.key, x]));
  assert.deepEqual([src['دستی'].n, src['دستی'].called, src['دستی'].deal, src['دستی'].lost, src['دستی'].conv], [2, 2, 1, 1, 0.5]);
  assert.equal(r.byType.find((x) => x.key === 'خریدار').n, 3);
  const dm = L.demand(leads, now);
  assert.deepEqual(dm.models[0], { label: 'پژو 206', n: 2 });
  assert.equal(dm.bands.find((x) => x.label === '۵۰۰ م تا ۱ میلیارد').n, 1);
  assert.equal(dm.noModel, 1);
});

test('price band and the «under 1.3B ⇒ no auto-search» rule', () => {
  const M2 = require('../src/leadmatch');
  const B = require('../src/leadbot');
  assert.deepEqual(M2.priceBand({ priceMax: 3e9 }), { lo: 3e9 - 60e6, hi: 3e9 + 60e6, tol: 60e6 });
  assert.equal(M2.priceBand({ priceMax: 10e9 }).tol, 100e6); // capped
  assert.equal(M2.priceBand({ priceMax: 1e8 }).tol, 10e6);  // floor
  const b = M2.priceBand({ priceMin: 2e9, priceMax: 3e9 });
  assert.equal(b.lo, 2e9 - 60e6);
  assert.equal(b.hi, 3e9 + 60e6);
  const lead = (id, max, extra = {}) => ({ id, type: 'buyer', want: { priceMax: max, models: [{ label: 'پژو ۲۰۶', keys: ['x'] }] }, ...extra });
  assert.equal(B.autoSearchesFor([lead('a', 1.29e9), lead('b', 5e8)]).length, 0);
  const s = B.autoSearchesFor([lead('a', 3e9), lead('b', 3e9), lead('c', 1e9)]);
  assert.equal(s.length, 1); // same model and band: one search
});

test('case section: a rejected ad never returns to the options, stays rejected, and can be restored', () => {
  const { posts, deals } = setup();
  const want = { models: M206, priceMin: 600e6, priceMax: 800e6, trim: '2', minYear: 1396, maxPaintedPanels: 1 };
  const r = M.matchCase(want, posts, deals, { now: NOW, life: LIFE });
  assert.ok(r.items.some((x) => x.token === 'cheapNew') && r.items.some((x) => x.token === 'painted'));
  assert.ok(r.items.findIndex((x) => x.token === 'painted') > r.items.findIndex((x) => x.token === 'cheapNew'), 'a paint hint only ranks lower');
  const a = M.splitByState(r.items, { cheapNew: { state: 'rejected', reason: 'قیمت بالا' } });
  assert.ok(!a.options.some((x) => x.token === 'cheapNew'));
  assert.equal(a.rejected[0].reason, 'قیمت بالا');
  const gone = M.splitByState(r.items.filter((x) => x.token !== 'cheapNew'), { cheapNew: { state: 'rejected', reason: 'سایر' } }, posts);
  assert.equal(gone.rejected.length, 1, 'stays in رد شده‌ها even when it no longer matches');
  assert.ok(M.splitByState(r.items, { cheapNew: { state: 'seen' } }).options.some((x) => x.token === 'cheapNew'), 'restored');
});

test('case section: «why nothing found» counts the ads with each filter let go', () => {
  const { posts, deals } = setup();
  const c = M.relaxedCounts({ models: M206, priceMin: 600e6, priceMax: 650e6, trim: '3', minYear: 1400 }, posts, deals, { now: NOW, life: LIFE });
  assert.equal(c.asked, 0);
  assert.ok(c.noBudget === 0 && c.noYear === 0 && c.noKm === 0);
  assert.ok(c.noTrim === 0, 'year 1400 still blocks');
  const d = M.relaxedCounts({ models: M206, priceMin: 600e6, priceMax: 650e6, trim: '3', minYear: 1396 }, posts, deals, { now: NOW, life: LIFE });
  assert.equal(d.asked, 0);
  assert.ok(d.noTrim > 0 && d.noBudget === 0);
  const e = M.relaxedCounts({ models: M206, priceMin: 600e6, priceMax: 650e6, trim: '2', minYear: 1400 }, posts, deals, { now: NOW, life: LIFE });
  assert.ok(e.noYear > 0 && e.asked === 0);
});
