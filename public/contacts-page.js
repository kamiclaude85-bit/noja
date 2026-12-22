/*
 * Phase 5 — «بانک مخاطبین» (#/contacts?tab=list|sms|campaigns): the contacts, the bulk SMS and the campaign results.
 * Online panel only (contacts.manage, sms.bulk). The server (host/lib/contacts.php) decides everything: counts, who is skipped, the cap.
 */
'use strict';

const CT = { tab: 'list', q: '', tag: '', status: '', page: 1, data: null, camp: null, timer: null };
const CT_STATE = { new: 'تازه', optout: 'لغو عضویت', lead: 'لید است' };
const CT_ST = { queued: 'در صف', sending: 'در حال ارسال', sent: 'رفت', failed: 'نرفت', skipped: 'رد شد' };
const ctCan = (p) => !!App.host && (!App.perms || can(p));

function ctTabs(view, params) {
  const tabs = [['list', 'مخاطبین', 'contacts.manage'], ['sms', 'ارسال پیامک', 'sms.bulk'], ['campaigns', 'کمپین‌ها', 'sms.bulk']].filter((t) => ctCan(t[2]));
  const want = (params && params.get('tab')) || CT.tab;
  CT.tab = (tabs.find((t) => t[0] === want) || tabs[0] || ['list'])[0];
  return h('div', { class: 'stage-tabs', role: 'tablist' }, tabs.map(([k, t]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === CT.tab), onclick: () => { location.hash = `#/contacts?tab=${k}`; } }, t)));
}

async function renderContacts(view, params) {
  if (!view) return;
  clearInterval(CT.timer);
  const body = h('div', { class: 'ct-body' });
  const tabs = ctTabs(view, params);
  const camp = params && params.get('camp');
  view.replaceChildren(h('div', { class: 'page ct-page' }, pageHead('بانک مخاطبین', 'شمارهٔ آدم‌هایی که هنوز لید نیستند؛ با برچسب‌گذاری، ارسال پیامک گروهی و تبدیل به لید.'), tabs, body));
  if (!App.host) { body.replaceChildren(h('div', { class: 'empty' }, icon('alert'), h('b', null, 'آفلاین'), 'این بخش روی پنل آنلاین است.')); return; }
  if (CT.tab === 'list') ctList(body);
  else if (CT.tab === 'sms') ctSms(body);
  else if (camp) ctCampaign(body, camp);
  else ctCampaigns(body);
}

