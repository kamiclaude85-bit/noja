/*
 * «گزارش پیامک»: the SMS log (every message that went, was skipped, failed or was only a test), the blacklist, and the
 * settings (test mode, low-credit threshold, a button that asks sms.ir for the credit — only when the owner presses it).
 * Online panel only. Host: GET /api/smslog (status, type, from, to, before), GET/POST /api/smslog/settings,
 * GET/POST /api/smslog/blacklist, POST /api/smslog/credit. Phones come masked (last 4 visible) unless leads.phone_full;
 * the message text is kept and shown; sign-in codes and keys are never stored.
 */
'use strict';

const SM = { tab: 'log', status: '', type: '', from: '', to: '', rows: [], more: false, types: {}, settings: null, black: null, view: null };
const SM_STATUS = { sent: ['رفت', 'done'], skipped: ['ردشده', 'warn'], failed: ['خطا', 'urgent'], test: ['آزمایشی', 'warn'] };

const smDay = (s, plus) => { if (!s) return ''; const [jy, jm, jd] = s.split('/').map(Number); const [y, m, d] = NojaParser.jalaliToGregorian(jy, jm, jd); return String(new Date(y, m - 1, d + plus).getTime()); };
const smWhen = (t) => `${L.jd(t)} ${L.clock ? L.clock(t) : ''}`;

async function smLoadLog(append) {
  const q = new URLSearchParams();
  if (SM.status) q.set('status', SM.status);
  if (SM.type) q.set('type', SM.type);
  if (SM.from) q.set('from', smDay(SM.from, 0));
  if (SM.to) q.set('to', smDay(SM.to, 1));
  if (append && SM.rows.length) q.set('before', String(SM.rows[SM.rows.length - 1].id));
  const r = await api(`/api/smslog?${q}`);
  SM.rows = append ? SM.rows.concat(r.rows) : r.rows;
  SM.more = !!r.more;
  SM.types = r.types || SM.types;
}

async function renderSmsLog(view) {
  if (!App.host) return renderLeadsDoor(view, { hash: '#/sms-log', title: 'گزارش پیامک روی پنل آنلاین است' });
  SM.view = view;
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'list' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }))));
  try {
    SM.settings = await api('/api/smslog/settings');
    await smLoadLog(false);
  } catch (e) { view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, e.message))); return; }
  smDraw();
}

function smBanner() {
  return SM.settings && SM.settings.testMode ? h('div', { class: 'notice warn sms-bar' }, icon('alert', 'sm'), h('div', null, 'حالت آزمایشی روشن است؛ هیچ پیامکی نمی‌رود. (کد ورود و هشدار مالک همچنان می‌روند.)')) : null;
}

function smDraw() {
  const view = SM.view;
  if (!view || !document.body.contains(view)) return;
  const tab = (k, label) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(SM.tab === k), onclick: async () => {
    SM.tab = k;
    if (k === 'black' && !SM.black) { try { SM.black = await api('/api/smslog/blacklist'); } catch (e) { toast(e.message, 'err'); } }
    smDraw();
  } }, label);
  view.replaceChildren(h('div', { class: 'page sms-page' },
    pageHead('گزارش پیامک', 'هر پیامکی که رفت، رد شد، خطا داد یا فقط آزمایشی بود. کد ورود و کلید هرگز ذخیره نمی‌شوند.'),
    smBanner(),
    h('div', { class: 'stage-tabs ld-tabs', role: 'tablist' }, tab('log', 'گزارش'), tab('black', 'لیست سیاه'), can('sms.manage') ? tab('settings', 'تنظیمات') : null),
    SM.tab === 'log' ? smLogTab() : SM.tab === 'black' ? smBlackTab() : smSettingsTab()));
}

