/*
 * Phase 3A — the money math of host/lib/finance.php, run by PHP itself (the one place it lives):
 *   (a) a 1.5% deal on 5,000,000,000 with a 10,000,000 prepay and the rest paid the next month: income per month,
 *       the expert's 30% without K1 (Karnameh, passThrough), the profit to the funds by their pct;
 *   (b) a lost lead with a kept prepay: no expert share, prepay − its direct costs to the funds;
 *   (c) a fund pct change applies from its month only (and a deactivated fund's pct goes to the others);
 *   (d) the receivable and its late flag.
 * Skipped when PHP is not installed (set PHP_BIN).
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
/** Run PHP with the finance library; `code` sees $in (the JSON input) and must echo JSON. */
function fin(input, code) {
  const src = `define('RADYAB', true); require '${LIB('jalali.php')}'; require '${LIB('finance.php')}'; $in = json_decode(stream_get_contents(STDIN), true); ${code}`;
  return JSON.parse(execFileSync(php, ['-r', src], { input: JSON.stringify(input), encoding: 'utf8' }));
}
const skip = php ? false : 'PHP is not installed';

const ITEMS = [
  { code: 'P1', title: 'پکیج خرید کامل', kind: 'pct_price', value: 1.5, prepay: 10000000, passThrough: false },
  { code: 'K1', title: 'کارشناسی تکی (کارنامه)', kind: 'fixed', value: 3000000, prepay: 0, passThrough: true },
];
const FUNDS = [['f1', 'تبلیغات', 15], ['f2', 'اجاره دفتر', 10], ['f3', 'رشد و توسعه', 15], ['f4', 'کامران فضلی', 30, 'کامران فضلی'], ['f5', 'سعید نوری', 30, 'سعید نوری']]
  .map(([id, name, pct, partner]) => ({ id, name, pct, pctHist: [{ from: '1405/09', pct }], target: 0, partner: partner || '', retiredFrom: '' }));
const pay = (kind, amount, date, status = 'confirmed') => ({ id: Math.random().toString(16).slice(2, 10), kind, amount, date, status });
const DEAL = {
  id: 'L00000000000001', name: 'خریدار نمونه', type: 'buyer', stage: 'sale', assignedTo: 'uParsa', assignedToName: 'پارسا',
  services: [{ code: 'P1', qty: 1 }, { code: 'K1', qty: 1 }], finalPrice: 5000000000, saleDate: '1405/10/02',
  inspections: [{ carTitle: 'پژو', cost: 3000000 }],
  payments: [pay('prepay', 10000000, '1405/09/10'), pay('fee', 68000000, '1405/10/05')],
};
// the report of one month: leads, price list, funds, the experts' pcts, ledger, today
const REPORT = `$pct = function ($u, $m) use ($in) { return (float) ($in['pcts'][$u] ?? 0); };
  $out = [];
  foreach ($in['months'] as $mo) $out[$mo] = fin_report_data(['leads' => $in['leads'], 'items' => $in['items'], 'funds' => $in['funds'], 'pctOf' => $pct, 'ledger' => [], 'users' => ['uParsa' => 'پارسا'], 'today' => $in['today']], $mo);
  echo json_encode(['out' => $out, 'deal' => fin_deal($in['leads'][0], $in['items'], $pct), 'billed' => fin_billed($in['leads'][0], $in['items'])]);`;

test('(a) 1.5% of 5,000,000,000 + K1: the prepay is held in Azar; the sale in Dey recognizes all 78,000,000 — expert 30% without K1, funds by pct', { skip }, () => {
  const r = fin({ leads: [DEAL], items: ITEMS, funds: FUNDS, pcts: { uParsa: 30 }, today: '1405/10/20', months: ['1405/09', '1405/10'] }, REPORT);
  // billed 1.5% × 5,000,000,000 = 75,000,000 + K1 3,000,000 = 78,000,000; the expert base is 75,000,000 only
  assert.deepEqual([r.billed.billed, r.billed.base, r.billed.pass], [78000000, 75000000, 3000000]);
  // expert 30% × 75,000,000 = 22,500,000; profit 78,000,000 − 22,500,000 − 3,000,000 (Karnameh) = 52,500,000
  assert.deepEqual([r.deal.income, r.deal.expert, r.deal.cost, r.deal.profit], [78000000, 22500000, 3000000, 52500000]);
  const ev = r.deal.events.map((e) => [e.date, e.income, e.expert, e.cost, e.profit]);
  assert.deepEqual(ev, [
    ['1405/10/02', 10000000, 2884615, 3000000, 4115385], // the held prepay becomes income on the sale day; the direct cost comes out of it
    ['1405/10/05', 68000000, 19615385, 0, 48384615],
  ]);
  const m9 = r.out['1405/09']; const m10 = r.out['1405/10'];
  // Azar: a held deposit, no income, nothing in the funds
  assert.deepEqual(m9.summary, { income: 0, directCosts: 0, expertShares: 0, sourceShares: 0, grossProfit: 0, overhead: 0, netProfit: 0 });
  assert.deepEqual([m9.held.count, m9.held.total], [1, 10000000]);
  assert.deepEqual(m9.funds.map((f) => f.share), [0, 0, 0, 0, 0]);
  assert.equal(m9.experts.length, 0);
  // Dey: the whole deal
  assert.deepEqual(m10.summary, { income: 78000000, directCosts: 3000000, expertShares: 22500000, sourceShares: 0, grossProfit: 52500000, overhead: 0, netProfit: 52500000 });
  assert.deepEqual([m10.held.count, m10.held.total], [0, 0]);
  assert.deepEqual(m10.funds.map((f) => f.share), [7875000, 5250000, 7875000, 15750000, 15750000], 'Dey: 15/10/15/30/30 of 52,500,000');
  assert.deepEqual(m10.funds.map((f) => f.opening), [0, 0, 0, 0, 0]);
  const ex10 = m10.experts.find((x) => x.userId === 'uParsa');
  assert.deepEqual([ex10.earned, ex10.balance], [22500000, 22500000]);
  assert.equal(ex10.deals[0].leadId, DEAL.id);
});

