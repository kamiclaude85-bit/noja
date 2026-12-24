'use strict';
// «کاری برای من هست؟»: waiting work makes the bot check in at once; an older panel is left alone.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Cloud } = require('../src/cloud');

function make(answer, running = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poll-'));
  const sent = [];
  const scanner = { busy: running.length > 0, runs: running };
  const cloud = new Cloud({ dataDir: dir, scanner, store: {}, log: () => {}, fetchImpl: null });
  cloud.cfg = { url: 'http://127.0.0.1/', key: 'rk_x' };
  cloud.fetch = async (url, o) => { sent.push({ url, body: JSON.parse(o.body) }); return answer(); };
  let syncs = 0;
  cloud.sync = async () => { syncs++; return true; };
  return { cloud, sent, syncs: () => syncs };
}
const ok = (body) => () => ({ ok: true, status: 200, json: async () => body });

test('waiting work: sync at once; idle panel: ask every 10 s, watched: every 3 s', async () => {
  const a = make(ok({ work: 1, watching: false }));
  assert.strictEqual(await a.cloud.poll(), 10000);
  assert.strictEqual(a.syncs(), 1);
  const b = make(ok({ work: 0, watching: true }));
  assert.strictEqual(await b.cloud.poll(), 3000);
  assert.strictEqual(b.syncs(), 0);
});

test('progress goes only while watched and only when it changed; an older panel is asked rarely', async () => {
  const run = { id: 'r1', status: 'reading', message: 'm', stats: { opened: 1 } };
  const a = make(ok({ work: 0, watching: true }), [run]);
  for (let i = 0; i < 3; i++) await a.cloud.poll();
  assert.deepStrictEqual(a.sent.map((s) => s.body.runs.length), [0, 1, 0]);
  const old = make(() => ({ ok: false, status: 404, json: async () => ({}) }));
  assert.strictEqual(await old.cloud.poll(), 300000);
});