function smLogTab() {
  const reload = async () => { try { await smLoadLog(false); smDraw(); } catch (e) { toast(e.message, 'err'); } };
  const sel = (key, all, opts) => h('select', { 'aria-label': all, onchange: (e) => { SM[key] = e.target.value; reload(); } },
    h('option', { value: '' }, all), opts.map(([v, t]) => h('option', { value: v, selected: SM[key] === v || null }, t)));
  const date = (key, label) => { const f = fnDateField(SM[key], { placeholder: label + ' ۱۴۰۵/۰۹/۱۶', empty: true, min: null }); f.input.setAttribute('aria-label', label); f.input.addEventListener('change', () => { if (f.check()) return; SM[key] = f.input.value; reload(); });
    return h('div', { class: 'fn-date' }, f.el, h('button', { class: 'btn icon-only', type: 'button', 'aria-label': `تقویم ${label}`, title: 'تقویم', onclick: () => fnCalendar(f.input.value, (v) => { SM[key] = v; reload(); }) }, icon('calendar'))); };
  return h('div', null,
    h('div', { class: 'ld-filters sms-filters' },
      sel('status', 'همهٔ وضعیت‌ها', Object.entries(SM_STATUS).map(([k, v]) => [k, v[0]])),
      sel('type', 'همهٔ نوع‌ها', Object.entries(SM.types)),
      date('from', 'از تاریخ'), date('to', 'تا تاریخ')),
    SM.rows.length ? h('div', { class: 'ld-rows' }, SM.rows.map(smRow)) : h('div', { class: 'empty' }, 'پیامکی با این فیلتر ثبت نشده است.'),
    SM.more ? h('div', { class: 'card-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await smLoadLog(true); smDraw(); } catch (e) { toast(e.message, 'err'); } } }, 'قدیمی‌ترها')) : null);
}

function smRow(r) {
  const [label, cls] = SM_STATUS[r.status] || [r.status, ''];
  const sub = [SM.types[r.type] || r.type, r.reason, smWhen(r.at)].filter(Boolean).join(' · ');
  return h('button', { type: 'button', class: 'card ld-row', onclick: () => smDrawer(r) },
    h('span', { class: 'ld-row-m' }, h('b', { dir: 'ltr', style: 'justify-content:flex-end' }, r.phone || '—'), h('span', { class: 'muted' }, sub)),
    h('span', { class: 'ld-row-s' }, h('span', { class: `ld-pill ${cls}` }, label)));
}

function smDrawer(r) {
  const [label, cls] = SM_STATUS[r.status] || [r.status, ''];
  const dl = (k, v) => (v == null || v === '' ? null : [h('dt', null, k), h('dd', null, v)]);
  const link = r.leadId ? h('a', { href: `#/leads?id=${encodeURIComponent(r.leadId)}`, onclick: closeOverlay }, 'باز کردن لید')
    : r.caseId ? h('a', { href: `#/cases?id=${encodeURIComponent(r.caseId)}`, onclick: closeOverlay }, 'باز کردن پرونده') : null;
  const panel = h('aside', { class: 'drawer ld-drawer sms-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'جزئیات پیامک' },
    h('div', { class: 'drawer-head' }, h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'بستن', onclick: closeOverlay }, icon('x')), h('span', { class: 'grow' }, 'جزئیات پیامک')),
    h('div', { class: 'drawer-body' },
      h('dl', { class: 'sms-dl' },
        dl('زمان', smWhen(r.at)),
        dl('شماره', h('span', { dir: 'ltr' }, r.phone || '—')),
        dl('نوع', SM.types[r.type] || r.type),
        dl('وضعیت', h('span', { class: `ld-pill ${cls}` }, label)),
        dl('دلیل', r.reason),
        dl('کد پاسخ sms.ir', r.code ? h('span', { dir: 'ltr' }, String(r.code)) : null),
        dl('پترن / خط', r.tpl ? h('span', { dir: 'ltr' }, r.tpl) : null),
        dl('مربوط به', link),
        dl('متن پیام', r.body ? h('span', { style: 'white-space:pre-wrap; overflow-wrap:anywhere' }, r.body) : null)),
      h('p', { class: 'muted' }, r.type === 'otp' ? 'متن کد ورود ذخیره نمی‌شود.' : r.body ? '' : 'متن این پیام ذخیره نشده (پیش از این نسخه).')));
  openOverlay([h('div', { class: 'scrim', onclick: closeOverlay }), panel], null, { kind: 'sms', id: r.id });
}

function smBlackTab() {
  const b = SM.black || { list: [], trail: [] };
  const manage = can('sms.manage');
  const phone = h('input', { dir: 'ltr', inputmode: 'numeric', placeholder: '۰۹۱۲…', maxlength: 20, 'aria-label': 'شمارهٔ موبایل' });
  const note = h('input', { maxlength: 120, placeholder: 'یادداشت (اختیاری)', 'aria-label': 'یادداشت' });
  const change = async (body) => { try { SM.black = await api('/api/smslog/blacklist', { method: 'POST', body }); smDraw(); toast('ذخیره شد.'); } catch (e) { toast(e.message, 'err'); } };
  return h('div', null,
    h('p', { class: 'muted' }, 'به این شماره‌ها هیچ پیامکی نمی‌رود (به‌جز کد ورود و هشدار مالک). ردیف‌های گزارش هرگز پاک نمی‌شوند.'),
    manage ? h('div', { class: 'sms-add' }, phone, note, h('button', { class: 'btn primary sm', type: 'button', onclick: () => change({ action: 'add', phone: phone.value, note: note.value }) }, 'افزودن')) : null,
    b.list.length ? h('div', { class: 'ld-rows' }, b.list.map((x) => h('div', { class: 'card ld-row' },
      h('span', { class: 'ld-row-m' }, h('b', { dir: 'ltr', style: 'justify-content:flex-end' }, x.phone), h('span', { class: 'muted' }, `${x.by ? `توسط ${x.by} · ` : ''}${smWhen(x.at)}${x.note ? ` · ${x.note}` : ''}`)),
      manage ? h('button', { class: 'btn sm', type: 'button', onclick: () => change({ action: 'remove', phone: x.key }) }, 'حذف') : null)))
      : h('div', { class: 'empty' }, 'لیست سیاه خالی است.'),
    b.trail.length ? h('details', { class: 'sms-trail' }, h('summary', { class: 'muted' }, 'ردپا (چه‌کسی و کی)'),
      b.trail.map((t) => h('div', { class: 'muted' }, `${smWhen(t.at)} · ${t.action === 'add' ? 'افزوده شد' : 'برداشته شد'} · ${t.phone} · ${t.by}`))) : null);
}

function smSettingsTab() {
  const s = SM.settings;
  const save = async (body, ok) => { try { SM.settings = await api('/api/smslog/settings', { method: 'POST', body }); smDraw(); toast(ok || 'ذخیره شد.'); } catch (e) { toast(e.message, 'err'); } };
  const test = h('input', { type: 'checkbox', checked: s.testMode || null, onchange: () => save({ testMode: test.checked }, test.checked ? 'حالت آزمایشی روشن شد.' : 'حالت آزمایشی خاموش شد.') });
  const low = h('input', { dir: 'ltr', inputmode: 'decimal', value: s.lowCredit || '', placeholder: '۰ = بدون هشدار', 'aria-label': 'حداقل اعتبار' });
  const cr = s.credit && s.credit.value != null ? `آخرین بررسی: ${fa(s.credit.value, { maximumFractionDigits: 1 })} — ${smWhen(s.credit.at)}` : 'هنوز بررسی نشده است.';
  const out = h('div', { class: 'sms-credit muted' }, cr);
  const check = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
    check.disabled = true;
    try {
      const r = await api('/api/smslog/credit', { method: 'POST', body: {} });
      SM.settings = r.settings;
      if (r.ok) { toast('اعتبار بررسی شد.'); smDraw(); } else { out.textContent = r.error; out.classList.add('form-error'); }
    } catch (e) { toast(e.message, 'err'); } finally { check.disabled = false; }
  } }, 'بررسی اعتبار');
  return h('div', null,
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'حالت آزمایشی')),
      h('label', { class: 'check' }, test, 'روشن (هیچ پیامکی نمی‌رود و فقط در گزارش «آزمایشی» ثبت می‌شود)'),
      h('p', { class: 'muted' }, 'کد ورود و هشدار مالک همیشه می‌روند.')),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'اعتبار پیامک')),
      s.low ? h('div', { class: 'notice warn' }, icon('alert', 'sm'), h('div', null, 'اعتبار از حد تعیین‌شده کمتر است.')) : null,
      h('div', { class: 'sms-add' }, low, h('span', { class: 'muted' }, 'اگر اعتبار کمتر از این شد هشدار بده'), h('button', { class: 'btn primary sm', type: 'button', onclick: () => save({ lowCredit: low.value }) }, 'ذخیره')),
      h('div', { class: 'sms-add' }, check, out),
      h('p', { class: 'muted' }, `خودکار روزی یک بار (و هر وقت بخواهید) پرسیده می‌شود؛ اگر کم باشد در پنل و با یک پیامک خبر داده می‌شود. کلید: ${s.hasKey ? s.key : 'تنظیم نشده'}`)));
}

