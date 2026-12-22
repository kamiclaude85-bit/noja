/*
 * AUDIT with synthetic data (finds bugs; builds nothing). One real PHP server with made-up users, leads, payments, a ledger and a printed contract.
 * It prints ONLY failures, one line each:  [group] scenario → expected → got  (file:line guess)
 *   1 permission matrix + object level + money fields + phone masking   2 finance invariants   3 lead flow
 *   4 input edge cases                                                  5 consistency of public/*.js and the routes
 * Never touches the real panel (a temporary site in the OS temp folder). Phone numbers are made up.
 *
 *   node tests/audit.test.js        (needs PHP; PHP_BIN if it is not on the PATH)
 */
'use strict';

require('./csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8147;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIB = (f) => path.join(ROOT, 'host', 'lib', f).replace(/\\/g, '/');

const fails = [];
let group = '';
const G = (g) => { group = g; };
const bad = (scenario, expected, got, loc) => fails.push(`[${group}] ${scenario} → ${expected} → ${typeof got === 'string' ? got : JSON.stringify(got)} (${loc || '?'})`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const eq = (scenario, expected, got, loc) => { if (!same(expected, got)) bad(scenario, expected, got, loc); };
const ok = (scenario, cond, expected, got, loc) => { if (!cond) bad(scenario, expected, got, loc); };
/** A section that crashes is reported as one line, so the rest still runs. */
async function section(name, fn) { G(name); try { await fn(); } catch (e) { bad('الف) خطای خود آزمایش', 'اجرا بدون خطا', String(e && e.stack || e).split('\n').slice(0, 3).join(' | '), 'tests/audit.test.js'); } }

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const faToEn = (s) => String(s).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06f0).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660);
const PHONE_RX = /(?<!\d)(?:0|\+?98|0098)9\d{9}(?!\d)/;
const MONEY_KEYS = ['finalPrice', 'reducedAmount', 'directCosts', 'expertSplit', 'manualSettledAt'];
const hasKey = (o, keys) => { const hit = []; (function w(x) { if (Array.isArray(x)) x.forEach(w); else if (x && typeof x === 'object') for (const k of Object.keys(x)) { if (keys.includes(k)) hit.push(k); w(x[k]); } })(o); return hit; };
const nextMonth = (m) => { let [y, mo] = m.split('/').map(Number); mo++; if (mo > 12) { mo = 1; y++; } return `${y}/${String(mo).padStart(2, '0')}`; };

// ---------- PHP CLI: the finance math with synthetic leads (time can be moved; a real server can't) ----------
function makeFin(php) {
  return (input, code) => {
    const src = `define('RADYAB', true); require '${LIB('jalali.php')}'; require '${LIB('finance.php')}'; $in = json_decode(stream_get_contents(STDIN), true); ${code}`;
    return JSON.parse(execFileSync(php, ['-r', src], { input: JSON.stringify(input), encoding: 'utf8' }));
  };
}

