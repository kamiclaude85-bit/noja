/* The life of an ad (active / old / archived), the price index and the daily check of old ads. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../src/deals');
const CRM = require('../src/crm');
const { Store } = require('../src/store');
const { Cloud } = require('../src/cloud');
const { Scanner } = require('../src/scanner');
const { verifyPlan } = require('../src/daily');
const { cleanCriteria } = require('../src/server');

const DAY = 864e5;
// a wide life: these tests are about the market's own look-back windows (14 / 30 / 60 days)
const WIDE = { activeDays: 3, oldDays: 90, listDays: 3650 }; // listDays: the 10-day «قدیمی» rule is off here
const NOW = Date.UTC(2026, 10, 29, 12);
const base = { brand: 'پژو 206 تیپ ۲', year: 1397, body: 'سالم و بی‌خط و خش', engine: 'سالم', seller: 'personal', description: '', mileage: 100000 };
const car = (token, priceM, extra = {}) => ({ ...base, token, price: priceM * 1e6, ...extra });
/** An ad of the market: seen `ago` days ago, published `pub` days ago. */
const ad = (token, priceM, ago, pub = ago, extra = {}) => car(token, priceM, { lastSeenAt: NOW - ago * DAY, firstSeenAt: NOW - pub * DAY, publishedAt: NOW - pub * DAY, ...extra });
const fresh = (n, priceM = 500) => Array.from({ length: n }, (_, i) => ad(`f${i}`, priceM + (i % 3), 0, 0));

test('the status of an ad: active, old, archived (removed, or unseen for long)', () => {
  const L = (a) => D.lifeOf(a, NOW, { activeDays: 3, oldDays: 10 }, CRM.ACTIVE_STAGES);
  assert.equal(L({ lastSeenAt: NOW - 2 * DAY }).status, 'active');
  assert.equal(L({ lastSeenAt: NOW - 5 * DAY }).status, 'old');
  assert.equal(L({ lastSeenAt: NOW - 11 * DAY }).status, 'archived');
  assert.equal(L({ lastSeenAt: NOW - DAY, removed: NOW }).status, 'archived');
  assert.equal(L({ lastSeenAt: NOW - 11 * DAY }).reason, 'stale');
  assert.equal(L({ lastSeenAt: NOW - DAY, removed: NOW }).reason, 'removed');
  // ads from before «last seen» existed: last read, then first seen
  assert.equal(L({ lastReadAt: NOW - 20 * DAY, firstSeenAt: NOW - 30 * DAY }).days, 20);
  // the numbers are settings; odd values fall back
  assert.deepEqual(D.cleanLife({ activeDays: 5, oldDays: 14 }), { activeDays: 5, oldDays: 14 });
  assert.deepEqual(D.cleanLife({ activeDays: 5, oldDays: 4 }), { activeDays: 5, oldDays: 7 });
  assert.deepEqual(D.cleanLife(null), { activeDays: 3, oldDays: 7 }, 'defaults: active 3 days, old up to 7, then archived');
  assert.equal(D.lifeOf({ lastSeenAt: NOW - 6 * DAY }, NOW).status, 'old');
  assert.equal(D.lifeOf({ lastSeenAt: NOW - 8 * DAY }, NOW).status, 'archived', 'more than 7 days unseen: archived');
  assert.equal(D.lifeOf({ lastSeenAt: NOW - 15 * DAY }, NOW).status, 'archived');
  assert.equal(D.lifeOf({ lastSeenAt: NOW - 5 * DAY }, NOW, { activeDays: 7, oldDays: 14 }).status, 'active');
  assert.equal(D.lifeOf({ crm: { stage: 'shortlist' }, lastSeenAt: NOW - 40 * DAY }, NOW, null, CRM.ACTIVE_STAGES).tracked, true);
});

