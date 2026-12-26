'use strict';
/* =========================================================
   Pages: dashboard, ads (follow-up), search, runs, live run, backup
   ========================================================= */

/** A long list in pages: `size` rows and «نمایش بیشتر»; the count shown is remembered by `key` across redraws. */
const PAGED = {};
function pagedList(cls, items, render, size, key) {
  const box = h('div');
  const draw = () => {
    const n = Math.max(size, PAGED[key] || size);
    box.replaceChildren(h('ul', { class: cls }, items.slice(0, n).map(render)),
      items.length > n ? h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { PAGED[key] = n + size; draw(); } }, `نمایش بیشتر (${fa(items.length - n)})`) : document.createDocumentFragment());
  };
  draw();
  return box;
}

function pageHead(title, sub, actions) {
  // The page title is already in the top bar; here only the description and actions.
  void title;
  return h('div', { class: 'page-head' },
    h('div', null, sub ? h('p', { class: 'muted' }, sub) : null),
    actions ? h('div', { class: 'page-actions' }, actions) : null);
}

function allAds() { return Array.from(App.ads.values()); }

/** Start a search again (only new ads will be opened). */
async function rerunSearch(criteria) {
  try {
    await startScan({ ...criteria, recheckAll: false, auto: false });
  } catch (e) {
    if (e.body && e.body.id) location.hash = `#/run/${e.body.id}`;
    else toast(e.message, 'err');
  }
}

// =========================================================
// Dashboard
// =========================================================
// ---------- daily price check (all saved searches, once a day) ----------
/**
 * Dashboard card: when the prices were last checked, what came of it, the daily switch, and
 * «بررسی همین حالا». The bot picks the searches itself (one per group of ads, see daily.js).
 */
function dailyCheckCard(ads) {
  const dc = App.dailyCheck;
  if (!dc) return null;
  const a = { on: false, hour: 6, ...(dc.auto || {}) };
  const last = (dc.criteria && dc.criteria.dailyCheck) || {};
  const today = last.day === new Date().toLocaleDateString('en-CA');
  // searches of the check still waiting or running
  const left = (App.state.queue || []).filter((q) => q.criteria && q.criteria.daily).length
    + (App.state.busyAll || []).filter((id) => { const r = liveRun(id); return r && r.criteria && r.criteria.daily; }).length;
  const drops = last.at ? ads.filter((x) => x.f.priceDrop && x.f.priceDrop.t >= last.at && !x.f.sold).length : 0;
  const timeFa = (t) => new Date(t).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  const dropText = drops ? h('a', { href: '#/ads?view=drops' }, `${fa(drops)} آگهی ارزان‌تر شد`) : 'قیمتی کم نشد';

  let title; let sub;
  if (today && left) {
    title = 'در حال بررسی قیمت‌ها';
    sub = [`${fa(left)} جستجو مانده · تا حالا `, drops ? dropText : 'قیمتی کم نشده'];
  } else if (today) {
    title = `قیمت‌ها امروز ${timeFa(last.at)} بررسی شد`;
    sub = [`${fa((last.keys || []).length)} جستجو`, last.merged ? ` (${fa(last.merged)} جستجوی تکراری کنار گذاشته شد)` : '', ' · ', dropText];
  } else if (a.on) {
    title = 'قیمت‌ها امروز هنوز بررسی نشده';
    sub = `از ${hourFa(a.hour)} خودش بررسی می‌کند (اگر ربات روشن باشد).`;
  } else {
    title = 'قیمت‌ها امروز هنوز بررسی نشده';
    sub = 'ربات جستجوهای ذخیره‌شده را دوباره مرور می‌کند و فقط آگهی‌های تازه و آگهی‌هایی که قیمتشان عوض شده را باز می‌کند.';
  }

  const save = async (body) => {
    try {
      const r = await api('/api/search-auto', { method: 'POST', body: { key: dc.key, full: false, ...body } });
      dc.auto = r.auto;
      toast(r.auto.on ? `از این به بعد هر روز از ${hourFa(r.auto.hour)} قیمت‌ها بررسی می‌شود.` : 'بررسی قیمت روزانه خاموش شد.');
      box.replaceWith(dailyCheckCard(ads));
    } catch (e) { toast(e.message, 'err'); }
  };
  const on = h('input', { type: 'checkbox', checked: a.on, onchange: () => save({ on: on.checked, hour: Number(hour.value) }) });
  const hour = h('select', { 'aria-label': 'ساعت بررسی روزانه', disabled: !a.on, onchange: () => save({ on: true, hour: Number(hour.value) }) },
    Array.from({ length: 18 }, (_, i) => i + 6).map((hr) => h('option', { value: hr, selected: hr === a.hour }, hourFa(hr))));
  const now = h('button', { class: `btn${today ? '' : ' primary'}`, type: 'button', disabled: !!left, onclick: async () => {
    now.disabled = true;
    try {
      const r = await api('/api/daily-check', { method: 'POST', body: {} });
      toast(r.later ? 'ربات در اولین فرصت بررسی را شروع می‌کند.' : r.queued ? `${fa(r.queued)} جستجو در نوبت بررسی قرار گرفت.` : 'جستجویی برای بررسی نبود.');
    } catch (e) { toast(e.message, 'err'); now.disabled = false; }
  } }, icon('refresh', 'sm'), 'بررسی همین حالا');

  const box = h('div', { class: `card bot-card daily-card${today && !left ? ' done' : ''}` },
    h('span', { class: `state-icon${left ? ' pulse' : ''}` }, icon('trend')),
    h('div', { class: 'grow' },
      h('b', null, title),
      h('div', { class: 'muted' }, sub),
      h('div', { class: 'daily-opts' },
        h('label', { class: 'check' }, on, 'هر روز خودکار'),
        h('label', { class: 'field-inline' }, 'از', hour))),
    now);
  return box;
}

function renderDashboard(view) {  const ads = allAds().filter((a) => inCity(a)).map((a) => ({ a, f: adFlags(a) }));
  const live = ads.filter((x) => !x.f.sold);
  const newToday = ads.filter((x) => x.f.isNewToday).length;
  const unreviewed = live.filter((x) => x.f.stage === 'new').length;
  const calls = live.filter((x) => x.f.callToday && !['bought', 'rejected'].includes(x.f.stage))
    .sort((x, y) => x.a.crm.nextCallAt - y.a.crm.nextCallAt);
  const due = calls.filter((x) => x.f.callDue).length;
  const visits = ads.filter((x) => x.f.stage === 'visit' && x.a.crm && x.a.crm.visitAt).sort((x, y) => x.a.crm.visitAt - y.a.crm.visitAt);
  const visitsSoon = visits.filter((x) => dayDiff(x.a.crm.visitAt) <= 1);
  const overdueVisits = visits.filter((x) => x.f.visitOverdue).length;
  const drops = ads.filter((x) => x.f.priceDrop && !x.f.sold && x.f.stage !== 'rejected').sort((x, y) => y.f.priceDrop.t - x.f.priceDrop.t);
  const tracking = ads.filter((x) => App.meta.activeStages.includes(x.f.stage));
  const soldTracked = ads.filter((x) => x.f.sold && App.meta.activeStages.includes(x.f.stage));

  if (!ads.length) {
    view.replaceChildren(h('div', { class: 'page' },
      pageHead('پیشخوان', 'هنوز آگهی‌ای جمع نشده است.'),
      h('div', { class: 'empty big' }, icon('car', 'xl'), h('b', null, 'اولین جستجو را شروع کنید'),
        h('p', null, 'بگویید دنبال چه ماشینی هستید؛ ربات آگهی‌ها را از سایت جمع می‌کند و اینجا برای پیگیری آماده می‌شوند.'),
        h('a', { class: 'btn primary lg', href: '#/search' }, icon('search'), 'جستجوی جدید'))));
    return;
  }

  const kpi = (label, value, sub, href, cls, ic) => h('a', { class: `kpi${cls ? ` ${cls}` : ''}`, href },
    h('div', { class: 'kpi-top' }, h('span', null, label), icon(ic, 'sm')),
    h('div', { class: 'kpi-v num' }, fa(value)),
    h('div', { class: 'kpi-s' }, sub));

  const last = App.searches[0];
  const busy = App.state.busy;
  const botCard = h('div', { class: `card bot-card${busy ? ' busy' : ''}` },
    h('span', { class: `state-icon${busy ? ' pulse' : ''}` }, icon(busy ? 'car' : 'search')),
    h('div', { class: 'grow' },
      h('b', null, busy ? 'ربات در حال کار است' : 'آگهی‌های جدید را بگیرید'),
      h('div', { class: 'muted' }, busy ? 'نتایج همین حالا در حال اضافه شدن است.'
        : last ? `آخرین بررسی «${describeCriteria(last.criteria)}» ${last.lastRunAt ? agoFa(last.lastRunAt) : ''}. فقط آگهی‌های تازه باز می‌شوند.` : '')),
    busy ? h('a', { class: 'btn primary', href: `#/run/${busy}` }, 'دیدن پیشرفت')
      : last && last.criteria ? h('button', { class: 'btn primary', type: 'button', onclick: () => rerunSearch(last.criteria) }, icon('refresh', 'sm'), 'بررسی آگهی‌های جدید')
        : h('a', { class: 'btn primary', href: '#/search' }, 'جستجوی جدید'));

  const quickCall = (x) => {
    const p = x.a.post;
    const c = x.a.crm || {};
    const tel = c.phone ? `tel:${P.toEnDigits(c.phone).replace(/[^\d+]/g, '')}` : null;
    return h('li', { class: `item${x.f.callDue ? ' due' : ''}` },
      h('a', { class: 'item-main', href: `#/ads?open=${p.token}` },
        h('b', null, p.title),
        h('small', null, [x.f.callDue ? h('span', { class: 'bad' }, 'وقتش رسیده') : whenFa(c.nextCallAt),
          p.price ? ` · ${formatPrice(p.price)}` : '', x.f.missed ? ` · ${fa(x.f.missed)} بار جواب نداد` : ''])),
      h('div', { class: 'item-actions' },
        tel ? h('a', { class: 'btn sm icon-only', href: tel, 'aria-label': 'زنگ بزن', title: 'زنگ بزن' }, icon('phone', 'sm')) : null,
        h('button', { class: 'btn sm good', type: 'button', onclick: () => App.crm(p.token, { action: 'call', result: 'answered' }) }, 'جواب داد'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => App.crm(p.token, { action: 'call', result: 'no-answer' }).then(() => toast('تماس بعدی خودکار زمان‌بندی شد.')) }, 'جواب نداد')));
  };
  const visitItem = (x) => {
    const p = x.a.post;
    return h('li', { class: `item${x.f.visitOverdue ? ' due' : ''}` },
      h('a', { class: 'item-main', href: `#/ads?open=${p.token}` },
        h('b', null, p.title),
        h('small', null, x.f.visitOverdue ? h('span', { class: 'bad' }, `گذشته (${whenFa(x.a.crm.visitAt)}) — نتیجه را ثبت کنید`) : whenFa(x.a.crm.visitAt),
          p.subtitle ? ` · ${p.subtitle}` : '')),
      h('div', { class: 'item-actions' }, p.price ? h('span', { class: 'num muted' }, formatPrice(p.price)) : null));
  };
  const dropItem = (x) => {
    const p = x.a.post;
    return h('li', { class: 'item' },
      h('a', { class: 'item-main', href: `#/ads?open=${p.token}` }, h('b', null, p.title),
        h('small', null, `${formatPrice(x.f.priceDrop.from)} ← ${formatPrice(x.f.priceDrop.to)} · ${agoFa(x.f.priceDrop.t)}`)),
      h('div', { class: 'item-actions' }, h('span', { class: 'delta low' }, `${formatPrice(x.f.priceDrop.from - x.f.priceDrop.to)} ارزان‌تر`)));
  };
  const deals = ads.filter((x) => { const d = App.deals.get(x.a.token); return d && d.deal && !x.f.sold && x.f.stage !== 'rejected'; })
    .sort((x, y) => App.deals.get(y.a.token).score - App.deals.get(x.a.token).score);
  const dealItem = (x) => {
    const p = x.a.post;
    const d = App.deals.get(p.token);
    return h('li', { class: 'item' },
      h('a', { class: 'item-main', href: `#/deals?open=${p.token}` }, h('b', null, p.title),
        h('small', null, `${formatPrice(p.price)} · معمولاً ${formatPrice(d.expected)}${p.mileage != null ? ` · ${fa(p.mileage)} کیلومتر` : ''}`)),
      h('div', { class: 'item-actions' }, dealBadge(d, false), h('span', { class: 'delta low' }, `${fa(Math.round(d.discount * 100))}٪ ارزان‌تر`)));
  };
  const listCard = (title, ic, items, renderItem, emptyText, href) => h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', null, icon(ic, 'sm'), title, items.length ? h('span', { class: 'count-pill' }, fa(items.length)) : null),
      href ? h('a', { class: 'link', href }, 'همه') : null),
    items.length ? h('ul', { class: 'items' }, items.slice(0, 8).map(renderItem)) : h('p', { class: 'muted empty-line' }, emptyText));

  // Funnel
  const order = ['new', 'shortlist', 'calling', 'waiting', 'talking', 'visit', 'visited', 'bought'];
  const counts = Object.fromEntries(order.map((s) => [s, live.filter((x) => x.f.stage === s).length]));
  const maxC = Math.max(1, ...Object.values(counts));
  const rejected = ads.filter((x) => x.f.stage === 'rejected');
  const reasons = {};
  for (const x of rejected) { const r = ((x.a.crm && x.a.crm.rejectReason) || 'نامشخص').split(' — ')[0]; reasons[r] = (reasons[r] || 0) + 1; }
  const funnel = h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', null, icon('funnel', 'sm'), 'قیف پیگیری')),
    h('div', { class: 'funnel' }, order.map((s) => h('a', { class: 'f-row', href: `#/ads?stage=${s}` },
      h('span', { class: 'f-label' }, stageLabel(s)),
      h('span', { class: 'f-bar' }, h('span', { class: `f-fill s-${s}`, style: `width:${Math.max(counts[s] ? 4 : 0, (counts[s] / maxC) * 100)}%` })),
      h('span', { class: 'f-n num' }, fa(counts[s]))))),
    rejected.length ? h('div', { class: 'reasons' }, h('span', { class: 'muted' }, `${fa(rejected.length)} آگهی حذف شده: `),
      Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([r, n]) => h('span', { class: 'reason' }, `${r} ${fa(n)}`))) : null);

  view.replaceChildren(h('div', { class: 'page' },
    pageHead('پیشخوان', faLongDate()),
    botCard,
    todayBySiteLine(),
    dailyCheckCard(ads),
    h('div', { class: 'kpis' },
      kpi('آگهی جدید امروز', newToday, `${fa(unreviewed)} آگهی هنوز بررسی نشده`, '#/ads?stage=new', newToday ? 'blue' : '', 'plus'),
      kpi('تماس‌های امروز', calls.length, due ? `${fa(due)} مورد وقتش رسیده` : 'همه سر وقت', '#/ads?view=calls', due ? 'red' : '', 'phone'),
      kpi('قرار بازدید', visitsSoon.length, overdueVisits ? `${fa(overdueVisits)} نتیجه ثبت نشده` : 'امروز و فردا', '#/ads?stage=visit', overdueVisits ? 'red' : '', 'calendar'),
      kpi('کاهش قیمت', drops.length, 'در ۷ روز گذشته', '#/ads?view=drops', drops.length ? 'green' : '', 'trend'),
      kpi('در حال پیگیری', tracking.length, soldTracked.length ? `${fa(soldTracked.length)} تا از سایت حذف شد` : 'فهرست کوتاه تا بازدید', '#/ads?stage=active', '', 'star')),
    h('div', { class: 'dash-grid' },
      listCard('پیشنهادهای ویژه', 'flame', deals, dealItem, 'فعلاً آگهی‌ای خیلی زیر قیمت معمول نیست. با آگهی‌های بیشتر دقیق‌تر می‌شود.', '#/deals'),
      listCard('تماس‌های امروز', 'phone', calls, quickCall, 'برای امروز تماسی برنامه‌ریزی نشده.', '#/ads?view=calls'),
      listCard('قرارهای بازدید', 'calendar', visits, visitItem, 'قرار بازدیدی ندارید.', '#/ads?stage=visit'),
      listCard('کاهش قیمت‌ها', 'trend', drops, dropItem, 'در این هفته قیمتی کم نشده.', '#/ads?view=drops'),
      funnel)));
}

// =========================================================
// Ads (follow-up)
// =========================================================
const AD_TABS = [
  ['active', 'همه (فعال)'], ['new', 'جدید'], ['shortlist', 'فهرست کوتاه'], ['calling', 'در حال تماس'], ['waiting', 'منتظر تماس'],
  ['talking', 'صحبت شد'], ['visit', 'قرار بازدید'], ['visited', 'بازدید شد'], ['bought', 'خریدم'], ['rejected', 'حذف‌شده‌ها'], ['sold', 'فروخته‌شده'],
];
const AD_VIEWS = { calls: 'تماس‌های امروز', drops: 'کاهش قیمت', archive: 'آگهی‌های قدیمی و حذف‌شده' };

// An ad not seen for days is out of the lists unless you follow it up (or bought / rejected it); it
// shows in «بایگانی» once it is removed from the site or unseen for long (deals.js lifeOf).
function adTabMatch(f, tab, viewName) {
  const L = f.life;
  if (viewName === 'archive') return !!L && L.status === 'archived' && !L.tracked && f.stage !== 'rejected';
  if (!viewName && tab === 'sold') return !!f.sold && f.stage !== 'rejected'; // removed from the site: kept for history, out of the live price
  const shown = !L || L.status === 'active' || L.tracked || ['rejected', 'bought'].includes(f.stage);
  if (viewName === 'calls') return f.callToday && !['bought', 'rejected'].includes(f.stage);
  if (viewName === 'drops') return !!f.priceDrop && f.stage !== 'rejected' && shown;
  if (tab === 'active') return f.stage !== 'rejected' && shown;
  return f.stage === tab && shown;
}