test('(a2) a closed month never changes: Azar is the same before and after a sale in Dey', { skip }, () => {
  const open = { ...DEAL, stage: 'active', finalPrice: 0, saleDate: '', payments: [pay('prepay', 10000000, '1405/09/10')] };
  const sold = { ...DEAL, stage: 'sale', saleAt: Date.UTC(2026, 11, 23, 9), saleDate: '1405/09/25', payments: [pay('prepay', 10000000, '1405/09/10'), pay('fee', 68000000, '1405/10/05')] };
  const before = fin({ leads: [open], items: ITEMS, funds: FUNDS, pcts: { uParsa: 30 }, today: '1405/09/30', months: ['1405/09'] }, REPORT).out['1405/09'];
  const after = fin({ leads: [sold], items: ITEMS, funds: FUNDS, pcts: { uParsa: 30 }, today: '1405/10/20', months: ['1405/09', '1405/10'] }, REPORT).out;
  for (const k of ['summary', 'held', 'funds', 'experts', 'deals']) assert.deepEqual(after['1405/09'][k], before[k], `Azar ${k} unchanged`);
  assert.equal(after['1405/09'].held.total, 10000000);
  // the day the lead entered «sale» (saleAt, 1405/10/02) decides, even when the typed sale date is earlier
  assert.equal(after['1405/10'].summary.income, 78000000);
});

test('(b) a lost lead with a kept prepay: no expert share; prepay − its direct costs goes to the funds', { skip }, () => {
  const lost = { ...DEAL, stage: 'lost', lostAt: Date.UTC(2026, 11, 8, 12), finalPrice: 0, saleDate: '', payments: [pay('prepay', 10000000, '1405/09/12')], services: [{ code: 'P1', qty: 1 }] };
  const r = fin({ leads: [lost], items: ITEMS, funds: FUNDS, pcts: { uParsa: 30 }, today: '1405/09/20', months: ['1405/09'] }, REPORT);
  assert.deepEqual([r.deal.kind, r.deal.income, r.deal.expert, r.deal.cost, r.deal.profit], ['lost', 10000000, 0, 3000000, 7000000]);
  assert.deepEqual(r.out['1405/09'].funds.map((f) => f.share), [1050000, 700000, 1050000, 2100000, 2100000]);
  assert.equal(r.out['1405/09'].experts.length, 0, 'no expert share');
  // a refunded prepay: nothing kept, nothing to share
  const back = { ...lost, payments: [pay('prepay', 10000000, '1405/09/12'), pay('refund', 10000000, '1405/09/15')] };
  assert.equal(fin({ lead: back, items: ITEMS }, "echo json_encode(fin_deal($in['lead'], $in['items'], function () { return 30.0; }));").kind, null);
});

