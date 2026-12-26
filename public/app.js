'use strict';
/* =========================================================
   Shell: side menu with counters, notifications, mobile bottom bar, router
   ========================================================= */

let PAGE = { name: '', update: null };

function setTitle(text) { $('#pageTitle').textContent = text; document.title = text === 'پیشخوان' ? 'ردیاب' : `ردیاب — ${text}`; }

// ---------- counters & notifications ----------
function alerts() {
  const out = [];
  for (const a of App.ads.values()) {
    const f = adFlags(a);
    const p = a.post;
    if (f.callDue) out.push({ kind: 'call', t: a.crm.nextCallAt, token: p.token, text: `وقت تماس با «${p.title}»`, sub: f.missed ? `${fa(f.missed)} بار جواب نداده` : whenFa(a.crm.nextCallAt) });
    if (f.visitOverdue) out.push({ kind: 'visit', t: a.crm.visitAt, token: p.token, text: `نتیجهٔ بازدید «${p.title}» را ثبت کنید`, sub: whenFa(a.crm.visitAt) });
    else if (f.visitToday) out.push({ kind: 'visit', t: a.crm.visitAt, token: p.token, text: `بازدید امروز: «${p.title}»`, sub: whenFa(a.crm.visitAt) });
    if (f.sold && App.meta.activeStages.includes(f.stage)) out.push({ kind: 'sold', t: a.removed, token: p.token, text: `«${p.title}» از سایت حذف شد`, sub: 'احتمالاً فروخته شده' });
    const pc = f.priceDrop && globalThis.NojaDeals.priceChange(f.priceDrop.from, f.priceDrop.to); // 1% or more
    if (pc && Date.now() - f.priceDrop.t < DAY && f.stage !== 'rejected') out.push({ kind: 'drop', t: f.priceDrop.t, token: p.token, text: `«${p.title}» ارزان‌تر شد`, sub: pc.text });
  }
  return out.sort((a, b) => (b.t || 0) - (a.t || 0));
}