/** «بایگانی / حذف‌شده از سایت»: last price, publish date, removal (or last seen) date, days on the market. */
function archiveTable(box, getAds) {
  let limit = 200;
  let kind = 'all'; // all | aged | removed
  const day = (t) => (t ? new Date(t).toLocaleDateString('fa-IR', { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
  const draw = () => {
    const rows = getAds().filter((a) => kind === 'all' || (kind === 'removed' ? !!a.removed : !a.removed)).map((a) => {
      const p = a.post;
      const end = a.removed || NojaDeals.seenAtOf(a);
      const start = p.publishedAt || a.firstSeenAt;
      return { a, p, end, start, days: start && end ? Math.max(0, Math.round((end - start) / 864e5)) : null };
    }).sort((x, y) => (y.end || 0) - (x.end || 0));
    if (!rows.length) { box.replaceChildren(h('div', { class: 'empty' }, icon('database'), h('b', null, 'آگهی بایگانی‌شده‌ای نیست'), 'آگهی‌ای که از سایت حذف شود یا بیش از چند روز دیده نشود اینجا می‌آید و برای تحلیل قیمت می‌ماند.')); return; }
    const L = App.life || NojaDeals.LIFE_DEFAULT;
    box.replaceChildren(h('section', { class: 'card' },
      h('div', { class: 'card-h' }, h('h2', null, icon('database', 'sm'), `آگهی‌های قدیمی و حذف‌شده — ${fa(rows.length)} آگهی`)),
      h('div', { class: 'chips', style: 'margin:0 0 10px;display:flex;gap:6px;flex-wrap:wrap' }, [['all', 'همه'], ['aged', `قدیمی (بیش از ${fa(NojaDeals.LIST_DAYS)} روز)`], ['removed', 'حذف‌شده از سایت']].map(([k, t]) => h('button', { class: kind === k ? 'btn primary' : 'btn', type: 'button', onclick: () => { kind = k; limit = 200; draw(); } }, t))),
      h('p', { class: 'muted', style: 'margin:0 0 10px' }, `«حذف‌شده از سایت» یعنی صفحهٔ آگهی دیگر باز نمی‌شود (فروخته شده یا صاحبش برداشته؛ ربات این دو را نمی‌تواند از هم جدا کند). «قدیمی» یعنی بیش از ${fa(NojaDeals.LIST_DAYS)} روز از انتشارش گذشته (قیمت خوب زود می‌رود و قیمت‌ها بالا و پایین می‌شود، پس ملاک نیست)؛ بقیه بیش از ${fa(L.oldDays)} روز در فهرست سایت دیده نشده‌اند. این آگهی‌ها در پیشنهاد ویژه و قیمت معمول نمی‌آیند ولی برای تحلیل می‌مانند.`),
      h('div', { class: 'table-wrap' }, h('table', { class: 'market-table archive-table' },
        h('thead', null, h('tr', null, ['آگهی', 'وضعیت', 'آخرین قیمت', 'تاریخ انتشار', 'حذف یا آخرین دیده‌شدن', 'روزهای روی بازار'].map((t) => h('th', null, t)))),
        h('tbody', null, rows.slice(0, limit).map((r) => h('tr', null,
          h('td', { class: 'ttl' }, h('a', { href: `#/ads?open=${encodeURIComponent(r.a.token)}` }, r.p.title || 'بدون عنوان')),
          h('td', null, h('span', { class: `life-pill archived` }, r.a.removed ? 'حذف‌شده از سایت' : NojaDeals.lifeOf(r.a).reason === 'aged' ? 'قدیمی' : 'دیده نشده')),
          h('td', { class: 'num' }, r.p.price ? formatPrice(r.p.price) : '—'),
          h('td', { class: 'num' }, day(r.p.publishedAt || r.a.firstSeenAt)),
          h('td', { class: 'num' }, day(r.end)),
          h('td', { class: 'num' }, r.days == null ? '—' : fa(r.days))))))),
      rows.length > limit ? h('button', { class: 'btn', type: 'button', style: 'margin-top:10px', onclick: () => { limit += 300; draw(); } }, 'نمایش بیشتر') : null));
  };
  draw();
}

// =========================================================
// Car models: one card per model (real photo, number of ads, average price and model year)
// =========================================================
let refreshModelStrip = null;

// =========================================================
// Car picker: brand → model → year, with a search box that suggests as you type (like Divar).
// Used on «پیگیری آگهی‌ها» and «پیشنهاد ویژه» instead of one long row of every model.
// =========================================================
/**
 * «همهٔ جستجوها»: the same search run again (same car, same filters) is one choice, not one per run.
 * Returns [{ key, label, keys:Set, n }] (key: the one in the address; n: its ads, counted once).
 */
function searchChoices() {
  const byLabel = new Map();
  const of = new Map();
  for (const s of App.searches) {
    const label = describeCriteria(s.criteria);
    let c = byLabel.get(label);
    if (!c) byLabel.set(label, (c = { key: s.key, label, keys: new Set(), n: 0 }));
    c.keys.add(s.key);
    of.set(s.key, c);
  }
  for (const a of allAds()) {
    const seen = new Set();
    for (const k of a.searches || []) { const c = of.get(k); if (c && !seen.has(c)) { seen.add(c); c.n++; } }
  }
  return Array.from(byLabel.values());
}
/** The keys of the chosen search and of the same search's other runs. */
function searchKeysOf(key) {
  if (!key) return null;
  const c = searchChoices().find((x) => x.keys.has(key));
  return c ? c.keys : new Set([key]);
}
function searchSelect(searchKey, onPick, withCount) {
  const list = searchChoices();
  if (list.length < 2) return null;
  const cur = list.find((c) => c.keys.has(searchKey));
  return h('select', { class: 'search-sel', 'aria-label': 'جستجو', onchange: (e) => onPick(e.target.value) },
    h('option', { value: '' }, 'همهٔ جستجوها'),
    list.map((c) => h('option', { value: c.key, selected: c === cur }, withCount ? `${c.label} (${fa(c.n)})` : c.label)));
}

/** The brand of a model key («پژو 206» → «پژو»), from Divar's list of makes (divar-cars.json). */
function brandOfModel(key) {
  if (!CATALOG.brands) return String(key || '').split(' ')[0] || 'سایر';
  if (!CATALOG.brandIndex) {
    CATALOG.brandIndex = CATALOG.brands.map((b) => ({ fa: b.fa, n: P.normalizeText(b.fa) })).filter((b) => b.n).sort((x, y) => y.n.length - x.n.length);
  }
  const k = P.normalizeText(key || '');
  const b = CATALOG.brandIndex.find((x) => k === x.n || k.startsWith(`${x.n} `));
  return b ? P.normalizeText(b.fa) : (k.split(' ')[0] || 'سایر');
}
const PICKER_TOP = 12; // brands shown before «+ n برند دیگر»
let pickerAllBrands = false;

/** The words of a trim, one spelling each: «دنده/دنده ای/manual», «اتومات/اتوماتیک/automatic», «1.8 لیتر/1800cc»… */
function trimWordsOf(s) {
  const t = ` ${P.normalizeText(s || '').replace(/٫/g, '.')} `
    .replace(/[()\-/،,+]/g, ' ')
    .replace(/ دنده ?ای | دنده | manual | mt /g, ' MAN ')
    .replace(/ اتوماتیک | اتومات | automatic | cvt /g, ' AUTO ')
    .replace(/پاناروما|panorama/g, 'پانوراما')
    .replace(/(\d)\.(\d) ?لیتر/g, (_, a, b) => ` ${a}${b}00cc `)
    .replace(/(\d{4}) ?cc/g, ' $1cc ')
    .replace(/تیپ ?(\d+)/g, ' tip$1 ')
    .replace(/ وی ?(\d)/g, ' v$1 ')
    .replace(/cross/g, 'کراس');
  return t.split(' ').filter(Boolean);
}
/**
 * A model's trim group, as Divar groups it (divar-cars.json trims: Divar's own trim list of each model,
 * read from its filter): «پانوراما دنده‌ای», «اتوماتیک TU5P», «تیپ ۵»… An ad is put under the
 * longest Divar trim whose words it all has, whatever site and spelling it came from. «SD» and
 * «کروک» are groups of their own; a model Divar has no list for: «تیپ N», else the first two words.
 */
const trimMemo = new Map();
function trimGroupOf(trim, modelKey) {
  const ck = `${modelKey || ''}|${trim || ''}`;
  let hit = trimMemo.get(ck);
  if (hit) return hit;
  hit = trimGroupRaw(trim, modelKey);
  if (CATALOG.trims) { if (trimMemo.size > 20000) trimMemo.clear(); trimMemo.set(ck, hit); }
  return hit;
}
function trimGroupRaw(trim, modelKey) {
  const t = P.normalizeText(trim || '');
  if (!t) return { key: '-', label: 'بدون تیپ' };
  if (/(^| )sd( |$)|صندوق/.test(t)) return { key: 'sd', label: 'صندوق‌دار (SD)' };
  if (/کروک/.test(t)) return { key: 'cc', label: 'کروک' };
  const list = CATALOG.trims && modelKey ? CATALOG.trims[modelKey] : null;
  // Divar lists no trims for this model (سوناتا YF، J7…): one group, no trim step
  if (list && !list.length) return { key: '-', label: 'بدون تیپ' };
  if (list && list.length) {
    const have = new Set(trimWordsOf(t));
    const own = new Set(trimWordsOf(modelKey));
    let best = null; let bestN = 0;
    for (const [slug, name] of list) {
      const w = trimWordsOf(name).filter((x) => !own.has(x));
      if (w.length > bestN && w.every((x) => have.has(x))) { best = { key: slug, label: name }; bestN = w.length; }
    }
    if (best) return best;
  }
  const m = t.match(/تیپ ?(\d+)/);
  if (m) {
    const pano = /پانوراما|پاناروما/.test(t);
    return { key: `${Number(m[1])}${pano ? 'p' : ''}`, label: `تیپ ${fa(Number(m[1]))}${pano ? ' پانوراما' : ''}` };
  }
  // not in Divar's list: its own first two words, without «دنده» (manual is what a trim is unless
  // it says otherwise: «G» and «G دنده» are one) and stray marks
  const orig = String(trim).replace(/[-–]/g, ' ').replace(/\s+/g, ' ').trim().split(' ')
    .filter((w) => !/^(دنده|دنده‌ای|ای|manual)$/i.test(w));
  const two = orig.slice(0, 2);
  if (!two.length) return { key: '-', label: 'بدون تیپ' };
  return { key: P.normalizeText(two.join(' ')), label: two.join(' ') };
}

/** Brands → models → trims → years of `ads`, with counts (and each trim's usual price and mileage). */
function carTree(ads) {
  const brands = new Map();
  const yearOf = (map, y) => { if (y) map.set(y, (map.get(y) || 0) + 1); };
  for (const a of ads) {
    const m = P.modelOf(a.post);
    if (!m.key) continue;
    const bk = brandOfModel(m.key);
    let b = brands.get(bk);
    if (!b) brands.set(bk, (b = { key: bk, label: '', n: 0, models: new Map() }));
    b.n++;
    let g = b.models.get(m.key);
    if (!g) b.models.set(m.key, (g = { key: m.key, label: m.label, n: 0, years: new Map(), trims: new Map() }));
    g.n++;
    yearOf(g.years, a.post.year);
    const tg = trimGroupOf(m.trim, m.key);
    let t = g.trims.get(tg.key);
    if (!t) g.trims.set(tg.key, (t = { ...tg, n: 0, years: new Map(), prices: [], kms: [] }));
    t.n++;
    yearOf(t.years, a.post.year);
    if (a.post.price > 0) t.prices.push(a.post.price);
    if (a.post.mileage != null) t.kms.push(a.post.mileage);
  }
  for (const b of brands.values()) {
    // the brand's name as ads write it (the first words of its most common model)
    const top = Array.from(b.models.values()).sort((x, y) => y.n - x.n)[0];
    b.label = top.label.split(' ').slice(0, b.key.split(' ').length).join(' ') || b.key;
  }
  return brands;
}
/** Does an ad match the picked brand / model / trim / year? */
function carPicked(a, sel) {
  if (!sel.brand && !sel.model && !sel.year && !sel.trim && !sel.origin && !sel.body) return true;
  if (sel.origin || sel.body) {
    const cc = carClass(a.post);
    if (sel.origin && cc.origin !== sel.origin) return false;
    if (sel.body && cc.body !== sel.body) return false;
  }
  const m = P.modelOf(a.post);
  if (sel.model && m.key !== sel.model) return false;
  if (sel.brand && !sel.model && brandOfModel(m.key) !== sel.brand) return false;
  if (sel.trim && trimGroupOf(m.trim, m.key).key !== sel.trim) return false;
  return !sel.year || a.post.year === sel.year;
}
/**
 * The picker. ads: what is counted (the page's list before the pick); sel: { brand, model, trim, year };
 * go(patch): changes the page's address; noun: what is counted («آگهی», «پیشنهاد ویژه»);
 * extra(model): more chips for a picked model.
 */
function carPicker({ ads, sel, go, noun = 'آگهی', extra }) {
  // when Divar's makes and trims arrive, the picker and the list (a trim in the address) are drawn again
  if (!CATALOG.brands) loadCatalog().then(() => { if (refreshModelStrip) refreshModelStrip(); if (typeof refreshBrowser === 'function') refreshBrowser(); });
  // «ساخت» and «بدنه» (core.js carClass): narrow the brands to imported cars, SUVs…
  const classOf = (a) => carClass(a.post);
  const inClass = (a, skip) => (skip === 'origin' || !sel.origin || classOf(a).origin === sel.origin) && (skip === 'body' || !sel.body || classOf(a).body === sel.body);
  const classRow = (key, label, order) => {
    const n = new Map();
    for (const a of ads) if (inClass(a, key)) { const v = classOf(a)[key]; n.set(v, (n.get(v) || 0) + 1); }
    const vals = order.filter((v) => n.get(v) || sel[key] === v);
    if (vals.length < 2 && !sel[key]) return null;
    return h('div', { class: 'cp-class', role: 'group', 'aria-label': label }, h('span', { class: 'cp-class-label' }, label),
      vals.map((v) => h('button', { type: 'button', class: 'chip-btn', 'aria-pressed': String(sel[key] === v), onclick: () => go({ ...NONE_CLASS, [key]: sel[key] === v ? '' : v, ...(key === 'origin' ? { body: sel.body || '' } : { origin: sel.origin || '' }) }) },
        v, h('small', null, fa(n.get(v) || 0)))));
  };
  const NONE_CLASS = { brand: '', model: '', trim: '', year: '' };
  const tree = carTree(ads.filter((a) => inClass(a)));
  const brandKey = sel.brand || (sel.model ? brandOfModel(sel.model) : '');
  const brand = tree.get(brandKey);
  const model = brand && sel.model ? brand.models.get(sel.model) : null;
  // a model with one trim only (or none written) skips the trim step
  const trims = model ? Array.from(model.trims.values()).sort((x, y) => y.n - x.n) : [];
  const hasTrims = trims.filter((t) => t.key !== '-').length > 1;
  const trim = model && sel.trim ? model.trims.get(sel.trim) : null;
  const count = (n) => h('small', { class: 'num' }, `${fa(n)} ${noun}`);
  const NONE = { brand: '', model: '', trim: '', year: '' };
  const toModel = (key) => ({ ...NONE, model: key });

  // ---- search with suggestions: brands, models, and «۲۰۶ تیپ ۵» ----
  const items = [];
  for (const b of tree.values()) {
    items.push({ kind: 'برند', text: b.label, n: b.n, pick: { ...NONE, brand: b.key } });
    for (const g of b.models.values()) {
      if (b.models.size > 1 || P.normalizeText(g.label) !== b.key) items.push({ kind: 'مدل', text: g.label, n: g.n, pick: toModel(g.key) });
      if (Array.from(g.trims.keys()).filter((k) => k !== '-').length > 1) {
        for (const t of g.trims.values()) if (t.key !== '-') items.push({ kind: 'تیپ', text: `${g.label} ${t.label}`, n: t.n, pick: { ...toModel(g.key), trim: t.key } });
      }
    }
  }
  const box = h('div', { class: 'cp-sugg', role: 'listbox', hidden: true });
  let hits = [];
  let at = 0;
  const input = h('input', { type: 'search', class: 'cp-input', placeholder: 'جستجوی ماشین… مثلاً ۲۰۶ تیپ ۵، النترا، جک', 'aria-label': 'جستجوی ماشین', autocomplete: 'off' });
  const mark = () => Array.from(box.children).forEach((c, i) => c.classList.toggle('on', i === at));
  const suggest = () => {
    const words = P.normalizeText(input.value).split(' ').filter(Boolean);
    if (!words.length) { box.hidden = true; return; }
    hits = items.filter((x) => { const t = P.normalizeText(x.text); return words.every((w) => t.includes(w)); })
      .sort((x, y) => y.n - x.n).slice(0, 8);
    at = 0;
    box.replaceChildren(...(hits.length
      ? hits.map((x, i) => h('button', { type: 'button', role: 'option', class: i ? null : 'on', onmousedown: (e) => { e.preventDefault(); go(x.pick); } },
        h('span', { class: 'cp-kind' }, x.kind), h('bdi', null, x.text), count(x.n)))
      : [h('div', { class: 'cp-none' }, 'چیزی پیدا نشد')]));
    box.hidden = false;
  };
  input.addEventListener('input', suggest);
  input.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 120));
  input.addEventListener('keydown', (e) => {
    if (box.hidden || !hits.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; mark(); }
    else if (e.key === 'Enter') { e.preventDefault(); go(hits[at].pick); }
    else if (e.key === 'Escape') box.hidden = true;
  });

  // ---- where you are: همه › پژو › 206 › تیپ ۵ › ۱۳۸۸ ----
  const crumb = (label, patch, last) => (last ? h('b', null, label) : h('button', { type: 'button', onclick: () => go(patch) }, label));
  const sep = () => h('span', { 'aria-hidden': 'true' }, '‹');
  const one = brand && brand.models.size === 1; // «دنا», «ساینا»: the brand is the model
  const crumbs = h('nav', { class: 'cp-crumbs', 'aria-label': 'ماشین انتخاب‌شده' },
    crumb('همهٔ ماشین‌ها', NONE, !brand && !sel.year),
    brand ? [sep(), crumb(brand.label, { ...NONE, brand: brand.key }, !model && !sel.year)] : null,
    model && !one ? [sep(), crumb(model.label.slice(brand.label.length).trim() || model.label, toModel(model.key), !trim && !sel.year)] : null,
    trim ? [sep(), crumb(trim.label, { ...toModel(model.key), trim: trim.key }, !sel.year)] : null,
    sel.year ? [sep(), h('b', null, faYear(sel.year))] : null);

  // ---- brands, then models, then trims (like Divar), then years ----
  const median = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  let body;
  if (!brand) {
    const list = Array.from(tree.values()).sort((x, y) => y.n - x.n);
    const shown = pickerAllBrands ? list : list.slice(0, PICKER_TOP);
    body = [
      classRow('origin', 'ساخت', ['ایرانی', 'مونتاژ', 'وارداتی']),
      classRow('body', 'بدنه', ['سدان', 'هاچبک', 'شاسی‌بلند', 'وانت', 'ون']),
      h('div', { class: 'cp-grid cp-brands' }, shown.map((b) => h('button', { type: 'button', class: 'cp-tile', onclick: () => go(b.models.size === 1 ? toModel(Array.from(b.models.keys())[0]) : { ...NONE, brand: b.key }) },
      h('b', null, b.label), count(b.n)))),
    list.length > shown.length ? h('button', { type: 'button', class: 'cp-more', onclick: () => { pickerAllBrands = true; if (refreshModelStrip) refreshModelStrip(); } }, `+ ${fa(list.length - shown.length)} برند دیگر`) : null];
  } else if (!model) {
    body = h('div', { class: 'cp-grid' }, Array.from(brand.models.values()).sort((x, y) => y.n - x.n).map((g) => h('button', { type: 'button', class: 'cp-tile', onclick: () => go(toModel(g.key)) },
      h('b', null, g.label.slice(brand.label.length).trim() || g.label), count(g.n))));
  } else {
    // each trim's usual price and mileage: from every ad of the model on hand, not only the ones listed here
    const market = new Map();
    for (const x of allAds()) {
      if (x.removed || !x.post) continue;
      const m = P.modelOf(x.post);
      if (m.key !== model.key) continue;
      const k = trimGroupOf(m.trim, m.key).key;
      const st = market.get(k) || { prices: [], kms: [] };
      if (x.post.price > 0) st.prices.push(x.post.price);
      if (x.post.mileage != null) st.kms.push(x.post.mileage);
      market.set(k, st);
    }
    const trimTiles = hasTrims ? h('div', { class: 'cp-grid cp-trims', role: 'group', 'aria-label': 'تیپ' },
      h('button', { type: 'button', class: 'cp-tile', 'aria-pressed': String(!trim), onclick: () => go({ trim: '', year: '' }) }, h('b', null, 'همهٔ تیپ‌ها'), count(model.n)),
      trims.map((t) => {
        const st = market.get(t.key) || t;
        const p = median(st.prices); const k = median(st.kms);
        return h('button', { type: 'button', class: 'cp-tile', 'aria-pressed': String(t.key === sel.trim), onclick: () => go({ trim: t.key === sel.trim ? '' : t.key, year: '' }) },
          h('b', null, t.label), count(t.n),
          p ? h('span', { class: 'cp-tstat num' }, `قیمت معمول ${formatPrice(p)}`) : null,
          k != null ? h('span', { class: 'cp-tstat num' }, `کارکرد ${fa(Math.round(k / 1000))} هزار`) : null);
      })) : null;
    const yrs = trim ? trim.years : model.years;
    const total = trim ? trim.n : model.n;
    const years = Array.from(yrs.entries()).sort((x, y) => y[0] - x[0]);
    // a small chart of the years: one column each, as tall as its number of ads; sideways scroll
    const max = Math.max(1, ...years.map(([, n]) => n));
    const row = h('div', { class: 'cp-years', role: 'group', 'aria-label': 'سال ساخت' },
      years.map(([y, n]) => h('button', { type: 'button', class: 'cp-year', 'aria-pressed': String(y === sel.year), 'aria-label': `${faYear(y)}: ${fa(n)} ${noun}`, onclick: () => go({ year: y === sel.year ? '' : y }) },
        h('span', { class: 'cp-yn num' }, fa(n)),
        h('span', { class: 'cp-ycol' }, h('span', { class: 'cp-yfill', style: `height:${Math.max(8, Math.round((n / max) * 100))}%` })),
        h('span', { class: 'cp-yy num' }, faYear(y)))));
    body = [
      trimTiles,
      h('div', { class: 'cp-yearbox' },
        h('button', { type: 'button', class: 'cp-yall', 'aria-pressed': String(!sel.year), onclick: () => go({ year: '' }) }, 'همه', h('small', { class: 'num' }, fa(total))),
        row),
      extra ? h('div', { class: 'cp-extra' }, extra(model)) : null];
    // the picked year in sight
    if (sel.year) setTimeout(() => { const on = row.querySelector('[aria-pressed="true"]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' }); }, 0);
    if (trim && trimTiles) setTimeout(() => { const on = trimTiles.querySelector('[aria-pressed="true"]'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' }); }, 0);
  }
  return h('section', { class: 'card car-picker' },
    h('div', { class: 'cp-search' }, icon('search', 'sm'), input, box), crumbs, body);
}

function modelGroups(ads) {
  const groups = new Map();
  for (const a of ads) {
    const m = P.modelOf(a.post);
    let g = groups.get(m.key);
    if (!g) groups.set(m.key, (g = { key: m.key, label: m.label, ads: [], trims: new Map() }));
    g.ads.push(a);
    const tk = P.normalizeText(m.trim);
    const t = g.trims.get(tk) || { key: tk, label: m.trim || 'بدون تیپ', ads: [] };
    t.ads.push(a);
    g.trims.set(tk, t);
  }
  return Array.from(groups.values()).sort((x, y) => y.ads.length - x.ads.length || x.label.localeCompare(y.label, 'fa'));
}

function groupStats(ads) {
  const prices = ads.map((a) => a.post.price).filter((n) => n > 0);
  // Foreign cars use the Western year (2014), Iranian ones the Persian year (1401): when both
  // are mixed, count everything in Persian years.
  let years = ads.map((a) => a.post.year).filter((n) => n > 1300);
  if (years.some((y) => y < 1700) && years.some((y) => y > 1900)) years = years.map((y) => (y > 1900 ? y - 621 : y));
  const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  // Photo: the newest ad of the group that has one.
  const withImg = ads.filter((a) => (a.post.images || []).length)
    .sort((x, y) => (y.post.publishedAt || y.firstSeenAt || 0) - (x.post.publishedAt || x.firstSeenAt || 0))[0];
  return { count: ads.length, price: avg(prices), year: avg(years), img: withImg ? safeImg(withImg.post.images[0]) : null };
}

/** Median asking price of the ads of one model by body condition (by hand, else read from the text; no damage found = clean). */
function bodyClassRows(ads) {
  const by = new Map();
  for (const a of ads) {
    const p = a.post;
    if (!p || !(p.price > 0) || a.removed) continue;
    const life = typeof lifeOfAd === 'function' ? lifeOfAd(a) : null;
    if (life && life.status !== 'active') continue; // old ads do not count in today's prices
    const c = P.bodyCondition(a.crm && a.crm.bodyCondition ? { ...p, bodyManual: a.crm.bodyCondition } : p);
    const k = bodyClassOf(c);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(p.price);
  }
  const mid = (xs) => { const v = xs.slice().sort((x, y) => x - y); const n = v.length; return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2; };
  return BODY_MANUAL_LIST.filter(([k]) => by.has(k)).map(([k, label]) => ({ key: k, label, n: by.get(k).length, median: mid(by.get(k)) }));
}

/** The row of model cards (and the trim chips of the chosen model). `go(model, trim)` navigates. */
function modelStrip(ads, modelKey, trimKey, go) {
  const groups = modelGroups(ads);
  if (groups.length < 2 && !modelKey) return [];
  const pic = (src) => h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  const card = (key, label, st, pressed, onclick) => h('button', { class: 'model-card', type: 'button', 'aria-pressed': String(pressed), onclick },
    h('div', { class: `mc-img${st.imgs ? ` mosaic n${st.imgs.length}` : ''}` },
      st.imgs ? st.imgs.map(pic) : st.img ? pic(st.img) : icon('image', 'lg')),
    h('b', null, label),
    h('span', { class: 'mc-count' }, `${fa(st.count)} آگهی`),
    h('dl', null,
      h('dt', null, 'میانگین قیمت'), h('dd', { class: 'num' }, st.price ? formatPrice(Math.round(st.price)) : '—'),
      h('dt', null, 'میانگین مدل'), h('dd', { class: 'num' }, st.year ? faYear(Math.round(st.year)) : '—')));
  const all = groupStats(ads);
  // «همه»: one real photo from each of the biggest models.
  const imgs = groups.map((g) => groupStats(g.ads).img).filter(Boolean).slice(0, 4);
  if (imgs.length > 1) all.imgs = imgs.length === 3 ? imgs.slice(0, 2) : imgs;
  const cards = [card('', 'همه', all, !modelKey, () => go('', ''))];
  for (const g of groups) cards.push(card(g.key, g.label, groupStats(g.ads), g.key === modelKey, () => go(g.key, '')));
  const out = [h('div', { class: 'models', role: 'group', 'aria-label': 'مدل خودرو' }, cards)];
  const sel = groups.find((g) => g.key === modelKey);
  if (sel) {
    const trims = sel.trims.size > 1 ? Array.from(sel.trims.values()).sort((x, y) => y.ads.length - x.ads.length) : [];
    out.push(h('div', { class: 'quick trims' },
      trims.length ? [
        h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(!trimKey), onclick: () => go(modelKey, '') }, 'همهٔ تیپ‌ها', h('small', null, fa(sel.ads.length))),
        trims.map((t) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(t.key === trimKey), onclick: () => go(modelKey, t.key) },
          t.label, h('small', null, fa(t.ads.length))))] : null,
      h('a', { class: 'chip-btn', href: `#/prices?model=${encodeURIComponent(modelKey)}` }, icon('trend', 'sm'), `قیمت‌یاب ${sel.label}`)));
    const rows = bodyClassRows(trimKey && sel.trims.get(trimKey) ? sel.trims.get(trimKey).ads : sel.ads);
    if (rows.length) out.push(h('div', { class: 'quick bc-stats', title: 'قیمت میانهٔ آگهی‌های این مدل، جدا برای هر وضعیت بدنه (مقدار دستی بر متن آگهی مقدم است)' },
      h('span', { class: 'muted' }, 'قیمت میانه به تفکیک بدنه:'),
      rows.map((r) => h('span', { class: 'cond' }, `${r.label}: `, h('b', { class: 'num' }, formatPrice(Math.round(r.median))), h('small', { class: 'num' }, ` · ${fa(r.n)} آگهی`)))));
  }
  return out;
}

// =========================================================
// «قیمت‌یاب»: what is a good price to buy, and to sell your own car
// =========================================================
let PRICE_TYPED = ''; // words in the model box, kept while the page redraws itself
// «ماشین خودم»: year, trim, mileage and body, kept while the page redraws itself
const MY_CAR = {};
const BODY_OPTIONS = [['clean', 'سالم و بی‌رنگ'], ['scratches', 'خط و خش جزیی'], ['paint', 'رنگ‌شدگی'], ['accident', 'تصادفی']];

/** The guide entry for an ad's model, trim and year (or for its model and year). */
function guideOf(p) {
  const m = P.modelOf(p);
  const t = P.normalizeText(m.trim);
  return App.guide.find((g) => g.enough && g.modelKey === m.key && P.normalizeText(g.trim) === t && g.year === P.shamsiYear(p.year)) || null;
}

