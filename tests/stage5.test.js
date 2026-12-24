/** Stage 5: undo of a ledger case, manual handoff, cancel «kept as income», the expert dashboard sees only own data. */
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
if (!php) { console.log('stage5 test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-s5-'));
let o;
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
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'stage5-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 800));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 500));
  o = JSON.parse(raw.slice(start)); if (process.env.S5DEBUG) console.log(o);
  o.expert = JSON.parse(execFileSync(php, [path.join(ROOT, 'tests', 'php', 'stage5-expert-check.php'), site, o.mine, o.other], { encoding: 'utf8' }));
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
assert.equal(o.manualLedger, true); assert.equal(o.manualRows, 1); assert.equal(o.manualHeld, 10000000);
assert.equal(o.undoLedger, false); assert.equal(o.undoHeld, 0); assert.equal(o.undoRowsLive, 0); assert.equal(o.undoInReports, false); assert.equal(o.undoLeadNotLost, true);
assert.equal(o.reopenSame, true); assert.equal(o.reopenHeld, 5000000);
assert.equal(o.ownRowsBlock, true); assert.equal(o.ownRowsKept, true);
assert.equal(o.keptHeld, 0); assert.equal(o.keptHeldOld, 0);
assert.deepEqual(o.expert, { dash: true, list: true, seeMine: true, seeOther: false }, 'an expert gets no other expert data');
console.log('stage5 test: all checks passed');
