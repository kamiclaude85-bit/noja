/** SMS-first sign-in (host/lib/otp.php): mobile normalization, no enumeration, SMS login success/fail, password login without OTP. */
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
if (!php) { console.log('smslogin test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-sl-'));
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
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'smslogin-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));
  assert.deepEqual(o.norm, ['09121234567', '09121234567', '09121234567', '09121234567', '09121234567', null, null], 'mobile normalization');
  assert.deepEqual([o.offAvail, o.offSent], [false, [true, 0]], 'SMS off: same answer, nothing sent');
  assert.equal(o.onAvail, true);
  assert.deepEqual(o.sameAnswer[0], o.sameAnswer[1], 'identical answer for a known and an unknown number');
  assert.deepEqual(o.sentOnlyKnown, ['09120001234'], 'a message only for the real user');
  assert.deepEqual(o.cooldownBoth, [false, false], 'same 60 s limit for both');
  assert.equal(o.wrong, true, 'wrong code fails');
  assert.equal(o.success, 'boss', 'right code gives the user');
  assert.equal(o.reuse, true, 'a code works once');
  assert.equal(o.unknownVerify, true, 'unknown number fails');
  assert.equal(o.deadAfter3, true, 'three wrong tries kill the code');
  assert.equal(o.inactiveSent, 0, 'inactive user gets no SMS');
  assert.equal(o.ipCap, 20, 'per-address cap of 20 an hour');
  assert.equal(o.pwNoOtp, true, 'password login has no OTP step');
  console.log('smslogin test: all checks passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
