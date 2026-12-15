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

// ---------- steps 3-6: purchase deposit, commission, refund, service-kept income, shares, permissions ----------
function run2(input, code) {
  const src = `define('RADYAB', true); if (!class_exists('CrmError')) { class CrmError extends Exception {} } if (!function_exists('fa_num')) { function fa_num($n) { return (string) $n; } } require '${LIB('finance.php')}'; require '${LIB('perm.php')}'; require '${LIB('casework.php')}'; require '${LIB('casemoney.php')}'; $in = json_decode(stream_get_contents(STDIN), true); ${code}`;
  return JSON.parse(execFileSync(php, ['-r', src], { input: JSON.stringify(input), encoding: 'utf8' }));
}
const crow = (kind, amount, date = '1405/09/20', extra = {}) => ({ kind, amount, date, status: 'confirmed', created: 1, ...extra });

test('commission: 1.5% of the agreed price in whole toman, rounded once', { skip }, () => {
  const c = (p) => run2({ p }, 'echo json_encode(case_commission($in["p"]));');
  assert.equal(c(1650000000), 24750000);
  assert.equal(c(1234567891), 18518518, '18518518.365 rounds to a whole toman');
  assert.equal(c(1), 0);
});

test('commission shares are cut cumulatively: experts + source + house always add up to the commission, no drift', { skip }, () => {
  const rows = [crow('commission_in', 10000001), crow('commission_in', 14749999, '1405/09/22', { created: 2 })];
  const ev = run2({ rows, rates: { u1: 0.2, u2: 0.1 }, src: 0.05 }, 'echo json_encode(case_income_events($in["rows"], $in["rates"], $in["src"], "s1"));');
  const sum = (k) => ev.reduce((a, e) => a + e[k], 0);
  assert.equal(sum('income'), 24750000);
  assert.equal(sum('expert'), Math.round(24750000 * 0.3), 'the whole commission is split once, not twice rounded');
  assert.equal(sum('source'), Math.round(24750000 * 0.05));
  assert.equal(sum('profit'), sum('income') - sum('expert') - sum('source'));
  for (const e of ev) assert.equal(Object.values(e.experts).reduce((a, b) => a + b, 0), e.expert, 'the experts of an event add up to its expert share');
});

test('income recognition: held service deposit and purchase deposit give NO income; a kept service deposit is income with no shares', { skip }, () => {
  const held = [crow('service_deposit_in', 10e6), crow('purchase_deposit_in', 100e6, '1405/09/21', { cand: 'T1' }), crow('purchase_deposit_out', 100e6, '1405/09/22', { cand: 'T1' })];
  assert.deepEqual(run2({ rows: held, rates: { u1: 0.3 }, src: 0.1 }, 'echo json_encode(case_income_events($in["rows"], $in["rates"], $in["src"], "s"));'), [], 'nothing is income yet');
  const kept = held.concat([crow('service_deposit_kept', 10e6, '1405/10/02', { created: 5 })]);
  const ev = run2({ rows: kept, rates: { u1: 0.3 }, src: 0.1 }, 'echo json_encode(case_income_events($in["rows"], $in["rates"], $in["src"], "s"));');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].income, 10e6); assert.equal(ev[0].expert, 0); assert.equal(ev[0].source, 0); assert.equal(ev[0].profit, 10e6);
});

test('pending and rejected rows are never income', { skip }, () => {
  const rows = [crow('commission_in', 5e6, '1405/09/20', { status: 'pending' }), crow('manual', 1e6, '1405/09/20', { status: 'rejected' })];
  assert.deepEqual(run2({ rows, rates: {}, src: 0 }, 'echo json_encode(case_income_events($in["rows"], $in["rates"], $in["src"], ""));'), []);
});

test('refund: reason mandatory, whole positive amount, never more than the held service deposit; it lowers the held money and is not income', { skip }, () => {
  const chk = (held, b) => run2({ held, b }, 'try { echo json_encode(case_refund_check($in["held"], $in["b"])); } catch (CrmError $e) { echo json_encode(["error" => $e->getMessage()]); }');
  assert.deepEqual(chk(10e6, { amount: 4e6, reason: 'انصراف مشتری' }), [4e6, 'انصراف مشتری']);
  assert.ok(chk(10e6, { amount: 4e6, reason: '' }).error, 'no reason, no refund');
  assert.ok(chk(10e6, { amount: 11e6, reason: 'انصراف مشتری' }).error, 'more than held');
  assert.ok(chk(10e6, { amount: 0, reason: 'انصراف مشتری' }).error);
  const s = run2({ rows: [crow('service_deposit_in', 10e6), crow('refund_out', 4e6, '1405/09/25', { created: 3 })] }, 'echo json_encode(case_ledger_summary($in["rows"]));');
  assert.equal(s.heldService, 6e6); assert.equal(s.income, 0); assert.equal(s.out, 4e6);
});

test('expert fee: in − out is the margin and the only income of it; no payment to Karnameh yet = held', { skip }, () => {
  const ev = (rows) => run2({ rows }, 'echo json_encode(case_income_events($in["rows"], [], 0, ""));');
  assert.deepEqual(ev([crow('expert_fee_in', 2.5e6)]), []);
  assert.deepEqual(ev([crow('expert_fee_in', 2.5e6), crow('expert_fee_out', 2.5e6, '1405/09/22', { created: 2 })]), [], 'margin 0');
  assert.equal(ev([crow('expert_fee_in', 3e6), crow('expert_fee_out', 2.5e6, '1405/09/22', { created: 2 })])[0].income, 5e5);
});

test('permissions: cases.refund is owner-only (no ready role has it); recording needs cases.edit, confirming leads.pay_confirm', { skip }, () => {
  const roles = run2({}, 'echo json_encode(perm_default_roles());');
  for (const [id, r] of Object.entries(roles)) assert.ok(!r.perms.includes('cases.refund'), `${id} must not hold cases.refund`);
  assert.ok(!roles.sales.perms.includes('cases.edit') || !roles.sales.perms.includes('leads.pay_confirm'));
  const routes = require('node:fs').readFileSync(LIB('routes.php'), 'utf8');
  assert.match(routes, /\/ledger\$#', 'perm', 'cases\.edit'/);
  assert.match(routes, /\/ledger\/\(\[a-f0-9\]\{12\}\)\$#', 'perm', 'leads\.pay_confirm'/);
  for (const p of ['refund', 'service-kept', 'ledger-start']) assert.ok(routes.includes(`/${p}$#', 'perm', 'cases.refund'`), p);
});
