/* «حذف همهٔ جستجوها»: what goes, what stays, a running search, and the backup that brings them back. */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Store, WIPE_LABEL } = require('../src/store');
const { Cloud } = require('../src/cloud');
const { searchKey } = require('../src/scanner');
const { trackPlan, planPriceCheck } = require('../src/daily');
const { cleanCriteria } = require('../src/server');
const CRM = require('../src/crm');

const post = (token) => ({ token, title: `آگهی ${token}`, price: 500000000, fields: { 'کارکرد': '۱۰۰٬۰۰۰' } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-wipe-'));
  const store = new Store(dir);
  const a = { query: 'پاترول', city: 'tehran' };
  const b = { query: 'تیبا', city: 'tehran' };
  for (const t of ['plain1', 'followed', 'visit']) store.rememberAd(post(t), searchKey(a));
  for (const t of ['plain2', 'other']) store.rememberAd(post(t), searchKey(b));
  store.touchSearch(searchKey(a), a);
  store.touchSearch(searchKey(b), b);
  store.setCaps({ divar: 300 });
  store.applyCrm('followed', { action: 'stage', stage: 'shortlist' });
  store.applyCrm('followed', { action: 'note', text: 'یادداشت من' });
  store.applyCrm('visit', { action: 'stage', stage: 'visit' });
  store.listPrice('plain1', 480000000, searchKey(a)); // a price history of two
  store.saveRun({ id: 'run_a', createdAt: Date.now(), criteria: a, status: 'done', items: [], posts: {}, errors: {}, stats: {} }, true);
  store.flush();
  return { dir, store, a, b };
}

test('deleting all searches keeps the ads, their price history and follow-up', () => {
  const { dir, store } = setup();
  const before = JSON.stringify(store.db.ads);
  assert.equal(store.userSearchCount(), 2);
  const r = store.deleteAllSearches({ at: Date.now() });
  assert.equal(r.removed, 2);
  assert.equal(r.removedRuns, 0, 'the run history stays unless asked');
  assert.equal(store.userSearchCount(), 0);
  assert.equal(JSON.stringify(store.db.ads), before, 'ads, price history, notes and stages untouched');
  assert.ok(store.db.searches.__caps && store.db.searches.__daily_check, 'hidden entries (caps, daily check) stay');
  assert.equal(store.caps().divar, 300);
  assert.ok(store.loadRun('run_a'), 'run kept');
  assert.ok(store.db.wipedAt > 0, 'the deletion time is kept');
  // the backup taken first is named and labelled
  const bk = store.listBackups().find((x) => x.name === r.backup);
  assert.equal(bk.label, WIPE_LABEL);
  // saved to disk
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'ads.json'), 'utf8'));
  assert.equal(Object.keys(disk.searches).filter((k) => !k.startsWith('__')).length, 0);
  // with the run history too: its runs go, and the online panel hears about them
  setup();
  const s2 = setup().store;
  const r2 = s2.deleteAllSearches({ withRuns: true });
  assert.equal(r2.removedRuns, 1);
  assert.ok(!s2.loadRun('run_a'));
  assert.deepEqual(s2.gone().runs, ['run_a']);
});

test('searches made after the deletion time stay', () => {
  const { store } = setup();
  const at = Date.now();
  store.db.searches['q|tehran|later'] = { tokens: [], createdAt: at + 5000, criteria: { query: 'later' } };
  assert.equal(store.deleteAllSearches({ at }).removed, 2);
  assert.ok(store.db.searches['q|tehran|later']);
});