function renderPrices(view, params) {
  if (App.archiveGate(view, 'قیمت‌یاب')) return;
  if (!CATALOG.brands) { view.replaceChildren(h('div', { class: 'page' }, h('p', { class: 'muted' }, 'در حال بارگذاری…'))); loadCatalog().then(() => render()); return; }
  const entries = App.guide || [];
  // Models already read, biggest first
  const models = [];
  for (const g of entries) {
    let m = models.find((x) => x.key === g.modelKey);
    if (!m) models.push((m = { key: g.modelKey, label: g.label, total: 0 }));
    m.total += g.total;
  }
  // The model asked for: one already read, or one of Divar's that has no ads here yet.
  const cat = catalogModels();
  const asked = params.get('model') || '';
  const want = asked && !models.some((m) => m.key === asked) ? { key: asked, label: (cat.get(asked) || {}).label || asked } : null;
  const modelKey = want ? want.key : (asked || (models[0] ? models[0].key : ''));
  const go = (k) => { PRICE_TYPED = ''; location.hash = `#/prices?model=${encodeURIComponent(k)}`; };
  const mine = entries.filter((g) => g.modelKey === modelKey);
  const sure = mine.filter((g) => g.enough);
  const price = (n) => h('span', { class: 'num' }, formatPrice(n));

  // ---- which car: type its name, or tap one already read ----
  const search = h('input', { placeholder: 'مدل ماشین را بنویسید؛ مثلاً ۲۰۶، پاترول، مگان…', 'aria-label': 'جستجوی مدل', value: PRICE_TYPED });
  const chips = h('div', { class: 'quick model-chips' });
  let showAll = false;
  // Nothing typed: the chosen model first, then the ones already read.
  const mineFirst = () => [...(want ? [{ ...want, total: 0 }] : []), ...models].sort((a, b) => Number(b.key === modelKey) - Number(a.key === modelKey));
  const found = () => {
    const q = P.normalizeText(search.value);
    if (!q) return mineFirst();
    const out = models.filter((m) => m.key.includes(q) || P.normalizeText(m.label).includes(q));
    for (const c of cat.values()) {
      if (c.names.includes(q) && !out.some((m) => m.key === c.key)) out.push(models.find((m) => m.key === c.key) || { key: c.key, label: c.label, total: 0 });
    }
    return out.sort((a, b) => b.total - a.total || a.label.length - b.label.length).slice(0, 10);
  };
  const drawChips = () => {
    const every = found();
    const typed = !!search.value.trim();
    const list = typed || showAll || every.length <= 9 ? every : every.slice(0, 8);
    chips.replaceChildren(...list.map((m) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(m.key === modelKey), onclick: () => go(m.key) },
      m.label, m.total ? h('small', null, fa(m.total)) : null)),
    ...(list.length < every.length ? [h('button', { class: 'chip-btn more', type: 'button', onclick: () => { showAll = true; drawChips(); } }, `${fa(every.length - list.length)} مدل دیگر`)] : []),
    ...(typed && !list.length ? [h('span', { class: 'muted' }, 'در فهرست سایت پیدا نشد.')] : []));
  };
  search.addEventListener('input', () => { PRICE_TYPED = search.value; drawChips(); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const l = found(); if (search.value.trim() && l.length) go(l[0].key); } });
  drawChips();
  const head = pageHead('قیمت‌یاب', 'قیمت آگهی‌های ۲ هفتهٔ اخیر سایت (اگر کم بود ۳۰ روز)، هر شهر؛ قیمت‌های قدیمی‌تر کمتر حساب می‌شوند و با شاخص قیمت همان مدل به امروز می‌آیند. آگهی‌های اقساطی و تصادفی حساب نمی‌شوند؛ ماشین رنگ‌دار با قیمتِ «اگر سالم بود» آمده. پای معامله معمولاً چند درصد پایین‌تر بسته می‌شود.');
  const picker = h('section', { class: 'card price-pick' }, h('label', { class: 'pick-search' }, icon('search'), search), chips);

  if (want || !entries.length) {
    const collect = () => startScan({ query: want.label, ...cityCriteria(budgetCities()), maxAgeDays: reviewPeriod(), maxAds: 40, speed: 'slow' }).catch((e) => toast(e.message, 'err'));
    view.replaceChildren(h('div', { class: 'page' }, head, picker, want
      ? h('div', { class: 'empty big' }, icon('trend', 'xl'), h('b', null, 'از ', h('bdi', null, want.label), ' هنوز آگهی‌ای نخوانده‌ام'),
        h('p', null, 'ربات آگهی‌های این مدل را آرام از سایت می‌خواند؛ بعد قیمت خرید و فروشش همین‌جا می‌آید.'),
        h('button', { class: 'btn primary lg', type: 'button', onclick: collect }, icon('search'), 'جمع‌آوری آگهی‌های این مدل'))
      : h('div', { class: 'empty big' }, icon('trend', 'xl'), h('b', null, 'هنوز آگهی کافی نیست'),
        h('p', null, 'مدل ماشین را بالا بنویسید تا ربات آگهی‌هایش را بخواند.'))));
    return;
  }

  // ---- «ماشین خودم» ----
  const myBox = h('div', { class: 'my-result' });
  // Every year from the oldest to the newest ad of this model (not only the years with enough
  // ads): a year without enough is priced from the nearest one, about 2% a year apart.
  const seenYears = mine.map((g) => g.year);
  const years = [];
  if (seenYears.length) for (let y = Math.max(...seenYears); y >= Math.min(...seenYears) - 3; y--) years.push(y);
  const ySel = h('select', { name: 'year', 'aria-label': 'سال' }, years.map((y) => h('option', { value: y }, faYear(y))));
  const tSel = h('select', { name: 'trim', 'aria-label': 'تیپ' });
  const km = unitField({ suffix: 'کیلومتر', name: 'km', placeholder: 'مثلاً ۸۰٬۰۰۰' });
  const body = h('select', { name: 'body', 'aria-label': 'بدنه' }, BODY_OPTIONS.map(([v, t]) => h('option', { value: v }, t)));
  // what was chosen before the page redrew itself (same model only)
  const mem = MY_CAR.model === modelKey ? { ...MY_CAR } : {};
  if (mem.year && years.includes(mem.year)) ySel.value = String(mem.year);
  if (mem.km) km.value = moneyGroup(moneyDigits(mem.km));
  if (mem.body) body.value = mem.body;
  const keep = () => Object.assign(MY_CAR, { model: modelKey, year: Number(ySel.value), trim: tSel.value, km: moneyDigits(km.value), body: body.value });
  // trims of that year if read, else every trim of the model (value: the normalized trim)
  const allTrims = Array.from(new Map(mine.map((g) => [P.normalizeText(g.trim), g.trim || 'بدون تیپ'])).entries());
  const fillTrims = () => {
    const y = Number(ySel.value);
    const ofYear = Array.from(new Map(mine.filter((g) => g.year === y).map((g) => [P.normalizeText(g.trim), g.trim || 'بدون تیپ'])).entries());
    tSel.replaceChildren(...(ofYear.length ? ofYear : allTrims).map(([v, t]) => h('option', { value: v }, t)));
    if (mem.trim && [...tSel.options].some((o) => o.value === mem.trim)) tSel.value = mem.trim;
    tSel.closest('label').hidden = tSel.options.length < 2;
  };
  /** The market for the chosen year and trim: exact, else the nearest year (same trim first), moved ~2% a year. */
  const marketFor = (y, t) => {
    const exact = sure.find((g) => g.year === y && P.normalizeText(g.trim) === t);
    return exact ? { g: exact, from: null } : null; // 5 ads of the same year and trim, or nothing
  };
  const calc = () => {
    const m = marketFor(Number(ySel.value), tSel.value);
    const g = m && m.g;
    const r = g && NojaDeals.myCarPrice(g, { mileage: P.parseNumber(moneyDigits(km.value)), body: body.value });
    myBox.replaceChildren(...(r ? [
      h('p', { class: 'my-line' }, 'آگهی‌تان را با ', h('b', null, price(r.sellList)), ' ثبت کنید.', h('small', null, ' کمی بالاتر از قیمت بازار است تا جای چانه بماند.')),
      h('p', { class: 'my-line' }, 'اگر عجله دارید، تا ', h('b', null, price(r.sellFast)), ' پایین بیایید.', h('small', null, ' کمتر از این نفروشید.')),
      h('p', { class: 'muted' }, m.from
        ? `تقریبی: از این سال و تیپ آگهی کافی نیست؛ از روی ${fa(m.from.n)} آگهی ${m.from.trim || ''} ${faYear(m.from.year)}، با حدود ۲٪ فرق برای هر سال.`
        : `از روی ${fa(g.n)} آگهی${g.sure ? '' : ' — کم‌اطمینان'}`),
    ] : (() => {
      // too few ads of that year and trim: the count, and the approximate guide as information only
      const own = mine.find((x) => x.year === Number(ySel.value) && P.normalizeText(x.trim) === tSel.value);
      const near = own && own.nearby;
      return [h('p', { class: 'muted' }, `مقایسهٔ کافی نداریم (${fa(own ? own.total : 0)} آگهی هم‌سال و هم‌تیپ).`),
        near ? h('p', { class: 'muted approx-guide' }, `راهنمای تقریبی: میانهٔ همین مدل و تیپ در سال‌های ${faYear(near.years[0])} تا ${faYear(near.years[1])} (${fa(near.n)} آگهی) حدود ${price(near.market)} — فقط اطلاعات است، قیمت پیشنهادی نیست.`) : null,
        mine.length ? fillButton({ modelKey, label: mine[0].label, trim: own ? own.trim : (tSel.selectedOptions[0] ? tSel.selectedOptions[0].textContent : ''), trimKey: tSel.value, year: Number(ySel.value) }, own ? own.total : 0) : null];
    })()));
  };
  ySel.addEventListener('change', () => { mem.trim = ''; fillTrims(); calc(); keep(); });
  for (const el of [tSel, body]) el.addEventListener('change', () => { calc(); keep(); });
  km.addEventListener('input', () => { calc(); keep(); });
  const myCard = sure.length ? h('section', { class: 'card my-car' },
    h('div', { class: 'card-h' }, h('h2', null, icon('car', 'sm'), 'ماشین خودم را بفروشم؟')),
    h('div', { class: 'my-form' },
      h('label', { class: 'field' }, h('span', null, 'سال'), ySel),
      h('label', { class: 'field' }, h('span', null, 'تیپ'), tSel),
      h('label', { class: 'field' }, h('span', null, 'کارکرد (کیلومتر)'), km),
      h('label', { class: 'field' }, h('span', null, 'بدنه'), body)),
    myBox) : null;

  // ---- which trim: «همهٔ تیپ‌ها» or one ----
  const trimList = [];
  for (const g of mine) {
    const t = P.normalizeText(g.trim);
    let x = trimList.find((y) => y.key === t);
    if (!x) trimList.push((x = { key: t, label: g.trim || 'بدون تیپ', n: 0 }));
    x.n += g.total;
  }
  trimList.sort((a, b) => b.n - a.n);
  const askedTrim = params.get('trim') || '';
  const trimKey = trimList.some((t) => t.key === askedTrim) ? askedTrim : '';
  const goTrim = (t) => setParam({ trim: t, cy: '' }); // keeps the mileage and the chart view
  const trimBtn = (t) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(t.key === trimKey), onclick: () => goTrim(t.key) }, t.label, h('small', null, fa(t.n)));
  const trimChips = trimList.length > 1 ? h('div', { class: 'quick trims' },
    h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(!trimKey), onclick: () => goTrim('') }, 'همهٔ تیپ‌ها', h('small', null, fa(trimList.reduce((s, t) => s + t.n, 0)))),
    // the 5 with most ads (and the chosen one); the rest behind a button
    trimList.filter((t, i) => i < 5 || t.key === trimKey).map(trimBtn),
    trimList.length > 5 ? h('button', { class: 'chip-btn more', type: 'button', onclick: (e) => { e.currentTarget.replaceWith(...trimList.filter((t, i) => i >= 5 && t.key !== trimKey).map(trimBtn)); } }, `${fa(trimList.length - 5 - (trimList.findIndex((t) => t.key === trimKey) >= 5 ? 1 : 0))} تیپ دیگر`) : null) : null;
  const shown = trimKey ? mine.filter((g) => P.normalizeText(g.trim) === trimKey)
    : trimList.length > 1 ? (App.guideAll || []).filter((g) => g.modelKey === modelKey) : mine;
  const label = (mine[0] || {}).label || modelKey;
  const trimName = trimKey ? trimList.find((t) => t.key === trimKey).label : trimList.length > 1 ? 'همهٔ تیپ‌ها' : (trimList[0] || {}).label;

  // ---- mileage of the car wanted: every number below is for it ----
  const kmVal = P.parseNumber(params.get('km'));
  const by = params.get('by') === 'km' ? 'km' : 'year';
  const setParam = (patch) => {
    const q = new URLSearchParams({ model: modelKey, ...(trimKey ? { trim: trimKey } : {}), ...(kmVal != null ? { km: kmVal } : {}), ...(by === 'km' ? { by } : {}), ...(params.get('cy') ? { cy: params.get('cy') } : {}), ...patch });
    for (const [k, v] of Array.from(q.entries())) if (v === '' || v == null) q.delete(k);
    location.hash = `#/prices?${q}`;
  };
  const kmIn = unitField({ suffix: 'کیلومتر', placeholder: 'مثلاً ۶۰٬۰۰۰', value: kmVal != null ? String(kmVal) : '', 'aria-label': 'کارکرد ماشین' });
  const applyKm = () => { const n = P.parseNumber(moneyDigits(kmIn.value)); setParam({ km: n != null ? String(n < 1000 && n > 0 ? n * 1000 : n) : '' }); };
  kmIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyKm(); } });
  kmIn.addEventListener('change', applyKm);
  const kmBox = h('section', { class: 'card km-box' },
    h('label', { class: 'km-field' }, h('span', null, icon('gauge', 'sm'), 'کارکرد ماشینی که می‌خواهید'), kmIn, h('small', null, 'کیلومتر')),
    h('div', { class: 'quick' },
      [[0, 'صفر'], [20000, '۲۰ هزار'], [50000, '۵۰ هزار'], [100000, '۱۰۰ هزار'], [150000, '۱۵۰ هزار']].map(([n, t]) =>
        h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(kmVal === n), onclick: () => setParam({ km: String(n) }) }, t)),
      kmVal != null ? h('button', { class: 'chip-btn more', type: 'button', onclick: () => setParam({ km: '' }) }, 'همهٔ کارکردها') : null),
    h('p', { class: 'muted km-help' }, kmVal != null
      ? `قیمت‌های زیر برای ماشینی با ${fa(Math.round(kmVal / 1000))} هزار کیلومتر حساب شده‌اند (کارکرد بیشتر، قیمت کمتر).`
      : 'کارکرد را بنویسید تا قیمت هر سال برای همان کارکرد حساب شود؛ خالی باشد، قیمت با کارکرد معمول هر سال است.'));
  const forKm = (g) => (kmVal != null && g.enough && g.medKm != null ? NojaDeals.myCarPrice(g, { mileage: kmVal, body: 'clean' }) : g);

  // ---- chart: every asking price by model year (or by mileage for one year) ----
  const chart = priceChart(modelKey, trimKey, trimList, { by, cy: Number(params.get('cy')) || 0, km: kmVal, guide: shown, setParam });

  // ---- one card per year ----
  const perTrim = (year) => trimKey || trimList.length < 2 ? [] : mine.filter((g) => g.year === year && g.enough).sort((a, b) => b.n - a.n);
  const cards = shown.slice().sort((a, b) => b.year - a.year).map((g0) => {
    const g = { ...g0, ...forKm(g0) };
    const adsHref = `#/ads?${new URLSearchParams({ stage: 'active', model: g.modelKey, ...(trimKey ? { trim: trimKey } : {}) })}`;
    const trims = perTrim(g.year).map((t) => ({ ...t, ...forKm(t) }));
    return h('section', { class: `card guide${g.enough ? '' : ' thin'}` },
      h('div', { class: 'guide-h' },
        h('b', { class: 'num' }, faYear(g.year)),
        h('small', null, `${fa(g.enough ? g.n : g.total)} آگهی`),
        g.enough && !g.sure ? h('span', { class: 'chip-status' }, 'کم‌اطمینان') : null),
      g.enough ? [
        h('div', { class: 'g-market' }, h('span', null, kmVal != null && g0.medKm != null ? `قیمت بازار با ${fa(Math.round(kmVal / 1000))} هزار کیلومتر` : 'قیمت بازار'), h('b', null, price(g.market))),
        h('div', { class: 'g-split' },
          h('div', { class: 'g-cell buy' }, h('span', null, 'خرید خوب تا'), h('b', null, price(g.buyGood))),
          h('div', { class: 'g-cell sell' }, h('span', null, 'فروش: در آگهی بنویسید'), h('b', null, price(g.sellList)))),
        h('div', { class: 'g-row' }, h('span', null, 'اگر عجله دارید، کمتر نفروشید از'), h('b', null, price(g.sellFast))),
        trims.length > 1 ? h('div', { class: 'g-trims' }, trims.map((t) => h('span', null, h('i', { style: `background:${trimColor(trimList, P.normalizeText(t.trim))}` }), h('bdi', null, t.trim || 'بدون تیپ'), ' ', h('b', { class: 'num' }, formatPrice(t.market))))) : null,
        h('div', { class: 'g-foot' },
          g.medKm != null ? h('span', null, g.medKm < 1000 ? 'بیشترشان صفر کیلومتر' : `کارکرد معمول ${fa(Math.round(g.medKm / 1000))} هزار`) : h('span'),
          h('a', { href: adsHref }, 'دیدن آگهی‌ها', icon('left', 'sm'))),
      ] : [h('p', { class: 'muted' }, `مقایسهٔ کافی نداریم (${fa(g.total)} آگهی هم‌سال؛ دست‌کم ۵ آگهی نقدی لازم است).`),
        g.nearby ? h('p', { class: 'muted approx-guide' }, `راهنمای تقریبی: میانهٔ همین مدل و تیپ در سال‌های ${faYear(g.nearby.years[0])} تا ${faYear(g.nearby.years[1])} (${fa(g.nearby.n)} آگهی) حدود ${price(g.nearby.market)} — فقط اطلاعات است.`) : null,
        g.rawYear ? fillButton({ modelKey: g.modelKey, label: g.label, trim: g.trim, trimKey: g.trimKey, year: g.rawYear }, g.total) : null]);
  });

  view.replaceChildren(h('div', { class: 'page' }, head, picker,
    h('div', { class: 'price-title' }, h('h2', null, h('bdi', null, label), trimName ? h('small', null, ' · ', h('bdi', null, trimName)) : null)),
    trimChips, kmBox, newCarCard(modelKey, trimKey), chart, modelIndexCard(modelKey), h('div', { class: 'guide-grid' }, cards), myCard));
  if (sure.length) { fillTrims(); calc(); }
}

/**
 * «قیمت روز صفر» from Bama for this model (or the chosen trim): market and factory price of
 * each trim and year, as Bama lists them that day.
 */
function newCarCard(modelKey, trimKey) {
  const rows = bamaNewPrices(modelKey).filter((r) => !trimKey || r.trimKey === trimKey);
  if (!rows.length) return null;
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.year}|${r.trim}|${r.note}`;
    const g = groups.get(k) || { year: r.year, trim: r.trim, note: r.note };
    if (r.kind === 'بازار') g.market = r; else if (r.kind === 'کارخانه') g.factory = r; else g.dealer = r;
    groups.set(k, g);
  }
  const list = Array.from(groups.values()).filter((g) => g.market || g.factory).sort((a, b) => b.year - a.year || (a.market ? a.market.price : 0) - (b.market ? b.market.price : 0));
  const at = App.bamaPrices && App.bamaPrices.at;
  return h('section', { class: 'card new-prices' },
    h('div', { class: 'card-h' }, h('h2', null, icon('trend', 'sm'), 'قیمت روز صفر کیلومتر'),
      h('small', { class: 'muted' }, `از باما${at ? ` · ${agoFa(at)}` : ''}`)),
    h('div', { class: 'np-table', role: 'table' },
      h('div', { class: 'np-row np-head', role: 'row' }, h('span', null, 'تیپ'), h('span', null, 'بازار'), h('span', null, 'کارخانه')),
      list.slice(0, 14).map((g) => h('div', { class: 'np-row', role: 'row' },
        h('span', null, h('bdi', null, g.trim || 'معمولی'), h('small', null, ` ${toFaYearShort(g.year)}${g.note ? ` · ${g.note}` : ''}`)),
        h('b', { class: 'num' }, g.market ? formatPrice(g.market.price) : '—'),
        h('span', { class: 'num muted' }, g.factory ? formatPrice(g.factory.price) : '—')))),
    h('p', { class: 'muted np-note' }, 'قیمت بازار یعنی قیمت صفرِ تحویلی امروز در بازار؛ قیمت کارخانه یعنی قیمت فروش رسمی شرکت (با ثبت‌نام و انتظار).'));
}

// Colors of the trims on the chart: fixed order (most ads first), validated palette; the rest is «سایر».
const TRIM_SLOTS = 5;
function trimColor(trimList, key) {
  const i = trimList.findIndex((t) => t.key === key);
  return i >= 0 && i < TRIM_SLOTS ? `var(--series-${i + 1})` : 'var(--series-other)';
}

/**
 * Price chart of one model: each dot is an ad's asking price (cash, last two months) by model
 * year; a line joins the middle price of each year, one line per trim (or just the chosen trim,
 * with its «خرید خوب» line dashed). Hover a dot for the ad; tap it to open the ad.
 */
function priceChart(modelKey, trimKey, trimList, opts = {}) {
  const now = Date.now();
  const every = [];
  for (const a of App.ads.values()) {
    const p = a.post;
    if (!p || a.removed || !NojaDeals.marketable(p, now)) continue;
    const m = P.modelOf(p);
    if (m.key !== modelKey) continue;
    every.push({ token: p.token, url: safeDivarUrl(p.url), year: P.shamsiYear(p.year), price: p.price, km: p.mileage, trim: P.normalizeText(m.trim), trimLabel: m.trim || 'بدون تیپ', title: p.title });
  }
  // A price far from the others of its model year, any trim («۳۰ میلیارد» typed for «۳ میلیارد»), is left out.
  const mid = new Map();
  for (const x of every) { if (!mid.has(x.year)) mid.set(x.year, []); mid.get(x.year).push(x.price); }
  for (const [k, v] of mid) mid.set(k, P.median(v));
  const pts = every.filter((x) => x.price <= mid.get(x.year) * 1.6 && x.price >= mid.get(x.year) * 0.6 && (!trimKey || x.trim === trimKey));
  if (pts.length < 3) return null;
  if (opts.by === 'km') return priceKmChart(pts, trimKey, trimList, opts);
  const years = Array.from(new Set(pts.map((x) => x.year))).sort((a, b) => a - b);
  // Far-off prices would squash the rest: the scale covers the middle 96%.
  const sorted = pts.map((x) => x.price).sort((a, b) => a - b);
  const q = (f) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * f)))];
  let lo = q(0.02);
  let hi = q(0.98);
  const pad = (hi - lo) * 0.12 || hi * 0.1;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const W = 640;
  const H = 280;
  const M = { l: 56, r: 16, t: 14, b: 30 };
  const x0 = (y) => M.l + (years.length === 1 ? (W - M.l - M.r) / 2 : ((years.indexOf(y)) / (years.length - 1)) * (W - M.l - M.r));
  const yv = (v) => M.t + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (H - M.t - M.b);
  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, attrs, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v); for (const c of kids) if (c != null) el.append(c); return el; };
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pchart-svg', role: 'img', 'aria-label': 'نمودار قیمت آگهی‌ها بر اساس سال' });
  // grid + price axis (4 steps, rounded to a nice number)
  const step = niceStep((hi - lo) / 4);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    svg.append(s('line', { x1: M.l, x2: W - M.r, y1: yv(v), y2: yv(v), class: 'pc-grid' }));
    svg.append(s('text', { x: M.l - 8, y: yv(v) + 5, class: 'pc-axis', 'text-anchor': 'end' }, priceShort(v)));
  }
  for (const y of years) svg.append(s('text', { x: x0(y), y: H - 8, class: 'pc-axis', 'text-anchor': 'middle' }, toFaYearShort(y)));
  // lines: the middle price per year, per trim (top 5 trims) or of the chosen trim
  const lineFor = (list) => years.map((y) => { const v = list.filter((x) => x.year === y).map((x) => x.price).sort((a, b) => a - b); return v.length ? [y, v[Math.floor((v.length - 1) / 2)]] : null; }).filter(Boolean);
  const series = trimKey ? [{ key: trimKey, list: pts }] : trimList.slice(0, TRIM_SLOTS).map((t) => ({ key: t.key, list: pts.filter((x) => x.trim === t.key) })).filter((x) => x.list.length >= 2);
  for (const se of series) {
    const line = lineFor(se.list);
    if (line.length < 2) continue;
    svg.append(s('polyline', { points: line.map(([y, v]) => `${x0(y)},${yv(v)}`).join(' '), class: 'pc-line', style: `stroke:${trimKey ? 'var(--series-1)' : trimColor(trimList, se.key)}` }));
  }
  if (trimKey) {
    const good = lineFor(pts).map(([y, v]) => [y, v * NojaDeals.ZONES.good]);
    if (good.length >= 2) svg.append(s('polyline', { points: good.map(([y, v]) => `${x0(y)},${yv(v)}`).join(' '), class: 'pc-line good' }));
  }
  // dots, spread a little inside their year so they do not hide each other
  const tip = h('div', { class: 'pc-tip', hidden: true });
  const wrap = h('div', { class: 'pchart-wrap' });
  const byYear = new Map();
  for (const x of pts) { if (!byYear.has(x.year)) byYear.set(x.year, []); byYear.get(x.year).push(x); }
  const span = years.length > 1 ? Math.min(28, (W - M.l - M.r) / (years.length - 1) / 3) : 40;
  for (const [y, list] of byYear) {
    list.sort((a, b) => a.price - b.price);
    list.forEach((x, i) => {
      const cx = x0(y) + (list.length > 1 ? (i / (list.length - 1) - 0.5) * span : 0);
      const dot = s('circle', { cx, cy: yv(x.price), r: 4.5, class: 'pc-dot', style: `fill:${trimKey ? 'var(--series-1)' : trimColor(trimList, x.trim)}`, tabindex: '0' });
      const show = () => {
        tip.replaceChildren(h('b', null, x.title), h('span', { class: 'num' }, `${formatPrice(x.price)} تومان`), h('span', null, `${toFaYearShort(x.year)}${x.km != null ? ` · ${fa(x.km)} کیلومتر` : ''} · ${x.trimLabel}`));
        tip.hidden = false;
        tip.classList.toggle('below', yv(x.price) < 110); // near the top: show it under the dot
        const r = wrap.getBoundingClientRect();
        const k = r.width / W;
        tip.style.left = `${Math.min(r.width - 10, Math.max(10, cx * k))}px`;
        tip.style.top = `${yv(x.price) * k}px`;
      };
      dot.addEventListener('mouseenter', show);
      dot.addEventListener('focus', show);
      dot.addEventListener('mouseleave', () => { tip.hidden = true; });
      dot.addEventListener('blur', () => { tip.hidden = true; });
      dot.addEventListener('click', () => window.open(x.url || `https://divar.ir/v/${encodeURIComponent(x.token)}`, '_blank', 'noopener'));
      svg.append(dot);
    });
  }
  wrap.append(svg, tip);
  const legend = trimKey ? h('div', { class: 'pc-legend' },
    h('span', null, h('i', { class: 'dot', style: 'background:var(--series-1)' }), 'قیمت هر آگهی'),
    h('span', null, h('i', { class: 'ln', style: 'background:var(--series-1)' }), 'قیمت وسط هر سال'),
    h('span', null, h('i', { class: 'ln dash' }), 'خرید خوب تا'))
    : h('div', { class: 'pc-legend' }, series.map((se) => h('span', null, h('i', { class: 'dot', style: `background:${trimColor(trimList, se.key)}` }), h('bdi', null, (trimList.find((t) => t.key === se.key) || {}).label))),
      trimList.length > TRIM_SLOTS ? h('span', null, h('i', { class: 'dot', style: 'background:var(--series-other)' }), 'سایر تیپ‌ها') : null);
  return h('section', { class: 'card pchart' },
    h('div', { class: 'card-h' }, h('h2', null, icon('trend', 'sm'), 'قیمت آگهی‌ها'), chartModeToggle(opts)),
    h('small', { class: 'muted pc-sub' }, `${fa(pts.length)} آگهی · قیمت به میلیارد تومان · روی هر نقطه بروید یا بزنید`),
    legend, wrap);
}

