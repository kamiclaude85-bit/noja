/*
 * The dashboard of the online panel (design/dash). The owner (and a manager) sees «کارهای امروز» first, then the experts,
 * this month's money, the open cases, the open leads and the bot. A user with «only his own leads» sees his next call,
 * his own work, his cases and his own account. Every number comes from what the server already cut for that user.
 */

const DASH = { at: 0, busy: false, feed: null, cases: null, visits: [], rep: null, mine: null };

const dashIsExpert = () => !!(App.perms && !App.perms.includes('*') && App.perms.includes('leads.own_only'));
const dashJm = (t) => L.jd(t).split(' ').slice(1).join(' ');
const dashSameDay = (a, b) => L.dayOf(a) === L.dayOf(b);
const dashName = (l) => l.name || l.phone || 'بی‌نام';
const dashLead = (id) => `#/leads?id=${encodeURIComponent(id)}`;
const dashNewLead = (l) => (l.stage || 'new') === 'new' && !L.callsOf(l).length;
const dashTime = (ms) => (ms < 3600000 ? `${fa(Math.max(1, Math.round(ms / 60000)))} دقیقه` : ms < 48 * 3600000 ? `${fa(Math.round(ms / 3600000))} ساعت` : `${fa(Math.round(ms / 864e5))} روز`);
const dashMoney = (v) => `${formatPrice(v)} تومان`;

function dashCard(key, title, more, ...body) {
  return h('section', { class: 'card dash-card', 'data-card': key },
    h('div', { class: 'card-h' }, h('h2', null, title), more ? h('a', { class: 'link', href: more[1] }, more[0]) : null), ...body);
}

/** One line of work: a number, what it is, one button. */
function dashRow(n, title, sub, label, href, cls) {
  return h('li', { class: `db-row${cls ? ` ${cls}` : ''}` },
    h('b', { class: 'db-n num' }, fa(n)),
    h('div', { class: 'db-t' }, h('b', null, title), sub ? h('small', null, sub) : null),
    h('a', { class: `btn${cls === 'urgent' ? ' primary' : ''}`, href }, label));
}

/** What the leads say about today. */
function dashNumbers(now) {
  const leads = (DASH.feed.leads || []).filter((l) => !l.deleted);
  const plans = L.buildPlans(leads, now);
  const q = L.queue(leads, plans, now);
  const open = leads.filter((l) => L.isQueued(l));
  const urgent = open.filter((l) => plans.get(l.id) && plans.get(l.id).kind === 'urgent');
  const fresh = open.filter(dashNewLead);
  const late = fresh.filter((l) => !l.imported && L.workMs(Number(l.createdAt) || now, now, DASH.feed.work || undefined) >= L.ALERT_HOURS * 3600000);
  const behind = open.filter((l) => { const p = plans.get(l.id); return p && L.queueGroup(p, L.dayOf(now)) === 'behind'; });
  const visits = DASH.visits.filter((v) => v.status === 'planned' && dashSameDay(v.at, now)).sort((a, b) => a.at - b.at);
  return { leads, plans, q, open, urgent, fresh, late, behind, visits };
}

function dashTasks(x, mine) {
  const rows = [];
  const oldest = x.behind.length ? Math.min(...x.behind.map((l) => { const p = x.plans.get(l.id); return p.was != null ? p.was : p.at; })) : 0;
  const days = oldest ? Math.max(1, L.dayOf(Date.now()) - L.dayOf(oldest)) : 0;
  if (!mine && x.urgent.length) rows.push(dashRow(x.urgent.length, 'لید فوری', x.urgent[0].urgentWhy || 'هنوز جواب نگرفته', 'باز کردن لید', dashLead(x.urgent[0].id), 'urgent'));
  if (x.fresh.length) rows.push(dashRow(x.fresh.length, mine ? 'لید تازهٔ من' : 'لید تازهٔ بی‌تماس', x.late.length ? `${fa(x.late.length)} تا بیش از ${fa(L.ALERT_HOURS)} ساعت کاری منتظر مانده` : '', 'دیدن صف', '#/leads'));
  if (x.behind.length) rows.push(dashRow(x.behind.length, mine ? 'قرار عقب‌افتادهٔ من' : 'قرار تماس عقب‌افتاده', `قدیمی‌ترین ${fa(days)} روز پیش`, 'دیدن قرارها', '#/leads'));
  if (!mine && can('leads.pay_confirm')) {
    const pend = [];
    for (const l of x.leads) for (const p of l.payments || []) if (p.status === 'pending') pend.push({ text: `${dashName(l)}، ${dashMoney(p.amount)}`, href: dashLead(l.id) });
    for (const c of DASH.cases || []) if (c.pending) pend.push({ text: `دفتر پروندهٔ ${c.name || 'مشتری'}`, href: `#/cases/${c.id}`, n: c.pending });
    const n = pend.reduce((s, p) => s + (p.n || 1), 0);
    if (n) rows.push(dashRow(n, 'پرداخت منتظر تأیید', pend[0].text, 'بررسی', pend[0].href));
  }
  if (x.visits.length) {
    const v = x.visits[0];
    const c = (DASH.cases || []).find((k) => k.leadId === v.leadId);
    rows.push(dashRow(x.visits.length, mine ? 'بازدید امروز من' : 'بازدید امروز', `${v.leadName}، ساعت ${L.clock(v.at)}`,
      c && can('cases.view') ? 'دیدن پرونده' : 'دیدن بازدیدها', c && can('cases.view') ? `#/cases/${c.id}` : '#/visits'));
  }
  return rows.length ? h('ul', { class: 'db-rows' }, rows) : h('p', { class: 'muted empty-line' }, 'برای امروز کار مانده‌ای نیست.');
}

