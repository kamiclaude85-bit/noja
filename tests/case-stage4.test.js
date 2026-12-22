/** Stage 4 money: import dead end, ledger-off cancel, cancelled case with held money, automatic ledger, «پایان پرونده». */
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
if (!php) { console.log('case-stage4 test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-s4-'));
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
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'case-stage4-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 800));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 500));
  o = JSON.parse(raw.slice(start)); if (process.env.S4DEBUG) console.log(o);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
// 1: the dead end
assert.equal(o.unimportedBlocked, true); assert.equal(o.unimportedText, true, 'the error names the import button');
assert.equal(o.previewOffer, 1); assert.equal(o.previewOn, true, 'the preview of an already-on ledger still offers the lead payments');
assert.equal(o.importedPending, 1); assert.equal(o.pendingStillBlocks, true);
assert.equal(o.afterImportHeld, 10000000);
assert.equal(o.laterOffer, 1, 'a payment confirmed after the ledger started is offered');
// 2
assert.equal(o.offPendingBlocked, true, 'ledger off: a pending refund blocks the cancel');
// 3
assert.equal(o.deletedHeld, 10000000); assert.equal(o.leadBeforeConfirm, 'handed');
assert.equal(o.leadAfterRefund, 'lost'); assert.equal(o.leadLostReason, 'منصرف شد'); assert.equal(o.deletedHeldAfter, 0);
// 4 + 6
assert.equal(o.setting, true); assert.equal(o.autoCase, true);
assert.equal(o.autoRows, 1); assert.equal(o.autoRowStatus, 'confirmed'); assert.equal(o.autoRowSource, 'lead:x1'); assert.equal(o.autoRowBy.length > 0, true);
assert.equal(o.heldStart, 10000000);
assert.match(o.finishEarly, /خریده شد/);
assert.equal(o.commissionPending, 'pending'); assert.equal(o.commission, 9000000);
assert.match(o.finishPending, /منتظر تأیید/); assert.match(o.finishHeld, /نزد ماست/);
assert.equal(o.heldEnd, 0); assert.equal(o.incomeEnd, 19000000, 'commission 9M + kept deposit 10M, once each');
assert.equal(o.stageEnd, 'settled');
assert.equal(o.reportIncome, 19000000, 'the monthly report equals the ledger'); assert.equal(o.reportLeadCounted, 0, 'the lead payments are not counted a second time');
console.log('case-stage4 test: all checks passed');