// ---------- contacts ----------
async function ctList(body) {
  body.replaceChildren(h('div', { class: 'skeleton' }));
  let r;
  try { r = await api(`/api/contacts?q=${encodeURIComponent(CT.q)}&tag=${encodeURIComponent(CT.tag)}&status=${CT.status}&page=${CT.page}`); } catch (e) { if (body.isConnected) body.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
  if (!body.isConnected) return;
  CT.data = r;
  const reload = () => ctList(body);
  const q = h('input', { type: 'search', placeholder: 'جستجوی نام یا شماره', value: CT.q, 'aria-label': 'جستجو' });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { CT.q = q.value.trim(); CT.page = 1; reload(); } });
  const tag = h('select', { 'aria-label': 'برچسب', onchange: (e) => { CT.tag = e.target.value; CT.page = 1; reload(); } }, h('option', { value: '' }, 'همهٔ برچسب‌ها'), r.tags.map((t) => h('option', { value: t.tag, selected: t.tag === CT.tag || null }, `${t.tag} (${fa(t.count)})`)));
  const st = h('select', { 'aria-label': 'وضعیت', onchange: (e) => { CT.status = e.target.value; CT.page = 1; reload(); } }, [['', 'همهٔ وضعیت‌ها'], ['new', 'تازه'], ['optout', 'لغو عضویت'], ['lead', 'لید است']].map(([v, t]) => h('option', { value: v, selected: v === CT.status || null }, t)));
  body.replaceChildren(
    h('div', { class: 'toolbar' }, q, tag, st, h('button', { class: 'btn primary', type: 'button', onclick: () => ctImportDialog(reload) }, icon('upload', 'sm'), 'ورود از اکسل / CSV')),
    h('div', { class: 'chips' }, [['all', 'همه'], ['new', 'تازه'], ['optout', 'لغو عضویت'], ['lead', 'لید است']].map(([k, t]) => ldChip(`${t} ${fa(r.counts[k])}`, ''))),
    r.contacts.length ? h('section', { class: 'card' }, h('ul', { class: 'fn-list' }, r.contacts.map((c) => h('li', { class: 'fn-row' },
      h('div', { class: 'fn-main' }, h('b', null, c.name || '—', ' ', ldChip(CT_STATE[c.state] || c.state, c.state === 'optout' ? 'urgent' : '')),
        h('small', { class: 'muted', dir: 'ltr' }, c.phone), (c.tags || []).length ? h('small', { class: 'muted' }, ' · ', c.tags.join('، ')) : null,
        c.lastSmsAt ? h('small', { class: 'muted' }, ` · آخرین پیامک ${agoFa(c.lastSmsAt)}`) : null),
      h('div', { class: 'fn-nums' }, h('span', { class: 'fn-act' },
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctEditDialog(c, reload) }, 'برچسب و یادداشت'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { try { await api(`/api/contacts/${c.id}`, { method: 'POST', body: { optOut: !c.optOut } }); reload(); } catch (e) { toast(e.message, 'err'); } } }, c.optOut ? 'برگرداندن عضویت' : 'لغو عضویت'),
        c.leadId || c.state === 'lead' ? null : h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { const x = await api(`/api/contacts/${c.id}/lead`, { method: 'POST', body: { type: 'buyer' } }); toast(x.created ? 'لید ساخته شد.' : 'این شماره از قبل لید بود؛ وصل شد.'); reload(); } catch (e) { toast(e.message, 'err'); } } }, 'تبدیل به لید'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { if (!confirm('این مخاطب حذف شود؟ (لید ساخته‌شده از آن دست نمی‌خورد)')) return; try { await api(`/api/contacts/${c.id}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message, 'err'); } } }, 'حذف')))))),
      r.total > r.page * 100 || r.page > 1 ? h('div', { class: 'card-actions' }, r.page > 1 ? h('button', { class: 'btn sm', type: 'button', onclick: () => { CT.page--; reload(); } }, 'قبلی') : null, h('span', { class: 'muted' }, `${fa(r.total)} مخاطب · صفحهٔ ${fa(r.page)}`), r.total > r.page * 100 ? h('button', { class: 'btn sm', type: 'button', onclick: () => { CT.page++; reload(); } }, 'بعدی') : null) : null) :
      h('div', { class: 'empty' }, icon('user'), h('b', null, 'مخاطبی نیست'), 'با «ورود از اکسل / CSV» شروع کنید.'));
}

function ctEditDialog(c, done) {
  const tags = h('input', { value: (c.tags || []).join('، '), placeholder: 'برچسب‌ها با ویرگول' });
  const name = h('input', { value: c.name || '' });
  const note = h('textarea', { rows: 2, maxlength: 300 }, c.note || '');
  const f = (t, el) => h('label', { class: 'field' }, h('span', null, t), el);
  openDialog('ویرایش مخاطب', h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, f('نام', name), f('برچسب‌ها', tags), f('یادداشت', note)), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => { try { await api(`/api/contacts/${c.id}`, { method: 'POST', body: { name: name.value, tags: tags.value, note: note.value } }); close(); done(); } catch (e) { toast(e.message, 'err'); } } }, 'ذخیره')]);
}

/** A CSV text → rows of objects (first line = headers); quotes and commas/semicolons/tabs handled simply. */
function ctParseCsv(text) {
  const t = String(text || '').replace(/^﻿/, '');
  const first = t.split(/\r?\n/)[0] || '';
  const sep = first.includes('\t') ? '\t' : first.includes(';') && !first.includes(',') ? ';' : first.includes('،') && !first.includes(',') ? '،' : ',';
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((x) => x.trim());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((k, i) => [k, (r[i] || '').trim()])));
}

function ctGuess(keys, words) { return keys.find((k) => words.some((w) => String(k).toLowerCase().includes(w))) || ''; }

function ctImportDialog(done) {
  const file = h('input', { type: 'file', accept: '.xlsx,.csv,.txt' });
  const info = h('div', { class: 'ld-imp-info' });
  const err = h('div', { class: 'form-error', role: 'alert' });
  const map = h('div', { class: 'ld-eg' });
  const tags = h('input', { placeholder: 'برچسب برای همهٔ این فایل (اختیاری)' });
  const source = h('input', { placeholder: 'منبع فایل، مثلاً نمایشگاه ۱۴۰۵ (اختیاری)' });
  const check = h('button', { class: 'btn', type: 'button', disabled: true }, 'بررسی (چیزی ذخیره نمی‌شود)');
  const save = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'ذخیره');
  let objs = null; let sel = {};
  const rowsOf = () => objs.map((o) => ({ name: sel.name.value ? o[sel.name.value] : '', phone: sel.phone.value ? o[sel.phone.value] : '', tags: sel.tags.value ? o[sel.tags.value] : '', note: sel.note.value ? o[sel.note.value] : '' }));
  const payload = () => ({ rows: rowsOf(), tags: tags.value, source: source.value });
  file.addEventListener('change', async () => {
    err.textContent = ''; info.textContent = ''; save.disabled = true; check.disabled = true; objs = null; map.replaceChildren();
    const f = file.files && file.files[0];
    if (!f) return;
    try {
      objs = /\.xlsx$/i.test(f.name) ? globalThis.NojaXlsx.rowsToObjects(await globalThis.NojaXlsx.readXlsx(new Uint8Array(await f.arrayBuffer()))) : ctParseCsv(await f.text());
      if (!objs.length) throw new Error('فایل ردیفی ندارد.');
      if (objs.length > 5000) throw new Error('در هر بار حداکثر ۵۰۰۰ ردیف؛ فایل را تکه کنید.');
      const keys = Object.keys(objs[0]);
      const pick = (label, guess) => { const s = h('select', null, h('option', { value: '' }, '— ندارد —'), keys.map((k) => h('option', { value: k, selected: k === guess || null }, k))); return [s, h('label', { class: 'field' }, h('span', null, label), s)]; };
      const a = pick('ستون شماره', ctGuess(keys, ['phone', 'mobile', 'tel', 'موبایل', 'شماره', 'تلفن', 'همراه']));
      const b = pick('ستون نام', ctGuess(keys, ['name', 'نام']));
      const c = pick('ستون برچسب', ctGuess(keys, ['tag', 'برچسب']));
      const d = pick('ستون یادداشت', ctGuess(keys, ['note', 'یادداشت', 'comment']));
      sel = { phone: a[0], name: b[0], tags: c[0], note: d[0] };
      map.replaceChildren(a[1], b[1], c[1], d[1]);
      info.textContent = `${fa(objs.length)} ردیف خوانده شد؛ ستون‌ها را بررسی و «بررسی» را بزنید.`;
      check.disabled = false;
    } catch (e) { err.textContent = e.message; }
  });
  check.addEventListener('click', async () => {
    err.textContent = ''; save.disabled = true;
    if (!sel.phone.value) { err.textContent = 'ستون شماره را انتخاب کنید.'; return; }
    try {
      const r = await api('/api/contacts/preview', { method: 'POST', body: payload() });
      info.replaceChildren(h('b', null, `${fa(r.new)} تازه`), ` · ${fa(r.duplicate)} تکراری (نمی‌شود) · ${fa(r.invalid)} شمارهٔ نامعتبر (ذخیره نمی‌شود)`, r.alreadyLead ? ` · ${fa(r.alreadyLead)} از تازه‌ها از قبل لید است (فقط علامت می‌خورد، لید دوم ساخته نمی‌شود)` : '',
        r.invalidList.length ? h('details', null, h('summary', null, 'شمارهٔ نامعتبرها'), h('ul', null, r.invalidList.map((x) => h('li', { dir: 'auto' }, `ردیف ${fa(x.row)}: ${x.name || '—'} · ${x.phone || '—'}`)))) : null);
      save.disabled = r.new === 0;
    } catch (e) { err.textContent = e.message; }
  });
  openDialog('ورود مخاطبین', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('div', { class: 'field' }, h('span', null, 'فایل (xlsx یا csv)'), dsFilePick(file)), map,
    h('label', { class: 'field' }, h('span', null, 'برچسب'), tags), h('label', { class: 'field' }, h('span', null, 'منبع'), source), info, err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'بستن'), check,
    (save.onclick = async () => {
      save.disabled = true;
      try { const r = await api('/api/contacts/import', { method: 'POST', body: payload() }); close(); toast(`${fa(r.saved)} مخاطب ذخیره شد · ${fa(r.duplicate)} تکراری · ${fa(r.invalid)} نامعتبر`); done(); } catch (e) { err.textContent = e.message; save.disabled = false; }
    }, save)]);
}

// ---------- bulk SMS ----------
async function ctSms(body) {
  body.replaceChildren(h('div', { class: 'skeleton' }));
  let st; let tg = { tags: [] };
  try { st = await api('/api/sms/settings'); if (ctCan('contacts.manage')) tg = await api('/api/contacts?page=999999'); } catch (e) { if (body.isConnected) body.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
  if (!body.isConnected) return;
  const picked = new Set();
  const notLead = h('input', { type: 'checkbox', checked: true });
  const days = h('input', { dir: 'ltr', inputmode: 'numeric', value: '0', class: 'w-sm' });
  const tpl = h('select', null, h('option', { value: '' }, 'متن آزاد'), st.templates.map((t) => h('option', { value: t.key }, t.title)));
  const text = h('textarea', { rows: 4, maxlength: 500, placeholder: 'متن پیامک؛ {name} جای نام می‌نشیند' });
  tpl.addEventListener('change', () => { const t = st.templates.find((x) => x.key === tpl.value); if (t) text.value = t.text; });
  const out = h('div', { class: 'card ct-preview', hidden: true });
  const err = h('div', { class: 'form-error', role: 'alert' });
  const req = () => ({ filter: { tags: [...picked], notLead: notLead.checked, notMessagedDays: Number(L.en(days.value)) || 0 }, text: text.value, template: tpl.value });
  const go = async () => {
    err.textContent = ''; out.hidden = true;
    let p;
    try { p = await api('/api/sms/audience', { method: 'POST', body: req() }); } catch (e) { err.textContent = e.message; return; }
    out.hidden = false;
    out.replaceChildren(h('b', null, `${fa(p.count)} نفر با این فیلتر`), h('p', null, p.willSend < p.count ? `امروز فقط ${fa(p.willSend)} نفر (سقف روزانه ${fa(p.dailyCap)}؛ ${fa(p.overCap)} نفر نمی‌رسد).` : `همهٔ ${fa(p.willSend)} نفر امروز می‌روند.`),
      h('p', { class: 'muted' }, `بدون لغو عضویت‌ها و کسانی که در ${fa(st.recentDays)} روز گذشته پیامک گرفته‌اند.`),
      h('pre', { class: 'ct-pre', dir: 'rtl' }, p.preview), h('small', { class: 'muted' }, `${fa(p.length)} نویسه · ${fa(p.parts)} بخش${p.longWarning ? ' · متن بلند است' : ''}`),
      p.cost != null ? h('p', null, `هزینهٔ تقریبی: ${fa(p.cost)} تومان`) : null,
      !p.ready ? h('p', { class: 'form-error' }, 'کلید یا خط sms.ir تنظیم نشده.') : null, p.quiet ? h('p', { class: 'muted' }, 'الان ساعت سکوت شبانه است؛ ارسال صبح انجام می‌شود.') : null,
      h('button', { class: 'btn primary', type: 'button', disabled: !p.ready || p.willSend === 0, onclick: () => ctConfirm(p, req(), (r) => { location.hash = `#/contacts?tab=campaigns&camp=${r.id}`; }) }, icon('phone', 'sm'), 'ارسال…'));
  };
  const setting = (k, label, help, suffix) => { const i = unitField({ suffix, value: st[k] == null ? '' : String(st[k]) }); return [k, i, h('label', { class: 'field' }, h('span', null, label), i, help ? h('span', { class: 'help' }, help) : null)]; };
  const sCap = setting('dailyCap', 'سقف روزانه', `امروز ${fa(st.usedToday)} رفته`, 'پیامک'); const sPrice = setting('unitPrice', 'قیمت هر پیامک', 'اگر پر باشد هزینه نشان داده می‌شود.', 'تومان');
  const opt = h('input', { value: st.optOutLine, maxlength: 60 });
  body.replaceChildren(
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'مخاطب‌ها')),
      h('div', { class: 'chips' }, (tg.tags || []).length ? tg.tags.map((t) => h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { if (e.target.checked) picked.add(t.tag); else picked.delete(t.tag); } }), `${t.tag} (${fa(t.count)})`)) : h('span', { class: 'muted' }, 'برچسبی نیست؛ همهٔ مخاطب‌ها')),
      h('label', { class: 'check' }, notLead, 'فقط کسانی که هنوز لید نیستند'),
      h('label', { class: 'field' }, h('span', null, 'پیامک نگرفته در N روز اخیر (حداقل ۳)'), days)),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'متن')), h('label', { class: 'field' }, h('span', null, 'از پیام‌های تنظیمات'), tpl), text,
      h('small', { class: 'muted' }, st.optOutLine ? `در آخر پیام «${st.optOutLine}» اضافه می‌شود.` : 'خط لغو عضویت در تنظیمات خالی است.'),
      err, h('div', { class: 'card-actions' }, h('button', { class: 'btn primary', type: 'button', onclick: go }, 'شمارش و پیش‌نمایش')), out),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'تنظیمات ارسال انبوه')), sCap[2], sPrice[2], h('label', { class: 'field' }, h('span', null, 'خط لغو عضویت'), opt),
      h('div', { class: 'card-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await api('/api/sms/settings', { method: 'POST', body: { dailyCap: moneyDigits(sCap[1].value), unitPrice: moneyDigits(sPrice[1].value), optOutLine: opt.value } }); toast('ذخیره شد.'); ctSms(body); } catch (e) { toast(e.message, 'err'); } } }, 'ذخیره'))));
}

function ctConfirm(p, request, done) {
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog('تأیید ارسال پیامک', h('div', null, h('p', null, h('b', null, `${fa(p.willSend)} پیامک`), ' فرستاده می‌شود', p.cost != null ? `؛ هزینهٔ تقریبی ${fa(p.cost)} تومان` : '', '.'), h('pre', { class: 'ct-pre', dir: 'rtl' }, p.preview), err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try { const r = await api('/api/sms/campaigns', { method: 'POST', body: { ...request, confirm: true, expect: p.willSend } }); close(); done(r); } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    } }, `بله، ${fa(p.willSend)} پیامک برود`)]);
}