test('an ad unseen for 20 days is not an offer, but stays (archived) for the analysis', () => {
  const posts = [...fresh(8), ad('seen-today', 430, 0, 3), ad('stale', 430, 20, 25)];
  const d = D.computeDeals(posts, { now: NOW, life: { activeDays: 3, oldDays: 10 } });
  assert.equal(d.get('seen-today').level, 'hot', 'the same price, seen today: an offer');
  assert.equal(d.get('stale').life, 'archived');
  assert.equal(d.get('stale').level, null, 'never an offer');
  assert.equal(d.get('stale').deal, false);
  assert.ok(d.get('stale').discount > 0.1, 'its price bar still works');
  // without the setting nothing is hidden (the older code path)
  assert.equal(D.computeDeals(posts, { now: NOW }).get('stale').level, 'hot');
  // it still counts in the market (its price, aged) and in the days on the market
  const archive = [{ post: posts[posts.length - 1], firstSeenAt: NOW - 25 * DAY, lastSeenAt: NOW - 20 * DAY },
    { post: car('r1', 500, { publishedAt: NOW - 30 * DAY }), removed: NOW - 20 * DAY, firstSeenAt: NOW - 30 * DAY },
    { post: car('r2', 500, { publishedAt: NOW - 12 * DAY }), removed: NOW - 2 * DAY, firstSeenAt: NOW - 12 * DAY }];
  const m = D.marketDays(archive, { now: NOW });
  assert.equal(m.size, 1);
  assert.deepEqual(Array.from(m.values())[0], { n: 3, median: 10 });
});

// a market that rose 10% in 30 days: five ads published each day, each seen only when published
const rising = () => {
  const out = [];
  for (let d = 1; d <= 29; d++) for (const k of [0, 1, 2, 3, 4]) out.push(ad(`r${d}-${k}`, Math.round(500 * (1 - (0.1 * d) / 30)) + k, d, d));
  return [...out, ...fresh(8, 500)];
};

test('in a market that rose 10%, an old cheap ad is not an offer and old prices are moved to today', () => {
  const posts = [...rising(), ad('old-cheap', 470, 15, 15)];
  const d = D.computeDeals(posts, { now: NOW, life: { activeDays: 3, oldDays: 10 } });
  assert.equal(d.get('old-cheap').level, null, 'archived: never an offer');
  // the market at today's level: the prices of the last 2 weeks are brought up with the model's index
  const guide = D.priceGuide(posts, { now: NOW, life: WIDE })[0];
  const raw = D.priceGuide(posts.map((p) => ({ ...p, lastSeenAt: null, firstSeenAt: null, publishedAt: null })), { now: NOW, life: WIDE })[0];
  assert.ok(guide.market >= 495e6 && guide.market <= 510e6, `market ${guide.market / 1e6}`);
  assert.ok(guide.market - raw.market >= 10e6, `corrected ${guide.market / 1e6} vs raw ${raw.market / 1e6}`);
  // and the active ad says so, in words
  const priced = D.computeDeals([...posts, ad('mine', 470, 0, 0)], { now: NOW, life: { activeDays: 3, oldDays: 10 } }).get('mine');
  assert.ok(priced.timeNote && priced.timeNote.pct > 0, JSON.stringify(priced.timeNote));
  assert.ok(priced.reasons.some((r) => /بالاتر حساب شده‌اند/.test(r)), priced.reasons.join(' | '));
  // the index of the model rose about 10%
  const idx = D.priceIndex(posts, { now: NOW, life: WIDE });
  const s = idx.series(`m:${idx.models()[0].model}`);
  assert.ok(s[s.length - 1].v / s[0].v > 1.07 && s[s.length - 1].v / s[0].v < 1.13, `index ${s[0].v} → ${s[s.length - 1].v}`);
});

test('the market looks back 14 days; with fewer than 8 ads it looks back 30 days and says «تقریبی»', () => {
  // 8 fresh ads, and a very cheap one 30 days ago: ignored
  const enough = [...fresh(8), ad('cheap-old', 300, 30, 30), ad('x', 430, 0, 0)];
  const g1 = D.priceGuide(enough, { now: NOW, life: WIDE })[0];
  assert.equal(g1.n, 9, 'the 30-day-old ad is outside the 14-day window');
  assert.equal(g1.wide, false);
  // only 4 fresh ads: the older ones (up to 30 days) join, and it is labelled
  const few = [...fresh(4), ...[16, 20, 24, 28].map((a, i) => ad(`o${i}`, 500, a, a)), ad('x', 430, 0, 0), ad('too-old', 100, 35, 35)];
  const g2 = D.priceGuide(few, { now: NOW, life: WIDE })[0];
  assert.equal(g2.wide, true);
  assert.ok(g2.n >= 8 && g2.n <= 9, `n ${g2.n}`);
  const d = D.computeDeals(few, { now: NOW, life: WIDE }).get('x');
  assert.equal(d.timeApprox, true);
  assert.ok(d.reasons.some((r) => /تقریبی/.test(r) && /۳۰/.test(r)), d.reasons.join(' | '));
});

