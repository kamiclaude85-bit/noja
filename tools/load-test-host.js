#!/usr/bin/env node
/*
 * Concurrency check of the online panel (host/) on a throwaway copy: nothing here touches data/ or the live host.
 *   node tools/load-test-host.js <work-dir> [seconds=60] [ads=9157]
 * Builds <work-dir>/doc from host/ (+ a SQLite file of ~40 MB+), starts 6 PHP built-in servers on that one file
 * (the built-in server is single-threaded: six processes are six real concurrent writers/readers), then runs
 * 5 simulated panel users (ads page, save a lead, dashboard, delta poll) while one bot syncs 150 ads per request.
 * Reports p95 per kind, «database is locked» count and the peak memory of the PHP processes.
 */
'use strict';

require('../tests/csrf-fetch');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const PHP = process.env.PHP || 'C:/xampp/php/php.exe';
const ROOT = path.join(__dirname, '..');
const WORK = path.resolve(process.argv[2] || path.join(ROOT, 'runtime', 'loadtest'));
const SECONDS = Number(process.argv[3]) || 60;
const ADS = Number(process.argv[4]) || 9157;
const DOC = path.join(WORK, 'doc');
const BASE_PORT = 8141;
const BOT_KEY = 'rk_loadtest_' + 'x'.repeat(24);
const PASS = 'loadtest-pass-1';

function prepare() {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(path.join(DOC, 'data'), { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'host'))) {
    const p = path.join(ROOT, 'host', f);
    if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(DOC, f));
  }
  fs.cpSync(path.join(ROOT, 'host', 'lib'), path.join(DOC, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(DOC, 'config.php'), `<?php
const RADYAB_DB_DRIVER = 'sqlite';
const RADYAB_DB_HOST = 'localhost';
const RADYAB_DB_NAME = '';
const RADYAB_DB_USER = '';
const RADYAB_DB_PASS = '';
const RADYAB_DB_SQLITE = __DIR__ . '/data/radyab.sqlite';
const RADYAB_BOT_KEY = '${BOT_KEY}';
`);
  fs.writeFileSync(path.join(DOC, 'seed.php'), `<?php
define('RADYAB', true);
require __DIR__ . '/lib/boot.php';
foreach (['crm','notify','store','leads','leadpay','jalali','leadvisit','finance','sellmatch','contacts','push','alerts'] as $l) require __DIR__ . "/lib/$l.php";
radyab_config();
$pdo = db();
radyab_schema($pdo, 'sqlite'); st_table();
kv_set('auth', ['user' => 'admin', 'hash' => password_hash('${PASS}', PASSWORD_DEFAULT)]);
$N = ${ADS};
$words = ['خودرو','پژو','پارس','سمند','دنا','تیبا','ساینا','کم‌کارکرد','بدون رنگ','صفر','فول','اتاق','سالم','معاوضه','نقد','اقساط'];
$pdo->beginTransaction();
$ins = $pdo->prepare('INSERT INTO radyab_ads (token, rec, seq, crm_seq) VALUES (?, ?, ?, 0)');
$tokens = [];
for ($i = 1; $i <= $N; $i++) {
    $t = 'T' . str_pad(base_convert((string) $i, 10, 36), 8, '0', STR_PAD_LEFT);
    $tokens[] = $t;
    $desc = '';
    for ($k = 0; $k < 170; $k++) $desc .= $words[($i * 7 + $k * 13) % count($words)] . ' ';
    $imgs = [];
    for ($k = 0; $k < 22; $k++) $imgs[] = 'https://example.invalid/img/' . $t . '/' . $k . '.jpg?width=1280&token=' . md5($t . $k);
    $rec = ['post' => ['token' => $t, 'title' => 'پژو ' . $i, 'description' => $desc, 'price' => 300000000 + $i * 1000, 'year' => 1380 + $i % 25, 'mileage' => $i * 3 % 300000, 'images' => $imgs, 'city' => 'تهران', 'options' => $words, 'seller' => 'شخصی'],
        'crm' => null, 'removed' => null, 'firstSeenAt' => 1700000000000 + $i * 1000, 'lastReadAt' => 1700000000000 + $i * 2000, 'lastSeenAt' => 1700000000000 + $i * 2000,
        'priceHistory' => [['t' => 1700000000000, 'price' => 300000000 + $i * 1000]]];
    $ins->execute([$t, jenc($rec), $i]);
}
$pdo->commit();
kv_set('seq', $N);
kv_set('searches_tok_v', 1);
$s = [];
foreach ([0, 1, 2] as $j) $s['s' . $j] = ['criteria' => ['query' => 'پژو ' . $j], 'lastRunAt' => 1700000000000, 'createdAt' => 1700000000000, 'tokens' => array_slice($tokens, $j * 3000, 3000)];
searches_put($s);
for ($i = 0; $i < 1500; $i++) lead_insert(['id' => lead_new_id(), 'name' => 'لید ' . $i, 'phone' => '0912' . str_pad((string) $i, 7, '0', STR_PAD_LEFT), 'type' => 'buyer', 'stage' => 'new', 'createdAt' => now_ms() - $i * 60000, 'notes' => []]);
$pdo->exec('PRAGMA wal_checkpoint(TRUNCATE)');
echo "seeded $N ads\\n";
`);
  const out = execFileSync(PHP, [path.join(DOC, 'seed.php')], { cwd: DOC, maxBuffer: 1 << 26 }).toString();
  const mb = fs.statSync(path.join(DOC, 'data', 'radyab.sqlite')).size / 1048576;
  console.log(out.trim(), `| sqlite ${mb.toFixed(1)} MB`);
  return mb;
}