/** «بر اساس سال | بر اساس کارکرد» switch of the price chart. */
function chartModeToggle(opts) {
  if (!opts.setParam) return null;
  const btn = (v, t) => h('button', { type: 'button', 'aria-pressed': String((opts.by || 'year') === v), onclick: () => opts.setParam({ by: v === 'km' ? 'km' : '' }) }, t);
  return h('div', { class: 'seg-toggle', role: 'group', 'aria-label': 'نمودار بر اساس' }, btn('year', 'بر اساس سال'), btn('km', 'بر اساس کارکرد'));
}

/**
 * Price by mileage for one model year: a dot per ad, the market line of that year (its middle
 * price moved by the mileage slope) and its «خرید خوب» line; the chosen mileage is marked.
 */
function priceKmChart(all, trimKey, trimList, opts) {
  const counts = new Map();
  for (const x of all) if (x.km != null) counts.set(x.year, (counts.get(x.year) || 0) + 1);
  const years = Array.from(counts.entries()).filter(([, n]) => n >= 3).map(([y]) => y).sort((a, b) => b - a);
  const head = (body) => h('section', { class: 'card pchart' },
    h('div', { class: 'card-h' }, h('h2', null, icon('gauge', 'sm'), 'قیمت آگهی‌ها'), chartModeToggle(opts)), ...body);
  if (!years.length) return head([h('p', { class: 'muted' }, 'برای مقایسه با کارکرد، از هیچ سالی هنوز ۳ آگهی با کارکرد معلوم نیست.')]);
  const year = years.includes(opts.cy) ? opts.cy : years.slice().sort((a, b) => counts.get(b) - counts.get(a))[0];
  const yearChips = h('div', { class: 'quick' }, years.map((y) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(y === year), onclick: () => opts.setParam({ cy: String(y) }) }, toFaYearShort(y), h('small', null, fa(counts.get(y))))));
  const pts = all.filter((x) => x.year === year && x.km != null);
  const g = (opts.guide || []).find((x) => x.enough && P.shamsiYear(x.year) === year) || null;
  let kmHi = Math.max(...pts.map((x) => x.km), opts.km || 0);
  kmHi = niceStep(kmHi / 4) * 4 || 10000;
  const prices = pts.map((x) => x.price);
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  const pad = (hi - lo) * 0.15 || hi * 0.1;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const W = 640;
  const H = 280;
  const M = { l: 56, r: 16, t: 14, b: 30 };
  const xv = (k) => M.l + (Math.min(kmHi, Math.max(0, k)) / kmHi) * (W - M.l - M.r);
  const yv = (v) => M.t + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (H - M.t - M.b);
  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, attrs, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v); for (const c of kids) if (c != null) el.append(c); return el; };
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pchart-svg', role: 'img', 'aria-label': `نمودار قیمت آگهی‌های ${toFaYearShort(year)} بر اساس کارکرد` });
  const step = niceStep((hi - lo) / 4);
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    svg.append(s('line', { x1: M.l, x2: W - M.r, y1: yv(v), y2: yv(v), class: 'pc-grid' }));
    svg.append(s('text', { x: M.l - 8, y: yv(v) + 5, class: 'pc-axis', 'text-anchor': 'end' }, priceShort(v)));
  }
  const kStep = niceStep(kmHi / 4);
  for (let k = 0; k <= kmHi; k += kStep) svg.append(s('text', { x: xv(k), y: H - 8, class: 'pc-axis', 'text-anchor': 'middle' }, fa(Math.round(k / 1000))));
  // the market of that year at each mileage (clamped like the cards), and its good-buy line
  const at = (k) => (g && g.medKm != null ? Math.min(g.market * 1.2, Math.max(g.market * 0.8, g.market + g.perKm * (k - g.medKm))) : null);
  if (g && g.medKm != null) {
    const line = [0, kmHi / 4, kmHi / 2, (kmHi * 3) / 4, kmHi].map((k) => [k, at(k)]);
    svg.append(s('polyline', { points: line.map(([k, v]) => `${xv(k)},${yv(v)}`).join(' '), class: 'pc-line', style: 'stroke:var(--series-1)' }));
    svg.append(s('polyline', { points: line.map(([k, v]) => `${xv(k)},${yv(v * NojaDeals.ZONES.good)}`).join(' '), class: 'pc-line good' }));
  }
  if (opts.km != null) {
    svg.append(s('line', { x1: xv(opts.km), x2: xv(opts.km), y1: M.t, y2: H - M.b, class: 'pc-mark' }));
    if (at(opts.km)) svg.append(s('circle', { cx: xv(opts.km), cy: yv(at(opts.km)), r: 6, class: 'pc-mark-dot' }));
  }
  const tip = h('div', { class: 'pc-tip', hidden: true });
  const wrap = h('div', { class: 'pchart-wrap' });
  for (const x of pts) {
    const cx = xv(x.km);
    const dot = s('circle', { cx, cy: yv(x.price), r: 4.5, class: 'pc-dot', style: `fill:${trimKey ? 'var(--series-1)' : trimColor(trimList, x.trim)}`, tabindex: '0' });
    const show = () => {
      tip.replaceChildren(h('b', null, x.title), h('span', { class: 'num' }, `${formatPrice(x.price)} تومان`), h('span', null, `${fa(x.km)} کیلومتر · ${x.trimLabel}`));
      tip.hidden = false;
      tip.classList.toggle('below', yv(x.price) < 110);
      const r = wrap.getBoundingClientRect();
      const k = r.width / W;
      tip.style.left = `${Math.min(r.width - 10, Math.max(10, cx * k))}px`;
      tip.style.top = `${yv(x.price) * k}px`;
    };
    dot.addEventListener('mouseenter', show);
    dot.addEventListener('focus', show);
    dot.addEventListener('mouseleave', () => { tip.hidden = true; });
    dot.addEventListener('blur', () => { tip.hidden = true; });
    dot.addEventListener('click', () => window.open(x.url || `https://divar.ir/v/${encodeURIComponent(x.token)}`, '_blank', 'noopener'));
    svg.append(dot);
  }
  wrap.append(svg, tip);
  const perK = g && g.medKm != null ? Math.round((-g.perKm * 10000) / 1e6) : null;
  return head([
    h('small', { class: 'muted pc-sub' }, `مدل ${toFaYearShort(year)} · ${fa(pts.length)} آگهی · قیمت به میلیارد تومان، کارکرد به هزار کیلومتر`),
    yearChips,
    h('div', { class: 'pc-legend' },
      h('span', null, h('i', { class: 'dot', style: 'background:var(--series-1)' }), 'قیمت هر آگهی'),
      g && g.medKm != null ? h('span', null, h('i', { class: 'ln', style: 'background:var(--series-1)' }), 'قیمت بازار با هر کارکرد') : null,
      g && g.medKm != null ? h('span', null, h('i', { class: 'ln dash' }), 'خرید خوب تا') : null,
      opts.km != null ? h('span', null, h('i', { class: 'ln mark' }), `کارکرد شما: ${fa(Math.round(opts.km / 1000))} هزار`) : null),
    wrap,
    perK ? h('p', { class: 'muted pc-sub' }, `در این سال، هر ۱۰ هزار کیلومتر کارکرد بیشتر حدود ${fa(perK)} میلیون تومان از قیمت کم می‌کند.`) : null,
    !trimKey && trimList.length > 1 ? h('p', { class: 'muted pc-sub' }, 'رنگ هر نقطه تیپ آن است؛ تیپ‌ها قیمت‌های متفاوتی دارند. برای مقایسهٔ دقیق‌تر با کارکرد، بالای صفحه یک تیپ را انتخاب کنید.') : null,
  ]);
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
/** Axis label in billions: 3_450_000_000 → «۳٫۴۵» (the unit is in the chart's title). */
function priceShort(v) {
  return (v / 1e9).toLocaleString('fa-IR', { maximumFractionDigits: 2 });
}
function toFaYearShort(y) { return fa(y).replace(/٬/g, ''); }

/** The ad numbers that used to be the dashboard (online panel): the same cards, folded away on the «آگهی‌ها» page. */
let adStatsOpen = false;
function adStats() {
  if (!allAds().length) return null;
  const inner = h('div');
  const fill = () => {
    renderDashboard(inner);
    inner.querySelector('.page-head')?.remove();
  };
  const box = h('details', { class: 'ad-stats', open: adStatsOpen || null, ontoggle: () => { adStatsOpen = box.open; if (box.open && !inner.firstChild) fill(); } }, h('summary', { class: 'btn sm' }, 'آمار آگهی‌ها'), inner);
  if (adStatsOpen) fill();
  return box;
}

/** «تماس‌های امروز»: the lead calls of today's queue, above the seller calls of the ads. */
function leadCallsCard() {
  const card = h('section', { class: 'card', 'data-card': 'lead-calls' }, h('div', { class: 'card-h' }, h('h2', null, 'تماس با لیدها'), h('a', { class: 'link', href: '#/leads' }, 'صف کامل')), h('div', { class: 'skeleton' }));
  api('/api/leads').then((r) => {
    const leads = (r.leads || []).filter((l) => !l.deleted);
    const due = L.queue(leads, L.buildPlans(leads, Date.now()), Date.now()).due;
    card.lastChild.replaceWith(due.length
      ? pagedList('items', due, (l) => h('li', { class: 'item' }, h('a', { class: 'item-main', href: `#/leads?id=${encodeURIComponent(l.id)}` }, h('b', null, l.name || l.phone || 'بی‌نام'), h('small', null, l.urgentWhy || L.stageLabel(l)))), 8, 'leadCalls')
      : h('p', { class: 'muted empty-line' }, 'برای امروز تماس لیدی نمانده.'));
  }).catch((e) => card.lastChild.replaceWith(h('p', { class: 'muted' }, e.message)));
  return card;
}

function renderAds(view, params) {
  const rawView = params.get('view') === 'sold' ? 'archive' : params.get('view'); // «حذف‌شده از سایت» is now inside the archive
  const viewName = AD_VIEWS[rawView] ? rawView : null;
  const tab = viewName ? null : (params.get('stage') || 'active');
  const searchKey = params.get('search') || '';
  const pick = { brand: params.get('brand') || '', model: params.get('model') || '', trim: params.get('trim') || '', year: Number(params.get('year')) || 0, origin: params.get('origin') || '', body: params.get('body') || '' };
  const period = reviewPeriod();
  const city = reviewCity();
  const sKeys = searchKeysOf(searchKey);
  const inSearch = (a) => (!sKeys || a.searches.some((k) => sKeys.has(k))) && inPeriod(a, period) && inCity(a, city);
  const inModel = (a) => carPicked(a, pick);
  const ads = allAds().filter(inSearch);
  // Switching tabs keeps the chosen car; choosing a car keeps the tab.
  const nav = (patch) => {
    const keep = { ...(searchKey ? { search: searchKey } : {}), ...pick };
    const q = new URLSearchParams(Object.entries({ ...keep, ...patch }).filter(([, v]) => v));
    location.hash = `#/ads?${q}`;
  };
  const here = viewName ? { view: viewName } : { stage: tab };
  const strip = h('div', { class: 'models-wrap' });
  const drawStrip = () => strip.replaceChildren(carPicker({
    ads: allAds().filter(inSearch).filter((a) => adTabMatch(adFlags(a), tab, viewName)),
    sel: pick,
    go: (p) => nav({ ...here, ...p }),
    extra: (m) => h('a', { class: 'chip-btn', href: `#/prices?model=${encodeURIComponent(m.key)}` }, icon('trend', 'sm'), `قیمت‌یاب ${m.label}`),
  }));
  refreshModelStrip = drawStrip;

  const tabs = h('div', { class: 'stage-tabs', role: 'tablist' },
    AD_TABS.map(([k, label]) => {
      const n = ads.filter((a) => adTabMatch(adFlags(a), k)).length;
      return h('button', { role: 'tab', type: 'button', 'aria-selected': String(tab === k), onclick: () => nav({ stage: k }) },
        label, h('small', { class: 'num' }, fa(n)));
    }));
  const quick = h('div', { class: 'quick' }, Object.entries(AD_VIEWS).map(([k, label]) => {
    const n = ads.filter((a) => adTabMatch(adFlags(a), null, k)).length;
    return h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(viewName === k), onclick: () => (viewName === k ? nav({}) : nav({ view: k })) },
      k === 'calls' ? icon('phone', 'sm') : k === 'drops' ? icon('trend', 'sm') : icon('alert', 'sm'), label, h('small', null, fa(n)));
  }));
  const searchSel = searchSelect(searchKey, (v) => {
    const q = new URLSearchParams(params); if (v) q.set('search', v); else q.delete('search'); location.hash = `#/ads?${q}`;
  }, true);

  const calls = viewName === 'calls'; // its own page in the menu: one filter row, nothing said twice
  const box = h('div', { class: calls ? 'calls-run' : null });
  const controls = [citySelect(() => render()), periodSelect(() => render()), searchSel,
    h('a', { class: 'btn', href: '#/search' }, icon('plus', 'sm'), 'جستجوی جدید')];
  view.replaceChildren(h('div', { class: 'page wide' }, calls
    ? [h('div', { class: 'filters-row calls-filters' }, quick, controls), App.host && can('leads.view') ? leadCallsCard() : null, box]
    : [pageHead('پیگیری آگهی‌ها', 'هر آگهی را مثل یک لید پیگیری کنید: تماس، قرار بازدید، یادداشت.', controls), App.host ? adStats() : null, tabs, quick, strip, box]));
  if (!calls) drawStrip();

  const title = viewName ? AD_VIEWS[viewName] : (AD_TABS.find((t) => t[0] === tab) || [null, ''])[1];
  if (viewName === 'archive') {
    archiveTable(box, () => allAds().filter(inSearch).filter(inModel).filter((a) => adTabMatch(adFlags(a), null, 'archive')));
    return;
  }
  mountBrowser({
    root: box,
    key: `ads.${calls ? 'calls.' : ''}${searchKey || 'all'}`, // hidden filters of the other tabs never apply here
    lifeFilter: tab !== 'sold',
    criteria: {},
    // isNew / priceChange belong to a single run; here the stage tabs say what is new.
    getPosts: () => allAds().filter(inSearch).filter(inModel).filter((a) => adTabMatch(adFlags(a), tab, viewName))
      .sort((x, y) => (y.firstSeenAt || 0) - (x.firstSeenAt || 0) || (x.post.order || 0) - (y.post.order || 0))
      .map((a, i) => ({ ...a.post, isNew: false, priceChange: null, order: i })),
    title: (n) => (calls ? `${fa(n)} آگهی` : `${title} — ${fa(n)} آگهی`),
    emptyTitle: viewName === 'calls' ? 'برای امروز تماسی نیست' : 'آگهی‌ای در این بخش نیست',
    emptyText: viewName === 'calls' ? 'با «جواب نداد» یا یادآوری تماس، آگهی‌ها اینجا می‌آیند.' : '',
  });
  if (viewName === 'calls') { B.sort = 'next-call'; renderResults(); }
  const open = params.get('open');
  if (open) setTimeout(() => openDrawer(open), 50);
}

// =========================================================
// New search
// =========================================================
// =========================================================
// Runs (history)
// =========================================================
/** «کپچا و محدودیت‌ها»: every captcha / «درخواست زیاد» and how busy the bot was just before. */
function blocksCard() {
  const box = h('section', { class: 'card', hidden: true });
  api('/api/blocks').then(({ blocks }) => {
    const WHERE = { ad: 'صفحهٔ آگهی', list: 'فهرست جستجو', other: 'صفحهٔ دیگر' };
    const HOW = { user: 'خودتان حل کردید', timeout: 'ربات ۵ دقیقه صبر کرد', stop: 'جستجو متوقف شد', auto: 'خودش رفع شد' };
    const week = blocks.filter((b) => Date.now() - b.t < 7 * DAY).length;
    const avg = (k) => (blocks.length ? Math.round(blocks.reduce((x, b) => x + (b[k] || 0), 0) / blocks.length) : 0);
    box.hidden = false;
    box.replaceChildren(
      h('div', { class: 'card-h' }, h('h2', null, icon('shield', 'sm'), 'کپچا و محدودیت‌ها'),
        h('span', { class: 'chip-status' }, blocks.length ? `${fa(week)} بار در ۷ روز اخیر` : 'تا حالا نبوده')),
      ...(blocks.length ? [
        h('p', { class: 'muted', style: 'margin:0 0 8px' },
          `به‌طور میانگین وقتی سایت تأیید خواسته، ربات در یک ساعت قبلش ${fa(avg('views1h'))} آگهی و در ۲۴ ساعت قبلش ${fa(avg('views24h'))} آگهی باز کرده بود.`),
        h('ul', { class: 'items' }, blocks.slice(-15).reverse().map((b) => h('li', { class: 'item' },
          h('div', { class: 'item-main' },
            h('b', null, `${dateTimeFa(b.t)} · ${WHERE[b.where] || b.where}`),
            h('small', null, [
              `یک ساعت قبلش ${fa(b.views1h)} آگهی`, `۲۴ ساعت قبلش ${fa(b.views24h)}`,
              `${fa(b.runMinutes)} دقیقه بعد از شروع جستجو`, b.sinceLastBlockMin != null ? `${fa(b.sinceLastBlockMin)} دقیقه بعد از کپچای قبلی` : null,
              HOW[b.resolved] || '',
            ].filter(Boolean).join(' · ')))))),
      ] : [h('p', { class: 'muted empty-line' }, 'هر بار سایت کپچا یا «درخواست زیاد» نشان دهد، اینجا ثبت می‌شود تا الگوی سایت معلوم شود.')]));
  }).catch(() => {}); // the online panel has no captcha log (it is kept on the PC)
  return box;
}

// ---------- daily automatic check of a saved search ----------
const hourFa = (hr) => `ساعت ${fa(hr)}${hr < 12 ? ' صبح' : hr < 17 ? ' بعدازظهر' : ' شب'}`;
function autoLabel(a) { return `هر روز از ${hourFa(a.hour)}${a.full ? ' · همهٔ آگهی‌ها' : ''}`; }

function autoDialog(s, done) {
  const a = { on: true, hour: 9, full: false, ...(s.auto || {}) };
  if (!s.auto) a.on = true;
  const on = h('input', { type: 'checkbox', checked: a.on });
  const hour = h('select', { 'aria-label': 'ساعت' }, Array.from({ length: 18 }, (_, i) => i + 6).map((hr) => h('option', { value: hr, selected: hr === a.hour }, hourFa(hr))));
  const mode = (full, title, note) => h('label', { class: 'check mode' }, h('input', { type: 'radio', name: 'automode', value: full ? 'full' : 'new', checked: a.full === full }),
    h('span', null, h('b', null, title), h('small', null, note)));
  const opts = h('div', { class: 'auto-opts' },
    h('label', { class: 'field-inline' }, 'از', hour, 'به بعد'),
    mode(false, 'فقط آگهی‌های جدید', 'سریع؛ آگهی‌هایی که پیگیری می‌کنید هم دوباره دیده می‌شوند.'),
    mode(true, 'همهٔ آگهی‌های بازه', 'کندتر؛ تغییر قیمت و فروش‌رفته‌ها را هم پیدا می‌کند.'));
  const sync = () => { opts.hidden = !on.checked; };
  on.addEventListener('change', sync);
  sync();
  openDialog('بررسی خودکار روزانه', h('div', { class: 'auto-dialog' },
    h('p', { class: 'muted' }, describeCriteria(s.criteria)),
    h('label', { class: 'check' }, on, 'هر روز خودش بررسی کند'),
    opts,
    h('p', { class: 'muted small' }, 'کامپیوتر و ربات باید روشن باشند؛ اگر خاموش بود، با روشن شدن انجام می‌شود.')),
  (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      const body = { key: s.key, on: on.checked, hour: Number(hour.value), full: !!opts.querySelector('input[value=full]').checked };
      try {
        const r = await api('/api/search-auto', { method: 'POST', body });
        s.auto = r.auto;
        close();
        toast(r.auto.on ? `از این به بعد ${autoLabel(r.auto)} بررسی می‌شود.` : 'بررسی خودکار خاموش شد.');
        done();
      } catch (e) { toast(e.message, 'err'); }
    } }, 'ذخیره'),
  ]);
}

// ---------- delete one saved search (ads stay) ----------
/** The saved searches made by «تکمیل آمار این مدل». */
const fillSearches = () => (App.searches || []).filter((s) => s.criteria && s.criteria.fill);
/** Deletes them all at once (their ads stay; one that is running now is left, with a message). */
async function deleteFillSearches(done) {
  const list = fillSearches();
  if (!list.length || !window.confirm(`${fa(list.length)} جستجوی «تکمیل آمار» حذف شود؟ آگهی‌هایشان پاک نمی‌شود.`)) return;
  let gone = 0; let busy = 0;
  for (const s of list) {
    try { await api('/api/search-delete', { method: 'POST', body: { key: s.key } }); gone++; } catch (_) { busy++; }
  }
  toast(`${fa(gone)} جستجو حذف شد${busy ? `؛ ${fa(busy)} تا پایان اجرا مانده است` : ''}.`);
  await Promise.all([App.refreshAds(true), App.refreshState()]);
  done();
}