function dashExperts(x, now) {
  const by = new Map();
  const month = dashJm(now);
  const due = new Set(x.q.due.map((l) => l.id));
  for (const l of x.leads) {
    if (l.type === 'partner') continue;
    const k = l.assignedToName || '—';
    if (!by.has(k)) by.set(k, { fresh: 0, done: 0, left: 0, wait: [], cased: 0 });
    const r = by.get(k);
    const calls = L.callsOf(l);
    const today = calls.filter((c) => dashSameDay(c.t, now)).length;
    r.done += today;
    if (due.has(l.id) && !today) r.left += 1;
    if (!l.imported && Number(l.createdAt) && dashJm(Number(l.createdAt)) === month) r.fresh += 1;
    if (!l.imported && Number(l.createdAt) >= now - 30 * 864e5 && calls.length && calls[0].t >= l.createdAt) r.wait.push(calls[0].t - l.createdAt);
    if (l.handedAt && dashJm(l.handedAt) === month) r.cased += 1;
  }
  const rows = Array.from(by).filter(([, r]) => r.fresh || r.done || r.left || r.cased).sort((a, b) => b[1].fresh - a[1].fresh);
  if (!rows.length) return h('p', { class: 'muted empty-line' }, 'هنوز لیدی به کسی سپرده نشده.');
  return h('div', { class: 'tablewrap' }, h('table', { class: 'db-tb no-cards' },
    h('thead', null, h('tr', null, ['کارشناس', 'لید تازهٔ این ماه', 'تماس امروز', 'تا اولین تماس', 'پرونده شد'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', null, rows.map(([k, r]) => h('tr', null, h('th', { scope: 'row' }, k), h('td', { class: 'num' }, fa(r.fresh)),
      h('td', { class: 'num' }, r.done + r.left ? `${fa(r.done)} از ${fa(r.done + r.left)}` : '—'),
      h('td', { class: 'num' }, r.wait.length ? dashTime(r.wait.reduce((a, b) => a + b, 0) / r.wait.length) : '—'), h('td', { class: 'num' }, fa(r.cased)))))));
}

const dashFig = (label, value, sub) => h('div', { class: 'db-fig' }, h('small', null, label), h('b', { class: 'num' }, value), sub ? h('small', null, sub) : null);

/** The next step of one case: today's visit, money to confirm, an inspection, new options, else waiting. */
function dashNext(c, now) {
  const visit = DASH.visits.find((v) => v.leadId === c.leadId && v.status === 'planned' && dashSameDay(v.at, now));
  if (visit) return `بازدید امروز ساعت ${L.clock(visit.at)}`;
  if (c.pending) return `${fa(c.pending)} ردیف مالی منتظر تأیید`;
  if (c.stage === 'inspect') return 'منتظر نتیجهٔ کارشناسی';
  const w = c.want || {};
  if (w.models && w.models.length && globalThis.NojaLeadMatch && (App.marketPosts || []).length) {
    const r = globalThis.NojaLeadMatch.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life, cities: chosenCityNames() });
    const fresh = ((r && r.items) || []).filter((m) => { const a = c.ads[m.token || m.post.token]; return !a || (a.state === 'new' && !a.stageIdx); }).length;
    if (fresh) return `${fa(fresh)} گزینهٔ تازه`;
  }
  if (!(w.models && w.models.length)) return 'خواستهٔ مشتری خالی است';
  return { visit: 'ادامهٔ بازدیدها', sale: 'قرارداد', transfer: 'انتقال سند' }[c.stage] || 'منتظر آگهی تازه';
}

