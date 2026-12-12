/*
 * «مالی روی پرونده» (steps 1–2), the money rules of host/lib/casemoney.php and the stage rule of casework.php, run by PHP itself:
 * the held (escrow) balance, income only after the owner's «no refund» decision (a purchase deposit never), the stage derived
 * from the ads' tracks, and the guard against counting the lead's payments twice when the ledger is started.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const php = findPhp();
const LIB = (f) => path.join(__dirname, '..', 'host', 'lib', f).replace(/\\/g, '/');
function run(input, code) {
  const src = `define('RADYAB', true); require '${LIB('casework.php')}'; require '${LIB('casemoney.php')}'; $in = json_decode(stream_get_contents(STDIN), true); ${code}`;
  return JSON.parse(execFileSync(php, ['-r', src], { input: JSON.stringify(input), encoding: 'utf8' }));
}
const skip = php ? false : 'PHP is not installed';
const row = (kind, amount, status = 'confirmed') => ({ kind, amount, status });
const sum = (rows) => run(rows, 'echo json_encode(case_ledger_summary($in));');

test('escrow balance: deposits are held, pending rows do not count, the expert fee waits for Karnameh', { skip }, () => {
  let s = sum([row('service_deposit_in', 10e6), row('expert_fee_in', 2.5e6, 'pending')]);
  assert.equal(s.held, 10e6);
  assert.equal(s.pending, 1);
  assert.equal(s.income, 0);
  s = sum([row('service_deposit_in', 10e6), row('expert_fee_in', 2.5e6)]);
  assert.equal(s.heldExpert, 2.5e6, 'collected, not paid out yet: still held');
  assert.equal(s.held, 12.5e6);
  s = sum([row('service_deposit_in', 10e6), row('expert_fee_in', 2.5e6), row('expert_fee_out', 2.5e6)]);
  assert.equal(s.held, 10e6, 'paid to Karnameh: the fee leaves the balance');
  assert.equal(s.income, 0, 'no margin, no income');
  s = sum([row('expert_fee_in', 2.5e6), row('expert_fee_out', 2.0e6)]);
  assert.equal(s.incomeByKind.expert_fee_margin, 0.5e6, 'a margin is income only once Karnameh is paid');
});

test('income rule: the service deposit is income only after the owner keeps it; a purchase deposit never is', { skip }, () => {
  let s = sum([row('service_deposit_in', 10e6)]);
  assert.equal(s.income, 0, 'until a decision it stays in escrow');
  s = sum([row('service_deposit_in', 10e6), row('service_deposit_kept', 10e6)]);
  assert.equal(s.income, 10e6);
  assert.equal(s.held, 0);
  s = sum([row('service_deposit_in', 10e6), row('purchase_deposit_in', 50e6), row('purchase_deposit_out', 50e6)]);
  assert.equal(s.income, 0, 'pass-through is never income');
  assert.equal(s.held, 10e6);
  s = sum([row('purchase_deposit_in', 50e6)]);
  assert.equal(s.income, 0);
  assert.equal(s.heldPurchase, 50e6);
});

test('derived stage: the furthest ad that is not rejected, never an ad turned down', { skip }, () => {
  const st = (ads) => run(ads, 'echo json_encode(case_track_stage($in));');
  assert.equal(st({}), 'active');
  assert.equal(st({ a: { state: 'seen', stageIdx: 0 } }), 'active');
  assert.equal(st({ a: { state: 'seen', stageIdx: 1 }, b: { state: 'seen', stageIdx: 3 } }), 'visit');
  assert.equal(st({ a: { state: 'ok', stageIdx: 5 } }), 'inspect');
  assert.equal(st({ a: { state: 'rejected', stageIdx: 5 }, b: { state: 'seen', stageIdx: 2 } }), 'visit');
  assert.equal(st({ a: { state: 'ok', stageIdx: 7 } }), 'transfer');
});

test('ledgerOn guard: starting the ledger offers the lead prepayments once, never twice, never fees or refunds', { skip }, () => {
  const pays = [
    { id: 'p1', kind: 'prepay', amount: 10e6, status: 'confirmed', date: '1405/09/10' },
    { id: 'p2', kind: 'prepay', amount: 5e6, status: 'pending' },
    { id: 'p3', kind: 'fee', amount: 60e6, status: 'confirmed' },
    { id: 'p4', kind: 'refund', amount: 1e6, status: 'confirmed' },
  ];
  const a = run({ pays, have: [] }, 'echo json_encode(case_ledger_offer($in["pays"], $in["have"]));');
  assert.equal(a.offer.length, 1);
  assert.equal(a.offer[0].source, 'lead:p1');
  assert.equal(a.skipped, 2);
  const b = run({ pays, have: ['lead:p1'] }, 'echo json_encode(case_ledger_offer($in["pays"], $in["have"]));');
  assert.equal(b.offer.length, 0, 'the second start adds nothing');
  // offered rows are pending: they hold nothing until the owner confirms
  assert.equal(sum([row('service_deposit_in', 10e6, 'pending')]).held, 0);
});
