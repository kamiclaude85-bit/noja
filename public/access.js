/*
 * Who is signed in and what he may do — the online panel. The server decides everything (it refuses what a
 * user may not do and cuts what he may not see); this file only keeps the screen honest: the menu shows what
 * the user may open, a page he may not open says so, and a temporary password must be changed first.
 * The PC panel has no users: there App.perms stays null and everything is allowed.
 */

App.me = null;
App.perms = null; // null: no users here (the PC panel); else the list, '*' for the owner
App.mustChange = false;

const can = (perm) => !App.perms || App.perms.includes('*') || App.perms.includes(perm);
const canAny = (list) => (Array.isArray(list) ? list : String(list || '').split(/[ |,]+/).filter(Boolean)).some(can);
/** Whether the ads (and the price guide, the searches) can be read at all. */
const canAds = () => canAny(['market.ads', 'market.prices', 'market.searches']);

/** Which permission opens which page (any one of the list). */
const PAGE_PERMS = {
  dash: ['dash.view'], ads: ['market.ads'], deals: ['market.ads'], story: ['market.ads'],
  prices: ['market.prices'], market: ['market.prices', 'market.ads'], search: ['market.searches'],
  runs: ['market.searches', 'market.bot'], run: ['market.searches', 'market.bot'],
  settings: ['settings.manage', 'market.bot', 'leads.settings'], backup: ['backup.manage'],
  leads: ['leads.view', 'leads.add'], cases: ['cases.view'], smsLog: ['sms.view'], contacts: ['contacts.manage', 'sms.bulk'], visits: ['leads.view'], contracts: ['leads.edit'], myAccount: ['account.own'],
  receivables: ['finance.view'], ledger: ['finance.view'], expertsAcc: ['finance.view'], financeReport: ['finance.view'], users: ['users.manage'], activity: ['activity.view'], errors: ['errors.view'],
};
const pageAllowed = (name) => !PAGE_PERMS[name] || canAny(PAGE_PERMS[name]);
/** The first page this user may open (his home). */
function homeRoute() {
  for (const [name, href] of [['dash', '#/'], ['leads', '#/leads'], ['ads', '#/ads'], ['prices', '#/prices'], ['search', '#/search'], ['runs', '#/runs'], ['users', '#/users']]) if (pageAllowed(name)) return href;
  return null;
}

/** Loads who is signed in. Returns false when the page must not start yet (sign-in, or a temporary password). */
async function loadMe() {
  try {
    const r = await api('/api/me');
    App.me = r.user;
    App.perms = Array.isArray(r.perms) ? r.perms : null;
    App.mustChange = !!r.mustChange;
    App.broker = r.broker || null;
  } catch (e) {
    if (e.status === 401) return false; // api() has shown the sign-in
    App.perms = null; // the PC panel: no users
    return true;
  }
  if (App.mustChange) { showMustChange(); return false; }
  applyPerms();
  return true;
}

/** The name and logo in the menu header: the brokerage's own (settings) or the Cargozin default. */
function applyBrand() {
  const b = App.broker || {};
  const n = $('#brandName'); const img = $('#brandLogo');
  const nm = (b.name || '').trim();
  const logo = /^data:image\/(png|jpeg|webp);base64,/.test(b.logo || '') ? b.logo : '';
  if (n) { if (nm) n.textContent = nm; else n.replaceChildren('Car', Object.assign(document.createElement('em'), { textContent: 'Gozin' })); }
  if (img) { if (logo) img.src = logo; img.closest('.brand-logo').hidden = !logo; }
}

/** The menu: an item without a permission is hidden, and so is a heading with nothing under it. */
function applyPerms() {
  for (const a of $$('[data-perm]')) a.dataset.denied = a.dataset.perm === 'any' || canAny(a.dataset.perm) ? '' : '1'; // «any»: every signed-in user
  for (const el of $$('[data-perm]')) el.hidden = !!el.dataset.denied || (el.hasAttribute('data-host-only') && !App.host);
  // two levels: a group hides itself when no link in it is visible (the inner group is judged first), a heading when nothing under it is
  for (const g of Array.from($$('nav.nav .nav-group')).reverse()) g.hidden = !g.querySelector('a:not([hidden])');
  for (const nav of $$('nav.nav')) {
    let sec = null; let any = false;
    const close = () => { if (sec) sec.hidden = !any; };
    for (const el of Array.from(nav.children)) {
      if (el.classList.contains('nav-sec')) { close(); sec = el; any = false; }
      else if (!el.hidden) any = true;
    }
    close();
  }
  const who = $('#whoami');
  applyBrand();
  if (who) who.textContent = App.me ? (App.me.roleName || '') : '';
  const wn = $('#whoName'); if (wn) wn.textContent = App.me ? App.me.name : '';
  const av = $('#whoAvatar'); if (av) av.textContent = App.me ? Array.from(String(App.me.name || '').trim())[0] || '' : '';
  const chip = $('.user-chip'); if (chip) chip.hidden = !App.me;
}