test('(c) a fund pct change applies from its month only; a deactivated fund\'s pct goes to the others', { skip }, () => {
  const funds = [
    { id: 'a', name: 'A', pctHist: [{ from: '1405/09', pct: 50 }, { from: '1405/10', pct: 60 }], retiredFrom: '' },
    { id: 'b', name: 'B', pctHist: [{ from: '1405/09', pct: 50 }, { from: '1405/10', pct: 40 }], retiredFrom: '1405/11' },
  ];
  const r = fin({ funds }, `$f = $in['funds']; echo json_encode([
    fin_fund_pct($f, 'a', '1405/09'), fin_fund_pct($f, 'b', '1405/09'), fin_fund_pct($f, 'a', '1405/10'), fin_fund_pct($f, 'b', '1405/10'),
    fin_fund_pct($f, 'a', '1405/11'), fin_fund_pct($f, 'b', '1405/11'), fin_fund_shares($f, 1000, '1405/09'), fin_fund_shares($f, 1000, '1405/10'), fin_fund_shares($f, 1000, '1405/11')]);`);
  assert.deepEqual(r.slice(0, 6), [50, 50, 60, 40, 100, 0]);
  assert.deepEqual(r[6], { a: 500, b: 500 }, 'month 9 keeps 50/50 after the change');
  assert.deepEqual(r[7], { a: 600, b: 400 });
  assert.deepEqual(r[8], { a: 1000, b: 0 });
});

test('(d) receivable = billed − confirmed payments + refunds; late after 3 days from the sale', { skip }, () => {
  const sale = { ...DEAL, saleDate: '1405/09/20', payments: [pay('prepay', 10000000, '1405/09/10'), pay('fee', 5000000, '1405/09/21', 'pending')] };
  const run = (l, today) => fin({ l, items: ITEMS, today }, "echo json_encode(fin_receivable($in['l'], $in['items'], $in['today']));");
  const a = run(sale, '1405/09/23');
  assert.deepEqual([a.billed, a.paid, a.remaining, a.late], [78000000, 10000000, 68000000, false], 'a pending payment does not count; 3 days is not late yet');
  assert.equal(run(sale, '1405/09/24').late, true, 'the 4th day is late');
  assert.equal(run({ ...sale, payments: [...sale.payments, pay('refund', 1000000, '1405/09/22')] }, '1405/09/23').remaining, 69000000, 'a refund raises what is owed');
  assert.equal(run({ ...sale, payments: [pay('prepay', 10000000, '1405/09/10'), pay('fee', 68000000, '1405/09/22')] }, '1405/10/01').remaining, 0);
  assert.equal(run({ ...sale, manualSettled: true }, '1405/10/01').remaining, 0, '«تسویهٔ دستی»');
  assert.equal(run({ ...sale, stage: 'active' }, '1405/10/01'), null, 'before the sale there is no receivable');
  // a payment typed as «۱۶ آذر» (not a date) falls back to the day it was confirmed
  const loose = { ...sale, payments: [{ kind: 'prepay', status: 'confirmed', amount: 10000000, date: '۱۶ آذر', confirmedAt: Date.UTC(2026, 11, 6, 12) }] };
  assert.equal(fin({ l: loose }, "echo json_encode(fin_cash($in['l'])[0]['date']);"), '1405/09/15');
});

test('(e) ledger: a partner is not stored on an expense; paidBy=partner raises his owed, not the fund or profit', { skip }, () => {
  const code = `function kv_get($k) { return null; }
    $base = ['id' => 'aaaaaaaa', 'at' => 1, 'by' => 'x'];
    $b = ['type' => 'expense', 'fundId' => 'f1', 'amount' => '1000000', 'date' => '1405/09/20', 'cat' => 'تبلیغات', 'partner' => 'کامران فضلی', 'userId' => 'u1', 'toFundId' => 'f2'];
    $co = fin_ledger_clean($b, $base);
    $pp = fin_ledger_clean($b + ['paidBy' => 'سعید نوری'], $base);
    $rep = function ($row) use ($in) { return fin_report_data(['leads' => $in['leads'], 'items' => $in['items'], 'funds' => $in['funds'], 'pctOf' => function () { return 0.0; }, 'ledger' => [$row], 'users' => [], 'today' => '1405/09/30'], '1405/09'); };
    echo json_encode(['co' => $co, 'pp' => $pp, 'rco' => $rep($co), 'rpp' => $rep($pp)]);`;
  const r = fin({ leads: [], items: ITEMS, funds: FUNDS }, code);
  assert.equal('partner' in r.co, false, 'partner not stored on an expense');
  assert.equal('userId' in r.co || 'toFundId' in r.co, false);
  assert.equal(r.co.paidBy, '');
  assert.equal(r.pp.paidBy, 'سعید نوری');
  const owed = (x, n) => (x.partners.find((p) => p.partner === n) || { owed: 0 }).owed;
  assert.equal(owed(r.rco, 'سعید نوری'), 0);
  assert.equal(owed(r.rpp, 'سعید نوری'), 1000000, 'the company owes the partner who paid');
  assert.equal(owed(r.rpp, 'کامران فضلی'), 0);
  assert.deepEqual(r.rpp.funds.map((f) => f.balance), r.rco.funds.map((f) => f.balance), 'fund balances are the same');
  assert.deepEqual(r.rpp.summary, r.rco.summary, 'monthly profit is the same');
});
