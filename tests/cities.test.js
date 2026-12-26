'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const P = require('../src/parser');
const M = require('../src/leadmatch');
const { Store } = require('../src/store');
const { cleanCriteria } = require('../src/server');
const { searchKey } = require('../src/scanner');
const { entries } = require('../src/catalog');

test('several cities: one site address, kept in the criteria and the search key', () => {
  const c = cleanCriteria({ query: 'پژو ۲۰۶', city: 'karaj', cities: ['karaj', 'tehran', 'karaj'] });
  assert.deepEqual([c.city, c.cities], ['karaj', ['karaj', 'tehran']]);
  assert.equal(P.divarCarUrl(c.cities, 'peugeot/206', ''), 'https://divar.ir/s/iran/car/peugeot/206?cities=2%2C1');
  assert.match(P.buildSearchUrl(c), /\/s\/iran\/car\?.*cities=2%2C1/);
  assert.equal(searchKey(c), searchKey({ ...c, cities: ['tehran', 'karaj'] }));
  assert.notEqual(searchKey(c), searchKey({ ...c, cities: undefined }));
  // Bama has one city in its address: a search per city, each with its own ads
  const bama = (city) => searchKey(cleanCriteria({ source: 'bama', query: 'پژو ۲۰۶', city, byCity: true }));
  assert.notEqual(bama('karaj'), bama('tehran'));
  // «همهٔ شهرها» is alone
  assert.deepEqual([cleanCriteria({ cities: ['tehran', 'iran'] }).city, cleanCriteria({ cities: ['tehran', 'iran'] }).cities], ['iran', undefined]);
});

test("an ad's city is stored, and only the chosen cities are offered", () => {
  assert.equal(P.adCity({ subtitle: 'پریروز در تربت‌حیدریه، فردوسی' }), 'تربت‌حیدریه');
  assert.equal(P.adCity({ subtitle: '۲ ساعت پیش در تهران، نارمک' }), 'تهران');
  assert.equal(P.adCity({ subtitle: 'در فرصت طلایی' }), '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-city-'));
  fs.writeFileSync(path.join(dir, 'ads.json'), JSON.stringify({ ads: { old: { firstSeenAt: 1, post: { token: 'old', title: 'x', subtitle: 'دیروز در مشهد، وکیل‌آباد' } } }, searches: {} }));
  const store = new Store(dir);
  assert.equal(store.db.ads.old.post.city, 'مشهد');
  const ad = (token, city) => ({ token, brand: 'پژو ۲۰۶ تیپ ۲', title: 'پژو ۲۰۶', year: 1398, price: 6e8, subtitle: `دیروز در ${city}`, seller: 'personal', lastSeenAt: Date.now(), firstSeenAt: Date.now() });
  const posts = [ad('teh', 'تهران'), ad('tab', 'تبریز')];
  const want = { models: [{ label: 'پژو ۲۰۶', keys: [P.modelOf(posts[0]).key] }] };
  const got = (opts) => M.matchCase(want, posts, new Map(), opts).items.map((x) => x.token).sort();
  assert.deepEqual(got(), ['teh']); // Tehran unless other cities are chosen
  assert.deepEqual(got({ cities: ['تبریز'] }), ['tab']);
  assert.deepEqual(got({ cities: null }), ['tab', 'teh']);
});

test('a name the site has an official trim for is searched in that category first', () => {
  const items = entries(require('../public/divar-cars.json').brands);
  for (const [name, key] of [['سراتو YD', 'Kia%20Cerato%20YD%20automatic-2000cc'], ['سراتو YD فیس‌لیفت', 'Kia%20Cerato%20YD%20Facelift%20automatic-2000cc']]) {
    const own = P.officialTrims(P.marketName(name), items);
    assert.deepEqual(own.map((x) => x.path), [`?brand_model=${key}`], name);
    assert.match(P.divarCarUrl('tehran', own[0].path, ''), new RegExp(`/s/tehran/car\\?brand_model=Kia\\+Cerato`));
  }
  assert.deepEqual(P.officialTrims(P.marketName('سراتو سایپا'), items), []);
});
