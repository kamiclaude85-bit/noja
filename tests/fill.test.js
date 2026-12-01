/* «تکمیل آمار این مدل»: the search it makes, never twice, its place in the line, when it stops, and deletion. */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const F = require('../src/fill');
const D = require('../src/deals');
const { Store } = require('../src/store');
const { Cloud } = require('../src/cloud');
const { Scanner, searchKey } = require('../src/scanner');
const { cleanCriteria } = require('../src/server');

const DAY = 864e5;
const NOW = Date.now();
const base = { brand: 'پژو 206 تیپ ۲', body: 'سالم و بی‌خط و خش', engine: 'سالم', seller: 'personal', description: '' };
let seq = 0;
const rec = (year, price = 500) => ({
  firstSeenAt: NOW, lastSeenAt: NOW, lastReadAt: NOW, priceHistory: [],
  post: { ...base, token: `t${++seq}`, year, price: (price + seq % 5) * 1e6, mileage: 100000, title: 'پژو 206 تیپ 2' },
});
const info = (year = 1397) => {
  const p = D.marketPost(rec(year));
  const P = require('../src/parser');
  const m = P.modelOf(p.brand ? p : p);
  return { modelKey: m.key, label: m.label, trim: m.trim || '', trimKey: D.trimOf(p), year };
};

// ---------- the search ----------
test('the search: exact Divar address, the whole country, the year as written, slow', () => {
  const west = F.cleanFill({ ...info(2012), year: 2012 });
  const c = cleanCriteria(F.criteriaOf(west));
  assert.equal(c.fill.year, 2012);
  assert.equal(c.yearMin, 2012);
  assert.equal(c.yearMax, 2012, 'a Western year stays Western: a Western search does not bring Persian-year ads');
  assert.equal(c.speed, 'slow');
  assert.equal(c.city, 'iran');
  assert.match(c.searchUrl, /divar\.ir\/s\/iran\/car\/peugeot\/206/);
  assert.match(c.searchUrl, /production-year=2012-2012/);
  const persian = cleanCriteria(F.criteriaOf(F.cleanFill({ ...west, year: 1391 })));
  assert.match(persian.searchUrl, /production-year=1391-1391/, 'a Persian year stays Persian');
  assert.equal(F.cleanFill({ label: 'x' }), null, 'no model or year: nothing');
});

test('one group for Persian and Western years; equal searches are found by Divar address or by text', () => {
  const a = F.cleanFill({ ...info(1397), year: 1397 });
  const b = { ...a, year: 2018 };
  assert.equal(F.fillKey(a), F.fillKey(b));
  const c = cleanCriteria(F.criteriaOf(a));
  const keys = F.equalKeys(c, searchKey);
  assert.ok(keys.has(searchKey(c)));
  assert.ok(keys.has(searchKey({ city: 'iran', query: a.label, yearMin: 1397, yearMax: 1397 })));
  assert.ok(keys.has(searchKey({ city: 'tehran', query: a.label, yearMin: 1397, yearMax: 1397 })), 'the same model and year searched by hand');
});

// ---------- counting and stopping ----------
test('5 comparable same-year ads are enough; 4 are not; Western and Persian count together', () => {
  const f = F.cleanFill({ ...info(1397) });
  const posts = (n, year) => Array.from({ length: n }, () => D.marketPost(rec(year)));
  const four = F.count(posts(4, 1397), f, { now: NOW });
  assert.deepEqual([four.n, four.enough], [4, false]);
  assert.equal(F.count(posts(5, 1397), f, { now: NOW }).enough, true);
  const mixed = F.count([...posts(3, 1397), ...posts(2, 2018)], f, { now: NOW });
  assert.equal(mixed.enough, true, '1397 and 2018 are one year');
});

