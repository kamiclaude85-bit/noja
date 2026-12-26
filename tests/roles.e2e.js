/*
 * Users, roles and permissions of the online panel, with the real roles, on a real PHP server:
 *   - every route has a rule (nothing can be left open by forgetting a check)
 *   - sales: only his own leads, phone numbers cut, nobody else's lead reachable by list, search, duplicate, patch, delete, export
 *   - operator only adds; viewer changes nothing; market has no leads
 *   - the bot's key works as before (match-feed, matches, no name or phone) and opens nothing else
 *   - a lock for each user name and each address; a temporary password must be changed; the last owner stays
 *   - the permissions in the session reach update.php (and go stale when a role changes)
 *   - the activity log: who, when, what, the device; edits in a row merge; no phone numbers; 90 days
 * Phone numbers in this test are made up.
 *
 *   node tests/roles.e2e.js        (needs PHP; PHP_BIN if it is not on the PATH)
 */
'use strict';

require('./csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8135;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (m) => console.log(m);

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}

async function main() {
  const php = findPhp();
  if (!php) { console.log('roles e2e skipped: PHP not found (set PHP_BIN)'); return; }
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-host.js')], { stdio: 'ignore' });
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-roles-'));
  fs.cpSync(path.join(ROOT, 'dist', 'radyab-host'), site, { recursive: true });
  const server = spawn(php, ['-d', 'display_errors=1', '-S', `127.0.0.1:${PORT}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await (await fetch(BASE)).text(); break; } /* read to the end: Node 24 fails on an unread large body */ catch (_) { await sleep(100); } }

    // ---------- every route has a rule ----------
    say('\n(1) every route of the API has a rule');
    const rc = JSON.parse(execFileSync(php, [path.join(ROOT, 'tests', 'php', 'routes-check.php'), site], { encoding: 'utf8' }));
    say(`    ${rc.routes} routes found in api.php, leads.php and users.php; ${rc.rules} rules; routes without a rule: ${JSON.stringify(rc.missing)}; bad rules: ${JSON.stringify(rc.bad)}`);
    say(`    open on purpose (no session): ${rc.open.join(' | ')}`);
    assert.deepEqual(rc.missing, [], 'a route without a rule');
    assert.deepEqual(rc.bad, [], 'a rule that is not well formed');
    assert.ok(rc.routes >= 40);
    // exactly these are open without a session; a new one must be added here on purpose
    assert.deepEqual(rc.open.map((x) => x.replace(/ .*? /, ' ')).sort(), [
      'bot #^/bot/ads$#', 'bot #^/bot/catalog$#', 'bot #^/bot/poll$#', 'bot #^/bot/release$#', 'bot #^/bot/release/zip$#', 'bot #^/bot/story$#', 'bot #^/bot/sync$#', 'bot #^/cases/match-feed$#', 'bot #^/cases/matches$#', 'bot #^/leads/match-feed$#', 'bot #^/leads/matches$#',
      'public #^/lead-intake$#', 'public #^/session$#', 'public #^/session/methods$#', 'public #^/session/sms(/verify)?$#', 'public #^/vardast-webhook$#'].sort());

    // ---------- setup, the owner ----------
    const form = new URLSearchParams({ user: 'owner', pass: 'owner-pass-123', pass2: 'owner-pass-123' });
    const setupHtml = await (await fetch(`${BASE}setup.php`, { method: 'POST', body: form })).text();
    const botKey = (setupHtml.match(/rk_[a-f0-9]{40}/) || [])[0];
    assert.ok(botKey);
    const call = async (cookie, method, p, body, extra = {}) => {
      const r = await fetch(BASE + p.replace(/^\//, ''), { method, headers: { cookie: cookie || '', ...(extra.headers || {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let json = {}; try { json = JSON.parse(text); } catch (_) { /* csv or empty */ }
      return { status: r.status, json, text, headers: r.headers };
    };
    const login = async (user, pass) => {
      const r = await fetch(`${BASE}api/session`, { method: 'POST', body: JSON.stringify({ user, pass }) });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, json: j, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
    };
    const owner = await login('owner', 'owner-pass-123');
    assert.equal(owner.status, 200, 'the one user of before is the owner, with the same name and password');
    let O = owner.cookie;
    const me = await call(O, 'GET', '/api/me');
    assert.equal(me.json.user.role, 'owner');
    assert.deepEqual(me.json.perms, ['*']);
    assert.equal(me.json.user.id, 'owner');
    // ---- CSRF: a change without the session's token is refused; with it, it passes; GET and bot routes are exempt ----
    assert.ok(/^[a-f0-9]{32}$/.test(me.json.csrf), 'the token comes with /api/me');
    const noTok = await call(O, 'POST', '/api/me/password', { old: 'x', new: 'y' }, { headers: { 'x-csrf-token': '' } });
    assert.equal(noTok.status, 403); assert.equal(noTok.json.csrf, true);
    const badTok = await call(O, 'POST', '/api/me/password', { old: 'x', new: 'y' }, { headers: { 'x-csrf-token': 'f'.repeat(32) } });
    assert.equal(badTok.status, 403); assert.equal(badTok.json.csrf, true);
    const goodTok = await call(O, 'POST', '/api/me/password', { old: 'wrong-old-pass', new: 'a-new-long-pass-1' }, { headers: { 'x-csrf-token': me.json.csrf } });
    assert.notEqual(goodTok.status, 403, 'with the token the request reaches its own check');
    assert.equal((await call(O, 'GET', '/api/me')).status, 200, 'GET needs no token');
    assert.equal((await call('', 'GET', '/api/leads/match-feed', undefined, { headers: { 'x-radyab-key': botKey } })).status, 200, 'bot routes use their own key');
    const roles = (await call(O, 'GET', '/api/roles')).json.roles;
    say('\n(2) the roles made: ' + roles.map((r) => `${r.name} (${r.perms.includes('*') ? 'همه' : r.perms.length})`).join('، '));
    assert.deepEqual(roles.map((r) => r.id).sort(), ['manager', 'market', 'operator', 'owner', 'partner', 'sales', 'viewer']);

    // users, each with a temporary password that must be changed
    const mk = async (username, role, name) => {
      const r = await call(O, 'POST', '/api/users', { username, role, name: name || username });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.user.mustChange, true);
      const temp = r.json.tempPassword;
      const l = await login(username, temp);
      assert.equal(l.json.mustChange, true, 'the temporary password must be changed');
      // until it is changed: nothing else works
      const blocked = await call(l.cookie, 'GET', '/api/state');
      assert.equal(blocked.status, 403); assert.equal(blocked.json.mustChange, true);
      assert.equal((await call(l.cookie, 'POST', '/api/me/password', { old: temp, new: 'short' })).status, 400, 'a short password is refused');
      assert.equal((await call(l.cookie, 'POST', '/api/me/password', { old: 'wrong-old-pass', new: 'a-good-pass-1' })).status, 400);
      assert.equal((await call(l.cookie, 'POST', '/api/me/password', { old: temp, new: 'a-good-pass-1' })).status, 200);
      const again = await login(username, 'a-good-pass-1');
      assert.equal(again.json.mustChange, false);
      return { cookie: again.cookie, id: r.json.user.id };
    };
    const S1 = await mk('sales1', 'sales', 'علی فروش');
    const S2 = await mk('sales2', 'sales', 'مریم فروش');
    const OP = await mk('operator1', 'operator');
    const VW = await mk('viewer1', 'viewer');
    const MK = await mk('market1', 'market');
    const MG = await mk('manager1', 'manager');
    say('    five users made; each had to change the temporary password before anything else');

    // ---------- leads ----------
    say('\n(3) sales sees only his own leads, phone numbers cut');
    const lead = async (ck, set, notes) => { const r = await call(ck, 'POST', '/api/leads', { set, notes }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.lead; };
    const lOwner = await lead(O, { name: 'مشتری مالک', phone: '09120000011', request: 'پژو ۲۰۶، شمارهٔ دوم 09120000012', city: 'تهران' }, [{ id: 'n1', kind: 'info', text: 'تماس با 09120000011' }]);
    const l1 = await lead(S1.cookie, { name: 'مشتری علی', phone: '09123334455', request: 'می‌خواهد دنا؛ همراه 09123334466' }, [{ id: 'n2', kind: 'info', text: 'شمارهٔ دیگر ۰۹۱۲۳۳۳۴۴۶۶' }]);
    const l2 = await lead(S2.cookie, { name: 'مشتری مریم', phone: '09125556677' });
    assert.equal(l1.assignedTo, S1.id, 'a lead is assigned to who made it');
    assert.equal(l1.phone, '0912*****55', 'even the answer to his own create has the phone cut');
    const list1 = (await call(S1.cookie, 'GET', '/api/leads')).json;
    say(`    sales1 reads the list: ${list1.leads.length} lead(s): ${list1.leads.map((l) => `${l.name} ${l.phone}`).join(' | ')}`);
    assert.equal(list1.leads.length, 1);
    assert.equal(list1.leads[0].id, l1.id);
    const raw = JSON.stringify(list1);
    assert.ok(!/0912333445|0912333446|09125556677|09120000011|09120000012/.test(raw), 'no whole number anywhere in the answer');
    assert.ok(!raw.includes('مشتری مالک') && !raw.includes('مشتری مریم'), 'nobody else\'s lead in the list');
    assert.equal(list1.leads[0].phone, '0912*****55');
    assert.match(list1.leads[0].request, /0912\*\*\*\*\*66/, 'a number written inside a text is cut too');
    assert.match(list1.leads[0].notes[0].text, /0912\*\*\*\*\*66/, 'and inside a note');
    const full = (await call(MG.cookie, 'GET', '/api/leads')).json.leads;
    assert.equal(full.length, 3, 'the manager sees all three');
    assert.ok(full.some((l) => l.phone === '09123334455'), 'and the whole numbers');
    // a duplicate phone: no name of somebody else's lead
    const dup = await call(S1.cookie, 'POST', '/api/leads', { set: { name: 'تکراری', phone: '09120000011' } });
    say(`    a number that is another's lead: ${dup.status} — ${dup.json.error} (dup: ${JSON.stringify(dup.json.dup)})`);
    assert.equal(dup.status, 409);
    assert.ok(!JSON.stringify(dup.json).includes('مشتری مالک') && !dup.json.dup, 'the name and id of the other lead stay hidden');
    // patch and delete of somebody else's lead
    const other = await call(S1.cookie, 'POST', `/api/leads/${lOwner.id}`, { patch: { set: { stage: 'needs' } } });
    assert.equal(other.status, 400); assert.match(other.json.error, /پیدا نشد/);
    assert.equal((await call(S1.cookie, 'DELETE', `/api/leads/${lOwner.id}`)).status, 403, 'no delete permission at all');
    // his own lead: a masked echo never overwrites the real number; he cannot hand it to anybody
    const echo = await call(S1.cookie, 'POST', `/api/leads/${l1.id}`, { patch: { set: { phone: l1.phone, request: l1.request, stage: 'needs', assignedTo: S2.id } } });
    assert.equal(echo.status, 200, JSON.stringify(echo.json));
    const fresh = (await call(MG.cookie, 'GET', '/api/leads')).json.leads.find((l) => l.id === l1.id);
    assert.equal(fresh.phone, '09123334455', 'the real number is still there');
    assert.match(fresh.request, /09123334466/, 'and the real text');
    assert.equal(fresh.stage, 'feasibility', 'the stage he changed is saved');
    assert.equal(fresh.assignedTo, S1.id, 'he cannot reassign (no «leads.assign»)');
    // the manager can: then sales2 has it and sales1 does not
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${l1.id}`, { patch: { set: { assignedTo: S2.id } } })).status, 200);
    assert.equal((await call(S1.cookie, 'GET', '/api/leads')).json.leads.length, 0, 'sales1 no longer has it');
    assert.equal((await call(S2.cookie, 'GET', '/api/leads')).json.leads.length, 2, 'sales2 has two now');
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${l1.id}`, { patch: { set: { assignedTo: S1.id } } })).status, 200);

    say('\n(3b) lead transfer: open leads move with a note, closed ones stay');
    const tOpen = await lead(S1.cookie, { name: 'انتقال باز', phone: '09125550001' });
    const tDone = await lead(S1.cookie, { name: 'انتقال بسته', phone: '09125550002' });
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${tDone.id}`, { patch: { set: { stage: 'lost', lostReason: 'فعلاً نمی‌خرد' } } })).status, 200);
    assert.equal((await call(S1.cookie, 'POST', '/api/leads/transfer', { from: S1.id, to: S2.id, confirm: true })).status, 403, 'needs leads.assign');
    const pre = await call(MG.cookie, 'POST', '/api/leads/transfer', { from: S1.id, to: S2.id });
    assert.equal(pre.status, 200, JSON.stringify(pre.json));
    assert.equal(pre.json.done, 0, 'preview moves nothing');
    assert.ok(pre.json.count >= 2, 'the open leads of sales1 are counted (l1 and the new one)');
    const run = await call(MG.cookie, 'POST', '/api/leads/transfer', { from: S1.id, to: S2.id, confirm: true });
    assert.equal(run.json.done, pre.json.count);
    const after = (await call(MG.cookie, 'GET', '/api/leads')).json.leads;
    const byId = (id) => after.find((l) => l.id === id);
    assert.equal(byId(tOpen.id).assignedTo, S2.id, 'open lead moved');
    assert.ok(byId(tOpen.id).notes.some((n) => /^منتقل شد از .+ به .+/.test(n.text)), 'with a note');
    assert.equal(byId(tDone.id).assignedTo, S1.id, 'closed lead stays with the old owner');
    assert.ok(!after.some((l) => l.assignedTo === S1.id && !['settled', 'deal', 'sold', 'lost'].includes(l.stage)), 'sales1 has no open lead left');
    for (const l of after.filter((x) => x.assignedTo === S2.id && x.notes.some((n) => /^منتقل شد/.test(n.text)))) {
      if (l.id !== l2.id) assert.equal((await call(MG.cookie, 'POST', `/api/leads/${l.id}`, { patch: { set: { assignedTo: l.id === tOpen.id || l.id === l1.id ? S1.id : S2.id } } })).status, 200);
    }
    // payment: a stage after await_pay is refused without it; a manager confirms; the first confirmed prepay activates the lead
    const blockedStage = await call(MG.cookie, 'POST', `/api/leads/${tOpen.id}`, { patch: { set: { stage: 'active' } } });
    assert.equal(blockedStage.status, 400, 'host refuses «active» without a payment: ' + JSON.stringify(blockedStage.json));
    const added = await call(S1.cookie, 'POST', `/api/leads/${tOpen.id}/pay`, { kind: 'prepay', amount: 10000000, method: 'card', ref: '1234' });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    const pid = added.json.lead.payments[0].id;
    assert.equal(added.json.lead.payments[0].status, 'pending');
    assert.equal(added.json.lead.paid, false);
    assert.equal((await call(S1.cookie, 'POST', `/api/leads/${tOpen.id}/pay/${pid}`, { action: 'confirm' })).status, 403, 'only leads.pay_confirm confirms');
    const okPay = await call(MG.cookie, 'POST', `/api/leads/${tOpen.id}/pay/${pid}`, { action: 'confirm' });
    assert.equal(okPay.status, 200, JSON.stringify(okPay.json));
    assert.equal(okPay.json.lead.paid, true);
    assert.equal(okPay.json.lead.stage, 'active');
    assert.ok(okPay.json.lead.activeAt > 0);
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${tOpen.id}/pay/${pid}`, { action: 'confirm' })).status, 400, 'a payment is decided once');
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${tOpen.id}`, { patch: { set: { stage: 'visit' } } })).status, 200, 'after the payment the next stage is free');
    // phase 2B: a visit, who sees it, the contract number (same on a reprint)
    const vis = await call(MG.cookie, 'POST', '/api/leads/visits', { leadId: tOpen.id, carTitle: 'پژو ۲۰۶ مدل ۱۳۹۷', at: Date.now() + 3 * 3600e3, place: 'تهران' });
    assert.equal(vis.status, 200, JSON.stringify(vis.json));
    const vid = vis.json.visit.id;
    assert.ok((await call(MG.cookie, 'GET', '/api/leads/visits')).json.visits.some((v) => v.id === vid), 'the manager sees the visit');
    assert.ok((await call(S1.cookie, 'GET', '/api/leads/visits')).json.visits.some((v) => v.id === vid), 'the owner of the lead sees it');
    assert.ok(!(await call(S2.cookie, 'GET', '/api/leads/visits')).json.visits.some((v) => v.id === vid), 'sales2 (own leads only) does not see a visit of another lead');
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/visits/${vid}`, { status: 'done', result: 'needs_inspection' })).json.visit.result, 'needs_inspection');
    const c1 = await call(MG.cookie, 'POST', `/api/leads/${tOpen.id}/contract-print`, {});
    assert.equal(c1.status, 200, JSON.stringify(c1.json));
    assert.match(c1.json.contractNo, /^CG-\d{4}-0001$/);
    assert.equal(c1.json.phone, '09125550001', 'the full phone comes from the stored lead');
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${tOpen.id}/contract-print`, {})).json.contractNo, c1.json.contractNo, 'a reprint reuses the number');
    assert.equal((await call(S2.cookie, 'POST', `/api/leads/${tOpen.id}/contract-print`, {})).status, 400, 'a lead he cannot see is not printable');
    assert.equal((await call(O, 'DELETE', `/api/leads/${tOpen.id}`)).status, 409, 'a lead with a payment is not deleted');
    assert.equal((await call(O, 'DELETE', `/api/leads/${tDone.id}`)).status, 200);

    // phase 3B: «حساب من» is the signed-in user's own statement; an expert cannot read another's by changing an id
    say('\n(3c) expert self-service: only his own numbers');
    assert.equal((await call(O, 'POST', '/api/finance/settings', { expert: { userId: S1.id, pct: 30 } })).status, 200);
    const dl = await lead(S1.cookie, { name: 'معامله شریف', phone: '09125550003' });
    const dp = await call(S1.cookie, 'POST', `/api/leads/${dl.id}/pay`, { kind: 'prepay', amount: 10000000, method: 'card' });
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${dl.id}/pay/${dp.json.lead.payments[0].id}`, { action: 'confirm' })).status, 200);
    assert.equal((await call(O, 'POST', `/api/leads/${dl.id}/trade`, { finalPrice: 5000000000 })).status, 200);
    assert.equal((await call(MG.cookie, 'POST', `/api/leads/${dl.id}`, { patch: { set: { stage: 'sale' } } })).status, 200);
    const mine1 = (await call(S1.cookie, 'GET', '/api/finance/mine')).json;
    assert.equal(mine1.deals.some((d) => d.leadId === dl.id), true, 'sales1 sees his own deal');
    assert.ok(mine1.earned > 0 && mine1.pct === 30, 'with his own pct');
    for (const q of [`?user=${S1.id}`, `?userId=${S1.id}&id=${S1.id}`, `?expert=${S1.id}`]) {
      const other = (await call(S2.cookie, 'GET', `/api/finance/mine${q}`)).json;
      assert.equal(other.deals.length, 0, `sales2 gets his own (empty) statement whatever id he puts in the address ${q}`);
      assert.equal(other.earned, 0);
    }
    assert.notEqual((await call(S2.cookie, 'GET', '/api/finance/mine')).json.name, mine1.name, 'two experts, two statements');
    for (const [m, p] of [['GET', '/api/finance/report'], ['GET', '/api/finance/ledger'], ['GET', '/api/finance/experts'], ['GET', '/api/finance/receivables'], ['GET', `/api/finance/lead/${dl.id}`], ['GET', '/api/dashboard/manager'], ['GET', '/api/finance/settings'], ['POST', `/api/leads/${dl.id}/trade`]]) {
      assert.equal((await call(S1.cookie, m, p, m === 'POST' ? {} : undefined)).status, 403, `an expert has no ${m} ${p}`);
    }
    assert.equal((await call(MG.cookie, 'GET', '/api/dashboard/manager')).status, 200, 'the manager sees the dashboard cards');
    assert.equal((await call(MG.cookie, 'GET', '/api/finance/report')).status, 403, 'but not the money pages (no finance.view)');
    assert.equal((await call(O, 'GET', '/api/dashboard/manager')).status, 200);
    assert.equal((await call(O, 'DELETE', `/api/leads/${dl.id}`)).status, 409, 'a lead with a deal is not deleted');

    say('\n(4) export: the same leads, the same masking; only with its permission');
    assert.equal((await call(S1.cookie, 'GET', '/api/leads/export.csv')).status, 403);
    const exporter = (await call(O, 'POST', '/api/roles', { name: 'خروجی‌گیر', perms: ['leads.view', 'leads.add', 'leads.own_only', 'leads.export'] })).json.role;
    const EX = await mk('exporter1', exporter.id);
    // his own lead: assign one to him
    const lx = await lead(EX.cookie, { name: 'مشتری خروجی', phone: '09127778899' });
    const csv = await call(EX.cookie, 'GET', '/api/leads/export.csv');
    say(`    exporter (own only, phone cut): ${csv.status}, ${csv.text.trim().split('\n').length - 1} row(s): ${csv.text.split('\n')[1].slice(0, 60)}`);
    assert.equal(csv.status, 200);
    assert.ok(csv.text.includes('0912*****99') && !csv.text.includes('09127778899') && !csv.text.includes('مشتری علی') && !csv.text.includes('مشتری مالک'), 'only his lead, the number cut');
    const csvAll = await call(MG.cookie, 'GET', '/api/leads/export.csv');
    assert.equal(csvAll.status, 200);
    assert.ok(csvAll.text.includes('09123334455') && csvAll.text.includes('مشتری مالک'), 'the manager: everything, whole numbers');

    say('\n(5) operator only adds; viewer changes nothing; market has no leads');
    assert.equal((await call(OP.cookie, 'POST', '/api/leads', { set: { name: 'ثبت‌شده توسط اپراتور', phone: '09121110000' } })).status, 200);
    for (const [m, p, b] of [['GET', '/api/leads'], ['POST', `/api/leads/${l1.id}`, { patch: { set: { stage: 'sent' } } }], ['DELETE', `/api/leads/${l1.id}`], ['GET', '/api/ads'], ['GET', '/api/leads/export.csv'], ['POST', '/api/scan', { query: 'دنا' }], ['GET', '/api/users']]) {
      assert.equal((await call(OP.cookie, m, p, b)).status, 403, `operator ${m} ${p}`);
    }
    say('    operator: add 200; list, patch, delete, ads, export, scan, users: 403');
    assert.equal((await call(VW.cookie, 'GET', '/api/leads')).json.leads.length >= 4, true, 'viewer sees all leads');
    assert.ok((await call(VW.cookie, 'GET', '/api/leads')).json.leads.every((l) => /\*/.test(l.phone)), 'with the numbers cut');
    assert.equal((await call(VW.cookie, 'GET', '/api/ads')).status, 200);
    for (const [m, p, b] of [['POST', '/api/leads', { set: { name: 'x', phone: '09120001111' } }], ['POST', `/api/leads/${l1.id}`, { patch: { set: { stage: 'sent' } } }], ['DELETE', `/api/leads/${l1.id}`],
      ['POST', '/api/ads/abc123/crm', { action: 'stage' }], ['POST', '/api/scan', { query: 'دنا' }], ['POST', '/api/scan-batch', { items: [{ query: 'دنا' }] }], ['POST', '/api/caps', {}], ['POST', '/api/daily-check'],
      ['POST', '/api/search-delete', { key: 'x' }], ['POST', '/api/search-delete-all', { confirm: 'حذف' }], ['DELETE', '/api/queue'], ['POST', '/api/runs/abc/stop'], ['GET', '/api/backups'], ['POST', '/api/backups'],
      ['POST', '/api/settings/notify', {}], ['GET', '/api/settings/notify'], ['POST', '/api/bot-release?version=1&sha256=' + 'a'.repeat(64)], ['GET', '/api/users'], ['POST', '/api/users', {}], ['GET', '/api/roles'],
      ['GET', '/api/activity'], ['GET', '/api/errors'], ['POST', '/api/errors/clear'], ['GET', '/api/leads/settings'], ['POST', '/api/leads/keys', { name: 'x' }], ['POST', '/api/leads/import', { rows: [] }]]) {
      assert.equal((await call(VW.cookie, m, p, b)).status, 403, `viewer ${m} ${p}`);
    }
    say('    viewer: 28 changing or private routes, every one 403; reading leads (cut) and ads works');
    assert.equal((await call(MK.cookie, 'GET', '/api/ads')).status, 200);
    assert.equal((await call(MK.cookie, 'POST', '/api/scan', { query: 'دنا' })).status, 200);
    assert.equal((await call(MK.cookie, 'GET', '/api/leads')).status, 403);
    assert.equal((await call(MK.cookie, 'GET', '/api/leads/export.csv')).status, 403);
    say('    market: ads and searches 200; leads 403');

    say('\n(6) the bot works as before, with its key, and opens nothing else');
    const feed = await call('', 'GET', '/api/leads/match-feed', undefined, { headers: { 'x-radyab-key': botKey } });
    assert.equal(feed.status, 200);
    assert.ok(!/مشتری|0912|name|phone/.test(JSON.stringify(feed.json.leads)), 'match-feed has no name and no phone');
    assert.equal((await call('', 'POST', '/api/leads/matches', { at: Date.now(), matches: [] }, { headers: { 'x-radyab-key': botKey } })).status, 200);
    assert.equal((await call('', 'POST', '/api/bot/sync', { state: {}, ads: [] }, { headers: { 'x-radyab-key': botKey } })).status, 200);
    assert.equal((await call('', 'GET', '/api/bot/release', undefined, { headers: { 'x-radyab-key': botKey } })).status, 200);
    for (const [m, p] of [['GET', '/api/leads'], ['GET', '/api/ads'], ['GET', '/api/users'], ['GET', '/api/activity'], ['GET', '/api/leads/export.csv'], ['GET', '/api/state'], ['GET', '/api/backups']]) {
      assert.equal((await call('', m, p, undefined, { headers: { 'x-radyab-key': botKey } })).status, 401, `bot key ${p}`);
    }
    // and a user cannot use the bot's paths
    assert.equal((await call(MG.cookie, 'GET', '/api/leads/match-feed')).status, 403);
    assert.equal((await call(O, 'POST', '/api/bot/sync', { state: {} })).status, 403);
    say('    match-feed (no name, no phone), matches, sync, release: 200 with the key; leads, ads, users, activity, export, state, backups: 401 with it; a user on the bot\'s paths: 403');
    assert.equal((await call('', 'GET', '/api/zzz-new-route')).status, 404, 'an unknown route is not found, never open');
    assert.equal((await call(O, 'GET', '/api/zzz-new-route')).status, 404);

    say('\n(7) the permissions in the session reach update.php');
    const upd = async (ck) => (await fetch(`${BASE}update.php?action=info`, { headers: { cookie: ck } })).status;
    assert.equal(await upd(O), 200, 'the owner');
    assert.equal(await upd(S1.cookie), 403, 'sales: 403');
    assert.equal(await upd(MG.cookie), 403, 'manager (no «backup.manage»): 403');
    const updRole = (await call(O, 'POST', '/api/roles', { name: 'به‌روزرسان', perms: ['backup.manage'] })).json.role;
    const UP = await mk('updater1', updRole.id);
    assert.equal(await upd(UP.cookie), 200, 'a user with «backup.manage»');
    // the role is changed: his session is old until the panel refreshes it; update.php refuses an old session
    assert.equal((await call(O, 'POST', `/api/roles/${updRole.id}`, { perms: ['dash.view'] })).status, 200);
    assert.equal(await upd(UP.cookie), 403, 'old session after a role change');
    await call(UP.cookie, 'GET', '/api/me');
    assert.equal(await upd(UP.cookie), 403, 'refreshed: the permission is gone');
    say('    owner 200, sales 403, manager 403, a «backup.manage» user 200; after the role lost it: 403 (old session, then refreshed)');
    // a disabled user is out at once
    assert.equal((await call(O, 'POST', `/api/users/${UP.id}`, { active: false })).status, 200);
    assert.equal((await call(UP.cookie, 'GET', '/api/state')).status, 401, 'a disabled user is signed out at his next request');
    assert.equal((await login('updater1', 'a-good-pass-1')).status, 401, 'and cannot sign in');

    say('\n(8) the last owner stays; nobody gives what he does not have; only an owner touches an owner');
    assert.equal((await call(O, 'POST', '/api/users/owner', { active: false })).status, 409, 'the last owner cannot be disabled');
    assert.equal((await call(O, 'POST', '/api/users/owner', { role: 'manager' })).status, 409, 'nor lowered');
    const umRole = (await call(O, 'POST', '/api/roles', { name: 'مدیر کاربران', perms: ['users.manage', 'leads.view'] })).json.role;
    const UM = await mk('usermgr1', umRole.id);
    assert.equal((await call(UM.cookie, 'POST', '/api/users', { username: 'rogue1', role: 'owner' })).status, 403, 'only an owner gives the owner role');
    assert.equal((await call(UM.cookie, 'POST', '/api/users/owner/reset')).status, 403, 'nor resets the owner');
    assert.equal((await call(UM.cookie, 'POST', '/api/users/owner', { name: 'x' })).status, 403);
    assert.equal((await call(UM.cookie, 'POST', '/api/roles', { name: 'خطرناک', perms: ['backup.manage'] })).status, 403, 'a permission he does not hold cannot be given');
    assert.equal((await call(UM.cookie, 'POST', '/api/roles', { name: 'کوچک', perms: ['leads.view'] })).status, 200, 'one he holds can');
    assert.equal((await call(UM.cookie, 'POST', '/api/roles/manager', { perms: ['dash.view'] })).status, 403, 'a role with more than he has cannot be edited');
    assert.equal((await call(O, 'POST', '/api/roles/owner', { perms: [] })).status, 403, 'the owner role is fixed');
    assert.equal((await call(O, 'DELETE', '/api/roles/sales')).status, 409, 'a ready role cannot be deleted');
    assert.equal((await call(O, 'DELETE', `/api/roles/${umRole.id}`)).status, 409, 'a role in use cannot be deleted');
    const second = await call(O, 'POST', '/api/users', { username: 'owner2', role: 'owner' });
    assert.equal(second.status, 200);
    const OWNER2 = await login('owner2', second.json.tempPassword);
    await call(OWNER2.cookie, 'POST', '/api/me/password', { old: second.json.tempPassword, new: 'owner2-pass-1' });
    const O2 = (await login('owner2', 'owner2-pass-1')).cookie;
    assert.equal((await call(O2, 'POST', '/api/users/owner', { active: false })).status, 200, 'with a second owner the first may be disabled');
    assert.equal((await call(O, 'GET', '/api/state')).status, 401, 'and is out at his next request');
    assert.equal((await call(O2, 'POST', '/api/users/owner', { active: true })).status, 200);
    O = (await login('owner', 'owner-pass-123')).cookie; // his session was closed when he was disabled: he signs in again
    assert.equal((await call(O2, 'POST', `/api/users/${second.json.user.id}`, { active: false })).status, 200, 'two owners: one may be disabled by the other');
    assert.equal((await call(O, 'GET', '/api/state')).status, 200);
    assert.equal((await call(O, 'POST', `/api/users/${second.json.user.id}`, { active: true })).status, 200);
    say('    done');

    say('\n(9) the activity log');
    // three quick edits of one field of one lead: one row
    const o2lead = await lead(O2, { name: 'مشتری لاگ', phone: '09129990000' });
    for (const st of ['needs', 'await_pay', 'feasibility']) await call(O2, 'POST', `/api/leads/${o2lead.id}`, { patch: { set: { stage: st } } });
    const act = (await call(O2, 'GET', '/api/activity?limit=300')).json;
    const rows = act.log;
    say(`    ${rows.length} rows; the last: ${rows.slice(0, 6).map((r) => `${r.actor_name || '—'}: ${r.action} ${r.target} ${r.detail}`).join(' | ').slice(0, 330)}`);
    const edits = rows.filter((r) => r.action === 'lead_edit' && r.target === 'مشتری لاگ' && /مرحله/.test(r.detail));
    assert.equal(edits.length, 1, 'three edits of one field in a row are one row');
    assert.match(edits[0].detail, /مرحله: new → feasibility/, 'first value → last value');
    for (const need of ['login', 'login_fail', 'lead_add', 'lead_assign', 'user_add', 'user_disable', 'role_add', 'role_edit', 'password_change', 'lead_export']) {
      assert.ok(rows.some((r) => r.action === need), `an event «${need}» is in the log`);
    }
    const addRow = rows.find((r) => r.action === 'lead_add' && r.actor_name === 'علی فروش');
    assert.ok(addRow && addRow.at > 0 && ['کامپیوتر', 'گوشی'].includes(addRow.device), 'who, when, the device');
    assert.ok(!/0912\d{7}|۰۹۱۲/.test(JSON.stringify(rows)), 'no phone number in the whole log');
    assert.equal((await call(S1.cookie, 'GET', '/api/activity')).status, 403, 'only with «activity.view»');
    assert.equal((await call(MG.cookie, 'GET', '/api/activity')).status, 200, 'the manager has it');
    const chk = JSON.parse(execFileSync(php, [path.join(ROOT, 'tests', 'php', 'roles-check.php'), site], { encoding: 'utf8' }));
    say(`    merge: ${JSON.stringify(chk.merged)}; back to the first value: ${chk.mergedBack} row; another lead / another field: ${chk.separate} rows; note: ${chk.noteDetail}; 91-day row purged: ${chk.purged}`);
    assert.deepEqual(chk.merged, ['مرحله: new → visit']);
    assert.equal(chk.mergedBack, 0);
    assert.equal(chk.separate, 2);
    assert.ok(!/09|۰۹/.test(chk.noteDetail));
    assert.ok(chk.purged >= 1 && chk.oldLeft === 0 && chk.keepDays === 90);
    assert.deepEqual(chk.mask, ['0912*****55', '0912*****55', '0912*****55', 'زنگ بزن 0912*****55 یا 0912*****56 ممنون']);

    say('\n(10) locks: one for each user name, one for each address');
    for (let i = 0; i < 5; i++) assert.equal((await login('sales2', 'wrong-password-x')).status, i < 4 ? 401 : 401);
    const locked = await login('sales2', 'a-good-pass-1');
    say(`    sales2 after 5 wrong tries: ${locked.status} (retry in ${locked.json.retryAfter}s)`);
    assert.equal(locked.status, 429, 'sales2 is locked, even with the right password');
    assert.equal((await login('sales1', 'a-good-pass-1')).status, 200, 'sales1 is not');
    assert.equal((await login('owner2', 'owner2-pass-1')).status, 200, 'nor the owner');
    // unknown user names are counted the same way (nothing tells which names exist)
    for (let i = 0; i < 5; i++) await login('nobody-here', 'x');
    assert.equal((await login('nobody-here', 'x')).status, 429);
    // the address: 20 wrong tries with different names lock the address
    for (let i = 0; i < 20; i++) await login(`guess${i}`, 'x');
    const ipLocked = await login('sales1', 'a-good-pass-1');
    say(`    this address after 20 wrong tries: ${ipLocked.status}`);
    assert.equal(ipLocked.status, 429, 'the address is locked');
    // (all the tests above ran from this one address: the lock is the last thing here)

    say('\nroles e2e OK — (1) every route has a rule · (3) sales: own leads, phones cut, no leak through list/duplicate/patch/delete · (4) export same rules · (5) operator, viewer, market · (6) the bot as before · (7) update.php reads the session · (8) last owner, no escalation · (9) activity log · (10) locks per user and per address');
  } finally {
    server.kill();
    fs.rmSync(site, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