test('the date of a price is when the ad was last seen at it: seen today = no adjustment', () => {
  const posts = rising();
  const idx = D.priceIndex(posts, { now: NOW, life: WIDE });
  // published 40 days ago, but seen today in the list at its price: today's price, not moved
  const seenToday = ad('pub40-seen0', 450, 0, 40);
  assert.equal(idx.factor(seenToday).f, 1);
  // last seen 10 days ago in a rising market: moved up by the gap from then to today only
  const seen10 = ad('seen10', 450, 10, 40);
  const f10 = idx.factor(seen10).f;
  assert.ok(f10 > 1.02 && f10 < 1.06, `f ${f10}`);
  // seen 20 days ago: a bigger gap, a bigger move
  assert.ok(idx.factor(ad('seen20', 450, 20, 40)).f > f10);
  // the price changed 2 days ago, though «last seen» says 5: the date is the change
  const changed = D.marketPost({ post: car('chg', 480), lastSeenAt: NOW - 5 * DAY, firstSeenAt: NOW - 40 * DAY,
    priceHistory: [{ t: NOW - 40 * DAY, price: 440e6 }, { t: NOW - 2 * DAY, price: 480e6 }] });
  assert.equal(changed.priceSince, NOW - 2 * DAY);
  assert.ok(Math.abs(idx.factor(changed).f - idx.factor(ad('x2', 480, 2, 40)).f) < 1e-9);
  // in the market an ad published long ago but seen today counts as today's price, inside the 14-day window
  const g = D.priceGuide([...fresh(8), seenToday], { now: NOW, life: WIDE })[0];
  assert.equal(g.n, 9);
});

test('the index does not move with the mix of years or mileages (a day of only old cars)', () => {
  // a flat market: two years at fixed prices, every day 5 ads of each — except one day with only old, worn cars
  const posts = [];
  for (let d = 0; d <= 30; d++) {
    const onlyOld = d === 10;
    for (let k = 0; k < (onlyOld ? 10 : 5); k++) {
      posts.push(ad(`o${d}-${k}`, 400 + (k % 3), d, d, { year: 1390, mileage: onlyOld ? 250000 : 150000 + k * 1000 }));
      if (!onlyOld) posts.push(ad(`n${d}-${k}`, 800 + (k % 3), d, d, { year: 1402, mileage: 20000 + k * 1000 }));
    }
  }
  const idx = D.priceIndex(posts, { now: NOW, life: WIDE });
  const s = idx.series(`m:${idx.models()[0].model}`);
  const vs = s.map((x) => x.v);
  assert.ok(Math.max(...vs) - Math.min(...vs) < 1.5, `index moved: ${Math.min(...vs)} … ${Math.max(...vs)}`);
  // a plain middle of the day's prices would have dropped by a third that day: the like-for-like one does not
  const d10 = posts.filter((p) => p.token.endsWith('') && p.publishedAt === NOW - 10 * DAY).map((p) => p.price);
  const d9 = posts.filter((p) => p.publishedAt === NOW - 9 * DAY).map((p) => p.price);
  const mid = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
  assert.ok(mid(d10) / mid(d9) < 0.7, 'the raw middle would have jumped');
  // and nothing is moved: every price's factor stays about 1
  assert.ok(Math.abs(idx.factor(ad('chk', 400, 12, 12, { year: 1390 })).f - 1) < 0.01);
});