test('outcome: enough, nothing new (rests 7 days), or some but not enough; a forced run ignores the rest', () => {
  assert.equal(F.outcome({ enough: true, n: 5, newAds: 3 }).reason, 'enough');
  assert.equal(F.outcome({ enough: false, n: 2, newAds: 0 }).reason, 'none');
  assert.equal(F.outcome({ enough: false, n: 2, newAds: 4 }).reason, 'some');
  const none = { reason: 'none', at: NOW - 2 * DAY };
  assert.equal(F.resting(none, NOW), true);
  assert.equal(F.resting({ ...none, at: NOW - 8 * DAY }, NOW), false, 'after 7 days it may run again');
  assert.equal(F.resting({ reason: 'some', at: NOW }, NOW), false);
});

// ---------- the line ----------
function bot(searches = {}, { used = 0, cap = 2000, running = [] } = {}) {
  const c = Object.create(Cloud.prototype);
  c.pending = [];
  c.st = {};
  c.saveState = () => {};
  c.scanner = { runs: running, free: () => false };
  c.startPending = () => {};
  c.store = { db: { searches }, dailyCount: () => used, capFor: () => cap };
  return c;
}
const reg = { query: 'پراید', city: 'tehran', speed: 'normal' };

test('the button: one search, never a second equal one, ahead of the line only while the daily cap has room', () => {
  const f = F.cleanFill(info(1397));
  const c = bot();
  c.pending.push({ ...reg, qid: 'a1' });
  assert.equal(c.enqueueFill({ fill: f }), 'queued');
  assert.equal(c.pending.length, 2);
  assert.ok(c.pending[0].fill, 'ahead of the ordinary search: the cap has room');
  const at = c.pending[0].qid;
  assert.equal(c.enqueueFill({ fill: f }), 'queued');
  assert.equal(c.pending.length, 2, 'asked again: not made twice');
  assert.equal(c.pending[0].qid, at);
  // the daily cap is used up: it waits its turn at the end
  const full = bot({}, { used: 2000, cap: 2000 });
  full.pending.push({ ...reg, qid: 'a1' });
  full.enqueueFill({ fill: f });
  assert.deepEqual(full.pending.map((x) => !!x.fill), [false, true]);
  // an equal search already waiting at the back only moves up
  const waiting = bot();
  waiting.pending.push({ ...reg, qid: 'x' }, { ...cleanCriteria(F.criteriaOf(f)), qid: 'y' });
  waiting.enqueueFill({ fill: f });
  assert.deepEqual(waiting.pending.map((x) => x.qid), ['y', 'x']);
});

test('an equal search that exists is the one that runs; one running now is not started again', () => {
  const f = F.cleanFill(info(1397));
  const mine = { query: f.label, city: 'tehran', yearMin: 1397, yearMax: 1397, speed: 'normal' };
  const c = bot({ [searchKey(mine)]: { tokens: ['a'], createdAt: 1, criteria: mine } });
  c.enqueueFill({ fill: f });
  assert.equal(c.pending.length, 1);
  assert.equal(c.pending[0].fill, undefined, 'the search made by hand, as it is (no «تکمیل آمار» mark added)');
  assert.equal(c.pending[0].query, f.label);
  const crit = cleanCriteria(F.criteriaOf(f));
  const running = bot({}, { running: [{ criteria: crit }] });
  assert.equal(running.enqueueFill({ fill: f }), 'running');
  assert.equal(running.pending.length, 0);
});

test('after a round with nothing new it rests 7 days; by hand («دوباره امتحان») it runs', () => {
  const f = F.cleanFill(info(1397));
  const crit = cleanCriteria(F.criteriaOf(f));
  const searches = { [searchKey(crit)]: { tokens: [], createdAt: 1, criteria: crit, fill: { reason: 'none', at: NOW - DAY, n: 2 } } };
  const c = bot(searches);
  assert.equal(c.enqueueFill({ fill: f }), 'rest');
  assert.equal(c.pending.length, 0);
  assert.equal(c.enqueueFill({ fill: f, fillForce: true }), 'queued');
  assert.equal(c.pending.length, 1);
});

