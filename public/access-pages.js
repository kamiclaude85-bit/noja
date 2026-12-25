/*
 * «کاربران و نقش‌ها» and «لاگ فعالیت» (online panel). The server checks every permission again: these pages
 * only show what the user may manage. Nothing here keeps a phone number in the log or the page longer than needed.
 */

const ACT_LABEL = {
  login: 'ورود', logout: 'خروج', logout_all: 'خروج از همهٔ دستگاه‌ها', login_fail: 'ورود ناموفق', password_change: 'تغییر رمز', password_fail: 'رمز فعلی اشتباه',
  case_handoff: 'تحویل لید به پرونده', case_edit: 'ویرایش پرونده', case_delete: 'حذف پرونده', lead_add: 'ثبت لید', lead_edit: 'ویرایش لید', lead_note: 'یادداشت لید', lead_assign: 'واگذاری لید', lead_transfer: 'انتقال لیدها', lead_delete: 'حذف لید', lead_import: 'ورود لید از اکسل', lead_export: 'خروجی لیدها',
  user_add: 'کاربر تازه', user_edit: 'ویرایش کاربر', user_disable: 'غیرفعال‌سازی کاربر', user_enable: 'فعال‌سازی کاربر', user_reset: 'رمز موقت تازه', user_delete: 'حذف کاربر',
  role_add: 'نقش تازه', role_edit: 'ویرایش نقش', role_delete: 'حذف نقش',
  search_add: 'جستجوی تازه', search_edit: 'ویرایش جستجو', search_delete: 'حذف جستجو', search_delete_all: 'حذف همهٔ جستجوها', bot_control: 'کنترل ربات',
  settings_change: 'تغییر تنظیمات', backup_make: 'پشتیبان', backup_restore: 'بازگردانی پشتیبان', update: 'آپدیت', errors_clear: 'پاک کردن لاگ خطا',
};
const NOTE_KIND = { call: 'تماس', info: 'اطلاعات', event: 'رویداد', note: 'یادداشت', sms: 'پیامک' };
const actDetail = (e) => (e.action === 'lead_note' ? String(e.detail).replace(/\b(call|info|event|note|sms)\b/g, (k) => NOTE_KIND[k]).replace(/×(\d+)/g, (_, n) => `×${fa(Number(n))}`) : e.detail);
const whenShort = (t) => new Date(t).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });

/** A temporary password: shown once, with a copy button. */
function showTempPassword(user, temp) {
  const box = h('div', { class: 'temp-pass', dir: 'ltr' }, temp);
  openDialog('رمز موقت', h('div', null,
    h('p', null, `رمز موقت «${user.name || user.username}»:`), box,
    h('p', { class: 'muted' }, 'این رمز فقط همین یک بار دیده می‌شود. کاربر باید با اولین ورود آن را عوض کند.')),
  (close) => [
    h('button', { class: 'btn', type: 'button', onclick: () => { try { navigator.clipboard.writeText(temp); toast('کپی شد.'); } catch (_) { toast('کپی نشد؛ رمز را دستی بنویسید.', 'err'); } } }, 'کپی'),
    h('button', { class: 'btn primary', type: 'button', onclick: close }, 'بستم')]);
}

/**
 * «انتقال لیدها»: the OPEN leads of one user go to another user, or are split by the weights (preview → apply).
 * Closed leads (deal / sold / lost) stay with the old owner; each moved lead gets a note and the log one entry.
 */
