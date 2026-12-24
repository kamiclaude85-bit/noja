'use strict';
// Market names («سراتو YD»): suggestion, model and years, every source, lead search.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/parser');
const LP = require('../src/leadparse');
const LM = require('../src/leadmatch');
const { cleanCriteria } = require('../src/server');

const ad = (brand, year, title = brand) => ({ brand, title, year });
const YD = () => P.marketName('سراتو YD');

test('«سراتو» suggests YD; the whole name in any spelling is that row', () => {
  for (const q of ['سراتو', 'سراتو yd', 'سراتو وای دی', 'کیا سراتو']) assert.deepEqual(P.marketSuggest(q).map((e) => e.name), ['سراتو YD'], q);
  assert.equal(P.marketLabel(YD()), 'کیا سراتو YD (۲۰۱۴–۲۰۱۸)');
  assert.equal(P.marketName(P.marketLabel(YD())).name, 'سراتو YD');
  assert.equal(P.marketName('سراتو'), null); // a plain name is never turned into a generation
  assert.equal(P.marketName('سراتو مونتاژ'), null);
});

test('YD is the imported model of 2014–2018: no assembled car, no coupe', () => {
  assert.ok(P.marketMatch(ad('کیا سراتو 2000cc', 2016), YD()));
  assert.ok(P.marketMatch(ad('کیا سراتو', 1395), YD())); // a Persian year inside the range
  assert.ok(!P.marketMatch(ad('کیا سراتو مونتاژ 2000cc', 2016), YD()));
  assert.ok(!P.marketMatch(ad('کیا سراتو', 2016, 'سراتو کوپه'), YD()));
  assert.ok(!P.marketMatch(ad('کیا سراتو', 2012), YD()));
});

test('a narrower range typed by the user wins; a range that misses the name is refused', () => {
  assert.deepEqual(P.marketYears(YD(), 2015, 2016), { min: 2015, max: 2016 });
  assert.deepEqual(P.marketYears(YD(), 1395, null), { min: 2016, max: 2018 });
  assert.deepEqual(P.marketYears(YD(), 2010, 2020), { min: 2014, max: 2018 });
  assert.equal(P.marketYears(YD(), 2020, null), null);
});

test('the bot keeps the rule on every source; an older saved search with the name too', () => {
  const only = { models: ['کیا سراتو'], yearMin: 2014, yearMax: 2018, not: ['کوپه'] };
  for (const source of ['divar', 'bama', 'hamrah', 'k45']) {
    for (const c of [cleanCriteria({ source, query: 'کیا سراتو', yearMin: 2014, yearMax: 2018, only }), { source, query: 'سراتو YD' }]) {
      const lim = P.limitsOf(c);
      assert.equal(P.offReason(ad('کیا سراتو', 2016), null, lim), null, source);
      assert.equal(P.offReason(ad('کیا سراتو مونتاژ', 2016), null, lim), 'model', source);
      assert.equal(P.offReason(ad('کیا سراتو', 2012), null, lim), 'range', source);
    }
  }
});

test('lead search: «سراتو YD» in a request and in the matching', () => {
  const [m] = LP.findModels(LP.norm('سراتو YD میخوام')).models;
  assert.deepEqual([m.keys, m.yearMin, m.yearMax], [['کیا سراتو'], 2014, 2018]);
  const posts = [['a', 'کیا سراتو', 2016], ['b', 'کیا سراتو مونتاژ', 2016], ['c', 'کیا سراتو', 2012]]
    .map(([token, brand, year]) => ({ token, brand, title: brand, year, price: 2e9, lastSeenAt: Date.now(), firstSeenAt: Date.now() }));
  const r = LM.matchLead({ type: 'buyer', want: { models: [m] } }, posts, new Map());
  assert.deepEqual(r.items.map((x) => x.token), ['a']);
});

test('a saved name is used by everyone and checked before it is kept', () => {
  const row = { id: 'M1', name: 'النترا MD', models: ['هیوندای النترا'], yearMin: '2011', yearMax: '2016' };
  P.setMarketNames([row, { name: 'x', models: [], yearMin: 1, yearMax: 2 }]);
  assert.equal(P.marketName('النترا md').yearMin, 2011);
  assert.equal(P.cleanMarketName({ ...row, yearMin: 2017 }), null);
  P.setMarketNames([]);
  assert.equal(P.marketName('النترا md'), null);
});

test('YD drops an ad that says «مونتاژ» or «سایپا» in its title, model or description', () => {
  const only = { models: ['کیا سراتو'], yearMin: 2014, yearMax: 2018, not: ['کوپه'], never: ['مونتاژ', 'سایپا'] };
  for (const source of ['divar', 'bama', 'hamrah', 'k45']) {
    const lim = P.limitsOf(cleanCriteria({ source, query: 'کیا سراتو', yearMin: 2014, yearMax: 2018, only }));
    for (const p of [ad('کیا سراتو', 2016, 'سراتو سایپا'), { ...ad('کیا سراتو', 1395), description: 'مونتاژ داخل' }, { ...ad('کیا سراتو', 2016), model: 'سراتو مونتاژ' }]) {
      assert.equal(P.offReason(p, null, lim), 'model', source);
      assert.equal(P.marketMatch(p, YD()), false, 'the panel filter');
    }
  }
});

test('a Persian year is converted for a market name: the bot and the panel filter agree', () => {
  const only = { models: ['کیا سراتو'], yearMin: 2014, yearMax: 2018, not: ['کوپه'] };
  const c = cleanCriteria({ query: 'کیا سراتو', yearMin: 2014, yearMax: 2018, only });
  for (const [year, ok] of [[1392, false], [1393, true], [1397, true], [1398, false], [2013, false], [2016, true]]) {
    const p = ad('کیا سراتو', year);
    assert.equal(P.matchesCriteria(p, c), ok, `bot ${year}`);
    assert.equal(P.offReason(p, null, P.limitsOf(c)) === null, ok, `bot limits ${year}`);
    assert.equal(P.marketMatch(p, YD()), ok, `panel ${year}`);
  }
  // another Western-year search stays Western only
  assert.equal(P.matchesCriteria(ad('کیا سراتو', 1395), { query: 'کیا سراتو', yearMin: 2014, yearMax: 2018 }), false);
});