// ---- live bar: what the bot is searching right now (Divar and Bama can run together) ----
const LIVE = { runs: new Map(), busy: false, open: prefs.get('radyab.liveOpen', false) === true }; // closed unless opened before
/** Ids of the runs in progress now. */
function liveIds() {
  const all = App.state.busyAll && App.state.busyAll.length ? App.state.busyAll : App.state.busy ? [App.state.busy] : [];
  return Array.from(new Set(all));
}
/** The fresh copy of a running run (message, ad being read), or null. */
function liveRun(id) { const x = LIVE.runs.get(id); return x ? x.run : null; }
async function updateLiveBar() {
  const bar = $('#liveBar');
  const ids = liveIds();
  if (!ids.length || App.offline || (App.host && !App.bot.online)) { bar.hidden = true; LIVE.runs.clear(); return; }
  for (const k of Array.from(LIVE.runs.keys())) if (!ids.includes(k)) LIVE.runs.delete(k);
  // each run itself, at most every 8 seconds
  const stale = ids.filter((id) => { const x = LIVE.runs.get(id); return !x || Date.now() - x.at > 2500; });
  if (stale.length && !LIVE.busy) {
    LIVE.busy = true;
    let fresh = false;
    for (const id of stale) {
      let run = liveRun(id);
      try { const r = await api('/api/runs/' + encodeURIComponent(id)); if (r && r.id === id) { run = r; fresh = true; } } catch (_) { /* keep the last one */ }
      LIVE.runs.set(id, { run, at: Date.now() });
    }
    LIVE.busy = false;
    // «جستجوهای من» shows the same runs in detail: redraw it with the fresh numbers
    if (fresh && PAGE.name === 'runs' && PAGE.update && !userIsTyping()) PAGE.update();
  }
  const queued = (App.state.queue || []).length;
  const rows = ids.map((id) => {
    const run = liveRun(id);
    const c = (run && run.criteria) || {};
    const total = run ? run.toVisit || 0 : 0;
    const done = run && run.stats ? run.stats.opened || 0 : 0;
    const reading = run && run.status === 'reading' && total;
    return h('div', { class: 'live-row' },
      h('div', { class: 'live-what' }, h('span', { class: 'src-tag ' + (SITE_FA[c.source] ? c.source : 'divar') }, SITE_FA[c.source] || SITE_FA.divar),
        h('b', null, run ? describeCriteria(c) : '…')),
      SENT.has('run:' + id) || SENT.has('stopall') ? h('div', { class: 'live-now' }, spinner(), (SENT.get('stopall') || SENT.get('run:' + id)).label)
        : run ? h('div', { class: 'live-now' }, run.message || '', run.activity ? [' — ', h('bdi', null, '«' + run.activity + '»')] : null) : null,
      reading ? h('div', { class: 'live-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done) },
        h('span', { style: 'width:' + Math.min(100, Math.round((done / total) * 100)) + '%' })) : null);
  });
  // one short line by default; a click opens the details of every site (kept in this browser).
  // A captcha / sign-in the bot waits for is never hidden: the bar opens by itself with a red message.
  const sites = new Set(ids.map((id) => { const r = liveRun(id); return (r && r.criteria && r.criteria.source) || 'divar'; }));
  const needs = ids.map(liveRun).find((r) => r && (r.status === 'blocked' || r.status === 'waiting-login'));
  const open = !!needs || LIVE.open;
  const summary = `ربات در حال جستجو · ${fa(sites.size)} سایت${queued ? ` · ${fa(queued)} جستجو در نوبت` : ''}`;
  const alertText = needs ? (needs.status === 'blocked' ? 'ربات منتظر شماست — سایت سؤال امنیتی (کپچا) پرسیده' : 'ربات منتظر شماست — ورود به سایت لازم است') : '';
  bar.classList.toggle('open', open);
  bar.classList.toggle('needs', !!needs);
  bar.replaceChildren(...[
    h('button', { class: 'live-head', type: 'button', 'aria-expanded': String(open), disabled: !!needs, onclick: () => { LIVE.open = !LIVE.open; prefs.set('radyab.liveOpen', LIVE.open); updateLiveBar(); } },
      h('span', { class: 'live-pulse', 'aria-hidden': 'true' }),
      h('span', { class: 'live-sum' }, needs ? alertText : summary),
      h('span', { class: 'live-chev', 'aria-hidden': 'true' }, '‹')),
    open ? h('div', { class: 'live-body' },
      h('div', { class: 'live-text' }, rows),
      h('a', { class: 'btn sm', href: ids.length > 1 ? '#/runs' : '#/run/' + encodeURIComponent(ids[0]) }, 'جزئیات')) : null].filter(Boolean));
  bar.hidden = false;
}

/** Opening a page again (or the app): no filters left from last time. Bot settings stay. */
function freshFilters() {
  FILTER_MEM.clear();
  BUDGET_MEM = {};
  BUDGET_TYPED = '';
  PRICE_TYPED = '';
  for (const k of Object.keys(MY_CAR)) delete MY_CAR[k];
  for (const k of Object.keys(BUDGET_OPEN)) delete BUDGET_OPEN[k];
  prefs.set('radyab.city', '');
  prefs.set('radyab.period', DEFAULT_PERIOD);
}
freshFilters();

function updateShell() {
  hidePcOnly();
  updateLiveBar();
  let newCount = 0; let due = 0;
  for (const a of App.ads.values()) {
    const f = adFlags(a);
    // only today's new ads (almost every ad stays «جدید» until reviewed, so that count meant nothing)
    if (f.isNewToday && !f.sold && inCity(a)) newCount++;
    if (f.callDue) due++;
  }
  const badge = (id, n, cls) => { for (const el of $$(`[data-badge="${id}"]`)) { el.textContent = n ? fa(n) : ''; el.className = `nav-badge${cls ? ` ${cls}` : ''}`; el.hidden = !n; } };
  badge('new', newCount);
  let dealCount = 0;
  // Same rule as the «پیشنهاد ویژه» page (city and period of this device), new ones only.
  for (const [token, d] of App.deals) { const a = App.ads.get(token); if (d.deal && a && !a.removed && stageOf(a) === 'new' && inCity(a) && inPeriod(a)) dealCount++; }
  badge('deals', dealCount, 'deal');
  badge('calls', due, 'red');
  const al = alerts();
  const bellN = $('#bellCount');
  // the online panel adds the user's own alerts from the server (alerts-page.js) to the reminders
  const bellTotal = al.length + (App.host && typeof Alerts !== 'undefined' ? Alerts.unread : 0);
  bellN.textContent = bellTotal ? fa(bellTotal) : '';
  bellN.hidden = !bellTotal;
  if (App.host && typeof alertsStart === 'function') alertsStart();
  for (const el of $$('[data-live]')) el.hidden = !App.state.busy;

  const acc = $('#account');
  if (App.host) {
    // Online panel: is the bot on the PC connected right now?
    acc.hidden = true; // on the online panel the bot status lives in the top bar only
    acc.classList.toggle('on', !!App.bot.online);
    acc.classList.add('host');
    $('.label', acc).textContent = App.offline ? 'اینترنت قطع است'
      : App.bot.online ? (App.state.busy ? 'ربات در حال جستجو' : 'ربات روشن است')
        : `ربات خاموش · ${App.bot.lastSeenAt ? agoFa(App.bot.lastSeenAt) : 'هنوز وصل نشده'}`;
    $('#todayCount').textContent = '';
    $('#logoutBtn').hidden = false;
    $('#pwBtn').hidden = !App.me;
    $('#logoutAllBtn').hidden = !App.me;
    const chip = $('#botChip');
    chip.hidden = false;
    const st = botState();
    chip.classList.toggle('on', st.k === 'on');
    chip.classList.toggle('warn', st.k === 'warn');
    $('.label', chip).textContent = st.short;
    chip.title = st.text;
    chip.setAttribute('aria-label', 'وضعیت ربات: ' + st.text);
    if (!botPop.hidden) drawBotPop();
    return;
  }
  acc.hidden = true; // the laptop panel too: the status lives in the top bar only
  { const chip = $('#botChip'); const st = botState(); chip.hidden = false; chip.classList.toggle('on', st.k === 'on'); chip.classList.toggle('warn', st.k === 'warn'); $('.label', chip).textContent = st.short; chip.title = st.text; chip.setAttribute('aria-label', 'وضعیت ربات: ' + st.text); if (!botPop.hidden) drawBotPop(); }
  acc.classList.toggle('on', !!App.state.loggedIn);
  $('.label', acc).textContent = App.offline ? 'ربات در دسترس نیست' : App.state.loggedIn ? 'به سایت آگهی‌ها وصل هستید' : 'ورود به سایت (اختیاری)';
  $('#todayCount').textContent = ''; // the count lives in the status popover
}

// the online panel has no bot of its own: no story there
function hidePcOnly() {
  for (const el of $$('[data-pc-only]')) el.hidden = !!App.host;
  // the users, the activity log and the error log live on the online panel; and an item the user may not open stays hidden
  for (const el of $$('[data-host-only]')) el.hidden = !App.host || el.dataset.denied === '1';
}
$('#account').addEventListener('click', () => { if (!App.host && !App.state.loggedIn) api('/api/login', { method: 'POST' }).catch(() => {}); });
$('#pwBtn').addEventListener('click', () => passwordDialog());
$('#logoutAllBtn').addEventListener('click', async () => {
  if (!window.confirm('از همهٔ دستگاه‌ها (به‌جز همین یکی) خارج شوید؟')) return;
  try { await api('/api/me/logout-all', { method: 'POST', body: {} }); toast('از همهٔ دستگاه‌ها خارج شدید.'); } catch (e) { toast(e.message, 'err'); }
});
$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/session', { method: 'DELETE' }).catch(() => {});
  showLogin();
});

