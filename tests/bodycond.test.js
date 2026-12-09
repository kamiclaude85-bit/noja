/* Body condition set by hand: it survives a re-scan and changes the usual price. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const D = require('../src/deals');
const P = require('../src/parser');

const post = (token, price) => ({ token, title: 'پژو ۲۰۶ تیپ ۲', brand: 'پژو 206 تیپ ۲', year: 1397, mileage: 100000, body: 'سالم و بی‌خط و خش', engine: 'سالم', seller: 'personal', description: '', price });

test('a manual tag survives a re-scan, can be cleared, and only takes the five values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-body-'));
  const store = new Store(dir);
  store.rememberAd(post('tag1', 500e6), 'k');
  store.applyCrm('tag1', { action: 'bodyCondition', value: 'full_paint' });
  assert.equal(store.db.ads.tag1.crm.bodyCondition, 'full_paint');
  assert.ok(store.db.ads.tag1.crm.bodyConditionAt > 0);
  store.rememberAd({ ...post('tag1', 480e6), description: 'بدون رنگ، سالم' }, 'k'); // the bot reads it again, new price and text
  assert.equal(store.db.ads.tag1.crm.bodyCondition, 'full_paint', 'the re-scan did not touch it');
  assert.equal(store.db.ads.tag1.post.price, 480e6);
  assert.throws(() => store.applyCrm('tag1', { action: 'bodyCondition', value: 'bad' }), /نامعتبر/);
  store.applyCrm('tag1', { action: 'bodyCondition', value: '' });
  assert.equal(store.db.ads.tag1.crm.bodyCondition, undefined);
  assert.equal(store.db.ads.tag1.crm.bodyConditionAt, undefined);
  store.flush();
});

test('the manual value wins over the text and moves the usual price of the model', () => {
  const ad = (token, price, crm) => ({ post: post(token, price), crm: crm || null, priceHistory: [{ t: Date.now(), price }], firstSeenAt: Date.now(), lastSeenAt: Date.now(), lastReadAt: Date.now() });
  const rec = (tagged) => [ad('a', 500e6), ad('b', 505e6), ad('c', 495e6), ad('d', 510e6), ad('e', 502e6), ad('x', 400e6, tagged ? { stage: 'new', notes: [], calls: [], bodyCondition: 'full_paint' } : null)];
  const market = (tagged) => {
    const posts = rec(tagged).map((a) => D.marketPost(a, []));
    return [posts, D.computeDeals(posts, {})];
  };
  const [pa, da] = market(false); // 400 is read as a clean car: it pulls the usual price down
  const [pb, db] = market(true); // 400 is a repainted car: as if clean it is dearer, so the usual price goes up
  const usual = (posts, deals, t) => { const d = deals.get(t); return d && (d.expected || d.market || d.usual); };
  assert.equal(P.bodyCondition(pb[5]).manual, 'full_paint');
  assert.equal(P.bodyCondition(pb[5]).level, 'full');
  assert.ok(usual(pa, da, 'a') != null && usual(pb, db, 'a') != null, 'both have a usual price: ' + JSON.stringify(Object.keys(da.get('a') || {})));
  assert.ok(usual(pb, db, 'a') > usual(pa, da, 'a'), `the usual price went up: ${usual(pa, da, 'a')} → ${usual(pb, db, 'a')}`);
  // the text says «تمام‌رنگ» but the hand says clean: clean wins
  assert.equal(P.bodyCondition({ ...post('t', 1), description: 'تمام رنگ است', bodyManual: 'clean' }).level, 'clean');
  assert.equal(P.bodyCondition({ ...post('t', 1), description: 'عکس کارشناسی در گالری' }).sheet, true);
});
