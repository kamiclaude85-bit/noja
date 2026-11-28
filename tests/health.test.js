/* The bot's own health check (health.js). */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Health, STUCK_MS, CANCEL_GRACE_MS } = require('../src/health');

const MIN = 60 * 1000;

function setup({ runs = [], pending = [], counts = {}, caps = {}, restart = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-health-'));
  let t = new Date(2026, 10, 28, 12, 0).getTime();
  const sent = [];
  const controls = [];
  const scanner = {
    runs,
    free: () => !runs.length,
    control: (id, action) => { controls.push([id, action]); return true; },
  };
  const cloud = { pending, startPending() { this.started = (this.started || 0) + 1; } };
  const store = { dailyCount: (s) => counts[s] || 0, capFor: (s) => caps[s] || 2000, dailyCounts: () => counts };
  const h = new Health({ dataDir: dir, scanner, cloud, store, restart, now: () => t, send: (kind, key, text) => { sent.push({ kind, key, text }); } });
  return { h, sent, controls, cloud, advance: (ms) => { t += ms; }, dir };
}

test('a search that does not move for 20 minutes is ended; one that still hangs restarts the bot', async () => {
  let restarted = 0;
  const run = { id: 'r1', status: 'reading', items: [1, 2], posts: { a: 1 }, message: 'x', criteria: { query: 'پژو 206' } };
  const s = setup({ runs: [run], restart: async () => { restarted++; } });
  await s.h.check();
  s.advance(STUCK_MS - MIN); await s.h.check();
  assert.deepStrictEqual(s.controls, []);
  s.advance(2 * MIN); await s.h.check();
  assert.deepStrictEqual(s.controls, [['r1', 'cancel']]);
  s.advance(CANCEL_GRACE_MS + MIN); await s.h.check();
  assert.strictEqual(restarted, 1);
  assert.strictEqual(s.h.day().repairs.length, 2);
});

test('a search that moves, rests, or waits for you is left alone', async () => {
  const run = { id: 'r2', status: 'reading', items: [], posts: {}, message: '', criteria: {} };
  const s = setup({ runs: [run] });
  await s.h.check();
  for (let i = 0; i < 10; i++) { s.advance(5 * MIN); run.posts[`t${i}`] = 1; await s.h.check(); }
  run.status = 'blocked';
  for (let i = 0; i < 10; i++) { s.advance(5 * MIN); await s.h.check(); }
  run.status = 'reading'; run.waitUntil = Date.now() * 2;
  for (let i = 0; i < 10; i++) { s.advance(5 * MIN); await s.h.check(); }
  assert.deepStrictEqual(s.controls, []);
});

test('a line held by a free site is started; one held by a full daily cap is not', async () => {
  const s = setup({ pending: [{ source: 'divar', query: 'تیبا' }] });
  await s.h.check(); s.advance(6 * MIN); await s.h.check();
  assert.strictEqual(s.cloud.started, 1);
  const full = setup({ pending: [{ source: 'divar', query: 'تیبا' }], counts: { divar: 300 }, caps: { divar: 300 } });
  await full.h.check(); full.advance(20 * MIN); await full.h.check();
  assert.strictEqual(full.cloud.started, undefined);
  assert.strictEqual(full.sent.filter((m) => m.kind === 'needsYou').length, 0);
});

test('three errors in a row send one message; the morning report counts the day before', async () => {
  const s = setup();
  for (let i = 0; i < 4; i++) s.h.runEnded({ id: `e${i}`, message: 'خطا', stats: {} }, 'error');
  s.h.runEnded({ id: 'd', stats: { newAds: 7 } }, 'done');
  assert.strictEqual(s.sent.filter((m) => m.key.startsWith('health:errors')).length, 1);
  s.advance(22 * 60 * MIN); // the next day, 10:00
  await s.h.check();
  const rep = s.sent.find((m) => m.kind === 'health');
  assert.ok(rep, 'report sent');
  assert.match(rep.text, /جستجوها: ۵/);
  assert.match(rep.text, /آگهی جدید: ۷/);
  await s.h.check();
  assert.strictEqual(s.sent.filter((m) => m.kind === 'health').length, 1, 'once a day');
});