let MUST_SHOWN = false;
/** A temporary password: nothing else works until it is changed. */
function showMustChange() {
  if (MUST_SHOWN) return;
  MUST_SHOWN = true;
  document.body.classList.add('signed-out');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const btn = h('button', { class: 'btn primary lg', type: 'submit' }, 'تغییر رمز');
  const form = h('form', { class: 'login-card', autocomplete: 'off' },
    h('img', { src: 'icons/icon48.png', alt: '', width: 48, height: 48 }),
    h('h1', null, 'رمز تازه انتخاب کنید'),
    h('p', { class: 'muted' }, 'رمز موقت است؛ پیش از هر کاری باید آن را عوض کنید.'),
    h('label', { class: 'field' }, h('span', null, 'رمز موقت'), h('input', { name: 'old', type: 'password', autocomplete: 'current-password', dir: 'ltr', required: true })),
    h('label', { class: 'field' }, h('span', null, 'رمز تازه (دست‌کم ۸ حرف)'), h('input', { name: 'new1', type: 'password', autocomplete: 'new-password', dir: 'ltr', required: true })),
    h('label', { class: 'field' }, h('span', null, 'تکرار رمز تازه'), h('input', { name: 'new2', type: 'password', autocomplete: 'new-password', dir: 'ltr', required: true })),
    err, btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (form.elements.new1.value !== form.elements.new2.value) { err.textContent = 'دو رمز تازه یکی نیستند.'; return; }
    btn.disabled = true;
    try {
      await api('/api/me/password', { method: 'POST', body: { old: form.elements.old.value, new: form.elements.new1.value } });
      location.reload();
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
  document.body.append(h('div', { class: 'login-screen' }, form));
  form.elements.old.focus();
}

/** A page this user may not open. */
function renderNoAccess(view) {
  const home = homeRoute();
  view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('مجوز ندارید', 'برای دیدن این صفحه مجوز لازم است.'),
    home ? h('a', { class: 'btn primary', href: home }, 'رفتن به صفحهٔ خودتان') : h('p', { class: 'muted' }, 'برای این حساب هنوز صفحه‌ای باز نشده؛ از مدیر بخواهید نقش شما را کامل کند.')));
}

/** An operator who may only register leads: a plain form (he cannot read the list). */
function renderLeadAdd(view) {
  const f = (label, el) => h('label', { class: 'field' }, h('span', null, label), el);
  const name = h('input', { name: 'name', placeholder: 'نام' });
  const phone = h('input', { name: 'phone', inputmode: 'numeric', dir: 'ltr', placeholder: '۰۹…' });
  const source = h('select', { name: 'source' }, ['دستی', 'اینستاگرام کارگزین', 'تماس تلفنی', 'دیوار', 'معرفی', 'سایر'].map((s) => h('option', { value: s }, s)));
  const request = h('textarea', { name: 'request', rows: 4, placeholder: 'چه ماشینی می‌خواهد، با چه بودجه‌ای؟' });
  const msg = h('p', { class: 'muted' });
  const btn = h('button', { class: 'btn primary lg', type: 'submit' }, 'ثبت لید');
  const form = h('form', { class: 'card', style: 'display:flex;flex-direction:column;gap:12px' }, f('نام', name), f('شمارهٔ موبایل', phone), f('منبع', source), f('درخواست', request), msg, btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true; msg.textContent = '';
    try {
      await api('/api/leads', { method: 'POST', body: { set: { name: name.value, phone: phone.value, source: source.value, request: request.value } } });
      toast('لید ثبت شد.');
      form.reset();
    } catch (ex) { msg.textContent = ex.message; } finally { btn.disabled = false; }
  });
  view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('ثبت لید', 'لید تازه را ثبت کنید؛ پیگیری‌اش با همکاران است.'), form));
}