// ---------- online panel: sign in (tab 1: SMS code, tab 2: user name + password; each is a whole way in by itself) ----------
let LOGIN_SHOWN = false;
function showLogin() {
  if (LOGIN_SHOWN) return;
  LOGIN_SHOWN = true;
  document.body.classList.add('signed-out');
  const card = h('div', { class: 'login-box' });
  document.body.append(h('div', { class: 'login-screen' }, h('div', { class: 'login-card' },
    h('div', { class: 'login-brand' }, h('img', { src: 'icons/icon48.png', alt: '', width: 44, height: 44 }), h('h1', null, 'ردیاب')), card)));
  const head = [h('h2', null, 'ورود به پنل'), h('p', { class: 'login-sub' }, 'پنل پیگیری لید و آگهی‌های خودرو')];

  const passForm = () => {
    const err = h('p', { class: 'form-error', role: 'alert' });
    const btn = h('button', { class: 'btn primary lg', type: 'submit' }, 'ورود');
    const form = h('form', { autocomplete: 'on' },
      h('label', { class: 'field' }, h('span', null, 'نام کاربری'), h('input', { name: 'user', autocomplete: 'username', dir: 'ltr', required: true })),
      h('label', { class: 'field' }, h('span', null, 'رمز'), h('input', { name: 'pass', type: 'password', autocomplete: 'current-password', dir: 'ltr', required: true })),
      err, btn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      btn.disabled = true;
      try {
        await api('/api/session', { method: 'POST', body: { user: form.elements.user.value.trim(), pass: form.elements.pass.value } });
        location.reload();
      } catch (ex) {
        err.textContent = ex.status === 403 ? 'درخواست توسط هاست مسدود شد.' : ex.status === 401 ? 'نام کاربری یا رمز درست نیست.' : ex.message;
        btn.disabled = false;
      }
    });
    return form;
  };

  const smsForm = () => {
    const err = h('p', { class: 'form-error', role: 'alert' });
    const msg = h('p', { class: 'muted' });
    const mobile = h('input', { name: 'mobile', type: 'tel', inputmode: 'tel', autocomplete: 'tel', dir: 'ltr', required: true, placeholder: '09xxxxxxxxx' });
    const code = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 4, dir: 'ltr', 'aria-label': 'کد ۴ رقمی', style: 'text-align:center;letter-spacing:.5em;font-size:1.4em' });
    const codeRow = h('label', { class: 'field', hidden: true }, h('span', null, 'کد ۴ رقمی'), code);
    const btn = h('button', { class: 'btn primary lg', type: 'submit' }, 'ارسال کد');
    const again = h('button', { class: 'btn ghost', type: 'button', hidden: true }, 'ارسال دوبارهٔ کد');
    let step = 1, left = 0, timer = null;
    const tick = () => { again.disabled = left > 0; again.textContent = left > 0 ? `ارسال دوباره (${faDigits(left)} ثانیه)` : 'ارسال دوبارهٔ کد'; if (left > 0) left--; else clearInterval(timer); };
    const run = () => { clearInterval(timer); tick(); timer = setInterval(tick, 1000); };
    const ask = async () => {
      const r = await api('/api/session/sms', { method: 'POST', body: { mobile: mobile.value.trim() } });
      step = 2; left = Number(r.resendIn) || 60;
      msg.textContent = r.message || 'اگر شماره ثبت شده باشد کد فرستاده می‌شود.';
      codeRow.hidden = false; again.hidden = false; btn.textContent = 'تأیید و ورود';
      run(); code.focus();
    };
    const form = h('form', { autocomplete: 'off' },
      h('label', { class: 'field' }, h('span', null, 'شمارهٔ موبایل'), mobile), msg, codeRow, err, btn, again);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      btn.disabled = true;
      try {
        if (step === 1) await ask();
        else { await api('/api/session/sms/verify', { method: 'POST', body: { mobile: mobile.value.trim(), code: code.value.trim() } }); location.reload(); return; }
      } catch (ex) {
        err.textContent = ex.message;
        if (ex.body && Number(ex.body.retryAfter) > 0 && step === 2) { left = Math.min(Number(ex.body.retryAfter), 3600); run(); }
        if (step === 2) { code.value = ''; code.focus(); }
      }
      btn.disabled = false;
    });
    again.addEventListener('click', async () => {
      err.textContent = '';
      again.disabled = true;
      try { await ask(); } catch (ex) { err.textContent = ex.message; const ra = ex.body && Number(ex.body.retryAfter); left = ra > 0 ? Math.min(ra, 3600) : 0; run(); }
    });
    return form;
  };

  const draw = (sms) => {
    if (!sms) { card.replaceChildren(...head, passForm()); card.querySelector('input').focus(); return; }
    const body = h('div');
    const tabs = h('div', { class: 'login-tabs', role: 'tablist' });
    const show = (which) => {
      body.replaceChildren(which === 'sms' ? smsForm() : passForm());
      for (const t of tabs.children) t.classList.toggle('on', t.dataset.tab === which);
      body.querySelector('input').focus();
    };
    for (const [k, label] of [['sms', 'با پیامک'], ['pass', 'نام کاربری و رمز']]) tabs.append(h('button', { class: 'login-tab', type: 'button', role: 'tab', 'data-tab': k, onclick: () => show(k) }, label));
    card.replaceChildren(...head, tabs, body);
    show('sms');
  };
  draw(false);
  // the SMS tab only when the server says SMS sign-in is on
  api('/api/session/methods').then((m) => { if (m && m.sms) draw(true); }).catch(() => {});
}

