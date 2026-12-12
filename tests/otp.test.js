/**
 * SMS sign-in code (host/lib/otp.php): exactly 4 digits, hashed, 3 minutes, 3 wrong tries, 60 s resend, 5 an hour,
 * a failed send leaves no code, config bypass.   node tests/otp.test.js   (needs PHP; PHP_BIN if not on the PATH)
 */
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
if (!php) { console.log('otp test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-otp-'));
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
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'otp-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));

  assert.equal(o.genBad, 0, 'every code is exactly 4 digits');
  assert.ok(o.genZeroLead, 'zero-padded (a code may start with 0)');
  assert.ok(o.issued && o.hashed, 'a code is issued and only its HMAC is stored');
  assert.equal(o.ttl, 180000, 'valid for 3 minutes');
  assert.equal(o.okBefore, 'ok', 'accepted just before 3 minutes');
  assert.equal(o.expired, 'expired', 'dead just after 3 minutes');
  assert.equal(o.afterExpiry, 'none', 'an expired code is gone');
  assert.deepEqual([o.w1.status, o.w1.left, o.w2.status, o.w2.left, o.w3], ['bad', 2, 'bad', 1, 'locked'], 'three wrong tries kill the code');
  assert.equal(o.rightAfterLock, 'none', 'after the lock even the right code fails');
  assert.deepEqual([o.persian, o.once], ['ok', 'none'], 'Persian digits work, and a code works once');
  assert.deepEqual(o.cooldown, [true, 'cooldown', true], '60 s between sends');
  assert.equal(o.sentInHour, 5, 'five sends in an hour');
  assert.equal(o.capError, 'cap', 'the sixth is refused');
  assert.equal(o.afterHour, true, 'allowed again after the hour');
  assert.equal(o.offByDefault, false, 'off until switched on');
  assert.equal(o.enableWithoutTest, 'refused', 'cannot be switched on before a test send arrived');
  assert.deepEqual(o.testSent, ['09120001234', 814468, true], 'test send: right mobile, login template, 4-digit code');
  assert.equal(o.onNow, true, 'on, with a key and a mobile: the code is required');
  assert.deepEqual(o.loginSend, [true, 2, '09120001234', 814468, 4], 'the login code goes by the template, 4 digits');
  assert.deepEqual(o.sendFail, [false, 'send', 0], 'a failed send leaves no live code');
  assert.equal(o.maskNoFull, true, 'the key is never in the public settings');
  assert.deepEqual(o.otpLogDown, [true, ''], 'the login code goes out even when the SMS log write throws');
  assert.deepEqual(o.otpLogRows, [1, 'otp', 'sent', true], 'once the log works, one row, no key in it');
  assert.deepEqual(o.smsGate, ['skipped', 'test', 'sent', 'sent', 2, ['skipped', 'test', 'sent', 'sent'], 'L1', true], 'blacklist skips, test mode sends nothing (the login code is exempt), each leaves one log row, no message text in the log');
  assert.deepEqual(o.credit, [true, 165.3, false, 'پاسخ sms.ir: کلید نامعتبر', 165.3, true], 'credit check: the number is kept, an error is told, the key never appears');
  assert.deepEqual(o.oldTable, [true, 2, 1, 1], 'an older SMS table gets its missing columns, the list works, old rows and the bulk campaigns own table stay');
  assert.equal(o.bypass, false, 'config bypass: the user goes in with the password alone');
  console.log('otp test: all checks passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
