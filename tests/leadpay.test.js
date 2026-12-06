/*
 * Phase 2A: the buyer path. (a) a stage after «منتظر پیش‌پرداخت» is blocked without a payment, (b) old stage keys map,
 * (c) the refundable amount, (d) an unpaid lead gets no auto-search and at most 10 personal ads.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/deals');
const M = require('../src/leadmatch');
const L = require('../src/leads');

const NOW = Date.UTC(2026, 10, 29, 12);
const DAY = 864e5;
const LIFE = D.cleanLife(null);
const lead = (extra = {}) => ({ id: 'L00000000000001', type: 'buyer', stage: 'await_pay', notes: [], ...extra });

test('(a) active and later stages are blocked without a confirmed payment or a contract', () => {
  const blocked = L.act(lead(), 'stage', { stage: 'active' }, NOW);
  assert.equal(blocked.patch, null);
  assert.equal(blocked.blocked, true);
  assert.match(blocked.msg, /پیش‌پرداخت/);
  assert.equal(L.act(lead({ payments: [{ kind: 'prepay', status: 'pending', amount: 1 }] }), 'stage', { stage: 'visit' }, NOW).blocked, true, 'pending is not enough');
  assert.equal(L.act(lead({ stage: 'new' }), 'adv', {}, NOW).patch.set.stage, 'feasibility', 'the early stages stay free');
  assert.equal(L.act(lead({ stage: 'feasibility' }), 'adv', {}, NOW).patch.set.stage, 'await_pay');
  assert.equal(L.act(lead(), 'adv', {}, NOW).blocked, true, '«next» from await_pay is blocked too');
  const paid = L.act(lead({ payments: [{ kind: 'prepay', status: 'confirmed', amount: 10e6 }] }), 'stage', { stage: 'active' }, NOW);
  assert.equal(paid.patch.set.stage, 'active');
  assert.equal(L.act(lead({ contractSigned: true }), 'stage', { stage: 'inspect' }, NOW).patch.set.stage, 'inspect', 'an in-person contract counts');
});

test('(b) old buyer keys map on read; seller keys and closed rules', () => {
  assert.equal(L.normStage('needs'), 'feasibility');
  assert.equal(L.normStage('sent'), 'active');
  assert.equal(L.normStage('deal'), 'settled');
  assert.equal(L.normStage('visit'), 'visit');
  assert.equal(L.normStage('priced'), 'priced');
  assert.equal(L.stageLabel({ type: 'buyer', stage: 'needs' }), 'امکان‌سنجی');
  assert.equal(L.stageLabel({ type: 'buyer', stage: 'deal' }), 'تسویه شد');
  assert.equal(L.isClosed({ stage: 'settled' }), true);
  assert.equal(L.isClosed({ stage: 'deal' }), true);
  assert.equal(L.isClosed({ stage: 'active' }), false);
  assert.equal(L.isOpen({ type: 'buyer', stage: 'settled' }), false);
  assert.ok(L.stagesOf('seller').some((s) => s[0] === 'priced'));
});

test('(c) refundable = confirmed prepay/fee − refunds − the value of the services done, never below 0', () => {
  const items = [{ code: 'P1', kind: 'pct_price', value: 1.5, prepay: 10e6 }, { code: 'K1', kind: 'fixed', value: 3e6, prepay: 0 }];
  const pays = [{ kind: 'prepay', status: 'confirmed', amount: 10e6 }, { kind: 'prepay', status: 'pending', amount: 5e6 }, { kind: 'prepay', status: 'rejected', amount: 7e6 }];
  assert.equal(L.refundable({ payments: pays }, items), 10e6, 'only the confirmed one counts');
  assert.equal(L.refundable({ payments: pays, servicesDone: [{ code: 'K1' }] }, items), 7e6, 'a fixed service costs its price-list value');
  assert.equal(L.refundable({ payments: pays, servicesDone: [{ code: 'K1', cost: 4e6 }] }, items), 6e6, 'its own cost wins');
  assert.equal(L.refundable({ payments: [...pays, { kind: 'refund', status: 'confirmed', amount: 2e6 }] }, items), 8e6);
  assert.equal(L.refundable({ payments: pays, servicesDone: [{ code: 'K1', cost: 99e6 }] }, items), 0, 'never below 0');
  assert.equal(L.refundable({}, items), 0);
});

// ---- (d) the bot ----
const base = { brand: 'پژو 206 تیپ ۲', year: 1397, body: 'سالم و بی‌خط و خش', engine: 'سالم', chassis: 'سالم', seller: 'personal', description: '', mileage: 100000, gearbox: 'دنده ای' };
let n = 0;
const car = (priceM, extra = {}) => { n++; const token = `t${String(n).padStart(4, '0')}`; return { ...base, token, title: `پژو ۲۰۶ تیپ ۲ مدل ۱۳۹۷ (${n})`, url: `https://divar.ir/v/x/${token}`, price: priceM * 1e6, lastSeenAt: NOW - 3600e3, firstSeenAt: NOW - 2 * DAY, ...extra }; };

test('(d) an unpaid buyer gets no auto-search and at most 10 personal ads; a paid one keeps the full list', () => {
  const posts = [];
  for (let i = 0; i < 14; i++) posts.push(car(700 + i));
  for (let i = 0; i < 4; i++) posts.push(car(690 + i, { seller: 'dealer' }));
  const deals = D.computeDeals(posts, { now: NOW, life: LIFE });
  const want = { models: [{ label: 'پژو 206', keys: ['پژو 206'] }], exclude: [], colors: [], body: [], noBody: [], origin: [], priceMin: 1, priceMax: 900e6, yearMin: 1397, yearMax: 1397 };
  const run = (extra) => M.matchLead({ id: 'L00000000000002', type: 'buyer', want, ...extra }, posts, deals, { now: NOW, life: LIFE, limit: 30 });

  const free = run({ stage: 'new', paid: false });
  assert.ok(free.items.length > 0 && free.items.length <= 10, `at most 10 (got ${free.items.length})`);
  assert.ok(free.items.every((x) => x.post.seller !== 'dealer'), 'personal ads only');
  assert.equal(M.fullAccess({ stage: 'new', paid: false }), false);
  assert.equal(M.fullAccess({ stage: 'await_pay', paid: false }), false);
  assert.equal(M.fullAccess({ stage: 'active', paid: false }), false, 'a stage alone is not enough');
  assert.equal(M.fullAccess({ stage: 'feasibility', paid: true }), false, 'paid but not yet active');

  const full = run({ stage: 'active', paid: true });
  assert.ok(full.items.length > 10, 'the paid buyer keeps the full list');
  assert.ok(full.items.some((x) => x.post.seller === 'dealer'));
  assert.equal(M.fullAccess({ stage: 'sent', paid: true }), true, 'the old key «sent» = active');
  assert.equal(M.fullAccess({ stage: 'visit', paid: true }), true);
  assert.equal(M.fullAccess({ stage: 'inspect', paid: true }), true);

  // the payload for the host: closed buyers are skipped; the unpaid get the short list
  const payload = M.matchesPayload([{ id: 'LA', type: 'buyer', want, stage: 'new', paid: false }, { id: 'LB', type: 'buyer', want, stage: 'settled', paid: true }], posts, deals, { now: NOW, life: LIFE });
  assert.ok(payload.LA.tokens.length <= 10);
  assert.equal(payload.LB, undefined, 'a settled buyer is closed');
});