// ---------- bot status: one button in the top bar + a popover (same data as before, no new requests) ----------
const botBtn = $('#botChip');
const botPop = $('#botPop');
/** green = on, amber = needs a look (no internet, captcha / sign-in, update waiting), gray = off */
function botState() {
  if (!App.host) { // laptop panel: the bot is this computer; what matters is the connection to the ads site
    if (App.offline) return { k: 'warn', short: 'در دسترس نیست', text: 'ربات در دسترس نیست' };
    return App.state.loggedIn ? { k: 'on', short: App.state.busy ? 'در حال جستجو' : 'ربات روشن', text: 'به سایت آگهی‌ها وصل هستید' } : { k: 'warn', short: 'ورود به سایت', text: 'ورود به سایت (اختیاری)' };
  }
  const on = !!(App.bot && App.bot.online);
  const needs = liveIds().map(liveRun).find((r) => r && (r.status === 'blocked' || r.status === 'waiting-login'));
  if (App.offline) return { k: 'warn', short: 'بدون اینترنت', text: 'اینترنت قطع است' };
  if (!on) return { k: 'off', short: 'ربات خاموش', text: 'ربات خاموش است' };
  if (needs) return { k: 'warn', short: 'منتظر شما', text: needs.status === 'blocked' ? 'ربات منتظر شماست — سایت سؤال امنیتی (کپچا) پرسیده' : 'ربات منتظر شماست — ورود به سایت لازم است' };
  return App.state.busy ? { k: 'on', short: 'در حال جستجو', text: 'ربات در حال جستجو' } : { k: 'on', short: 'ربات روشن', text: 'ربات روشن است' };
}
function drawBotPop() {
  const st = botState();
  const u = App.state.update || null;
  const verFa = (v) => (!v || v === 'dev' ? 'نسخهٔ توسعه' : v.replace(/^\d+\.\d+\.\d+-/, '').replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/, '$1/$2/$3 ساعت $4:$5'));
  const verLabel = (l) => String(l).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
  const row = (k, v) => h('div', { class: 'bp-row' }, h('span', null, k), h('b', null, v));
  if (!App.host) {
    botPop.replaceChildren(...[h('h3', null, 'وضعیت ربات'), h('div', { class: 'bp-state ' + st.k }, h('span', { class: 'dot', 'aria-hidden': 'true' }), st.text),
      u && u.label ? row('نسخهٔ ربات', verLabel(u.label)) : null,
      App.offline ? null : row('امروز', `${fa(App.state.today || 0)} آگهی باز شد`),
      !App.offline && !App.state.loggedIn ? h('button', { class: 'btn sm', type: 'button', onclick: () => { api('/api/login', { method: 'POST' }).catch(() => {}); closeBotPop(); } }, 'ورود به سایت') : null,
      h('a', { class: 'link bp-link', href: '#/settings?tab=bot', onclick: () => closeBotPop() }, 'صفحهٔ ربات')].filter(Boolean));
    return;
  }
  const run = liveIds().map(liveRun).find(Boolean);
  const scan = run ? [run.message || '', run.activity ? ' — «' + run.activity + '»' : ''].join('') : '';
  botPop.replaceChildren(...[
    h('h3', null, 'وضعیت ربات'),
    h('div', { class: 'bp-state ' + st.k }, h('span', { class: 'dot', 'aria-hidden': 'true' }), st.text),
    row('آخرین ارتباط', App.bot && App.bot.lastSeenAt ? agoFa(App.bot.lastSeenAt) : 'هنوز وصل نشده'),
    u && u.label ? row('نسخهٔ ربات', verLabel(u.label)) : null,
    u ? row('نسخهٔ در حال اجرا', verFa(u.version)) : null,
    u && u.waiting ? row('آپدیت در انتظار', 'بعد از تمام شدن جستجو نصب می‌شود') : null,
    scan ? h('div', { class: 'bp-scan' }, scan) : null,
    h('a', { class: 'link bp-link', href: '#/settings?tab=bot', onclick: () => closeBotPop() }, 'صفحهٔ ربات')].filter(Boolean));
}
// ---------- user chip: the account menu in the top bar (same popover pattern as the bell and the bot) ----------
const userBtn = $('#userBtn');
const userPop = $('#userPop');
/** under its button on a desktop screen; the CSS makes it a bottom sheet on a phone */
function placePop(pop, btn) {
  if (innerWidth > 640) {
    const r = btn.getBoundingClientRect();
    pop.style.top = (r.bottom + 8) + 'px'; pop.style.right = 'auto';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
  } else { pop.style.top = pop.style.left = pop.style.right = ''; }
}
function closeUserPop() { userPop.hidden = true; userBtn.setAttribute('aria-expanded', 'false'); }
function closeBotPop() { botPop.hidden = true; botBtn.setAttribute('aria-expanded', 'false'); }
userBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = userPop.hidden;
  if (open) {
    closeBotPop(); bellPop.hidden = true; bellBtn.setAttribute('aria-expanded', 'false');
    $('#umName').textContent = $('#whoName').textContent; $('#umRole').textContent = $('#whoami').textContent; $('#umAvatar').textContent = $('#whoAvatar').textContent;
    const fa2 = (v) => (v ? faDigits(v) : '—');
    $('#umVer').replaceChildren(h('span', null, 'نسخهٔ پنل ', h('bdi', null, fa2(window.NojaLabels && NojaLabels.panel))),
      h('span', null, 'نسخهٔ ربات ', h('bdi', null, fa2(App.state.update && App.state.update.label))));
  }
  userPop.hidden = !open;
  userBtn.setAttribute('aria-expanded', String(open));
  if (open) { placePop(userPop, userBtn); const first = $('.um-item:not([hidden])', userPop); if (first && e.detail === 0) first.focus(); }
});
userPop.addEventListener('click', (e) => { if (e.target.closest('.um-item')) closeUserPop(); });
userPop.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = Array.from(userPop.querySelectorAll('.um-item:not([hidden])')); const i = items.indexOf(document.activeElement);
  e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
});
document.addEventListener('click', (e) => { if (!userPop.hidden && !userPop.contains(e.target)) closeUserPop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !userPop.hidden) { closeUserPop(); userBtn.focus(); } });
botBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = botPop.hidden;
  if (open) { drawBotPop(); closeUserPop(); bellPop.hidden = true; bellBtn.setAttribute('aria-expanded', 'false'); }
  botPop.hidden = !open;
  botBtn.setAttribute('aria-expanded', String(open));
  if (open) placePop(botPop, botBtn);
});
document.addEventListener('click', (e) => { if (!botPop.hidden && !botPop.contains(e.target)) closeBotPop(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !botPop.hidden) { closeBotPop(); botBtn.focus(); } });

