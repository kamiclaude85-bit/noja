'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/deals');
const SP = require('../src/storypick');

const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 1, 9, 0, 0);
let seq = 0;
/** n live ads of one model: seen `seen` days ago, first seen `first` days ago. */
function ads(brand, n, { seen = 0, first = 40, year = 1398 } = {}) {
  return Array.from({ length: n }, (_, i) => D.marketPost({
    firstSeenAt: NOW - first * DAY, lastSeenAt: NOW - seen * DAY, lastReadAt: NOW - seen * DAY, priceHistory: [],
    post: { token: `t${++seq}`, brand, year, price: (500 + i) * 1e6, mileage: 100000 + i * 1000, body: 'سالم و بی‌خط و خش', engine: 'سالم', seller: 'personal', description: '', title: brand },
  }));
}
const MODELS = ['پژو 206 تیپ ۲', 'پژو 207i', 'دنا', 'ساینا', 'شاهین', 'سمند سورن', 'رانا'];
const base = () => MODELS.flatMap((m) => ads(m, 9));
const pick = (posts, opts = {}, extra = {}) => {
  const all = SP.candidates({ posts, now: NOW, ...extra });
  return { all, ...SP.pickCars(all, { now: new Date(NOW), photoFor: () => '/x.jpg', ...opts }) };
};

test('data older than two days is stale', () => {
  assert.equal(SP.isStale(NOW - 3 * DAY, NOW), true);
  assert.equal(SP.isStale(NOW - 1 * DAY, NOW), false);
  assert.equal(SP.isStale(null, NOW), true);
  assert.equal(SP.dataAt(ads('دنا', 3, { seen: 5 })), NOW - 5 * DAY);
});

test('only live ads count: archived ads make no frame', () => {
  assert.ok(SP.candidates({ posts: ads('دنا', 9), now: NOW }).length === 1);
  assert.equal(SP.candidates({ posts: ads('دنا', 9, { seen: 10 }), now: NOW }).length, 0, 'seen 10 days ago = archived');
});

test('five cars a day: three of the pool and two «تازه‌ها»', () => {
  const posts = [...base(), ...ads('تارا', 9, { first: 5 }), ...ads('کوییک', 9, { first: 6 })];
  const r = pick(posts);
  assert.equal(r.cars.length, 5);
  assert.equal(r.cars.filter((c) => c.kind === 'fixed').length, 3);
  const fresh = r.cars.filter((c) => c.kind === 'fresh').map((c) => c.family);
  assert.deepEqual(fresh.sort(), ['تارا', 'کوییک'].sort(), 'the models with more ads this month than before');
});

test('no car two days in a row, and the pool takes turns', () => {
  const posts = base();
  const day1 = pick(posts, { now: new Date(NOW) }).cars.map((c) => c.family);
  const day2 = pick(posts, { now: new Date(NOW + DAY), prev: day1 }).cars.map((c) => c.family);
  assert.equal(day1.filter((f) => day2.includes(f)).length, 0);
  const a = pick(posts, { now: new Date(NOW) }).cars.map((c) => c.family).join();
  const b = pick(posts, { now: new Date(NOW + DAY) }).cars.map((c) => c.family).join();
  assert.notEqual(a, b);
});

test('a car with no photo is still shown (with its name) and listed', () => {
  const r = pick(base(), { photoFor: (k) => (k.startsWith('دنا') ? null : '/x.jpg') });
  const dena = pick(base(), { photoFor: () => null });
  assert.equal(dena.cars.length, 5, 'no photo at all: still five frames');
  assert.ok(dena.cars.every((c) => !c.hasPhoto));
  assert.ok(r.noPhoto.some((x) => x.label.includes('دنا') && x.file.endsWith('.jpg')));
  assert.ok(r.noPhoto.every((x) => x.n >= SP.SURE_ADS));
});

test('5 to 7 ads: «تقریبی», one such frame a day at most; fewer than 5: none', () => {
  const posts = [...base(), ...ads('تارا', 6, { first: 5 }), ...ads('کوییک', 7, { first: 5 }), ...ads('پراید 131', 4, { first: 5 })];
  const r = pick(posts);
  const approx = r.cars.filter((c) => c.approx);
  assert.equal(approx.length, 1, 'only one approximate frame');
  assert.equal(r.all.find((c) => c.family === 'تارا').approx, true);
  assert.equal(r.all.find((c) => c.family === 'پراید 131'), undefined, '4 ads: no frame');
  assert.ok(!r.cars.some((c) => c.kind === 'fixed' && c.approx), 'the pool only has sure models');
});

test('buyers\' demand (leads) makes a model «تازه»', () => {
  const posts = base();
  const demand = [{ label: 'شاهین', keys: [], n: 3 }];
  const r = pick(posts, {}, { demand });
  assert.ok(r.cars.some((c) => c.family === 'شاهین' && c.kind === 'fresh'), 'the asked-for model is in');
});
