/**
 * Vardast webhook (host/lib/vardast.php): signature ok / bad / old timestamp / two-value rotation,
 * duplicate event id, duplicate phone → a note and no second lead, order for an unknown phone → a lead.
 *   node tests/vardast.test.js        (needs PHP; set PHP_BIN if php is not on the PATH)
 */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };
const eq = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}

const SECRET = 'whsec_test_' + 'a1b2c3d4e5f6';
const NOW = 1800000000;
const sig = (ts, raw, secret = SECRET) => 'v1=' + crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
const ev = (id, type, data) => JSON.stringify({ id, type, api_version: '2025-01', created_at: NOW, channel_id: 'ch_1', data });
const mk = (raw, o = {}) => { const ts = o.ts ?? NOW; return { raw, headers: { 'x-vardast-timestamp': String(ts), 'x-vardast-signature': o.sig ?? sig(ts, raw) } }; };

const e1 = ev('evt_1', 'lead.created', { full_name: 'علی آزمایشی', phone_number: '+989121110001', username: 'ali_test', platform: 'IG', contact_id: 'c1', message: 'مزدا ۳ می‌خوام' });
const e2 = ev('evt_2', 'lead.created', { full_name: 'رضا', phone_number: '+989121110002', username: 'reza_t', platform: 'IG', contact_id: 'c2' });
const e3 = ev('evt_3', 'lead.created', { full_name: 'علی دوباره', phone_number: '+989121110001', username: 'ali_test', platform: 'IG', contact_id: 'c1', message: 'مزدا ۳ می‌خوام' });
const e4 = ev('evt_4', 'order.created', { full_name: 'سارا', phone_number: '+989121110003', username: 'sara_t', platform: 'IG', address: 'تهران، خیابان آزمایش ۱۲', items: [{ title: 'کاور', qty: 2 }] });
const e5 = ev('evt_5', 'webhook.verification', {});
const e6 = ev('evt_6', 'something.else', {});
const e7 = ev('evt_7', 'lead.created', { full_name: 'x', phone_number: '+989121110009' });

const x1 = ev('evt_x1', 'lead.created', { full_name: 'نیما', phone_number: '+989121110004', username: 'nima_t', platform: 'IG', contact_id: 'c4' });
const x2 = ev('evt_x2', 'lead.created', { full_name: 'نیما دوباره', phone_number: '+989121110004', username: 'nima_t', platform: 'IG', contact_id: 'c4' });
const x3 = ev('evt_x3', 'lead.created', { full_name: 'پیام', phone_number: '+989121110005', username: 'payam_t', platform: 'IG', contact_id: 'c5' });
const extra = [mk(x1), mk(x2), mk(x3)];
// drops: no event id at all · a body that is not JSON · a processing failure that must be retried
const drop = [mk(JSON.stringify({ type: 'lead.created', data: { full_name: 'بی‌شناسه', phone_number: '+989121110006' } })), mk('not json at all'), mk(ev('evt_f1', 'lead.created', { full_name: 'خطا', phone_number: '+989121110007' }))];

const cases = [
  mk(e1),                                                          // 0 ok → lead 1
  mk(e7, { sig: sig(NOW, e7, 'wrong-secret') }),                   // 1 bad signature
  mk(e7, { ts: NOW - 301 }),                                       // 2 old timestamp (signed right)
  mk(e7, { ts: NOW + 301 }),                                       // 3 future timestamp
  mk(e2, { sig: `${sig(NOW, e2, 'old-secret')}, ${sig(NOW, e2)}` }), // 4 rotation: second value matches → lead 2
  mk(e1),                                                          // 5 same event id again → duplicate
  mk(e3),                                                          // 6 same phone, new event → note only
  mk(e4),                                                          // 7 order, unknown phone → lead 3
  mk(e5),                                                          // 8 verification
  mk(e6),                                                          // 9 unknown type
  mk(e1.replace('ali_test', 'tampered')),                          // 10 body changed after signing: bad (sig of e1)
];
cases[10].headers['x-vardast-signature'] = sig(NOW, e1);

