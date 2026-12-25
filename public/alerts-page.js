/*
 * Phase 6A — the installable app and the alerts of each expert (online panel only).
 *   - registers the service worker, offers «نصب برنامه» (and a hint for iPhone)
 *   - the bell gets the user's own alerts from the server (host/lib/alerts.php) next to the old reminders
 *   - settings ← «اعلان‌ها»: my choices (bell / phone / SMS, which events), my phones, a test, and for the owner the global settings
 * The server decides what is sent; nothing here sends anything.
 */
'use strict';

const Alerts = { items: [], unread: 0, timer: null, deferred: null };
const ALERT_ICON = { ad_match: 'list', special: 'flame', price_drop: 'trend', sold: 'alert', test: 'bell', uncalled: 'phone', digest: 'list', system: 'alert', new_lead: 'user', referral: 'user', case_ad: 'list', case_new: 'user' };

const alertsStandalone = () => (globalThis.matchMedia && matchMedia('(display-mode: standalone)').matches) || globalThis.navigator.standalone === true;
const alertsIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent || '');

async function alertsRefresh() {
  if (!App.host) return;
  try {
    const r = await api('/api/alerts?limit=20');
    Alerts.items = r.items || [];
    Alerts.unread = r.unread || 0;
    if (typeof updateShell === 'function') updateShell();
  } catch (_) { /* the panel works without it */ }
}

async function alertsRead(ids) {
  try {
    const r = await api('/api/alerts/read', { method: 'POST', body: ids === 'all' ? { all: true } : { ids } });
    Alerts.unread = r.unread || 0;
    for (const x of Alerts.items) if (ids === 'all' || ids.includes(x.id)) x.read = true;
    if (typeof updateShell === 'function') updateShell();
  } catch (_) { /* later */ }
}

/** Mark one alert (or several) read or unread. */
async function alertsSetRead(ids, read) {
  try {
    const r = await api('/api/alerts/read', { method: 'POST', body: { ids, read } });
    Alerts.unread = r.unread || 0;
    for (const x of Alerts.items) if (ids.includes(x.id)) x.read = read;
    if (typeof updateShell === 'function') updateShell();
  } catch (e) { toast(e.message, 'err'); }
}

/** Delete = hide: ids, or 'read' for every read one. The same alert never comes back (its once-only key stays). */
async function alertsDelete(ids) {
  try {
    const r = await api('/api/alerts/delete', { method: 'POST', body: ids === 'read' ? { read: true } : { ids } });
    Alerts.unread = r.unread || 0;
    Alerts.items = ids === 'read' ? Alerts.items.filter((x) => !x.read) : Alerts.items.filter((x) => !ids.includes(x.id));
    if (typeof updateShell === 'function') updateShell();
    return r.hidden || 0;
  } catch (e) { toast(e.message, 'err'); return 0; }
}

/** One row of the bell or of the page: the link, the read/unread switch and the delete button (the buttons are not inside the link). */
function alertRow(x, after) {
  const redraw = () => { if (after) after(); };
  return h('div', { class: `alert-row${x.read ? '' : ' unread'}` },
    h('a', { class: `alert-item k-${x.kind}${x.read ? '' : ' unread'}`, href: x.url || '#/', onclick: () => { if (!x.read) { x.read = true; alertsSetRead([x.id], true); } } },
      icon(ALERT_ICON[x.kind] || 'bell'), h('div', null, h('b', null, x.title), x.body ? h('small', null, x.body) : null, h('small', { class: 'alert-when' }, agoFa(x.at)))),
    h('div', { class: 'alert-act' },
      h('button', { class: 'btn ghost icon-only sm', type: 'button', title: x.read ? 'خوانده‌نشده کن' : 'خوانده شد', 'aria-label': x.read ? 'خوانده‌نشده کن' : 'خوانده شد',
        onclick: async () => { x.read = !x.read; await alertsSetRead([x.id], x.read); redraw(); } }, icon(x.read ? 'eye' : 'check', 'sm')),
      h('button', { class: 'btn ghost icon-only sm', type: 'button', title: 'پاک کن', 'aria-label': 'پاک کن', onclick: async () => { await alertsDelete([x.id]); redraw(); } }, icon('trash', 'sm'))));
}

/** What the bell shows from the server (the newest first). */
function alertsBellItems(after) {
  return Alerts.items.slice(0, 12).map((x) => alertRow(x, after));
}

// ---------- «همهٔ اعلان‌ها»: #/alerts ----------
const AL = { kind: '', unread: false, offset: 0, size: 20, data: null };

