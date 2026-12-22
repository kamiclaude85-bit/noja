/* «پیگیری لید»: the next step of a lead, the «جواب نداد» rhythm, reading dates from a note, the queue. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../src/leads');
const { Cloud } = require('../src/cloud');

const HOUR = 36e5;
const at = (dayOffset, hour, min = 0) => { const d = new Date(2026, 10, 30, hour, min, 0, 0); d.setDate(d.getDate() + dayOffset); return d.getTime(); };
const NOW = at(0, 10); // a Monday, 10:00 local time
const T = L.dayOf(NOW);
const lead = (extra = {}) => ({ id: `L${Math.random().toString(16).slice(2, 16).padEnd(14, '0')}`, name: 'مشتری', phone: '09990000001', type: 'buyer', stage: 'new', notes: [], createdAt: NOW - HOUR, ...extra });
const step = (l, kind, now, opts) => { const r = L.act(l, kind, opts || {}, now); return { l: L.applyPatch(l, r.patch), r }; };

test('«جواب نداد»: 6 tries in 7 days (same day, 3 hours later, day 1, 2, 4, 7), then monthly; SMS after try 2 and 4 only', () => {
  let l = lead();
  const tries = [at(0, 10), at(0, 13), at(1, 10), at(2, 10), at(4, 10), at(7, 10)];
  const expectDay = [T, T + 1, T + 2, T + 4, T + 7, T + 37];
  const sms = [];
  tries.forEach((t, i) => {
    const { l: next, r } = step(l, 'na', t);
    l = next;
    if (r.patch.sms) sms.push(r.patch.sms.attempt);
    assert.equal(L.dayOf(l.nextCall), expectDay[i], `try ${i + 1}: next try on day ${expectDay[i] - T}`);
    if (i === 0) assert.equal(l.callRetryAt, at(0, 13), 'try 2 is three hours after try 1, the same day');
    else assert.equal(l.callRetryAt, undefined);
    const pl = L.plan(l, t + 60000);
    assert.equal(pl.k, i + 1);
    assert.equal(pl.kind, i + 1 >= 6 ? 'recall' : 'na');
  });
  assert.deepEqual(sms, [2, 4], 'an SMS goes after the 2nd and the 4th unanswered call, never more');
  assert.match(L.plan(l, at(7, 11)).why, /بازگشت ماهانه/);
  // the try-1 retry waits in «بعداً امروز» until its hour, then comes to the top
  const one = step(lead(), 'na', at(0, 10)).l;
  assert.equal(L.plan(one, at(0, 11)).wait, true);
  assert.equal(L.plan(one, at(0, 13, 5)).wait, false);
  // a first unanswered call late in the evening: the second try is tomorrow, not after midnight
  const late = step(lead(), 'na', at(0, 22)).l;
  assert.equal(L.dayOf(late.nextCall), T + 1);
  assert.equal(late.callRetryAt, undefined);
  // a talk breaks the streak: the next «جواب نداد» is try 1 again
  let x = step(lead(), 'na', at(0, 10)).l;
  x = step(x, 'talk', at(0, 13), { text: 'فردا دوباره' }).l;
  assert.equal(L.naStreak(x).k, 0);
  assert.equal(step(x, 'na', at(1, 10)).r.patch.notes[0].text, 'جواب نداد (بار ۱)');
});

test('dates read from a note: «فردا»، «هفته بعد»، «شنبه»، «ماه بعد»، hours later today', () => {
  assert.equal(L.parseDays('گفت فردا زنگ بزنید', NOW).d, 1);
  assert.equal(L.parseDays('پس فردا', NOW).d, 2);
  assert.equal(L.parseDays('هفته بعد خبر میده', NOW).d, 7);
  assert.equal(L.parseDays('۲ هفته دیگه', NOW).d, 14);
  assert.equal(L.parseDays('ماه بعد شرایطش جور میشه', NOW).d, 30);
  assert.equal(L.parseDays('یه ماه دیگه', NOW).d, 30);
  assert.equal(L.parseDays('شنبه تماس بگیرید', NOW).d, 5, 'Monday → next Saturday');
  assert.equal(L.parseDays('دوشنبه', NOW).d, 7, 'the same weekday is next week');
  assert.ok(L.parseDays('آخر ماه', NOW).d >= 1);
  assert.equal(L.parseDays('قیمت را گفتم', NOW), null);
  assert.equal(L.parseHour('۲ ساعت دیگه تماس', NOW).at, NOW + 2 * HOUR);
  assert.equal(L.parseHour('ساعت ۶ زنگ بزن', NOW).at, at(0, 18), '«ساعت ۶» is 18:00');
  assert.equal(L.parseHour('عصر', NOW).at, at(0, 18));
  // a talk with «شنبه» in its note: the next step is Saturday and the card says why
  const { l } = step(lead(), 'talk', NOW, { text: 'شنبه تماس بگیرید' });
  assert.equal(L.dayOf(l.nextCall), T + 5);
  assert.match(L.plan(l, NOW).why, /گفته بود «شنبه»/);
  // a chip picked by hand wins over the text
  assert.equal(L.dayOf(step(lead(), 'talk', NOW, { text: 'شنبه', pick: 1 }).l.nextCall), T + 1);
  // «۱ ساعت دیگر» chip: today, waiting until then
  const h1 = step(lead(), 'talk', NOW, { pick: 'h1' }).l;
  assert.equal(h1.callRetryAt, NOW + HOUR);
  assert.equal(L.plan(h1, NOW + 60000).wait, true);
});

test('every open lead has a dated next step; the queue: urgent, then timed and new, then unanswered, then the rest', () => {
  const urgent = lead({ name: 'فوری', urgent: true, urgentWhy: 'دوباره پیام داد', nextCall: L.dayStart(T + 3) });
  const fresh = lead({ name: 'تازه', createdAt: NOW - 2 * HOUR });
  const na = step(lead({ name: 'ج.ن' }), 'na', at(-1, 10)).l; // second try due today
  const timed = lead({ name: 'ساعت‌دار', nextCall: L.dayStart(T), callRetryAt: NOW - 60000, notes: [{ id: 'a', t: at(-1, 9), kind: 'call', text: 'صحبت شد' }] });
  const set = lead({ name: 'قرار', nextCall: L.dayStart(T), notes: [{ id: 'b', t: at(-2, 9), kind: 'call', text: 'صحبت شد' }] });
  const later = lead({ name: 'فردا', nextCall: L.dayStart(T + 1), notes: [{ id: 'c', t: at(-2, 9), kind: 'call', text: 'صحبت شد' }] });
  const partner = lead({ name: 'همکار', type: 'partner' });
  const lost = lead({ name: 'منصرف', stage: 'lost' });
  const deal = lead({ name: 'معامله', stage: 'deal' });
  const all = [set, later, na, partner, timed, lost, fresh, urgent, deal];
  const plans = L.buildPlans(all, NOW);
  for (const l of all) {
    if (L.isOpen(l)) assert.ok(plans.get(l.id) && Number.isFinite(plans.get(l.id).at), `${l.name}: an open lead always has a next step`);
    else assert.equal(plans.get(l.id), undefined, `${l.name}: no step`);
  }
  const { due } = L.queue(all, plans, NOW);
  const names = due.map((l) => l.name);
  assert.equal(names[0], 'فوری');
  assert.deepEqual(names.slice(1, 3).sort(), ['ساعت‌دار', 'قرار'].sort(), 'promised calls stay above the rest');
  assert.deepEqual(names.slice(3), ['تازه', 'ج.ن']);
  // inside a group the newest comes first
  const newer = lead({ name: 'جدیدتر', createdAt: NOW - 1 * HOUR }); const older = lead({ name: 'قدیمی‌تر', createdAt: NOW - 5 * HOUR });
  const q2 = L.queue([older, newer], L.buildPlans([older, newer], NOW), NOW).due.map((l) => l.name);
  assert.deepEqual(q2, ['جدیدتر', 'قدیمی‌تر'], 'newest first inside a group');
  // an SMS-only lead: «پیامک فرستادم» counts as contact and gives the next step
  const sms = step(lead({ smsOnly: true }), 'sms', NOW).l;
  assert.equal(sms.notes[0].text, 'پیامک فرستادم');
  assert.equal(L.plan(sms, NOW).day, T + 1, 'the next step after an SMS: by default tomorrow');
  // «منصرف» closes it; «باز کردن دوباره» brings it back today
  assert.equal(step(lead({ stage: 'needs' }), 'lost', NOW).r.blocked, true, '«منصرف» without a reason is refused');
  assert.equal(step(lead({ stage: 'needs' }), 'lost', NOW, { reason: 'سایر' }).r.blocked, true, '«سایر» needs a text');
  const closed = step(lead({ stage: 'needs' }), 'lost', NOW, { reason: 'بودجه جور نیست' }).l;
  assert.equal(closed.lostReason, 'بودجه جور نیست');
  assert.equal(L.plan(closed, NOW), null);
  const back = step(closed, 'reopen', NOW).l;
  assert.equal(back.stage, 'needs');
  assert.equal(L.plan(back, NOW).day, T);
  // «گزینه فرستادم» moves only a PAID buyer to «فعال» (unpaid: just the note); a seller has its own path
  assert.equal(step(lead(), 'sent', NOW).l.stage, 'new');
  assert.equal(step(lead({ contractSigned: true }), 'sent', NOW).l.stage, 'active');
  assert.equal(step(lead({ type: 'seller' }), 'adv', NOW).l.stage, 'priced');
});

test('old overdue leads come back 8 a day, not all at once', () => {
  const old = Array.from({ length: 20 }, (_, i) => lead({ name: `قدیمی ${i}`, nextCall: L.dayStart(T - 30 - i), notes: [{ id: `n${i}`, t: at(-40, 9), kind: 'call', text: 'صحبت شد' }] }));
  const plans = L.buildPlans(old, NOW);
  const days = old.map((l) => plans.get(l.id).day - T).sort((a, b) => a - b);
  assert.deepEqual(days, [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2]);
  assert.equal(L.queue(old, plans, NOW).due.length, L.PER_DAY);
});

test('a patch joins notes by id (two people writing at once lose nothing); phone numbers', () => {
  const a = { id: 'L1', notes: [{ id: 'x', t: 1, kind: 'call', text: 'اول' }], stage: 'new' };
  const p1 = { set: { stage: 'needs' }, unset: [], notes: [{ id: 'y', t: 2, kind: 'call', text: 'دوم' }] };
  const p2 = { set: { urgent: false }, unset: ['nextWhy'], notes: [{ id: 'z', t: 3, kind: 'call', text: 'سوم' }, { id: 'x', t: 9, kind: 'call', text: 'تکراری' }] };
  const both = L.applyPatch(L.applyPatch(a, p1), p2);
  assert.deepEqual(both.notes.map((n) => n.id), ['x', 'y', 'z']);
  assert.equal(both.stage, 'needs');
  assert.equal(L.phoneKey('+98 999 000 0001'), '09990000001');
  assert.equal(L.phoneKey('۰۹۹۹-۰۰۰-۰۰۰۱'), '09990000001');
  assert.equal(L.phoneKey('9990000001'), '09990000001');
  assert.equal(L.phoneKey('021 1234'), '');
});

test('the PC keeps no lead: no /api/leads, no leads.json, old copies removed from data and backups', async () => {
  const zlib = require('node:zlib');
  const { Store } = require('../src/store');
  const { createServer } = require('../src/server');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-leads-'));
  // what an older version left: a copy of the leads, and a backup carrying them
  fs.writeFileSync(path.join(dataDir, 'leads.json'), JSON.stringify({ leads: [{ id: 'L00000000000001', name: 'الف', phone: '09990001234' }] }));
  const store = new Store(dataDir);
  const old = path.join(store.backupDir, 'radyab-2026-11-01.json.gz');
  fs.writeFileSync(old, zlib.gzipSync(JSON.stringify({ app: 'radyab', kind: 'backup', db: { ads: {}, searches: {} }, leads: [{ phone: '09990001234' }] })));
  assert.equal(store.purgeLeadCopies(), 2);
  assert.ok(!fs.existsSync(path.join(dataDir, 'leads.json')));
  const back = JSON.parse(zlib.gunzipSync(fs.readFileSync(old)).toString('utf8'));
  assert.ok(!('leads' in back) && back.db, 'the backup keeps its ads, not the leads');
  assert.equal(store.purgeLeadCopies(), 0, 'nothing left');
  // a new backup never carries leads
  const name = store.backupNow(true);
  assert.ok(!('leads' in JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(store.backupDir, name))).toString('utf8'))));
  // the cloud connection has no way to fetch the leads list
  assert.equal(typeof new Cloud({ store: {}, dataDir }).leadsGet, 'undefined');
  // the PC server has no /api/leads (its menu opens the online panel)
  const server = createServer({ scanner: { runs: [] }, store, context: null, notifier: {}, cloud: null });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    for (const p of ['/api/leads', '/api/leads/settings', '/api/leads/L00000000000001']) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${p}`)).status, 404, p);
    }
  } finally { server.close(); }
});

test('stage 4 queue: urgent, promised today, new, «عقب‌افتاده» (oldest first), unanswered; cash/trade only order inside a group', () => {
  const mk = (extra) => lead({ notes: [{ id: 'x', t: at(-9, 9), kind: 'call', text: 'صحبت شد' }], ...extra });
  const urgent = mk({ name: 'فوری', urgent: true, urgentWhy: 'x', nextCall: L.dayStart(T + 3) });
  const today = mk({ name: 'امروز', nextCall: L.dayStart(T) });
  const fresh = lead({ name: 'تازه', createdAt: NOW - 2 * HOUR });
  const freshCash = lead({ name: 'تازه نقدی', createdAt: NOW - 9 * HOUR, want: { cash: true } });
  const behindOld = mk({ name: 'عقب قدیمی', nextCall: L.dayStart(T - 4) });
  const behindNew = mk({ name: 'عقب جدید', nextCall: L.dayStart(T - 2) });
  const na = step(lead({ name: 'ج.ن' }), 'na', at(-1, 10)).l;
  const all = [na, behindNew, freshCash, fresh, behindOld, today, urgent];
  const { due } = L.queue(all, L.buildPlans(all, NOW), NOW);
  assert.deepEqual(due.map((l) => l.name), ['فوری', 'امروز', 'تازه نقدی', 'تازه', 'عقب قدیمی', 'عقب جدید', 'ج.ن']);
  const plans = L.buildPlans(all, NOW);
  assert.equal(L.queueGroup(plans.get(behindOld.id), T), 'behind');
  assert.equal(L.queueGroup(plans.get(today.id), T), 'today');
  assert.equal(L.agoFine(NOW - 10 * 60000, NOW), '۱۰ دقیقه پیش');
  assert.equal(L.agoFine(NOW - 3 * HOUR, NOW), '۳ ساعت پیش');
  assert.equal(L.agoFine(NOW - 50 * HOUR, NOW), '۲ روز پیش');
  // the lost report: a case's «منصرف شد» and an empty reason are both «ثبت نشده»
  const ls = [lead({ stage: 'lost', lostReason: 'منصرف شد' }), lead({ stage: 'lost' }), lead({ stage: 'lost', lostReason: 'بودجه جور نیست' })];
  const rep = L.report(ls, 0);
  const by = Object.fromEntries(rep.byLostReason.map((x) => [x.key, x.n]));
  assert.deepEqual(by, { 'ثبت نشده': 2, 'بودجه جور نیست': 1 });
});