test('an archived ad counts in the market but is never an offer itself', () => {
  const posts = [...fresh(4), ...[5, 8, 12, 15].map((a, i) => ad(`a${i}`, 500, a, a)), ad('gone', 300, 6, 6, {}), ad('mine', 440, 0, 0)];
  posts.find((p) => p.token === 'gone').removed = NOW - DAY;
  const d = D.computeDeals(posts, { now: NOW, life: { activeDays: 3, oldDays: 10 } });
  assert.equal(d.get('gone'), undefined, 'a removed ad is not judged at all');
  assert.equal(d.get('a0').level, null);
  assert.equal(d.get('mine').level, 'hot');
});

test('a followed-up ad is never hidden: the lists keep it, with its status', () => {
  // the real lists code of the panel (public/pages.js)
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'pages.js'), 'utf8');
  const from = src.indexOf('function adTabMatch');
  const to = src.indexOf('/** «بایگانی / حذف‌شده از سایت»');
  assert.ok(from > 0 && to > from);
  const adTabMatch = new Function(`${src.slice(from, to)}; return adTabMatch;`)();
  const life = (a) => D.lifeOf(a, NOW, { activeDays: 3, oldDays: 10 }, CRM.ACTIVE_STAGES);
  const flags = (a, stage) => ({ stage, life: life(a) });
  const followed = { crm: { stage: 'calling' }, lastSeenAt: NOW - 40 * DAY };
  const plain = { lastSeenAt: NOW - 40 * DAY };
  assert.equal(life(followed).status, 'archived');
  assert.equal(adTabMatch(flags(followed, 'calling'), 'active'), true, 'followed-up: in the main list');
  assert.equal(adTabMatch(flags(followed, 'calling'), 'calling'), true);
  assert.equal(adTabMatch(flags(followed, 'calling'), null, 'archive'), false, 'and not in the archive');
  assert.equal(adTabMatch(flags(plain, 'new'), 'active'), false, 'an ad nobody follows is hidden');
  assert.equal(adTabMatch(flags(plain, 'new'), null, 'archive'), true, 'and is in the archive');
  assert.equal(adTabMatch(flags({ lastSeenAt: NOW - DAY }, 'new'), 'active'), true);
  assert.equal(adTabMatch(flags({ removed: NOW, lastSeenAt: NOW }, 'new'), null, 'archive'), true);
  // the old ads check leaves it alone too (it has its own daily check)
  const ads = { f: { post: car('f', 500), ...followed }, p: { post: car('p', 500), ...plain } };
  const plan = verifyPlan(ads, { now: NOW, life: null });
  assert.deepEqual(plan[0].criteria.trackTokens, ['p']);
});

test('the check of old ads never goes over 100 a site, nor over what is left of the daily cap', () => {
  const ads = {};
  for (let i = 0; i < 250; i++) ads[`d${i}`] = { post: car(`d${i}`, 500), lastSeenAt: NOW - (4 + (i % 5)) * DAY, firstSeenAt: NOW - 30 * DAY };
  for (let i = 0; i < 20; i++) ads[`b${i}`] = { post: { ...car(`b${i}`, 500), source: 'bama' }, lastSeenAt: NOW - 20 * DAY, firstSeenAt: NOW - 30 * DAY };
  ads.active = { post: car('active', 500), lastSeenAt: NOW - DAY };
  ads.gone = { post: car('gone', 500), removed: NOW - DAY, lastSeenAt: NOW - 8 * DAY };
  const wouldBe = new Set(['d249', 'd248']);
  const plan = verifyPlan(ads, { now: NOW, life: null, wouldBe, remaining: { divar: 2000, bama: 7 } });
  const divar = plan.find((x) => x.site === 'divar').criteria.trackTokens;
  const bama = plan.find((x) => x.site === 'bama').criteria.trackTokens;
  assert.equal(divar.length, 100, 'at most 100 a site');
  assert.deepEqual(divar.slice(0, 2).sort(), ['d248', 'd249'], 'ads that would be offers come first');
  assert.ok(!divar.includes('active') && !divar.includes('gone'), 'active and removed ads are not opened');
  assert.equal(bama.length, 7, 'only what is left of the site cap');
  assert.deepEqual(verifyPlan(ads, { now: NOW, remaining: { divar: 0, bama: 0 } }), [], 'cap used up: nothing');
  assert.deepEqual(verifyPlan(ads, { now: NOW, lastDay: new Date(NOW).toLocaleDateString('en-CA') }), [], 'once a day');
  const c = cleanCriteria(plan[0].criteria);
  assert.equal(c.verify, true);
  assert.equal(c.trackOnly, true);
  assert.equal(require('../src/scanner').searchKey(c), `__verify|${plan[0].site}`, 'never a saved search');
});