const bellBtn = $('#bellBtn');
const bellPop = $('#bellPop');
function drawBellPop() {
  const al = alerts();
  const ic = { call: 'phone', visit: 'calendar', sold: 'alert', drop: 'trend' };
  const mineRows = App.host && typeof alertsBellItems === 'function' ? alertsBellItems(drawBellPop) : [];
  bellPop.replaceChildren(h('h3', null, 'اعلان‌ها'),
    ...(App.host ? [h('div', { class: 'bell-tools' },
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { await alertsRead('all'); drawBellPop(); } }, 'همه خوانده شد'),
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { await alertsDelete('read'); drawBellPop(); } }, 'پاک کردن خوانده‌ها'))] : []),
    ...mineRows,
    ...(al.length ? al.slice(0, 20).map((x) => h('a', { class: `alert-item k-${x.kind}`, href: `#/ads?open=${x.token}` },
      icon(ic[x.kind]), h('div', null, h('b', null, x.text), h('small', null, x.sub))))
      : (mineRows.length ? [] : [h('p', { class: 'muted', style: 'margin:8px 12px' }, 'اعلانی نیست.')])));
  if (App.host) bellPop.append(h('a', { class: 'link bell-all', href: '#/alerts' }, 'همهٔ اعلان‌ها'), h('a', { class: 'link bell-all', href: '#/settings?tab=alerts' }, 'تنظیم اعلان‌های من'));
}
bellBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = bellPop.hidden;
  if (open) {
    closeBotPop(); closeUserPop();
    drawBellPop();
    // the user's own alerts come from the server: fetch the newest and draw again if it is still open
    if (App.host && typeof alertsRefresh === 'function') alertsRefresh().then(() => { if (!bellPop.hidden) drawBellPop(); });
  }
  bellPop.hidden = !open;
  bellBtn.setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (e) => { if (!bellPop.hidden && !bellPop.contains(e.target)) { bellPop.hidden = true; bellBtn.setAttribute('aria-expanded', 'false'); } });