test('followed-up ads keep their daily re-check after the searches are gone', () => {
  const { store } = setup();
  store.deleteAllSearches({});
  const orphans = store.orphanTracked();
  assert.deepEqual(orphans.divar.sort(), ['followed', 'visit'], 'only active follow-ups');
  // the price check has no search left, but the follow-up check still lines up one run
  const plan = planPriceCheck(store.db.searches, store.db.ads, CRM.ACTIVE_STAGES);
  assert.equal(plan.items.length, 0);
  // the first 10:00 at least 20 hours from now (the ads were read now); «now + 30 h, at 10:00»
  // fell only 18 hours later when the tests ran in the afternoon
  const morning = new Date(Date.now() + 20 * 3600000);
  if (morning.getHours() >= 10) morning.setDate(morning.getDate() + 1);
  morning.setHours(10, 0, 0, 0);
  const items = trackPlan(orphans, store.db.ads, { now: morning.getTime(), hour: 6 });
  assert.equal(items.length, 1);
  const c = cleanCriteria(items[0].criteria);
  assert.equal(c.trackOnly, true);
  assert.deepEqual(c.trackTokens.sort(), ['followed', 'visit']);
  assert.equal(searchKey(c), '__track|divar', 'not a saved search of yours');
  // once a day, and not before its hour
  assert.equal(trackPlan(orphans, store.db.ads, { now: morning.getTime(), hour: 6, lastDay: morning.toLocaleDateString('en-CA') }).length, 0);
  const early = new Date(morning); early.setHours(4);
  assert.equal(trackPlan(orphans, store.db.ads, { now: early.getTime(), hour: 6 }).length, 0);
  // read recently: not opened again
  assert.equal(trackPlan(orphans, store.db.ads, { now: Date.now(), hour: 0 }).length, 0);
});

test('deleting all while one search runs and one waits: the running one is stopped first', async () => {
  const { dir, store, a, b } = setup();
  const running = { id: 'run_now', status: 'reading', criteria: a };
  const actions = [];
  const scanner = {
    runs: [running], get busy() { return this.runs.length > 0; }, get current() { return this.runs[0] || null; },
    runById: () => null, free: () => false, start: () => { throw new Error('nothing may start'); },
    control(id, action) { actions.push([id, action]); return true; },
  };
  const logs = [];
  const cloud = new Cloud({ store, scanner, dataDir: dir, log: (m) => logs.push(String(m)) });
  const noted = [];
  cloud.onWipe = (w) => noted.push(w);
  cloud.enqueue([cleanCriteria(b)]);
  assert.equal(cloud.pending.length, 1);
  const r = cloud.wipeAll({ withRuns: false, from: 'laptop', by: 'پنل لپ‌تاپ' });
  assert.equal(r.waiting, true);
  assert.equal(r.count, 2);
  assert.deepEqual(actions, [['run_now', 'stop']], 'the running search was asked to stop');
  assert.equal(cloud.pending.length, 0, 'the waiting line is empty');
  assert.equal(store.userSearchCount(), 2, 'nothing deleted while it still runs');
  cloud.startPending(); // nothing starts meanwhile
  // a restart now would finish it: kept on disk
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'cloud-state.json'), 'utf8')).wipeLater);
  scanner.runs = []; // it stopped
  await sleep(1300);
  assert.equal(store.userSearchCount(), 0, 'deleted once it stopped');
  assert.equal(cloud.st.wipeLater, null);
  assert.equal(noted.length, 1);
  assert.equal(noted[0].removed, 2);
  assert.equal(noted[0].from, 'laptop');
  assert.match(logs.join('\n'), /حذف همهٔ جستجوها: 2 جستجو پاک شد — از پنل لپ‌تاپ/);
  assert.equal(Object.keys(store.db.ads).length, 5, 'ads untouched');
  // a second command for the same time does nothing
  assert.equal(cloud.wipeAll({ at: store.db.wipedAt }).already, true);
});