function deleteSearchDialog(s, done) {
  // Only the search goes; no ad is deleted (they stay for the price analysis).
  const runs = h('input', { type: 'checkbox' });
  openDialog('حذف جستجو', h('div', { class: 'auto-dialog' },
    h('p', null, h('b', null, describeCriteria(s.criteria))),
    h('p', { class: 'muted' }, 'فقط خودِ این جستجو پاک می‌شود و دیگر در بررسی‌های خودکار اجرا نمی‌شود. هیچ آگهی‌ای حذف نمی‌شود؛ آگهی‌ها، تاریخچهٔ قیمت و پیگیری‌ها برای تحلیل قیمت می‌مانند.'),
    h('label', { class: 'check' }, runs, 'تاریخچهٔ اجراهای این جستجو هم پاک شود')),
  (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      try {
        await api('/api/search-delete', { method: 'POST', body: { key: s.key, withRuns: runs.checked } });
        close();
        toast('جستجو پاک شد.');
        await Promise.all([App.refreshAds(true), App.refreshState()]);
        done();
      } catch (e) { toast(e.message, 'err'); }
    } }, icon('trash', 'sm'), 'حذف'),
  ]);
}

// ---------- delete every saved search («حذف همهٔ جستجوها») ----------
// On the PC panel and in the online panel alike; the other side does the same at the next sync.
function deleteAllSearchesButton(done) {
  return h('button', { class: 'btn danger sm', type: 'button', onclick: () => deleteAllSearchesDialog(done) }, icon('trash', 'sm'), 'حذف همهٔ جستجوها');
}

function deleteAllSearchesDialog(done) {
  const n = App.searches.length;
  const queued = (App.queue || []).length;
  const running = typeof liveIds === 'function' ? liveIds().length : (App.state.busy ? 1 : 0);
  const runs = h('input', { type: 'checkbox' });
  const word = h('input', { type: 'text', autocomplete: 'off', placeholder: 'حذف', 'aria-label': 'برای تأیید، کلمهٔ حذف را بنویسید' });
  const go = h('button', { class: 'btn danger', type: 'button', disabled: true }, icon('trash', 'sm'), 'حذف همه');
  word.addEventListener('input', () => { go.disabled = word.value.trim() !== 'حذف'; });
  const close = openDialog('حذف همهٔ جستجوها', h('div', { class: 'auto-dialog' },
    h('p', null, h('b', null, `${fa(n)} جستجوی ذخیره‌شده پاک می‌شود${queued ? ` و ${fa(queued)} جستجوی در نوبت هم برداشته می‌شود` : ''}.`)),
    running ? h('p', { class: 'muted' }, 'جستجویی که الان در حال اجراست اول متوقف می‌شود و بعد پاک می‌شود.') : null,
    h('p', { class: 'muted' }, 'آگهی‌ها، تاریخچهٔ قیمت، پیگیری‌ها، یادداشت‌ها، قرارهای بازدید و یادآوری‌ها سالم می‌مانند. آگهی‌هایی که پیگیری می‌کنید مثل قبل روزی یک بار بررسی می‌شوند.'),
    h('label', { class: 'check' }, runs, 'تاریخچهٔ اجراها هم پاک شود'),
    h('label', { class: 'field' }, h('span', null, 'برای تأیید، کلمهٔ «حذف» را بنویسید'), word)),
  (closeIt) => [h('button', { class: 'btn', type: 'button', onclick: closeIt }, 'انصراف'), go]);
  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      const r = await api('/api/search-delete-all', { method: 'POST', body: { confirm: word.value.trim(), withRuns: runs.checked } });
      close();
      const count = r.waiting ? (r.count || n) : (r.removed != null ? r.removed : n);
      toast(r.waiting
        ? `جستجوی در حال اجرا متوقف می‌شود و بعد ${fa(count)} جستجو حذف می‌شود. از تنظیمات ← پشتیبان قابل برگشت است`
        : `${fa(count)} جستجو حذف شد. از تنظیمات ← پشتیبان قابل برگشت است`);
      await Promise.all([App.refreshAds(true), App.refreshState()]);
      if (done) done();
    } catch (e) { toast(e.message, 'err'); go.disabled = word.value.trim() !== 'حذف'; }
  });
}

function renderRuns(view) {
  const runs = App.state.runs || [];
  // Divar and Bama can run together: one «الان» card each
  const ids = typeof liveIds === 'function' ? liveIds() : (App.state.busy ? [App.state.busy] : []);
  const busyId = ids[0] || null;
  const currents = ids.map((id) => (typeof liveRun === 'function' && liveRun(id)) || runs.find((r) => r.id === id) || { id });
  const queue = App.queue || [];
  const redraw = async () => { await App.refreshState(); if (PAGE.name === 'runs') renderRuns(view); };
  const site = (c) => { const k = c && SITE_FA[c.source] ? c.source : 'divar'; return h('span', { class: `src-tag ${k}` }, SITE_FA[k]); };
  const where = (c) => [c && c.cities ? citiesText(c.cities) : c && c.city && CITY_NAME[c.city] ? CITY_NAME[c.city] : '', c && c.maxAds ? `تا ${fa(c.maxAds)} آگهی` : ''].filter(Boolean).join(' · ');

  // ---- 1. now ----
  const NOW = { starting: 'در حال شروع', 'waiting-login': 'منتظر ورود شما به سایت آگهی‌ها', collecting: 'در حال جمع کردن فهرست آگهی‌ها', reading: 'در حال خواندن آگهی‌ها',
    resting: 'استراحت کوتاه (مثل یک آدم)', blocked: 'منتظر شما — سایت سؤال امنیتی پرسیده', paused: 'مکث کرده' };
  const nowCardFor = (cur) => {
    const c = cur.criteria || {};
    const total = cur.toVisit || 0;
    const done = cur.stats ? cur.stats.opened || 0 : 0;
    const paused = cur.status === 'paused';
    const control = (action) => sendRun(cur.id, action, cur.status);
    const pend = SENT.get('stopall') || SENT.get(`run:${cur.id}`);
    return h('section', { class: 'card run-now' },
      h('div', { class: 'run-now-h' }, h('span', { class: `live-pulse${paused ? ' off' : ''}`, 'aria-hidden': 'true' }), h('b', null, 'الان'), site(c),
        h('span', { class: 'run-state' }, NOW[cur.status] || 'در حال کار')),
      h('h2', { class: 'run-now-title' }, describeCriteria(c)),
      where(c) ? h('small', { class: 'muted' }, where(c)) : null,
      cur.message ? h('p', { class: 'run-now-msg' }, cur.message, cur.activity ? [' — ', h('bdi', null, `«${cur.activity}»`)] : null) : null,
      total ? h('div', { class: 'run-progress' },
        h('div', { class: 'live-progress' }, h('span', { style: `width:${Math.min(100, Math.round((done / total) * 100))}%` })),
        h('small', { class: 'num' }, `${fa(done)} از ${fa(total)} آگهی`)) : null,
      cur.stats ? h('div', { class: 'run-stats' },
        h('span', null, h('b', { class: 'num' }, fa(cur.stats.newAds || 0)), ' آگهی جدید'),
        cur.stats.priceChanged ? h('span', null, h('b', { class: 'num' }, fa(cur.stats.priceChanged)), ' تغییر قیمت') : null) : null,
      h('div', { class: 'run-actions' },
        pend ? [waitBtn(pend.label), h('a', { class: 'btn ghost', href: `#/run/${encodeURIComponent(cur.id)}` }, 'دیدن آگهی‌های این جستجو')] : [
        h('button', { class: 'btn danger', type: 'button', onclick: () => control(cur.status === 'collecting' ? 'cancel' : 'stop') }, icon('stop', 'sm'), 'توقف این جستجو'),
        paused ? h('button', { class: 'btn', type: 'button', onclick: () => control('resume') }, icon('play', 'sm'), 'ادامه')
          : h('button', { class: 'btn', type: 'button', onclick: () => control('pause') }, icon('pause', 'sm'), 'مکث'),
        h('a', { class: 'btn ghost', href: `#/run/${encodeURIComponent(cur.id)}` }, 'دیدن آگهی‌های این جستجو')]),
      h('p', { class: 'muted run-note' }, cur.status === 'reading' ? '«توقف» آگهی‌ای را که باز است تمام می‌کند و بعد می‌ایستد؛ آگهی‌های خوانده‌شده می‌مانند.' : 'با «توقف»، جستجوی بعدی نوبت شروع می‌شود.'));
  };
  let nowCard;
  // «توقف همه»: the queue is emptied first (so nothing starts next), then every running search stops
  const stopAll = () => {
    if (!confirm(`همهٔ جستجوهای در حال انجام${queue.length ? ` و ${fa(queue.length)} جستجوی نوبت` : ''} متوقف شوند؟`)) return;
    sendOnce('stopall', { label: 'در حال توقف…', done: () => !liveIds().length && !(App.queue || []).length }, async () => {
      if (queue.length) await api('/api/queue', { method: 'DELETE' });
      for (const cur of currents) await api(`/api/runs/${encodeURIComponent(cur.id)}/${cur.status === 'collecting' ? 'cancel' : 'stop'}`, { method: 'POST' }).catch(() => {});
      toast('ربات می‌ایستد؛ آگهی‌ای را که باز است تمام می‌کند و بعد متوقف می‌شود.');
    });
  };
  if (currents.length) {
    nowCard = [h('div', { class: 'stop-all' },
      h('span', { class: 'muted' }, `${fa(currents.length)} جستجو در حال انجام${queue.length ? ` · ${fa(queue.length)} در نوبت` : ''}`),
      SENT.has('stopall') ? waitBtn('در حال توقف…', 'danger') : h('button', { class: 'btn danger', type: 'button', onclick: stopAll }, icon('stop', 'sm'), 'توقف همه')),
    ...currents.map(nowCardFor)];
  } else {
    const off = App.host && !App.bot.online;
    nowCard = h('section', { class: 'card run-now idle' },
      h('div', { class: 'run-now-h' }, h('span', { class: 'live-pulse off', 'aria-hidden': 'true' }), h('b', null, off ? 'ربات خاموش است' : 'ربات بیکار است')),
      h('p', { class: 'muted' }, off ? 'کامپیوتر ربات روشن نیست؛ جستجوهای نوبت با روشن شدنش شروع می‌شوند.' : queue.length ? 'جستجوی بعدی نوبت تا چند ثانیهٔ دیگر شروع می‌شود.' : 'جستجویی در نوبت نیست.'),
      null);
  }

  // ---- 2. waiting, in order ----
  const place = (id) => (App.queue || []).findIndex((x) => x.id === id);
  const move = (q, to) => {
    const was = place(q.id);
    sendOnce(`q:${q.id}`, { label: 'در حال ارسال…', done: () => place(q.id) !== was }, () => api(`/api/queue/${encodeURIComponent(q.id)}/move`, { method: 'POST', body: { to } }));
  };
  const remove = (q) => sendOnce(`q:${q.id}`, { label: 'در حال ارسال…', done: () => place(q.id) < 0 }, () => api(`/api/queue/${encodeURIComponent(q.id)}`, { method: 'DELETE' }));
  const emptyQueue = () => sendOnce('q:all', { label: 'در حال ارسال…', done: () => !(App.queue || []).length }, () => api('/api/queue', { method: 'DELETE' }));
  const waiting = (q) => {
    if (!q.sending) return null;
    const w = WAITING.get(q.id);
    return w && w.late ? h('small', { class: 'q-late' }, LATE_MSG) : h('small', { class: 'muted' }, spinner(), 'در حال ارسال به ربات…');
  };
  const queueCard = h('section', { class: 'card run-queue' },
    h('div', { class: 'card-h' }, h('h2', null, icon('clock', 'sm'), 'در نوبت', h('small', { class: 'num' }, ` ${fa(queue.length)}`)),
      SENT.has('q:all') ? waitBtn(SENT.get('q:all').label) : queue.length > 1 ? h('button', { class: 'btn sm danger-ghost', type: 'button', onclick: () => { if (confirm('همهٔ جستجوهای نوبت حذف شوند؟')) emptyQueue(); } }, icon('trash', 'sm'), 'خالی کردن نوبت') : null),
    queue.length ? h('ol', { class: 'q-list' }, queue.map((q, i) => h('li', { class: 'q-item' },
      h('span', { class: 'q-no num' }, fa(i + 1)),
      h('div', { class: 'q-main' }, h('b', null, describeCriteria(q.criteria)), h('small', { class: 'muted' }, site(q.criteria), ' ', where(q.criteria)), waiting(q)),
      h('div', { class: 'q-actions' }, SENT.has(`q:${q.id}`) || SENT.has('q:all') || SENT.has('stopall') ? waitBtn('در حال ارسال…') : [
        !q.sending && i > 0 ? h('button', { class: 'btn sm', type: 'button', title: 'اول از همه', onclick: () => move(q, 'top') }, 'اول') : null,
        !q.sending && i > 0 ? h('button', { class: 'btn sm icon-only', type: 'button', 'aria-label': 'یکی بالاتر', title: 'یکی بالاتر', onclick: () => move(q, 'up') }, '▲') : null,
        !q.sending && i < queue.length - 1 ? h('button', { class: 'btn sm icon-only', type: 'button', 'aria-label': 'یکی پایین‌تر', title: 'یکی پایین‌تر', onclick: () => move(q, 'down') }, '▼') : null,
        h('button', { class: 'btn sm icon-only danger-ghost', type: 'button', 'aria-label': 'حذف از نوبت', title: 'حذف از نوبت', onclick: () => remove(q) }, icon('x', 'sm'))]))))
      : h('p', { class: 'muted empty-line' }, 'نوبت خالی است.'),
    queue.length ? h('p', { class: 'muted run-note' }, 'ربات جستجوها را یکی‌یکی و به همین ترتیب انجام می‌دهد. با «اول» یا فلش‌ها ترتیب را عوض کنید.') : null);

  // ---- 3. done ----
  const STATUS = { done: ['تمام شد', 'ok'], stopped: ['متوقف شد', 'muted'], error: ['خطا', 'bad'] };
  const past = runs.filter((r) => !ids.includes(r.id) && !ACTIVE_RUN.includes(r.status));
  const historyCard = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('history', 'sm'), 'انجام‌شده')),
    past.length ? pagedList('items run-history', past, (r) => {
      const [label, cls] = STATUS[r.status] || [r.status, 'muted'];
      return h('li', { class: 'item' },
        h('a', { class: 'item-main', href: `#/run/${encodeURIComponent(r.id)}` },
          h('b', null, describeCriteria(r.criteria)),
          h('small', null, site(r.criteria), ` ${agoFa(r.createdAt)} · ${fa(r.read)} آگهی خوانده شد${r.newCount != null ? ` · ${fa(r.newCount)} جدید` : ''}${r.criteria && r.criteria.auto ? ' · خودکار' : ''}`)),
        h('div', { class: 'item-actions' }, h('span', { class: `run-pill ${cls}` }, label),
          r.criteria ? h('button', { class: 'btn sm', type: 'button', title: 'همین جستجو دوباره', onclick: () => rerunSearch(r.criteria) }, icon('refresh', 'sm'), 'دوباره') : null));
    }, 10, 'runs') : h('p', { class: 'muted empty-line' }, 'هنوز جستجویی تمام نشده.'));

  // ---- 4. saved searches ----
  const savedCard = App.searches.length ? h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('search', 'sm'), 'جستجوهای ذخیره‌شده'),
    h('div', { class: 'card-actions' }, fillSearches().length ? h('button', { class: 'btn sm', type: 'button', onclick: () => deleteFillSearches(() => { if (PAGE.name === 'runs') renderRuns(view); }) }, icon('trash', 'sm'), 'حذف جستجوهای «تکمیل آمار»') : null, deleteAllSearchesButton(() => { if (PAGE.name === 'runs') renderRuns(view); }))),
    pagedList('items saved-list', App.searches, (s) => h('li', { class: 'item' },
      h('a', { class: 'item-main', href: `#/ads?search=${encodeURIComponent(s.key)}` }, h('b', null, describeCriteria(s.criteria), s.criteria && s.criteria.fill ? h('span', { class: 'search-tag' }, 'تکمیل آمار') : null),
        h('small', null, `${fa(s.count)} آگهی${s.lastRunAt ? ` · آخرین بررسی ${agoFa(s.lastRunAt)}` : ''}`),
        s.auto && s.auto.on ? h('small', { class: 'auto-line' }, icon('clock', 'sm'), autoLabel(s.auto)) : null),
      h('div', { class: 'item-actions' }, s.criteria ? h('button', { class: `btn sm${s.auto && s.auto.on ? ' on' : ''}`, type: 'button', 'aria-label': 'بررسی خودکار روزانه', title: 'بررسی خودکار روزانه', onclick: () => autoDialog(s, () => renderRuns(view)) },
        icon('clock', 'sm'), 'خودکار') : null, s.criteria ? h('button', { class: 'btn sm', type: 'button', onclick: () => rerunSearch(s.criteria) },
        icon('refresh', 'sm'), 'بررسی جدیدها') : null,
      h('button', { class: 'btn danger-ghost sm', type: 'button', 'aria-label': 'حذف جستجو', title: 'حذف جستجو', onclick: () => deleteSearchDialog(s, () => renderRuns(view)) },
        icon('trash', 'sm')))), 10, 'saved')) : null;

  view.replaceChildren(h('div', { class: 'page' },
    pageHead('جستجوهای من', 'کاری که ربات الان می‌کند، جستجوهایی که در نوبت‌اند، و آن‌هایی که تمام شده‌اند.', h('a', { class: 'btn primary', href: '#/search' }, icon('plus', 'sm'), 'جستجوی جدید')),
    nowCard, queueCard, historyCard, savedCard, blocksCard()));
  // (the live bar fetches it and redraws this page when it has it)
  if (ids.some((id) => !(typeof liveRun === 'function' && liveRun(id))) && typeof updateLiveBar === 'function') updateLiveBar();
}

// =========================================================
// Live run
// =========================================================
let RUN = null;
function stopRunView() { if (RUN) { clearTimeout(RUN.timer); clearInterval(RUN.tick); } RUN = null; }

function renderRun(view, id) {
  RUN = { id, run: null, sig: '', timer: null, tick: null };
  const box = h('div', { class: 'page wide' });
  view.replaceChildren(h('section', { class: 'status', id: 'status', 'aria-live': 'polite' }), box);
  RUN.box = box;
  RUN.tick = setInterval(() => {
    if (!RUN || !RUN.run || !RUN.run.waitUntil) return;
    const el = $('#statusMeta');
    if (el) el.textContent = countdown(RUN.run.waitUntil);
  }, 1000);
  pollRun();
}

function countdown(until) {
  const s = Math.max(0, Math.round((until - Date.now()) / 1000));
  return faDigits(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
}

async function pollRun() {
  if (!RUN) return;
  clearTimeout(RUN.timer);
  const id = RUN.id;
  try {
    const run = await api(`/api/runs/${encodeURIComponent(id)}`);
    if (!RUN || RUN.id !== id) return;
    const sig = `${run.status}|${run.message}|${run.activity}|${run.items.length}|${run.posts.length}|${Object.keys(run.errors || {}).length}|${run.waitUntil}`;
    const first = !RUN.run;
    RUN.run = run;
    if (first) {
      setTitle(describeCriteria(run.criteria));
      mountBrowser({
        root: RUN.box,
        key: `run.${id}`,
        criteria: run.criteria,
        showOnlyNew: true,
        getPosts: () => (RUN && RUN.run ? App.relevantPosts(RUN.run.posts, RUN.run.criteria) : []),
        active: () => !!(RUN && RUN.run && ACTIVE_RUN.includes(RUN.run.status)),
        emptyTitle: 'آگهی‌ای خوانده نشد',
        emptyText: 'پیام بالای صفحه را ببینید.',
        below: () => runErrors(RUN.run),
      });
    }
    if (sig !== RUN.sig || first) {
      RUN.sig = sig;
      renderRunStatus();
      if (!first) refreshBrowser();
      if (!ACTIVE_RUN.includes(run.status)) { App.refreshAds(); App.refreshState(); }
    }
    if (ACTIVE_RUN.includes(run.status)) RUN.timer = setTimeout(pollRun, document.hidden ? 8000 : 1200);
  } catch (e) {
    if (!RUN) return;
    if (e.status === 404) {
      RUN.box.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, icon('alert'), h('b', null, 'این جستجو پیدا نشد'), h('a', { class: 'btn', href: '#/' }, 'بازگشت'))));
      return;
    }
    RUN.timer = setTimeout(pollRun, document.hidden ? 10000 : 3000);
  }
}

function runErrors(run) {
  const errs = Object.entries((run && run.errors) || {});
  if (!errs.length) return null;
  return h('details', { class: 'errors' }, h('summary', null, `${fa(errs.length)} آگهی باز نشد`),
    h('ul', null, errs.map(([token, msg]) => {
      const it = run.items.find((x) => x.token === token) || {};
      const url = safeDivarUrl(it.href);
      return h('li', null, `${it.title || token}: ${msg} `, url ? h('a', { href: url, target: '_blank', rel: 'noopener' }, 'باز کردن در سایت') : null);
    })));
}

/** A command for one run; the button stays «در حال …» until the run really changes. */
function sendRun(id, action, status) {
  const enough = action === 'stop' && status === 'collecting'; // «کافیه»: go on to reading
  const stopping = (action === 'stop' && !enough) || action === 'cancel';
  const done = () => {
    const run = (RUN && RUN.id === id && RUN.run) || liveRun(id) || (App.state.runs || []).find((r) => r.id === id);
    const st = run ? run.status : '';
    if (!liveIds().includes(id) && !ACTIVE_RUN.includes(st)) return true;
    if (enough) return st !== 'collecting';
    if (action === 'pause') return st === 'paused';
    if (action === 'resume') return st !== 'paused';
    if (action === 'continue') return !['waiting-login', 'blocked', 'resting'].includes(st);
    return !ACTIVE_RUN.includes(st);
  };
  return sendOnce(`run:${id}`, { stopping, label: stopping ? 'در حال توقف…' : 'در حال ارسال…', done },
    () => api(`/api/runs/${encodeURIComponent(id)}/${action}`, { method: 'POST' }));
}

function runControl(action) {
  sendRun(RUN.id, action, RUN.run && RUN.run.status).then(() => pollRun());
}