async function renderAlertsPage(view) {
  const box = h('div', { class: 'alerts-page' });
  view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('اعلان‌ها', 'همهٔ اعلان‌های خودتان؛ پاک‌کردن فقط از فهرست شما برمی‌دارد و اعلان تکراری نمی‌آید.'), box));
  const load = async () => {
    const q = new URLSearchParams({ limit: String(AL.size), offset: String(AL.offset) });
    if (AL.kind) q.set('kind', AL.kind);
    if (AL.unread) q.set('unread', '1');
    try { AL.data = await api(`/api/alerts?${q}`); } catch (e) { box.replaceChildren(h('div', { class: 'empty' }, icon('alert'), h('b', null, e.message))); return; }
    Alerts.unread = AL.data.unread || 0;
    if (typeof updateShell === 'function') updateShell();
    draw();
  };
  const draw = () => {
    const d = AL.data;
    const kinds = Object.entries(d.kinds || {});
    const sel = h('select', { 'aria-label': 'نوع اعلان', onchange: (e) => { AL.kind = e.target.value; AL.offset = 0; load(); } },
      h('option', { value: '' }, 'همهٔ نوع‌ها'), kinds.map(([k, t]) => h('option', { value: k, selected: AL.kind === k || null }, t)));
    const un = h('input', { type: 'checkbox', checked: AL.unread || null, onchange: (e) => { AL.unread = e.target.checked; AL.offset = 0; load(); } });
    const pages = Math.max(1, Math.ceil((d.total || 0) / AL.size));
    const page = Math.floor(AL.offset / AL.size) + 1;
    box.replaceChildren(
      h('section', { class: 'card' },
        h('div', { class: 'alerts-tools' }, sel, h('label', { class: 'alerts-un' }, un, 'فقط خوانده‌نشده'),
          h('button', { class: 'btn sm', type: 'button', onclick: async () => { await alertsRead('all'); load(); } }, 'همه خوانده شد'),
          h('button', { class: 'btn sm', type: 'button', onclick: async () => { await alertsDelete('read'); load(); } }, 'پاک کردن خوانده‌ها')),
        (d.items || []).length ? h('div', { class: 'alerts-list' }, d.items.map((x) => alertRow(x, load))) : h('div', { class: 'empty' }, icon('bell'), h('b', null, 'اعلانی نیست.')),
        h('div', { class: 'alerts-pager' },
          h('button', { class: 'btn sm', type: 'button', disabled: page <= 1 || null, onclick: () => { AL.offset = Math.max(0, AL.offset - AL.size); load(); } }, 'قبلی'),
          h('span', { class: 'num' }, `${fa(page)} از ${fa(pages)}`),
          h('button', { class: 'btn sm', type: 'button', disabled: page >= pages || null, onclick: () => { AL.offset += AL.size; load(); } }, 'بعدی'))));
  };
  load();
}

// ---------- the installable app ----------
function alertsInstallButton() {
  let b = document.getElementById('installBtn');
  const can = App.host && !alertsStandalone() && (Alerts.deferred || alertsIos());
  if (!can) { if (b) b.hidden = true; return; }
  if (!b) {
    b = h('button', { class: 'btn ghost sm', id: 'installBtn', type: 'button', onclick: alertsInstall }, icon('download', 'sm'), 'نصب برنامه');
    const bell = document.getElementById('bellBtn');
    bell.parentNode.insertBefore(b, bell);
  }
  b.hidden = false;
}

async function alertsInstall() {
  if (Alerts.deferred) {
    const d = Alerts.deferred;
    d.prompt();
    await d.userChoice.catch(() => null);
    Alerts.deferred = null;
    alertsInstallButton();
    return;
  }
  // iPhone and iPad: there is no install button in the browser; it is done from the share menu
  openDialog('نصب ردیاب روی آیفون', h('div', { class: 'ct-hint', style: 'display:flex;flex-direction:column;gap:8px;line-height:1.9' },
    h('p', null, 'این صفحه را در Safari باز کنید، دکمهٔ «اشتراک‌گذاری» را بزنید و «Add to Home Screen» را انتخاب کنید.'),
    h('p', { class: 'muted' }, 'اعلان گوشی در آیفون فقط بعد از نصب (از آیکون روی صفحهٔ اصلی) کار می‌کند.')));
}