/** «حذف»: everything of the user (leads, visits, finance lines) goes to the chosen active user, then the user is deleted. */
function deleteUserDialog(u, users, after) {
  const targets = users.filter((x) => x.active && x.id !== u.id);
  const to = h('select', { 'aria-label': 'کاربر مقصد' }, targets.map((x) => h('option', { value: x.id }, x.name)));
  const ok = h('button', { class: 'btn primary', type: 'button', disabled: !targets.length }, 'حذف کاربر');
  let busy = false;
  openDialog(`حذف «${u.name || u.username}»`, h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('label', { class: 'field' }, h('span', null, 'همهٔ لیدها، بازدیدها و ردیف‌های مالی او به این کاربر برود'), to),
    h('p', { class: 'muted' }, `کاربر «${u.name || u.username}» برای همیشه حذف می‌شود. نام او در یادداشت‌ها و گزارش فعالیت می‌ماند. این کار برگشت‌پذیر نیست.`)), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'بعداً'),
    Object.assign(ok, { onclick: async () => {
      if (busy || !to.value) return;
      if (!window.confirm(`«${u.name || u.username}» حذف شود و همه‌چیزش به «${to.selectedOptions[0].textContent}» برود؟`)) return;
      busy = true; ok.disabled = true;
      try {
        const r = await api(`/api/users/${encodeURIComponent(u.id)}/delete`, { method: 'POST', body: { to: to.value } });
        close(); toast(`کاربر حذف شد؛ ${fa(r.total)} مورد منتقل شد (${fa(r.moved.leads)} لید، ${fa(r.moved.visits)} بازدید، ${fa(r.moved.finance)} ردیف مالی).`);
        if (after) await after();
      } catch (e) { toast(e.message, 'err'); ok.disabled = false; }
      busy = false;
    } })]);
}

function transferDialog(from, users, after) {
  const targets = users.filter((x) => x.active && x.id !== from.id);
  const to = h('select', { 'aria-label': 'کاربر مقصد' }, targets.map((x) => h('option', { value: x.id }, x.name)), h('option', { value: '' }, 'تقسیم بر اساس وزن‌ها'));
  const info = h('p', { class: 'muted', 'aria-live': 'polite' }, '…');
  const apply = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'انتقال');
  let busy = false;
  const preview = async () => {
    apply.disabled = true; info.textContent = '…';
    try {
      const r = await api('/api/leads/transfer', { method: 'POST', body: { from: from.id, to: to.value } });
      info.replaceChildren(r.count ? `${fa(r.count)} لید باز از «${from.name}» منتقل می‌شود${r.split.length > 1 || !to.value ? ': ' + r.split.map((x) => `${x.name} (${fa(x.n)})`).join('، ') : ''}. لیدهای بسته (معامله، فروخته‌شده، ازدست‌رفته) پیش خود او می‌مانند.` : 'این کاربر لید بازی ندارد.');
      apply.disabled = !r.count;
    } catch (e) { info.textContent = e.message; }
  };
  to.addEventListener('change', preview);
  openDialog(`انتقال لیدهای «${from.name}»`, h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    h('label', { class: 'field' }, h('span', null, 'انتقال به'), to), info), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'بعداً'),
    Object.assign(apply, { onclick: async () => {
      if (busy) return;
      busy = true; apply.disabled = true;
      try {
        const r = await api('/api/leads/transfer', { method: 'POST', body: { from: from.id, to: to.value, confirm: true } });
        close(); toast(`${fa(r.done)} لید منتقل شد.`);
        if (after) await after();
      } catch (e) { toast(e.message, 'err'); apply.disabled = false; }
      busy = false;
    } })]);
  if (targets.length) preview(); else info.textContent = 'کاربر فعال دیگری برای انتقال نیست.';
}

/** «تغییر رمز من»: the current password and the new one twice. */
function passwordDialog() {
  const inp = (n, ac) => h('input', { name: n, type: 'password', dir: 'ltr', autocomplete: ac, required: true });
  const old = inp('old', 'current-password'); const n1 = inp('new1', 'new-password'); const n2 = inp('new2', 'new-password');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const f = (l, el) => h('label', { class: 'field' }, h('span', null, l), el);
  openDialog('تغییر رمز من', h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, f('رمز فعلی', old), f('رمز تازه (دست‌کم ۸ حرف)', n1), f('تکرار رمز تازه', n2), err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      err.textContent = '';
      if (n1.value !== n2.value) { err.textContent = 'دو رمز تازه یکی نیستند.'; return; }
      const btn = e.currentTarget; // null after an await
      if (btn) btn.disabled = true;
      try { await api('/api/me/password', { method: 'POST', body: { old: old.value, new: n1.value } }); close(); toast('رمز عوض شد.'); } catch (ex) { err.textContent = ex.message; if (btn) btn.disabled = false; }
    } }, 'ذخیره')]);
}