test('a check of old ads stops at the daily cap, finds the removed one, and renews the others', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-life-'));
  const store = new Store(dir);
  const post = (t) => ({ token: t, title: t, price: 500e6, year: 1397, brand: 'پژو 206 تیپ ۲' });
  for (const t of ['ad01', 'ad02', 'ad03', 'ad04', 'gone']) store.rememberAd(post(t), null);
  for (const t of ['ad01', 'ad02', 'ad03', 'ad04', 'gone']) { store.db.ads[t].lastSeenAt = Date.now() - 20 * DAY; store.db.ads[t].lastReadAt = Date.now() - 20 * DAY; }
  const run = async (tokens, cap) => {
    store.setCaps({ divar: cap });
    const opened = [];
    const scanner = new Scanner({ context: { newPage: async () => ({ close: async () => {}, url: () => 'about:blank' }), cookies: async () => [] }, store });
    scanner.readAd = async (r, p, item) => { opened.push(item.token); if (item.token === 'gone') throw new Error('آگهی حذف شده است'); return post(item.token); };
    const r = scanner.start(cleanCriteria({ source: 'divar', trackOnly: true, verify: true, trackTokens: tokens, auto: true, daily: true, speed: 'test' }));
    for (let i = 0; i < 400 && scanner.busy; i++) await new Promise((res) => setTimeout(res, 25));
    return { r, opened };
  };
  const first = await run(['gone', 'ad01', 'ad02'], 2000);
  assert.deepEqual(first.opened.sort(), ['ad01', 'ad02', 'gone'], first.r.status + ' ' + first.r.message);
  assert.ok(store.db.ads.gone.removed, 'the removed ad is marked removed');
  assert.ok(Date.now() - store.db.ads.ad01.lastSeenAt < 60000, 'the one still there is seen again');
  assert.equal(D.lifeOf(store.db.ads.gone, Date.now()).status, 'archived');
  assert.equal(D.lifeOf(store.db.ads.ad01, Date.now()).status, 'active');
  assert.equal(store.userSearchCount(), 0, 'no saved search made');
  // the cap counts these visits: 2 pages were opened above (a removed one is not counted), a cap of 3 leaves 1
  const second = await run(['ad03', 'ad04'], 3);
  assert.equal(second.opened.length, 1, 'stopped at the cap: ' + second.opened.join());
  assert.match(second.r.message, /سقف روزانه/);
});

test('last seen: a list sighting updates it without opening, old data migrates, and it travels to the panel', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-seen-'));
  fs.writeFileSync(path.join(dir, 'ads.json'), JSON.stringify({ version: 1, searches: {}, ads: {
    old: { firstSeenAt: NOW - 30 * DAY, lastReadAt: NOW - 9 * DAY, post: { token: 'old', price: 1 }, priceHistory: [] },
    never: { firstSeenAt: NOW - 3 * DAY, post: { token: 'never', price: 1 }, priceHistory: [] },
  } }));
  const store = new Store(dir);
  assert.equal(store.db.ads.old.lastSeenAt, NOW - 9 * DAY, 'migrated: last read');
  assert.equal(store.db.ads.never.lastSeenAt, NOW - 3 * DAY, 'else first seen');
  assert.equal(store.changes.seen.size, 0, 'nothing to send for the migration');
  assert.equal(store.exportAds().ads.find((a) => a.token === 'old').lastSeenAt, NOW - 9 * DAY);
  // seen in a list now: only the time changes
  const before = JSON.stringify(store.db.ads.old.post);
  assert.equal(store.markSeen(['old', 'unknown-ad'], NOW), 1);
  assert.equal(store.db.ads.old.lastSeenAt, NOW);
  assert.equal(JSON.stringify(store.db.ads.old.post), before, 'the ad itself was not touched');
  assert.equal(store.db.ads.old.lastReadAt, NOW - 9 * DAY, 'not read');
  assert.equal(store.markSeen(['old'], NOW + 3600000), 0, 'seen again within 2 hours: not written again');
  // it goes up as a small list, not as the whole ad
  const cloud = new Cloud({ store, scanner: { busy: false, current: null, runs: [], runById: () => null }, dataDir: dir });
  cloud.markedAll = true;
  store.changes.ads.clear(); // (what the old file's re-classification changed is not the point here)
  const { payload, sent } = cloud.buildPayload();
  assert.deepEqual(payload.seen, { old: NOW });
  assert.ok(!payload.ads.some((a) => a.token === 'old'), 'the ad was not sent again');
  assert.deepEqual(sent.seenTokens, ['old']);
  // life settings
  assert.deepEqual(store.life(), { activeDays: 3, oldDays: 7 });
  assert.deepEqual(store.setLife({ activeDays: 4, oldDays: 12 }), { activeDays: 4, oldDays: 12 });
  store.flush();
  assert.deepEqual(new Store(dir).life(), { activeDays: 4, oldDays: 12 });
  assert.equal(store.userSearchCount(), 0, 'a hidden entry, not a search of yours');
});

