/* «حذف جستجو»: what goes and what stays. */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { searchKey } = require('../src/scanner');

const post = (token) => ({ token, title: `آگهی ${token}`, price: 500000000, fields: { 'کارکرد': '۱۰۰٬۰۰۰' } });

test('deleting a saved search removes only the search: no ad goes, runs only when asked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-store-'));
  const store = new Store(dir);
  const a = { query: 'پاترول', city: 'tehran' };
  const b = { query: 'تیبا', city: 'tehran' };
  const keyA = searchKey(a);
  const keyB = searchKey(b);
  for (const t of ['plain1', 'plain2', 'followed', 'rejected', 'shared']) store.rememberAd(post(t), keyA);
  for (const t of ['shared', 'other']) store.rememberAd(post(t), keyB);
  store.touchSearch(keyA, a);
  store.touchSearch(keyB, b);
  store.applyCrm('followed', { action: 'stage', stage: 'shortlist' });
  store.applyCrm('rejected', { action: 'reject', reason: 'گران است' });
  store.listPrice('plain1', 480000000, keyA); // a price history of two
  const run = (id, criteria) => store.saveRun({ id, createdAt: Date.now(), criteria, status: 'done', items: [], posts: {}, errors: {}, stats: {} }, true);
  run('run_a1', a);
  run('run_a2', { ...a, recheckAll: true, auto: true });
  run('run_b', b);
  const adsBefore = JSON.stringify(store.db.ads);
  const countBefore = Object.keys(store.db.ads).length;

  assert.throws(() => store.deleteSearch('nope', searchKey), /پیدا نشد/);
  const out = store.deleteSearch(keyA, searchKey);
  assert.equal(out.removedRuns, 0, 'run history stays unless asked');
  assert.equal(Object.keys(store.db.ads).length, countBefore, 'the number of ads did not change');
  assert.equal(JSON.stringify(store.db.ads), adsBefore, 'ads, price history, follow-up untouched');
  assert.deepStrictEqual(Object.keys(store.db.searches).filter((k) => !k.startsWith('__')), [keyB]);
  assert.deepStrictEqual(store.listRuns().map((r) => r.id).sort(), ['run_a1', 'run_a2', 'run_b']);
  assert.deepStrictEqual(store.gone(), { ads: [], runs: [] }, 'nothing for the online panel to delete');
  assert.ok(store.listBackups().length >= 1, 'a backup was written first');

  // With the run history: only this search's runs go.
  store.touchSearch(keyA, a);
  const out2 = store.deleteSearch(keyA, searchKey, { withRuns: true });
  assert.equal(out2.removedRuns, 2);
  assert.equal(Object.keys(store.db.ads).length, countBefore, 'still every ad');
  assert.deepStrictEqual(store.listRuns().map((r) => r.id), ['run_b']);
  assert.deepStrictEqual(store.gone().runs.sort(), ['run_a1', 'run_a2']);
  assert.deepStrictEqual(store.gone().ads, []);

  // Still there after a restart; cleared once the online panel has heard.
  const again = new Store(dir);
  assert.deepStrictEqual(again.gone().runs.sort(), ['run_a1', 'run_a2']);
  again.clearGone({ ads: [], runs: ['run_a1', 'run_a2'] });
  assert.deepStrictEqual(again.gone(), { ads: [], runs: [] });
  again.flush();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runs dropped past the newest 30 leave the upload list too', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-store-'));
  const store = new Store(dir);
  const t0 = Date.now() / 1000 - 1000;
  for (let i = 0; i < 35; i++) {
    const id = `r${String(i).padStart(2, '0')}`;
    store.saveRunNow({ id, status: 'done', criteria: { query: 'تیبا' }, createdAt: i, items: [], posts: {}, stats: {} });
    fs.utimesSync(store.runFile(id), t0 + i, t0 + i);
  }
  store.listRuns();
  assert.strictEqual(fs.existsSync(store.runFile('r00')), false);
  assert.strictEqual(store.changes.runs.has('r00'), false);
  assert.strictEqual(store.changes.runs.has('r34'), true);
});