function renderRunStatus() {
  const run = RUN.run;
  const st = run.status;
  const total = run.toVisit != null ? run.toVisit : run.items.length;
  const done = run.toVisit != null ? (run.stats ? run.stats.opened : 0) : run.posts.length;
  const btn = (label, ic, onclick, cls = '') => h('button', { class: `btn sm ${cls}`, type: 'button', onclick }, ic ? icon(ic, 'sm') : null, label);
  const focus = () => api(`/api/runs/${encodeURIComponent(RUN.id)}/focus`, { method: 'POST' }).catch(() => {});
  const eta = () => {
    const s = run.stats || {};
    const remaining = Math.max(0, (run.toVisit || 0) - (s.opened || 0));
    if (!remaining) return '';
    const per = s.opened ? s.readMs / s.opened + 3500 : 14000;
    return `حدود ${fa(Math.max(1, Math.round((remaining * per) / 60000)))} دقیقه مانده`;
  };

  let ic = 'loader'; let cls = ''; let title = run.message; let sub = ''; let meta = ''; let actions = []; let pulse = true; let pct = null;
  switch (st) {
    case 'starting': title = 'در حال آماده شدن…'; break;
    case 'waiting-login':
      ic = 'login'; cls = 'attn'; pulse = false; title = 'یک بار وارد حساب سایت آگهی‌ها شوید'; sub = run.message;
      actions = [btn('نمایش پنجرهٔ سایت', 'external', focus), btn('وارد شدم', 'check', () => runControl('continue'), 'primary'), btn('لغو', null, () => runControl('stop'), 'ghost')];
      break;
    case 'collecting':
      ic = 'search'; title = 'در حال مرور نتایج سایت'; sub = run.message;
      actions = [btn('کافیه، برو سراغ آگهی‌ها', 'right', () => runControl('stop')), btn('پایان', 'stop', () => runControl('cancel'), 'ghost')];
      break;
    case 'reading':
      ic = 'car'; title = run.message; sub = run.activity ? `الان: ${run.activity}` : ''; meta = eta(); pct = total ? done / total : 0;
      actions = [btn('مکث', 'pause', () => runControl('pause')), btn('پایان', 'stop', () => runControl('stop'), 'ghost')];
      break;
    case 'resting':
      ic = 'coffee'; title = 'استراحت کوتاه'; sub = run.message; meta = run.waitUntil ? countdown(run.waitUntil) : ''; pct = total ? done / total : 0; pulse = false;
      actions = [btn('ادامه بدون استراحت', 'play', () => runControl('continue')), btn('پایان', 'stop', () => runControl('stop'), 'ghost')];
      break;
    case 'blocked':
      ic = 'alert'; cls = 'attn'; pulse = false; title = 'سایت تأیید می‌خواهد'; sub = run.message; meta = run.waitUntil ? countdown(run.waitUntil) : ''; pct = total ? done / total : 0;
      actions = [btn('نمایش پنجرهٔ سایت', 'external', focus), btn('حل شد، ادامه', 'check', () => runControl('continue'), 'primary'), btn('پایان', null, () => runControl('stop'), 'ghost')];
      break;
    case 'paused':
      ic = 'pause'; pulse = false; title = 'ربات مکث کرده'; sub = `${fa(done)} از ${fa(total)} آگهی خوانده شده`; pct = total ? done / total : 0;
      actions = [btn('ادامه', 'play', () => runControl('resume'), 'primary'), btn('پایان', 'stop', () => runControl('stop'), 'ghost')];
      break;
    case 'done': case 'stopped':
      ic = 'check'; cls = 'done'; pulse = false; pct = 1;
      sub = 'آگهی‌ها در صفحهٔ «آگهی‌ها» هم هستند؛ آنجا تماس و بازدید را ثبت کنید.';
      actions = [h('a', { class: 'btn sm primary', href: '#/ads?stage=new' }, icon('list', 'sm'), 'رفتن به پیگیری')];
      break;
    case 'error':
      ic = 'alert'; cls = 'err'; pulse = false;
      actions = [btn('دوباره امتحان کن', 'refresh', () => rerunSearch(run.criteria))];
      break;
    default:
  }
  const pend = SENT.get('stopall') || SENT.get(`run:${RUN.id}`);
  if (pend) actions = [waitBtn(pend.label)];
  if (pend && pend.stopping !== false && ACTIVE_RUN.includes(st)) {
    ic = 'loader'; pulse = true; cls = '';
    title = 'در حال توقف…';
    sub = App.host ? 'دستور توقف برای ربات روی کامپیوتر فرستاده شد؛ چند ثانیه طول می‌کشد.' : 'ربات بعد از همین لحظه متوقف می‌شود.';
  }
  const status = $('#status');
  if (!status) return;
  status.className = `status ${cls}`;
  status.replaceChildren(
    h('div', { class: 'status-inner' },
      h('span', { class: `state-icon${pulse && ACTIVE_RUN.includes(st) ? ' pulse' : ''}` }, icon(ic)),
      h('div', { class: 'text' }, h('b', null, title), sub ? h('span', null, sub) : null),
      meta ? h('div', { class: 'meta num', id: 'statusMeta' }, meta) : null,
      h('div', { class: 'actions' }, actions)),
    h('div', { class: 'bar' }, h('div', { style: `width:${pct == null ? (ACTIVE_RUN.includes(st) ? 8 : 100) : Math.round(pct * 100)}%` })));
}

// =========================================================
// Backup
// =========================================================
async function renderBackup(view) {
  if (!view) return;
  const list = h('ul', { class: 'items' }, h('li', { class: 'muted empty-line' }, 'در حال بارگذاری…'));
  const load = async () => {
    const { backups } = await api('/api/backups');
    list.replaceChildren(...(backups.length ? backups.map((b) => h('li', { class: 'item' },
      h('div', { class: 'item-main' }, b.label ? h('b', null, b.label) : null, h(b.label ? 'small' : 'b', { dir: 'ltr', class: 'num' }, b.name), h('small', null, `${new Date(b.t).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' })} · ${fa(Math.ceil(b.size / 1024))} کیلوبایت`)),
      h('div', { class: 'item-actions' }, h('a', { class: 'btn sm', href: `/api/backups/${encodeURIComponent(b.name)}`, download: b.name }, icon('download', 'sm'), 'دانلود'))))
      : [h('li', { class: 'muted empty-line' }, 'هنوز پشتیبانی نیست.')]));
  };
  const now = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    now.disabled = true;
    try { await api('/api/backups', { method: 'POST' }); toast('پشتیبان ساخته شد.'); await load(); } catch (e) { toast(e.message, 'err'); }
    now.disabled = false;
  } }, icon('database', 'sm'), 'پشتیبان همین حالا');

  const file = h('input', { type: 'file', accept: '.gz,.json,application/gzip,application/json', class: 'sr-only', id: 'restoreFile' });
  file.addEventListener('change', async () => {
    const f = file.files[0];
    if (!f) return;
    if (!confirm('همهٔ داده‌های فعلی (آگهی‌ها، یادداشت‌ها، وضعیت‌ها) با این پشتیبان جایگزین می‌شود. قبلش خودکار یک پشتیبان از وضعیت فعلی گرفته می‌شود. ادامه می‌دهید؟')) { file.value = ''; return; }
    try {
      let text;
      if (/\.gz$/i.test(f.name)) {
        const stream = f.stream().pipeThrough(new DecompressionStream('gzip'));
        text = await new Response(stream).text();
      } else text = await f.text();
      const r = await api('/api/backups/restore', { method: 'POST', body: text });
      toast(`${fa(r.count)} آگهی برگردانده شد.`);
      await App.refreshAds(true);
      await load();
    } catch (e) {
      toast(e.message, 'err');
    }
    file.value = '';
  });

  // a section of «تنظیمات»: no page of its own
  view.replaceChildren(
    h('section', { class: 'card' },
      h('div', { class: 'card-h' }, h('h2', null, icon('database', 'sm'), 'پشتیبان‌ها'),
        h('div', { class: 'card-actions' }, now, h('label', { class: 'btn', for: 'restoreFile' }, icon('upload', 'sm'), 'بارگذاری پشتیبان'), file)),
      h('p', { class: 'muted', style: 'margin:0 0 12px' }, 'هر روز خودکار یک نسخه از همهٔ آگهی‌ها، یادداشت‌ها و وضعیت‌های پیگیری گرفته می‌شود و ۳۰ روز نگه داشته می‌شود. گاهی یکی را دانلود کنید و جای دیگری (فلش یا ایمیل) نگه دارید.'),
      list),
    App.host ? updateCard() : '');
  load().catch((e) => toast(e.message, 'err'));
}

/** Online panel: install «ردیاب-آپدیت.zip» from here (like Noja), or go back to an earlier version. */
function updateCard() {
  const box = h('section', { class: 'card' });
  const verText = (v) => (v && v.builtAt ? dateTimeFa(v.builtAt) : (v && v.version) || 'نامشخص');
  const draw = async () => {
    let info;
    try {
      const r = await fetch('update.php?action=info', { cache: 'no-store' });
      info = await r.json();
      if (!r.ok) throw new Error(info.error || r.status);
    } catch (e) { box.replaceChildren(h('p', { class: 'muted' }, `به‌روزرسانی در دسترس نیست: ${e.message}`)); return; }
    const file = h('input', { type: 'file', accept: '.zip,application/zip', class: 'sr-only', id: 'updFile' });
    const post = async (fd, okText) => {
      fd.append('token', info.token);
      const r = await fetch('update.php', { method: 'POST', body: fd });
      const b = await r.json().catch(() => ({}));
      if (!r.ok || b.ok === false) throw new Error(b.error || `خطای ${r.status}`);
      toast(okText(b));
      setTimeout(() => location.reload(), 1500); // load the new panel files
    };
    file.addEventListener('change', async () => {
      const f = file.files[0];
      if (!f) return;
      if (!confirm(`«${f.name}» نصب شود؟ پیش از نصب، از فایل‌های فعلی پشتیبان گرفته می‌شود و تنظیمات و داده‌ها دست نمی‌خورند.`)) { file.value = ''; return; }
      const fd = new FormData();
      fd.append('action', 'apply');
      fd.append('pkg', f);
      try { await post(fd, (b) => `به‌روزرسانی نصب شد (${fa(b.applied)} فایل).`); } catch (e) { toast(e.message, 'err'); }
      file.value = '';
    });
    const rollback = async (b) => {
      if (!confirm(`برگشت به نسخهٔ قبل از ${b.at ? dateTimeFa(Date.parse(b.at)) : b.id}؟`)) return;
      const fd = new FormData();
      fd.append('action', 'rollback');
      fd.append('backup', b.id);
      try { await post(fd, (r) => `نسخهٔ قبل برگردانده شد (${fa(r.restored)} فایل).`); } catch (e) { toast(e.message, 'err'); }
    };
    box.replaceChildren(
      h('div', { class: 'card-h' }, h('h2', null, icon('upload', 'sm'), 'به‌روزرسانی ردیاب'),
        h('span', { class: 'chip-status' }, `نسخهٔ فعلی: ${verText(info.version)}`)),
      h('p', { class: 'muted', style: 'margin:0 0 12px' }, 'فایل «ردیاب-آپدیت.zip» را انتخاب کنید. پیش از نصب از فایل‌های فعلی پشتیبان گرفته می‌شود؛ تنظیمات و داده‌ها دست نمی‌خورند.'),
      info.zip ? h('label', { class: 'btn primary', for: 'updFile' }, icon('upload', 'sm'), 'انتخاب فایل و نصب') : h('p', { class: 'form-error' }, 'افزونهٔ Zip روی هاست فعال نیست.'),
      file,
      ...(info.backups.length ? [
        h('h3', { class: 'd-h', style: 'margin-top:16px' }, 'نسخه‌های قبلی (برای برگشت)'),
        h('ul', { class: 'items' }, info.backups.slice(0, 5).map((b) => h('li', { class: 'item' },
          h('div', { class: 'item-main' }, h('b', null, b.at ? dateTimeFa(Date.parse(b.at)) : b.id), h('small', null, `${fa(b.files || 0)} فایل`)),
          h('div', { class: 'item-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: () => rollback(b) }, icon('undo', 'sm'), 'برگشت'))))),
      ] : []));
  };
  box.append(h('p', { class: 'muted' }, 'در حال بارگذاری…'));
  draw();
  return box;
}

// =========================================================
// Settings: reminders on the phone
// =========================================================
/** PC only: connect this bot to the online panel (address + bot key from the panel's setup page). */
async function drawCloud(box) {
  if (!box) return;
  let c = await api('/api/cloud').catch(() => null);
  if (!c || !box.isConnected) return;
  const draw = () => {
    const status = !c.url ? 'وصل نیست'
      : c.lastError ? `خطا: ${c.lastError}`
        : c.lastSyncAt ? `وصل است · آخرین همگام‌سازی ${agoFa(c.lastSyncAt)}` : 'در حال اتصال…';
    const url = h('input', { name: 'url', dir: 'ltr', placeholder: 'https://radyab.car-gozin.com', value: c.url || '' });
    const key = h('input', { name: 'key', dir: 'ltr', placeholder: c.hasKey ? c.key : 'rk_…', autocomplete: 'off' });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, icon('check', 'sm'), c.url ? 'ذخیره و همگام‌سازی' : 'وصل کن');
    const form = h('form', { class: 'card', style: 'margin-bottom:16px' },
      h('div', { class: 'card-h' }, h('h2', null, icon('refresh', 'sm'), 'پنل آنلاین'),
        h('span', { class: `chip-status${c.connected ? ' on' : ''}` }, status)),
      h('p', { class: 'muted', style: 'margin:0 0 12px' }, 'با وصل کردن، آگهی‌ها و پیگیری‌ها روی پنل آنلاین هم دیده می‌شوند و از گوشی هم می‌شود جستجو خواست. حساب سایت آگهی‌ها روی همین کامپیوتر می‌ماند.'),
      h('div', { class: 'search-row two' },
        h('label', { class: 'field' }, h('span', null, 'نشانی پنل'), url),
        h('label', { class: 'field' }, h('span', null, 'کلید ربات'), key)),
      h('div', { style: 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap' }, btn,
        c.url ? h('button', { class: 'btn', type: 'button', onclick: async () => {
          if (!confirm('اتصال به پنل آنلاین قطع شود؟')) return;
          try { c = await api('/api/cloud', { method: 'POST', body: { url: '', key: '' } }); toast('اتصال قطع شد.'); draw(); } catch (e) { toast(e.message, 'err'); }
        } }, 'قطع اتصال') : null));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true;
      try {
        c = await api('/api/cloud', { method: 'POST', body: { url: url.value, key: key.value } });
        if (c.lastError) toast(c.lastError, 'err'); else toast('به پنل آنلاین وصل شد.');
      } catch (ex) { toast(ex.message, 'err'); }
      draw();
    });
    box.replaceChildren(form);
  };
  draw();
}

// ---------- daily cap of each site ----------
const CAP_SITES = ['divar', 'bama', 'hamrah', 'k45'];
const capsOf = () => ({ divar: 5000, bama: 5000, hamrah: 5000, k45: 5000, ...(App.caps || {}) });

/** «تنظیمات»: how many ad pages a day the bot may open on each site, and today's count. */
/** «تنظیمات ← ربات»: after how many days unseen an ad is «قدیمی», and then «بایگانی». */
function lifeCard() {
  const L = App.life || NojaDeals.LIFE_DEFAULT;
  const active = h('input', { type: 'number', min: 1, max: 30, step: 1, value: L.activeDays, inputmode: 'numeric', class: 'num', 'aria-label': 'روزهای فعال' });
  const old = h('input', { type: 'number', min: 2, max: 120, step: 1, value: L.oldDays, inputmode: 'numeric', class: 'num', 'aria-label': 'روزهای قدیمی' });
  const saveBtn = h('button', { class: 'btn primary', type: 'submit' }, icon('check', 'sm'), 'ذخیره');
  const form = h('form', { class: 'card caps-card', style: 'margin-bottom:16px' },
    h('div', { class: 'card-h' }, h('h2', null, icon('clock', 'sm'), 'عمر آگهی')),
    h('p', { class: 'muted', style: 'margin:0 0 12px' }, 'هر بار که ربات کارت یک آگهی را در فهرست سایت ببیند، آن آگهی «تازه دیده‌شده» می‌شود. آگهی‌ای که چند روز دیده نشود از پیشنهاد ویژه و فهرست‌ها کنار می‌رود (پاک نمی‌شود، برای تحلیل قیمت می‌ماند). آگهی‌هایی که پیگیری می‌کنید هیچ‌وقت پنهان نمی‌شوند.'),
    h('div', { class: 'cap-rows' },
      h('label', { class: 'cap-row' }, h('span', null, 'فعال: تا'), active, h('small', { class: 'muted' }, 'روز پس از آخرین دیده‌شدن')),
      h('label', { class: 'cap-row' }, h('span', null, 'قدیمی: تا'), old, h('small', { class: 'muted' }, 'روز؛ بعد از آن «بایگانی»'))),
    h('div', { class: 'form-actions' }, saveBtn));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    saveBtn.disabled = true;
    try {
      const r = await api('/api/life', { method: 'POST', body: { activeDays: Number(active.value), oldDays: Number(old.value) } });
      App.life = r.life;
      toast('ذخیره شد.');
      await App.refreshAds(true);
      form.replaceWith(lifeCard());
    } catch (err) { toast(err.message, 'err'); saveBtn.disabled = false; }
  });
  return form;
}

function capsCard() {
  const caps = capsOf();
  const by = App.state.todayBy || {};
  const inputs = {};
  const rows = CAP_SITES.map((id) => {
    inputs[id] = h('input', { type: 'number', min: 10, max: 5000, step: 10, value: caps[id], inputmode: 'numeric', class: 'num', 'aria-label': `سقف روزانهٔ ${SITE_FA[id]}` });
    const used = by[id] || 0;
    return h('label', { class: 'cap-row' },
      h('span', { class: `src-tag ${id}` }, SITE_FA[id]),
      inputs[id],
      h('small', { class: `muted num${used >= caps[id] ? ' full' : ''}` }, `امروز ${fa(used)} از ${fa(caps[id])}`));
  });
  const saveBtn = h('button', { class: 'btn primary', type: 'submit' }, icon('check', 'sm'), 'ذخیره');
  const form = h('form', { class: 'card caps-card', style: 'margin-bottom:16px' },
    h('div', { class: 'card-h' }, h('h2', null, icon('clock', 'sm'), 'سقف روزانهٔ ربات')),
    h('p', { class: 'muted', style: 'margin:0 0 12px' }, 'ربات از هر سایت در روز بیشتر از این تعداد آگهی باز نمی‌کند. هر سایت سقف خودش را دارد؛ وقتی یکی پر شد، جستجوهای همان سایت تا فردا صبر می‌کنند و بقیه کارشان را ادامه می‌دهند.'),
    h('div', { class: 'cap-rows' }, rows),
    h('div', { class: 'form-actions' }, saveBtn));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    saveBtn.disabled = true;
    const body = Object.fromEntries(CAP_SITES.map((id) => [id, Number(inputs[id].value) || 5000]));
    try {
      const r = await api('/api/caps', { method: 'POST', body });
      App.caps = r.caps;
      toast(r.later ? 'ذخیره شد؛ ربات در اولین ارتباط اعمالش می‌کند.' : 'سقف روزانه ذخیره شد.');
      form.replaceWith(capsCard());
    } catch (err) { toast(err.message, 'err'); saveBtn.disabled = false; }
  });
  return form;
}

/** One line for the dashboard: today's count of each site that opened anything (or is full). */
function todayBySiteLine() {
  const caps = capsOf();
  const by = App.state.todayBy || {};
  const parts = CAP_SITES.filter((id) => by[id]).map((id) => `${SITE_FA[id]} ${fa(by[id])} از ${fa(caps[id])}`);
  if (!parts.length) return null;
  const full = CAP_SITES.filter((id) => (by[id] || 0) >= caps[id]);
  return h('a', { class: `today-by${full.length ? ' full' : ''}`, href: '#/settings' }, icon('clock', 'sm'),
    `امروز: ${parts.join(' · ')}`, full.length ? ` — سقف ${full.map((id) => SITE_FA[id]).join('، ')} پر شده` : '');
}

/**
 * The bot's version and its remote updates (src/updater.js): what runs on the PC, the newest
 * package on the online panel, and how the last update went.
 */
function botVersionCard() {
  const u = App.state.update || null;
  const rel = App.state.release || null; // online panel only
  const verFa = (v) => (!v || v === 'dev' ? 'نسخهٔ توسعه' : v.replace(/^\d+\.\d+\.\d+-/, '').replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/, '$1/$2/$3 ساعت $4:$5'));
  const last = u && u.last;
  const lastText = !last ? null
    : last.status === 'ok' ? `آخرین آپدیت (${verFa(last.to)}) ${dateTimeFa(last.endedAt || last.at)} درست نصب شد.`
      : last.status === 'rolled-back' ? `آپدیت ${verFa(last.to)} روشن نشد و ربات خودش به نسخهٔ قبل برگشت (${dateTimeFa(last.endedAt || last.at)}).`
        : null;
  const behind = rel && rel.version && u && u.version !== rel.version;
  const status = !u ? 'ربات هنوز خبر نداده'
    : !u.enabled ? 'آپدیت خودکار خاموش است'
      : u.waiting ? 'آپدیت تازه آماده است؛ بعد از تمام شدن جستجو نصب می‌شود'
        : behind ? 'آپدیت تازه در راه است (تا چند دقیقهٔ دیگر)' : 'به‌روز است';
  return h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', null, icon('download', 'sm'), 'نسخهٔ ربات'),
      h('span', { class: `chip-status${u && u.enabled && !behind && !u.waiting ? ' on' : ''}` }, status)),
    h('p', { class: 'muted', style: 'margin:0 0 8px' }, 'ربات آپدیت‌ها را خودش از پنل آنلاین می‌گیرد و وقتی بیکار است نصب می‌کند؛ اگر نسخهٔ تازه درست روشن نشود، خودش به نسخهٔ قبل برمی‌گردد.'),
    h('ul', { class: 'items' },
      h('li', { class: 'item' }, h('div', { class: 'item-main' }, h('b', null, 'نسخهٔ ربات'), h('small', null, u ? verFa(u.version) : '—'))),
      rel ? h('li', { class: 'item' }, h('div', { class: 'item-main' }, h('b', null, 'تازه‌ترین نسخه روی پنل آنلاین'), h('small', null, rel.version ? verFa(rel.version) : 'هنوز بسته‌ای نیامده'))) : null,
      lastText ? h('li', { class: 'item' }, h('div', { class: 'item-main' }, h('small', null, lastText))) : null,
      u && u.lastError ? h('li', { class: 'item' }, h('div', { class: 'item-main' }, h('small', { class: 'form-error' }, `آخرین تلاش: ${u.lastError}`))) : null));
}

/** «تنظیمات ← ربات»: how many saved searches there are, and deleting all of them. */
function savedSearchesCard(done) {
  const n = App.searches.length;
  return h('section', { class: 'card', style: 'margin-top:16px' },
    h('div', { class: 'card-h' }, h('h2', null, icon('search', 'sm'), 'جستجوهای ذخیره‌شده')),
    h('p', { class: 'muted', style: 'margin:0 0 12px' }, n
      ? `${fa(n)} جستجوی ذخیره‌شده دارید که در بررسی صبحگاهی و بررسی خودکار اجرا می‌شوند. با حذف همه، آگهی‌ها و پیگیری‌ها سالم می‌مانند.`
      : 'جستجوی ذخیره‌شده‌ای نیست.'),
    n ? deleteAllSearchesButton(done) : null);
}

/** The bot runs out of sight (no window to close): switching it off from here. PC panel only. */
function quitCard() {
  const btn = h('button', { class: 'btn danger', type: 'button', onclick: async () => {
    if (!confirm('ربات خاموش شود؟ جستجوی در حال انجام نیمه‌کاره می‌ماند و تا روشن کردن دوباره (یا روشن شدن ویندوز) کاری انجام نمی‌شود.')) return;
    btn.disabled = true;
    try { await api('/api/quit', { method: 'POST', body: {} }); toast('ربات خاموش شد.'); } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  } }, icon('stop', 'sm'), 'خاموش کردن ربات');
  return h('section', { class: 'card', style: 'margin-top:16px' },
    h('div', { class: 'card-h' }, h('h2', null, icon('gear', 'sm'), 'ربات')),
    h('p', { class: 'muted', style: 'margin:0 0 12px' }, 'ربات پشت‌صحنه کار می‌کند و با روشن شدن ویندوز خودش شروع می‌شود؛ پنجرهٔ کروم فقط وقتی به شما نیاز است (کپچا) جلو می‌آید. برای روشن کردن دستی، فایل radyab.vbs را در پوشهٔ برنامه باز کنید.'),
    btn);
}

/** Signing in to the ads site (optional: reading ads needs no account). PC panel only. */
function siteLoginCard() {
  const on = !!App.state.loggedIn;
  return h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', null, icon('login', 'sm'), 'ورود به سایت آگهی‌ها'),
      h('span', { class: `chip-status${on ? ' on' : ''}` }, on ? 'وارد شده‌اید' : 'وارد نشده‌اید')),
    h('p', { class: 'muted', style: 'margin:0 0 12px' }, 'اختیاری است: ربات برای خواندن آگهی‌ها به حساب نیاز ندارد. با زدن دکمه، پنجرهٔ سایت جلو می‌آید و خودتان با شماره و کد پیامکی وارد می‌شوید.'),
    on ? null : h('button', { class: 'btn', type: 'button', onclick: () => { api('/api/login', { method: 'POST' }).then(() => toast('پنجرهٔ سایت باز شد؛ وارد شوید.')).catch((e) => toast(e.message, 'err')); } }, icon('login', 'sm'), 'باز کردن صفحهٔ ورود'));
}