// ---------- menu: collapsible groups (the folded ones are remembered on this device) ----------
const NAV_FOLD = 'radyab.navOpen'; // the groups the user opened (default: all closed; the group of the open page opens by itself)
const navFolded = () => { try { return new Set(JSON.parse(localStorage.getItem(NAV_FOLD) || '[]')); } catch (_) { return new Set(); } };
{
  const opened = navFolded();
  for (const g of $$('.nav-group')) { g.classList.toggle('closed', !opened.has(g.dataset.group)); $('.nav-group-h', g).setAttribute('aria-expanded', String(opened.has(g.dataset.group))); }
}
for (const hd of $$('.nav-group-h')) {
  hd.addEventListener('click', () => {
    const g = hd.parentElement;
    const closed = g.classList.toggle('closed');
    hd.setAttribute('aria-expanded', String(!closed));
    const folded = navFolded();
    if (closed) folded.delete(g.dataset.group); else folded.add(g.dataset.group);
    try { localStorage.setItem(NAV_FOLD, JSON.stringify([...folded])); } catch (_) { /* private mode */ }
  });
}

// Mobile: «بیشتر» opens the side menu as a sheet.
const side = $('#side');
function toggleSide(open) { side.classList.toggle('open', open); $('#sideScrim').hidden = !open; }
$('#moreBtn').addEventListener('click', () => toggleSide(true));
$('#menuBtn').addEventListener('click', () => toggleSide(true));
$('#sideScrim').addEventListener('click', () => toggleSide(false));
$('#sideClose').addEventListener('click', () => toggleSide(false));

// ---------- router ----------
function parseRoute() {
  const hash = location.hash || '#/';
  const [path, query] = hash.slice(1).split('?');
  const params = new URLSearchParams(query || '');
  const m = path.match(/^\/run\/([A-Za-z0-9_-]+)/);
  if (m) return { name: 'run', id: m[1], params };
  if (path === '/alerts') return { name: 'alerts', params }; // all my alerts
  const mc = path.match(/^\/cases\/(C[a-f0-9]{14})$/); // the case page
  if (mc) { params.set('ws', mc[1]); return { name: 'cases', params }; }
  const name = { '/': 'dash', '': 'dash', '/ads': 'ads', '/search': 'search', '/runs': 'runs', '/backup': 'backup', '/settings': 'settings', '/story': 'story', '/errors': 'errors', '/users': 'users', '/visits': 'visits', '/contracts': 'contracts', '/contacts': 'contacts', '/sms-log': 'smsLog', '/my-account': 'myAccount', '/receivables': 'receivables', '/ledger': 'ledger', '/experts-acc': 'expertsAcc', '/finance-report': 'financeReport', '/activity': 'activity', '/market': 'market', '/deals': 'deals', '/prices': 'prices', '/budget': 'search', '/leads': 'leads', '/cases': 'cases' }[path] || 'dash';
  return { name, params };
}