const lat = {}; // kind -> [ms]
let locked = 0, errors = 0, requests = 0;
function note(kind, ms, status, text) {
  (lat[kind] = lat[kind] || []).push(ms);
  requests++;
  if (/database is locked|SQLITE_BUSY|SQLSTATE/i.test(text || '')) locked++;
  if (status >= 400 && !(kind === 'lead' && status === 400)) { errors++; if (errors <= 5) console.log('  ! ' + kind + ' ' + status + ' ' + String(text).slice(0, 160)); }
}
async function call(kind, port, method, url, opts = {}) {
  const t0 = performance.now();
  let status = 0, text = '';
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/${url}`, { method, headers: { 'content-type': 'application/json', ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
    status = r.status;
    text = await r.text();
    opts.res = r;
  } catch (e) { status = 599; text = String(e); }
  note(kind, performance.now() - t0, status, text);
  try { return JSON.parse(text); } catch (_) { return null; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };

async function login(port) {
  const r = await fetch(`http://127.0.0.1:${port}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'admin', pass: PASS }) });
  const cookie = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
  if (!r.ok) throw new Error('login failed ' + r.status + ' ' + (await r.text()));
  return cookie;
}

async function panelUser(n, port, until) {
  const cookie = await login(port);
  const headers = { cookie };
  let version = ADS, k = 0;
  while (Date.now() < until) {
    const roll = Math.random();
    if (roll < 0.4) { // the ads page: the first page, sometimes the next one
      const r = await call('ads-page', port, 'GET', 'ads?scope=live&limit=300', { headers });
      if (r && r.next && Math.random() < 0.5) await call('ads-page', port, 'GET', `ads?scope=live&limit=300&after=${encodeURIComponent(r.next)}`, { headers });
    } else if (roll < 0.65) {
      await call('lead', port, 'POST', 'leads', { headers, body: { name: `کاربر ${n}-${k}`, phone: `0935${String(n).padStart(2, '0')}${String(k++).padStart(5, '0')}`, source: 'loadtest' } });
    } else if (roll < 0.85) {
      await call('dashboard', port, 'GET', 'dashboard/manager', { headers });
    } else {
      await call('poll', port, 'GET', `ads?scope=live&since=${version}&limit=300`, { headers });
      await call('state', port, 'GET', 'state', { headers });
    }
    await sleep(150 + Math.random() * 450);
  }
}