// ---------- the run ----------
function runner(ads, store = {}) {
  const sc = Object.create(Scanner.prototype);
  const saved = [];
  sc.store = { db: { ads }, life: () => null, saveRun() {}, setFillState: (k, s) => saved.push([k, s]), ...store };
  sc.onEvent = () => {};
  sc.page = null;
  sc.log = () => {};
  return { sc, saved };
}
const adsOf = (n, year) => Object.fromEntries(Array.from({ length: n }, () => { const r = rec(year); return [r.post.token, r]; }));
const runOf = (f, stats, extra = {}) => ({ id: 'r1', criteria: cleanCriteria(F.criteriaOf(f)), posts: {}, errors: {}, items: [], stats: { newAds: 0, known: 0, opened: 0, ...stats }, ...extra });

test('the run stops and says so: enough ads, or «آگهی هم‌سال کافی در بازار نیست»', () => {
  const f = F.cleanFill(info(1397));
  // 5 comparable ads: «enough»
  let { sc, saved } = runner(adsOf(5, 1397));
  let run = runOf(f, { newAds: 5 });
  assert.equal(sc.fillEnough(run), true, 'checked while reading: it stops reading');
  sc.finish(run, 'done');
  assert.equal(saved[0][1].reason, 'enough');
  assert.match(run.message, /آگهی هم‌سال کافی جمع شد/);
  // a whole round, nothing new, still 2: the message, and the 7-day rest
  ({ sc, saved } = runner(adsOf(2, 1397)));
  run = runOf(f, { newAds: 0 });
  sc.finish(run, 'done');
  assert.equal(saved[0][1].reason, 'none');
  assert.equal(run.message, 'آگهی هم‌سال کافی در بازار نیست.');
  // new ads came but not enough: no rest, it may be asked again
  ({ sc, saved } = runner(adsOf(3, 1397)));
  run = runOf(f, { newAds: 3 });
  sc.finish(run, 'done');
  assert.equal(saved[0][1].reason, 'some');
  // stopped by the daily cap or by «پایان»: nothing is recorded
  ({ sc, saved } = runner(adsOf(1, 1397)));
  run = runOf(f, { newAds: 0 }, { capHit: true });
  sc.finish(run, 'done', 'سقف روزانه');
  sc.finish(runOf(f, { newAds: 0 }), 'stopped');
  assert.equal(saved.length, 0);
  // an ordinary search is not touched
  ({ sc, saved } = runner(adsOf(1, 1397)));
  sc.finish({ id: 'r2', criteria: cleanCriteria(reg), posts: {}, errors: {}, items: [], stats: { newAds: 0 } }, 'done');
  assert.equal(saved.length, 0);
});

// ---------- delete ----------
test('«حذف جستجو» and «حذف همهٔ جستجوها» take the fill search and keep every ad', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-fill-'));
  const store = new Store(dir);
  const f = F.cleanFill(info(1397));
  const crit = cleanCriteria(F.criteriaOf(f));
  const key = searchKey(crit);
  const post = (t) => ({ token: t, title: `آگهی ${t}`, price: 500000000, fields: {} });
  for (const t of ['f1', 'f2']) store.rememberAd(post(t), key);
  store.touchSearch(key, crit);
  store.setFillState(key, { at: NOW, reason: 'none', n: 2 });
  assert.equal(store.db.searches[key].fill.reason, 'none');
  assert.equal(store.db.searches[key].criteria.fill.year, 1397, 'the mark that tells it from the searches made by hand');
  // one search
  const r = store.deleteSearch(key, searchKey);
  assert.ok(r);
  assert.equal(store.db.searches[key], undefined);
  assert.ok(store.knownAd('f1') && store.knownAd('f2'), 'ads stay');
  // all searches
  store.touchSearch(key, crit);
  store.deleteAllSearches({ at: Date.now() + 1000 });
  assert.equal(store.db.searches[key], undefined);
  assert.ok(store.knownAd('f1'), 'ads stay');
  fs.rmSync(dir, { recursive: true, force: true });
});
