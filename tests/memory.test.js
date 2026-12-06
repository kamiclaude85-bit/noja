/*
 * Memory fix, one focused test: a made-up dataset of more than 40 MB (thousands of ads, searches that list
 * their tokens in the old single blob) goes through the migration, a streamed backup, a paged export and
 * a bot sync, and the PHP peak stays under 64 MB. PHP only, made-up data, nothing real is touched.
 *
 *   node tests/memory.test.js        (needs PHP; set PHP_BIN if php is not on the PATH)
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}

function json(raw) {
  const i = raw.indexOf('{"');
  assert.ok(i >= 0, 'no result: ' + raw.slice(0, 500));
  assert.ok(i === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, i)), 'PHP message: ' + raw.slice(0, i).slice(0, 400));
  return JSON.parse(raw.slice(i));
}

function main() {
  const php = findPhp();
  if (!php) { console.log('memory test skipped: PHP not found (set PHP_BIN)'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-mem-'));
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
  const check = path.join(ROOT, 'tests', 'php', 'memory-check.php');
  const run = (phase, mem) => execFileSync(php, ['-d', 'display_errors=1', '-d', `memory_limit=${mem}`, check, site, phase], { encoding: 'utf8', maxBuffer: 1 << 26 });
  try {
    const s = json(run('setup', '512M'));
    ok(s.dbBytes >= 40 * 1048576, `the made-up data is at least 40 MB (${(s.dbBytes / 1048576).toFixed(1)} MB)`);
    // a hard 64 MB ceiling, so any whole-set load fails here as it failed on the host
    const o = json(run('run', '64M'));

    eq(o.adsAfter, o.adsBefore, 'no ad lost by the migration');
    eq(o.adsAfterSync, o.adsBefore, 'no ad lost by a bot sync');
    ok(o.migPeak < 64, `migration peak ${o.migPeak} MB < 64 MB`);
    ok(o.backupPeak < 64 && o.exportPeak < 64 && o.syncPeak < 64 && o.peakMb < 64, `every step under 64 MB (peak ${o.peakMb} MB)`);
    ok(o.legacyKept, 'the old blob is kept untouched as searches_legacy');
    ok(o.blobNoTokens, 'the searches blob no longer carries token lists');
    ok(o.blobBytes < o.oldBlobBytes / 4, `the blob shrank (${o.oldBlobBytes} → ${o.blobBytes} bytes)`);
    ok(o.tokensEqual, 'every search has exactly its old tokens as rows');
    ok(o.idempotent, 'running the migration again changes nothing');
    eq(o.backupAds, o.adsBefore, 'the streamed backup holds every ad');
    ok(o.backupRestorable && o.backupTokensEqual, 'the backup is the same format, searches with their tokens');
    ok(o.backupNotRetried, 'a second backup call on the same day does nothing');
    eq(o.exportAds, 400, 'a limited export gives a page');
    ok(o.exportNext, 'and says where the next one starts');
    ok(o.pageTwoStarts, 'the next page continues after it');
    eq(o.exportKeys, ['token', 'post', 'crm', 'removed', 'firstSeenAt', 'lastReadAt', 'lastSeenAt', 'priceHistory', 'searches'], 'the ad shape is unchanged');
    ok(o.adSearchesEqual && o.countEqual, 'each ad lists the same searches, each search the same count as before');
    ok(o.crmRows > 0, 'the follow-up filter finds the ads that carry crm');
    eq([o.s0After, o.s1After, o.s2Same], [10, 0, true], 'a bot sync rewrites the changed search, drops the removed one, leaves the rest');
    console.log(`memory test: ${checks} checks passed (data ${(s.dbBytes / 1048576).toFixed(0)} MB, peak ${o.peakMb} MB, migration ${o.migPeak} MB)`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

try { main(); } catch (e) { console.error(e); process.exit(1); }