function dashCases(title, now) {
  const list = DASH.cases || [];
  const link = can('cases.view');
  return dashCard('cases', `${title} (${fa(list.length)})`, link ? ['همهٔ پرونده‌ها', '#/cases'] : null,
    list.length ? h('ul', { class: 'db-rows' }, list.slice(0, 8).map((c) => h('li', null, h('a', { class: 'db-case', href: link ? `#/cases/${c.id}` : dashLead(c.leadId) },
      h('span', null, h('b', null, c.name || 'مشتری'), h('small', null, [((c.want && c.want.models) || []).map((m) => m.label || m).slice(0, 2).join('، ') || 'بدون مدل', DASH.stages[c.stage] || c.stage].join('، '))),
      h('strong', null, dashNext(c, now))))))
      : h('p', { class: 'muted empty-line' }, 'پروندهٔ بازی نیست.'));
}

function dashFunnel(x) {
  const rows = L.BUY_STAGES.map(([k, t]) => [t, x.open.filter((l) => l.type !== 'seller' && (l.stage || 'new') === k).length]).filter((r) => r[1]);
  if ((DASH.cases || []).length) rows.push(['پروندهٔ فعال', DASH.cases.length]);
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return dashCard('funnel', 'لیدهای باز', ['همهٔ لیدها', '#/leads'], rows.length
    ? h('div', { class: 'db-funnel' }, rows.map(([t, n]) => h('div', { class: 'db-f' }, h('span', null, t), h('i', null, h('i', { style: `width:${Math.max(4, Math.round((n / max) * 100))}%` })), h('b', { class: 'num' }, fa(n)))))
    : h('p', { class: 'muted empty-line' }, 'لید بازی نیست.'));
}

/** The bot in one line, with the daily price check switch when it is off. */
function dashBot() {
  const on = !!(App.bot && App.bot.online);
  const dc = App.dailyCheck;
  const auto = dc && dc.auto && dc.auto.on;
  const last = App.searches && App.searches[0] && App.searches[0].lastRunAt;
  const btn = dc && !auto ? h('button', { class: 'btn', type: 'button', onclick: async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const r = await api('/api/search-auto', { method: 'POST', body: { key: dc.key, full: false, on: true, hour: (dc.auto && dc.auto.hour) || 6 } });
      dc.auto = r.auto; toast(`از این به بعد هر روز از ${hourFa(r.auto.hour)} قیمت‌ها بررسی می‌شود.`); b.replaceWith(h('span', { class: 'muted' }, 'روشن شد'));
    } catch (ex) { toast(ex.message, 'err'); b.disabled = false; }
  } }, 'روشن کردن بررسی روزانه') : null;
  return h('section', { class: 'card dash-card db-bot', 'data-card': 'bot' },
    h('div', { class: 'db-t' }, h('b', null, on ? 'ربات روشن است' : 'ربات خاموش یا بی‌ارتباط است'),
      h('small', null, [last ? `آخرین بررسی ${agoFa(last)}` : '', dc ? (auto ? 'بررسی روزانه روشن است' : 'بررسی روزانه خاموش است') : ''].filter(Boolean).join('، '))), btn);
}

function dashOwner(now) {
  const x = DASH.feed ? dashNumbers(now) : null;
  const main = h('div', { class: 'db-col first' }); const side = h('div', { class: 'db-col extra' });
  if (x) {
    main.append(h('section', { class: 'card dash-card db-tasks', 'data-card': 'today' }, h('div', { class: 'card-h' }, h('h2', null, 'کارهای امروز')), dashTasks(x, false)));
    if (canAny(['dash.manager', 'reports.view'])) main.append(dashCard('experts', 'کارشناس‌ها', can('finance.view') ? ['گزارش کامل', '#/experts-acc'] : null, dashExperts(x, now)));
  }
  if (DASH.rep) {
    side.append(dashCard('money', 'پول این ماه', ['گزارش ماهانه', '#/finance-report'], h('div', { class: 'db-figs' },
      dashFig('درآمد', dashMoney(DASH.rep.summary.income)), dashFig('امانی مشتری‌ها', dashMoney(DASH.rep.held.total), 'درآمد ما نیست'))));
  }
  if (DASH.cases) side.append(dashCases('پرونده‌های فعال', now));
  if (x) side.append(dashFunnel(x));
  return [h('div', { class: 'db-cols' }, main, side), canAny(['market.bot', 'market.searches', 'settings.manage']) ? dashBot() : null];
}

