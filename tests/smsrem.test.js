/** Message text in the SMS log, the expert's reminders, the owner's daily cap and the daily credit check. No real SMS (sms_http stand-ins). */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const PERM_OWNER = 'owner';

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const php = findPhp();
if (!php) { console.log('smsrem test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-sr-'));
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
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'smsrem-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));
  assert.equal(o.runsDefault, false, 'the run summary is off by default');
  assert.deepEqual([o.capDefault, o.lowDefault, o.lowOldZero, o.lowChosenZero], [15, 100000, 100000, 0]);
  assert.equal(o.bodies[0], '', 'a sign-in code is never stored');
  assert.ok(o.bodies[1].startsWith('سلام') && !o.bodies[1].includes('KEY-SECRET') && !o.bodies[1].includes('rk_a'), 'the text is kept, keys are not');
  assert.deepEqual(o.reminders.filter((r) => r[0] === 'reminder'), [['reminder', '09120000001']], 'only the expert who is not the owner, once');
  assert.equal(o.reminders.filter((r) => r[0] === 'alert').length, 3, 'the owner keeps getting all three');
  assert.equal(o.capSent, 4, '3 capped messages and the needsYou one');
  assert.equal(o.held, 3);
  assert.equal(o.summary.length, 1, 'one summary');
  assert.ok(o.summary[0].includes('پیام 4') && o.summary[0].includes('پیام 6'));
  assert.deepEqual([o.asked, o.lowSms, o.lowBell], [1, 1, 1], 'asked once a day, one warning SMS');
  console.log('smsrem OK');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
