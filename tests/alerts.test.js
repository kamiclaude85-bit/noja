/*
 * Phase 6A, one focused test: per-expert alerts (de-dup, dry run, quiet hours, the daily cap) and the
 * Web Push encryption (a message encrypted by host/lib/push.php is decrypted the way a phone does it).
 * PHP only, made-up data, no network: a local sink plays the push service. Nothing is sent anywhere.
 *
 *   node tests/alerts.test.js        (needs PHP; set PHP_BIN if php is not on the PATH)
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8163;
let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}

const SINK = `<?php
$p = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$h = []; foreach (getallheaders() as $k => $v) $h[strtolower($k)] = $v;
file_put_contents(__DIR__ . '/last.json', json_encode(['path' => $p, 'headers' => $h, 'body' => base64_encode(file_get_contents('php://input'))]));
http_response_code($p === '/gone' ? 410 : ($p === '/down' ? 503 : 201));
`;

async function main() {
  const php = findPhp();
  if (!php) { console.log('alerts test skipped: PHP not found (set PHP_BIN)'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-alerts-'));
  const site = path.join(dir, 'site');
  fs.mkdirSync(path.join(site, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'host', 'lib'), path.join(site, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(site, 'config.php'), `<?php
const RADYAB_DB_DRIVER = 'sqlite';
const RADYAB_DB_HOST = 'localhost';
const RADYAB_DB_NAME = '';
const RADYAB_DB_USER = '';
const RADYAB_DB_PASS = '';
const RADYAB_DB_SQLITE = __DIR__ . '/data/radyab.sqlite';
const RADYAB_BOT_KEY = 'rk_test';
`);
  const sink = path.join(dir, 'sink');
  fs.mkdirSync(sink);
  fs.writeFileSync(path.join(sink, 'sink.php'), SINK);
  const server = spawn(php, ['-S', `127.0.0.1:${PORT}`, '-t', sink, path.join(sink, 'sink.php')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await (await fetch(`http://127.0.0.1:${PORT}/ok`, { method: 'POST', body: 'x' })).text(); break; } catch (_) { await sleep(100); } }
    fs.rmSync(path.join(sink, 'last.json'), { force: true });
    const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'alerts-check.php'), site, String(PORT), sink], { encoding: 'utf8', maxBuffer: 1 << 24 });
    const start = raw.indexOf('{"');
    assert.ok(start >= 0, 'the PHP check printed no result: ' + raw.slice(0, 600));
    assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
    const o = JSON.parse(raw.slice(start));

    // who is told
    ok(o.u1HasView, 'the expert may see leads, so may be alerted');
    eq(o.otherUser, 0, 'an alert goes to the assigned user only');

    // quiet hours 22:00 – 08:00: queue until 08:00
    eq(o.quiet, [true, true, true, false, false, false, true], 'quiet 22–08: 23:00, 03:00, 07:59 quiet; 08:00, 12:00, 21:59 not; 22:00 quiet');
    eq(o.quietDay, [false, true, true, false], 'a same-day window 1–5 (the end hour is open)');
    eq(o.quietOff, false, 'quiet hours switched off');

    // dry run first: it logs and stores nothing in the bell
    eq(o.dryDefault, true, 'dry run is ON by default');
    eq(o.firstRun, 0, 'the first run only marks the baseline');
    ok(o.baselineSet, 'baseline stored');
    eq(o.dryScan1, 2, 'dry run: the 2 new fits (not the ad seen before the engine started)');
    eq(o.dryScan2, 0, 'dry run: the same ads are not logged again');
    eq(o.dryBell, 0, 'dry run puts nothing in the bell');
    eq(o.dryLog, 2, 'dry run wrote what it would send');
    eq(o.dryKinds, ['ad_match', 'special'], 'an ordinary fit and a special offer (≥10% under the budget)');

    // live de-dup
    eq(o.liveScan1, 1, 'live: only the new ad (dry ones are not alerted again)');
    eq(o.liveScan2, 0, 'live: never the same ad + event twice');
    eq(o.liveBell, 1, 'the bell has it');
    eq([o.drop1, o.drop1again, o.drop2], [1, 0, 1], 'a price drop once per price; a lower price is a new event');
    eq([o.sold1, o.sold1again], [1, 0], 'sold once');
    eq(o.kinds, { ad_match: 1, price_drop: 2, sold: 1 }, 'the live alerts by kind');
    eq(o.prefOff, 0, 'an event the user switched off is not made ' + JSON.stringify(o.prefNew));
    eq(o.emitTwice, [true, false], 'the same alert key twice is one');

    // push: encrypt round-trip, VAPID, dead phones
    eq(o.pushCode, 201, 'the sink accepted the push');
    ok(o.roundTripEq, 'the phone decrypts exactly what the server encrypted');
    ok(o.notPlain, 'the body on the wire is not readable text');
    ok(o.vapidShape, 'the VAPID header has the JWT and the server key');
    ok(o.vapidSigOk, 'the VAPID signature verifies with the public key');
    eq(o.vapidAud, `http://127.0.0.1:${PORT}`, 'the JWT audience is the push service');
    ok(o.goneRemoved, 'a phone that answers 410 is removed, the others stay');

    // quiet hours hold the push, the end of them sends it; the bell is immediate
    ok(o.quietNow, 'the test window is quiet now');
    eq(o.heldState, 'held', 'a push in quiet hours is held');
    ok(o.heldNotSent, 'the bell has it at once');
    ok(o.heldNoPushYet, 'nothing was pushed in quiet hours');
    ok(o.released >= 1, 'after the quiet hours it is released');
    eq(o.heldAfter, 'sent', 'and delivered');
    ok(o.pushedAfterQuiet, 'the phone got it');

    // the daily cap
    eq(o.capStates, ['sent', 'cap', 'cap', 'cap'], `daily cap 2 (one already sent today): ${JSON.stringify(o.capStates)}`);

    // the queue
    ok(o.queued, 'a push that did not get through is queued');
    eq(o.queueRows, 1, 'one row in the queue');
    eq(o.stillQueued, 1, 'a retry that fails keeps it');
    eq(o.droppedAfter12h, 0, 'after 12 hours it is dropped');
    eq(o.queueSent, [1, 0, true], 'a queued message is sent when the route is back');

    // relay
    eq(o.relayDefault, '', 'no relay by default');
    eq(o.relayHttpRejected, '', 'only an https relay address is kept');
    console.log(`alerts test: ${checks} checks passed`);
  } finally {
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