function alertsB64u(s) {
  const p = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(p);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function alertsEnablePush(key) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('این مرورگر اعلان را پشتیبانی نمی‌کند.' + (alertsIos() && !alertsStandalone() ? ' (در آیفون اول برنامه را نصب کنید.)' : ''));
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('اجازهٔ اعلان داده نشد. از تنظیمات مرورگر اجازه بدهید.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: alertsB64u(key) }));
  await api('/api/alerts/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
}

function alertsStart() {
  if (!App.host || Alerts.started) return;
  Alerts.started = true;
  if (!document.querySelector('link[rel="manifest"]')) document.head.append(h('link', { rel: 'manifest', href: 'manifest.php' }));
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    // a tap on a notification while the panel is open
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'radyab-open' && e.data.url) { location.hash = String(e.data.url).replace(/^.*?(#.*)$/, '$1'); alertsRefresh(); } });
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); Alerts.deferred = e; alertsInstallButton(); });
  window.addEventListener('appinstalled', () => { Alerts.deferred = null; alertsInstallButton(); });
  alertsInstallButton();
  alertsRefresh();
  Alerts.timer = setInterval(() => { if (!document.hidden) alertsRefresh(); }, 60000);
}

// ---------- settings ← اعلان‌ها ----------
const ALERT_KINDS_NOTE = { special: 'پیامک فقط برای «پیشنهاد ویژه» است.' };

async function renderAlertsSettings(body) {
  let r;
  try { r = await api('/api/alerts/prefs'); } catch (e) { body.replaceChildren(h('div', { class: 'empty' }, icon('alert'), h('b', null, e.message))); return; }
  const P = r.prefs;
  const save = async () => { try { await api('/api/alerts/prefs', { method: 'POST', body: P }); toast('ذخیره شد'); } catch (e) { toast(e.message, 'err'); } };
  const check = (label, get, set, disabled, note) => {
    const i = h('input', { type: 'checkbox', checked: get(), disabled: disabled || null, onchange: () => { set(i.checked); save(); } });
    return h('label', { class: 'fn-row', style: 'cursor:pointer' }, h('span', { class: 'fn-main' }, h('b', null, label), note ? h('small', { class: 'muted' }, note) : null), i);
  };
  const ways = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'راه‌های خبر‌دادن')),
    r.dryRun ? h('p', { class: 'muted', style: 'margin:0 0 8px' }, 'الان ارسال آزمایشی (خشک) روشن است و هنوز به کسی اعلان واقعی نمی‌رود.') : null,
    h('div', { class: 'fn-list' },
      check('زنگ در پنل', () => P.bell, (v) => { P.bell = v; }, false, 'همیشه ثبت می‌شود؛ این فقط نمایش است.'),
      check('اعلان روی گوشی', () => P.push, (v) => { P.push = v; }, !r.pushAvailable, r.quiet.enabled ? `بین ساعت ${fa(r.quiet.from)} تا ${fa(r.quiet.to)} نگه داشته می‌شود و صبح می‌رسد.` : ''),
      P.teamAllowed ? check('اعلان‌های تیم', () => P.team, (v) => { P.team = v; }, false, 'هر رویداد لیدهای همهٔ کارشناس‌ها هم به شما می‌رسد؛ عنوانش با نام کارشناس شروع می‌شود، مثلاً «[نام] لید جدید…».') : null,
      check('پیامک (فقط موارد مهم)', () => P.sms, (v) => { P.sms = v; }, !r.smsReady || !r.hasPhone, !r.hasPhone ? 'شمارهٔ شما در «کاربران» ثبت نشده.' : (!r.smsReady ? 'پیامک هنوز تنظیم نشده.' : ALERT_KINDS_NOTE.special))));
  const events = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'چه چیزهایی؟')),
    h('p', { class: 'muted', style: 'margin:0 0 8px' }, 'برای لیدهایی که به شما سپرده شده‌اند.'),
    h('div', { class: 'fn-list' }, Object.entries(r.events).map(([k, t]) => check(t, () => P.events[k], (v) => { P.events[k] = v; }))));

  const devices = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'گوشی‌های من')));
  const drawDevices = (subs) => {
    devices.replaceChildren(devices.firstChild, h('div', { class: 'fn-list' }, subs.length ? subs.map((s) => h('div', { class: 'fn-row' },
      h('span', { class: 'fn-main' }, h('b', null, (s.ua || 'دستگاه').slice(0, 40)), h('small', { class: 'muted' }, `ثبت: ${agoFa(s.at)}${s.lastOk ? ` · آخرین اعلان رسیده: ${agoFa(s.lastOk)}` : ''}`)),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { await api('/api/alerts/unsubscribe', { method: 'POST', body: { id: s.id } }); const x = await api('/api/alerts/prefs'); drawDevices(x.subs); } }, 'حذف'))) : [h('p', { class: 'muted', style: 'margin:0' }, 'هنوز گوشی‌ای ثبت نشده.')]),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' },
      r.pushAvailable ? h('button', { class: 'btn', type: 'button', onclick: async () => { try { await alertsEnablePush(r.publicKey); toast('این گوشی ثبت شد.'); const x = await api('/api/alerts/prefs'); drawDevices(x.subs); } catch (e) { toast(e.message, 'err'); } } }, 'فعال‌سازی اعلان روی این گوشی') : h('p', { class: 'muted' }, 'اعلان گوشی روی این هاست در دسترس نیست.'),
      h('button', { class: 'btn ghost', type: 'button', onclick: async () => { try { const t = await api('/api/alerts/test', { method: 'POST', body: {} }); toast(t.note || (t.push === 'sent' ? 'فرستاده شد؛ باید روی گوشی ببینید.' : 'در صف گذاشته شد؛ اگر نرسید دوباره امتحان می‌شود.')); alertsRefresh(); } catch (e) { toast(e.message, 'err'); } } }, 'فرستادن اعلان آزمایشی')));
  };
  drawDevices(r.subs);
  const parts = [ways, events, devices];
  if (can('settings.manage')) parts.push(await alertsGlobalCard());
  body.replaceChildren(h('div', { class: 'ld-in-drawer', style: 'display:flex;flex-direction:column;gap:12px' }, parts));
}