let USERS_TAB = 'users';
async function renderUsers(view) {
  if (!view) return;
  if (!App.host) { view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('کاربران و نقش‌ها', 'کاربران در پنل آنلاین‌اند.'))); return; }
  const body = h('div');
  const tabBtn = (id, label) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(USERS_TAB === id), onclick: () => { USERS_TAB = id; draw(); } }, label);
  let data = null;
  const load = async () => { try { data = await api('/api/users'); } catch (e) { body.replaceChildren(h('p', { class: 'muted' }, e.message)); data = null; } };
  const roleName = (id) => (data.roles.find((r) => r.id === id) || {}).name || id;

  const userDialog = (u) => {
    const name = h('input', { value: u ? u.name : '', placeholder: 'نام نمایشی' });
    const username = h('input', { value: u ? u.username : '', dir: 'ltr', placeholder: 'نام کاربری (انگلیسی)', disabled: !!u });
    const phone = h('input', { value: u ? u.phone : '', dir: 'ltr', inputmode: 'numeric', placeholder: 'شمارهٔ موبایل (اختیاری)' });
    const role = h('select', null, data.roles.map((r) => h('option', { value: r.id, selected: u ? r.id === u.role : r.id === 'sales' }, r.name)));
    const active = h('input', { type: 'checkbox', checked: u ? u.active : true });
    const partner = h('select', null, h('option', { value: '' }, '— شریک نیست —'), (data.partners || []).map((p) => h('option', { value: p, selected: u && u.partner === p || null }, p)));
    const f =(l, el) => h('label', { class: 'field' }, h('span', null, l), el);
    openDialog(u ? 'ویرایش کاربر' : 'کاربر تازه', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      u ? null : f('نام کاربری', username), f('نام', name), f('موبایل', phone), f('نقش', role), u && (data.partners || []).length ? f('شریک (برای «پرداخت‌کننده» در دفتر)', partner) : null, u ? h('label', { class: 'check' }, active, 'فعال') : null,
      u ? null : h('p', { class: 'muted' }, 'یک رمز موقت ساخته می‌شود؛ کاربر باید در اولین ورود عوضش کند.')),
    (close) => [
      h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        try {
          if (u) {
            await api(`/api/users/${encodeURIComponent(u.id)}`, { method: 'POST', body: { name: name.value, phone: phone.value, role: role.value, active: active.checked, partner: partner.value } });
            const deactivated = u.active && !active.checked;
            close(); toast('ذخیره شد.');
            if (deactivated && can('leads.assign')) { await load(); draw(); transferDialog(u, data.users, async () => { await load(); draw(); }); return; } // his open leads need a new owner
          } else {
            const r = await api('/api/users', { method: 'POST', body: { username: username.value, name: name.value, phone: phone.value, role: role.value } });
            close(); showTempPassword(r.user, r.tempPassword);
          }
          await load(); draw();
        } catch (e) { toast(e.message, 'err'); }
      } }, 'ذخیره')]);
  };

  const roleDialog = (r) => {
    const owner = r && r.id === 'owner';
    const name = h('input', { value: r ? r.name : '', placeholder: 'نام نقش', disabled: !!(r && r.system) });
    const have = new Set(r ? r.perms : []);
    const groups = new Map();
    for (const p of data.catalog) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(p); }
    const boxes = new Map();
    const sections = Array.from(groups, ([g, list]) => h('fieldset', { class: 'fs role-group' }, h('legend', null, g), h('div', { class: 'chips' },
      list.map((p) => { const cb = h('input', { type: 'checkbox', checked: owner || have.has(p.key), disabled: owner }); boxes.set(p.key, cb); return h('label', { class: 'check' }, cb, p.title); }))));
    openDialog(r ? (owner ? 'نقش مالک' : 'ویرایش نقش') : 'نقش تازه', h('div', { style: 'display:flex;flex-direction:column;gap:10px;max-height:60vh;overflow:auto' },
      owner ? h('p', { class: 'muted' }, 'مالک همیشه همه‌چیز دارد و عوض نمی‌شود.') : null,
      h('label', { class: 'field' }, h('span', null, 'نام'), name), ...sections),
    (close) => [
      h('button', { class: 'btn', type: 'button', onclick: close }, owner ? 'بستن' : 'انصراف'),
      owner ? null : h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        const perms = Array.from(boxes).filter(([, cb]) => cb.checked).map(([k]) => k);
        try {
          if (r) await api(`/api/roles/${encodeURIComponent(r.id)}`, { method: 'POST', body: { name: name.value, perms } });
          else await api('/api/roles', { method: 'POST', body: { name: name.value, perms } });
          close(); toast('ذخیره شد.'); await load(); draw();
        } catch (e) { toast(e.message, 'err'); }
      } }, 'ذخیره')]);
  };

  const usersTab = () => h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', null, 'کاربران'), h('div', { class: 'card-actions' }, h('button', { class: 'btn primary sm', type: 'button', onclick: () => userDialog(null) }, icon('plus', 'sm'), 'کاربر تازه'))),
    h('ul', { class: 'items' }, data.users.map((u) => h('li', { class: 'item' },
      h('div', { class: 'item-main' },
        h('b', null, u.name, u.active ? null : h('span', { class: 'run-pill bad', style: 'margin-inline-start:8px' }, 'غیرفعال')),
        h('small', null, `${u.username} · ${roleName(u.role)} · ${u.online ? 'آنلاین' : u.lastSeen ? `آخرین فعالیت ${whenShort(u.lastSeen)}` : 'هنوز وارد نشده'}${u.mustChange ? ' · رمز موقت' : ''}`)),
      h('div', { class: 'item-actions' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => userDialog(u) }, 'ویرایش'),
        h('details', { class: 'more-menu' }, h('summary', { class: 'btn sm' }, 'بیشتر'), h('div', { class: 'more-list' },
        can('leads.assign') ? h('button', { class: 'btn sm', type: 'button', onclick: () => transferDialog(u, data.users, async () => { await load(); draw(); }) }, 'انتقال لیدها') : null,
        App.perms && App.perms.includes('*') ? h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          if (!window.confirm(`«${u.name}» از همهٔ دستگاه‌ها بیرون برود؟`)) return;
          try { await api(`/api/users/${encodeURIComponent(u.id)}/logout-all`, { method: 'POST', body: {} }); toast('از همهٔ دستگاه‌ها بیرون رفت.'); await load(); draw(); } catch (e) { toast(e.message, 'err'); }
        } }, 'خروج از همهٔ دستگاه‌ها') : null,
        h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          if (!window.confirm(`رمز «${u.name}» عوض شود؟ رمز قبلی کار نمی‌کند.`)) return;
          try { const r = await api(`/api/users/${encodeURIComponent(u.id)}/reset`, { method: 'POST', body: {} }); showTempPassword(r.user, r.tempPassword); await load(); draw(); } catch (e) { toast(e.message, 'err'); }
        } }, 'رمز موقت تازه'),
        h('button', { class: 'btn sm danger', type: 'button', onclick: () => deleteUserDialog(u, data.users, async () => { await load(); draw(); }) }, 'حذف'))))))));
  const rolesTab = () => h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', null, 'نقش‌ها'), h('div', { class: 'card-actions' }, h('button', { class: 'btn primary sm', type: 'button', onclick: () => roleDialog(null) }, icon('plus', 'sm'), 'نقش تازه'))),
    h('ul', { class: 'items' }, data.roles.map((r) => h('li', { class: 'item' },
      h('div', { class: 'item-main' }, h('b', null, r.name, r.system ? h('span', { class: 'run-pill', style: 'margin-inline-start:8px' }, 'آماده') : null),
        h('small', null, r.perms.includes('*') ? 'همه‌چیز' : `${fa(r.perms.length)} مجوز · ${fa(data.users.filter((u) => u.role === r.id).length)} کاربر`)),
      h('div', { class: 'item-actions' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => roleDialog(r) }, r.id === 'owner' ? 'دیدن' : 'ویرایش'),
        r.system ? null : h('button', { class: 'btn danger-ghost sm', type: 'button', 'aria-label': 'حذف نقش', onclick: async () => {
          if (!window.confirm(`نقش «${r.name}» حذف شود؟`)) return;
          try { await api(`/api/roles/${encodeURIComponent(r.id)}`, { method: 'DELETE' }); toast('حذف شد.'); await load(); draw(); } catch (e) { toast(e.message, 'err'); }
        } }, icon('trash', 'sm')))))));
  function draw() {
    if (!data) return;
    body.replaceChildren(h('div', { class: 'stage-tabs', role: 'tablist' }, tabBtn('users', 'کاربران'), tabBtn('roles', 'نقش‌ها')), USERS_TAB === 'roles' ? rolesTab() : usersTab());
  }
  view.replaceChildren(h('div', { class: 'page' }, pageHead('کاربران و نقش‌ها', 'هر کاربر یک نقش دارد؛ مجوزها را سرور اعمال می‌کند.'), body));
  await load();
  draw();
}

