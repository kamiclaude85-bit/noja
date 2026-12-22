/** Stage 1: cron loads, the alerts rules (team off, own rows, hide keeps the key, digest, errors), model names. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const php = findPhp();
if (!php) { console.log('stage1 test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-s1-'));
try {
  const site = path.join(dir, 'site');
  fs.mkdirSync(path.join(site, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'host', 'lib'), path.join(site, 'lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'host', 'cron.php'), path.join(site, 'cron.php'));
  fs.writeFileSync(path.join(site, 'config.php'), `<?php
const RADYAB_DB_DRIVER = 'sqlite';
const RADYAB_DB_HOST = 'localhost';
const RADYAB_DB_NAME = '';
const RADYAB_DB_USER = '';
const RADYAB_DB_PASS = '';
const RADYAB_DB_SQLITE = __DIR__ . '/data/radyab.sqlite';
const RADYAB_BOT_KEY = 'rk_test';
`);
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'stage1-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));
  assert.equal(o.cronCode, 0, 'cron.php runs: ' + o.cronOut.slice(0, 300));
  assert.equal(o.cronErrors, 0, 'cron.php loads casework.php and casemoney.php (no «undefined function»)');
  assert.deepEqual(o.made, [true, true]);
  assert.equal(o.hideForeign, 0, 'nobody hides or reads another user\'s row');
  assert.equal(o.foreignUnread, 1);
  assert.equal(o.unreadAfterOwnRead, 0); assert.equal(o.unreadAgain, 1, 'a read one can be marked unread again');
  assert.equal(o.hideReadOwnOnly, 0, '«clear the read» touches only my own read rows');
  assert.equal(o.s2Rows, 1, 'the other user keeps his row');
  assert.equal(o.hideOwn, 1); assert.equal(o.listAfterHide, 0); assert.equal(o.listStillEmpty, 0);
  assert.equal(o.reEmit, true, 'a hidden alert never comes back (its once-only key stays)');
  assert.deepEqual(o.kindFilter, [1, 0, 0]);
  assert.ok(o.lateMade >= 2);
  assert.deepEqual(o.uncalled, [2, 0, 0], 'an uncalled lead: bell for its assignee only');
  assert.deepEqual(o.digest, [1, 1, 0], 'ONE daily digest row for the owner and the manager, updated by the second lead');
  assert.match(o.digestTitle, /۲ لید/);
  assert.equal(o.errAlerts, 1, 'a repeated error: one bell row for the owner, once a day');
  assert.equal(o.errPush, 0, 'never a push or an SMS');
  assert.equal(o.reqLine, '۲۰۶ قیمتش چنده؟', 'the Instagram wrapper and the field name are gone');
  assert.deepEqual(o.regex, ['a b c', 'err # x'], 'the regexes keep their backslashes');
  console.log('stage1 test: PHP checks passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- the bot side: a bare model gets its brand; the model label keeps its name ----
const L = require('../src/leadbot');
assert.equal(L.fullModelName('206'), 'پژو 206');
assert.equal(L.fullModelName('۲۰۶'), 'پژو 206', 'Persian digits too');
assert.equal(L.fullModelName('پژو 206'), 'پژو 206', 'a full name stays');
assert.equal(L.fullModelName('سمند'), 'سمند');
assert.equal(L.fullModelName('چیز ناشناخته'), 'چیز ناشناخته', 'unknown stays as it came');
assert.equal(L.autoCriteria({ label: '206', lo: 1, hi: 2 }, 'bama').query, 'پژو 206');
assert.equal(L.autoCriteria({ label: '206', lo: 1, hi: 2 }, 'hamrah').query, 'پژو 206');
assert.equal(L.autoCriteria({ label: '206', lo: 1, hi: 2 }, 'divar').query, '206', 'Divar takes the model as it is');
const CB = require('../src/casebot');
assert.equal(CB.searchOf({ models: [{ label: 'سمند (LX)' }], priceMax: 1e9 }).label, 'سمند', 'the bracket goes, the model stays');
const fs2 = require('node:fs');
assert.ok(!/replace\(\/s\*\(\.\*\)\$\//.test(fs2.readFileSync(path.join(ROOT, 'src', 'leadbot.js'), 'utf8')), 'leadbot keeps the backslashes of its regex');
console.log('stage1 test: bot checks passed');