/** «استوری روزانه»: when it is built, today's video and frames to watch and download, build again. PC only. */
async function drawStory(box) {
  if (!box) return;
  let s = await api('/api/story').catch(() => null);
  if (!box.isConnected) return;
  if (!s || !s.enabled) { box.replaceChildren(h('div', { class: 'empty' }, 'استوری فقط روی کامپیوتری که ربات روی آن است ساخته می‌شود.')); return; }
  let timer = null;
  const fileUrl = (day, f, dl) => `/api/story/${day}/${f}${dl ? '?download=1' : ''}`;
  const draw = () => {
    clearTimeout(timer);
    const hour = h('select', { 'aria-label': 'ساعت ساخت استوری', onchange: async () => {
      try { s = await api('/api/story', { method: 'POST', body: { hour: Number(hour.value) } }); toast(`از این به بعد هر روز ساعت ${faDigits(s.hour)} ساخته می‌شود.`); draw(); } catch (e) { toast(e.message, 'err'); }
    } }, Array.from({ length: 18 }, (_, i) => i + 6).map((hr) => h('option', { value: hr, selected: hr === s.hour }, `ساعت ${faDigits(hr)}`)));
    const make = h('button', { class: 'btn', type: 'button', disabled: s.busy, onclick: async () => {
      make.disabled = true;
      try { s = await api('/api/story', { method: 'POST', body: { make: true } }); toast('ساختن استوری شروع شد؛ چند دقیقه طول می‌کشد.'); draw(); } catch (e) { toast(e.message, 'err'); make.disabled = false; }
    } }, icon('refresh', 'sm'), s.busy ? 'در حال ساختن…' : 'ساختن دوبارهٔ امروز');
    const [latest, ...older] = s.days;
    const dayFa = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('fa-IR', { weekday: 'long', day: 'numeric', month: 'long' });
    box.replaceChildren(
      h('section', { class: 'card' },
        h('div', { class: 'card-h' }, h('h2', null, icon('image', 'sm'), 'استوری روزانهٔ اینستاگرام'),
          s.host ? null : h('div', { class: 'card-actions' }, make)),
        h('p', { class: 'muted', style: 'margin:0 0 12px' }, `هر روز یک ویدیوی عمودی از قیمت چند ماشین پرطرفدار، با عکس کارخانه و قیمت معمول بازار، روی کامپیوتر ربات ساخته می‌شود${s.host ? ' و چند دقیقه بعد اینجا می‌آید' : ' و به پنل آنلاین هم فرستاده می‌شود'}.`),
        s.host ? null : h('label', { class: 'field-inline' }, 'هر روز از', hour),
        s.lastError ? h('div', { class: 'crm-alert' }, icon('alert'), `ساخت آخرین استوری ناموفق بود: ${s.lastError}`) : null),
      latest ? h('section', { class: 'card story-day' },
        storyNotes(latest, s),
        h('div', { class: 'card-h' }, h('h2', null, latest.day === s.today ? 'امروز' : dayFa(latest.day)),
          latest.video ? h('a', { class: 'btn primary sm', href: fileUrl(latest.day, 'story.mp4', true) }, icon('download', 'sm'), 'دانلود ویدیو') : null),
        h('div', { class: 'story-media' },
          latest.video ? h('video', { src: fileUrl(latest.day, 'story.mp4'), controls: true, playsinline: true, preload: 'metadata' }) : h('div', { class: 'empty' }, 'ویدیو هنوز ساخته نشده.'),
          h('div', { class: 'story-frames' }, latest.frames.map((f) => h('a', { href: fileUrl(latest.day, f, true), title: 'دانلود عکس' }, h('img', { src: fileUrl(latest.day, f), alt: f, loading: 'lazy' })))))) : h('div', { class: 'empty' }, 'هنوز استوری‌ای ساخته نشده.'),
      older.length ? h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'روزهای قبل')),
        h('ul', { class: 'items' }, older.map((d) => h('li', { class: 'item' },
          h('div', { class: 'item-main' }, h('b', null, dayFa(d.day)), h('small', null, `${d.video ? 'ویدیو و ' : ''}${fa(d.frames.length)} عکس`)),
          h('div', { class: 'item-actions' }, d.video ? h('a', { class: 'btn sm', href: fileUrl(d.day, 'story.mp4', true) }, icon('download', 'sm'), 'ویدیو') : null))))) : '');
    // while it is being built, look again now and then
    if (s.busy) timer = setTimeout(async () => { if (!box.isConnected) return; s = await api('/api/story').catch(() => s); draw(); }, 8000);
  };
  draw();
}

/** The notes of a story day (meta.json): the data's date, a «stale data» warning, the cars, and the cars with no photo. */
function storyNotes(day, s) {
  const m = day.meta;
  if (!m) return null;
  const at = m.dataAt ? new Date(m.dataAt).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }) : 'نامشخص';
  const src = m.source === 'online' ? 'پنل آنلاین' : 'این کامپیوتر';
  return h('div', { class: 'story-notes' },
    m.stale ? h('div', { class: 'crm-alert' }, icon('alert'), `داده کهنه است: آخرین آگهی خوانده‌شده ${at} است (بیش از ۲ روز پیش)؛ تا ربات داده تازه نیاورد، استوری ساخته نمی‌شود.`) : null,
    h('small', { class: 'muted' }, `داده تا: ${at} — از ${src}`),
    (m.cars || []).length ? h('div', { class: 'story-cars' }, m.cars.map((c) => h('span', { class: 'pill p-nu' }, c.name, c.kind === 'fresh' ? ' · تازه' : '', c.approx ? ' · تقریبی' : '', c.hasPhoto ? '' : ' · بی‌عکس'))) : null,
    (m.cars || []).filter((c) => c.hasPhoto).map((c) => h('small', { class: 'muted' }, `عکس ${c.name}: ${{ maker: 'سازنده', commons: 'ویکی‌مدیا', ad: 'آگهی' }[c.source] || 'سازنده'}`)),
    (m.noPhoto || []).length ? h('details', null, h('summary', null, `بی‌عکس‌ها (${fa(m.noPhoto.length)})`),
      h('ul', { class: 'items' }, m.noPhoto.map((x) => h('li', { class: 'item' }, h('div', { class: 'item-main' }, h('b', null, x.name), h('small', null, `${fa(x.n)} آگهی`)))))) : null);
}

/** «استوری روزانه»: a page of its own in the menu. PC panel only. */
/** «لاگ خطا» (online panel): PHP, browser and bot errors, the same error as one row. */
function renderErrors(view) {
  if (!App.host) { view.replaceChildren(h('div', { class: 'page narrow-ish' }, pageHead('لاگ خطا', 'لاگ خطا در پنل آنلاین است.'))); return; }
  const SRC = { php: 'میزبان (PHP)', browser: 'مرورگر', bot: 'ربات' };
  const q = h('input', { type: 'search', placeholder: 'جستجو در پیام…', 'aria-label': 'جستجو' });
  const sel = h('select', { 'aria-label': 'مبدأ' }, [['', 'همهٔ مبدأها'], ['php', SRC.php], ['browser', SRC.browser], ['bot', SRC.bot]].map(([v, t]) => h('option', { value: v }, t)));
  const list = h('div', { class: 'err-list' });
  const note = h('p', { class: 'muted' });
  const when = (t) => new Date(t).toLocaleString('fa-IR', { dateStyle: 'short', timeStyle: 'short' });
  const load = async () => {
    try {
      const r = await api(`/api/errors?${new URLSearchParams({ limit: 500, source: sel.value, q: q.value.trim() })}`);
      note.textContent = `${fa(r.total)} خطا (گروه‌بندی‌شده)؛ ${fa(r.keepDays)} روز اخیر نگه داشته می‌شود. شماره، توکن آگهی و کلیدها در لاگ ذخیره نمی‌شوند.`;
      list.replaceChildren(r.errors.length ? pagedList('items', r.errors, (e) => h('li', { class: 'item err-row' },
        h('div', { class: 'item-main' },
          h('b', { dir: 'auto' }, e.message),
          h('small', null, `${SRC[e.source] || e.source}${e.path ? ` · ${e.path}${e.line ? `:${fa(e.line)}` : ''}` : ''}${e.user ? ` · ${e.user}` : ''} · اولین: ${when(e.first_at)} · آخرین: ${when(e.last_at)}`)),
        h('span', { class: 'run-pill' }, `${fa(e.n)} بار`)), 30, 'errors') : h('p', { class: 'muted empty-line' }, 'خطایی ثبت نشده.'));
    } catch (e) { note.textContent = e.message; list.replaceChildren(); }
  };
  sel.addEventListener('change', load);
  q.addEventListener('input', () => { clearTimeout(q._t); q._t = setTimeout(load, 300); });
  const clear = h('button', { class: 'btn danger-ghost sm', type: 'button', onclick: async () => {
    if (!window.confirm('همهٔ لاگ خطا پاک شود؟')) return;
    try { await api('/api/errors/clear', { method: 'POST', body: {} }); toast('لاگ خطا پاک شد.'); load(); } catch (e) { toast(e.message, 'err'); }
  } }, icon('trash', 'sm'), 'پاک کردن');
  view.replaceChildren(h('div', { class: 'page' }, pageHead('لاگ خطا', 'خطاهای میزبان، مرورگر و ربات؛ خطای مشابه یک ردیف است.'),
    h('section', { class: 'card' }, h('div', { class: 'filters-row' }, sel, q, clear), note, list)));
  load();
}

function renderStory(view) {
  const body = h('div', { class: 'settings-body' });
  view.replaceChildren(h('div', { class: 'page narrow-ish' },
    pageHead('استوری روزانه', 'ویدیو و عکس‌های امروز برای اینستاگرام؛ دانلود کنید و پست کنید.'), body));
  drawStory(body);
}

/**
 * The settings hub (#/settings?tab=<key>): a list of sections, each shown only to who may use it.
 * [key, label, icon, permissions (any), where: 'host' = online panel only, 'pc' = this PC only, href = a link to another page]
 * The old keys (bot, cloud, notify, backup, story) keep working.
 */
const SETTINGS_SECTIONS = [
  ['broker', 'اطلاعات کارگزین', 'store', ['settings.manage'], 'host'],
  ['leads', 'پیگیری لید', 'user', ['leads.settings'], 'host'],
  ['pricing', 'نرخ‌نامه و پرداخت', 'database', ['leads.settings'], 'host'],
  ['funds', 'صندوق‌ها', 'gauge', ['finance.settings'], 'host'],
  ['sources', 'منبع‌های لید', 'user', ['finance.settings'], 'host'],
  ['sms', 'پیامک', 'phone', ['settings.manage']],
  ['alerts', 'اعلان‌ها و یادآور', 'bell', []],
  ['bot', 'ربات و جستجو', 'sliders', ['market.bot']],
  ['cloud', 'پنل آنلاین', 'refresh', [], 'pc'],
  ['users', 'کاربران و نقش‌ها', 'user', ['users.manage'], 'host', '#/users'],
  ['backup', 'پشتیبان و آپدیت', 'database', ['backup.manage']],
];

async function renderSettings(view, params = new URLSearchParams()) {
  if (!view) return;
  // the online panel has no bot of its own (no «پنل آنلاین»); the PC has no users and no leads
  const sections = SETTINGS_SECTIONS.filter(([, , , perms, where]) => !(where === 'pc' && App.host) && !(where === 'host' && !App.host) && (!perms.length || canAny(perms)));
  if (!sections.length) { renderNoAccess(view); return; }
  const want = params.get('tab') === 'notify' ? 'alerts' : params.get('tab');
  const tab = (sections.find((x) => x[0] === want && !x[5]) || sections.find((x) => x[0] === 'bot') || sections.find((x) => !x[5]))[0];
  const body = h('div', { class: 'settings-body' });
  view.replaceChildren(h('div', { class: 'page set-hub' },
    h('nav', { class: 'set-list', 'aria-label': 'بخش‌های تنظیمات' }, sections.map(([id, label, ic, , , href]) =>
      h('a', { href: href || `#/settings?tab=${id}`, 'aria-current': id === tab ? 'page' : 'false' }, icon(ic, 'sm'), label))),
    body));
  if (tab === 'broker') drawBroker(body);
  else if (tab === 'leads') ldSettings(body);
  else if (tab === 'pricing') drawPricing(body);
  else if (tab === 'funds') drawFunds(body);
  else if (tab === 'sources') drawSources(body);
  else if (tab === 'sms') renderNotify(body, 'sms');
  else if (tab === 'alerts') {
    const mine = h('div'); const phone = h('div');
    body.replaceChildren(mine, phone);
    if (App.host) renderAlertsSettings(mine);
    if (!App.host || can('settings.manage')) renderNotify(phone);
  }
  else if (tab === 'bot') {
    body.replaceChildren(capsCard(), lifeCard(), dailyCheckCard(allAds().map((a) => ({ a, f: adFlags(a) }))) || '',
      botVersionCard(), savedSearchesCard(() => renderSettings(view, params)), App.host ? '' : siteLoginCard(), App.host ? '' : quitCard());
  } else if (tab === 'cloud') drawCloud(body);
  else if (tab === 'backup') renderBackup(body);
}

/** «نرخ‌نامه و پرداخت»: the price list, the company's details (printed in phase 2B) and the payment links (static URLs; the receipt is confirmed by hand). */
async function drawPricing(box) {
  if (!box) return;
  box.replaceChildren(h('div', { class: 'skeleton' }));
  let st;
  try { st = await api('/api/leads/pay-settings'); } catch (e) { if (box.isConnected) box.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
  if (!box.isConnected) return;
  const KINDS = [['fixed', 'مبلغ ثابت'], ['pct_price', 'درصد از قیمت خودرو'], ['pct_reduction', 'درصد از تخفیف گرفته‌شده']];
  const items = st.items.map((x) => ({ ...x }));
  const gws = st.gateways.map((x) => ({ ...x }));
  const co = { ...st.company };
  const itemsBox = h('div', { class: 'ld-svc' });
  const drawItems = () => itemsBox.replaceChildren(...items.map((it, i) => h('div', { class: 'crm-row price-row' },
    rowField('کد', h('input', { value: it.code, dir: 'ltr', 'aria-label': 'کد', oninput: (e) => { it.code = e.target.value; } }), 'rf-sm'),
    rowField('عنوان', h('input', { value: it.title, placeholder: 'عنوان', 'aria-label': 'عنوان', oninput: (e) => { it.title = e.target.value; } }), 'rf-grow'),
    rowField('نوع', h('select', { 'aria-label': 'نوع', onchange: (e) => { it.kind = e.target.value; it.value = ''; drawItems(); } }, KINDS.map(([k, t]) => h('option', { value: k, selected: it.kind === k || null }, t))), 'rf-kind'),
    it.kind === 'fixed' ? rowField('مبلغ', moneyField({ store: 'toman', value: it.value == null ? '' : String(it.value), placeholder: 'مبلغ', 'aria-label': 'مبلغ' }, (d) => { it.value = d; }), 'rf-money')
      : rowField('درصد', h('input', { value: it.value == null ? '' : it.value, dir: 'ltr', inputmode: 'decimal', placeholder: 'درصد', 'aria-label': 'درصد', oninput: (e) => { it.value = e.target.value; } }), 'rf-money'),
    rowField('پیش‌پرداخت', moneyField({ value: it.prepay || '', placeholder: 'پیش‌پرداخت', 'aria-label': 'پیش‌پرداخت' }, (d) => { it.prepay = d; }), 'rf-money'),
    h('label', { class: 'check', title: 'درآمدش پایهٔ سهم کارشناس نیست و هزینهٔ کارشناسی‌اش هزینهٔ مستقیم است (مثل کارنامه)' }, h('input', { type: 'checkbox', checked: it.passThrough || null, onchange: (e) => { it.passThrough = e.target.checked; } }), 'عبوری'),
    h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف', onclick: () => { items.splice(i, 1); drawItems(); } }, icon('x', 'sm')))));
  drawItems();
  const gwBox = h('div', { class: 'ld-svc' });
  const drawGw = () => gwBox.replaceChildren(...gws.map((g, i) => h('div', { class: 'crm-row' },
    h('input', { value: g.name, placeholder: 'نام درگاه', class: 'w-md', 'aria-label': 'نام', oninput: (e) => { g.name = e.target.value; } }),
    h('input', { value: g.url, dir: 'ltr', placeholder: 'https://…', class: 'w-grow', 'aria-label': 'نشانی', oninput: (e) => { g.url = e.target.value; } }),
    h('label', { class: 'check' }, h('input', { type: 'radio', name: 'gwdef', checked: g.isDefault || null, onchange: () => { gws.forEach((x) => { x.isDefault = x === g; }); } }), 'پیش‌فرض'),
    h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف', onclick: () => { gws.splice(i, 1); drawGw(); } }, icon('x', 'sm')))));
  drawGw();
  let autoLedger = !!st.autoLedger;
  const ownerOnly = can('cases.refund');
  const COMPANY = [['legalName', 'نام حقوقی'], ['regNo', 'شمارهٔ ثبت / شناسهٔ ملی'], ['representative', 'نمایندهٔ شرکت'], ['address', 'نشانی'], ['phone', 'تلفن'], ['website', 'وب‌سایت'], ['bank', 'حساب بانکی (شماره کارت / شبا و نام صاحب حساب)']];
  box.replaceChildren(
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'نرخ‌نامه')),
      h('p', { class: 'muted' }, 'هر لید خریدار یک یا چند خدمت دارد (پیش‌فرض P1). پیش‌پرداخت لید از جمع پیش‌پرداخت خدماتش حساب می‌شود.'),
      itemsBox, h('div', { class: 'card-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: () => { items.push({ code: '', title: '', kind: 'fixed', value: null, prepay: 0 }); drawItems(); } }, icon('plus', 'sm'), 'خدمت تازه'))),
    ownerOnly ? h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'دفتر مالی پرونده‌ها')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: autoLedger || null, onchange: (e) => { autoLedger = e.target.checked; } }), ' دفتر مالی خودکار برای پرونده‌های تازه'),
      h('p', { class: 'muted' }, 'پیش‌فرض خاموش است. وقتی روشن باشد، پروندهٔ تازه با دفتر مالی ساخته می‌شود و پیش‌پرداخت‌های تأییدشدهٔ لید (با تأییدکننده و تاریخ) یک‌بار وارد دفتر می‌شود. پرونده‌های موجود تغییر نمی‌کنند.')) : document.createDocumentFragment(),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'اطلاعات شرکت')), h('p', { class: 'muted' }, 'در فاز بعد روی قرارداد چاپ می‌شود.'),
      COMPANY.map(([k, t]) => h('label', { class: 'field' }, h('span', null, t), h('input', { value: co[k] || '', oninput: (e) => { co[k] = e.target.value; } })))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'لینک‌های پرداخت')),
      h('p', { class: 'muted' }, 'نشانی ثابت درگاه؛ هیچ اتصالی به درگاه نیست و رسید را مدیر دستی تأیید می‌کند. لینک پیش‌فرض در پیامک «لینک پیش‌پرداخت» می‌رود.'),
      gwBox, h('div', { class: 'card-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: () => { gws.push({ name: '', url: '', isDefault: false }); drawGw(); } }, icon('plus', 'sm'), 'درگاه'))),
    h('div', { class: 'card-actions' }, h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      try { await api('/api/leads/pay-settings', { method: 'POST', body: { items, company: co, gateways: gws, ...(ownerOnly && autoLedger !== !!st.autoLedger ? { autoLedger } : {}) } }); st.autoLedger = autoLedger; toast('ذخیره شد.'); } catch (e) { toast(e.message, 'err'); }
    } }, 'ذخیره')));
}

/** The customer SMS messages (on/off, text, optional sms.ir pattern id), shown under the sms.ir key in «پیامک». */
async function drawLeadMsgs(box) {
  let r;
  try { r = await api('/api/leads/messages'); } catch (e) { return; }
  if (!box.isConnected) return;
  const msgs = r.messages;
  const rows = Object.entries(msgs).map(([k, m]) => {
    const en = h('input', { type: 'checkbox', checked: m.enabled || null });
    const text = h('textarea', { rows: 3, maxlength: 500 }, m.text);
    const tpl = h('input', { dir: 'ltr', inputmode: 'numeric', value: m.templateId || '', placeholder: 'شناسهٔ پترن (اختیاری)' });
    return { k, en, text, tpl, node: h('div', { class: 'ld-msg' }, h('label', { class: 'check' }, en, h('b', null, m.title)), text, typeof smsPreviewNode === 'function' ? smsPreviewNode(text) : null, tpl) };
  });
  box.append(h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'پیامک‌های مشتری')),
    h('p', { class: 'muted' }, 'متغیرها: ' + r.vars.map((v) => `{${v}}`).join(' ') + ' — با پترن، متغیرها با نام بزرگ (NAME، AMOUNT، LINK…) فرستاده می‌شوند.'),
    rows.map((x) => x.node),
    h('div', { class: 'card-actions' }, h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
      const body = {}; for (const x of rows) body[x.k] = { enabled: x.en.checked, text: x.text.value, templateId: x.tpl.value };
      try { await api('/api/leads/messages', { method: 'POST', body }); toast('ذخیره شد.'); } catch (e) { toast(e.message, 'err'); }
    } }, 'ذخیره'))));
}

/** «اطلاعات کارگزین»: name and logo of the menu header, and the link-page address (only stored here). */
function drawBroker(box) {
  if (!box) return;
  const b = App.broker || { name: '', link: 'https://car-gozin.com/link', logo: '' };
  let logo = b.logo || '';
  const name = h('input', { value: b.name || '', maxlength: 60, placeholder: 'کارگزین' });
  const link = h('input', { dir: 'ltr', value: b.link || '', placeholder: 'https://car-gozin.com/link' });
  const prev = h('img', { alt: '', class: 'broker-logo', src: /^data:image\//.test(logo) ? logo : 'icons/cargozin-logo.png' });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'لوگو' });
  file.addEventListener('change', () => {
    const f = file.files && file.files[0];
    if (!f) return;
    if (f.size > 200000) { toast('لوگو باید کمتر از ۲۰۰ کیلوبایت باشد.', 'err'); file.value = ''; return; }
    const r = new FileReader();
    r.onload = () => { logo = String(r.result); prev.src = logo; };
    r.readAsDataURL(f);
  });
  const field = (l, el, help) => h('label', { class: 'field' }, h('span', null, l), el, help ? h('span', { class: 'help' }, help) : null);
  box.replaceChildren(h('section', { class: 'card' },
    h('div', { class: 'card-h' }, h('h2', null, icon('store', 'sm'), 'اطلاعات کارگزین')),
    h('p', { class: 'muted' }, 'نام و لوگو بالای منو دیده می‌شوند. اگر خالی بماند، نام و لوگوی کارگزین نشان داده می‌شود.'),
    field('نام', name),
    h('div', { class: 'field' }, h('span', null, 'لوگو'), h('div', { class: 'crm-row' }, prev, dsFilePick(file, 'انتخاب لوگو'),
      h('button', { class: 'btn sm', type: 'button', onclick: () => { logo = ''; prev.src = 'icons/cargozin-logo.png'; file.value = ''; } }, 'لوگوی پیش‌فرض'))),
    field('نشانی صفحهٔ لینک', link, 'فقط ذخیره می‌شود؛ جای دیگری از آن استفاده نمی‌شود.'),
    h('div', { class: 'card-actions' }, h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
      try {
        const r = await api('/api/me/broker', { method: 'POST', body: { name: name.value, link: link.value, logo } });
        App.broker = r.broker; applyBrand(); toast('ذخیره شد.');
      } catch (e) { toast(e.message, 'err'); }
    } }, 'ذخیره'))));
}

