'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { marketReport, newCarDay } = require('../src/market');

const DAY = 864e5;
const NOW = Date.parse('2026-11-30T12:00:00');
// fresh ads of one model, trim and year: `perDay` a day for `days` days, the price moving by
// `drift` a day, with a little noise; each posted and read the same day
function ads(drift, { days = 14, perDay = 12, brand = 'پژو 206 تیپ ۲', base = 500 } = {}) {
  const out = [];
  let k = 0;
  for (let d = days - 1; d >= 0; d--) {
    for (let i = 0; i < perDay; i++) {
      const t = NOW - d * DAY - i * 60000;
      const noise = ((k * 7919) % 11) / 1000 - 0.005;
      const price = Math.round(base * (1 + drift * (days - 1 - d) + noise)) * 1e6;
      out.push({ firstSeenAt: t, priceHistory: [{ t, price }], post: { token: `t${brand}${k++}`, brand, year: 1397, mileage: 150000, price, publishedAt: t, body: 'سالم و بی‌خط و خش', description: '' } });
    }
  }
  return out;
}

test('market: rising, falling and steady prices are told apart, each model against itself', () => {
  assert.equal(marketReport(ads(0.004), { now: NOW }).overall.dir, 'up', '~2.8% a week up');
  assert.equal(marketReport(ads(-0.004), { now: NOW }).overall.dir, 'down');
  assert.equal(marketReport(ads(0), { now: NOW }).overall.dir, 'steady');
  // more ads of a dearer model later in the period is not a rise: each is compared with its own
  const mix = [...ads(0, { perDay: 10 }), ...ads(0, { days: 5, perDay: 30, brand: 'دنا پلاس EF7 اتوماتیک توربو', base: 3500 })];
  assert.equal(marketReport(mix, { now: NOW }).overall.dir, 'steady');
});

test('market: sellers who changed their price, and new-car prices day to day', () => {
  const recs = ads(0);
  recs[0].priceHistory = [{ t: NOW - 10 * DAY, price: 500e6 }, { t: NOW - 2 * DAY, price: 480e6 }];
  recs[1].priceHistory = [{ t: NOW - 10 * DAY, price: 500e6 }, { t: NOW - 3 * DAY, price: 490e6 }];
  recs[2].priceHistory = [{ t: NOW - 10 * DAY, price: 500e6 }, { t: NOW - 1 * DAY, price: 510e6 }];
  const day = (p) => newCarDay([{ kind: 'بازار', make: 'پژو', model: '207', trim: 'دنده‌ای', year: 1405, price: p }]);
  const r = marketReport(recs, { now: NOW, newHistory: { '2026-11-16': day(3000e6), '2026-11-29': day(3150e6) } });
  assert.deepEqual([r.sellers.down, r.sellers.up], [2, 1]);
  assert.ok(Math.abs(r.newCars.change - 0.05) < 1e-9, 'new cars up 5%');
  assert.ok(r.summary.length >= 3);
  assert.equal(r.overall.sure, 'mid');
});
