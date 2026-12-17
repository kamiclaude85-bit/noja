/** Market summary validation and the per-user session version (host/lib/archivecache.php, perm.php). */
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
if (!php) { console.log('snapsess test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-ss-'));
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
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'snapsess-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));
  assert.equal(o.ok, 0, 'a good summary passes');
  assert.equal(o.noTotalKnown, 0, 'archive size unknown: shape and time checks only');
  assert.equal(o.tooBig, 413); assert.equal(o.badShape, 400); assert.equal(o.noGenerated, 400);
  assert.equal(o.future, 400); assert.equal(o.old, 400);
  assert.equal(o.olderThanKept, 409, 'an older summary never replaces a newer one');
  assert.equal(o.incomplete, 422, 'under 90% of the archive is refused'); assert.equal(o.exactly90, 0);
  assert.equal(o.notJson, 400);
  assert.equal(o.freshSession, true); assert.equal(o.oldSessionNoKey, true);
  assert.equal(o.bumped, 1); assert.equal(o.oldSessionDead, false, 'a bumped version ends the old sessions');
  assert.equal(o.reissuedLives, true, 'the re-issued session lives'); assert.equal(o.legacyDeadAfterBump, false);
  console.log('snapsess test: all checks passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
