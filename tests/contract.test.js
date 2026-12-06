/*
 * Phase 3B — the contract auto-fill: the blanks the contracts page fills from a lead and the server's answer
 * (name, mobile, national id, address, car, budget, services), and what the 4-page text then prints.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cpFill, cpBuild } = require('../public/contract-print.js');

const ITEMS = [
  { code: 'P1', title: 'پکیج خرید کامل', kind: 'pct_price', value: 1.5, prepay: 10000000 },
  { code: 'K1', title: 'کارشناسی تکی (کارنامه)', kind: 'fixed', value: 3000000, prepay: 0 },
];
const LEAD = {
  id: 'L00000000000001', name: 'علی رضایی', phone: '0912*****55', type: 'buyer',
  want: { models: [{ label: 'پژو 206', keys: ['پژو 206'] }, { label: 'دنا', keys: ['دنا'] }], yearMin: 1397, yearMax: 1400, kmMax: 120000, priceMin: 700e6, priceMax: 900e6, colors: ['سفید'], noChinese: true },
  services: [{ code: 'P1', qty: 1 }, { code: 'K1', qty: 2 }],
};
const DATA = { contractNo: 'CG-1405-0007', date: '1405/09/16', phone: '09123334455', nationalId: '0012345678', address: 'تهران، ونک', company: { legalName: 'کار گزین', phone: '021-82801058', website: 'car-gozin.com' }, items: ITEMS };

test('the blanks come from the lead and the server (the full phone from the server, never the masked one)', () => {
  const f = cpFill(LEAD, DATA);
  assert.equal(f.name, 'علی رضایی');
  assert.equal(f.phone, '09123334455', 'the server\'s phone, not 0912*****55');
  assert.equal(f.nationalId, '0012345678');
  assert.equal(f.address, 'تهران، ونک');
  assert.equal(f.car, 'پژو 206، دنا');
  assert.equal(f.budgetMin, '۷۰۰٬۰۰۰٬۰۰۰');
  assert.equal(f.budgetMax, '۹۰۰٬۰۰۰٬۰۰۰');
  assert.equal(f.yearMin, '۱۳۹۷');
  assert.equal(f.yearMax, '۱۴۰۰');
  assert.equal(f.km, '۱۲۰٬۰۰۰');
  assert.match(f.other, /سفید/); assert.match(f.other, /بدون چینی/);
  assert.deepEqual(f.services, [{ code: 'P1', qty: 1 }, { code: 'K1', qty: 2 }]);
  assert.deepEqual(cpFill({ name: 'x' }, {}).services, [{ code: 'P1', qty: 1 }], 'no services = the default P1');
  assert.equal(cpFill({ name: 'x' }, {}).nationalId, '', 'an empty blank stays empty (printed as dots)');
});

test('the printed text carries the filled blanks, the services table and the number; empty blanks are dotted', () => {
  const html = cpBuild(LEAD, DATA);
  for (const x of ['علی رضایی', '۰۹۱۲۳۳۳۴۴۵۵', '۰۰۱۲۳۴۵۶۷۸', 'تهران، ونک', 'پژو 206، دنا', '۷۰۰٬۰۰۰٬۰۰۰', '۹۰۰٬۰۰۰٬۰۰۰', 'CG-1405-0007'.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]), '۱٫۵٪ قیمت نهایی معامله', 'پکیج خرید کامل', '۶٬۰۰۰٬۰۰۰']) {
    assert.ok(html.includes(x), `the contract has «${x}»`);
  }
  assert.equal((html.match(/class="cp-page"/g) || []).length, 4, 'four pages');
  assert.ok(html.includes('۴ از ۴'));
  const blank = cpBuild({ name: '', want: {} }, { company: {}, items: ITEMS });
  assert.ok(blank.includes('cp-dots'), 'empty blanks print as dotted lines');
  assert.ok(!blank.includes('undefined') && !blank.includes('null'));
});