test('the follow-up check opens only the followed-up ads and makes no saved search', async () => {
  const { store } = setup();
  store.deleteAllSearches({});
  for (const t of ['followed', 'visit']) store.db.ads[t].lastReadAt = Date.now() - 30 * 3600000;
  const { Scanner } = require('../src/scanner');
  const page = { close: async () => {}, url: () => 'about:blank' };
  const scanner = new Scanner({ context: { newPage: async () => page, cookies: async () => [] }, store });
  const opened = [];
  scanner.readAd = async (run, p, item) => { opened.push(item.token); assert.equal(item.direct, true); return { ...store.db.ads[item.token].post, price: 470000000 }; };
  const c = cleanCriteria({ source: 'divar', trackOnly: true, trackTokens: ['followed', 'visit', 'plain1'], auto: true, daily: true, speed: 'test' });
  const run = scanner.start(c);
  for (let i = 0; i < 200 && scanner.busy; i++) await sleep(50);
  assert.equal(run.status, 'done', run.message);
  assert.deepEqual(opened.sort(), ['followed', 'visit'], 'only active follow-ups, each at its own address');
  assert.equal(run.stats.priceChanged, 2);
  assert.equal(store.userSearchCount(), 0, 'no saved search was made');
  assert.ok(!Object.keys(store.db.searches).some((k) => k.startsWith('__track')), 'nothing kept for it either');
  assert.equal(store.db.ads.followed.priceHistory.slice(-1)[0].price, 470000000);
});

test('a backup brings the deleted searches back', () => {
  const { dir, store } = setup();
  const r = store.deleteAllSearches({});
  const bk = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'backups', r.backup))));
  store.restore(bk);
  assert.equal(store.userSearchCount(), 2, 'searches back');
  assert.ok(store.db.wipedAt > 0, 'the deletion mark stays, so the online panel takes them back too');
  assert.equal(store.changes.searches, true, 'they go to the online panel at the next sync');
  // searches brought back in the online panel: the missing ones are added here
  const s2 = setup().store;
  const saved = JSON.parse(JSON.stringify(s2.db.searches));
  s2.deleteAllSearches({});
  assert.equal(s2.mergeSearches(saved), 2);
  assert.equal(s2.userSearchCount(), 2);
  assert.equal(s2.mergeSearches(saved), 0, 'not twice');
});

test('deleting one search while it runs waits for it, keeps every ad, and remembers the runs choice', () => {
  const { dir, store, a } = setup();
  const scanner = { runs: [{ id: 'run_now', status: 'reading', criteria: a }], get busy() { return this.runs.length > 0; }, get current() { return this.runs[0] || null; }, runById: () => null, free: () => false, control: () => true };
  const cloud = new Cloud({ store, scanner, dataDir: dir });
  const adsBefore = Object.keys(store.db.ads).length;
  cloud.deleteSearch(searchKey(a), false);
  assert.ok(store.db.searches[searchKey(a)], 'waits while it runs');
  assert.deepEqual(cloud.st.delLater, [{ key: searchKey(a), withRuns: false }]);
  scanner.runs = [];
  cloud.deleteWaiting();
  assert.ok(!store.db.searches[searchKey(a)], 'deleted once it stopped');
  assert.ok(store.loadRun('run_a'), 'its run history stays: the choice was «no»');
  assert.equal(Object.keys(store.db.ads).length, adsBefore, 'the number of ads did not change');
});

test('a run that finishes while its sync is on the way is sent again (its «تمام شد» reaches the online list)', async () => {
  const { dir, store, a } = setup();
  const run = { id: 'run_fin', createdAt: Date.now(), criteria: a, status: 'reading', items: [], posts: {}, errors: {}, stats: {} };
  store.saveRun(run, true);
  const scanner = { runs: [], get busy() { return false; }, get current() { return null; }, runById: () => null, free: () => true, control: () => true };
  const sentRuns = [];
  const fetch = async (url, o) => {
    for (const r of JSON.parse(o.body).runs || []) sentRuns.push(r.id + ':' + r.status);
    if (sentRuns.length === 1 || sentRuns.length === 2) { run.status = 'done'; run.finishedAt = Date.now(); store.saveRun(run, true); } // finishes during the request
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const cloud = new Cloud({ store, scanner, dataDir: dir });
  cloud.fetch = fetch;
  cloud.cfg = { url: 'http://x/', key: 'k' };
  store.changes.runs = new Set(['run_fin']);
  await cloud.sync();
  await cloud.sync();
  assert.ok(sentRuns.includes('run_fin:reading'));
  assert.ok(sentRuns.includes('run_fin:done'), 'the finished state was sent: ' + sentRuns.join(','));
  assert.equal(store.changes.runs.has('run_fin'), false, 'and then forgotten');
});