/** «یادآوری روی گوشی»: bale / telegram / SMS, what to send, quiet hours. */
/** «ورود دومرحله‌ای با پیامک»: the templates, the line, a test to my own number, and the switch (only after a test went through). The key is the SMS card's. */
async function smsLoginCard() {
  let st;
  try { st = await api('/api/smslogin'); } catch (_) { return null; }
  const login = h('input', { dir: 'ltr', inputmode: 'numeric', value: st.loginTemplate, placeholder: '814468', 'aria-label': 'شناسهٔ قالب ورود' });
  const alertT = h('input', { dir: 'ltr', inputmode: 'numeric', value: st.alertTemplate, placeholder: '223091', 'aria-label': 'شناسهٔ قالب اعلان' });
  const line = h('input', { dir: 'ltr', inputmode: 'numeric', value: st.line, placeholder: st.lineEffective || 'همان خط پیامک بالا', 'aria-label': 'شمارهٔ خط' });
  const redraw = (box, r) => { const next = card(r); box.replaceWith(next); };
  const card = (cur) => {
    st = cur;
    const call = async (btn, fn, ok) => { btn.disabled = true; try { const r = await fn(); toast(ok); return r; } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; } };
    const sec = h('section', { class: 'card' });
    const saveBtn = h('button', { class: 'btn', type: 'button', onclick: async (e) => { const r = await call(e.currentTarget, () => api('/api/smslogin', { method: 'POST', body: { loginTemplate: login.value, alertTemplate: alertT.value, line: line.value } }), 'ذخیره شد.'); if (r) redraw(sec, r); } }, 'ذخیره');
    const testBtn = h('button', { class: 'btn primary', type: 'button', disabled: !st.hasKey, onclick: async (e) => {
      const r = await call(e.currentTarget, async () => { await api('/api/smslogin', { method: 'POST', body: { loginTemplate: login.value, alertTemplate: alertT.value, line: line.value } }); return api('/api/smslogin/test', { method: 'POST', body: {} }); }, 'کد آزمایشی فرستاده شد؛ به گوشی‌تان رسید؟');
      if (r) redraw(sec, r.settings);
    } }, icon('bell', 'sm'), 'ارسال آزمایشی به شمارهٔ من');
    const onBox = h('input', { type: 'checkbox', checked: st.on, disabled: !st.testOk && !st.on, onchange: async (e) => { const r = await call(e.target, () => api('/api/smslogin', { method: 'POST', body: { on: e.target.checked } }), e.target.checked ? 'ورود با پیامک روشن شد.' : 'ورود با پیامک خاموش شد.'); if (r) redraw(sec, r); else e.target.checked = !e.target.checked; } });
    sec.append(h('div', { class: 'card-h' }, h('h2', null, icon('shield', 'sm'), 'ورود دومرحله‌ای با پیامک'), st.on ? h('span', { class: 'stage s-bought' }, icon('check', 'sm'), 'روشن') : h('span', { class: 'stage' }, 'خاموش')),
      h('p', { class: 'muted', style: 'margin:0 0 8px' }, 'این کلید فقط زبانهٔ «با پیامک» صفحهٔ ورود را روشن می‌کند: شمارهٔ موبایل ← کد ۴ رقمی sms.ir (۳ دقیقه، ۳ بار تلاش، ارسال دوباره بعد از ۶۰ ثانیه، ۵ پیامک در ساعت). زبانهٔ «نام کاربری و رمز» همیشه جداگانه کار می‌کند. کلید API همان کارت پیامک بالاست.'),
      h('div', { class: 'sms-grid' },
        h('label', { class: 'field' }, h('span', null, 'شناسهٔ قالب ورود (پارامتر CODE)'), login),
        h('label', { class: 'field' }, h('span', null, 'شناسهٔ قالب اعلان (پارامتر NAME؛ هنوز فرستاده نمی‌شود)'), alertT),
        h('label', { class: 'field' }, h('span', null, 'شمارهٔ خط (خالی = خط کارت پیامک)'), line),
        h('div', { class: 'crm-row' }, saveBtn, testBtn),
        h('label', { class: 'check' }, onBox, 'ورود با پیامک روشن باشد'),
        h('p', { class: 'muted', style: 'font-size:13px;margin:0' }, st.testOk ? 'آخرین ارسال آزمایشی موفق بود.' : 'روشن‌کردن فقط بعد از یک ارسال آزمایشیِ رسیده ممکن است. اگر sms.ir خراب شد و کسی نتوانست وارد شود، در config.php روی هاست خطّ RADYAB_OTP_BYPASS = true (یا فهرست نام‌های کاربری) بگذارید.')));
    return sec;
  };
  return card(st);
}

async function renderNotify(box, mode = 'notify') {
  if (!box) return;
  let s = await api('/api/settings/notify').catch(() => null);
  if (!box.isConnected) return; // the page changed while waiting
  if (!s) { box.replaceChildren(h('div', { class: 'empty' }, 'ارتباط با ربات برقرار نیست.')); return; }

  const save = async (patch, msg) => {
    try { s = await api('/api/settings/notify', { method: 'POST', body: patch }); if (msg) toast(msg); draw(); } catch (e) { toast(e.message, 'err'); }
  };
  const run = async (path, okMsg, btn) => {
    if (btn) btn.disabled = true;
    try { const r = await api(path, { method: 'POST', body: {} }); if (r && r.channel !== undefined) s = r; toast(okMsg); draw(); } catch (e) { toast(e.message, 'err'); }
    if (btn) btn.disabled = false;
  };

  function botPanel(ch) {
    const app = ch === 'bale' ? 'بله' : 'تلگرام';
    const cfg = s[ch];
    const token = h('input', { dir: 'ltr', placeholder: cfg.hasToken ? `${cfg.token} (ذخیره شده)` : '123456789:AAH…', autocomplete: 'off', 'aria-label': 'توکن بات' });
    const connectBtn = h('button', { class: 'btn', type: 'button', disabled: !cfg.hasToken, onclick: (e) => run('/api/notify/find-chat', 'وصل شد.', e.currentTarget) }, icon('check', 'sm'), 'اتصال');
    const testBtn = h('button', { class: 'btn primary', type: 'button', disabled: !s.ready, onclick: (e) => run('/api/notify/test', `پیام آزمایشی به ${app} فرستاده شد.`, e.currentTarget) }, icon('bell', 'sm'), 'پیام آزمایشی');
    const step = (n, title, ...body) => h('li', { class: `setup-step${n === 1 && cfg.hasToken ? ' done' : ''}${n === 3 && cfg.chatId ? ' done' : ''}` },
      h('span', { class: 'n' }, fa(n)), h('div', null, h('b', null, title), ...body));
    return h('ol', { class: 'setup-steps' },
      step(1, `در ${app} یک بات بسازید`,
        h('p', null, `در ${app} به `, h('code', { dir: 'ltr' }, '@BotFather'), ' پیام بدهید، ', h('code', { dir: 'ltr' }, '/newbot'),
          ' را بزنید و یک اسم و نام کاربری بدهید. توکنی را که می‌دهد اینجا بچسبانید.'),
        h('div', { class: 'crm-row' }, token, h('button', { class: 'btn', type: 'button', onclick: () => {
          if (!token.value.trim()) { toast('توکن را وارد کنید.', 'err'); return; }
          save({ channel: ch, [ch]: { token: token.value.trim() } }, 'توکن ذخیره شد.');
        } }, 'ذخیره'))),
      step(2, 'به بات خودتان پیام بدهید', h('p', null, `بات تازه را در ${app} باز کنید و یک پیام (مثلاً «سلام») بفرستید.`)),
      step(3, 'وصل کنید', h('p', null, cfg.chatId ? ['وصل است به: ', h('b', null, cfg.chatName || cfg.chatId)] : 'ردیاب پیام شما را پیدا می‌کند و از این به بعد یادآوری‌ها را برایتان می‌فرستد.'),
        h('div', { class: 'crm-row' }, connectBtn)),
      step(4, 'امتحان کنید', h('div', { class: 'crm-row' }, testBtn)));
  }

  function smsPanel() {
    const key = h('input', { dir: 'ltr', placeholder: s.sms.hasKey ? `${s.sms.apiKey} (ذخیره شده)` : 'کلید API از پنل sms.ir', autocomplete: 'off' });
    const line = h('input', { dir: 'ltr', inputmode: 'numeric', placeholder: 'شمارهٔ خط، مثلاً 3000xxxx', value: s.sms.line });
    const mobile = h('input', { dir: 'ltr', inputmode: 'tel', placeholder: '09xxxxxxxxx', value: s.sms.mobile });
    return h('div', { class: 'sms-grid' },
      h('p', { class: 'muted', style: 'margin:0' }, 'همان سرویس sms.ir که در نوژا دارید. هر پیامک هزینهٔ معمول خودش را دارد.'),
      h('label', { class: 'field' }, h('span', null, 'کلید API'), key),
      h('label', { class: 'field' }, h('span', null, 'شمارهٔ خط'), line),
      h('label', { class: 'field' }, h('span', null, 'موبایل شما'), mobile),
      h('div', { class: 'crm-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => save(mode === 'sms' ? { sms: { apiKey: key.value.trim(), line: line.value, mobile: mobile.value } } : { channel: 'sms', sms: { apiKey: key.value.trim(), line: line.value, mobile: mobile.value } }, 'ذخیره شد.') }, 'ذخیره'),
        h('button', { class: 'btn primary', type: 'button', disabled: !s.ready, onclick: (e) => run('/api/notify/test', 'پیامک آزمایشی فرستاده شد.', e.currentTarget) }, icon('bell', 'sm'), 'پیامک آزمایشی')));
  }

  function draw() {
    if (mode === 'sms') {
      box.replaceChildren(h('section', { class: 'card' },
        h('div', { class: 'card-h' }, h('h2', null, icon('phone', 'sm'), 'پیامک (sms.ir)'),
          s.sms.hasKey ? h('span', { class: 'stage s-bought' }, icon('check', 'sm'), 'کلید ذخیره شده') : h('span', { class: 'stage' }, 'کلید ندارد')),
        smsPanel(),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'کلید پیامک «تماس گرفتیم» به لیدها هم از همین‌جا برمی‌دارد. روش ارسال یادآوری‌ها در «یادآور گوشی» انتخاب می‌شود.')));
      if (App.host && can('leads.settings')) drawLeadMsgs(box);
      if (App.host && can('settings.manage')) smsLoginCard().then((c) => { if (c && box.isConnected) box.append(c); });
      return;
    }
    const ch = s.channel;
    const chans = [['bale', 'بله', 'پیشنهادی؛ بدون فیلتر'], ['telegram', 'تلگرام', ''], ['sms', 'پیامک', 'sms.ir'], ['', 'خاموش', '']];
    const ev = s.events;
    const evToggle = (k, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!ev[k], onchange: (e) => save({ events: { [k]: e.target.checked } }) }), label);
    const hours = (k) => h('select', { 'aria-label': k === 'from' ? 'از ساعت' : 'تا ساعت', onchange: (e) => save({ quiet: { [k]: Number(e.target.value) } }) },
      Array.from({ length: 24 }, (_, i) => h('option', { value: i, selected: s.quiet[k] === i }, `ساعت ${faDigits(i)}`)));
    box.replaceChildren(
      h('section', { class: 'card' },
        h('div', { class: 'card-h' }, h('h2', null, icon('bell', 'sm'), 'یادآوری روی گوشی'),
          s.ready ? h('span', { class: 'stage s-bought' }, icon('check', 'sm'), 'فعال') : h('span', { class: 'stage' }, 'غیرفعال')),
        s.lastError ? h('div', { class: 'crm-alert' }, icon('alert'), `آخرین ارسال ناموفق بود: ${s.lastError}`) : null,
        h('div', { class: 'seg chan', role: 'group', 'aria-label': 'روش ارسال' }, chans.map(([v, t, sub]) =>
          h('button', { type: 'button', 'aria-pressed': String(ch === v), onclick: () => save({ channel: v }) }, t, sub ? h('small', null, sub) : null))),
        ch === 'bale' || ch === 'telegram' ? botPanel(ch) : ch === 'sms' ? h('p', { class: 'muted' }, 'کلید و شمارهٔ خط در بخش ', h('a', { href: '#/settings?tab=sms' }, 'پیامک'), ' است.') : h('p', { class: 'muted' }, 'یادآوری فقط داخل ردیاب (زنگوله) نشان داده می‌شود.')),
      h('section', { class: 'card' },
        h('div', { class: 'card-h' }, h('h2', null, 'چه چیزهایی فرستاده شود؟')),
        evToggle('calls', 'وقتی وقت تماس با فروشنده رسیده (با شماره و لینک آگهی)'),
        evToggle('visits', 'یک ساعت قبل از قرار بازدید، و اگر نتیجهٔ بازدید ثبت نشده'),
        evToggle('runs', 'بعد از هر بررسی: تعداد آگهی‌های جدید و ارزان‌ترین‌ها، کاهش قیمت‌ها'),
        evToggle('needsYou', 'وقتی ربات منتظر شماست (ورود به سایت آگهی‌ها یا کپچا)'),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'یادآوری تماس و بازدید برای کارشناسِ همان کار هم (روی شمارهٔ کاربری‌اش) فرستاده می‌شود.')),
      h('section', { class: 'card' },
        h('div', { class: 'card-h' }, h('h2', null, 'سقف پیام روزانه به مالک')),
        h('label', { class: 'field', style: 'max-width:220px' }, h('span', null, 'حداکثر پیام در روز'),
          h('input', { type: 'number', min: 1, max: 500, value: s.dailyCap, onchange: (e) => save({ dailyCap: e.target.value }) })),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'بیشتر از این نگه داشته می‌شود و یک خلاصه (ساعت ۲۱ یا فردا صبح) می‌آید. «ربات منتظر شماست» و قطع بودن ربات سقف ندارند.')),
      h('section', { class: 'card' },
        h('div', { class: 'card-h' }, h('h2', null, 'ساعت سکوت')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s.quiet.enabled, onchange: (e) => save({ quiet: { enabled: e.target.checked } }) }), 'شب‌ها پیام نفرست (بعداً، صبح فرستاده می‌شود)'),
        h('div', { class: 'crm-row', style: 'max-width:420px' }, h('span', null, 'از'), hours('from'), h('span', null, 'تا'), hours('to')),
        h('p', { class: 'muted', style: 'font-size:13px' }, 'یادآوری بازدید و «ربات منتظر شماست» همیشه فوری فرستاده می‌شوند.')));
  }
  draw();
}


// =========================================================
// Special offers
// =========================================================
// =========================================================
// «خرید با بودجه»: the best buys in a price range
// =========================================================
/** Where a search made from a page goes: the one city being looked at, else the chosen ones. */
function budgetCities() {
  const one = CITIES.find(([, n]) => n === reviewCity());
  return one ? [one[0]] : reviewCity() === 'all' ? ['iran'] : searchCities();
}

// renderBudget: see budget.js

function renderDeals(view, params) {
  const tab = ['buy', 'caution', 'dealer', 'drops', 'hamrah', 'k45'].includes(params.get('view')) ? params.get('view') : '';
  const company = tab === 'hamrah' || tab === 'k45';
  const caution = tab === 'caution';
  const searchKey = params.get('search') || '';
  const pick = { brand: params.get('brand') || '', model: params.get('model') || '', trim: params.get('trim') || '', year: Number(params.get('year')) || 0, origin: params.get('origin') || '', body: params.get('body') || '' };
  const modelKey = pick.model;
  const year = pick.year;
  const city = reviewCity();
  const period = reviewPeriod();
  const sKeys = searchKeysOf(searchKey);
  // only ads seen in the last days (an ad not seen for a while may be sold: it is never an offer)
  // An accident / front-chassis hit (the same detection as the ad's warning label) or a price far too
  // cheap to be true («مشکوک») is never on this page, whatever tab; it stays in the ads list with its warning.
  const risky = (a) => { const d = App.deals.get(a.token); return !!d && ((d.body && d.body.level === 'accident') || d.discount > NojaDeals.TOO_CHEAP); };
  const base = (a) => (!sKeys || a.searches.some((k) => sKeys.has(k))) && inCity(a, city) && inPeriod(a, period) && !a.removed && stageOf(a) !== 'rejected' && lifeOfAd(a).status === 'active' && !risky(a);
  // «ارزان‌شده»: the seller lowered the price in the last 7 days (judged on the price bar).
  // «همراه مکانیک» / «خودرو۴۵»: their cars under the usual price; «نمایشگاهی»: the other dealers
  const isPick = (a, t) => {
    if (t === 'drops') return !!adFlags(a).priceDrop;
    const d = App.deals.get(a.token);
    if (!d) return false;
    if (t === 'hamrah' || t === 'k45') return a.post.source === t && (d.level === 'dealer' || d.deal);
    if (t === 'dealer') return d.level === 'dealer' && !isCompanyAd(a.post);
    return t ? d.level === t : d.deal;
  };
  // the same car advertised twice (same model, year, mileage and price: App.dups) is one offer
  const oneOfTwins = (list) => {
    const inList = new Set(list.map((a) => a.token));
    return list.filter((a) => { const t = App.dups && App.dups.get(a.token); return !(t && inList.has(t) && t < a.token); });
  };
  const pickedAll = (t) => oneOfTwins(allAds().filter((a) => base(a) && isPick(a, t)));
  const picks = pickedAll(tab);
  const count = (c) => pickedAll(c).length;
  const nav = (patch) => {
    const keep = { ...(searchKey ? { search: searchKey } : {}), ...(tab ? { view: tab } : {}), ...pick };
    location.hash = `#/deals?${new URLSearchParams(Object.entries({ ...keep, ...patch }).filter(([, v]) => v))}`;
  };
  const tabs = h('div', { class: 'stage-tabs', role: 'tablist' },
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(!tab), onclick: () => nav({ view: '' }) }, icon('flame', 'sm'), 'پیشنهاد ویژه', h('small', { class: 'num' }, fa(count('')))),
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(tab === 'buy'), onclick: () => nav({ view: 'buy' }) }, icon('check', 'sm'), 'خرید خوب', h('small', { class: 'num' }, fa(count('buy')))),
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(tab === 'drops'), onclick: () => nav({ view: 'drops' }) }, icon('trend', 'sm'), 'ارزان‌شده', h('small', { class: 'num' }, fa(count('drops')))),
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(tab === 'dealer'), onclick: () => nav({ view: 'dealer' }) }, icon('store', 'sm'), 'نمایشگاهی', h('small', { class: 'num' }, fa(count('dealer')))),
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(tab === 'hamrah'), onclick: () => nav({ view: 'hamrah' }) }, icon('check', 'sm'), 'همراه مکانیک', h('small', { class: 'num' }, fa(count('hamrah')))),
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(tab === 'k45'), onclick: () => nav({ view: 'k45' }) }, icon('check', 'sm'), 'خودرو۴۵', h('small', { class: 'num' }, fa(count('k45')))),
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(caution), onclick: () => nav({ view: 'caution' }) }, icon('alert', 'sm'), 'با احتیاط', h('small', { class: 'num' }, fa(count('caution')))));
  const searchSel = searchSelect(searchKey, (v) => nav({ search: v, brand: '', model: '', trim: '', year: '' }));

  // Brand → model → year: deals are only comparable within the same model and model year.
  const tabNoun = tab === 'buy' ? 'خرید خوب' : !tab ? 'پیشنهاد ویژه' : 'آگهی';
  const pickerBox = h('div', { class: 'models-wrap' });
  const TAB_KEYS = ['', 'buy', 'drops', 'dealer', 'hamrah', 'k45', 'caution'];
  // also when new ads arrive (app.js): the brand counts and the tab counts follow them
  const drawPicker = (fresh) => {
    if (fresh) Array.from(tabs.children).forEach((b, i) => { const s = b.querySelector('small'); if (s) s.textContent = fa(count(TAB_KEYS[i])); });
    pickerBox.replaceChildren(carPicker({ ads: fresh ? pickedAll(tab) : picks, sel: pick, go: (p) => nav(p), noun: tabNoun }));
  };
  drawPicker();
  refreshModelStrip = () => drawPicker(true);
  const selModel = modelKey ? (allAds().map((a) => P.modelOf(a.post)).find((m) => m.key === modelKey) || null) : null;
  const trimName = pick.trim ? (allAds().map((a) => P.modelOf(a.post)).filter((m) => m.key === modelKey).map((m) => trimGroupOf(m.trim, m.key)).find((t) => t.key === pick.trim) || {}).label : '';
  const sel = selModel ? { label: `${selModel.label}${trimName ? ` ${trimName}` : ''}` } : pick.brand ? { label: (carTree(picks).get(pick.brand) || { label: pick.brand }).label } : null;
  // The market for the chosen model + year, so each deal can be judged against it.
  const market = sel && year ? App.guide.filter((g) => g.enough && g.modelKey === modelKey && g.year === P.shamsiYear(year) && (!pick.trim || trimGroupOf(g.trim, g.modelKey).key === pick.trim)) : [];
  const marketLine = market.length ? h('div', { class: 'notice soft' }, icon('trend'), h('div', { class: 'grow' },
    market.map((g, i) => [i ? ' · ' : '', h('bdi', null, `${g.trim || g.label} ${faYear(g.year)}: `), 'بازار ', h('b', { class: 'num' }, formatPrice(g.market)), ' · خرید خوب تا ', h('b', { class: 'num' }, formatPrice(g.buyGood))]))) : null;

  const box = h('div');
  view.replaceChildren(h('div', { class: 'page wide' },
    pageHead('پیشنهاد ویژه', caution
      ? 'خیلی ارزان‌تر از بقیه، تصادفی، یا قیمتی که احتمالاً پیش‌پرداخت/اقساطی است. قبل از هر کاری با دقت بررسی کنید.'
      : company
        ? `ماشین‌هایی که ${SITE_FA[tab]} کارشناسی کرده و خودش می‌فروشد و زیر قیمت معمول هم‌مدل‌هایشان است؛ گزارش کارشناسی در صفحهٔ هر آگهی است.`
      : tab === 'buy'
        ? 'فروشندهٔ شخصی، ۵ تا ۱۰ درصد زیر قیمت معمول هم‌مدل و هم‌سال‌هایش؛ پیشنهاد ویژه از ۱۰٪ زیر قیمت شروع می‌شود.'
      : tab === 'dealer'
        ? 'ارزان‌تر از هم‌مدل‌ها، ولی فروشنده نمایشگاه، واسطه یا فروشندهٔ حواله است.'
        : tab === 'drops'
          ? 'فروشنده در ۷ روز گذشته قیمت را پایین آورده. در صفحهٔ هر آگهی، نوار قیمت می‌گوید قیمت تازه عالی، خوب، معقول یا گران است.'
        : 'فقط فروشندهٔ شخصی. هر آگهی با آگهی‌های همان مدل، تیپ و سال مقایسه شده؛ کارکرد و رنگ و تعویضی (از مشخصات و توضیحات) در قیمت معمولش حساب شده.',
    [citySelect(() => render()), periodSelect(() => render()), searchSel]),
    tabs, pickerBox, marketLine, box));
  mountBrowser({
    root: box,
    key: `deals.${searchKey || 'all'}`,
    sortKey: 'noja.sort.deals', defaultSort: 'model-year', // grouped by model and year unless another sort is picked
    criteria: {},
    getPosts: () => pickedAll(tab).filter((a) => carPicked(a, pick))
      .map((a, i) => ({ ...a.post, isNew: false, priceChange: null, order: i })),
    title: (n) => `${caution ? 'با احتیاط' : company ? SITE_FA[tab] : tab === 'dealer' ? 'نمایشگاهی' : tab === 'drops' ? 'ارزان‌شده' : tab === 'buy' ? 'خرید خوب' : 'پیشنهاد ویژه'}${sel ? ` — ${sel.label}${year ? ` ${faYear(year)}` : ''}` : ''} — ${fa(n)} آگهی`,
    emptyTitle: caution ? 'آگهی مشکوکی نیست' : company ? `ماشین ارزانی از ${SITE_FA[tab]} نیست` : tab === 'dealer' ? 'آگهی نمایشگاهیِ ارزانی نیست' : tab === 'drops' ? 'این هفته کسی قیمتش را پایین نیاورده' : tab === 'buy' ? 'خرید خوبی پیدا نشد' : 'فعلاً پیشنهاد ویژه‌ای نیست',
    emptyText: tab === 'drops' ? 'وقتی فروشنده‌ای قیمتش را پایین بیاورد، اینجا می‌آید.' : 'وقتی آگهی‌ای از هم‌مدل‌ها و هم‌سال‌هایش ارزان‌تر باشد، اینجا می‌آید.',
    // the verdict of the price bar, so a lowered price can be judged from the list
    rowNote: (p) => {
      const v = p._deal && !p._deal.uncertain && NojaDeals.priceVerdict(p.price, p._deal.expected, p._deal.fairTop);
      return v ? h('div', { class: `zone-note z-${v.zone}` }, ZONE_TEXT[v.zone], p._deal.approx ? ' (تقریبی)' : '', ` · خوب تا ${formatPrice(v.good)}`) : null;
    },
  });
  const open = params.get('open');
  if (open) setTimeout(() => openDrawer(open), 50);
}
