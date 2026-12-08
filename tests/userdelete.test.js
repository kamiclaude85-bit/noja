/** Deleting a user (host/lib/users.php): transfer in one transaction, the guards, the old name kept in history. */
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
if (!php) { console.log('userdelete test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-ud-'));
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
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'userdelete-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));
  for (const k of ['self', 'sameTarget', 'inactiveTarget', 'missingTarget', 'emptyTarget', 'lastOwner']) assert.equal(o[k], 'refused', k + ' is refused');
  assert.equal(o.stillThere, true, 'a refused delete changes nothing');
  assert.deepEqual(o.moved, { leads: 2, visits: 1, finance: 1 }, 'everything moved, closed leads too');
  assert.equal(o.gone, true, 'user row deleted');
  assert.deepEqual(o.L1, ['ub', 'بهنام']);
  assert.equal(o.L2closed, 'ub');
  assert.equal(o.L3, 'ub');
  assert.equal(o.visit, 'ub');
  assert.equal(o.ledger, 'ub');
  assert.equal(o.noteBy, 'علی', 'old notes keep his name');
  assert.equal(o.transferNote, true, 'the transfer note names him');
  assert.equal(o.visitBy, 'علی');
  assert.equal(o.logActor, 'علی', 'the activity log keeps his name');
  assert.deepEqual(o.deletedName, ['علی', 'کاربر حذف‌شده', 'علی'], 'name kept, unknown ids fall back');
  assert.equal(o.deleteLogged, 1, 'the deletion is logged');
  console.log('userdelete test: all checks passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
