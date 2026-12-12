/*
 * The cards on the top of the online panel's dashboard. Each card is tied to a permission, so every role sees
 * only its own; the numbers come from what the server already cut for that user (his own leads, phone numbers
 * masked), so a card cannot show what the list would not.
 *   تماس‌های امروز و عقب‌افتاده · لید تازه و «دوباره پیام داد» · آگهی‌های جورشده برای خریداران · قیف لیدها ·
 *   ورودی‌ها به تفکیک منبع و کارشناس · سلامت ربات   (the deals and commission card comes with its module)
 */

const DASH = { at: 0, data: null, busy: false };

function dashKpi(label, value, sub, href, cls) {
  return h('a', { class: `kpi${cls ? ` ${cls}` : ''}`, href: href || '#/leads' },
    h('div', { class: 'kpi-top' }, h('span', null, label)),
    h('div', { class: 'kpi-v num' }, fa(value)),
    h('div', { class: 'kpi-s' }, sub));
}

/** The cards from the leads the server gave this user. */
function dashLeadCards(r) {
  const NL = globalThis.NojaLeads;
  const now = Date.now() + (r.now ? r.now - Date.now() : 0);
  const leads = (r.leads || []).filter((l) => !l.deleted);
  const plans = NL.buildPlans(leads, now);
  const q = NL.queue(leads, plans, now);
  const hl = NL.health(leads, plans, now, r.work || undefined);
  const own = !!(App.perms && !App.perms.includes('*') && App.perms.includes('leads.own_only'));
  const scope = own ? 'فقط لیدهای شما' : 'همهٔ لیدها';
  const open = leads.filter((l) => NL.isQueued(l));
  const fresh = open.filter((l) => (l.stage || 'new') === 'new' && Number(l.createdAt) >= now - 864e5).length;
  const again = open.filter((l) => l.urgent && /دوباره پیام داد/.test(l.urgentWhy || '')).length;
  const matched = leads.filter((l) => NL.isQueued(l) && l.matches && ((l.matches.good || []).length || (l.matches.tokens || []).length));
  const adsMatched = matched.reduce((s, l) => s + ((l.matches.good || []).length || (l.matches.tokens || []).length), 0);
  const cards = [];

  cards.push(h('section', { class: 'card dash-card', 'data-card': 'calls' }, h('div', { class: 'card-h' }, h('h2', null, 'تماس‌های امروز و عقب‌افتاده'), h('small', { class: 'muted' }, scope)),
    h('div', { class: 'kpis' }, dashKpi('تماس امروز', q.due.length, 'در صف امروز', '#/leads', q.due.length ? 'red' : ''), dashKpi('عقب‌افتاده', hl.overdue7, 'بیش از ۷ روز', '#/leads?tab=health', hl.overdue7 ? 'red' : ''))));
  cards.push(h('section', { class: 'card dash-card', 'data-card': 'new' }, h('div', { class: 'card-h' }, h('h2', null, 'لید تازه'), h('small', { class: 'muted' }, scope)),
    h('div', { class: 'kpis' }, dashKpi('تازه (۲۴ ساعت)', fresh, 'هنوز مرحلهٔ «تازه»', '#/leads'), dashKpi('دوباره پیام داد', again, 'فوری', '#/leads', again ? 'red' : ''), dashKpi('بی‌تماس', hl.uncalled, `${fa(hl.late4h.length)} تا بیش از ۴ ساعت کاری`, '#/leads?tab=health'))));
  if (canAny(['market.ads', 'market.prices'])) {
    cards.push(h('section', { class: 'card dash-card', 'data-card': 'matched' }, h('div', { class: 'card-h' }, h('h2', null, 'آگهی‌های جورشده برای خریداران'), h('small', { class: 'muted' }, scope)),
      h('div', { class: 'kpis' }, dashKpi('خریدار دارای آگهی جور', matched.length, 'ربات پیدا کرده', '#/leads'), dashKpi('آگهی جورشده', adsMatched, 'جمعاً', '#/leads'))));
  }
  const stages = NL.BUY_STAGES.map(([k, t]) => [t, leads.filter((l) => l.type !== 'seller' && l.type !== 'partner' && (l.stage || 'new') === k).length]);
  const max = Math.max(1, ...stages.map((s) => s[1]));
  cards.push(h('section', { class: 'card dash-card', 'data-card': 'funnel' }, h('div', { class: 'card-h' }, h('h2', null, 'قیف لیدها'), h('small', { class: 'muted' }, scope)),
    h('div', { class: 'funnel' }, stages.map(([t, n]) => h('div', { class: 'funnel-row' }, h('span', null, t), h('div', { class: 'funnel-bar' }, h('i', { style: `width:${Math.round((n / max) * 100)}%` })), h('b', { class: 'num' }, fa(n)))))));
  if (canAny(['reports.view'])) {
    const rep = NL.report(leads, now - 30 * 864e5);
    const byUser = new Map();
    for (const l of leads) { if (l.type === 'partner' || (Number(l.createdAt) || 0) < now - 30 * 864e5) continue; const k = l.assignedToName || '—'; byUser.set(k, (byUser.get(k) || 0) + 1); }
    cards.push(h('section', { class: 'card dash-card wide', 'data-card': 'inflow' }, h('div', { class: 'card-h' }, h('h2', null, 'ورودی‌های ۳۰ روز اخیر'), h('small', { class: 'muted' }, scope)),
      h('div', { class: 'two-col' },
        h('div', null, h('h3', { class: 'd-h' }, 'به تفکیک منبع'), rep.bySource.length ? rep.bySource.map((x) => h('div', { class: 'row-line' }, h('span', null, x.key), h('b', { class: 'num' }, fa(x.n)), h('small', { class: 'muted' }, `${fa(x.called)} تماس · ${fa(x.deal)} معامله`))) : h('p', { class: 'muted' }, '—')),
        h('div', null, h('h3', { class: 'd-h' }, 'به تفکیک کارشناس'), byUser.size ? Array.from(byUser).sort((a, b) => b[1] - a[1]).map(([k, n]) => h('div', { class: 'row-line' }, h('span', null, k), h('b', { class: 'num' }, fa(n)))) : h('p', { class: 'muted' }, '—')))));
  }
  return cards;
}

