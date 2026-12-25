/* «ارجاع» on a real PHP server: owner refers, no leads.assign is refused, only the target is told, undo.
 * node tests/refer.e2e.js          (PHP_BIN if php is not on the PATH; KEEP=1 leaves the server up to look at) */
'use strict';
require('./csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const PORT = 8141;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const php = [process.env.PHP_BIN, 'C:\\xampp\\php\\php.exe', 'php'].find((c) => { try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return true; } catch (_) { return false; } });

(async () => {
  if (!php) { console.log('refer e2e skipped: PHP not found'); return; }
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-host.js')], { stdio: 'ignore' });
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-refer-'));
  fs.cpSync(path.join(ROOT, 'dist', 'radyab-host'), site, { recursive: true });
  const server = spawn(php, ['-S', `127.0.0.1:${PORT}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await (await fetch(BASE)).text(); break; } catch (_) { await sleep(100); } }
    await (await fetch(`${BASE}setup.php`, { method: 'POST', body: new URLSearchParams({ user: 'owner', pass: 'owner-pass-123', pass2: 'owner-pass-123' }) })).text();
    const call = async (cookie, method, p, body) => {
      const r = await fetch(BASE + p, { method, headers: { cookie: cookie || '' }, body: body && JSON.stringify(body) });
      return { status: r.status, json: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
    };
    const login = async (user, pass) => (await call('', 'POST', 'api/session', { user, pass })).cookie;
    const O = await login('owner', 'owner-pass-123');
    const mk = async (username, role, name) => {
      const r = await call(O, 'POST', 'api/users', { username, role, name });
      const c = await login(username, r.json.tempPassword);
      await call(c, 'POST', 'api/me/password', { old: r.json.tempPassword, new: 'a-good-pass-1' });
      return { id: r.json.user.id, cookie: await login(username, 'a-good-pass-1') };
    };
    const S1 = await mk('sales1', 'sales', 'علی فروش');
    const S2 = await mk('sales2', 'sales', 'مریم فروش');
    const MG = await mk('manager1', 'manager', 'سارا مدیر');
    const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
    const sub = await call(S2.cookie, 'POST', 'api/alerts/subscribe', { subscription: { endpoint: 'https://127.0.0.1:9/push', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } } });
    assert.equal(sub.status, 200, JSON.stringify(sub.json));

    const add = async (set) => (await call(O, 'POST', 'api/leads', { set })).json.lead;
    const lead = await add({ name: 'مشتری آزمایشی', phone: '09120000011', nextCall: Date.now() + 5 * 86400000 });
    await add({ name: 'خریدار دوم با یک نام خیلی خیلی بلند برای دیدن ردیف', phone: '09120000012' });
    await add({ name: 'همکار آزمایشی', phone: '09120000013', type: 'partner' });
    await add({ name: 'فروشنده', phone: '09120000014', type: 'seller', own: { model: 'پژو ۲۰۶', price: 500000000 } });

    const list = (await call(O, 'GET', 'api/leads')).json;
    assert.ok(list.assignees.some((u) => u.id === S2.id), 'assignees come with the list');
    assert.equal((await call(S1.cookie, 'GET', 'api/leads')).json.assignees, undefined);

    // refused without leads.assign (the lead is the caller's own, so only the right is missing)
    const own = (await call(S1.cookie, 'POST', 'api/leads', { set: { name: 'لید علی', phone: '09120000015' } })).json.lead;
    const no = await call(S1.cookie, 'POST', `api/leads/${own.id}`, { refer: { to: S2.id } });
    assert.equal(no.status, 403, JSON.stringify(no.json));

    const ref = await call(O, 'POST', `api/leads/${lead.id}`, { refer: { to: S2.id, note: 'x'.repeat(400) } });
    assert.equal(ref.status, 200, JSON.stringify(ref.json));
    const l = ref.json.lead;
    assert.equal(l.assignedTo, S2.id);
    assert.equal(l.assignedBy, 'owner');
    assert.ok(l.assignedAt > 0 && Math.abs(l.nextCall - Date.now()) < 60000, 'next call is today');
    const note = l.notes.at(-1).text;
    assert.ok(note.startsWith('ارجاع به مریم فروش — ') && note.endsWith(' ' + 'x'.repeat(300)), 'history entry, note cut at 300');

    const db = new DatabaseSync(path.join(site, 'data', 'radyab.sqlite'));
    const rows = () => db.prepare("SELECT user_id, status, push_state FROM radyab_alerts WHERE kind = 'referral'").all();
    assert.equal(rows().length, 1, 'one alert');
    assert.equal(rows()[0].user_id, S2.id);
    assert.equal(rows()[0].status, 'new', 'in the bell (the dry run does not hold it)');
    assert.ok(rows()[0].push_state && rows()[0].push_state !== 'none', 'phone push tried or held: ' + rows()[0].push_state);
    assert.equal((await call(S2.cookie, 'GET', 'api/alerts')).json.unread, 1);
    for (const c of [O, S1.cookie, MG.cookie]) assert.ok(!(await call(c, 'GET', 'api/alerts')).json.items.some((a) => a.kind === 'referral'));

    const undo = await call(O, 'POST', `api/leads/${lead.id}`, { refer: { undo: true } });
    assert.equal(undo.status, 200, JSON.stringify(undo.json));
    assert.equal(undo.json.lead.assignedTo, 'owner');
    assert.equal(undo.json.lead.nextCall, lead.nextCall);
    assert.equal(undo.json.lead.notes.length, (lead.notes || []).length);
    assert.equal(rows()[0].status, 'hidden');

    await call(MG.cookie, 'POST', `api/leads/${lead.id}`, { refer: { to: MG.id } }); // to himself: no alert
    assert.equal(rows().length, 1, 'no alert for oneself');
    db.close();
    console.log('refer e2e OK: owner refers, 403 without leads.assign, alert to the target only, undo');
    if (process.env.KEEP) { console.log(`up at ${BASE}`); await sleep(3600000); }
  } finally { server.kill(); }
})().catch((e) => { console.error(e); process.exit(1); });