test('the bot and the panel give an ad the same status and the same percentage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-same-'));
  const store = new Store(dir);
  const mk = (t, priceM, ago, pub) => ({ token: t, title: t, ...base, price: priceM * 1e6, publishedAt: NOW - pub * DAY });
  const specs = [...Array.from({ length: 10 }, (_, i) => [`p${i}`, 500 + (i % 4), i % 3, 2]), ['cheap', 435, 1, 1], ['old-cheap', 430, 6, 8], ['stale', 430, 19, 22], ['follow', 430, 30, 35]];
  for (const [t, price, ago, pub] of specs) {
    store.rememberAd(mk(t, price, ago, pub), null);
    const rec = store.db.ads[t];
    rec.firstSeenAt = NOW - pub * DAY; rec.lastReadAt = NOW - ago * DAY; rec.lastSeenAt = NOW - ago * DAY;
  }
  store.applyCrm('follow', { action: 'stage', stage: 'shortlist' });
  store.db.ads.follow.lastSeenAt = NOW - 30 * DAY;
  const life = store.life();
  // the bot: from its own records
  const botPosts = Object.values(store.db.ads).map((r) => D.marketPost(r, CRM.ACTIVE_STAGES));
  const bot = D.computeDeals(botPosts, { now: NOW, life });
  // the panel: from what the host sends (JSON over the wire), as core.js does
  const wire = JSON.parse(JSON.stringify(store.exportAds()));
  const panelPosts = wire.ads.filter((a) => a.post).map((a) => D.marketPost(a, CRM.ACTIVE_STAGES));
  const panel = D.computeDeals(panelPosts, { now: NOW, life });
  const stat = (a) => D.lifeOf(a, NOW, life, CRM.ACTIVE_STAGES);
  for (const a of wire.ads) {
    const rec = store.db.ads[a.token];
    assert.deepEqual(stat(a), stat({ ...rec, post: rec.post }), `status of ${a.token}`);
    const x = bot.get(a.token); const y = panel.get(a.token);
    assert.deepEqual(y && { level: y.level, discount: y.discount, expected: y.expected, life: y.life }, x && { level: x.level, discount: x.discount, expected: x.expected, life: x.life }, `deal of ${a.token}`);
  }
  assert.equal(bot.get('cheap').level, 'hot');
  assert.equal(bot.get('old-cheap').level, null);
  assert.equal(bot.get('old-cheap').life, 'old');
  assert.equal(stat(wire.ads.find((a) => a.token === 'follow')).tracked, true);
});

test('the price index counts archived ads\' dated samples even with the default 10-day rule', () => {
  const posts = rising();
  const idx = D.priceIndex(posts, { now: NOW }); // default life: listDays 10
  const s = idx.series(`m:${idx.models()[0].model}`);
  assert.ok(s.length >= 25, `points ${s.length}`);
  assert.ok(s[s.length - 1].v / s[0].v > 1.07 && s[s.length - 1].v / s[0].v < 1.13, `index ${s[0].v} → ${s[s.length - 1].v}`);
});