/** The dashboard's test-mode bar, only for those who may see the SMS log. */
async function mountSmsBanner(view) {
  if (!App.host || !can('sms.view')) return;
  try {
    const s = await api('/api/smslog/settings');
    if (!view.isConnected) return;
    const page = view.querySelector('.page');
    if (page && s.low && !view.querySelector('.sms-low')) page.prepend(h('a', { class: 'notice warn sms-low', href: '#/sms-log' }, icon('alert', 'sm'), h('div', null, 'اعتبار پیامک کم است؛ از sms.ir شارژ کنید.')));
    if (!s.testMode || view.querySelector('.sms-bar')) return;
    if (page) page.prepend(h('a', { class: 'notice warn sms-bar', href: '#/sms-log' }, icon('alert', 'sm'), h('div', null, 'حالت آزمایشی پیامک روشن است؛ هیچ پیامکی نمی‌رود.')));
  } catch (_) { /* a banner is a courtesy */ }
}

/** Under a customer-message textarea: the text with sample values (no sending, no server). */
const SMS_SAMPLE = { name: 'علی رضایی', amount: '۵٬۰۰۰٬۰۰۰', link: 'https://example.com/x', date: '۱۴۰۵/۰۹/۲۵', time: '۱۶:۰۰', place: 'تهران، نمایشگاه نمونه', expert: 'پارسا', expertPhone: '۰۹۱۲۰۰۰۱۲۳۴', car: 'پژو ۲۰۶ مدل ۱۴۰۱' };
function smsPreviewNode(textarea) {
  const out = h('div', { class: 'sms-pre' });
  const draw = () => {
    const t = textarea.value.replace(/\{(\w+)\}/g, (m, k) => (k in SMS_SAMPLE ? SMS_SAMPLE[k] : m));
    out.replaceChildren(h('small', { class: 'muted' }, 'پیش‌نمایش با لید نمونه (چیزی فرستاده نمی‌شود)'), h('div', null, t), h('small', { class: 'muted' }, `${fa(t.length)} نویسه`));
  };
  textarea.addEventListener('input', draw);
  draw();
  return out;
}