function markNav(route) {
  const tab = route.params.get('tab');
  const key = route.name === 'ads' && route.params.get('view') === 'calls' ? 'calls' : route.name === 'run' ? 'runs'
    : route.name === 'leads' && tab === 'report' ? 'report'
      : route.name === 'settings' && tab === 'backup' ? 'backup' : route.name === 'settings' && tab === 'alerts' && App.host ? 'myAlerts' : route.name;
  for (const a of $$('[data-nav]')) a.setAttribute('aria-current', a.dataset.nav === key ? 'page' : 'false');
  // the group of the open page is never folded
  for (const g of $$('.nav-group')) if ($('[aria-current="page"]', g)) { g.classList.remove('closed'); $('.nav-group-h', g).setAttribute('aria-expanded', 'true'); }
}

function render() {
  const route = parseRoute();
  closeOverlay();
  unmountBrowser();
  stopRunView();
  refreshModelStrip = null;
  toggleSide(false);
  bellPop.hidden = true;
  closeBotPop(); closeUserPop();
  markNav(route);
  const view = $('#view');
  if (PAGE.name && PAGE.name !== route.name) freshFilters(); // another page: its filters start empty
  PAGE = { name: route.name, route, update: null };
  // a page the user may not open says so; an operator (who may only add leads) gets the plain form
  // «اعلان‌های من» is for every signed-in user of the online panel, whatever else he may open in the settings
  const myAlerts = route.name === 'settings' && App.host && route.params.get('tab') === 'alerts';
  if (!myAlerts && !pageAllowed(route.name)) {
    const home = homeRoute();
    if (route.name === 'dash' && home && home !== '#/') { location.replace(home); return; }
    setTitle('مجوز ندارید'); renderNoAccess(view); return;
  }
  if (route.name === 'leads' && App.perms && !can('leads.view') && can('leads.add')) { setTitle('ثبت لید'); renderLeadAdd(view); return; }
  // the pages that analyse the archive (market, price finder) ask the online panel for it (scope=old)
  if (route.name === 'market' || route.name === 'prices') { App.wantArchive = true; App.ensureArchive(); }
  switch (route.name) {
    case 'ads':
      setTitle(route.params.get('view') === 'calls' ? 'تماس‌های امروز' : 'آگهی‌ها');
      renderAds(view, route.params);
      PAGE.update = () => refreshAdsPage(route.params);
      break;
    case 'prices': setTitle('قیمت‌یاب'); renderPrices(view, route.params); PAGE.update = () => renderPrices(view, parseRoute().params); break;
    case 'deals':
      setTitle('پیشنهاد ویژه');
      renderDeals(view, route.params);
      PAGE.update = () => { if (refreshModelStrip) refreshModelStrip(); refreshBrowser(); };
      break;
    case 'search': setTitle('جستجوی ماشین'); renderBudget(view, route.params); PAGE.update = () => renderBudget(view, parseRoute().params); break;
    case 'runs': setTitle('جستجوها و وضعیت ربات'); renderRuns(view); PAGE.update = () => renderRuns(view); break;
    case 'run': setTitle('جستجو'); renderRun(view, route.id); break;
    // «پشتیبان» is a part of «تنظیمات» now (old links still work)
    case 'backup': setTitle('آپدیت و پشتیبان'); renderSettings(view, new URLSearchParams('tab=backup')); break;
    case 'settings':
      // the story has a page of its own now (old links still work)
      if (route.params.get('tab') === 'story') { location.replace('#/story'); return; }
      setTitle('تنظیمات'); renderSettings(view, route.params); break;
    case 'story': setTitle('استوری روزانه'); renderStory(view); break;
    case 'errors': setTitle('لاگ خطا'); renderErrors(view); break;
    case 'alerts': setTitle('اعلان‌ها'); renderAlertsPage(view); break;
    case 'users': setTitle('کاربران و نقش‌ها'); renderUsers(view); break;
    case 'receivables': setTitle('معاملات و طلب‌ها'); renderReceivables(view); break;
    case 'ledger': setTitle('دفتر هزینه'); renderLedger(view, route.params); break;
    case 'expertsAcc': setTitle('حساب کارشناس‌ها'); renderExpertsAcc(view, route.params); break;
    case 'financeReport': setTitle('گزارش ماهانه'); renderFinanceReport(view, route.params); break;
    case 'contracts': setTitle('قراردادها'); renderContracts(view); break;
    case 'contacts': setTitle('بانک مخاطبین'); renderContacts(view, route.params); break;
    case 'myAccount': setTitle('حساب من'); renderMyAccount(view, route.params); break;
    case 'visits': setTitle('بازدیدها'); renderVisits(view); PAGE.update = () => { if (typeof vsDraw === 'function') vsDraw(); }; break;
    case 'activity': setTitle('لاگ فعالیت'); renderActivity(view); break;
    case 'leads': setTitle('پیگیری لید'); renderLeads(view, route.params); break;
    case 'cases': setTitle('پرونده‌های فعال'); renderCases(view, route.params); break;
    case 'smsLog': setTitle('پیامک'); renderSmsLog(view); break;
    case 'market': setTitle('تحلیل بازار'); renderMarket(view, route.params); PAGE.update = () => renderMarket(view, parseRoute().params); break;
    default:
      setTitle('پیشخوان');
      {
        // the online panel: the work of the day (dash-cards.js); the PC panel has no leads, so it keeps the ad follow-up
        const draw = () => { if (App.host && App.perms) mountDashboard(view); else renderDashboard(view); };
        draw();
        PAGE.update = draw;
      }
  }
  window.scrollTo(0, 0);
}

