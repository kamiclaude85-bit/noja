/*
 * End-to-end test of the online panel (host/) with the PC side (src/cloud.js).
 *
 *  - builds the host package, runs it with PHP's built-in server and SQLite,
 *  - sets it up through setup.php like the owner would,
 *  - connects a bot (Store + Cloud with a stand-in scanner) and checks:
 *      first upload of every ad, sign-in, follow-up from the panel reaching the PC and back,
 *      the newer follow-up change winning, a search asked for on the phone reaching the bot,
 *      run commands, the bot's online/offline state, runs, backups, the follow-up rules
 *      giving the same result in PHP and in JS, and that private files are not served.
 *
 *   node tests/host.e2e.js        (needs PHP; set PHP_BIN if php is not on the PATH)
 */
'use strict';

require('./csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { Store } = require('../src/store');
const { Cloud } = require('../src/cloud');
const P = require('../src/parser');
const CRM = require('../src/crm');
const { buildDataset, postJson } = require('./fixtures/mock-divar.js');

const ROOT = path.join(__dirname, '..');
const PORT = 8131;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}

async function main() {
  const php = findPhp();
  if (!php) { console.log('host e2e skipped: PHP not found (set PHP_BIN)'); return; }

  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-host.js')], { stdio: 'ignore' });
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-host-'));
  fs.cpSync(path.join(ROOT, 'dist', 'radyab-host'), site, { recursive: true });
  const server = spawn(php, ['-d', 'display_errors=1', '-S', `127.0.0.1:${PORT}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await (await fetch(BASE)).text(); break; } /* read to the end: Node 24 fails on an unread large body */ catch (_) { await sleep(100); } }

    // ---- setup, like the owner ----
    const form = new URLSearchParams({ user: 'owner', pass: 'test-pass-123', pass2: 'test-pass-123' });
    const setupHtml = await (await fetch(`${BASE}setup.php`, { method: 'POST', body: form })).text();
    const key = (setupHtml.match(/rk_[a-f0-9]{40}/) || [])[0];
    assert.ok(key, 'setup shows the bot key');
    const again = await fetch(`${BASE}setup.php`);
    assert.equal(again.status, 404, 'setup runs only once: after config.php it is gone');
    assert.equal(await again.text(), '', 'no body, no form');
    for (const p of ['config.php', 'lib/boot.php', 'data/radyab.sqlite', 'cron.php']) {
      assert.equal((await fetch(BASE + p)).status, 403, `${p} is private`);
    }

    // ---- sign-in ----
    assert.equal((await fetch(`${BASE}api/state`)).status, 401, 'panel needs sign-in');
    const bad = await fetch(`${BASE}api/session`, { method: 'POST', body: JSON.stringify({ user: 'owner', pass: 'wrong' }) });
    assert.equal(bad.status, 401);
    const ok = await fetch(`${BASE}api/session`, { method: 'POST', body: JSON.stringify({ user: 'owner', pass: 'test-pass-123' }) });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    const api = async (p, opts = {}) => {
      const r = await fetch(BASE + p.replace(/^\//, ''), { method: opts.method || 'GET', headers: { cookie }, body: opts.body ? JSON.stringify(opts.body) : undefined });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${p}: ${r.status} ${b.error || ''}`);
      return b;
    };
    let st = await api('/api/state');
    assert.equal(st.mode, 'host');
    assert.equal(st.bot.online, false, 'bot not connected yet');

    // ---- a PC with some ads (one already followed up) ----
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-pc-'));
    const store = new Store(dataDir);
    const { posts } = buildDataset(30);
    const tokens = Object.keys(posts).slice(0, 30);
    for (const t of tokens) store.rememberAd(P.extractPost(posts[t] || postJson({ title: t }), t), 'q|tehran|206');
    store.touchSearch('q|tehran|206', { query: 'پژو ۲۰۶', city: 'tehran' });
    store.applyCrm(tokens[0], { action: 'stage', stage: 'shortlist' });
    store.saveRun({ id: '20261101100000_test', createdAt: Date.now(), criteria: { query: 'پژو ۲۰۶' }, status: 'done', message: 'تمام شد', items: tokens.map((token, order) => ({ token, order })), posts: Object.fromEntries(tokens.slice(0, 3).map((t, i) => [t, { ...store.db.ads[t].post, order: i, isNew: true }])), errors: {}, stats: { newAds: 3 } }, true);
    store.flush();

    const started = [];
    const actions = [];
    const scanner = { busy: false, current: null, runs: [], runById: () => null, free() { return !this.busy; }, control(id, a) { actions.push(a); return true; }, start: (c) => { started.push(c); return { id: 'x' }; } };
    for (const a of ['stop', 'cancel', 'pause', 'resume', 'continue']) scanner[a] = () => actions.push(a);
    const cloud = new Cloud({ store, scanner, dataDir });
    // The bot also syncs by itself (syncSoon after a command). sync() does nothing while one is on its way,
    // so wait for that one first: otherwise a step may check before anything was sent or received.
    const syncNow = cloud.sync.bind(cloud);
    cloud.sync = async () => { while (cloud.running) await new Promise((r) => setTimeout(r, 25)); return syncNow(); };

    // Wrong key is refused and shown.
    await assert.rejects(cloud.configure({ url: BASE, key: 'nope' }), /کلید ربات درست نیست/);
    const pub = await cloud.configure({ url: BASE, key: key.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')) });
    assert.match(pub.lastError, /کلید ربات/, 'host refuses a wrong key');
    cloud.stop();

    // ---- first connection: everything goes up (in parts of 150 — here one part) ----
    let r = await cloud.configure({ url: BASE, key });
    cloud.stop();
    assert.equal(r.lastError, null, `connected (${r.lastError})`);
    await sleep(800);
    let ads = await api('/api/ads');
    assert.equal(ads.ads.length, 30, 'all ads uploaded');
    const a0 = ads.ads.find((a) => a.token === tokens[0]);
    assert.equal(a0.crm.stage, 'shortlist', 'follow-up uploaded');
    assert.equal(a0.searches[0], 'q|tehran|206', 'saved search uploaded');
    assert.equal(a0.post.title, store.db.ads[tokens[0]].post.title);
    // the panel's first answer: live ads then the archived ones apart; a delta holds only what changed
    const live = await api('/api/ads?scope=live');
    const oldAds = await api('/api/ads?scope=old');
    assert.equal(live.scope, 'live');
    // a list ad is lighter (3 photos, the count kept); the whole post comes from /api/ads/<token>
    const big = live.ads.find((x) => x.post.thin);
    if (big) {
      assert.ok(big.post.images.length <= 3 && big.post.imagesN >= big.post.images.length, 'a thin ad keeps up to three photos and the real count');
      const whole = await api(`/api/ads/${big.token}`);
      assert.equal(whole.post.images.length, big.post.imagesN, 'the whole post has every photo');
      assert.ok(!whole.post.thin);
    }
    assert.equal(live.ads.length + oldAds.ads.length, 30, 'live and old together are every ad');
    assert.equal(new Set([...live.ads, ...oldAds.ads].map((x) => x.token)).size, 30, 'no ad is in both');
    // the archive cache: paged answers (first computed, then from the cache) hold exactly the archived ads, with the searches list on the first page only
    const pageAll = async (lim) => { const out = []; let after = ''; let first = null; for (let i = 0; i < 50; i++) { const r = await api(`/api/ads?scope=old&limit=${lim}${after ? `&after=${encodeURIComponent(after)}` : ''}`); if (!first) first = r; out.push(...r.ads); if (!r.next) break; after = r.next; } return { out, first }; };
    const pg1 = await pageAll(7); const pg2 = await pageAll(7); const pg3 = await pageAll(1000);
    const want = oldAds.ads.map((x) => x.token).sort();
    for (const pg of [pg1, pg2, pg3]) assert.deepEqual(pg.out.map((x) => x.token).sort(), want, 'cached pages hold exactly the archived ads');
    assert.ok(pg3.out.every((x) => x.post.thin === true && x.post.images.length === 0 && Number.isInteger(x.post.imagesN)), 'archive entries carry no photo links, only their count (the drawer loads the whole post)');
    assert.equal(pg2.first.scope, 'old'); assert.ok(Array.isArray(pg2.first.searches), 'the first page carries the searches list');
    assert.equal(pg2.first.version, live.version, 'the version stays live');
    // the ready-made market page: nothing at first; a bad shape is refused; a good one comes back unchanged with its age
    const ms0 = await api('/api/market-snapshot'); assert.equal(ms0.snapshot, null, 'no ready-made page yet');
    await assert.rejects(api('/api/market-snapshot', { method: 'POST', body: { reports: 1 } }), /400|نامعتبر/, 'a wrong shape is refused');
    const sn = { reports: { 7: { overall: { dir: 'steady', n: 5 } }, 30: { overall: { dir: 'up', n: 9 } } }, models: [{ model: 'x', n: 3, label: 'ایکس' }], series: { x: [{ day: '2026-12-01', v: 100 }] }, days: [], generatedAt: Date.now(), archiveN: want.length };
    assert.equal((await api('/api/market-snapshot', { method: 'POST', body: sn })).ok, true);
    const ms1 = await api('/api/market-snapshot'); assert.deepEqual(ms1.snapshot, sn); assert.ok(ms1.at > 0 && ms1.now >= ms1.at, 'it carries its age');
    const none = await api(`/api/ads?scope=live&since=${ads.version}`);
    assert.equal(none.unchanged, true, 'nothing changed: no ads');
    const delta = await api(`/api/ads?scope=live&since=${Math.max(0, ads.version - 1)}`);
    assert.equal(delta.delta, true);
    assert.ok(delta.ads.length < 30, 'a delta is not the whole set');
    st = await api('/api/state');
    assert.equal(st.bot.online, true, 'bot shows as online');
    assert.equal(st.runs[0].id, '20261101100000_test', 'run uploaded');
    const run = await api('/api/runs/20261101100000_test');
    assert.equal(run.posts.length, 3);
    assert.equal(run.posts[0].title, store.db.ads[tokens[0]].post.title, 'run shows the ad from the ad list');
    assert.equal(cloud.st.uploaded, true);

    // ---- follow-up on the phone reaches the PC ----
    await api(`/api/ads/${tokens[1]}/crm`, { method: 'POST', body: { action: 'call', result: 'no-answer' } });
    await api(`/api/ads/${tokens[1]}/crm`, { method: 'POST', body: { action: 'set', phone: '0912 000 0000' } });
    await cloud.sync();
    assert.equal(store.db.ads[tokens[1]].crm.stage, 'calling', 'phone follow-up reached the PC');
    assert.equal(store.db.ads[tokens[1]].crm.missed, 1);
    assert.ok(store.db.ads[tokens[1]].crm.nextCallAt > Date.now() + 50 * 60000, 'next call scheduled by PHP');

    // ---- follow-up on the PC reaches the phone; the newer one wins ----
    await sleep(5);
    store.applyCrm(tokens[1], { action: 'note', text: 'از کامپیوتر' });
    await cloud.sync();
    ads = await api('/api/ads');
    const a1 = ads.ads.find((a) => a.token === tokens[1]);
    assert.equal(a1.crm.notes.at(-1).text, 'از کامپیوتر', 'PC follow-up reached the host');
    assert.equal(a1.crm.phone, '0912 000 0000', 'and kept the phone set on the phone');
    // an older change from the PC does not overwrite a newer one on the host
    const old = { ...store.db.ads[tokens[2]], crm: { stage: 'talking', notes: [], calls: [], updatedAt: 1 } };
    await api(`/api/ads/${tokens[2]}/crm`, { method: 'POST', body: { action: 'stage', stage: 'visit' } }).catch(() => {});
    await api(`/api/ads/${tokens[2]}/crm`, { method: 'POST', body: { action: 'stage', stage: 'shortlist' } });
    store.db.ads[tokens[2]] = old;
    store.changes.crm.add(tokens[2]);
    await cloud.sync();
    ads = await api('/api/ads');
    assert.equal(ads.ads.find((a) => a.token === tokens[2]).crm.stage, 'shortlist', 'older PC change lost to the newer phone change');
    assert.equal(store.db.ads[tokens[2]].crm.stage, 'shortlist', 'and the PC took the newer one');

    // ---- the same follow-up rules in PHP and JS ----
    const seq = [
      { action: 'stage', stage: 'shortlist' }, { action: 'call', result: 'no-answer' }, { action: 'call', result: 'off' },
      { action: 'call', result: 'answered', note: 'فردا' }, { action: 'visit', at: Date.now() + 86400000 }, { action: 'visited', note: 'خوب بود' },
      { action: 'set', offer: 500000000 }, { action: 'reject', reason: 'گران است' }, { action: 'restore' },
    ];
    const js = { post: {} };
    for (const s of seq) CRM.applyAction(js, s);
    for (const s of seq) await api(`/api/ads/${tokens[5]}/crm`, { method: 'POST', body: s });
    const phpCrm = (await api('/api/ads')).ads.find((a) => a.token === tokens[5]).crm;
    for (const k of ['stage', 'prevStage', 'missed', 'offer', 'visitAt']) assert.deepEqual(phpCrm[k], js.crm[k], `same ${k} in PHP and JS`);
    assert.deepEqual(phpCrm.notes.map((n) => n.text), js.crm.notes.map((n) => n.text), 'same history in PHP and JS');
    assert.deepEqual(phpCrm.calls.map((c) => c.result), js.crm.calls.map((c) => c.result));
    await assert.rejects(api(`/api/ads/${tokens[5]}/crm`, { method: 'POST', body: { action: 'reject' } }), /400/);

    // ---- a search asked for on the phone reaches the bot ----
    const q = await api('/api/scan', { method: 'POST', body: { query: 'دنا پلاس', city: 'tehran', yearMin: 1400 } });
    assert.equal(q.queued, true);
    assert.equal((await api('/api/state')).queue.length, 1, 'shown as queued');
    scanner.busy = true; // busy: the search waits on the PC
    await cloud.sync();
    assert.equal(started.length, 0);
    assert.equal(cloud.pending.length, 1);
    assert.equal((await api('/api/state')).queue.length, 0, 'handed over once');
    scanner.busy = false;
    await cloud.sync();
    assert.equal(started.length, 1, 'search started when the bot was free');
    assert.equal(started[0].query, 'دنا پلاس');
    assert.equal(started[0].yearMin, 1400);
    // cancel before the bot takes it
    const q2 = await api('/api/scan', { method: 'POST', body: { query: 'تیبا' } });
    await api(`/api/queue/${q2.id}`, { method: 'DELETE' });
    await cloud.sync();
    assert.equal(started.length, 1, 'cancelled search never reached the bot');
    await assert.rejects(api('/api/scan', { method: 'POST', body: {} }), /400/);
    await assert.rejects(api('/api/scan', { method: 'POST', body: { query: 'دنا', priceMax: 6e6 } }), /400/); // the price guard of the server

    // ---- «تکمیل آمار این مدل» from the online panel: one slow, marked search; the equal one is not made twice ----
    {
      const fillItem = { fill: { modelKey: 'پژو 206', label: 'پژو 206', trim: 'تیپ ۲', trimKey: '2', year: 1397 } };
      scanner.busy = true; // it waits in the line
      await api('/api/scan-batch', { method: 'POST', body: { items: [fillItem] } });
      await cloud.sync();
      let mine = cloud.pending.filter((c) => c.fill);
      assert.equal(mine.length, 1, 'the search reached the bot');
      assert.equal(mine[0].speed, 'slow');
      assert.equal(mine[0].yearMin, 1397);
      await api('/api/scan-batch', { method: 'POST', body: { items: [fillItem] } });
      await cloud.sync();
      assert.equal(cloud.pending.filter((c) => c.fill).length, 1, 'asked again: not made twice');
      cloud.clearQueue();
      scanner.busy = false;
    }

    // ---- error log: browser, bot and PHP; one row per error; nothing private; 90 days; an alert once an hour ----
    {
      const { ErrorQueue } = require('../src/errlog');
      assert.equal((await fetch(`${BASE}api/errors`)).status, 401, 'the log needs sign-in');
      for (let i = 0; i < 3; i++) {
        await api('/api/log-error', { method: 'POST', body: { message: 'TypeError: x is not a function 0912 345 6789 /v/gawn34_5 key=abcdef123456', path: '/app/pages.js?x=1', line: 40 + i } });
      }
      await api('/api/log-error', { method: 'POST', body: { message: 'TypeError: bad lead علی رضایی 09123456789', path: 'leads-page.js', line: 3 } });
      let log = await api('/api/errors?source=browser');
      const row = log.errors.find((e) => /TypeError: x is not/.test(e.message));
      assert.equal(row.n, 3, 'the same error is one row with its count');
      assert.equal(row.path, 'pages.js');
      assert.ok(!/0912|gawn34|abcdef123456/.test(row.message), `cleaned: ${row.message}`);
      const lead = log.errors.find((e) => e.path === 'leads-page.js');
      assert.equal(lead.message, 'TypeError (در بخش لیدها)', 'a lead\'s words never reach the log');
      assert.ok(!JSON.stringify(log).includes('رضایی'));
      assert.ok((await api('/api/errors?source=bot')).errors.every((e) => e.source === 'bot'), 'filter by source');
      // the bot: its error goes up with the sync, cleaned, and leaves its queue
      const eq = new ErrorQueue(fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-eq2-')));
      cloud.errq = eq;
      eq.add(new Error('scan failed for 09121112222 token=abc12345xyz'), { path: 'scanner.js', line: 77 });
      await cloud.sync();
      const botRow = (await api('/api/errors?source=bot')).errors.find((e) => /scan failed/.test(e.message));
      assert.ok(botRow, 'the bot\'s error is in the log');
      assert.equal(botRow.message, 'scan failed for [شماره] [محرمانه]');
      assert.equal(eq.peek().length, 0, 'sent once');
      cloud.errq = null;
      // PHP: grouping, cleaning, alert, retention (same cleaning cases as the bot's)
      const out = JSON.parse(execFileSync(php, [path.join(ROOT, 'tests', 'php', 'errors-check.php'), site, path.join(ROOT, 'tests', 'fixtures', 'scrub-cases.json')], { encoding: 'utf8' }));
      assert.deepEqual(out.scrubBad, [], 'PHP and JS clean the same way');
      assert.equal(out.group.length, 1);
      assert.equal(out.group[0].n, 3);
      assert.equal(out.group[0].path, 'store.php', 'no folder of the host is kept');
      assert.equal(out.group[0].message, 'Undefined variable at [شماره]');
      assert.equal(out.lead[0].message, 'TypeError (در بخش لیدها)');
      assert.equal(out.alerts1, 1, '25 in an hour: one message');
      assert.equal(out.alertsSameDay, 1, 'two hours later: still one (at most one a day per error)');
      assert.equal(out.alerts2, 2, 'a day later: one more');
      assert.match(out.alertText, /۱۰ بار|۲۶ بار|بار در یک ساعت/, 'the message tells the count');
      assert.equal(out.oldLeft, 0, 'older than 90 days is gone');
      assert.ok(out.purged >= 1);
      assert.equal(out.badSource, 0);
      assert.equal(out.empty, 0);
      // clearing
      await api('/api/errors/clear', { method: 'POST', body: {} });
      assert.equal((await api('/api/errors')).errors.length, 0);
    }

    // ---- run commands ----
    scanner.current = { id: 'run_live', status: 'reading', posts: {}, items: [] };
    scanner.busy = true;
    await api('/api/runs/run_live/stop', { method: 'POST' });
    await cloud.sync();
    assert.deepEqual(actions, ['stop'], 'stop from the phone reached the bot');
    await api('/api/runs/run_live/cancel', { method: 'POST' });
    await cloud.sync();
    assert.deepEqual(actions, ['stop', 'cancel'], '«پایان» while collecting reached the bot');
    assert.equal((await api('/api/state')).busy, 'run_live');
    scanner.busy = false;

    // «کاری برای من هست؟»: the light check counts what waits and a command is handed over once
    const botPost = async (p, body) => (await fetch(`${BASE}api/bot/${p}`, { method: 'POST', headers: { 'x-radyab-key': key }, body: JSON.stringify(body) })).json();
    await api('/api/runs/run_live/pause', { method: 'POST' });
    assert.deepEqual(await botPost('poll', {}), { work: 1, watching: true });
    assert.deepEqual((await botPost('sync', { state: {} })).queue.map((q) => q.body.action), ['pause']);
    assert.deepEqual((await botPost('sync', { state: {} })).queue, [], 'each command once');
    assert.equal((await botPost('poll', { state: { busy: 'run_live', busyAll: ['run_live'] } })).work, 0);
    assert.equal((await api('/api/state')).busy, 'run_live', 'the light check keeps the bot state fresh');

    // ---- daily automatic check switched on from the phone ----
    const au = await api('/api/search-auto', { method: 'POST', body: { key: 'q|tehran|206', on: true, hour: 7, full: true } });
    assert.deepEqual(au.auto, { on: true, hour: 7, full: true });
    assert.deepEqual((await api('/api/ads')).searches.find((s) => s.key === 'q|tehran|206').auto, au.auto, 'shown on the phone at once');
    await cloud.sync();
    assert.deepEqual(store.db.searches['q|tehran|206'].auto, { on: true, hour: 7, full: true }, 'the bot got the setting');
    await cloud.sync();
    assert.deepEqual((await api('/api/ads')).searches.find((s) => s.key === 'q|tehran|206').auto.hour, 7, 'still set after the bot reports back');
    await assert.rejects(api('/api/search-auto', { method: 'POST', body: { key: 'nope', on: true } }), /404/);

    // ---- messages for the phone are handed to the host ----
    assert.equal(cloud.forward({ kind: 'runs', key: 'run:x:done', text: 'تست' }), true);
    await cloud.sync();
    assert.equal(cloud.events.length, 0, 'messages handed over');

    // ---- the daily story goes up from the PC and plays on the phone ----
    const { Story } = require('../src/story');
    const storyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-story-'));
    const sday = path.join(storyRoot, 'media', 'stories', '2026-11-20');
    fs.mkdirSync(sday, { recursive: true });
    const video = Buffer.alloc(300000, 7);
    fs.writeFileSync(path.join(sday, 'story.mp4'), video);
    fs.writeFileSync(path.join(sday, 'frame-1.png'), Buffer.from('png1'));
    const story = new Story({ root: storyRoot, dataDir });
    story.cloud = cloud;
    fs.writeFileSync(path.join(sday, 'meta.json'), JSON.stringify({ dataAt: 1, stale: false, cars: [], noPhoto: [{ name: 'دنا', label: 'دنا', file: 'دنا.jpg', n: 9 }] }));
    assert.equal(await story.upload(), 3, 'video, frame and notes sent');
    assert.equal(await story.upload(), 0, 'not sent twice');
    const si = await api('/api/story');
    assert.equal(si.host, true);
    assert.equal(si.days[0].day, '2026-11-20');
    assert.deepEqual(si.days[0].frames, ['frame-1.png']);
    assert.equal(si.days[0].video, true);
    assert.equal(si.days[0].meta.noPhoto[0].file, 'دنا.jpg', 'the notes (cars with no photo) reach the online panel');
    // the story tool on a PC with no fresh data reads the ads from here with the bot's key
    const botAds = await fetch(`${BASE}api/bot/ads`, { headers: { 'x-radyab-key': key } });
    assert.equal(botAds.status, 200);
    assert.ok(Array.isArray((await botAds.json()).ads), 'the ads, as the panel has them');
    assert.equal((await fetch(`${BASE}api/bot/ads`)).status, 403, 'only with the bot key');
    const part = await fetch(`${BASE}api/story/2026-11-20/story.mp4`, { headers: { cookie, range: 'bytes=100-199' } });
    assert.equal(part.status, 206, 'the video answers byte ranges (phones)');
    assert.equal((await part.arrayBuffer()).byteLength, 100);
    assert.equal((await fetch(`${BASE}api/story/2026-11-20/story.mp4`)).status, 401, 'needs sign-in');
    assert.equal((await fetch(`${BASE}api/bot/story?day=2026-11-20&name=../config.php`, { method: 'POST', headers: { 'x-radyab-key': key }, body: 'x' })).status, 400, 'no other files');

    // ---- remote update: the bot package goes up from «ثبت و نصب», the bot takes and installs it ----
    {
      const { Updater } = require('../src/updater');
      const crypto = require('node:crypto');
      const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      const mk = (dir, version, marker) => {
        fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'src', 'index.js'), `// ${marker}`);
        fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ version }));
      };
      const pkgDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-rel-'));
      mk(pkgDir2, '0.2.0-20991231-2359', 'new');
      const relZip = path.join(os.tmpdir(), `radyab-rel-${Date.now()}.zip`);
      execFileSync(fs.existsSync(tarExe) ? tarExe : 'tar', ['-a', '-c', '-f', relZip, '-C', pkgDir2, 'src', 'version.json']);
      const zipBuf = fs.readFileSync(relZip);
      const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');
      const up = (s) => fetch(`${BASE}api/bot-release?version=0.2.0-20991231-2359&sha256=${s}`, { method: 'POST', headers: { cookie }, body: zipBuf });
      assert.equal((await up('0'.repeat(64))).status, 400, 'a wrong fingerprint is refused');
      assert.equal((await fetch(`${BASE}api/bot-release?version=x&sha256=${sha}`, { method: 'POST', body: zipBuf })).status, 401, 'needs sign-in');
      assert.equal((await up(sha)).status, 200);
      assert.equal((await api('/api/state')).release.version, '0.2.0-20991231-2359', 'the panel shows the newest package');
      assert.equal((await fetch(`${BASE}api/bot/release/zip`)).status, 403, 'the package needs the bot key');
      // the bot side: an older copy installs it, keeps a backup and puts the update on trial
      const botRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-botroot-'));
      mk(botRoot, '0.2.0-20260101-0000', 'old');
      let restarted = null;
      process.env.RADYAB_SUPERVISED = '1';
      const upd = new Updater({ root: botRoot, dataDir: path.join(botRoot, 'data'), cloud, onReady: async (code) => { restarted = code; } });
      assert.equal(await upd.check(), true);
      delete process.env.RADYAB_SUPERVISED;
      assert.equal(restarted, 75, 'asks the watchdog to start the new version');
      assert.equal(fs.readFileSync(path.join(botRoot, 'src', 'index.js'), 'utf8'), '// new');
      assert.equal(fs.readFileSync(path.join(botRoot, 'data', 'updates', 'backup', 'src', 'index.js'), 'utf8'), '// old');
      assert.equal(JSON.parse(fs.readFileSync(path.join(botRoot, 'data', 'updates', 'pending.json'), 'utf8')).to, '0.2.0-20991231-2359');
      upd.confirm();
      assert.equal(upd.status().last.status, 'ok');
      // up to date now: nothing more to do
      process.env.RADYAB_SUPERVISED = '1';
      assert.equal(await upd.check(), false);
      delete process.env.RADYAB_SUPERVISED;
    }

    // ---- backups ----
    const b = await api('/api/backups', { method: 'POST' });
    assert.match(b.name, /^radyab-\d{4}-\d{2}-\d{2}/);
    const gz = await fetch(`${BASE}api/backups/${b.name}`, { headers: { cookie } });
    assert.equal(gz.status, 200);
    const restored = JSON.parse(require('node:zlib').gunzipSync(Buffer.from(await gz.arrayBuffer())).toString());
    assert.equal(Object.keys(restored.db.ads).length, 30);
    const count = (await api('/api/backups/restore', { method: 'POST', body: restored })).count;
    assert.equal(count, 30);

    // ---- delete a saved search: on the PC, then from the phone ----
    const { searchKey } = require('../src/scanner');
    const tiba = { query: 'تیبا', city: 'tehran' };
    const tibaKey = searchKey(tiba);
    const extra = ['XtraAd01', 'XtraAd02', 'XtraAd03'];
    for (const t of extra) store.rememberAd(P.extractPost(posts[tokens[2]], t), tibaKey);
    store.rememberAd(store.db.ads[tokens[1]].post, tibaKey); // also found by the other search: must stay
    store.touchSearch(tibaKey, tiba);
    store.applyCrm(extra[2], { action: 'stage', stage: 'shortlist' }); // followed up: must stay
    store.saveRun({ id: '20261102100000_tiba', createdAt: Date.now(), criteria: tiba, status: 'done', items: [], posts: {}, errors: {}, stats: {} }, true);
    await cloud.sync();
    await cloud.sync();
    assert.equal((await api('/api/ads')).ads.length, 33);
    assert.ok((await api('/api/state')).runs.some((x) => x.id === '20261102100000_tiba'));
    // Not while that very search is running.
    scanner.busy = true;
    scanner.current = { id: 'run_tiba', status: 'reading', criteria: tiba, posts: {}, items: [] };
    scanner.runs = [scanner.current]; // the pool of site bots (pool.js) lists its running searches
    await cloud.sync();
    await assert.rejects(api('/api/search-delete', { method: 'POST', body: { key: tibaKey } }), /409/);
    scanner.busy = false;
    scanner.current = null;
    scanner.runs = [];
    // Deleted on the PC: gone from the online panel too (search, its own ads, its run).
    const pcAdsBefore = Object.keys(store.db.ads).length;
    const o1 = store.deleteSearch(tibaKey, searchKey, { withRuns: true });
    assert.equal(o1.removedRuns, 1);
    assert.equal(Object.keys(store.db.ads).length, pcAdsBefore, 'no ad deleted on the PC');
    await cloud.sync();
    ads = await api('/api/ads');
    assert.equal(ads.ads.length, 33, 'no ad is gone on the panel either');
    assert.ok(ads.ads.some((a) => a.token === extra[0]), 'even ads only that search had found stay');
    assert.ok(!ads.searches.some((s) => s.key === tibaKey));
    assert.ok(!(await api('/api/state')).runs.some((x) => x.id === '20261102100000_tiba'), 'its run is gone');
    assert.deepEqual(store.gone(), { ads: [], runs: [] }, 'nothing left to report');
    // Deleted from the phone: gone there at once, then on the PC.
    const del = await api('/api/search-delete', { method: 'POST', body: { key: 'q|tehran|206' } });
    assert.equal(del.removedAds, undefined, 'the reply no longer talks of deleted ads');
    ads = await api('/api/ads');
    assert.equal(ads.ads.length, 33, 'no ad lost');
    assert.ok((await api('/api/state')).runs.some((x) => x.id === '20261101100000_test'), 'run history stays unless asked');
    assert.equal(ads.searches.filter((s) => !(s.criteria && s.criteria.hidden)).length, 0); // hidden entries (caps…) stay
    await cloud.sync();
    await cloud.sync();
    assert.deepEqual(Object.keys(store.db.searches).filter((k) => !k.startsWith('__')), [], 'the bot deleted it too');
    assert.equal(Object.keys(store.db.ads).length, 33, 'same ads on the PC');
    assert.equal((await api('/api/ads')).ads.length, 33, 'and nothing came back');
    await assert.rejects(api('/api/search-delete', { method: 'POST', body: { key: 'nope' } }), /404/);

    // ---- «حذف همهٔ جستجوها» from the phone, while one search runs ----
    const userSearches = (list) => list.filter((s) => !(s.criteria && s.criteria.hidden)).map((s) => s.key).sort();
    const pcSearches = () => Object.keys(store.db.searches).filter((k) => !k.startsWith('__')).sort();
    const keep = Object.keys(store.db.ads)[0];
    store.rememberAd(store.db.ads[keep].post, searchKey(tiba));
    store.touchSearch(searchKey(tiba), tiba);
    const pride = { query: 'پراید', city: 'tehran' };
    store.rememberAd(store.db.ads[keep].post, searchKey(pride));
    store.touchSearch(searchKey(pride), pride);
    store.applyCrm(keep, { action: 'note', text: 'قبل از حذف همه' });
    await cloud.sync();
    assert.equal(userSearches((await api('/api/ads')).searches).length, 2);
    const adsBefore = (await api('/api/ads')).ads.length;
    scanner.busy = true;
    scanner.current = { id: 'run_pride', status: 'reading', criteria: pride, posts: {}, items: [] };
    scanner.runs = [scanner.current];
    actions.length = 0;
    await assert.rejects(api('/api/search-delete-all', { method: 'POST', body: { confirm: 'نه' } }), /400/);
    const wipe = await api('/api/search-delete-all', { method: 'POST', body: { confirm: 'حذف', withRuns: false } });
    assert.equal(wipe.removed, 2);
    assert.deepEqual(userSearches((await api('/api/ads')).searches), [], 'gone from the panel at once');
    assert.ok((await api('/api/backups')).backups.some((b) => b.label === 'قبل از حذف همهٔ جستجوها' && b.name === wipe.backup), 'labelled backup');
    // the bot sends its old list in the same check-in that brings the command: not taken back
    store.changes.searches = true;
    await cloud.sync();
    assert.deepEqual(actions, ['stop'], 'the running search was stopped first');
    assert.equal(pcSearches().length, 2, 'the PC waits for it to stop');
    assert.deepEqual(userSearches((await api('/api/ads')).searches), [], 'the old list did not come back');
    scanner.busy = false; scanner.current = null; scanner.runs = [];
    await sleep(1300);
    assert.deepEqual(pcSearches(), [], 'deleted on the PC once it stopped');
    await cloud.sync();
    await cloud.sync();
    assert.deepEqual(userSearches((await api('/api/ads')).searches), [], 'and still gone after syncing');
    assert.equal((await api('/api/ads')).ads.length, adsBefore, 'no ad lost on the panel');
    assert.equal(store.db.ads[keep].crm.notes.slice(-1)[0].text, 'قبل از حذف همه', 'follow-up kept on the PC');

    // ---- a search made after it works as usual ----
    const dena = { query: 'دنا', city: 'tehran' };
    await sleep(5);
    store.rememberAd(store.db.ads[keep].post, searchKey(dena));
    store.touchSearch(searchKey(dena), dena);
    await cloud.sync();
    assert.deepEqual(userSearches((await api('/api/ads')).searches), [searchKey(dena)], 'new search reaches the panel');

    // ---- «حذف همهٔ جستجوها» on the PC: the panel follows, and its waiting line is emptied ----
    await api('/api/scan', { method: 'POST', body: { query: 'سمند' } });
    assert.equal((await api('/api/state')).queue.length, 1);
    const pcWipe = cloud.wipeAll({ from: 'laptop', by: 'پنل لپ‌تاپ' });
    assert.equal(pcWipe.removed, 1);
    started.length = 0;
    await cloud.sync();
    await cloud.sync();
    assert.deepEqual(userSearches((await api('/api/ads')).searches), [], 'gone from the panel too');
    assert.equal((await api('/api/state')).queue.length, 0, 'the search waiting on the panel was dropped');
    assert.equal(started.length, 0, 'and did not reach the bot');
    assert.deepEqual(pcSearches(), [], 'nothing came back to the PC');

    // ---- the labelled backup on the panel brings the searches back, on both sides ----
    const bkBuf = Buffer.from(await (await fetch(`${BASE}api/backups/${wipe.backup}`, { headers: { cookie } })).arrayBuffer());
    const bkObj = JSON.parse(require('node:zlib').gunzipSync(bkBuf));
    await api('/api/backups/restore', { method: 'POST', body: bkObj });
    assert.deepEqual(userSearches((await api('/api/ads')).searches), [searchKey(pride), searchKey(tiba)].sort());
    await cloud.sync();
    await cloud.sync();
    assert.deepEqual(pcSearches(), [searchKey(pride), searchKey(tiba)].sort(), 'the PC got them back');
    assert.deepEqual(userSearches((await api('/api/ads')).searches), [searchKey(pride), searchKey(tiba)].sort(), 'and they stay on the panel');

    // ---- last seen in a list (no page opened) reaches the panel as a small list; the ad life settings travel both ways ----
    const seenTok = Object.keys(store.db.ads)[0];
    store.markSeen([seenTok], Date.now() + 6 * 3600000);
    const seenAt = store.db.ads[seenTok].lastSeenAt;
    store.changes.ads.delete(seenTok);
    await cloud.sync();
    assert.equal((await api('/api/ads')).ads.find((x) => x.token === seenTok).lastSeenAt, seenAt, 'last seen reached the panel');
    const nUser = userSearches((await api('/api/ads')).searches).length;
    const lf = await api('/api/life', { method: 'POST', body: { activeDays: 5, oldDays: 12 } });
    assert.deepEqual(lf.life, { activeDays: 5, oldDays: 12 });
    const lifeOnPanel = async () => ((await api('/api/ads')).searches.find((s) => s.criteria && s.criteria.life) || { criteria: {} }).criteria.life;
    assert.deepEqual(await lifeOnPanel(), { activeDays: 5, oldDays: 12 }, 'shown at once on the panel');
    await cloud.sync();
    assert.deepEqual(store.life(), { activeDays: 5, oldDays: 12 }, 'the bot took it');
    assert.equal(userSearches((await api('/api/ads')).searches).length, nUser, 'a hidden entry, not a search');
    store.setLife({ activeDays: 3, oldDays: 9 });
    await cloud.sync();
    assert.deepEqual(await lifeOnPanel(), { activeDays: 3, oldDays: 9 }, 'and the other way');

    // ---- update from inside the panel (update.php) ----
    const upd = async (fields, withCookie = true) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      const r = await fetch(`${BASE}update.php`, { method: 'POST', headers: withCookie ? { cookie } : {}, body: fd });
      const text = await r.text();
      let body = {};
      try { body = JSON.parse(text); } catch (_) { body = { raw: text.slice(0, 600) }; }
      return { status: r.status, body };
    };
    assert.equal((await fetch(`${BASE}update.php?action=info`)).status, 401, 'update needs sign-in');
    const info = await (await fetch(`${BASE}update.php?action=info`, { headers: { cookie } })).json();
    assert.equal(info.version.app, 'radyab');
    assert.equal(info.zip, true);
    // A newer package: changed version.json and app.css, plus things that must never be installed.
    const pkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-upd-'));
    fs.cpSync(path.join(ROOT, 'dist', 'radyab-host'), pkgDir, { recursive: true });
    fs.rmSync(path.join(pkgDir, 'data'), { recursive: true, force: true });
    fs.writeFileSync(path.join(pkgDir, 'version.json'), JSON.stringify({ app: 'radyab', version: '9.9.9-test', builtAt: Date.now() }));
    fs.appendFileSync(path.join(pkgDir, 'app.css'), '\n/* update-test-marker */\n');
    fs.writeFileSync(path.join(pkgDir, 'config.php'), '<?php // must not replace the real one');
    fs.writeFileSync(path.join(pkgDir, 'new-file.js'), '// added by the update');
    // json and the update code are installed only with a passed preflight that names their content (tools/preflight-host.js)
    {
      const walkDir = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkDir(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name)).split(path.sep).join('/')]));
      const files = {};
      for (const rel of walkDir(pkgDir)) if (rel !== 'preflight.json') files[rel] = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(pkgDir, rel))).digest('hex');
      fs.writeFileSync(path.join(pkgDir, 'preflight.json'), JSON.stringify({ ok: true, files }));
    }
    const zipOf = (dir, name) => {
      const out = path.join(os.tmpdir(), `${name}-${Date.now()}.zip`);
      const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : null;
      if (tar) execFileSync(tar, ['-a', '-c', '-f', out, '-C', dir, ...fs.readdirSync(dir)]);
      else execFileSync('zip', ['-qr', out, ...fs.readdirSync(dir)], { cwd: dir });
      return new Blob([fs.readFileSync(out)], { type: 'application/zip' });
    };
    const configBefore = fs.readFileSync(path.join(site, 'config.php'), 'utf8');
    const cssBefore = fs.readFileSync(path.join(site, 'app.css'), 'utf8');
    assert.equal((await upd({ action: 'apply', pkg: zipOf(pkgDir, 'u1') })).status, 403, 'needs the form token');
    let u = await upd({ action: 'apply', token: info.token, pkg: zipOf(pkgDir, 'u1') });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.ok(u.body.applied > 20);
    assert.match(fs.readFileSync(path.join(site, 'app.css'), 'utf8'), /update-test-marker/, 'new files installed');
    assert.equal(fs.readFileSync(path.join(site, 'config.php'), 'utf8'), configBefore, 'config.php untouched');
    assert.ok(fs.existsSync(path.join(site, 'data', 'radyab.sqlite')), 'data untouched');
    assert.equal((await (await fetch(`${BASE}update.php?action=info`, { headers: { cookie } })).json()).version.version, '9.9.9-test');
    assert.equal((await fetch(`${BASE}api/state`, { headers: { cookie } })).status, 200, 'panel still works after the update');
    // Not a Radyab package: refused, nothing changed.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-other-'));
    fs.writeFileSync(path.join(other, 'index.html'), 'x');
    u = await upd({ action: 'apply', token: info.token, pkg: zipOf(other, 'u2') });
    assert.equal(u.status, 422);
    assert.match(JSON.stringify(u.body.errors), /ردیاب نیست/);
    // Roll back: the old files return, the added file goes.
    const backups = (await (await fetch(`${BASE}update.php?action=info`, { headers: { cookie } })).json()).backups;
    u = await upd({ action: 'rollback', token: info.token, backup: backups[0].id });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal(fs.readFileSync(path.join(site, 'app.css'), 'utf8'), cssBefore, 'rolled back');
    assert.ok(!fs.existsSync(path.join(site, 'new-file.js')), 'file added by the update removed');
    assert.notEqual((await (await fetch(`${BASE}update.php?action=info`, { headers: { cookie } })).json()).version.version, '9.9.9-test');

    // ---- «پیگیری لید»: machine intake with a key, merging, writing at once, SMS, import twice ----
    {
      const LPx = require('../src/leadparse');
      const Xx = require('../src/xlsx');
      const intake = (body, k) => fetch(`${BASE}api/lead-intake`, { method: 'POST', headers: k ? { 'x-intake-key': k } : {}, body: JSON.stringify(body) });
      assert.equal((await intake({ phone: '09990001111' })).status, 404, 'no intake key yet: the door is not there');
      const k1 = await api('/api/leads/keys', { method: 'POST', body: { name: 'اینستاگرام کارگزین' } });
      assert.match(k1.key, /^li_[a-f0-9]{40}$/);
      assert.equal((await intake({ phone: '09990001111' }, 'li_wrong')).status, 401);
      assert.equal((await intake({ phone: '123' }, k1.key)).status, 400, 'not a mobile number');
      const before = Date.now();
      const r1 = await (await intake({ phone: '+989990001111', full_name: 'سارا', username: 'sara_x', comment: 'مشتری دنبال پژو ۲۰۷ با بودجه ۲ میلیارد است.', external_id: 'm-1', contact_id: 'c-1' }, k1.key)).json();
      assert.equal(r1.created, true);
      let all = (await api('/api/leads')).leads;
      let one = all.find((l) => l.id === r1.leadId);
      assert.equal(one.source, 'اینستاگرام کارگزین', 'the source name of the key is on its leads');
      assert.equal(one.phone, '09990001111');
      assert.equal(one.instagram, 'sara_x');
      assert.equal(one.parsed, false, 'the panel reads the text (one copy of the reader, in JS)');
      assert.ok(one.createdAt >= before - 2000 && one.createdAt <= Date.now() + 2000, 'the clock of the host');
      // the same person writes again: no new lead; a note, and «فوری · دوباره پیام داد»
      const r2 = await (await intake({ phone: '09990001111', comment: 'سلام، بودجه‌ام ۲.۵ شد', contact_id: 'c-1' }, k1.key)).json();
      assert.equal(r2.created, false);
      assert.equal(r2.leadId, r1.leadId);
      await intake({ phone: '09990001111', comment: 'سلام، بودجه‌ام ۲.۵ شد' }, k1.key); // the same message again (a retry)
      all = (await api('/api/leads')).leads;
      assert.equal(all.length, 1);
      one = all[0];
      assert.equal(one.notes.length, 2, 'the second message once, the retry not again');
      assert.match(one.notes[1].text, /^دوباره پیام داد: /);
      assert.equal(one.urgent, true);
      assert.equal(one.urgentWhy, 'دوباره پیام داد');
      const keys = (await api('/api/leads/settings')).keys;
      assert.equal(keys[0].count, 3);
      assert.ok(!('hash' in keys[0]), 'the key itself never comes back');
      // the bot's key opens no lead: it only reads match-feed and writes matches (no name, no phone)
      const viaBot = await fetch(`${BASE}api/leads`, { headers: { 'x-radyab-key': key } });
      assert.equal(viaBot.status, 401, 'the bot key does not list leads');
      assert.equal((await fetch(`${BASE}api/leads`, { method: 'POST', headers: { 'x-radyab-key': key }, body: '{}' })).status, 401);
      assert.equal((await fetch(`${BASE}api/leads/match-feed`, { headers: { 'x-radyab-key': key } })).status, 200, 'match-feed works with the key');
      // two people at once: the second patch goes onto the newest copy; both notes stay
      const v = one.version;
      await api(`/api/leads/${one.id}`, { method: 'POST', body: { version: v, patch: { set: { stage: 'needs' }, notes: [{ id: 'a1', kind: 'call', text: 'صحبت شد' }] } } });
      const st2 = await api(`/api/leads/${one.id}`, { method: 'POST', body: { version: v, patch: { set: { urgent: false }, unset: ['urgentWhy'], notes: [{ id: 'b1', kind: 'call', text: 'جواب نداد (بار ۱)', na: true }, { id: 'a1', kind: 'call', text: 'تکرار' }] } } });
      assert.equal(st2.stale, true);
      assert.deepEqual(st2.lead.notes.map((n) => n.id).slice(-2), ['a1', 'b1'], 'joined by id, nothing lost or doubled');
      assert.equal(st2.lead.stage, 'feasibility', 'the change of the first person stays');
      assert.equal(st2.lead.urgent, false);
      assert.ok(st2.lead.notes.every((n) => n.t <= Date.now() + 1000), 'note times are those of the host');
      // «جواب نداد» try 2: one SMS attempt (here without an sms.ir key: a note says why), never twice
      const smsPatch = { patch: { notes: [{ id: 'c1', kind: 'call', text: 'جواب نداد (بار ۲)', na: true }], sms: { attempt: 2 } } };
      let s = await api(`/api/leads/${one.id}`, { method: 'POST', body: smsPatch });
      assert.equal(s.lead.notes.filter((n) => n.kind === 'sms').length, 1);
      assert.match(s.lead.notes.find((n) => n.kind === 'sms').text, /نرفت — کلید sms\.ir تنظیم نشده/);
      assert.ok(s.lead.smsSent['2']);
      s = await api(`/api/leads/${one.id}`, { method: 'POST', body: { patch: { sms: { attempt: 2 } } } });
      assert.equal(s.lead.notes.filter((n) => n.kind === 'sms').length, 1, 'once per try');
      // SMS settings: free text or a pattern id
      const sset = await api('/api/leads/settings', { method: 'POST', body: { templateId: '۱۲۳۴۵', text: 'سلام {name}', dailyCap: 5 } });
      assert.equal(sset.sms.templateId, 12345);
      assert.equal(sset.sms.dailyCap, 5);
      // by hand: a number that is already there is refused, with the lead it belongs to
      const dup = await fetch(`${BASE}api/leads`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ set: { name: 'دیگری', phone: '0999 000 1111' } }) });
      assert.equal(dup.status, 409);
      assert.equal((await dup.json()).dup.id, one.id);
      const made = await api('/api/leads', { method: 'POST', body: { set: { name: 'دستی', phone: '09990002222', type: 'seller' } } });
      assert.equal(made.lead.source, 'دستی');
      await api(`/api/leads/${made.lead.id}`, { method: 'DELETE' });
      // a lead with a payment is never hard-deleted (it would change closed months); a plain one still is
      const paid = await api('/api/leads', { method: 'POST', body: { set: { name: 'پرداخت‌دار', phone: '09990009991', type: 'buyer' } } });
      await api(`/api/leads/${paid.lead.id}/pay`, { method: 'POST', body: { kind: 'prepay', amount: 1000000, method: 'cash', date: '1405/09/16' } });
      const refused = await fetch(`${BASE}api/leads/${paid.lead.id}`, { method: 'DELETE', headers: { cookie } });
      assert.equal(refused.status, 409, 'paid lead: delete refused');
      assert.ok((await api('/api/leads')).leads.some((l) => l.id === paid.lead.id), 'the paid lead is still there');

      // the sample export, twice: the second time adds nothing
      const xrows = Xx.rowsToObjects(await Xx.readXlsx(fs.readFileSync(path.join(__dirname, 'fixtures', 'contacts_report.sample.xlsx'))));
      const body = { file: 'contacts_report.sample.xlsx', rows: xrows.map((r) => LPx.importRow(r, 'اینستاگرام کارگزین')) };
      const imp1 = await api('/api/leads/import', { method: 'POST', body });
      assert.equal(imp1.created, 67);
      assert.equal(imp1.merged, 3, 'three numbers wrote twice: merged into their lead');
      assert.equal(imp1.uncalled, 66, 'one summary for the file (the partner is not counted)');
      const imp2 = await api('/api/leads/import', { method: 'POST', body });
      assert.deepEqual([imp2.created, imp2.merged, imp2.same], [0, 0, 70], 'the same file again adds nothing');
      all = (await api('/api/leads')).leads;
      assert.equal(all.length, 69); // 68 + the paid lead that cannot be deleted
      const first = all.find((l) => (l.extIds || []).includes(`id:${xrows[0].id}`));
      assert.equal(first.createdAt, Xx.excelTime(xrows[0].created_at), 'created_at of the file is the time of the lead');
      assert.equal(first.imported, true, 'imported: no «۴ ساعت بی‌تماس» alert of its own');
      assert.equal(first.parsed, true);
      assert.equal(first.want.priceMax, 3.5e9);
      const twice = all.filter((l) => l.imported && l.notes.filter((n) => n.kind === 'info').length === 2);
      assert.equal(twice.length, 3);
      assert.ok(twice.every((l) => l.urgent && l.urgentWhy === 'دوباره پیام داد'));
      assert.equal(all.filter((l) => l.type === 'partner').length, 1);
      assert.equal(all.filter((l) => l.type === 'trade').length, 3);
      // backups carry the leads
      const bk = await api('/api/backups', { method: 'POST' });
      assert.ok(bk.name);
    }

    // ---- «پیگیری لید» phase 2: the bot sends matched ads; a new good ad makes a buyer «فوری»; 4 working hours ----
    {
      const L2 = require('../src/leads');
      const all0 = (await api('/api/leads')).leads;
      const buyer = all0.find((l) => l.type === 'buyer' && l.want && l.want.priceMax && !l.urgent && l.stage === 'new');
      await api(`/api/leads/${buyer.id}`, { method: 'POST', body: { patch: { set: { urgent: false }, unset: ['urgentWhy'] } } });
      const send = (matches) => fetch(`${BASE}api/leads/matches`, { method: 'POST', headers: { 'x-radyab-key': key }, body: JSON.stringify({ at: Date.now(), matches }) });
      assert.equal((await fetch(`${BASE}api/leads/matches`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ matches: {} }) })).status, 403, 'the bot only');
      const t0 = Date.now();
      let m = await (await send({ [buyer.id]: { tokens: ['adOld1', 'adOld2'], good: [{ t: 'adOld1', f: t0 - 86400000 }] } })).json();
      assert.equal(m.urgent, 0, 'the first round only notes what is there');
      let b = (await api('/api/leads')).leads.find((l) => l.id === buyer.id);
      assert.equal(b.urgent, false);
      assert.deepEqual(b.matches.tokens, ['adOld1', 'adOld2'], 'the matches come with the lead, in their own field');
      const v = b.version;
      await new Promise((r) => setTimeout(r, 20));
      m = await (await send({ [buyer.id]: { tokens: ['adNew1', 'adNew2', 'adOld1'], good: [{ t: 'adOld1', f: t0 - 86400000 }, { t: 'adNew1', f: Date.now() }, { t: 'adNew2', f: Date.now() }] } })).json();
      assert.equal(m.urgent, 1);
      b = (await api('/api/leads')).leads.find((l) => l.id === buyer.id);
      assert.equal(b.urgent, true);
      assert.equal(b.urgentWhy, '۲ آگهی تازه جور شد');
      assert.equal(b.version, v + 1, 'one change of the lead, through its version');
      m = await (await send({ [buyer.id]: { tokens: ['adNew1', 'adNew2'], good: [{ t: 'adNew1', f: Date.now() }, { t: 'adNew2', f: Date.now() }] } })).json();
      assert.equal(m.urgent, 0, 'the same ads do not make it «فوری» again');
      // the real bot round (src/leadbot.js) against this host: reads the leads, sends the matches
      // what the bot reads: only the fields needed to match — never a name, phone or Instagram
      assert.equal((await fetch(`${BASE}api/leads/match-feed`, { headers: { cookie } })).status, 403, 'the bot only');
      const feed = await (await fetch(`${BASE}api/leads/match-feed`, { headers: { 'x-radyab-key': key } })).json();
      assert.ok(feed.leads.length >= 1);
      const raw = JSON.stringify(feed);
      for (const l of (await api('/api/leads')).leads) {
        for (const v of [l.name, l.phone, l.instagram, l.request].filter((x) => x && String(x).length > 2)) assert.ok(!raw.includes(String(v)), `the feed has no «${v}»`);
      }
      for (const l of feed.leads) {
        assert.deepEqual(Object.keys(l).sort(), ['id', 'paid', 'stage', 'type', 'want'], 'id, type, the wanted car, the stage and a paid flag — no name, phone or amount');
        assert.ok(['buyer', 'trade'].includes(l.type), 'only buyers and trades');
        for (const k of Object.keys(l.want)) assert.ok(['models', 'exclude', 'priceMin', 'priceMax', 'yearMin', 'yearMax', 'kmMax', 'gearbox', 'colors', 'body', 'noBody', 'origin', 'noChinese', 'bodyCond', 'visitCity', 'cash'].includes(k), k);
      }
      const { leadMatchTick } = require('../src/leadbot');
      // the Chinese makes of «تنظیمات ← پیگیری لید» reach the bot's feed; null = the default list
      const M2 = require('../src/leadmatch');
      let cs = await api('/api/leads/settings', { method: 'POST', body: { chinese: M2.CHINESE_MAKES.filter((x) => x !== 'جک').concat(['کاپرا']) } });
      assert.ok(cs.chinese.includes('کاپرا') && !cs.chinese.includes('جک'));
      let fd = await (await fetch(`${BASE}api/leads/match-feed`, { headers: { 'x-radyab-key': key } })).json();
      assert.deepEqual(fd.chinese, cs.chinese);
      const tick = await leadMatchTick({ cloud, store });
      assert.ok(tick.sent >= 1, JSON.stringify(tick));
      assert.ok(M2.chineseMakes().includes('کاپرا'), 'the bot matched with the list of the panel');
      cs = await api('/api/leads/settings', { method: 'POST', body: { chinese: null } });
      assert.equal(cs.chinese, null);
      fd = await (await fetch(`${BASE}api/leads/match-feed`, { headers: { 'x-radyab-key': key } })).json();
      assert.equal(fd.chinese, null);
      await leadMatchTick({ cloud, store });
      assert.ok(!M2.chineseMakes().includes('کاپرا'), 'back to the default list');

      // after a full round of the bot (sync, matching, a backup), no lead's number or name is on the PC's disk
      await cloud.sync();
      store.backupNow(true);
      store.flush();
      const zlib = require('node:zlib');
      const files = [];
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(f); } };
      walk(dataDir);
      const disk = files.map((f) => { const b = fs.readFileSync(f); try { return f.endsWith('.gz') ? zlib.gunzipSync(b).toString('utf8') : b.toString('utf8'); } catch (_) { return b.toString('utf8'); } }).join('\n');
      const everyLead = (await api('/api/leads')).leads;
      assert.ok(everyLead.length > 60);
      for (const l of everyLead) {
        const k = L2.phoneKey(l.phone);
        if (k) for (const form of [k, k.slice(1), `+98${k.slice(1)}`]) assert.ok(!disk.includes(form), `no lead number on the PC (${form})`);
        if (l.name && l.name.length > 3) assert.ok(!disk.includes(l.name), `no lead name on the PC (${l.name})`);
      }
      assert.ok(!fs.existsSync(path.join(dataDir, 'leads.json')));

      // «۴ ساعت کاری بی‌تماس»: a lead that came in two days ago and was never called gets one alert;
      // an imported one (its file had one summary) does not
      const k2 = (await api('/api/leads/keys', { method: 'POST', body: { name: 'تست' } })).key;
      const old = Date.now() - 50 * 3600000;
      const r4 = await (await fetch(`${BASE}api/lead-intake`, { method: 'POST', headers: { 'x-intake-key': k2 }, body: JSON.stringify({ phone: '09990003333', comment: 'دنبال دنا با بودجه ۲ میلیارد', created_at: old }) })).json();
      await api('/api/leads/import', { method: 'POST', body: { rows: [{ phone: '09990004444', request: 'پراید تا ۵۰۰ میلیون', createdAt: old, noteId: 'x:imp4h', extIds: ['id:imp4h'] }] } });
      const after = (await api('/api/leads')).leads;
      const a4 = after.find((l) => l.id === r4.leadId);
      assert.equal(a4.source, 'تست');
      assert.equal(a4.createdAt, old);
      assert.ok(L2.workMs(old, Date.now()) >= 4 * 3600000);
      assert.ok(a4.alertedAt, 'alerted once');
      assert.ok(!after.find((l) => L2.phoneKey(l.phone) === '09990004444').alertedAt, 'an imported lead is not alerted');
      const w = await api('/api/leads/settings', { method: 'POST', body: { work: { days: [6, 0, 1, 2, 3], from: 8, to: 18 } } });
      assert.deepEqual(w.work, { days: [6, 0, 1, 2, 3], from: 8, to: 18 });
    }

    // ---- price change wording: the host's PHP says the same as the panel and the phone message (src/deals.js) ----
    {
      const D3 = require('../src/deals');
      for (const [a, b] of [[1.94e9, 1.86e9], [1.94e9, 1.9303e9], [1e9, 1.1e9], [850e6, 800e6], [2.5e9, 0.95e9], [1.9e9, 1.9e9]]) {
        const out = execFileSync(php, ['-r', "define('RADYAB', true); require $argv[1]; echo json_encode(price_change((float) $argv[2], (float) $argv[3]), JSON_UNESCAPED_UNICODE);", path.join(ROOT, 'host', 'lib', 'notify.php'), String(a), String(b)]).toString();
        const js = D3.priceChange(a, b);
        assert.equal(out === 'null' ? null : JSON.parse(out).text, js ? js.text : null, `price change ${a} → ${b}: PHP = JS`);
      }
    }

    // ---- a confirmed prepayment makes an active case by itself (once), the lead stays open and in the case; undo gives it back ----
    {
      const mk = await api('/api/leads', { method: 'POST', body: { set: { name: 'خریدار خودکار', phone: '09130005555', request: 'پژو ۲۰۶' } } });
      const lid = mk.lead.id;
      const p1 = await api(`/api/leads/${lid}/pay`, { method: 'POST', body: { kind: 'prepay', amount: 10000000 } });
      const pid = p1.lead.payments.slice(-1)[0].id;
      const conf = await api(`/api/leads/${lid}/pay/${pid}`, { method: 'POST', body: { action: 'confirm' } });
      assert.equal(conf.lead.inCase, true, 'the lead is in a case');
      assert.notEqual(conf.lead.stage, 'handed', 'the lead is not closed');
      let cs = (await api('/api/cases')).cases.filter((c) => c.leadId === lid);
      assert.equal(cs.length, 1, 'one case');
      const again = await api(`/api/leads/${lid}/handoff`, { method: 'POST', body: {} });
      assert.equal(again.case.id, cs[0].id, 'the manual button returns the same case');
      assert.equal((await api('/api/cases')).cases.filter((c) => c.leadId === lid).length, 1, 'never a second case');
      const un = await api(`/api/cases/${cs[0].id}/undo`, { method: 'POST', body: {} });
      assert.equal(un.lead.inCase, undefined, 'the lead is back in the follow-up');
      assert.equal((await api('/api/cases')).cases.filter((c) => c.leadId === lid).length, 0, 'the case is soft-closed');
      const pend = (await api('/api/cases/pending-leads')).leads.map((x) => x.id);
      assert.ok(pend.includes(lid), 'a paid lead without a case is in the waiting list');
      const bulk = await api('/api/cases/handoff-bulk', { method: 'POST', body: { ids: [lid] } });
      assert.equal(bulk.made, 0, "reopening is not a new case");
      cs = (await api('/api/cases')).cases.filter((c) => c.leadId === lid);
      assert.equal(cs.length, 1, 'handed again: the same case comes back');
      // the case ledger: off by default; the owner starts it; the lead's prepayment is only offered (pending), once
      const cid = cs[0].id;
      assert.equal((await api(`/api/cases/${cid}/money`)).ledgerOn, false);
      const bad = await fetch(`${BASE}api/cases/${cid}/ledger`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ kind: 'service_deposit_in', amount: 1000 }) });
      assert.equal(bad.status, 400, 'no entries while the ledger is off');
      const pv = await api(`/api/cases/${cid}/ledger-start`, { method: 'POST', body: { preview: true } });
      assert.equal(pv.ledgerOn, false, 'a preview turns nothing on');
      assert.equal(pv.offer.length, 1);
      assert.equal((await api(`/api/cases/${cid}/money`)).ledgerOn, false);
      const none = await api(`/api/cases/${cid}/ledger-start`, { method: 'POST', body: {} });
      assert.equal(none.offered, 0, 'nothing is imported without a click');
      const st1 = await api(`/api/cases/${cid}/ledger-start`, { method: 'POST', body: { sources: [pv.offer[0].source] } });
      assert.equal(st1.ledgerOn, true);
      assert.equal(st1.offered, 1);
      assert.equal(st1.summary.held, 0, 'offered rows hold nothing until confirmed');
      const st2 = await api(`/api/cases/${cid}/ledger-start`, { method: 'POST', body: { sources: [pv.offer[0].source] } });
      assert.equal(st2.offered, 0, 'the second start adds nothing');
      const conf2 = await api(`/api/cases/${cid}/ledger/${st2.entries[0].id}`, { method: 'POST', body: { action: 'confirm' } });
      assert.equal(conf2.summary.held, 10000000);
      // the track of an ad moves the case forward
      const trk = await api(`/api/cases/${cid}/ad`, { method: 'POST', body: { token: 'tok12345', step: 'visited' } });
      assert.equal(trk.ad.stageIdx, 1);
      assert.equal((await api(`/api/cases/${cid}`)).case.stage, 'visit');
      // ---- a test case: full ledger, but in no report, list or total ----
      const repBefore = JSON.stringify((await api('/api/finance/report?month=1405/09')).report || (await api('/api/finance/report?month=1405/09')));
      const leadsBefore = (await api('/api/leads')).leads.length;
      const tc = (await api('/api/cases/test', { method: 'POST', body: { name: 'آزمایش' } })).case;
      assert.equal(tc.isTest, true);
      assert.equal((await api('/api/leads')).leads.length, leadsBefore, 'the hidden test lead is in no lead list');
      await api(`/api/cases/${tc.id}/ledger-start`, { method: 'POST', body: {} });
      const dep = await api(`/api/cases/${tc.id}/ledger`, { method: 'POST', body: { kind: 'service_deposit_in', amount: 5000000, date: '1405/09/16' } });
      const rowId = dep.entries[0].id;
      await api(`/api/cases/${tc.id}/ledger/${rowId}`, { method: 'POST', body: { action: 'confirm' } });
      const kept = await fetch(`${BASE}api/cases/${tc.id}/service-kept`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ reason: 'سایر', note: 'آزمایش' }) });
      assert.equal(kept.status, 200, 'the test case uses the ledger like any case');
      assert.equal(JSON.stringify((await api('/api/finance/report?month=1405/09')).report || (await api('/api/finance/report?month=1405/09'))), repBefore, 'a test case changes no report');
      const tog = await fetch(`${BASE}api/cases/${tc.id}/test`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ isTest: false }) });
      assert.equal(tog.status, 400, 'the flag is frozen once a confirmed row exists');
      assert.equal((await api('/api/cases')).cases.find((c) => c.id === tc.id).isTest, true);
      assert.equal((await api(`/api/cases/${tc.id}/delete`, { method: 'POST', body: { reason: 'سایر', note: 'پایان آزمایش' } })).case.deletedAt > 0, true, 'a test case is only soft-deleted');
    }

    // ---- sign out ----
    await api('/api/session', { method: 'DELETE' });
    assert.equal((await fetch(`${BASE}api/state`, { headers: { cookie } })).status, 401);

    console.log('host e2e OK — setup, sign-in, upload, two-way follow-up, newer change wins, PHP = JS rules, phone search queue, run commands, daily check setting, messages, backups, delete all searches both ways + restore, last seen + ad life settings, update + rollback, leads: intake keys, merging, writing at once, lead SMS once, import twice, matched ads + new-ad urgency, 4 working hours alert');
  } finally {
    server.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
