/*
 * Phase 4 — seller cars matched with paid buyers (host/lib/sellmatch.php), on a real PHP server with made-up data:
 *   price band edges (same as the JS priceBand), city / model mismatch, an unpaid buyer gets nothing, a pair is made once,
 *   a price drop re-opens it once, a seller never pays or reaches the finance pages, expert A never sees expert B's matches.
 *
 *   node tests/match4.test.js        (needs PHP; PHP_BIN if it is not on the PATH)
 */
'use strict';

require('./csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8148;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIB = (f) => path.join(ROOT, 'host', 'lib', f).replace(/\\/g, '/');

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}

async function main() {
  const php = findPhp();
  if (!php) { console.log('match4 skipped: PHP not found (set PHP_BIN)'); return; }

  // the PHP price band is the JS one (edges included)
  const M = require(path.join(ROOT, 'src', 'leadmatch.js'));
  const wants = [{ priceMax: 2e9 }, { priceMax: 2e9, priceMin: 1.5e9 }, { priceMax: 1e8 }, { priceMax: 1e10 }, { priceMin: 1e9 }, { priceMax: 5e9 }, {}];
  const phpBand = JSON.parse(execFileSync(php, ['-r', `define('RADYAB', 1); require '${LIB('sellmatch.php')}'; foreach (json_decode(stream_get_contents(STDIN), true) as $w) $o[] = sm_band($w); echo json_encode($o);`], { input: JSON.stringify(wants), encoding: 'utf8' }));
  wants.forEach((w, i) => { const j = M.priceBand(w); assert.deepEqual([phpBand[i].lo, phpBand[i].hi], [j.lo, j.hi], 'PHP band = JS band for ' + JSON.stringify(w)); });

  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-host.js')], { stdio: 'ignore' });
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-match4-'));
  fs.cpSync(path.join(ROOT, 'dist', 'radyab-host'), site, { recursive: true });
  const server = spawn(php, ['-d', 'display_errors=1', '-S', `127.0.0.1:${PORT}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await (await fetch(BASE)).text(); break; } catch (_) { await sleep(100); } }
    const call = async (cookie, method, p, body) => {
      const r = await fetch(BASE + p.replace(/^\//, ''), { method, headers: { cookie: cookie || '' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      assert.ok(!/<b>(Warning|Notice|Deprecated|Fatal error)<\/b>/.test(text), 'PHP warning in ' + method + ' ' + p + ': ' + text.slice(0, 200));
      let json = {}; try { json = JSON.parse(text); } catch (_) { /* empty */ }
      return { status: r.status, json, text };
    };
    const login = async (user, pass) => {
      const r = await fetch(`${BASE}api/session`, { method: 'POST', body: JSON.stringify({ user, pass }) });
      return { json: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
    };
    await (await fetch(`${BASE}setup.php`, { method: 'POST', body: new URLSearchParams({ user: 'owner', pass: 'owner-pass-123', pass2: 'owner-pass-123' }) })).text();
    const O = (await login('owner', 'owner-pass-123')).cookie;
    const mk = async (username, role, name) => {
      const r = await call(O, 'POST', '/api/users', { username, role, name });
      const l = await login(username, r.json.tempPassword);
      await call(l.cookie, 'POST', '/api/me/password', { old: r.json.tempPassword, new: 'a-good-pass-1' });
      return { cookie: (await login(username, 'a-good-pass-1')).cookie, id: r.json.user.id, name };
    };
    const A = await mk('expertA', 'sales', 'کارشناس الف');
    const B = await mk('expertB', 'sales', 'کارشناس ب');

    let ph = 0;
    const KEYS = ['peugeot-206'];
    const mkLead = async (set) => {
      const r = await call(O, 'POST', '/api/leads', { set: { phone: `0912333000${++ph}`, ...set } });
      assert.ok(r.json.lead, 'create ' + r.text.slice(0, 200));
      return r.json.lead.id;
    };
    const assign = (id, u) => call(O, 'POST', `/api/leads/${id}`, { patch: { set: { assignedTo: u.id } } });
    const paid = async (id) => {
      const r = await call(O, 'POST', `/api/leads/${id}/pay`, { kind: 'prepay', amount: 10000000, date: '' });
      const p = r.json.lead.payments.slice(-1)[0];
      await call(O, 'POST', `/api/leads/${id}/pay/${p.id}`, { action: 'confirm' });
    };
    const buyer = async (u, want, pay = true) => {
      const id = await mkLead({ name: 'خریدار ' + ph, type: 'buyer', want: { models: [{ label: 'پژو ۲۰۶', keys: KEYS }], priceMax: 2e9, ...want } });
      await assign(id, u);
      if (pay) await paid(id);
      return id;
    };
    const car = (price, extra = {}, city = 'تهران') => mkLead({ name: 'فروشنده ' + ph, type: 'seller', city, own: { model: 'پژو ۲۰۶', keys: KEYS, year: 1396, km: 80000, price, status: 'available', ...extra } });
    const matches = async (ck, q = '') => (await call(ck, 'GET', `/api/seller-matches${q}`)).json.matches || [];
    const idsOf = (list) => list.map((m) => m.sellerId).sort();

    // ---- price band edges: budget exactly 2B → [1.96B, 2.04B], inclusive ----
    const bA = await buyer(A, {});
    const cars = {};
    for (const [k, p] of [['hiIn', 2.04e9], ['hiOut', 2.04e9 + 1], ['loIn', 1.96e9], ['loOut', 1.96e9 - 1], ['exact', 2e9]]) cars[k] = await car(p);
    const got = idsOf(await matches(O, `?buyer=${bA}`));
    assert.deepEqual(got, [cars.hiIn, cars.loIn, cars.exact].sort(), 'only cars inside the band match (edges included)');

    // ---- mismatches ----
    const wrongModel = await mkLead({ name: 'فروشندهٔ دنا', type: 'seller', city: 'تهران', own: { model: 'دنا', keys: ['dena'], year: 1400, price: 2e9, status: 'available' } });
    const noPrice = await mkLead({ name: 'بدون قیمت', type: 'seller', city: 'تهران', own: { model: 'پژو ۲۰۶', keys: KEYS, year: 1396 } });
    const bTab = await buyer(A, { visitCity: 'تبریز' });
    assert.ok(!idsOf(await matches(O, `?buyer=${bTab}`)).length, 'a buyer who wants Tabriz gets no Tehran car');
    assert.ok(!idsOf(await matches(O, `?buyer=${bA}`)).includes(wrongModel), 'another model does not match');
    assert.ok(!idsOf(await matches(O, `?buyer=${bA}`)).includes(noPrice), 'a car with no price is not offered');
    const bYear = await buyer(A, { yearMin: 1400 });
    assert.ok(!idsOf(await matches(O, `?buyer=${bYear}`)).includes(cars.exact), 'year 1396 is below the wanted 1400');
    const bKm = await buyer(A, { kmMax: 50000 });
    assert.ok(!idsOf(await matches(O, `?buyer=${bKm}`)).length, 'km 80,000 is above the wanted 50,000');

    // ---- an unpaid buyer gets nothing; after the prepay he gets the cars (the buyer side of the hook) ----
    const bUnpaid = await buyer(A, {}, false);
    assert.equal((await matches(O, `?buyer=${bUnpaid}`)).length, 0, 'unpaid buyer: no seller matches');
    await paid(bUnpaid);
    assert.deepEqual(idsOf(await matches(O, `?buyer=${bUnpaid}`)), [cars.hiIn, cars.loIn, cars.exact].sort(), 'after the prepay he is matched');

    // ---- one pair, once: editing the car again changes nothing; a dismissed pair stays dismissed ----
    const key = `?buyer=${bA}`;
    await call(O, 'POST', `/api/seller-matches/${bA}/${cars.exact}`, { status: 'dismissed' });
    for (let i = 0; i < 3; i++) await call(O, 'POST', `/api/leads/${cars.exact}`, { patch: { set: { city: 'تهران', request: 'ویرایش ' + i } } });
    let list = await matches(O, key);
    assert.equal(list.filter((m) => m.sellerId === cars.exact).length, 1, 'still one row for the pair');
    assert.equal(list.find((m) => m.sellerId === cars.exact).status, 'dismissed', 'an edit does not re-open a dismissed pair');

    // ---- a price drop re-opens it once ----
    const setPrice = (id, p) => call(O, 'POST', `/api/leads/${id}`, { patch: { set: { own: { model: 'پژو ۲۰۶', keys: KEYS, year: 1396, km: 80000, price: p, status: 'available' } } } });
    await setPrice(cars.exact, 1.99e9);
    list = await matches(O, key);
    const re = list.find((m) => m.sellerId === cars.exact);
    assert.equal(re.status, 'new'); assert.equal(re.reopened, true, 'price drop re-opens the dismissed pair');
    await call(O, 'POST', `/api/seller-matches/${bA}/${cars.exact}`, { status: 'offered' });
    await setPrice(cars.exact, 1.97e9);
    assert.equal((await matches(O, key)).find((m) => m.sellerId === cars.exact).status, 'offered', 'a second drop does not re-open again');
    // a price RISE never re-opens; 2.04B → 2.03B is a drop, so it re-opens (once)
    await call(O, 'POST', `/api/seller-matches/${bA}/${cars.loIn}`, { status: 'seen' });
    await setPrice(cars.loIn, 1.97e9);
    assert.equal((await matches(O, key)).find((m) => m.sellerId === cars.loIn).status, 'seen', 'a price rise does not re-open');
    await call(O, 'POST', `/api/seller-matches/${bA}/${cars.hiIn}`, { status: 'seen' });
    await setPrice(cars.hiIn, 2.03e9);
    assert.equal((await matches(O, key)).find((m) => m.sellerId === cars.hiIn).status, 'new', 'a drop re-opens');
    // a reserved car leaves the offers
    await call(O, 'POST', `/api/leads/${cars.loIn}`, { patch: { set: { own: { model: 'پژو ۲۰۶', keys: KEYS, year: 1396, km: 80000, price: 1.97e9, status: 'reserved' } } } });
    assert.ok(!idsOf(await matches(O, key)).includes(cars.loIn), 'a reserved car is not offered');

    // ---- a seller never pays and never reaches the finance pages ----
    const s0 = cars.hiOut;
    assert.ok((await call(O, 'POST', `/api/leads/${s0}/pay`, { kind: 'prepay', amount: 1000000 })).status >= 400, 'no payment for a seller');
    assert.ok((await call(O, 'POST', `/api/leads/${s0}/trade`, { finalPrice: 2000000000 })).status >= 400, 'no trade for a seller');
    assert.ok((await call(O, 'POST', `/api/leads/${s0}/settle`, {})).status >= 400, 'no settle for a seller');
    const rep = await call(O, 'GET', '/api/finance/report');
    const rec = await call(O, 'GET', '/api/finance/receivables');
    const sellerIds = Object.values(cars).concat([wrongModel, noPrice]);
    assert.ok(!sellerIds.some((id) => rep.text.includes(id) || rec.text.includes(id)), 'no seller in the report or the receivables');

    // ---- expert A never sees expert B's matches ----
    const bB = await buyer(B, {});
    const mA = await matches(A.cookie); const mB = await matches(B.cookie);
    assert.ok(mA.length && mB.length, 'each expert has matches');
    assert.ok(mA.every((m) => [bA, bTab, bYear, bKm, bUnpaid].includes(m.buyerId)) && !mA.some((m) => m.buyerId === bB), 'A sees only his own buyers');
    assert.ok(mB.every((m) => m.buyerId === bB), 'B sees only his own buyer');
    assert.equal((await matches(A.cookie, `?buyer=${bB}`)).length, 0, 'A asks for the other expert buyer by id: nothing');
    assert.ok((await call(A.cookie, 'POST', `/api/seller-matches/${bB}/${cars.exact}`, { status: 'dismissed' })).status >= 400, 'A cannot change the other expert pair');
    assert.notEqual((await matches(O, `?buyer=${bB}`)).find((m) => m.sellerId === cars.exact).status, 'dismissed', 'and it did not change');
    // the car shown to an expert carries no phone or name of its owner; the summary is for managers only
    assert.ok(!/0912333|"phone"/.test(JSON.stringify(mB)), 'no seller phone in the matches');
    assert.equal((await call(A.cookie, 'GET', '/api/seller-matches/summary')).status, 403);
    const sum = (await call(O, 'GET', '/api/seller-matches/summary')).json;
    assert.ok(sum.newToday > 0 && typeof sum.visitsToday === 'number', 'summary for the manager card');
    // a visit made from a match is counted
    const vv = await call(O, 'POST', '/api/leads/visits', { leadId: bB, at: Date.now() + 864e5, carTitle: 'پژو ۲۰۶', fromMatch: cars.exact });
    assert.equal(vv.status, 200);
    assert.equal((await call(O, 'GET', '/api/seller-matches/summary')).json.visitsToday, 1);
  } finally {
    try { server.kill(); } catch (_) { /* gone */ }
  }
}

main().then(() => console.log('match4 OK'), (e) => { console.log(e && e.stack || e); process.exit(1); });