function dashExpert(now) {
  if (!DASH.feed) return [];
  const x = dashNumbers(now);
  const next = x.q.due[0];
  const done = x.leads.reduce((s, l) => s + L.callsOf(l).filter((c) => dashSameDay(c.t, now)).length, 0);
  const left = x.q.due.filter((l) => !L.callsOf(l).some((c) => dashSameDay(c.t, now))).length;
  const want = (l) => [((l.want && l.want.models) || []).map((m) => m.label || m).slice(0, 2).join('، '), l.want && l.want.priceMax ? `تا ${formatPrice(l.want.priceMax)}` : ''].filter(Boolean).join('، ');
  const tel = next && next.phone && !next.phoneMasked ? `tel:${L.en(next.phone).replace(/[^\d+]/g, '')}` : null;
  return [
    next ? h('section', { class: 'card dash-card db-next', 'data-card': 'next' },
      h('small', null, `تماس بعدی${next.urgentWhy ? `: ${next.urgentWhy}` : ''}`), h('b', null, dashName(next)), h('span', { class: 'muted' }, want(next)),
      h('div', { class: 'db-btns' }, tel ? h('a', { class: 'btn primary', href: tel }, 'تماس') : null, h('a', { class: `btn${tel ? '' : ' primary'}`, href: dashLead(next.id) }, 'باز کردن لید')))
      : dashCard('next', 'تماس بعدی', null, h('p', { class: 'muted empty-line' }, 'برای امروز تماسی نمانده.')),
    dashCard('calls', 'تماس‌های امروز من', ['دیدن صف', '#/leads'],
      h('div', { class: 'db-f one' }, h('i', null, h('i', { style: `width:${done + left ? Math.round((done / (done + left)) * 100) : 0}%` }))),
      h('small', { class: 'muted' }, `${fa(done)} تماس انجام شده، ${fa(left)} تماس مانده`)),
    h('section', { class: 'card dash-card db-tasks', 'data-card': 'today' }, dashTasks(x, true)),
    DASH.cases ? dashCases('پرونده‌های من', now) : null,
    DASH.mine ? dashCard('account', 'حساب من، این ماه', ['جزئیات', '#/my-account'], h('div', { class: 'db-figs' }, dashFig('سهم تأییدشده', dashMoney(DASH.mine.earned)))) : null,
  ];
}

async function dashLoad() {
  const get = async (path, ok) => { if (!ok) return null; try { return await api(path); } catch (_) { return null; } };
  const [leads, home, visits, rep, mine] = await Promise.all([
    get('/api/leads', can('leads.view')), get('/api/dashboard', true), get('/api/leads/visits', can('leads.view')),
    get('/api/finance/report', can('finance.view') && !dashIsExpert()), get('/api/finance/mine', dashIsExpert() && can('account.own'))]);
  DASH.feed = leads; DASH.cases = home ? home.cases : null; DASH.stages = home ? home.stages : {}; DASH.visits = (visits && visits.visits) || []; DASH.rep = rep; DASH.mine = mine;
  DASH.at = Date.now();
}

/** The dashboard of the online panel; the lists and numbers are read again at most every 30 seconds. */
async function mountDashboard(view) {
  let box = view.querySelector('#dashHome');
  if (!box) {
    box = h('div', { id: 'dashHome', class: 'db' });
    const expert = dashIsExpert();
    view.replaceChildren(h('div', { class: `page${expert ? ' db-expert' : ''}` },
      pageHead('پیشخوان', expert && App.me ? `سلام، ${App.me.name} · ${faLongDate()}` : faLongDate()), box));
  }
  const draw = () => {
    if (!box.isConnected) return;
    if (!DASH.at) { box.replaceChildren(h('div', { class: 'skeleton' })); return; }
    const out = dashIsExpert() ? dashExpert(Date.now()) : dashOwner(Date.now());
    box.replaceChildren(...out.filter(Boolean));
    if (typeof mountSmsBanner === 'function') mountSmsBanner(view);
  };
  draw();
  if (!DASH.busy && Date.now() - DASH.at > 30000) {
    DASH.busy = true;
    try { await dashLoad(); } finally { DASH.busy = false; }
    box = view.querySelector('#dashHome') || box;
    draw();
  }
}
