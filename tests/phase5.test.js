/*
 * Phase 5 — contacts bank, bulk SMS and the external lead source with a percent share (host/lib/contacts.php, finance.php).
 * Real PHP server, made-up data. The SMS sender is STUBBED (env RADYAB_SMS_STUB = a file): no real SMS is ever sent.
 *   node tests/phase5.test.js        (needs PHP; PHP_BIN if it is not on the PATH)
 */
'use strict';

require('./csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8149;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIB = (f) => path.join(ROOT, 'host', 'lib', f).replace(/\\/g, '/');
let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const fin = (php, input, code) => JSON.parse(execFileSync(php, ['-r', `define('RADYAB', true); require '${LIB('jalali.php')}'; require '${LIB('finance.php')}'; $in = json_decode(stream_get_contents(STDIN), true); ${code}`], { input: JSON.stringify(input), encoding: 'utf8' }));

// ---------- the money math without a server ----------
function mathPart(php) {
  const ms = (y, m, d) => Date.UTC(y, m - 1, d, 8, 0, 0);
  const ITEMS = [{ code: 'P1', title: 'پکیج', kind: 'pct_price', value: 1.5 }, { code: 'K1', title: 'کارنامه', kind: 'fixed', value: 3000000, passThrough: true }];
  const FUNDS = [['f1', 15], ['f2', 10], ['f3', 15], ['f4', 30], ['f5', 30]].map(([id, pct]) => ({ id, name: id, pctHist: [{ from: '1405/09', pct }], pct, target: 0, partner: '', retiredFrom: '' }));
  const pp = (kind, amount, date) => ({ id: Math.random().toString(16).slice(2, 10), kind, amount, date, status: 'confirmed' });
  const deal = (id, extra = {}) => ({ id, name: id, type: 'buyer', stage: 'sale', assignedTo: 'uA', assignedToName: 'الف', services: [{ code: 'P1', qty: 1 }, { code: 'K1', qty: 1 }], finalPrice: 5e9, saleDate: '1405/09/20', saleAt: ms(2026, 12, 11),
    payments: [pp('prepay', 10000000, '1405/09/10'), pp('fee', 68000000, '1405/10/05')], ...extra });
  const code = `$pct = function ($u, $m) { return 30.0; };
    $src = function ($id, $m) use ($in) { $b = 0; foreach ($in['src'][$id] ?? [] as $x) if ($x[0] <= $m) $b = $x[1]; return (float) $b; };
    $mk = fn($leads, $s, $m) => fin_report_data(['leads' => $leads, 'items' => $in['items'], 'funds' => $in['funds'], 'pctOf' => $pct, 'srcPctOf' => $s, 'sources' => ['S1' => 'منبع'], 'ledger' => $in['ledger'] ?? [], 'users' => ['uA' => 'الف'], 'today' => '1406/01/20'], $m);
    $out = []; foreach ($in['months'] as $m) { $r = $mk($in['leads'], $in['useSrc'] ? $src : null, $m); unset($r['receivables']); $out[$m] = $r; }
    echo json_encode(['out' => $out, 'deal' => fin_deal($in['leads'][0], $in['items'], $pct, $in['useSrc'] ? $src : null)]);`;
  const run = (leads, src, months, useSrc = true, ledger = []) => fin(php, { leads, items: ITEMS, funds: FUNDS, src, months, useSrc, ledger }, code);
  const sum = (d, k) => d.events.reduce((s, e) => s + e[k], 0);

  // 5% base is the fee income of the non-pass-through services: 1.5% of 5B = 75M (the 3M karnameh is left out)
  const D = deal('D1', { leadSource: 'S1' });
  const r = run([D], { S1: [['1405/09', 10]] }, ['1405/09', '1405/10']);
  eq([r.deal.income, r.deal.expert, r.deal.source, r.deal.profit], [78000000, 22500000, 7500000, 48000000], 'income − expert − source = profit; karnameh is not in the base');
  eq([sum(r.deal, 'source'), sum(r.deal, 'expert'), sum(r.deal, 'profit'), sum(r.deal, 'income')], [7500000, 22500000, 48000000, 78000000], 'the events add up to the deal');
  const profit = ['1405/09', '1405/10'].reduce((s, m) => s + r.out[m].summary.grossProfit, 0);
  eq(profit, 48000000, 'the months add up to the deal profit');
  for (const m of ['1405/09', '1405/10']) {
    eq(r.out[m].funds.reduce((s, f) => s + f.share, 0), r.out[m].summary.grossProfit, `funds split the REDUCED profit of ${m} exactly`);
    ok(r.out[m].summary.sourceShares >= 0, 'summary has the source line');
  }
  eq(r.out['1405/09'].summary.sourceShares + r.out['1405/10'].summary.sourceShares, 7500000, 'summary source shares');
  eq(r.out['1405/10'].sources[0].earnedAll, 7500000, 'source statement: earned to the end of 10');
  eq(r.out['1405/09'].sources[0].deals.length, 1, 'statement lists the deal in its month');

  // default 0 / no source / source without a pct: the same numbers as before the phase
  const plain = run([deal('D1')], {}, ['1405/09', '1405/10'], false);
  const zero = run([deal('D1', { leadSource: 'S1' })], {}, ['1405/09', '1405/10']);
  const strip = (x) => JSON.stringify(x, (k, v) => (k === 'sources' || k === 'sourceShares' || k === 'source' || k === 'sourceId' ? undefined : v));
  eq(strip(zero.out), strip(plain.out), 'a source with pct 0 (the default) changes no number');
  eq(strip(zero.deal), strip(plain.deal), '… nor the deal');
  eq(zero.deal.source, 0, 'share is 0');

  // the pct of the SALE month (like the experts): a rise from 11 does not touch a deal sold in 09 even if paid in 11
  const late = deal('D1', { leadSource: 'S1', payments: [pp('prepay', 10000000, '1405/09/10'), pp('fee', 68000000, '1405/11/05')] });
  const hist = run([late], { S1: [['1405/09', 10], ['1405/11', 20]] }, []);
  eq(hist.deal.source, 7500000, 'pct of the sale month (10%), not of the month the fee came (20%)');

  // closed months never change: the source is given a pct only from 11, a deal sold in 09 keeps its months; a deal sold in 11 gets the share in 11
  const months = ['1405/09', '1405/10'];
  const before = run([deal('D1')], {}, months, false);
  const late2 = { ...deal('N1', { leadSource: 'S1', saleDate: '1405/11/09', saleAt: ms(2027, 1, 30), payments: [pp('prepay', 10000000, '1405/11/08')] }) };
  const after = run([deal('D1', { leadSource: 'S1' }), late2], { S1: [['1405/11', 10]] }, months);
  eq(strip(after.out), strip(before.out), 'closed months (09, 10) are the same after the source got its pct from 11');
  const m11 = run([deal('D1', { leadSource: 'S1' }), late2], { S1: [['1405/11', 10]] }, ['1405/11']);
  ok(m11.out['1405/11'].summary.sourceShares > 0 && m11.out['1405/11'].sources.length === 1, 'the new deal pays its source in month 11');
  // a refund after the deal lowers the share with the income (never a negative total)
  const rf = deal('D1', { leadSource: 'S1', payments: [pp('prepay', 10000000, '1405/09/10'), pp('refund', 10000000, '1405/09/11')] });
  const rr = run([rf], { S1: [['1405/09', 10]] }, ['1405/09']);
  ok(sum(rr.deal, 'source') <= 0 || sum(rr.deal, 'income') <= 0, 'a refunded prepay is not income and gives the source nothing');
  // a source_payout ledger row touches no fund and no profit
  const led = [{ id: 'x1', type: 'source_payout', sourceId: 'S1', amount: 3000000, date: '1405/10/20', fundId: '' }];
  const withPay = run([D], { S1: [['1405/09', 10]] }, ['1405/10'], true, led);
  eq(withPay.out['1405/10'].sources[0].paid, 3000000, 'payout shows in the statement');
  eq(withPay.out['1405/10'].sources[0].balance, 4500000, 'balance = earned − paid');
  eq(withPay.out['1405/10'].funds.map((f) => f.balance), r.out['1405/10'].funds.map((f) => f.balance), 'a source payout moves no fund');
}

async function main() {
  const php = findPhp();
  if (!php) { console.log('phase5 skipped: PHP not found (set PHP_BIN)'); return; }
  mathPart(php);

  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-host.js')], { stdio: 'ignore' });
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-p5-'));
  fs.cpSync(path.join(ROOT, 'dist', 'radyab-host'), site, { recursive: true });
  const stub = path.join(site, 'sms-stub.log');
  fs.writeFileSync(stub, '');
  const server = spawn(php, ['-d', 'display_errors=1', '-S', `127.0.0.1:${PORT}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore', env: { ...process.env, RADYAB_SMS_STUB: stub } });
  const sent = () => fs.readFileSync(stub, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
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
    const OP = await mk('operator1', 'operator', 'اپراتور');
    const P = await mk('partner1', 'partner', 'شریک');
    const MG = await mk('manager1', 'manager', 'مدیر');
    await call(O, 'POST', '/api/settings/notify', { quiet: { enabled: false } }); // the test must not depend on the hour

    // ---------- perms: nothing of this phase for an expert or an operator; manager / partner have it ----------
    const denied = [['GET', '/api/contacts'], ['POST', '/api/contacts/preview', { rows: [] }], ['POST', '/api/contacts/import', { rows: [] }], ['POST', '/api/contacts/Cabcdefabcdefab', {}], ['DELETE', '/api/contacts/Cabcdefabcdefab'],
      ['POST', '/api/contacts/Cabcdefabcdefab/lead', {}], ['GET', '/api/sms/settings'], ['POST', '/api/sms/settings', {}], ['POST', '/api/sms/audience', {}], ['GET', '/api/sms/campaigns'], ['POST', '/api/sms/campaigns', {}],
      ['GET', '/api/sms/campaigns/Sabcdefabcd'], ['POST', '/api/sms/campaigns/Sabcdefabcd/run', {}], ['GET', '/api/finance/sources'], ['POST', '/api/finance/sources', { sources: [] }]];
    for (const who of [A, OP]) for (const [m, p, b] of denied) eq((await call(who.cookie, m, p, b)).status, 403, `${who.name} must not reach ${m} ${p}`);
    for (const who of [MG, P]) { eq((await call(who.cookie, 'GET', '/api/contacts')).status, 200, 'manager / partner reach the contacts'); eq((await call(who.cookie, 'GET', '/api/sms/settings')).status, 200, '… and the SMS settings'); }
    for (const [m, p, b] of [['GET', '/api/finance/sources'], ['POST', '/api/finance/sources', { sources: [] }]]) eq((await call(MG.cookie, m, p, b)).status, 403, 'a manager (no finance.settings) cannot set the sources');
    eq((await call(O, 'GET', '/api/finance/sources')).status, 200, 'the owner reads the sources');

    // ---------- the contacts bank ----------
    const leadsCount = async () => (await call(O, 'GET', '/api/leads')).json.leads.length;
    const existing = (await call(O, 'POST', '/api/leads', { set: { name: 'لید قدیمی', phone: '09123330001' } })).json.lead;
    ok(existing && existing.id, 'a lead made');
    const rows = [
      { name: 'علی', phone: '09123330002', tags: 'نمایشگاه' }, { name: 'رضا', phone: '+98 912 333 0003' }, { name: 'سارا', phone: '۰۹۱۲۳۳۳۰۰۰۴' },
      { name: 'لید قدیمی', phone: '0912 333 0001' },          // already a lead
      { name: 'تکراری', phone: '09123330002' },                // twice in the file
      { name: 'کوتاه', phone: '0912333' }, { name: 'حرف', phone: 'abcdef' }, { name: 'خالی', phone: '' }]; // invalid
    const before = await leadsCount();
    const pv = (await call(O, 'POST', '/api/contacts/preview', { rows, tags: 'گروه الف' })).json;
    eq([pv.new, pv.duplicate, pv.invalid, pv.alreadyLead], [4, 1, 3, 1], 'preview: new / duplicate / invalid / already a lead');
    eq(pv.invalidList.map((x) => x.row), [6, 7, 8], 'invalid rows are listed');
    eq((await call(O, 'GET', '/api/contacts')).json.total, 0, 'the preview saved nothing');
    const im = (await call(O, 'POST', '/api/contacts/import', { rows, tags: 'گروه الف', source: 'فایل ۱' })).json;
    eq([im.saved, im.duplicate, im.invalid], [4, 1, 3], 'import saved only the new ones');
    const list = (await call(O, 'GET', '/api/contacts')).json;
    eq(list.total, 4, 'four contacts');
    eq(list.contacts.find((c) => c.phone === '09123330003').phone, '09123330003', 'phone normalised (+98 and spaces)');
    ok(list.contacts.find((c) => c.phone === '09123330004'), 'Persian digits normalised');
    const asLead = list.contacts.find((c) => c.phone === '09123330001');
    eq([asLead.state, asLead.leadId], ['lead', existing.id], 'a number that is already a lead is marked and linked');
    eq(await leadsCount(), before, 'importing never creates a lead');
    eq((await call(O, 'POST', '/api/contacts/import', { rows })).json.saved, 0, 'the same file again saves nothing (dedupe)');
    eq((await call(O, 'GET', '/api/contacts?tag=' + encodeURIComponent('گروه الف'))).json.total, 4, 'tag filter');
    eq((await call(O, 'GET', '/api/contacts?status=lead')).json.total, 1, 'status filter: is-lead');
    eq((await call(O, 'GET', '/api/contacts?q=0004')).json.total, 1, 'search by phone part');

    // convert to a lead: once, never a second
    const c2 = list.contacts.find((c) => c.phone === '09123330002');
    const cv = (await call(O, 'POST', `/api/contacts/${c2.id}/lead`, { type: 'buyer' })).json;
    ok(cv.created && cv.leadId, 'converted: a lead is created');
    eq(await leadsCount(), before + 1, 'one lead more');
    const cv2 = (await call(O, 'POST', `/api/contacts/${c2.id}/lead`, { type: 'buyer' })).json;
    eq([cv2.created, cv2.leadId], [false, cv.leadId], 'converting again links the same lead');
    const cv3 = (await call(O, 'POST', `/api/contacts/${asLead.id}/lead`, {})).json;
    eq([cv3.created, cv3.leadId], [false, existing.id], 'an existing lead is only linked');
    eq(await leadsCount(), before + 1, 'still one lead more (no duplicates)');
    // delete a contact: the lead stays
    eq((await call(O, 'DELETE', `/api/contacts/${c2.id}`)).status, 200, 'contact deleted');
    ok((await call(O, 'GET', '/api/leads')).json.leads.some((l) => l.id === cv.leadId), 'the lead made from it is untouched');

    // ---------- bulk SMS (stubbed sender) ----------
    const tagOf = async (name, phones) => (await call(O, 'POST', '/api/contacts/import', { rows: phones.map((p, i) => ({ name: name + i, phone: p })), tags: name })).json;
    await tagOf('T1', ['09124440001', '09124440002', '09124440003', '09124440004']);
    const t1 = (await call(O, 'GET', '/api/contacts?tag=T1')).json.contacts;
    await call(O, 'POST', `/api/contacts/${t1[0].id}`, { optOut: true }); // opted out by hand
    const audience = async (filter, extra = {}) => (await call(O, 'POST', '/api/sms/audience', { filter, text: 'سلام {name}، پیام آزمایشی', ...extra })).json;
    const a1 = await audience({ tags: ['T1'] });
    eq([a1.count, a1.willSend], [3, 3], 'opted-out contact is not counted');
    ok(a1.preview.includes('سلام') && a1.preview.includes('لغو ۱۱'), 'preview has the text and the opt-out line');
    const none = await call(O, 'POST', '/api/sms/campaigns', { filter: { tags: ['T1'] }, text: 'سلام {name}، پیام آزمایشی' });
    eq(none.status, 400, 'no send without the explicit confirm');
    const wrong = await call(O, 'POST', '/api/sms/campaigns', { filter: { tags: ['T1'] }, text: 'سلام {name}، پیام آزمایشی', confirm: true, expect: 99 });
    eq(wrong.status, 400, 'a wrong confirmed count is refused');
    eq(sent().length, 0, 'nothing went out yet');
    let camp = (await call(O, 'POST', '/api/sms/campaigns', { filter: { tags: ['T1'] }, text: 'سلام {name}، پیام آزمایشی', confirm: true, expect: a1.count })).json;
    for (let i = 0; i < 10 && camp.status === 'running'; i++) camp = (await call(O, 'POST', `/api/sms/campaigns/${camp.id}/run`, {})).json;
    eq([camp.status, camp.counts.sent, camp.counts.failed, camp.total], ['done', a1.count, 0, a1.count], 'audience count == sent count');
    eq(sent().length, a1.count, 'the stub received exactly the audience');
    ok(sent().every((m) => !m.text.includes('{name}') && m.text.includes('لغو ۱۱')), 'name filled, opt-out line appended');
    ok(!sent().some((m) => m.phone === t1[0].phone), 'the opted-out contact got nothing');
    eq((await audience({ tags: ['T1'] })).count, 0, 'numbers messaged in the last 3 days are skipped');
    eq((await audience({ tags: ['T1'], notMessagedDays: 1 })).count, 0, 'a shorter «not messaged» period never goes under 3 days');
    ok(camp.rows.every((r) => r.status === 'sent'), 'one log row per contact');
    eq((await call(O, 'GET', '/api/sms/campaigns')).json.campaigns.length, 1, 'campaign list');

    // daily cap
    await tagOf('T2', ['09125550001', '09125550002', '09125550003', '09125550004', '09125550005']);
    await call(O, 'POST', '/api/sms/settings', { dailyCap: 4 }); // 3 are used today
    const a2 = await audience({ tags: ['T2'] });
    eq([a2.count, a2.willSend, a2.overCap, a2.capLeft], [5, 1, 4, 1], 'the cap limits today to what is left');
    camp = (await call(O, 'POST', '/api/sms/campaigns', { filter: { tags: ['T2'] }, text: 'سلام', confirm: true, expect: a2.willSend })).json;
    for (let i = 0; i < 10 && camp.status === 'running'; i++) camp = (await call(O, 'POST', `/api/sms/campaigns/${camp.id}/run`, {})).json;
    eq([camp.total, camp.counts.sent, camp.overCap], [1, 1, 4], 'only the cap is sent');
    eq(sent().length, 4, 'the daily total is the cap');
    eq((await audience({ tags: ['T2'] })).willSend, 0, 'cap is full');
    eq((await call(O, 'POST', '/api/sms/campaigns', { filter: { tags: ['T2'] }, text: 'سلام', confirm: true, expect: 0 })).status, 400, 'nothing to send when the cap is full');

    // a failing number is logged, not counted as sent
    await call(O, 'POST', '/api/sms/settings', { dailyCap: 50, optOutLine: '' });
    await tagOf('T3', ['09126660001', '09126660000']);
    const a3 = await audience({ tags: ['T3'] });
    camp = (await call(O, 'POST', '/api/sms/campaigns', { filter: { tags: ['T3'] }, text: 'سلام', confirm: true, expect: a3.willSend })).json;
    for (let i = 0; i < 10 && camp.status === 'running'; i++) camp = (await call(O, 'POST', `/api/sms/campaigns/${camp.id}/run`, {})).json;
    eq([camp.counts.sent, camp.counts.failed], [1, 1], 'one sent, one failed with its reason');
    ok(camp.rows.find((r) => r.status === 'failed').reason, 'the reason is logged');
    ok(!sent().slice(-2).some((m) => m.text.includes('لغو')), 'no opt-out line when the setting is empty');
    // not-lead filter
    await tagOf('T4', ['09127770001']);
    const t4 = (await call(O, 'GET', '/api/contacts?tag=T4')).json.contacts[0];
    await call(O, 'POST', `/api/contacts/${t4.id}/lead`, {});
    eq((await audience({ tags: ['T4'], notLead: true })).count, 0, 'the not-lead filter drops a contact turned into a lead');
    eq((await audience({ tags: ['T4'], notLead: false })).count, 1, '… and keeps it when not asked');
    // the activity log has the campaigns
    ok(/sms_bulk/.test((await call(O, 'GET', '/api/activity')).text), 'campaigns are in the activity log');

    // ---------- the external source and the share ----------
    const M0 = (await call(O, 'GET', '/api/finance/report')).json.month;
    await call(O, 'POST', '/api/finance/settings', { expert: { userId: A.id, pct: 30 } });
    const sv = await call(O, 'POST', '/api/finance/sources', { sources: [{ name: 'منبع الف', phone: '09120000099', pct: 0 }] });
    const S = sv.json.sources[0];
    ok(S && S.id, 'a source is saved');
    eq(S.pct, 0, 'the default pct is 0');
    eq((await call(O, 'POST', '/api/finance/sources', { sources: [{ id: S.id, name: 'منبع الف', pct: 150 }] })).status, 400, 'pct above 100 refused');
    eq((await call(O, 'POST', '/api/finance/sources', { sources: [{ id: S.id, name: 'x', phone: '12' }] })).status, 400, 'a bad phone is refused');
    const mkDeal = async (name, phone) => {
      const id = (await call(O, 'POST', '/api/leads', { set: { name, phone, type: 'buyer' } })).json.lead.id;
      await call(O, 'POST', `/api/leads/${id}`, { patch: { set: { assignedTo: A.id } } });
      const r = await call(O, 'POST', `/api/leads/${id}/pay`, { kind: 'prepay', amount: 10000000, date: `${M0}/10` });
      await call(O, 'POST', `/api/leads/${id}/pay/${r.json.lead.payments.slice(-1)[0].id}`, { action: 'confirm' });
      await call(O, 'POST', `/api/leads/${id}/trade`, { finalPrice: 5000000000 });
      return id;
    };
    const dealNo = await mkDeal('معامله بدون منبع', '09128880001');
    const dealSrc = await mkDeal('معامله با منبع', '09128880002');
    // who may set the source of a lead: only who assigns; a bad id is dropped
    await call(A.cookie, 'POST', `/api/leads/${dealSrc}`, { patch: { set: { leadSource: S.id } } });
    ok(!(await call(O, 'GET', '/api/leads')).json.leads.find((l) => l.id === dealSrc).leadSource, 'an expert cannot set the source');
    await call(O, 'POST', `/api/leads/${dealSrc}`, { patch: { set: { leadSource: 'nosuch' } } });
    ok(!(await call(O, 'GET', '/api/leads')).json.leads.find((l) => l.id === dealSrc).leadSource, 'an unknown source id is dropped');
    ok(!(await call(A.cookie, 'GET', '/api/leads')).text.includes('leadSource') && !('sources' in (await call(A.cookie, 'GET', '/api/leads')).json), 'an expert never sees the source');
    ok((await call(O, 'GET', '/api/leads')).json.sources.length === 1, 'the lead form gets the source list (no pct)');
    ok(!JSON.stringify((await call(O, 'GET', '/api/leads')).json.sources).includes('pct'), '… without any percent');
    await call(O, 'POST', `/api/leads/${dealSrc}`, { patch: { set: { leadSource: S.id } } });
    eq((await call(O, 'GET', '/api/leads')).json.leads.find((l) => l.id === dealSrc).leadSource, S.id, 'the owner sets it');
    for (const id of [dealNo, dealSrc]) await call(O, 'POST', `/api/leads/${id}`, { patch: { set: { stage: 'sale' } } });
    for (const id of [dealNo, dealSrc]) { // the rest of the fee, in the same month
      const r = await call(O, 'POST', `/api/leads/${id}/pay`, { kind: 'fee', amount: 65000000, date: `${M0}/15` });
      await call(O, 'POST', `/api/leads/${id}/pay/${r.json.lead.payments.slice(-1)[0].id}`, { action: 'confirm' });
    }
    const rep = async () => (await call(O, 'GET', `/api/finance/report?month=${M0}`)).json;
    let r0 = await rep();
    const profit0 = r0.summary.grossProfit;
    eq([r0.summary.income, r0.summary.expertShares, r0.summary.sourceShares, profit0], [150000000, 45000000, 0, 105000000], 'pct 0: the source changes nothing (2 deals: 150M, expert 45M)');
    // closed month check on the API: nothing before FIN_START exists, so the snapshot is the CLI test above
    await call(O, 'POST', '/api/finance/sources', { sources: [{ id: S.id, name: 'منبع الف', phone: '09120000099', pct: 10 }] });
    r0 = await rep();
    eq([r0.summary.sourceShares, r0.summary.expertShares, r0.summary.grossProfit], [7500000, 45000000, 97500000], '10%: only the deal with the source pays 7.5M; profit is reduced by it');
    eq(r0.funds.reduce((s, f) => s + f.share, 0), r0.summary.grossProfit, 'the funds split the reduced profit');
    eq(r0.sources.length, 1, 'one source statement');
    eq([r0.sources[0].earned, r0.sources[0].paid, r0.sources[0].balance, new Set(r0.sources[0].deals.map((d) => d.leadId)).size, r0.sources[0].deals.reduce((a, d) => a + d.share, 0)], [7500000, 0, 7500000, 1, 7500000], 'statement: month, deals, share, paid/unpaid');
    eq(r0.deals.find((d) => d.leadId === dealNo).source, 0, 'the other deal has no source line');
    const mineA = (await call(A.cookie, 'GET', `/api/finance/mine?month=${M0}`)).json;
    eq(mineA.earned, 45000000, 'the expert share is not reduced by the source');
    // a payment to the source: a new ledger type, no fund and no profit moved
    const fundsBefore = JSON.stringify(r0.funds);
    eq((await call(O, 'POST', '/api/finance/ledger', { type: 'source_payout', sourceId: 'nosuch', amount: 1000000, date: `${M0}/16` })).status, 400, 'a payout needs a real source');
    const po = await call(O, 'POST', '/api/finance/ledger', { type: 'source_payout', sourceId: S.id, amount: 3000000, date: `${M0}/16`, desc: 'پرداخت' });
    eq(po.status, 200, 'payout saved');
    const r1 = await rep();
    eq([r1.sources[0].paid, r1.sources[0].balance, r1.summary.grossProfit], [3000000, 4500000, 97500000], 'paid / still owed; profit untouched');
    eq(JSON.stringify(r1.funds), fundsBefore, 'a source payout moves no fund');
    // the source cannot change after the deal started (closed months must not change)
    const late = await call(O, 'POST', `/api/leads/${dealSrc}`, { patch: { set: { leadSource: '' } } });
    ok(late.status >= 400, 'a lead in «مبایعه‌نامه» keeps its source');
    // an Excel row with a source name gets the source only when the name is a setting
    const imp = await call(O, 'POST', '/api/leads/import', { rows: [{ phone: '09129990001', name: 'ا', request: 'پژو ۲۰۶', sourceName: 'منبع الف', createdAt: Date.now() - 1000 }, { phone: '09129990002', name: 'ب', request: 'پژو', sourceName: 'ناشناس', createdAt: Date.now() - 1000 }] });
    eq(imp.json.created, 2, 'import made two leads');
    const L2 = (await call(O, 'GET', '/api/leads')).json.leads;
    eq([L2.find((l) => l.phone === '09129990001').leadSource, L2.find((l) => l.phone === '09129990002').leadSource], [S.id, undefined], 'the import column maps by name; unknown names make no source');
    eq((await call(O, 'GET', '/api/finance/sources')).json.sources.length, 1, 'no source is made from a file');

    console.log(`phase5: ${checks} checks passed`);
  } finally {
    server.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