async function main() {
  const php = findPhp();
  if (!php) { console.log('audit skipped: PHP not found (set PHP_BIN)'); return; }
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-host.js')], { stdio: 'ignore' });
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-audit-'));
  fs.cpSync(path.join(ROOT, 'dist', 'radyab-host'), site, { recursive: true });
  const server = spawn(php, ['-d', 'display_errors=1', '-S', `127.0.0.1:${PORT}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await (await fetch(BASE)).text(); break; } catch (_) { await sleep(100); } }
    const warned = new Set();
    const call = async (cookie, method, p, body) => {
      const r = await fetch(BASE + p.replace(/^\//, ''), { method, headers: { cookie: cookie || '' }, body: body === undefined ? undefined : JSON.stringify(body) });
      let text = await r.text();
      for (const w of text.matchAll(/<b>(Warning|Notice|Deprecated|Fatal error)<\/b>:\s+(.*?) in <b>.*?([\w.]+\.php)<\/b> on line <b>(\d+)/g)) {
        const k = `${w[3]}:${w[4]}:${w[2]}`;
        if (!warned.has(k)) { warned.add(k); bad(`هشدار PHP در پاسخ ${method} ${p}`, 'بدون هشدار', `${w[1]}: ${w[2]}`, `host/lib/${w[3]}:${w[4]}`); }
      }
      text = text.replace(/^(?:<br \/>\s*<b>[^]*?<\/b><br \/>\s*)+/, '');
      let json = {}; try { json = JSON.parse(text); } catch (_) { /* csv */ }
      return { status: r.status, json, text };
    };
    const login = async (user, pass) => {
      const r = await fetch(`${BASE}api/session`, { method: 'POST', body: JSON.stringify({ user, pass }) });
      return { json: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
    };
    const setup = await (await fetch(`${BASE}setup.php`, { method: 'POST', body: new URLSearchParams({ user: 'owner', pass: 'owner-pass-123', pass2: 'owner-pass-123' }) })).text();
    const O = (await login('owner', 'owner-pass-123')).cookie;
    const roles = (await call(O, 'GET', '/api/roles')).json.roles;
    const rolePerms = Object.fromEntries(roles.map((r) => [r.id, r.perms]));
    const meO = (await call(O, 'GET', '/api/me')).json;
    const mk = async (username, role, name) => {
      const r = await call(O, 'POST', '/api/users', { username, role, name });
      const l = await login(username, r.json.tempPassword);
      await call(l.cookie, 'POST', '/api/me/password', { old: r.json.tempPassword, new: 'a-good-pass-1' });
      return { cookie: (await login(username, 'a-good-pass-1')).cookie, id: r.json.user.id, name, role };
    };
    const A = await mk('expertA', 'sales', 'کارشناس الف');
    const B = await mk('expertB', 'sales', 'کارشناس ب');
    const P = await mk('partner1', 'partner', 'شریک یک');
    const OP = await mk('operator1', 'operator', 'اپراتور');
    const ADMIN = { cookie: O, id: meO.user.id, name: 'مالک', role: 'owner' };
    await call(O, 'POST', `/api/users/${P.id}`, { partner: 'کامران فضلی' });
    await call(O, 'POST', '/api/finance/settings', { expert: { userId: A.id, pct: 30 } });
    await call(O, 'POST', '/api/finance/settings', { expert: { userId: B.id, pct: 20 } });
    // K1 (Karnameh) gets a price so its pass-through can be seen
    const ps = (await call(O, 'GET', '/api/leads/pay-settings')).json;
    const items = ps.items.map((i) => (i.code === 'K1' ? { ...i, value: 3000000, passThrough: true } : i));
    await call(O, 'POST', '/api/leads/pay-settings', { items });

    const M0 = (await call(O, 'GET', '/api/finance/report')).json.month;
    const M1 = nextMonth(M0);
    const M2 = nextMonth(M1);

    // ---------- seed ----------
    let ph = 0;
    const mkLead = async (name, assignTo, set = {}) => {
      const r = await call(O, 'POST', '/api/leads', { set: { name, phone: `0912111000${++ph}`, request: 'پژو ۲۰۶', ...set } });
      if (!r.json.lead) throw new Error('lead create failed ' + r.text.slice(0, 200));
      const id = r.json.lead.id;
      if (assignTo) await call(O, 'POST', `/api/leads/${id}`, { patch: { set: { assignedTo: assignTo.id } } });
      return id;
    };
    const stage = (id, st, ck = O) => call(ck, 'POST', `/api/leads/${id}`, { patch: { set: st === 'lost' ? { stage: st, lostReason: 'بودجه جور نیست' } : { stage: st } } });
    const pay = async (id, kind, amount, date) => {
      const r = await call(O, 'POST', `/api/leads/${id}/pay`, { kind, amount, date });
      const p = (r.json.lead.payments || []).slice(-1)[0];
      await call(O, 'POST', `/api/leads/${id}/pay/${p.id}`, { action: 'confirm' });
      return p.id;
    };
    const L = {};
    L.new = await mkLead('لید تازه', A);
    L.await = await mkLead('لید منتظر پرداخت', A); await stage(L.await, 'await_pay');
    L.prepaid = await mkLead('لید پیش‌پرداخت', A); await pay(L.prepaid, 'prepay', 10000000, `${M0}/10`);
    L.visit = await mkLead('لید بازدید', B); await pay(L.visit, 'prepay', 10000000, `${M0}/10`);
    await call(O, 'POST', '/api/leads/visits', { leadId: L.visit, at: Date.now() + 86400000, carTitle: 'پژو ۲۰۶', place: 'تهران' });
    L.sale = await mkLead('لید مبایعه', B, { nationalId: '0012345678', address: 'تهران' });
    await pay(L.sale, 'prepay', 10000000, `${M0}/10`);
    await call(O, 'POST', `/api/leads/${L.sale}/trade`, { finalPrice: 5000000000 });
    await stage(L.sale, 'sale');
    await pay(L.sale, 'fee', 65000000, `${M1}/05`);
    const printed = await call(O, 'POST', `/api/leads/${L.sale}/contract-print`, {});
    L.karn = await mkLead('لید کارنامه', A);
    await call(O, 'POST', `/api/leads/${L.karn}`, { patch: { set: { services: [{ code: 'K1', qty: 1 }] } } });
    await pay(L.karn, 'prepay', 3000000, `${M0}/11`);
    await call(O, 'POST', `/api/leads/${L.karn}/trade`, { finalPrice: 800000000 });
    await stage(L.karn, 'sale');
    L.lost = await mkLead('لید منصرف', B); await pay(L.lost, 'prepay', 10000000, `${M0}/10`); await stage(L.lost, 'lost');
    L.refund = await mkLead('لید برگشتی', null); await pay(L.refund, 'prepay', 10000000, `${M0}/10`); await pay(L.refund, 'refund', 10000000, `${M0}/12`);
    const led = async (b) => (await call(O, 'POST', '/api/finance/ledger', b));
    const rows = {};
    rows.exp1 = (await led({ type: 'expense', fundId: 'f1', amount: 3000000, date: `${M0}/12`, cat: 'تبلیغات', paidBy: 'کامران فضلی' })).json.row;
    rows.exp2 = (await led({ type: 'expense', fundId: 'f2', amount: 2000000, date: `${M0}/12`, cat: 'اجاره' })).json.row;
    rows.draw = (await led({ type: 'draw', fundId: 'f4', partner: 'کامران فضلی', amount: 4000000, date: `${M0}/13` })).json.row;
    rows.c1 = (await led({ type: 'contribution', fundId: 'f4', partner: 'کامران فضلی', amount: 10000000, date: `${M0}/13` })).json.row;
    rows.c2 = (await led({ type: 'contribution', fundId: 'f5', partner: 'سعید نوری', amount: 6000000, date: `${M0}/13` })).json.row;
    rows.tr = (await led({ type: 'transfer', fundId: 'f1', toFundId: 'f3', amount: 1000000, date: `${M0}/13` })).json.row;
    rows.pay = (await led({ type: 'expert_payout', userId: A.id, amount: 1000000, date: `${M0}/14` })).json.row;
    const report = async (m, ck = O) => (await call(ck, 'GET', `/api/finance/report?month=${m}`)).json;
    const sumFunds = (r) => r.funds.reduce((s, f) => s + f.share, 0);

    // =====================================================================================
    await section('2 مالی', async () => {
      for (const m of [M0, M1, M2]) {
        const r = await report(m);
        eq(`سهم صندوق‌ها ${m} = سود ناخالص ماه`, r.summary.grossProfit, sumFunds(r), 'host/lib/finance.php:fin_fund_shares');
        const d = r.deals.reduce((a, x) => { for (const k of ['income', 'expert', 'cost', 'profit']) a[k] += x[k]; return a; }, { income: 0, expert: 0, cost: 0, profit: 0 });
        eq(`جمع معامله‌های ${m} = خلاصهٔ ماه`, [r.summary.income, r.summary.expertShares, r.summary.directCosts, r.summary.grossProfit], [d.income, d.expert, d.cost, d.profit], 'finance.php:fin_report_data');
        eq(`جمع سهم کارشناسان ${m} = سهم کارشناس در خلاصه`, r.summary.expertShares, r.experts.reduce((s, x) => s + x.earned, 0), 'finance.php:fin_report_data experts');
        eq(`گزارش ${m}: دقیقاً ۱۰۰٪ صندوق‌ها فعال`, 100, Math.round(r.funds.filter((f) => f.active).reduce((s, f) => s + f.pct, 0)), 'finance.php:fin_fund_pct');
      }
      const r0 = await report(M0);
      const ids = (x) => x.map((i) => i.leadId);
      ok('پیش‌پرداخت امانی (لید فعال/بازدید) نباید درآمد باشد', !ids(r0.deals).includes(L.prepaid) && !ids(r0.deals).includes(L.visit), 'نه در deals', ids(r0.deals), 'finance.php:fin_held');
      ok('پیش‌پرداخت امانی باید در «امانی» باشد', ids(r0.held.list).includes(L.prepaid) && ids(r0.held.list).includes(L.visit), 'در held', ids(r0.held.list), 'finance.php:fin_held');
      ok('بازپرداخت‌شده نه درآمد نه امانی', !ids(r0.deals).includes(L.refund) && !ids(r0.held.list).includes(L.refund), 'در هیچ‌کدام نباشد', [ids(r0.deals), ids(r0.held.list)], 'finance.php:fin_deal refund');
      const kar = r0.deals.find((d) => d.leadId === L.karn);
      eq('کارنامه (K1 passThrough) سهم کارشناس ندارد', 0, kar ? kar.expert : 'no-row', 'finance.php:fin_billed pass');
      const lost = r0.deals.find((d) => d.leadId === L.lost);
      eq('منصرف با پیش‌پرداخت: درآمد = پیش‌پرداخت و سهم کارشناس صفر', [10000000, 0], lost ? [lost.income, lost.expert] : 'no-row', 'finance.php:fin_deal lost');
      // «حساب من» == گزارش == صورت کارشناس
      for (const u of [A, B]) {
        for (const m of [M0, M1]) {
          const mine = (await call(u.cookie, 'GET', `/api/finance/mine?month=${m}`)).json;
          const rep = await report(m);
          const row = rep.experts.find((x) => x.userId === u.id) || { earned: 0, paid: 0, balance: 0, earnedAll: 0, paidAll: 0 };
          eq(`«حساب من» ${u.name} ${m} = گزارش`, [row.earned, row.paid, row.balance, row.earnedAll, row.paidAll], [mine.earned, mine.paid, mine.balance, mine.earnedAll, mine.paidAll], 'finance.php:fin_mine');
          const ex = (await call(O, 'GET', `/api/finance/experts?month=${m}`)).json.experts.find((x) => x.userId === u.id) || { earned: 0 };
          eq(`صورت کارشناس ${u.name} ${m} = «حساب من»`, ex.earned, mine.earned, 'finance.php:finance_route experts');
          eq(`«حساب من» ${u.name} ${m}: جمع سهم معامله‌ها = earned`, mine.earned, mine.deals.reduce((s, d) => s + d.share, 0), 'finance.php:fin_mine deals');
        }
      }
      const p = r0.partners.find((x) => x.partner === 'کامران فضلی');
      eq('طلب شریک = آورده + هزینهٔ پرداخت‌شده − برداشت (کامران: 10M+3M−4M)', 9000000, p ? p.owed : null, 'finance.php:fin_report_data partners');
      const p2 = r0.partners.find((x) => x.partner === 'سعید نوری');
      eq('طلب شریک دوم = ۶M', 6000000, p2 ? p2.owed : null, 'finance.php:fin_report_data partners');
      // ledger edit moves a row between months
      const spend0 = r0.summary.overhead; const e1 = await report(M1); const spend1 = e1.summary.overhead;
      await call(O, 'POST', `/api/finance/ledger/${rows.exp2.id}`, { date: `${M1}/03` });
      const r0b = await report(M0); const r1b = await report(M1);
      eq('ویرایش تاریخ دفتر: هزینهٔ عمومی از ماه اول کم می‌شود', spend0 - 2000000, r0b.summary.overhead, 'finance.php:fin_ledger_save');
      eq('ویرایش تاریخ دفتر: به ماه بعد اضافه می‌شود', spend1 + 2000000, r1b.summary.overhead, 'finance.php:fin_ledger_save');
      const f2a = r0.funds.find((f) => f.id === 'f2'); const f2b = r1b.funds.find((f) => f.id === 'f2');
      eq('موجودی صندوق f2 بعد از جابه‌جایی ردیف: ماه ۱ باز = ماه ۰ بسته', r0b.funds.find((f) => f.id === 'f2').balance, f2b.opening, 'finance.php:fin_report_data opening');
      ok('جابه‌جایی ردیف موجودی ماه اول را بالا می‌برد', r0b.funds.find((f) => f.id === 'f2').balance - f2a.balance === 2000000, '+2,000,000', r0b.funds.find((f) => f.id === 'f2').balance - f2a.balance, 'finance.php');
      await call(O, 'DELETE', `/api/finance/ledger/${rows.exp2.id}`);
      eq('حذف ردیف دفتر: هزینهٔ ماه ۱ برمی‌گردد', spend1, (await report(M1)).summary.overhead, 'finance.php:finance_route DELETE');
    });

    // closed months with moved time (CLI)
    await section('2 مالی (ماه‌های بسته، زمان جابه‌جا)', async () => {
      const fin = makeFin(php);
      const ms = (y, m, d) => Date.UTC(y, m - 1, d, 8, 0, 0);
      const IT = ps.items.map((i) => (i.code === 'K1' ? { ...i, value: 3000000, passThrough: true } : i));
      const FUNDS = [['f1', 'تبلیغات', 15], ['f2', 'اجاره دفتر', 10], ['f3', 'رشد', 15], ['f4', 'ک', 30, 'ک'], ['f5', 'س', 30, 'س']].map(([id, name, pct, partner]) => ({ id, name, pctHist: [{ from: '1405/09', pct }], pct, target: 0, partner: partner || '', retiredFrom: '' }));
      const pp = (kind, amount, date, status = 'confirmed') => ({ id: Math.random().toString(16).slice(2, 10), kind, amount, date, status });
      const D1 = { id: 'L00000000000001', name: 'الف', type: 'buyer', stage: 'sale', assignedTo: 'uA', assignedToName: 'الف', services: [{ code: 'P1', qty: 1 }], finalPrice: 5000000000, saleDate: '1405/09/20', saleAt: ms(2026, 12, 11), payments: [pp('prepay', 10000000, '1405/09/10'), pp('fee', 65000000, '1405/10/05')] };
      const D0 = { id: 'L00000000000009', name: 'پ', type: 'buyer', stage: 'active', assignedTo: 'uA', assignedToName: 'الف', services: [{ code: 'P1', qty: 1 }], payments: [pp('prepay', 10000000, '1405/09/20')] }; // held in 09
      const base = [D1, D0];
      const code = `$pct = function ($u, $m) use ($in) { $h = $in['pcts'][$u] ?? []; $b = 0; foreach ($h as $x) if ($x[0] <= $m) $b = $x[1]; return (float) $b; };
        $out = []; foreach ($in['months'] as $mo) { $r = fin_report_data(['leads' => $in['leads'], 'items' => $in['items'], 'funds' => $in['funds'], 'pctOf' => $pct, 'ledger' => $in['ledger'], 'users' => ['uA' => 'الف'], 'today' => '1406/01/20'], $mo); unset($r['receivables']); $out[$mo] = $r; }
        echo json_encode(['out' => $out, 'deal' => fin_deal($in['leads'][0], $in['items'], $pct)]);`;
      const run = (leads, ledger, months) => fin({ leads, items: IT, funds: FUNDS, pcts: { uA: [['1405/09', 30], ['1405/11', 40]] }, ledger, months }, code);
      const months = ['1405/09', '1405/10'];
      const before = run(base, [], months);
      const later = [
        { ...D1, payments: [...D1.payments, pp('refund', 5000000, '1405/11/05')] }, // a refund in a later month
        { ...D0, stage: 'lost', lostAt: ms(2027, 2, 4) },                              // the held prepay is lost in 11
        { id: 'L00000000000008', name: 'ج', type: 'buyer', stage: 'sale', assignedTo: 'uA', services: [{ code: 'P1', qty: 1 }], finalPrice: 3000000000, saleDate: '1405/11/09', saleAt: ms(2027, 1, 30), payments: [pp('prepay', 10000000, '1405/11/08')] },
      ];
      const after = run(later, [{ id: 'r1', type: 'expense', fundId: 'f1', amount: 1000000, date: '1405/11/10', cat: 'سایر' }], months);
      for (const m of months) for (const k of Object.keys(before.out[m])) {
        if (!same(before.out[m][k], after.out[m][k])) bad(`ماه بستهٔ ${m} بعد از فروش/ضرر/بازپرداخت/دفتر ماه‌های بعد عوض شد`, 'بدون تغییر', `بخش ${k}: ${JSON.stringify(before.out[m][k]).slice(0, 90)} ≠ ${JSON.stringify(after.out[m][k]).slice(0, 90)}`, 'finance.php:fin_report_data/fin_held');
      }
      // expert pct is month-bound: 30% (from 09) even when the fee is paid in 11 where the pct is 40
      const withLate = { ...D1, payments: [pp('prepay', 10000000, '1405/09/10'), pp('fee', 65000000, '1405/11/05')] };
      const r = fin({ leads: [withLate], items: IT, funds: FUNDS, pcts: { uA: [['1405/09', 30], ['1405/11', 40]] }, ledger: [], months: [] }, code);
      eq('درصد کارشناس به ماهِ مبایعه‌نامه بسته است (۳۰٪ از ۷۵M)', 22500000, r.deal.expert, 'finance.php:fin_deal pctOf');
      // refund alone is never income
      const rf = { id: 'L00000000000007', name: 'ر', type: 'buyer', stage: 'sale', assignedTo: 'uA', services: [{ code: 'P1', qty: 1 }], finalPrice: 1000000000, saleDate: '1405/09/12', saleAt: ms(2026, 12, 6), payments: [pp('prepay', 10000000, '1405/09/10'), pp('refund', 10000000, '1405/09/11')] };
      const rr = fin({ leads: [rf], items: IT, funds: FUNDS, pcts: { uA: [['1405/09', 30]] }, ledger: [], months: [] }, code);
      const evSum = (k) => rr.deal.events.reduce((s, e) => s + e[k], 0);
      ok('پیش‌پرداخت کاملاً برگشت‌خورده: رویدادهای نقدی درآمد/سهم کارشناس نمی‌سازند', evSum('income') <= 0 && evSum('expert') <= 0, 'جمع رویدادها ≤ ۰', [evSum('income'), evSum('expert')], 'finance.php:fin_deal');
      // every month: Σ fund shares == profit, also with a deactivated fund
      const f2 = FUNDS.map((f) => (f.id === 'f2' ? { ...f, retiredFrom: '1405/10' } : f));
      const sh = fin({ leads: [D1], items: IT, funds: f2, pcts: { uA: [['1405/09', 30]] }, ledger: [], months: ['1405/09', '1405/10'] }, code);
      for (const m of ['1405/09', '1405/10']) eq(`فیلد غیرفعال‌شده: جمع سهم‌ها = سود ${m}`, sh.out[m].summary.grossProfit, sh.out[m].funds.reduce((s, f) => s + f.share, 0), 'finance.php:fin_fund_shares');
    });

    // =====================================================================================
    await section('1 دسترسی', async () => {
      const users = [ADMIN, P, A, B, OP];
      // ---- the matrix: every rule of routes.php × every role; the expected side is routes.php + perm.php, the actual side is the server ----
      const lid = L.new; const pid = 'abcdef12'; const vid = 'abcdef12';
      const S = [ // [method, path, body, risky]  risky = only checked where the answer must be «denied» (it would change data)
        ['POST', '/api/lead-intake'], ['GET', '/api/me'], ['POST', '/api/me/password', {}], ['POST', '/api/me/broker', {}, 1], ['POST', '/api/log-error', {}], ['GET', '/api/state'],
        ['GET', '/api/leads'], ['POST', '/api/leads', {}], ['POST', '/api/leads/import', {}], ['GET', '/api/leads/export.csv'], ['GET', '/api/leads/settings'], ['POST', '/api/leads/settings', {}, 1],
        ['POST', '/api/leads/redistribute', {}, 1], ['POST', '/api/leads/transfer', {}, 1], ['POST', '/api/leads/keys', {}, 1], ['DELETE', `/api/leads/keys/${pid}`, undefined, 1],
        ['GET', '/api/leads/pay-settings'], ['POST', '/api/leads/pay-settings', {}, 1], ['GET', '/api/leads/messages'], ['POST', '/api/leads/messages', {}, 1],
        ['POST', `/api/leads/${lid}/pay`, {}], ['POST', `/api/leads/${lid}/pay/${pid}`, {}], ['POST', `/api/leads/${lid}/contract`, {}, 1], ['POST', `/api/leads/${lid}/msg`, {}, 1],
        ['POST', `/api/leads/${lid}/contract-print`, {}, 1], ['POST', `/api/leads/${lid}/contract-data`, {}], ['GET', '/api/leads/contracts'], ['GET', '/api/dashboard/manager'],
        ['GET', '/api/leads/visits'], ['POST', '/api/leads/visits', {}], ['POST', `/api/leads/visits/${vid}`, {}], ['POST', `/api/leads/${lid}/trade`, {}], ['POST', `/api/leads/${lid}/settle`, {}],
        ['POST', `/api/leads/${lid}`, {}], ['DELETE', `/api/leads/${lid}`, undefined, 1],
        ['GET', '/api/ads'], ['GET', '/api/ads/x1'], ['POST', '/api/ads/x1/crm', {}, 1], ['POST', '/api/scan', {}, 1], ['POST', '/api/scan-batch', {}, 1], ['POST', '/api/search-auto', {}, 1], ['POST', '/api/search-delete', {}, 1],
        ['POST', '/api/search-delete-all', {}, 1], ['DELETE', '/api/queue', undefined, 1], ['POST', '/api/queue/abc/move', {}, 1], ['GET', '/api/runs/abc'], ['POST', '/api/runs/abc/stop', {}, 1],
        ['POST', '/api/caps', {}, 1], ['POST', '/api/life', {}, 1], ['POST', '/api/daily-check', {}, 1], ['POST', '/api/login', {}, 1], ['GET', '/api/story'],
        ['GET', '/api/settings/notify'], ['POST', '/api/settings/notify', {}, 1], ['POST', '/api/notify/test', {}, 1], ['POST', '/api/notify/find-chat', {}, 1], ['GET', '/api/bot-release'], ['POST', '/api/bot-release', {}, 1],
        ['GET', '/api/backups'], ['POST', '/api/backups', {}, 1], ['POST', '/api/backups/restore', {}, 1], ['GET', '/api/users'], ['POST', '/api/users', {}], ['POST', `/api/users/${B.id}/reset`, {}, 1],
        ['GET', '/api/roles'], ['POST', '/api/roles', {}], ['DELETE', '/api/roles/zzz', undefined, 1], ['GET', '/api/activity'],
        ['GET', '/api/finance/report'], ['GET', '/api/finance/receivables'], ['GET', '/api/finance/experts'], ['GET', `/api/finance/lead/${lid}`], ['GET', '/api/finance/mine'], ['GET', '/api/finance/ledger'],
        ['POST', '/api/finance/ledger', {}], ['POST', `/api/finance/ledger/${pid}`, {}], ['DELETE', `/api/finance/ledger/${pid}`, undefined, 1], ['GET', '/api/finance/settings'], ['POST', '/api/finance/settings', {}, 1],
        ['GET', '/api/errors'], ['POST', '/api/errors/clear', {}, 1],
      ];
      const expected = JSON.parse(execFileSync(php, ['-r', `define('RADYAB', 1); require '${LIB('routes.php')}'; $in = json_decode(stream_get_contents(STDIN), true); $o = []; foreach ($in as $r) $o[] = route_find($r[0], substr($r[1], 4)); echo json_encode($o);`], { input: JSON.stringify(S.map((s) => [s[0], s[1]])), encoding: 'utf8' }));
      const can = (role, rule) => { if (!rule) return null; if (rule.kind === 'public') return true; if (rule.kind === 'user') return true; if (rule.kind === 'bot') return false; const need = Array.isArray(rule.perm) ? rule.perm : [rule.perm]; const pr = rolePerms[role] || []; return pr.includes('*') || need.some((p) => pr.includes(p)); };
      for (let i = 0; i < S.length; i++) {
        const [m, p, body, risky] = S[i];
        ok(`مسیر ${m} ${p} باید قاعده داشته باشد`, !!expected[i], 'rule', 'null', 'host/lib/routes.php');
        if (!expected[i] || expected[i].kind === 'public') continue;
        for (const u of users) {
          const want = can(u.role, expected[i]);
          if (want && risky) continue;
          const r = await call(u.cookie, m, p, body);
          const got = r.status !== 403 && r.status !== 401;
          if (got !== want) bad(`ماتریس: ${u.role} ${m} ${p}`, want ? 'مجاز' : 'ممنوع (۴۰۳)', `${r.status}`, 'host/lib/routes.php:route_guard');
        }
      }
      // ---- object level: expert A against expert B's things ----
      const own = await call(A.cookie, 'GET', '/api/leads');
      const names = (own.json.leads || []).map((l) => l.id);
      ok('کارشناس الف فقط لیدهای خودش را در فهرست می‌بیند', names.every((id) => [L.new, L.await, L.prepaid, L.karn].includes(id)) && names.length === 4, '۴ لید خودش', names.length + ' / ' + names.filter((id) => ![L.new, L.await, L.prepaid, L.karn].includes(id)).join(','), 'host/lib/leads.php:lead_can_see');
      for (const [what, m, p, body] of [
        ['patch', 'POST', `/api/leads/${L.sale}`, { patch: { set: { name: 'x' } } }], ['delete', 'DELETE', `/api/leads/${L.sale}`], ['pay add', 'POST', `/api/leads/${L.sale}/pay`, { kind: 'prepay', amount: 5 }],
        ['pay confirm', 'POST', `/api/leads/${L.sale}/pay/abcdef12`, { action: 'confirm' }], ['msg', 'POST', `/api/leads/${L.sale}/msg`, { kind: 'mother_link' }],
        ['contract-print', 'POST', `/api/leads/${L.sale}/contract-print`, {}], ['contract-data', 'POST', `/api/leads/${L.sale}/contract-data`, {}], ['trade', 'POST', `/api/leads/${L.sale}/trade`, { finalPrice: 1 }],
        ['finance/lead', 'GET', `/api/finance/lead/${L.sale}`], ['visit create', 'POST', '/api/leads/visits', { leadId: L.sale, at: Date.now() + 5e8, carTitle: 'x' }],
        ['contract (sign)', 'POST', `/api/leads/${L.sale}/contract`, { action: 'confirm' }],
      ]) {
        const r = await call(A.cookie, m, p, body);
        ok(`الف نباید به «${what}» لید ب دست بزند`, r.status >= 400 && r.status < 500 && !(r.json.lead && r.json.lead.id === L.sale), '۴xx بدون محتوای لید', `${r.status} ${r.text.slice(0, 60)}`, 'host/lib/leads.php (lead_mutate/lead_can_see)');
      }
      const chk = await call(O, 'GET', '/api/leads'); const sale = chk.json.leads.find((l) => l.id === L.sale);
      ok('لید ب بعد از تلاش‌های الف دست‌نخورده (نام، پرداخت‌ها)', sale && sale.name === 'لید مبایعه' && sale.payments.length === 2, 'دست‌نخورده', sale && [sale.name, sale.payments.length], 'host/lib/leads.php');
      const vis = await call(A.cookie, 'GET', '/api/leads/visits');
      ok('بازدیدهای لید ب برای الف دیده نمی‌شود', !JSON.stringify(vis.json).includes(L.visit), 'بدون بازدید لید ب', 'دیده شد', 'host/lib/leadvisit.php:visits_for_api');
      const cons = await call(A.cookie, 'GET', '/api/leads/contracts');
      ok('فهرست قراردادها برای الف شامل قرارداد لید ب نیست', !JSON.stringify(cons.json).includes(L.sale), 'بدون قرارداد ب', 'دیده شد', 'host/lib/leadvisit.php:lead_contracts_list');
      for (const q of [`?userId=${B.id}`, `?user=${B.id}&uid=${B.id}&expert=${B.id}`]) {
        const mine = await call(A.cookie, 'GET', `/api/finance/mine${q}&month=${M0}`);
        ok(`«حساب من» الف با ${q} همچنان حساب خود الف است`, mine.json.name === A.name, A.name, mine.json.name, 'finance.php:fin_mine');
      }
      const bodyId = await call(A.cookie, 'GET', `/api/finance/mine?month=${M0}`);
      ok('«حساب من» الف: هیچ معامله‌ای از لید ب نیست', !JSON.stringify(bodyId.json).includes(L.sale), 'فقط لیدهای خودش', 'لید ب هست', 'finance.php:fin_mine');
      ok('اپراتور فهرست لید نمی‌بیند', (await call(OP.cookie, 'GET', '/api/leads')).status === 403, '۴۰۳', 'باز', 'routes.php');
      // ---- money fields and phone masking in everything an expert can read ----
      const seen = {};
      seen.list = (await call(A.cookie, 'GET', '/api/leads')).text;
      seen.state = (await call(A.cookie, 'GET', '/api/state')).text;
      seen.patch = (await call(A.cookie, 'POST', `/api/leads/${L.karn}`, { patch: { set: { city: 'تهران' } } })).text;
      seen.create = (await call(A.cookie, 'POST', '/api/leads', { set: { name: 'ساخته الف', phone: '09125550001', request: 'تماس 09125550002' } })).text;
      seen.visits = vis.text; seen.contracts = cons.text; seen.mine = bodyId.text;
      seen.pay = (await call(A.cookie, 'POST', `/api/leads/${L.karn}/pay`, { kind: 'fee', amount: 1000, date: `${M0}/13` })).text;
      seen.cdata = (await call(A.cookie, 'POST', `/api/leads/${L.karn}/contract-data`, {})).text;
      for (const [k, t] of Object.entries(seen)) {
        let j = {}; try { j = JSON.parse(t); } catch (_) { /* text */ }
        const hit = hasKey(j, MONEY_KEYS);
        if (k !== 'mine') ok(`الف در پاسخ «${k}» فیلد مالی نمی‌بیند`, hit.length === 0, 'بدون فیلد مالی', hit.join(','), 'host/lib/leads.php:lead_for_api');
        if (PHONE_RX.test(faToEn(JSON.stringify(j)))) bad(`شمارهٔ کامل در پاسخ «${k}» برای کارشناس بدون مجوز شمارهٔ کامل`, 'شمارهٔ بریده', 'شمارهٔ کامل هست', k === 'cdata' ? 'host/lib/leadvisit.php:lead_contract_data' : 'host/lib/leads.php:lead_for_api');
      }
      const pr = await call(A.cookie, 'POST', `/api/leads/${L.karn}/contract-print`, {});
      if (PHONE_RX.test(faToEn(pr.text))) bad('چاپ قرارداد برای کارشناس شمارهٔ کامل می‌دهد', 'شمارهٔ بریده یا تصمیم مالک', 'شمارهٔ کامل', 'host/lib/leadvisit.php:lead_contract_print');
      const mgr = await call(A.cookie, 'GET', '/api/dashboard/manager');
      eq('داشبورد مدیر برای کارشناس ممنوع است', 403, mgr.status, 'routes.php');
      const mineOther = JSON.parse(bodyId.text);
      ok('«حساب من» الف سهم کارشناس دیگر را نشان نمی‌دهد', !JSON.stringify(mineOther).includes(B.id) && !JSON.stringify(mineOther).includes(B.name), 'بدون ب', 'ب هست', 'finance.php:fin_mine');
      // the manager-level reads must also hide the money from a user without finance.view: the lead drawer's own lead for the expert
      const ownLead = (await call(A.cookie, 'GET', '/api/leads')).json.leads.find((l) => l.id === L.karn);
      ok('لید معامله‌دار خود الف: بدون قیمت نهایی و هزینه', ownLead && hasKey(ownLead, MONEY_KEYS).length === 0, 'بدون فیلد مالی', ownLead && hasKey(ownLead, MONEY_KEYS).join(','), 'leads.php:lead_for_api');
    });

    // =====================================================================================
    await section('3 جریان لید', async () => {
      const get = async (id) => (await call(O, 'GET', '/api/leads')).json.leads.find((l) => l.id === id);
      const T = await mkLead('لید آزمایشی', A);
      for (const to of ['active', 'visit', 'inspect', 'sale', 'transfer', 'settled']) {
        const r = await stage(T, to);
        ok(`لید بدون پرداخت/قیمت به «${to}» نباید برود`, r.status >= 400, '۴xx', `${r.status} → ${r.json.lead && r.json.lead.stage}`, 'host/lib/leads.php:lead_guard_patch');
      }
      const bogus = await stage(L.prepaid, 'bogus-stage');
      const after = await get(L.prepaid);
      ok('مرحلهٔ ناشناخته مرحلهٔ فعلی را پاک نمی‌کند', after && after.stage === 'active' && bogus.status !== 500, 'همان «active»', `${bogus.status} → ${after && after.stage}`, 'host/lib/leads.php:lead_apply_patch/lead_clean_value');
      const arr = await call(O, 'POST', `/api/leads/${L.prepaid}`, { patch: { set: { stage: ['sale'] } } });
      ok('مرحلهٔ آرایه ۵۰۰ نمی‌دهد و عوض نمی‌شود', arr.status < 500 && (await get(L.prepaid)).stage === 'active', '۴xx و بدون تغییر', arr.status, 'leads.php:lead_stage_map');
      const back = await stage(L.sale, 'new'); const sb = await get(L.sale);
      ok('لید مبایعه‌شده (قیمت و پرداخت دارد) با تغییر مرحله به «تازه» برنمی‌گردد', sb.stage !== 'new' || back.status >= 400, 'رد یا ماندن در مرحلهٔ معامله', `${back.status} → ${sb.stage}`, 'host/lib/leads.php:lead_guard_patch');
      await stage(L.sale, 'sale');
      const sal = await call(A.cookie, 'POST', `/api/leads/${L.karn}`, { patch: { set: { stage: 'settled', saleAt: 1, lostAt: 1, finalPrice: 1 } } });
      const kar = (await get(L.karn));
      ok('کارشناس با patch نمی‌تواند saleAt/lostAt/قیمت بگذارد', kar.saleAt !== 1 && kar.lostAt !== 1 && !('finalPrice' in kar && kar.finalPrice === 1), 'نادیده', [kar.saleAt, kar.lostAt], 'leads.php:lead_guard_patch');
      const sett = await call(O, 'POST', `/api/leads/${L.sale}/settle`, {});
      eq('تسویه‌ای که طلب صفر دارد باید مجاز باشد (لید مبایعه ۷۵M = ۱۰+۶۵)', 200, sett.status, 'finance.php:fin_settle');
      // delete guard
      for (const [k, id] of [['پرداخت‌دار', L.prepaid], ['مبایعه‌شده', L.sale], ['بازدید‌دار', L.visit], ['قراردادخورده', L.sale], ['کارنامه‌ای معامله', L.karn], ['منصرف با پیش‌پرداخت', L.lost], ['برگشتی', L.refund]]) {
        const r = await call(O, 'DELETE', `/api/leads/${id}`);
        eq(`حذف لید ${k} باید ۴۰۹ باشد`, 409, r.status, 'host/lib/leads.php:lead_delete_blocked');
      }
      eq('حذف لید ساده مجاز', 200, (await call(O, 'DELETE', `/api/leads/${T}`)).status, 'leads.php');
      // phone dedupe
      const mkp = (phone) => call(O, 'POST', '/api/leads', { set: { name: 'تکراری', phone } });
      const d0 = await mkp('09127770001'); eq('لید اول ساخته می‌شود', 200, d0.status, 'leads.php');
      for (const v of ['09127770001', '۰۹۱۲۷۷۷۰۰۰۱', '+989127770001', '00989127770001', '989127770001', '9127770001', '0912 777 0001', '0912-777-0001']) {
        const r = await mkp(v); eq(`شمارهٔ تکراری «${v}» ۴۰۹`, 409, r.status, 'host/lib/leads.php:lead_phone_key');
      }
      const mv = await call(O, 'POST', `/api/leads/${L.new}`, { patch: { set: { phone: '09127770001' } } });
      ok('تغییر شمارهٔ یک لید به شمارهٔ لید دیگر رد می‌شود', mv.status >= 400, '۴xx', mv.status, 'leads.php:lead_apply_patch');
      // reassignment
      const sw = await call(A.cookie, 'POST', `/api/leads/${L.new}`, { patch: { set: { assignedTo: B.id } } });
      const movedBack = (await get(L.new)).assignedTo;
      eq('کارشناس نمی‌تواند لید خودش را به دیگری واگذار کند', A.id, movedBack, 'host/lib/leads.php:lead_guard_patch assign');
      const ghost = await call(O, 'POST', `/api/leads/${L.new}`, { patch: { set: { assignedTo: 'nosuchuser' } } });
      eq('واگذاری به کاربر ناموجود نادیده گرفته می‌شود', A.id, (await get(L.new)).assignedTo, 'leads.php:lead_guard_patch');
      const red = await call(O, 'POST', '/api/leads/redistribute', {});
      if (red.status === 200 && Array.isArray(red.json.split) && red.json.split.length > 1) {
        const ns = red.json.split.map((x) => x.n); ok('توزیع دوباره: تفاوت سهم‌ها بیش از ۱ نباشد (وزن برابر)', Math.max(...ns) - Math.min(...ns) <= 1, 'اختلاف ≤ ۱', JSON.stringify(red.json.split), 'leads.php:lead_pick_weighted');
      }
      const trn = await call(O, 'POST', '/api/leads/transfer', { from: A.id, to: B.id });
      ok('انتقال لید فقط لیدهای باز را می‌برد (بسته‌ها نه)', trn.status === 200 && !JSON.stringify(trn.json).includes(L.sale), 'بدون لیدهای بسته', trn.status, 'leads.php:lead_transfer');
      const stuck = await get(L.karn);
      ok('لید معامله‌شدهٔ الف بعد از انتقال هنوز مال الف است (سهم کارشناس جابه‌جا نشود)', stuck.assignedTo === A.id, A.id, stuck.assignedTo, 'leads.php:lead_transfer');
      // 48 h deadline (client side: src/leads.js) and the cron check
      const NL = require(path.join(ROOT, 'src', 'leads.js'));
      const t0 = Date.now();
      const ip = NL.inspectionPatch({ stage: 'visit', payments: [{ kind: 'prepay', amount: 1, status: 'confirmed' }] }, { carTitle: 'x', reportGivenAt: t0, result: 'ok' }, [], t0);
      eq('مهلت تصمیم = زمان تحویل گزارش + ۴۸ ساعت', t0 + 48 * 3600000, ip.set && ip.set.decisionDeadline, 'src/leads.js:inspectionPatch');
      const cron = fs.readFileSync(path.join(ROOT, 'host', 'lib', 'leadvisit.php'), 'utf8');
      ok('هشدار مهلت ۴۸ساعتهٔ کارشناسی دوم هم می‌رسد (نه فقط اولی)', !/!empty\(\$l\['decisionNoted'\]\)/.test(cron), 'مقایسهٔ decisionNoted با مهلت', 'هر مهلتی که یک‌بار هشدار داده شد، مهلت‌های بعدی را خاموش می‌کند', 'host/lib/leadvisit.php:147');
      // auto-search dedupe and the price band
      const { autoSearchesFor, queueAutoSearches } = require(path.join(ROOT, 'src', 'leadbot.js'));
      const M = require(path.join(ROOT, 'src', 'leadmatch.js'));
      const lead = (n, w) => ({ id: 'L' + n, stage: 'active', type: 'buyer', want: { models: [{ label: 'پژو ۲۰۶' }], yearMin: 1395, ...w } });
      eq('بودجهٔ دقیقاً ۱٫۳ میلیارد جستجوی خودکار دارد', 1, autoSearchesFor([lead(1, { priceMax: 1.3e9 })]).length, 'src/leadbot.js:MIN_BUDGET');
      eq('بودجهٔ ۱ میلیارد و ۸۰۰ جستجوی خودکار دارد', 1, autoSearchesFor([lead(1, { priceMax: 1.8e9 })]).length, 'src/leadbot.js:MIN_BUDGET');
      eq('بودجهٔ ۱٫۳ میلیارد−۱ ندارد', 0, autoSearchesFor([lead(1, { priceMax: 1.3e9 - 1 })]).length, 'src/leadbot.js:MIN_BUDGET');
      eq('دو لید با یک مدل/سال/بازه یک جستجو', 1, autoSearchesFor([lead(1, { priceMax: 3e9 }), lead(2, { priceMax: 3e9 })]).length, 'src/leadbot.js:autoSearchesFor');
      const fakeCloud = () => { const c = { enabled: true, st: {}, pending: [], scanner: { runs: [] }, q: [], enqueue(l) { this.q.push(...l); }, saveState(o) { Object.assign(this.st, o); } }; return c; };
      try {
        const c = fakeCloud(); const now = Date.now();
        const a = queueAutoSearches(c, [lead(1, { priceMax: 3e9 })], now, () => {});
        const b = queueAutoSearches(c, [lead(1, { priceMax: 3e9 })], now + 60000, () => {});
        ok('جستجوی خودکار یکسان در ۱۲ ساعت دوبار صف نمی‌شود', a > 0 && b === 0, 'نوبت دوم ۰', [a, b], 'src/leadbot.js:queueAutoSearches');
        const c2 = queueAutoSearches(c, [lead(1, { priceMax: 3e9 })], now + 13 * 3600000, () => {});
        ok('بعد از ۱۲ ساعت دوباره صف می‌شود', c2 > 0 || new Date(now + 13 * 3600000).toDateString() !== new Date(now).toDateString(), '>۰', c2, 'src/leadbot.js');
        const c3 = fakeCloud(); const many = Array.from({ length: 14 }, (_, i) => lead(i, { priceMax: 3e9 + i * 1e9, models: [{ label: 'مدل ' + i }] }));
        queueAutoSearches(c3, many, now, () => {});
        ok('سقف ۱۰ جستجوی خودکار در روز', (c3.st.leadAuto && c3.st.leadAuto.n) <= 10, '≤ ۱۰ لید', c3.st.leadAuto && c3.st.leadAuto.n, 'src/leadbot.js:AUTO_PER_DAY');
      } catch (e) { bad('queueAutoSearches اجرا شد', 'بدون خطا', String(e.message).slice(0, 80), 'src/leadbot.js'); }
      const pb = (w) => M.priceBand(w);
      eq('بازهٔ قیمت ۲B: ±۴۰M', [1.96e9, 2.04e9], [pb({ priceMax: 2e9 }).lo, pb({ priceMax: 2e9 }).hi], 'src/leadmatch.js:priceBand');
      eq('بازهٔ قیمت: حداقل تلورانس ۱۰M', 1e7, pb({ priceMax: 1e8 }).tol, 'src/leadmatch.js:priceBand');
      eq('بازهٔ قیمت: سقف تلورانس ۱۰۰M', 1e8, pb({ priceMax: 1e10 }).tol, 'src/leadmatch.js:priceBand');
      eq('بدون سقف: hi=null', null, pb({ priceMin: 1e9 }).hi, 'src/leadmatch.js:priceBand');
      const inv = pb({ priceMin: 3e9, priceMax: 2e9 });
      ok('حداقل بزرگ‌تر از حداکثر: بازهٔ وارونه نباید بدهد', inv.lo <= inv.hi, 'lo ≤ hi', [inv.lo, inv.hi], 'src/leadmatch.js:priceBand');
      const ng = pb({ priceMax: -5 });
      ok('بودجهٔ منفی بازهٔ معتبر نمی‌دهد', ng.hi === null || ng.hi > 0 && ng.lo <= ng.hi && ng.hi < 1e7 === false, 'بدون سقف', [ng.lo, ng.hi], 'src/leadmatch.js:priceBand');
    });

    // =====================================================================================
    await section('4 ورودی', async () => {
      const ld = async (b) => call(O, 'POST', '/api/finance/ledger', { type: 'expense', fundId: 'f1', amount: 1000, cat: 'سایر', date: `${M0}/10`, ...b });
      const dates = [['۱۴۰۵/۰۹/۰۱', 1], ['١٤٠٥/٠٩/٠١', 1], ['1405/9/1', 1], ['1405-09-01', 1], ['1405.9.1', 1], ['1405/09/30', 1], ['1405/09/31', 0], ['1405/10/31', 0], ['1405/07/31', 0], ['1405/06/31', 0], ['1405/12/30', 0], ['1408/12/30', 1], ['1407/12/30', 0], ['1405/09/00', 0], ['1405/13/01', 0], ['1399/09/01', 0], ['1500/01/01', 0], ['', 0], ['abc', 0], ['1405/09/1x', 0], [null, 0], [[], 0]];
      for (const [d, wantOk] of dates) {
        const r = await ld({ date: d });
        const gotOk = r.status === 200;
        if (gotOk !== !!wantOk) bad(`دفتر: تاریخ «${JSON.stringify(d)}»`, wantOk ? 'پذیرفته' : 'رد', `${r.status} ${r.json.row ? r.json.row.date : (r.json.error || '').slice(0, 40)}`, 'finance.php:fin_date/jalali_days');
        if (r.json.row) await call(O, 'DELETE', `/api/finance/ledger/${r.json.row.id}`);
      }
      const amts = [[0, 0], [-5, 0], ['-5', 0], ['abc', 0], ['', 0], ['1,000,000', 1], ['1٬000٬000', 1], ['1500.7', 0], ['1e3', 0], ['۱۲۳۴', 1], ['99999999999999999999', 0], [9e18, 0], [1e15, 0], [null, 0], [[5], 0], ['  500 ', 1]];
      for (const [a, wantOk] of amts) {
        const r = await ld({ amount: a });
        const gotOk = r.status === 200;
        if (gotOk !== !!wantOk) bad(`دفتر: مبلغ ${JSON.stringify(a)}`, wantOk ? 'پذیرفته' : 'رد', `${r.status} ذخیره‌شده=${r.json.row ? r.json.row.amount : (r.json.error || '').slice(0, 40)}`, 'finance.php:fin_ledger_clean (int)fin_digits');
        if (r.json.row) await call(O, 'DELETE', `/api/finance/ledger/${r.json.row.id}`);
      }
      const pa = await call(O, 'POST', '/api/leads', { set: { name: 'ورودی', phone: '09128880001' } }); const pl = pa.json.lead.id;
      for (const [a, wantOk] of [[0, 0], [-5, 0], ['1,000,000', 1], ['1500.7', 0], ['9999999999999999999999', 0], ['5000000', 1]]) {
        const r = await call(O, 'POST', `/api/leads/${pl}/pay`, { kind: 'fee', amount: a, date: `${M0}/10` });
        const got = r.status === 200; const stored = got ? (r.json.lead.payments.slice(-1)[0] || {}).amount : r.json.error;
        if (got !== !!wantOk) bad(`پرداخت: مبلغ ${JSON.stringify(a)}`, wantOk ? 'پذیرفته' : 'رد', `${r.status} ذخیره‌شده=${stored}`, 'leadpay.php:lead_pay_add');
      }
      const tr = await call(O, 'POST', `/api/leads/${pl}/trade`, { finalPrice: '5,000,000,000' });
      ok('قیمت نهایی با جداکنندهٔ هزارگان درست خوانده شود', tr.status !== 200 || tr.json.lead.finalPrice === 5000000000, '۵,۰۰۰,۰۰۰,۰۰۰ یا رد', tr.json.lead && tr.json.lead.finalPrice, 'finance.php:fin_trade_set');
      const badDate = await call(O, 'POST', `/api/leads/${pl}/pay`, { kind: 'fee', amount: 1000, date: '1405/09/31' });
      ok('تاریخ پرداخت ناممکن (۳۱ آذر) رد یا اصلاح شود', badDate.status >= 400 || !(badDate.json.lead.payments.slice(-1)[0] || {}).date.includes('09/31'), 'رد', badDate.json.lead && badDate.json.lead.payments.slice(-1)[0].date, 'leadpay.php:lead_pay_add (date تا ۲۰ نویسه بدون اعتبارسنجی)');
      const tdate = await call(O, 'POST', `/api/leads/${pl}/trade`, { finalPrice: 100, saleDate: '1405/09/31' });
      ok('تاریخ مبایعه‌نامهٔ ناممکن ۳۱ آذر', tdate.status >= 400, 'رد', tdate.status, 'finance.php:fin_date (روز ۳۱ برای همهٔ ماه‌ها)');
      // text sizes
      const big = 'ا'.repeat(2900);
      const bl = await call(O, 'POST', '/api/leads', { set: { name: big, request: big, city: big, phone: '09128880002' }, notes: [{ id: 'nbig', kind: 'info', text: big }] });
      ok('متن خیلی بلند: بدون ۵۰۰ و کوتاه‌شده', bl.status === 200 && bl.json.lead.name.length <= 120 && bl.json.lead.request.length <= 3000, 'کوتاه‌شده', `${bl.status} ${bl.json.lead && bl.json.lead.name.length}`, 'leads.php:lead_clean_value');
      const el = await call(O, 'POST', '/api/leads', { set: { name: '   ', phone: '' } });
      ok('نام و شمارهٔ خالی رد می‌شود', el.status >= 400, '۴xx', el.status, 'leads.php:lead_create');
      const ld2 = await ld({ desc: 'ا'.repeat(2900) }); ok('توضیح دفتر بلند کوتاه می‌شود', ld2.status === 200 && ld2.json.row.desc.length <= 300, '≤۳۰۰', ld2.json.row && ld2.json.row.desc.length, 'finance.php:fin_ledger_clean');
      // double POST (sequential and concurrent)
      const body = { type: 'expense', fundId: 'f1', amount: 777000, cat: 'سایر', date: `${M0}/10`, desc: 'تکراری؟' };
      const before = (await call(O, 'GET', '/api/finance/ledger')).json.rows.length;
      await Promise.all([call(O, 'POST', '/api/finance/ledger', body), call(O, 'POST', '/api/finance/ledger', body)]);
      const after = (await call(O, 'GET', '/api/finance/ledger')).json.rows.length;
      ok('دو ثبت یکسان هم‌زمان در دفتر نباید دو ردیف شود (idempotency)', after - before <= 1, 'یک ردیف', `${after - before} ردیف`, 'finance.php:finance_route POST /finance/ledger (بدون کلید یکتایی)');
      const p0 = (await call(O, 'GET', '/api/leads')).json.leads.find((l) => l.id === pl).payments.length;
      await Promise.all([1, 2].map(() => call(O, 'POST', `/api/leads/${pl}/pay`, { kind: 'fee', amount: 123000, date: `${M0}/10`, ref: 'ABC123' })));
      const p1 = (await call(O, 'GET', '/api/leads')).json.leads.find((l) => l.id === pl).payments;
      ok('دو ثبت پرداخت با یک «شمارهٔ پیگیری» یکسان دو پرداخت نشود', p1.length - p0 <= 1, 'یک پرداخت', `${p1.length - p0} پرداخت`, 'leadpay.php:lead_pay_add');
      const sq = await Promise.all([1, 2].map(() => call(O, 'POST', '/api/leads', { set: { name: 'همزمان', phone: '09129990001' } })));
      eq('دو ساخت هم‌زمان لید با یک شماره: فقط یکی', 1, sq.filter((r) => r.status === 200).length, 'leads.php:lead_create (بررسی و درج جدا از هم)');
      // contract number stability
      const c1 = printed.json.contractNo; const c2 = (await call(O, 'POST', `/api/leads/${L.sale}/contract-print`, {})).json.contractNo;
      eq('بازچاپ قرارداد همان شماره', c1, c2, 'leadvisit.php:lead_contract_print');
      const same3 = await Promise.all([1, 2, 3].map(() => call(O, 'POST', `/api/leads/${L.sale}/contract-print`, {})));
      eq('سه چاپ هم‌زمان همان شماره', [c1, c1, c1], same3.map((r) => r.json.contractNo), 'leadvisit.php:lead_contract_print');
      const ca = await Promise.all([L.karn, L.prepaid, L.visit].map((id) => call(O, 'POST', `/api/leads/${id}/contract-print`, {})));
      const nos = ca.map((r) => r.json.contractNo);
      ok('سه چاپ هم‌زمان سه لید: سه شمارهٔ متفاوت', new Set(nos).size === 3 && nos.every(Boolean), '۳ شمارهٔ یکتا', nos.join(','), 'leadvisit.php:lead_contract_print / contract_no_for (kv contract_seq بدون قفل)');
    });

    // =====================================================================================
    await section('5 سازگاری', async () => {
      const pubDir = path.join(ROOT, 'public');
      const files = fs.readdirSync(pubDir).filter((f) => f.endsWith('.js'));
      const calls = [];
      for (const f of files) {
        const src = fs.readFileSync(path.join(pubDir, f), 'utf8');
        const rx = /\bapi\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1(\s*\+[^,)]*)?(\s*,\s*\{[^]{0,240})?/g;
        let m;
        while ((m = rx.exec(src))) {
          let p = m[2];
          if (!p.startsWith('/api/')) continue;
          const mt = /method:\s*['"](\w+)['"]/.exec(m[4] || '');
          const line = src.slice(0, m.index).split('\n').length;
          if (m[3]) p += 'abcdef12';
          p = p.replace(/\$\{[^}]*\}(\$\{[^}]*\})?/g, (x, g, off) => (/\/leads\/$/.test(p.slice(0, off)) ? 'L0123456789abcd' : /\/runs\/[^/]*\/$/.test(p.slice(0, off)) ? 'stop' : 'abcdef12')).replace(/\$\{.*$/, '').replace(/\?.*$/, '');
          calls.push({ f, line, method: mt ? mt[1].toUpperCase() : 'GET', path: p.replace(/^\/api/, '') });
        }
      }
      const exp = JSON.parse(execFileSync(php, ['-r', `define('RADYAB', 1); require '${LIB('routes.php')}'; $in = json_decode(stream_get_contents(STDIN), true); $o = []; foreach ($in as $r) $o[] = route_find($r[0], $r[1]); echo json_encode($o);`], { input: JSON.stringify(calls.map((c) => [c.method, c.path])), encoding: 'utf8' }));
      const seenBad = new Set(); const lapSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.js'), 'utf8');
      calls.forEach((c, i) => { const k = `${c.method} ${c.path}`; if (!exp[i] && !seenBad.has(k) && !lapSrc.includes(c.path.replace(/\/(abcdef12|L0123456789abcd|stop)$/, ''))) { seenBad.add(k); bad(`api() بدون قاعده در routes.php: ${k}`, 'قاعده', 'یافت نشد', `public/${c.f}:${c.line}`); } });
      // the route names of app.js: every #/name used in the pages has a case
      const appSrc = fs.readFileSync(path.join(pubDir, 'app.js'), 'utf8');
      const cases = new Set([...appSrc.matchAll(/'\/([\w-]+)':\s*'/g)].map((m) => m[1]));
      const hrefs = new Map();
      for (const f of files.concat(['index.html'])) {
        const src = fs.readFileSync(path.join(pubDir, f), 'utf8');
        for (const m of src.matchAll(/['"`]#\/([\w-]+)/g)) if (!hrefs.has(m[1])) hrefs.set(m[1], `public/${f}`);
      }
      for (const [name, where] of hrefs) if (name && !cases.has(name) && !['', 'run', 'ad'].includes(name)) bad(`پیوند «#/${name}» تب/کنترل‌کننده ندارد`, 'case در app.js', 'ندارد', where);
      // the stage keys of the host each have a label in the panel
      const hostStages = (fs.readFileSync(path.join(ROOT, 'host', 'lib', 'leads.php'), 'utf8').match(/const LEAD_STAGES = \[([^\]]*)\]/) || [, ''])[1].match(/'(\w+)'/g).map((s) => s.replace(/'/g, ''));
      const clientSrc = fs.readFileSync(path.join(ROOT, 'src', 'leads.js'), 'utf8');
      for (const s of hostStages) if (!new RegExp(`\\b${s}\\b`).test(clientSrc)) bad(`مرحلهٔ «${s}» در میزبان هست ولی در src/leads.js برچسب/مسیری ندارد`, 'برچسب', 'ندارد', 'src/leads.js');
      for (const f of ['finance.php', 'leadpay.php', 'leadvisit.php']) {
        const t = fs.readFileSync(path.join(ROOT, 'host', 'lib', f), 'utf8');
        for (const m of t.matchAll(/\['(?:new|feasibility|await_pay|active|visit|inspect|sale|transfer|settled)'(?:, *'\w+')*\]/g)) for (const s of m[0].match(/\w+/g)) if (!hostStages.includes(s)) bad(`مرحلهٔ «${s}» در ${f} ناشناخته است`, 'در LEAD_STAGES', 'نیست', `host/lib/${f}`);
      }
    });
  } finally {
    try { server.kill(); } catch (_) { /* gone */ }
  }
  if (fails.length) { console.log(fails.join('\n')); console.log(`\n${fails.length} مورد ناموفق`); process.exitCode = 1; }
  else console.log('audit: بدون مورد ناموفق');
}

main().catch((e) => { console.log('audit crashed: ' + (e && e.stack || e)); process.exit(2); });