async function alertsGlobalCard() {
  const card = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'تنظیمات کلی اعلان (مالک)')));
  const draw = async () => {
    const r = await api('/api/alerts/settings');
    const s = r.settings;
    const dry = h('input', { type: 'checkbox', checked: s.dryRun });
    const qOn = h('input', { type: 'checkbox', checked: s.quiet.enabled });
    const num = (v, suffix) => unitField({ suffix, value: v == null ? '' : String(v) });
    const dig = (el) => Number(moneyDigits(el.value) || 0);
    const qFrom = num(s.quiet.from, 'ساعت'); const qTo = num(s.quiet.to, 'ساعت'); const cap = num(s.pushCap, 'اعلان'); const smsCap = num(s.smsCap, 'پیامک'); const pct = num(s.specialPct, 'درصد');
    const relay = h('input', { type: 'url', value: s.relay.url, dir: 'ltr', placeholder: 'خالی = ارسال مستقیم', class: 'w-full' });
    const relayKey = h('input', { type: 'text', value: s.relay.key, dir: 'ltr', placeholder: 'کلید رله (اگر دارید)', class: 'w-full' });
    const row = (label, ...c) => h('div', { class: 'fn-row' }, h('span', { class: 'fn-main' }, h('b', null, label)), h('span', { style: 'display:flex;gap:6px;align-items:center' }, c));
    card.replaceChildren(card.firstChild,
      h('div', { class: 'fn-list' },
        h('label', { class: 'fn-row', style: 'cursor:pointer' }, h('span', { class: 'fn-main' }, h('b', null, 'ارسال آزمایشی (خشک)'), h('small', { class: 'muted' }, 'تا روشن است هیچ اعلان یا پیامکی نمی‌رود؛ فقط در فهرست پایین نوشته می‌شود که چه چیزی می‌رفت. بعد از اطمینان خاموشش کنید.')), dry),
        h('label', { class: 'fn-row', style: 'cursor:pointer' }, h('span', { class: 'fn-main' }, h('b', null, 'ساعت آرام'), h('small', { class: 'muted' }, 'اعلان گوشی و پیامک در این بازه نگه داشته می‌شود و بعدش می‌رود؛ زنگ پنل همیشه فوری است.')), qOn),
        row('از ساعت / تا ساعت', qFrom, qTo),
        row('سقف اعلان گوشی در روز برای هر کاربر', cap),
        row('سقف پیامک در روز برای هر کاربر', smsCap),
        row('«پیشنهاد ویژه» یعنی چند درصد زیر بودجه', pct),
        h('div', { class: 'fn-row', style: 'flex-direction:column;align-items:stretch' }, h('b', null, 'رلهٔ اعلان (اختیاری)'), relay, relayKey)),
      h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        try {
          await api('/api/alerts/settings', { method: 'POST', body: { dryRun: dry.checked, quiet: { enabled: qOn.checked, from: dig(qFrom), to: dig(qTo) }, pushCap: dig(cap), smsCap: dig(smsCap), specialPct: dig(pct), relay: { url: relay.value.trim(), key: relayKey.value.trim() } } });
          toast('ذخیره شد'); draw();
        } catch (e) { toast(e.message, 'err'); }
      } }, 'ذخیره')),
      h('p', { class: 'muted', style: 'margin:10px 0 0' }, `گوشی‌های ثبت‌شده: ${fa(r.subs)} · در صف ارسال: ${fa(r.queue)}`),
      h('h3', { style: 'margin:12px 0 6px;font-size:14px' }, 'آخرین موردهای آزمایشی'),
      h('div', { class: 'fn-list' }, r.dryLog.length ? r.dryLog.slice(0, 30).map((x) => h('div', { class: 'fn-row' }, h('small', { class: 'muted' }, agoFa(x.at)), h('span', { class: 'fn-main' }, x.text))) : [h('p', { class: 'muted', style: 'margin:0' }, 'هنوز چیزی ثبت نشده.')]));
  };
  await draw();
  return card;
}