/** Update the ads page in place (tab counts + list) without losing scroll or open drawer. */
function refreshAdsPage(params) {
  const tabs = $('.stage-tabs');
  if (tabs) {
    // the same search as on the first draw (all runs of it: pages.js searchKeysOf)
    const sKeys = searchKeysOf(params.get('search') || '');
    const ads = allAds().filter((a) => (!sKeys || a.searches.some((k) => sKeys.has(k))) && inPeriod(a) && inCity(a));
    $$('button', tabs).forEach((b, i) => { $('small', b).textContent = fa(ads.filter((a) => adTabMatch(adFlags(a), AD_TABS[i][0])).length); });
    $$('.stage-tabs + .quick button').forEach((b, i) => { $('small', b).textContent = fa(ads.filter((a) => adTabMatch(adFlags(a), null, Object.keys(AD_VIEWS)[i])).length); });
  }
  if (refreshModelStrip) refreshModelStrip();
  refreshBrowser();
}

function userIsTyping() {
  const el = document.activeElement;
  return el && /INPUT|TEXTAREA|SELECT/.test(el.tagName) && el.type !== 'checkbox' && el.type !== 'button';
}

let lastTouch = Date.now(); // the user's last pointer / key / wheel; the dashboard and the runs page do not redraw under a hand
for (const ev of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, () => { lastTouch = Date.now(); }, { passive: true, capture: true });

App.onChange((what) => {
  updateShell();
  if (!PAGE.update) return;
  if (what === 'archive-progress') return; // the loading card updates itself
  // Ad lists keep their own filters and scroll: they follow new ads at once.
  if (what === 'ads' && (PAGE.name === 'ads' || PAGE.name === 'deals')) { if (!userIsTyping()) PAGE.update(); return; }
  if (overlay || userIsTyping()) return; // do not yank the page while the user works
  // Pages with forms and charts (search, price finder, market) are not redrawn on every change of
  // the ads (a colleague's note, a new ad): they would jump and lose what was chosen. The market
  // and the price finder redraw once when the archive they asked for arrives.
  if (what === 'ads' && ['search', 'prices', 'market'].includes(PAGE.name)) return;
  if ((what === 'archive' || what === 'archive-error') && !['prices', 'market'].includes(PAGE.name)) return;
  // The bot's state (every 15 s) only matters to the pages that show the bot's work; the live
  // bar shows it everywhere else. Redrawing forms on it reset what was being chosen.
  if (what === 'state' && !['runs', 'dash'].includes(PAGE.name)) return;
  // something was sent to the bot, or has happened: the runs page shows it now
  if (what === 'sent') { if (PAGE.name === 'runs') PAGE.update(); if (PAGE.name === 'run' && RUN && RUN.run) renderRunStatus(); updateLiveBar(); return; }
  if (PAGE.name === 'dash' && Date.now() - lastTouch < 20000) return;
  if (PAGE.name === 'runs' && Date.now() - lastTouch < 2000) return;
  const y = window.scrollY; // keep the place on the page
  PAGE.update();
  window.scrollTo(0, y);
});
window.addEventListener('hashchange', render);

(async () => {
  // who is signed in (the online panel): the menu and the pages follow his permissions; a temporary password is changed first
  if (!(await loadMe())) return;
  await Promise.all([App.refreshState(), App.refreshAds(true), loadCatalog()]);
  applyPerms(); // (again: whether this is the online panel is known now)
  render();
  // Polling: nothing while the tab is hidden (one refresh the moment it is shown again), and every 60 s
  // instead of 15 s when nobody has touched the page for 2 minutes.
  // While the bot works or something sent is on its way, its state is asked every 3 s.
  App.idle = () => Date.now() - lastTouch > 120000;
  let stateAt = Date.now();
  let adsAt = Date.now();
  let asking = false;
  setInterval(async () => {
    if (document.hidden || asking) return;
    const busy = SENT.size || liveIds().length || (App.queue || []).length;
    const gap = App.idle() ? 60000 : 15000;
    if (Date.now() - adsAt >= gap) { adsAt = Date.now(); App.refreshAds(); }
    if (Date.now() - stateAt < (busy && !App.idle() ? 3000 : gap)) return;
    stateAt = Date.now();
    asking = true;
    try { await App.refreshState(); checkSent(false); } finally { asking = false; }
  }, 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { App.refreshState(); App.refreshAds(); } });
  setInterval(() => { if (!document.hidden) updateShell(); }, 60000); // due-call times move on even without new data
  setInterval(() => { if (!document.hidden && liveIds().length) updateLiveBar(); }, 3000); // the ad being read changes often
})();