/** The bot's health: from the state every page already has. */
function dashBotCard() {
  const on = App.bot && App.bot.online;
  const s = App.state || {};
  const v = s.update && s.update.version ? s.update.version : '';
  return h('section', { class: 'card dash-card', 'data-card': 'bot' }, h('div', { class: 'card-h' }, h('h2', null, 'سلامت ربات')),
    h('div', { class: 'kpis' },
      dashKpi('ربات', on ? 1 : 0, on ? 'روشن' : 'خاموش یا بی‌ارتباط', '#/runs', on ? '' : 'red'),
      dashKpi('امروز', Number(s.today || 0), `از سقف ${fa(Number(s.dailyLimit || 5000))}`, '#/runs'),
      dashKpi('در نوبت', (s.queue || []).length, v ? `نسخهٔ ${v.replace(/^0\.2\.0-/, '')}` : 'جستجو', '#/runs')));
}

/** Puts the cards under the page head of the dashboard (online panel only; each card by permission). */
async function mountDashCards(view) {
  if (!view || !App.host || !App.perms) return;
  const page = view.firstElementChild;
  if (!page) return;
  let box = page.querySelector('#dashCards');
  if (!box) { box = h('div', { id: 'dashCards', class: 'dash-grid' }); page.insertBefore(box, page.children[1] || null); }
  const draw = () => {
    if (!box.isConnected) return;
    const out = [];
    if (can('leads.view') && DASH.data) out.push(...dashLeadCards(DASH.data));
    if (canAny(['market.bot', 'market.searches', 'settings.manage'])) out.push(dashBotCard());
    box.replaceChildren(...out);
  };
  draw();
  if (can('leads.view') && !DASH.busy && Date.now() - DASH.at > 30000) {
    DASH.busy = true;
    try { DASH.data = await api('/api/leads'); DASH.at = Date.now(); } catch (_) { /* the cards without leads stay */ } finally { DASH.busy = false; }
    draw();
  }
}
