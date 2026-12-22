/** Cancelling a case that holds a deposit: blocked without the explicit choice, blocked for a non-owner, income only after the owner's confirmed choice. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const cands = [process.env.PHP_BIN, 'php', 'C:/xampp/php/php.exe', '/c/xampp/php/php.exe'].filter(Boolean);
let php = null;
for (const c of cands) { try { execFileSync(c, ['-v'], { stdio: 'ignore' }); php = c; break; } catch (_) { /* next */ } }
if (!php) { console.log('casecancel test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
function run(role) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-cc-'));
  try {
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
    const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'casecancel-check.php'), site, role], { encoding: 'utf8', maxBuffer: 1 << 24 });
    const start = raw.indexOf('{"');
    assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
    assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
    return JSON.parse(raw.slice(start));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const o = run('owner');
assert.equal(o.held, 5000000);
assert.equal(o.noChoice, 'blocked', 'no choice: the cancel is refused');
assert.equal(o.oldHeldChoice, 'blocked', 'the old «keep it held» value no longer cancels');
assert.equal(o.wrongAmount, 'blocked', 'the confirmed amount must match');
assert.equal(o.stillOpen, true); assert.equal(o.incomeAfterBlocked, 0, 'a blocked cancel records no income');
assert.equal(o.explicit, 'deleted'); assert.equal(o.incomeAfter, 5000000, 'income only after the explicit choice');
assert.equal(o.refundCancel, 'deleted'); assert.equal(o.refundIncome, 0, 'refund then cancel: no income'); assert.equal(o.refundStillLedger, true, 'a cancelled ledger case stays out of the lead payments');
assert.equal(o.keptCancel, 'deleted'); assert.equal(o.keptIncome, 10000000, 'kept then cancel: counted once'); assert.equal(o.keptStillLedger, true);
assert.equal(o.pendingCancel, 'blocked', 'a pending ledger row blocks the cancel');
assert.equal(o.notImportedCancel, 'blocked', 'a ledger started without importing the lead prepayment blocks the cancel');
assert.deepEqual([o.lostNoReason, o.lostBadReason, o.lostOtherNoNote, o.lostOk, o.lostOtherOk], ['blocked', 'blocked', 'blocked', 'ok', 'ok'], 'a new «lost» needs a listed reason (and a text for «سایر»)');
const m = run('manager');
assert.equal(m.explicit, 'blocked', 'a non-owner cannot turn the deposit into income');
assert.equal(m.stillOpen, true); assert.equal(m.incomeAfter, 0);
console.log('casecancel test: all checks passed');