async function renderActivity(view) {
  if (!view) return;
  if (!App.host) { view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('لاگ فعالیت', 'لاگ فعالیت در پنل آنلاین است.'))); return; }
  const actor = h('select', { 'aria-label': 'کاربر' });
  const action = h('select', { 'aria-label': 'کار' }, [['', 'همهٔ کارها'], ...Object.entries(ACT_LABEL)].map(([v, t]) => h('option', { value: v }, t)));
  const q = h('input', { type: 'search', placeholder: 'جستجو…', 'aria-label': 'جستجو' });
  const online = h('div', { class: 'act-online muted' });
  const list = h('div', { class: 'act-list' });
  const note = h('p', { class: 'muted' });
  let first = true;
  const load = async () => {
    try {
      const r = await api(`/api/activity?${new URLSearchParams({ limit: 500, actor: actor.value, action: action.value, q: q.value.trim() })}`);
      if (first) { actor.replaceChildren(h('option', { value: '' }, 'همهٔ کاربران'), ...r.users.map((u) => h('option', { value: u.id }, u.name))); first = false; }
      const on = r.users.filter((u) => u.online);
      online.textContent = on.length ? `آنلاین: ${on.map((u) => u.name).join('، ')}` : 'الان کسی آنلاین نیست.';
      note.textContent = `${fa(r.log.length)} مورد؛ ${fa(r.keepDays)} روز اخیر نگه داشته می‌شود. شمارهٔ تلفن در لاگ ذخیره نمی‌شود.`;
      list.replaceChildren(r.log.length ? pagedList('items', r.log, (e) => h('li', { class: 'item act-row' },
        h('div', { class: 'item-main' },
          h('b', null, `${ACT_LABEL[e.action] || e.action}${e.target ? ` — ${e.target}` : ''}`),
          h('small', null, `${e.actor_name || 'ناشناس'} · ${whenShort(e.at)} · ${e.device || ''}${e.detail ? ` · ${actDetail(e)}` : ''}`))), 30, 'activity') : h('p', { class: 'muted empty-line' }, 'موردی نیست.'));
    } catch (e) { note.textContent = e.message; list.replaceChildren(); }
  };
  for (const el of [actor, action]) el.addEventListener('change', load);
  q.addEventListener('input', () => { clearTimeout(q._t); q._t = setTimeout(load, 300); });
  view.replaceChildren(h('div', { class: 'page' }, pageHead('لاگ فعالیت', 'چه کسی، کی، چه کاری، با کدام دستگاه.'),
    h('section', { class: 'card' }, online, h('div', { class: 'filters-row' }, actor, action, q), note, list)));
  load();
}