async function bot(port, until) {
  const headers = { 'x-radyab-key': BOT_KEY };
  let since = 0, round = 0;
  while (Date.now() < until) {
    // one big sync: ADS/2 ads, 150 per request, the first request also carries the searches' state
    for (let i = 0; i < Math.floor(ADS / 2) && Date.now() < until; i += 150) {
      const ads = [];
      for (let j = i; j < Math.min(i + 150, ADS); j++) {
        const t = 'T' + (j + 1).toString(36).padStart(8, '0');
        ads.push({ token: t, lastSeenAt: Date.now(), lastReadAt: Date.now(), post: { token: t, title: 'پژو ' + j + ' r' + round, description: 'x'.repeat(2500), price: 300000000 + j * 1000 + round, images: Array.from({ length: 12 }, (_, k) => 'https://example.invalid/' + t + '/' + k + '.jpg') } });
      }
      const r = await call('bot-sync', port, 'POST', 'bot/sync', { headers, body: { state: { loggedIn: true, today: i }, ads, since } });
      if (r && r.cursor) since = r.cursor;
      await sleep(200);
    }
    round++;
    await sleep(1000);
  }
}

(async () => {
  const mb = prepare();
  const ports = Array.from({ length: 6 }, (_, i) => BASE_PORT + i);
  const procs = ports.map((p) => spawn(PHP, ['-S', `127.0.0.1:${p}`, '-t', DOC, path.join(DOC, 'dev-router.php')], { cwd: DOC, stdio: ['ignore', 'ignore', 'pipe'] }));
  let memLines = 0;
  for (const p of procs) p.stderr.on('data', (d) => { memLines += (String(d).match(/radyab memory/g) || []).length; });
  await sleep(1500);
  try {
    // the old way for a baseline: the whole set in one answer
    const cookie = await login(ports[0]);
    const t0 = performance.now();
    const whole = await fetch(`http://127.0.0.1:${ports[0]}/api/ads?scope=live`, { headers: { cookie, 'accept-encoding': 'identity' } });
    const buf = { byteLength: Buffer.byteLength(await whole.text()) };
    console.log(`baseline whole /api/ads (HTTP ${whole.status}): ${(performance.now() - t0).toFixed(0)} ms, ${(buf.byteLength / 1048576).toFixed(1)} MB (this PC; no gzip)`);

    const until = Date.now() + SECONDS * 1000;
    console.log(`running ${SECONDS}s: 5 panel users + 1 bot on ${mb.toFixed(0)} MB…`);
    await Promise.all([...ports.slice(0, 5).map((p, i) => panelUser(i, p, until)), bot(ports[5], until)]);

    let peak = 0;
    try {
      const ids = procs.map((p) => p.pid).join(',');
      const o = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${ids} | Measure-Object -Property PeakWorkingSet64 -Maximum).Maximum`]).toString().trim();
      peak = Number(o) / 1048576;
    } catch (_) { /* no powershell */ }
    console.log('\nkind          n     p50    p95    max  (ms)');
    for (const [k, a] of Object.entries(lat)) console.log(k.padEnd(12), String(a.length).padStart(5), pct(a, 0.5).toFixed(0).padStart(6), pct(a, 0.95).toFixed(0).padStart(6), Math.max(...a).toFixed(0).padStart(6));
    console.log(`requests ${requests}, errors ${errors}, «database is locked» ${locked}, php peak working set ${peak.toFixed(0)} MB, memory warnings (>64 MB) ${memLines}`);
  } finally {
    for (const p of procs) p.kill();
  }
})().catch((e) => { console.error(e); process.exit(1); });
