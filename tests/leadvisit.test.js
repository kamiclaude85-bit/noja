/*
 * Phase 2B: (a) a buyer that was «active» before payments existed reads as «await_pay» (JS and PHP),
 * (b) saving an inspection adds K1, lowers the refundable amount, moves the lead to «inspect» and sets the 48-hour deadline,
 * (c) the contract number: sequential per Jalali year, kept on the lead and reused on a reprint (PHP side; skipped without PHP).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const L = require('../src/leads');

const HOUR = 36e5;
const NOW = Date.UTC(2026, 11, 6, 9, 0);
const ITEMS = [{ code: 'P1', kind: 'pct_price', value: 1.5, prepay: 10e6 }, { code: 'K1', kind: 'fixed', value: 3e6, prepay: 0 }];
const lead = (extra = {}) => ({ id: 'L00000000000001', type: 'buyer', stage: 'active', notes: [], ...extra });

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const php = findPhp();
const LIB = (f) => path.join(__dirname, '..', 'host', 'lib', f).replace(/\\/g, '/');
const runPhp = (code) => JSON.parse(execFileSync(php, ['-r', `define('RADYAB', true); ${code}`], { encoding: 'utf8' }));

test('(a) a legacy buyer «active or later» without payment reads as await_pay; settled, lost and sellers stay', () => {
  for (const st of ['active', 'visit', 'inspect', 'sale', 'transfer', 'sent']) {
    assert.equal(L.stageOf(lead({ stage: st })), 'await_pay', `${st} unpaid`);
    assert.equal(L.legacyUnpaid(lead({ stage: st })), true);
  }
  assert.equal(L.stageLabel(lead({ stage: 'visit' })), 'منتظر پیش‌پرداخت/قرارداد');
  assert.equal(L.stageOf(lead({ stage: 'active', contractSigned: true })), 'active', 'a contract counts');
  assert.equal(L.stageOf(lead({ stage: 'visit', payments: [{ kind: 'prepay', status: 'confirmed', amount: 1 }] })), 'visit', 'a confirmed payment counts');
  assert.equal(L.stageOf(lead({ stage: 'visit', payments: [{ kind: 'prepay', status: 'pending', amount: 1 }] })), 'await_pay', 'pending does not');
  assert.equal(L.stageOf(lead({ stage: 'settled' })), 'settled');
  assert.equal(L.stageOf(lead({ stage: 'deal' })), 'settled', 'old «deal» stays closed');
  assert.equal(L.stageOf(lead({ stage: 'lost' })), 'lost');
  assert.equal(L.stageOf(lead({ stage: 'feasibility' })), 'feasibility');
  assert.equal(L.stageOf(lead({ type: 'seller', stage: 'active' })), 'active', 'seller flows are not touched');
  // the host marks what it changed on read
  assert.equal(L.legacyUnpaid(lead({ stage: 'await_pay', legacyUnpaid: true })), true);
  assert.equal(L.legacyUnpaid(lead({ stage: 'await_pay', legacyUnpaid: true, contractSigned: true })), false, 'paid since: no chip');

  if (!php) return;
  const r = runPhp(`require '${LIB('leadpay.php')}';
    $a = ['type' => 'buyer', 'stage' => 'visit']; lead_legacy_unpaid($a);
    $b = ['type' => 'buyer', 'stage' => 'visit', 'contractSigned' => true]; lead_legacy_unpaid($b);
    $c = ['type' => 'buyer', 'stage' => 'settled']; lead_legacy_unpaid($c);
    $d = ['type' => 'seller', 'stage' => 'active']; lead_legacy_unpaid($d);
    echo json_encode([$a, $b, $c, $d, lead_stage_map('sent')]);`);
  assert.equal(r[0].stage, 'await_pay'); assert.equal(r[0].legacyUnpaid, true);
  assert.equal(r[1].stage, 'visit'); assert.equal(r[1].legacyUnpaid, undefined);
  assert.equal(r[2].stage, 'settled');
  assert.equal(r[3].stage, 'active');
  assert.equal(r[4], 'active', 'the old key maps first, then the legacy rule makes it await_pay');
});

test('(b) an inspection adds K1, lowers the refundable amount, moves to inspect and sets the 48 h deadline', () => {
  const paid = lead({ stage: 'active', payments: [{ kind: 'prepay', status: 'confirmed', amount: 10e6 }] });
  assert.equal(L.refundable(paid, ITEMS), 10e6);
  const given = NOW;
  const r = L.inspectionPatch(paid, { carTitle: 'پژو ۲۰۶', at: NOW, reportUrl: 'https://example.com/r.pdf', result: 'issues', reportGivenAt: given }, ITEMS, NOW);
  assert.equal(r.blocked, undefined);
  assert.deepEqual(r.set.servicesDone.map((d) => [d.code, d.cost]), [['K1', 3e6]], 'K1 at the price list value');
  assert.equal(r.set.stage, 'inspect');
  assert.equal(r.set.decisionDeadline, given + 48 * HOUR, 'contract clause 5-2: 48 hours');
  assert.equal(r.set.inspections.length, 1);
  assert.equal(r.set.inspections[0].reportUrl, 'https://example.com/r.pdf');
  assert.equal(r.set.inspections[0].result, 'issues');
  assert.equal(r.notes[0].kind, 'event');
  const after = { ...paid, ...r.set };
  assert.equal(L.refundable(after, ITEMS), 7e6, 'the refundable amount went down by the K1 cost');
  // a typed cost wins; no report given yet = no deadline; a lead already beyond «inspect» keeps its stage
  const second = L.inspectionPatch(after, { carTitle: 'دنا', at: NOW, cost: 4e6, result: 'ok' }, ITEMS, NOW);
  assert.equal(second.set.servicesDone.length, 2);
  assert.equal(second.set.servicesDone[1].cost, 4e6);
  assert.equal(second.set.decisionDeadline, undefined);
  assert.equal(L.refundable({ ...after, ...second.set }, ITEMS), 3e6);
  assert.equal(L.inspectionPatch({ ...paid, stage: 'sale' }, { carTitle: 'x', at: NOW, result: 'ok' }, ITEMS, NOW).set.stage, undefined);
  // unpaid: refused
  assert.equal(L.inspectionPatch(lead({ stage: 'await_pay' }), { carTitle: 'x', at: NOW, result: 'ok' }, ITEMS, NOW).blocked, true);
  assert.equal(L.DECISION_MS, 48 * HOUR);
});

test('(c) the contract number is sequential per Jalali year and a reprint reuses it', { skip: php ? false : 'PHP is not installed' }, () => {
  const r = runPhp(`require '${LIB('jalali.php')}';
    $c = [];
    [$n1, $c, $new1] = contract_no_for([], $c, 1405);
    [$n2, $c, $new2] = contract_no_for([], $c, 1405);
    [$again, $c, $newAgain] = contract_no_for(['contractNo' => $n1], $c, 1405);
    [$n3, $c, $new3] = contract_no_for([], $c, 1405);
    [$ny, $c, $newY] = contract_no_for([], $c, 1406);
    echo json_encode([$n1, $n2, $again, $newAgain, $n3, $ny, $c, jalali_date(strtotime('2026-12-06 12:00:00 UTC') * 1000), jalali_date(strtotime('2027-03-21 12:00:00 UTC') * 1000), jalali_parts(strtotime('2026-12-06 20:45:00 UTC') * 1000)['h']]);`);
  assert.equal(r[0], 'CG-1405-0001');
  assert.equal(r[1], 'CG-1405-0002');
  assert.equal(r[2], 'CG-1405-0001', 'a reprint reuses the number');
  assert.equal(r[3], false, 'and takes none from the counter');
  assert.equal(r[4], 'CG-1405-0003', 'the next new lead goes on');
  assert.equal(r[5], 'CG-1406-0001', 'a new Jalali year starts again');
  assert.deepEqual(r[6], { 1405: 3, 1406: 1 });
  assert.equal(r[7], '1405/09/15', '6 December 2026');
  assert.equal(r[8], '1406/01/01', 'Nowruz 1406');
  assert.equal(r[9], 0, 'Tehran time: 20:45 UTC is 00:15 the next day');
});