// ---------- campaigns ----------
async function ctCampaigns(body) {
  body.replaceChildren(h('div', { class: 'skeleton' }));
  let r;
  try { r = await api('/api/sms/campaigns'); } catch (e) { if (body.isConnected) body.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
  if (!body.isConnected) return;
  body.replaceChildren(r.campaigns.length ? h('section', { class: 'card' }, h('ul', { class: 'fn-list' }, r.campaigns.map((c) => h('li', { class: 'fn-row', tabindex: 0, role: 'button', onclick: () => { location.hash = `#/contacts?tab=campaigns&camp=${c.id}`; } },
    h('div', { class: 'fn-main' }, h('b', null, `${fa(c.total)} نفر`, ' ', ldChip(c.status === 'running' ? 'در حال ارسال' : 'تمام شد', c.status === 'running' ? 'urgent' : '')), h('small', { class: 'muted' }, `${agoFa(c.at)} · ${c.by || ''}`)),
    h('div', { class: 'fn-nums' }, h('small', null, `رفت ${fa(c.counts.sent)} · نرفت ${fa(c.counts.failed)} · رد ${fa(c.counts.skipped)}`)))))) : h('div', { class: 'empty' }, icon('phone'), h('b', null, 'کمپینی نیست')));
}

async function ctCampaign(body, id) {
  let r;
  const draw = async (run) => {
    try { r = await api(`/api/sms/campaigns/${encodeURIComponent(id)}${run ? '/run' : ''}`, run ? { method: 'POST', body: {} } : undefined); } catch (e) { clearInterval(CT.timer); if (body.isConnected) body.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
    if (!body.isConnected) { clearInterval(CT.timer); return; }
    const c = r.counts;
    body.replaceChildren(h('a', { class: 'btn ghost sm', href: '#/contacts?tab=campaigns' }, 'همهٔ کمپین‌ها'),
      h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, r.status === 'running' ? 'در حال ارسال…' : 'نتیجهٔ کمپین'), h('small', { class: 'muted' }, `${agoFa(r.at)} · ${r.by || ''}`)),
        h('div', { class: 'fn-kpis' }, [['رفت', c.sent], ['نرفت', c.failed], ['رد شد', c.skipped], ['در صف', c.queued + c.sending]].map(([k, v]) => h('div', { class: 'fn-kpi' }, h('span', null, k), h('b', { class: 'num' }, fa(v))))),
        r.paused ? h('p', { class: 'muted' }, r.paused) : null, r.overCap ? h('p', { class: 'muted' }, `${fa(r.overCap)} نفر به‌خاطر سقف روزانه در این کمپین نبودند.`) : null,
        h('pre', { class: 'ct-pre', dir: 'rtl' }, r.text)),
      h('section', { class: 'card' }, h('ul', { class: 'fn-list' }, (r.rows || []).map((x) => h('li', { class: 'fn-row' }, h('div', { class: 'fn-main' }, h('b', { dir: 'ltr' }, x.phone), h('small', { class: 'muted' }, x.reason || '')), h('div', { class: 'fn-nums' }, ldChip(CT_ST[x.status] || x.status, x.status === 'failed' ? 'urgent' : '')))))));
    if (r.status !== 'running') clearInterval(CT.timer);
  };
  await draw(true);
  if (r && r.status === 'running') CT.timer = setInterval(() => { if (!document.hidden) draw(true); }, 4000);
}