const php = findPhp();
if (!php) { console.log('vardast test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-vardast-'));
try {
  const site = path.join(dir, 'site');
  fs.mkdirSync(path.join(site, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'host', 'lib'), path.join(site, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(site, 'config.php'), `<?php
const RADYAB_DB_DRIVER = 'sqlite';
const RADYAB_DB_HOST = 'localhost';
const RADYAB_DB_NAME = '';
const RADYAB_DB_USER = '';
const RADYAB_DB_PASS = '';
const RADYAB_DB_SQLITE = __DIR__ . '/data/radyab.sqlite';
const RADYAB_BOT_KEY = 'rk_test';
`);
  const scn = path.join(dir, 'scenario.json');
  fs.writeFileSync(scn, JSON.stringify({ secret: SECRET, now: NOW, cases, extra, drop }));
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'vardast-check.php'), site, scn], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'the PHP check printed no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));

  eq(o.beforeSecret, 404, 'no secret set: the door is not there');
  eq(o.challenge, [200, 'abc123XYZ'], 'verification: the challenge comes back as plain text, even unsigned and before a secret is set');
  eq(o.codes, [200, 401, 401, 401, 200, 200, 200, 200, 200, 200, 401], 'signature ok / bad / old / future / rotation / duplicate / note / order / verification / unknown');
  ok(o.bodies[5].duplicate === true, 'the same event id again is a duplicate');
  ok(o.bodies[9].ignored === true, 'an unknown event type is ignored');
  eq(o.extra, [{ code: 200, calls: 1 }, { code: 200, calls: 0 }, { code: 200, calls: 0 }], 'new lead → one alert at once; the duplicate phone (a note) → none; a sender that throws → still 200');
  ok(o.callInfo[0] === 'new_lead' && o.callInfo[1].startsWith('لید جدید: ') && o.callInfo[1].includes('نیما') && !o.callInfo[2].includes('اینستاگرام:') && o.callInfo[3].startsWith("#/leads?id="), 'alert: kind, title, name in the body, click opens that lead');
  eq(o.leadsAfter, 5, 'the lead of the throwing case was still made (3 + 2)');
  eq(o.drop.noId, [200, true], 'no event id: the lead is still made');
  eq(o.drop.badJson, [400, true], 'bad JSON: 400 and a log line');
  eq(o.drop.failed, [500, false], 'a failing event answers 500 (retry) and its id is released');
  eq(o.drop.retry, [200, true], 'the retry of the same event id is processed and makes the lead');
  ok(o.drop.noPhone && o.drop.noPhone.includes('فیلدها: full_name'), 'no phone: the log names the fields, not the values');
  eq(o.drop.logHasPhone, false, 'the failure line never carries the full phone');
  eq(o.bigBody, 413, 'over 256 KB is refused');
  eq(o.leadCount, 3, 'three leads: the duplicate phone made no fourth');
  eq(o.lead1.source, 'اینستاگرام (وردست)', 'source name');
  eq(o.lead1.instagram, 'ali_test', 'instagram username');
  ok(o.lead1.notes.some((t) => t.includes('از وردست دوباره آمد')), 'the second lead.created of the same phone became a note');
  eq(o.lead1.name, 'علی آزمایشی', 'the existing lead was not renamed');
  ok(o.lead1.notes.some((t) => t.includes('مزدا ۳ می‌خوام')), 'what the customer wrote (any extra field) is kept in the lead text');
  ok(o.lead2 && o.lead2.name === 'رضا', 'rotation: the lead of the second signature value exists');
  ok(o.lead3 && o.lead3.notes.some((t) => t.includes('تهران، خیابان آزمایش ۱۲') && t.includes('کاور')), 'order for an unknown phone made a lead with address and items');
  ok(o.lead1.assignedTo !== '', 'assigned (owner when no rule)');
  eq(o.alerts, 3, 'one «لید جدید» alert per created lead (the owner), none for the note');
  const lines = o.log.map((r) => `${r.target} ${r.detail}`).join('\n');
  ok(!lines.includes(SECRET) && !lines.includes('989121110001') && !lines.includes('09121110001'), 'the log has no secret and no full phone');
  ok(/0912\*\*\*\*001/.test(lines), 'masked phone in the log');
  eq(o.public.configured, true, 'status: configured');
  ok(o.public.lastAt > 0 && !JSON.stringify(o.public).includes(SECRET), 'last event shown, the secret never');
  eq([o.purged, o.eventsLeft], [1, 4], 'the 30-day purge drops only the old event id');
  console.log(`vardast test: ${checks} checks passed`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
