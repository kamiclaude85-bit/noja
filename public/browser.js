'use strict';
/* =========================================================
   Listing component: filters + rows/table + drawer (with follow-up) + compare
   One instance on screen at a time (module state `B`).
   ========================================================= */

let B = null;

function defaultFilters(c = {}) {
  return {
    seller: 'all',
    priceMin: c.priceMin ? String(Math.round(c.priceMin / 1e6)) : '', priceMax: c.priceMax ? String(Math.round(c.priceMax / 1e6)) : '',
    yearMin: c.yearMin ? String(c.yearMin) : '', yearMax: c.yearMax ? String(c.yearMax) : '',
    kmMax: c.mileageMax ? String(c.mileageMax) : '',
    gearbox: [], color: [], opts: [], _origin: [], _body: [], // «ساخت» and «بدنه» (core.js carClass)
    bodyOk: false, engineOk: false, kmOk: false, priceOk: false, priced: false, tracking: false, onlyNew: false, hideSold: false, showOld: false,
    keyword: c.keyword || '',
    strictYear: !!c.strictYear,
  };
}

/**
 * opts: { root, key, criteria, getPosts, showOnlyNew, title(n), emptyText, active(), below }
 */
function mountBrowser(opts) {
  B = {
    opts,
    posts: [],
    filters: { ...defaultFilters(opts.criteria), ...(FILTER_MEM.get(opts.key) || {}) },
    // a page can keep its own sort («پیشنهاد ویژه»: model and year unless you pick another)
    sort: prefs.get(opts.sortKey || 'noja.sort', opts.defaultSort || 'default'),
    view: prefs.get('noja.view', 'list'),
    q: '',
    compare: new Set(),
    rows: new Map(),
    optSig: '',
    list: [],
    median: null,
  };
  opts.root.replaceChildren(
    h('div', { class: 'run' },
      h('aside', { class: 'filters', id: 'filters', 'aria-label': 'فیلترها' }),
      h('section', { class: 'results-col' },
        h('div', { class: 'results-head', id: 'resultsHead' }),
        h('div', { id: 'results' }, skeletons()),
        h('div', { id: 'belowBox' }))),
    h('div', { id: 'trayBox' }));
  refreshBrowser();
}

function unmountBrowser() { B = null; closeOverlay(); }

function skeletons() { return h('div', { class: 'list' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })); }

function refreshBrowser(force) {
  if (!B) return;
  B.posts = B.opts.getPosts().map(enrich);
  renderFilters(force);
  renderResults();
  if (overlay && overlay.kind === 'drawer') {
    const el = document.activeElement;
    const typing = el && /INPUT|TEXTAREA/.test(el.tagName) && overlay.nodes.some((n) => n.contains(el));
    if (!typing) openDrawer(overlay.token, true);
  }
}

// ---------- filtering ----------
// yearly mileage low or reasonable (a zero-km car counts; unknown mileage does not)
const usageOk = (p) => { if (p.mileage == null) return false; const u = usageFor(p); return !u || u.level === 'low' || u.level === 'normal'; };
const numIn = (v) => { const n = P.parseNumber(v); return n == null ? null : n; };

function passes(p, f, skip) {
  if (skip !== 'seller' && f.seller !== 'all' && sellerKind(p) !== f.seller) return false;
  const yMin = numIn(f.yearMin) != null ? P.normalizeYear(numIn(f.yearMin)) : null;
  const yMax = numIn(f.yearMax) != null ? P.normalizeYear(numIn(f.yearMax)) : null;
  if (p.year != null) {
    if (!P.yearInRange(p.year, yMin, yMax)) return false;
  } else if (f.strictYear && (yMin != null || yMax != null)) return false;
  const pMin = numIn(f.priceMin); const pMax = numIn(f.priceMax);
  if (p.price != null) {
    if (pMin != null && p.price < pMin * 1e6) return false;
    if (pMax != null && p.price > pMax * 1e6) return false;
  } else if (f.priced) return false;
  const kMax = numIn(f.kmMax);
  if (kMax != null && p.mileage != null && p.mileage > kMax) return false;
  if (skip !== 'gearbox' && f.gearbox.length && !f.gearbox.includes(p.gearbox)) return false;
  if (skip !== 'color' && f.color.length && !f.color.includes(p.color)) return false;
  if (skip !== '_origin' && (f._origin || []).length && !f._origin.includes(p._origin)) return false;
  if (skip !== '_body' && (f._body || []).length && !f._body.includes(p._body)) return false;
  if (f.bodyOk && !bodyClean(p)) return false;
  if (f.engineOk && (!p.engine || conditionClass(p.engine) === 'bad')) return false;
  if (f.kmOk && !usageOk(p)) return false;
  if (skip !== 'opts' && (f.opts || []).length && P.optionFeatures) {
    const of = P.optionFeatures(p);
    if (!f.opts.every((k) => of[k] === true)) return false;
  }
  if (f.priceOk && !(p.price && p._deal && p._deal.expected && p.price <= p._deal.expected * NojaDeals.ZONES.fair)) return false;
  if (f.tracking && !App.meta.activeStages.includes(p._f.stage)) return false;
  if (f.onlyNew && !p.isNew && !p.priceChange) return false;
  if (f.hideSold && p._f.sold) return false;
  // only active ads unless asked; ads you follow up, and those you bought or rejected, are never hidden
  if (B.opts.lifeFilter && !f.showOld && p._life && p._life.status !== 'active' && !p._life.tracked && !FINAL_STAGES.includes(p._f.stage)) return false;
  if (B.opts.extraFilter && !B.opts.extraFilter(p)) return false;
  if (f.keyword) {
    const hay = P.normalizeText(`${p.title} ${p.brand}`);
    if (!P.normalizeText(f.keyword).split(' ').filter(Boolean).every((w) => hay.includes(w))) return false;
  }
  if (B.q) {
    const c = (p._ad && p._ad.crm) || {};
    const hay = P.normalizeText([p.title, p.subtitle, p.color, p.brand, p.body, p.engine, p.chassis, p.gearbox, p.description, c.phone,
      ...(c.notes || []).map((n) => n.text)].join(' '));
    if (!P.normalizeText(B.q).split(' ').every((w) => hay.includes(w))) return false;
  }
  return true;
}

// Filters last while you stay on a page (it redraws itself); a page opened again starts empty.
const FILTER_MEM = new Map();
function saveFilters() { FILTER_MEM.set(B.opts.key, { ...B.filters }); }
function setFilter(patch) {
  Object.assign(B.filters, patch);
  B.limit = LIST_PAGE;
  saveFilters();
  renderFilters(true);
  renderResults();
}
function resetFilters() {
  B.filters = defaultFilters({});
  B.q = '';
  saveFilters();
  renderFilters(true);
  renderResults();
}

function countBy(list, key) {
  const m = new Map();
  for (const p of list) if (p[key]) m.set(p[key], (m.get(p[key]) || 0) + 1);
  return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
}

function renderFilters(force) {
  const box = $('#filters');
  if (!box) return;
  const f = B.filters;
  const posts = B.posts;
  const fresh = posts.filter((p) => p.isNew || p.priceChange).length;
  const optSig = JSON.stringify([countBy(posts, 'gearbox').map((x) => x[0]), countBy(posts, 'color').map((x) => x[0]), f, fresh, posts.length]);
  if (!force && optSig === B.optSig && box.childElementCount) { updateSellerCounts(); return; }
  if (!force && box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { updateSellerCounts(); return; }
  B.optSig = optSig;

  // price (million) and km are grouped while typing and kept as plain digits; the year is not
  const rangeInput = (key, ph) => {
    const money = key === 'priceMin' || key === 'priceMax' || key === 'kmMax';
    let t = null;
    const set = (v) => { clearTimeout(t); t = setTimeout(() => { B.filters[key] = v; saveFilters(); renderResults(); }, 300); };
    if (money) return key === 'kmMax' ? unitField({ placeholder: ph, value: f[key], 'aria-label': ph, suffix: 'کیلومتر' }, set) : moneyField({ placeholder: ph, value: f[key], 'aria-label': ph, store: 'million', car: true }, set);
    const input = h('input', { inputmode: 'numeric', placeholder: ph, value: f[key], 'aria-label': ph });
    input.addEventListener('input', () => set(input.value));
    return input;
  };
  const chipGroup = (key, label) => {
    const opts = countBy(posts.filter((p) => passes(p, f, key)), key);
    const all = countBy(posts, key);
    if (all.length < 2) return null;
    return h('div', { class: 'fgroup' }, h('span', { class: 'label' }, label),
      h('div', { class: 'chips' }, all.map(([v]) => {
        const on = f[key].includes(v);
        const c = (opts.find((o) => o[0] === v) || [v, 0])[1];
        return h('button', {
          class: 'chip-btn', type: 'button', 'aria-pressed': String(on),
          onclick: () => setFilter({ [key]: on ? f[key].filter((x) => x !== v) : [...f[key], v] }),
        }, v, h('small', null, fa(c)));
      })));
  };
  // options written in the ads («۴ گرم»، «پانوراما»…): only those that some ad here states
  const optionGroup = () => {
    if (!P.optionFeatures) return null;
    const sel = f.opts || [];
    const has = (list, k) => list.filter((p) => P.optionFeatures(p)[k] === true).length;
    const shown = posts.filter((p) => passes(p, f, 'opts'));
    const keys = Object.keys(NojaDeals.OPTION_FA).filter((k) => sel.includes(k) || has(posts, k));
    if (!keys.length) return null;
    return h('div', { class: 'fgroup' }, h('span', { class: 'label' }, 'آپشن (نوشته‌شده در آگهی)'),
      h('div', { class: 'chips' }, keys.map((k) => {
        const on = sel.includes(k);
        return h('button', {
          class: 'chip-btn', type: 'button', 'aria-pressed': String(on),
          onclick: () => setFilter({ opts: on ? sel.filter((x) => x !== k) : [...sel, k] }),
        }, NojaDeals.OPTION_FA[k], h('small', null, fa(has(shown, k))));
      })));
  };
  const toggle = (key, label) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: !!f[key], onchange: (e) => setFilter({ [key]: e.target.checked }) }), label);

  const search = h('input', { type: 'search', placeholder: 'جستجو (محله، رنگ، شماره، یادداشت…)', value: B.q, 'aria-label': 'جستجو در آگهی‌ها' });
  let st = null;
  search.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => { B.q = search.value.trim(); B.limit = LIST_PAGE; renderResults(); }, 200); });

  box.replaceChildren(...[
    h('div', { class: 'filters-head' }, h('b', null, icon('sliders', 'sm'), 'فیلترها'),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: resetFilters }, 'پاک کردن همه')),
    h('button', { class: 'btn primary filters-done', type: 'button', onclick: () => $('#filters').classList.remove('open') }, 'نمایش نتایج'),
    h('div', { class: 'fgroup', style: 'border-top:0;padding-top:0' }, search),
    h('div', { class: 'fgroup' }, h('span', { class: 'label' }, 'فروشنده'),
      h('div', { class: 'seg', id: 'sellerSeg' }, [['all', 'همه'], ['personal', 'شخصی'], ['dealer', 'نمایشگاهی'], ['hamrah', 'همراه مکانیک'], ['k45', 'خودرو۴۵']].map(([v, t]) =>
        h('button', { type: 'button', 'data-v': v, 'aria-pressed': String(f.seller === v), onclick: () => setFilter({ seller: v }) }, t, h('small', null, ''))))),
    h('div', { class: 'fgroup' }, h('span', { class: 'label' }, 'قیمت (تومان)'),
      h('div', { class: 'range stack' }, rangeInput('priceMin', 'از'), rangeInput('priceMax', 'تا')),
      h('small', { class: 'muted' }, '۶ یعنی ۶ میلیارد تومان؛ ۸۵۰ یعنی ۸۵۰ میلیون')),
    h('div', { class: 'fgroup' }, h('span', { class: 'label' }, 'سال مدل'),
      h('div', { class: 'range' }, rangeInput('yearMin', 'از'), rangeInput('yearMax', 'تا')),
      // a Western year takes only Western-year ads; both bounds in one calendar (parser.js yearBounds)
      (() => { const w = P.yearWarning(numIn(f.yearMin) != null ? P.normalizeYear(numIn(f.yearMin)) : null, numIn(f.yearMax) != null ? P.normalizeYear(numIn(f.yearMax)) : null); return w ? h('small', { class: 'muted' }, w) : null; })()),
    h('div', { class: 'fgroup' }, h('span', { class: 'label' }, 'حداکثر کارکرد (کیلومتر)'), rangeInput('kmMax', 'مثلاً ۱۵۰۰۰۰')),
    chipGroup('_origin', 'ساخت'),
    chipGroup('_body', 'بدنه'),
    chipGroup('gearbox', 'گیربکس'),
    chipGroup('color', 'رنگ'),
    optionGroup(),
    h('div', { class: 'fgroup' }, h('span', { class: 'label' }, 'وضعیت'),
      B.opts.showOnlyNew ? toggle('onlyNew', `فقط جدیدها و تغییر قیمت‌ها (${fa(fresh)})`) : null,
      toggle('bodyOk', 'فقط بدنهٔ سالم / بی‌رنگ'),
      toggle('engineOk', 'موتور سالم'),
      toggle('kmOk', 'فقط کارکرد معقول یا کم'),
      toggle('priceOk', 'فقط قیمت معقول یا ارزان‌تر'),
      toggle('priced', 'فقط آگهی‌های قیمت‌دار'),
      toggle('tracking', 'فقط آگهی‌های در حال پیگیری'),
      B.opts.lifeFilter ? toggle('showOld', 'نمایش قدیمی‌ها (چند روز است دیده نشده‌اند)') : null),
    f.keyword ? h('div', { class: 'fgroup' }, h('span', { class: 'label' }, 'کلمهٔ لازم در عنوان'),
      h('button', { class: 'tag', type: 'button', onclick: () => setFilter({ keyword: '' }), 'aria-label': `حذف ${f.keyword}` }, f.keyword, icon('x'))) : null,
  ].filter(Boolean));
  updateSellerCounts();
}

function updateSellerCounts() {
  const seg = $('#sellerSeg');
  if (!seg) return;
  const base = B.posts.filter((p) => passes(p, B.filters, 'seller'));
  const counts = { all: base.length };
  for (const k of ['personal', 'dealer', 'hamrah', 'k45']) counts[k] = base.filter((p) => sellerKind(p) === k).length;
  for (const b of $$('button', seg)) $('small', b).textContent = fa(counts[b.dataset.v]);
}

// ---------- results ----------
function sortList(list) {
  const by = (fn, dir) => (a, b) => {
    const x = fn(a); const y = fn(b);
    if (x == null && y == null) return (a.order || 0) - (b.order || 0);
    if (x == null) return 1;
    if (y == null) return -1;
    return dir * (x - y) || (a.order || 0) - (b.order || 0);
  };
  switch (B.sort) {
    case 'price-asc': return list.sort(by((p) => p.price, 1));
    case 'price-desc': return list.sort(by((p) => p.price, -1));
    case 'km-asc': return list.sort(by((p) => p.mileage, 1));
    case 'year-desc': return list.sort(by((p) => P.shamsiYear(p.year), -1));
    case 'published': return list.sort(by((p) => p.publishedAt || null, -1));
    case 'model-year': {
      // biggest model first, then the newest model year, then the best deal / cheapest
      const size = new Map();
      for (const p of list) { const k = P.modelOf(p).key; size.set(k, (size.get(k) || 0) + 1); }
      return list.sort((a, b) => {
        const ka = P.modelOf(a).key; const kb = P.modelOf(b).key;
        return (size.get(kb) - size.get(ka)) || ka.localeCompare(kb) || (P.shamsiYear(b.year) || 0) - (P.shamsiYear(a.year) || 0)
          || ((b._deal ? b._deal.score : -1) - (a._deal ? a._deal.score : -1)) || (a.price || 0) - (b.price || 0);
      });
    }
    case 'deal': return list.sort(by((p) => (p._deal ? p._deal.score : null), -1));
    case 'next-call': return list.sort(by((p) => (p._ad && p._ad.crm && p._ad.crm.nextCallAt) || null, 1));
    case 'updated': return list.sort(by((p) => (p._ad && p._ad.crm && p._ad.crm.updatedAt) || (p._ad && p._ad.firstSeenAt) || null, -1));
    default: return list.sort((a, b) => (a.order || 0) - (b.order || 0));
  }
}

// ---------- «تکمیل آمار این مدل»: a button wherever «مقایسهٔ کافی نداریم» is shown ----------
// It asks the bot (laptop or online panel, the same queue) for a slow search of that model, trim and year;
// the bot makes one saved search (marked «تکمیل آمار»), stops by itself, and rests 7 days when nothing was found.
const FILL_NEED = 5;
const FILL_SENT = new Map(); // key → when this browser asked (shown «در صف» until the bot's state says so)
const fillKeyOf = (f) => `${f.modelKey}|${f.trimKey || ''}|${P.shamsiYear(f.year)}`;
/** { modelKey, label, trim, trimKey, year } of an ad (its year as written in the ad). */
function fillInfoOf(p) {
  const m = P.modelOf(p);
  return { modelKey: m.key, label: m.label, trim: m.trim || '', trimKey: NojaDeals.trimOf(p), year: p.year };
}
/** 'queued' | 'running' | 'rest' | null, from what the bot reports (queue, runs, saved searches). */
function fillStateOf(info) {
  const key = fillKeyOf(info);
  const same = (c) => c && c.fill && fillKeyOf(c.fill) === key;
  if ((App.state.runs || []).some((r) => ACTIVE_RUN.includes(r.status) && same(r.criteria))) return 'running';
  if ((App.state.queue || []).some((q) => same(q.criteria))) return 'queued';
  const s = (App.searches || []).find((x) => same(x.criteria));
  const when = FILL_SENT.get(key);
  if (when && Date.now() - when < 120000 && !(s && s.lastRunAt && s.lastRunAt > when)) return 'queued';
  if (s && s.fill && s.fill.reason === 'none' && Date.now() - (s.fill.at || 0) < 7 * 864e5) return 'rest';
  return null;
}
async function fillAsk(info, force) {
  FILL_SENT.set(fillKeyOf(info), Date.now());
  try {
    await api('/api/scan-batch', { method: 'POST', body: { items: [{ fill: info, fillForce: !!force }] } });
    toast('جستجوی «تکمیل آمار» در نوبت قرار گرفت؛ آهسته و با همان قاعده‌های ربات انجام می‌شود.');
  } catch (e) { FILL_SENT.delete(fillKeyOf(info)); toast(e.message, 'err'); }
  App.refreshState();
}
/** The button and its state: «تکمیل آمار این مدل» · «در صف» · «در حال جستجو» · «X از ۵ آگهی هم‌سال» · the 7-day rest. */
function fillButton(info, n, { live = true } = {}) {
  const box = h('span', { class: 'fill-box' });
  const draw = () => {
    const st = fillStateOf(info);
    const count = h('small', { class: 'muted' }, `${fa(Math.min(n, FILL_NEED))} از ${fa(FILL_NEED)} آگهی هم‌سال`);
    if (st === 'queued') box.replaceChildren(h('button', { class: 'btn sm', type: 'button', disabled: true }, 'در صف'), count);
    else if (st === 'running') box.replaceChildren(h('button', { class: 'btn sm', type: 'button', disabled: true }, 'در حال جستجو…'), count);
    else if (st === 'rest') box.replaceChildren(h('small', { class: 'muted' }, 'آگهی هم‌سال کافی در بازار نیست. '), h('button', { class: 'btn sm', type: 'button', onclick: (e) => { e.stopPropagation(); fillAsk(info, true); } }, 'دوباره امتحان'));
    else box.replaceChildren(h('button', { class: 'btn sm', type: 'button', disabled: !!App.offline, onclick: (e) => { e.stopPropagation(); fillAsk(info, false); } }, 'تکمیل آمار این مدل'), count);
  };
  draw();
  if (live) {
    let seen = false;
    const off = App.onChange((what) => { if (box.isConnected) { seen = true; draw(); } else if (seen) off(); });
  }
  return box;
}

function delta(p) {
  // Only the usual price of the same model + trim + year (mileage and body counted in). The median
  // of the visible list mixes models and depends on this device's filters, so it is not shown.
  // fewer than 5 ads of its model, trim and year: no percent, no verdict — only the count
  if (!p._deal && p._noDeal && p.price) return { cls: 'none', text: `مقایسهٔ کافی نداریم (${fa(p._noDeal.n)} آگهی هم‌سال)` };
  if (!p._deal || !p._deal.expected || !p.price) return null;
  if (p._deal.uncertain) return { cls: 'fair', text: 'قیمت معمول نامطمئن' }; // too few comparable ads: no percent
  const r = p.price / p._deal.expected;
  const ap = p._deal.approx ? 'حدود ' : ''; // compared with nearby years / other trims
  // the same edges as the price bar: «عالی» and «خوب» are under the usual price, «معقول» around it
  if (r <= NojaDeals.ZONES.good) return { cls: 'low', text: `${ap}${fa(Math.max(1, Math.round((1 - r) * 100)))}٪ زیر قیمت معمول` };
  // above the «fair» end of the price bar it is expensive; in between, a reasonable price
  if (r > (p._deal.fairTop || NojaDeals.ZONES.fair)) return { cls: 'high', text: `${ap}${fa(Math.round((r - 1) * 100))}٪ بالای قیمت معمول` };
  return { cls: 'fair', text: `${p._deal.approx ? 'تقریباً ' : ''}قیمت معقول` };
}

function priceChangeOf(p) {
  if (p.priceChange) return p.priceChange;
  if (p._f && p._f.priceDrop) return p._f.priceDrop;
  return null;
}

function priceChangeBadge(p) {
  const pc = priceChangeOf(p);
  if (!pc || pc.from == null || !NojaDeals.priceChange(pc.from, pc.to)) return null; // under 1% is no change
  const diff = pc.to - pc.from;
  return h('span', { class: `delta ${diff < 0 ? 'low' : 'high'}`, title: `قبلاً ${formatPrice(pc.from)} تومان` },
    `${formatPrice(Math.abs(diff))} ${diff < 0 ? 'ارزان‌تر شد' : 'گران‌تر شد'}`);
}

// Only the first ads are drawn (drawing all 1,400 cards took 8 seconds); more come while scrolling.
const LIST_PAGE = 50;
let moreObserver = null;
function showMore() {
  if (!B || !B.list || (B.limit || LIST_PAGE) >= B.list.length) return;
  B.limit = (B.limit || LIST_PAGE) + LIST_PAGE;
  renderResults();
}

function renderResults() {
  if (!B || !$('#results')) return;
  const list = sortList(B.posts.filter((p) => passes(p, B.filters)));
  const med = P.median(list.map((p) => p.price).filter((n) => n > 0));
  B.median = med;
  B.list = list;
  const active = B.opts.active ? B.opts.active() : false;

  const prices = list.map((p) => p.price).filter((n) => n > 0);
  const summary = [];
  const fresh = list.filter((p) => p.isNew).length;
  if (fresh) summary.push(h('span', { class: 'new-pill' }, `${fa(fresh)} جدید`), ' ');
  if (med) summary.push(h('span', null, 'میانهٔ قیمت ', h('b', null, formatPrice(med))));
  if (prices.length) summary.push(h('span', null, ' · ارزان‌ترین ', h('b', null, formatPrice(Math.min(...prices)))));
  const personal = list.filter((p) => p.seller === 'personal').length;
  if (list.length) summary.push(h('span', null, ` · ${fa(personal)} شخصی، ${fa(list.length - personal)} نمایشگاهی`));

  const sortOpts = [['default', 'جدیدترین در سایت'], ['price-asc', 'ارزان‌ترین'], ['price-desc', 'گران‌ترین'], ['km-asc', 'کم‌کارکردترین'], ['year-desc', 'جدیدترین مدل'], ['published', 'تازه‌ترین انتشار'], ['model-year', 'مدل و سال'],
    ['deal', 'بهترین پیشنهاد'], ['updated', 'آخرین پیگیری'], ['next-call', 'نزدیک‌ترین تماس']];
  const sortSel = h('select', { 'aria-label': 'مرتب‌سازی', onchange: (e) => { B.sort = e.target.value; B.limit = LIST_PAGE; prefs.set(B.opts.sortKey || 'noja.sort', B.sort); renderResults(); } },
    sortOpts.map(([v, t]) => h('option', { value: v, selected: B.sort === v }, t)));
  const viewBtn = (v, ic, label) => h('button', { type: 'button', 'aria-pressed': String(B.view === v), 'aria-label': label, title: label,
    onclick: () => { B.view = v; prefs.set('noja.view', v); B.rows.clear(); renderResults(); } }, icon(ic));

  $('#resultsHead').replaceChildren(
    h('div', null,
      h('h2', null, B.opts.title ? B.opts.title(list.length) : `${fa(list.length)} آگهی`,
        B.posts.length !== list.length ? h('span', { class: 'muted', style: 'font-size:15px;font-weight:400' }, ` از ${fa(B.posts.length)}`) : null),
      h('div', { class: 'summary' }, summary)),
    h('div', { class: 'toolbar' },
      h('button', { class: 'btn filters-toggle', type: 'button', onclick: () => $('#filters').classList.add('open') }, icon('sliders', 'sm'), 'فیلترها'),
      sortSel,
      h('div', { class: 'toggle', role: 'group', 'aria-label': 'نحوهٔ نمایش' }, viewBtn('list', 'list', 'نمایش فهرستی'), viewBtn('table', 'table', 'نمایش جدولی')),
      h('button', { class: 'btn icon-only', type: 'button', title: 'خروجی اکسل (CSV)', 'aria-label': 'خروجی اکسل', onclick: exportCsv }, icon('download'))));

  const box = $('#results');
  const drawn = list.slice(0, B.limit || LIST_PAGE);
  if (!list.length) {
    if (!B.posts.length && active) box.replaceChildren(skeletons());
    else if (!B.posts.length) box.replaceChildren(h('div', { class: 'empty' }, icon('search'), h('b', null, B.opts.emptyTitle || 'آگهی‌ای نیست'), B.opts.emptyText || ''));
    else {
      box.replaceChildren(h('div', { class: 'empty' }, icon('sliders'), h('b', null, 'هیچ آگهی‌ای با این فیلترها نیست'),
        h('p', null, `${fa(B.posts.length)} آگهی هست، ولی فیلترها همه را کنار گذاشته‌اند.`),
        h('button', { class: 'btn', type: 'button', onclick: resetFilters }, 'پاک کردن فیلترها')));
    }
    B.rows.clear();
  } else if (B.view === 'table') {
    box.replaceChildren(renderTable(drawn, med));
    B.rows.clear();
  } else {
    let ul = $('.list', box);
    if (!ul || $('.skeleton', box) || $('.empty', box)) { ul = h('div', { class: 'list' }); box.replaceChildren(ul); B.rows.clear(); }
    const seen = new Set();
    drawn.forEach((p, i) => {
      const d = delta(p, med);
      const c = (p._ad && p._ad.crm) || {};
      const sig = `${B.compare.has(p.token)}|${d ? d.text : ''}|${c.updatedAt || 0}|${p._f.sold}|${p._f.callDue}|${p.price}|${p._deal ? `${p._deal.level}${p._deal.discount.toFixed(3)}` : ''}`;
      let entry = B.rows.get(p.token);
      if (!entry || entry.sig !== sig) {
        const el = renderRow(p, d);
        if (entry) { entry.el.replaceWith(el); el.style.animation = 'none'; }
        entry = { el, sig };
        B.rows.set(p.token, entry);
      }
      seen.add(p.token);
      if (ul.children[i] !== entry.el) ul.insertBefore(entry.el, ul.children[i] || null);
    });
    for (const [token, entry] of B.rows) if (!seen.has(token)) { entry.el.remove(); B.rows.delete(token); }
    // «مدل و سال»: a small heading above the first ad of each model + year.
    let prev = '';
    drawn.forEach((p) => {
      const el = B.rows.get(p.token).el;
      const m = P.modelOf(p);
      const key = `${m.key}|${p.year || ''}`;
      if (B.sort === 'model-year' && key !== prev) el.dataset.group = `${m.label}${p.year ? ` · ${yearFa(p.year)}` : ''}`;
      else delete el.dataset.group;
      prev = key;
    });
    let more = $('.more-row', ul);
    if (drawn.length < list.length) {
      if (!more) more = h('button', { class: 'btn more-row', type: 'button', onclick: showMore });
      more.textContent = `نمایش ${fa(Math.min(LIST_PAGE, list.length - drawn.length))} آگهی دیگر (${fa(list.length - drawn.length)} مانده)`;
      ul.append(more);
      // while scrolling, the next ones come by themselves
      if (typeof IntersectionObserver === 'function') {
        if (moreObserver) moreObserver.disconnect();
        moreObserver = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) showMore(); }, { rootMargin: '600px' });
        moreObserver.observe(more);
      }
    } else if (more) { more.remove(); if (moreObserver) moreObserver.disconnect(); }
    const sk = $('.skeleton', ul);
    if (active) { if (!sk) ul.append(h('div', { class: 'skeleton', 'aria-hidden': 'true' })); else ul.append(sk); } else if (sk) sk.remove();
  }
  if (B.opts.below) $('#belowBox').replaceChildren(B.opts.below() || '');
  renderTray();
}

function followLine(p) {
  const f = p._f;
  const c = (p._ad && p._ad.crm) || {};
  const bits = [];
  if (f.sold) bits.push(h('span', { class: 'cond bad' }, icon('alert'), 'از سایت حذف شد (احتمالاً فروخته شد)'));
  if (NojaDeals.invalidPrice(p)) bits.push(h('span', { class: 'cond bad', title: 'کمتر از ۲۰۰ میلیون یا بیشتر از ۲۰ میلیارد تومان؛ در قیمت معمول حساب نمی‌شود' }, icon('alert'), 'قیمت نامعتبر'));
  if (f.visitOverdue) bits.push(h('span', { class: 'cond bad' }, icon('alert'), 'نتیجهٔ بازدید ثبت نشده'));
  else if (f.stage === 'visit' && c.visitAt) bits.push(h('span', { class: 'cond info' }, icon('calendar'), `بازدید ${whenFa(c.visitAt)}`));
  if (c.nextCallAt && !['bought', 'rejected'].includes(f.stage)) {
    bits.push(h('span', { class: `cond ${f.callDue ? 'warn' : 'info'}` }, icon('phone'), f.callDue ? `وقت تماس است (${whenFa(c.nextCallAt)})` : `تماس ${whenFa(c.nextCallAt)}`));
  }
  if (f.missed) bits.push(h('span', { class: 'cond' }, `${fa(f.missed)} بار جواب نداد`));
  if (c.phone) bits.push(h('span', { class: 'cond num', dir: 'ltr' }, faDigits(c.phone)));
  if (f.stage === 'rejected' && c.rejectReason) bits.push(h('span', { class: 'cond' }, `دلیل حذف: ${c.rejectReason}`));
  return bits;
}

function renderRow(p, d) {
  const img = safeImg((p.images || [])[0]);
  const f = p._f;
  const cmp = B.compare.has(p.token);
  const shortlisted = f.stage === 'shortlist';
  const cond = (label, value) => {
    if (!value) return null;
    const c = conditionClass(value);
    return h('span', { class: `cond${c ? ` ${c}` : ''}`, title: `${label}: ${value}` }, c === 'bad' ? icon('alert') : c === 'good' ? icon('check') : null, `${label}: ${value}`);
  };
  const bodyCond = (x) => {
    const b = bodyChip(x);
    return b ? h('span', { class: `cond${b.cls ? ` ${b.cls}` : ''}`, title: b.title }, b.cls === 'bad' ? icon('alert') : b.cls === 'good' ? icon('check') : null, b.text) : null;
  };
  const follow = followLine(p);
  return h('article', { class: `row${f.sold ? ' sold' : ''}${f.callDue ? ' due' : ''}`, tabindex: '0', 'aria-label': p.title, 'data-token': p.token,
    onclick: () => openDrawer(p.token), onkeydown: (e) => { if (e.key === 'Enter') openDrawer(p.token); } },
    h('div', { class: 'thumb' },
      img ? h('img', { src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : icon('image', 'lg'),
      p.images && p.images.length > 1 ? h('span', { class: 'count' }, icon('image', 'sm'), fa(p.imagesN || p.images.length)) : null),
    h('div', { class: 'row-main' },
      h('div', { class: 'row-top' }, f.stage !== 'new' ? stageChip(f.stage) : null, p.isNew ? h('span', { class: 'new-pill' }, 'جدید') : null, sourceChip(p),
        p._origin ? h('span', { class: 'car-class', title: 'ساخت و بدنه (از روی مدل و سال آگهی)' }, `${p._origin} · ${p._body}`) : null,
        lifePill(p._life)),
      h('h3', null, p.title || 'بدون عنوان'),
      B.opts.rowNote ? B.opts.rowNote(p) : null,
      publishedLine(p),
      h('div', { class: 'facts' },
        p.year || p.yearText ? h('span', null, icon('calendar'), p.year ? yearFa(p.year) : p.yearText) : null,
        p.mileage != null || p.mileageText ? h('span', { class: 'num' }, icon('gauge'), p.mileage != null ? `${fa(p.mileage)} کیلومتر` : p.mileageText, usageChip(p)) : null,
        p.gearbox ? h('span', null, icon('gear'), p.gearbox) : null,
        p.color ? h('span', null, icon('palette'), p.color) : null),
      h('div', { class: 'conds' }, follow.length ? follow : [bodyCond(p), cond('موتور', p.engine), conditionClass(p.chassis) === 'bad' ? cond('شاسی', p.chassis) : null, ...optionChips(p, 3), ...valueChips(p, 3)], bodyTagChip(p))),
    h('div', { class: 'row-side' },
      p.price ? h('div', { class: 'price num' }, formatPrice(p.price), ' ', h('small', null, 'تومان')) : h('div', { class: 'price none' }, p.priceText || 'بدون قیمت'),
      dealBadge(p._deal),
      d ? h('span', { class: `delta ${d.cls}` }, d.cls === 'fair' ? null : icon('trend', 'sm'), d.text) : null,
      !p._deal && p._noDeal && p.price && p.year ? fillButton(fillInfoOf(p), p._noDeal.n, { live: false }) : null,
      priceChangeBadge(p),
      sellerBadge(p),
      h('div', { class: 'row-actions' },
        ['new', 'shortlist'].includes(f.stage) ? h('button', { class: 'btn ghost icon-only sm star', type: 'button', 'aria-pressed': String(shortlisted),
          'aria-label': shortlisted ? 'برداشتن از فهرست کوتاه' : 'افزودن به فهرست کوتاه', title: shortlisted ? 'برداشتن از فهرست کوتاه' : 'افزودن به فهرست کوتاه',
          onclick: (e) => { e.stopPropagation(); App.crm(p.token, { action: 'stage', stage: shortlisted ? 'new' : 'shortlist' }); } }, icon('star')) : null,
        h('button', { class: 'btn ghost icon-only sm cmp-toggle', type: 'button', 'aria-pressed': String(cmp), 'aria-label': 'افزودن به مقایسه', title: 'افزودن به مقایسه',
          onclick: (e) => { e.stopPropagation(); toggleCompare(p.token); } }, icon('compare')),
        safeDivarUrl(p.url) ? h('a', { class: 'btn ghost icon-only sm', href: safeDivarUrl(p.url), target: '_blank', rel: 'noopener', 'aria-label': `باز کردن در ${siteIn(p.source)}`, title: `باز کردن در ${siteIn(p.source)}`,
          onclick: (e) => e.stopPropagation() }, icon('external')) : null)));
}

function renderTable(list, med) {
  const cols = [['', null], ['عنوان', null], ['مرحله', null], ['فروشنده', null], ['قیمت', 'price'], ['مدل', 'year'], ['کارکرد', 'km'],
    ['رنگ', null], ['گیربکس', null], ['بدنه', null], ['تماس بعدی', null], ['محل', null]];
  const sortFor = { price: 'price-asc', year: 'year-desc', km: 'km-asc' };
  const head = h('tr', null, cols.map(([t, k]) => h('th', null, k
    ? h('button', { type: 'button', onclick: () => { B.sort = k === 'price' && B.sort === 'price-asc' ? 'price-desc' : sortFor[k]; prefs.set(B.opts.sortKey || 'noja.sort', B.sort); renderResults(); } }, t, icon('sort', 'sm'))
    : t)));
  const rows = list.map((p) => {
    const img = safeImg((p.images || [])[0]);
    const d = delta(p, med);
    const c = (p._ad && p._ad.crm) || {};
    const cell = (v, cls) => h('td', cls ? { class: cls } : null, v || '—');
    return h('tr', { onclick: () => openDrawer(p.token), class: p._f.sold ? 'sold' : null },
      h('td', null, img ? h('img', { src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : ''),
      h('td', { class: 't' }, p.title),
      h('td', null, stageChip(p._f.stage)),
      h('td', null, sellerBadge(p)),
      h('td', { class: 'num' }, p.price ? formatPrice(p.price) : (p.priceText || '—'), d ? h('div', null, h('span', { class: `delta ${d.cls}` }, d.text)) : null),
      cell(p.year ? yearFa(p.year) : p.yearText),
      cell(p.mileage != null ? fa(p.mileage) : p.mileageText, 'num'),
      cell(p.color), cell(p.gearbox), cell(p.body, conditionClass(p.body)),
      cell(c.nextCallAt ? whenFa(c.nextCallAt) : '', p._f.callDue ? 'bad' : null),
      cell([P.placeOf(p.subtitle), p.publishedAt ? `انتشار ${p.publishedApprox ? roughAgoFa(p.publishedAt) : agoFa(p.publishedAt)}` : ''].filter(Boolean).join(' · ')));
  });
  return h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, head), h('tbody', null, rows)));
}

function toggleCompare(token) {
  if (B.compare.has(token)) B.compare.delete(token);
  else if (B.compare.size >= 4) { toast('حداکثر ۴ آگهی را می‌شود با هم مقایسه کرد.', 'err'); return; } else B.compare.add(token);
  renderResults();
  if (overlay && overlay.token === token) openDrawer(token, true);
}

function renderTray() {
  const box = $('#trayBox');
  if (!box) return;
  if (!B.compare.size) { box.replaceChildren(); return; }
  box.replaceChildren(h('div', { class: 'tray', role: 'region', 'aria-label': 'مقایسه' },
    icon('compare'), `${fa(B.compare.size)} آگهی برای مقایسه`,
    h('button', { class: 'btn primary sm', type: 'button', disabled: B.compare.size < 2, onclick: openCompare }, 'مقایسه کن'),
    h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { B.compare.clear(); renderResults(); } }, 'پاک کردن')));
}

// ---------- overlays ----------
let overlay = null;
function closeOverlay() {
  if (!overlay) return;
  overlay.nodes.forEach((n) => n.remove());
  document.removeEventListener('keydown', overlay.onKey);
  document.body.style.overflow = '';
  const back = overlay.returnFocus;
  overlay = null;
  if (back && back.isConnected) back.focus();
}

function openOverlay(nodes, onKey, extra) {
  const returnFocus = overlay ? overlay.returnFocus : document.activeElement;
  if (overlay) { overlay.nodes.forEach((n) => n.remove()); document.removeEventListener('keydown', overlay.onKey); }
  const keyHandler = (e) => { if (e.key === 'Escape') closeOverlay(); else if (onKey) onKey(e); };
  document.addEventListener('keydown', keyHandler);
  document.body.style.overflow = 'hidden';
  nodes.forEach((n) => document.body.append(n));
  overlay = { nodes, onKey: keyHandler, returnFocus, ...extra };
}

/** Small dialog (used for «حذف با دلیل»). */
/** The grey label of an ad that is not active: «۴ روز است دیده نشده», «حذف‌شده از سایت». */
function lifePill(L) {
  if (!L || L.status === 'active') return null;
  const text = L.removed ? 'حذف‌شده از سایت' : L.days != null ? `${fa(L.days)} روز است دیده نشده` : 'دیده نشده';
  return h('span', { class: `life-pill ${L.status}`, title: L.status === 'old' ? 'چند روز است ربات این آگهی را در فهرست سایت ندیده؛ شاید فروخته شده' : 'بایگانی: از سایت حذف شده یا مدت زیادی دیده نشده' }, text);
}

function openDialog(title, body, actions) {
  const prev = overlay;
  const back = h('div', { class: 'scrim top', onclick: () => close() });
  const dlg = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('h3', null, title), body, h('div', { class: 'dialog-actions' }, actions(close)));
  function close() { back.remove(); dlg.remove(); document.removeEventListener('keydown', esc, true); }
  function esc(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  document.addEventListener('keydown', esc, true);
  document.body.append(back, dlg);
  const first = $('button, input, textarea', dlg);
  if (first) first.focus();
  void prev;
  return close;
}

/** Set (or, the same value again, clear) the body condition of an ad by hand. */
async function setBodyCondition(token, value) {
  try {
    await App.crm(token, { action: 'bodyCondition', value });
    await App.refreshAds(true); // the prices of its model are worked out again with the new value
  } catch (_) { /* App.crm already told the user */ }
}

/** The small chip beside an ad: its hand-set body condition (a tap opens the five, the same again clears), or a gray note to look at the photos. */
function bodyTagChip(p) {
  if (!can('market.ads_edit')) return null;
  const cur = (p._ad && p._ad.crm && p._ad.crm.bodyCondition) || '';
  const item = BODY_MANUAL_LIST.find((x) => x[0] === cur);
  const open = (e) => {
    e.stopPropagation();
    const list = h('div', { class: 'bc-list' }, BODY_MANUAL_LIST.map(([key, label, cls]) => h('button', {
      class: `btn bc-opt ${cls}`, type: 'button', 'aria-pressed': String(key === cur),
      onclick: () => { close(); setBodyCondition(p.token, key === cur ? '' : key); },
    }, key === cur ? icon('check', 'sm') : null, label)));
    const close = openDialog('وضعیت بدنهٔ این آگهی', h('div', null, list, h('p', { class: 'muted' }, 'وقتی بگذاریدش، قیمت معمول مدل با آن حساب می‌شود. دوباره زدن روی همان مقدار، آن را برمی‌دارد.')), (cl) => [h('button', { class: 'btn', type: 'button', onclick: cl }, 'بستن')]);
  };
  const sheet = !cur && bodyOf(p).sheet;
  return h('span', { class: 'bc-wrap' },
    h('button', { class: `cond bc-chip${item ? ` ${item[2]}` : ' bc-empty'}`, type: 'button', title: 'وضعیت بدنه (دستی)', 'aria-label': 'وضعیت بدنه، دستی', onclick: open, onkeydown: (e) => e.stopPropagation() },
      item ? item[1] : '+ وضعیت بدنه'),
    sheet ? h('span', { class: 'cond bc-sheet', title: 'در متن آگهی از کارشناسی نوشته؛ وضعیت بدنه از روی آن حدس زده نمی‌شود' }, 'کارشناسی در عکس‌هاست') : null);
}

function rejectDialog(token) {
  let reason = '';
  const note = h('textarea', { rows: 2, placeholder: 'توضیح (اختیاری)' });
  const chips = h('div', { class: 'chips' }, App.meta.rejectReasons.map((r) => h('button', {
    class: 'chip-btn', type: 'button', 'aria-pressed': 'false',
    onclick: (e) => { reason = r; $$('button', chips).forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); },
  }, r)));
  openDialog('چرا این آگهی حذف شود؟', h('div', null, chips, note), (close) => [
    h('button', { class: 'btn ghost', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      if (!reason) { toast('یک دلیل انتخاب کنید.', 'err'); return; }
      const full = note.value.trim() ? `${reason} — ${note.value.trim()}` : reason;
      await App.crm(token, { action: 'reject', reason: full });
      close();
      toast('به «حذف‌شده‌ها» رفت. هر وقت خواستید برمی‌گردد.');
    } }, icon('trash', 'sm'), 'حذف'),
  ]);
}

// ---------- drawer (ad details + follow-up) ----------
function quickTimes() {
  const now = new Date();
  const at = (days, hour) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.getTime(); };
  const list = [['۱ ساعت بعد', Date.now() + 60 * 60 * 1000]];
  if (now.getHours() < 17) list.push(['امروز ساعت ۱۸', at(0, 18)]);
  list.push(['فردا ۱۰ صبح', at(1, 10)], ['فردا ۱۸', at(1, 18)], ['پس‌فردا ۱۰ صبح', at(2, 10)]);
  return list;
}

// what is typed or picked in an ad's follow-up and not yet saved (the drawer is drawn again after every save)
const CRM_DRAFT = new Map();
const CRM_OPEN = { more: false };
function crmDraft(token) {
  if (!CRM_DRAFT.has(token)) CRM_DRAFT.set(token, { note: '', offer: undefined, tab: '', remind: '', day: null, hour: 17, phone: false });
  return CRM_DRAFT.get(token);
}

/** «⋯» beside the title: the follow-up stage and removing the ad. */
function crmMenu(p) {
  if (!p._ad || p._f.stage === 'rejected') return null;
  const stageSel = h('select', { 'aria-label': 'مرحلهٔ پیگیری', onchange: (e) => App.crm(p.token, { action: 'stage', stage: e.target.value }) },
    Object.entries(App.meta.stages).filter(([k]) => k !== 'rejected').map(([k, v]) => h('option', { value: k, selected: p._f.stage === k }, v)));
  return h('details', { class: 'cw-more crm-menu' },
    h('summary', { class: 'btn sm icon-only', 'aria-label': 'مرحله و حذف', title: 'مرحله و حذف' }, icon('more', 'sm')),
    h('div', { class: 'crm-menu-b card' },
      h('label', { class: 'field' }, h('span', null, 'مرحلهٔ پیگیری'), stageSel),
      h('button', { class: 'btn danger-ghost sm', type: 'button', onclick: () => rejectDialog(p.token) }, icon('trash', 'sm'), 'حذف با دلیل')));
}

function crmSection(p) {
  const ad = p._ad;
  if (!ad) return h('div', { class: 'crm muted' }, 'این آگهی هنوز در حافظه نیست.');
  const c = ad.crm || {};
  const f = p._f;
  const act = (body) => App.crm(p.token, body);

  if (f.stage === 'rejected') {
    return h('div', { class: 'crm' }, h('div', { class: 'crm-rejected' }, icon('trash'),
      h('div', { class: 'grow' }, h('b', null, 'حذف شده'), h('div', null, c.rejectReason || '')),
      h('button', { class: 'btn sm', type: 'button', onclick: () => act({ action: 'restore' }) }, icon('undo', 'sm'), 'برگرداندن')),
    timeline(c));
  }
  const d = crmDraft(p.token);

  // ----- the seller -----
  const phone = h('input', { type: 'tel', dir: 'ltr', placeholder: 'شمارهٔ فروشنده', value: c.phone || '', 'aria-label': 'شمارهٔ فروشنده',
    onchange: (e) => act({ action: 'set', phone: e.target.value }) });
  const tel = c.phone ? `tel:${P.toEnDigits(c.phone).replace(/[^\d+]/g, '')}` : null;
  const phoneRow = h('div', { class: 'crm-row' }, phone, tel ? h('a', { class: 'btn accent', href: tel }, icon('phone', 'sm'), 'زنگ بزن') : null);
  const addPhone = h('button', { class: 'btn sm', type: 'button', onclick: () => { d.phone = true; addPhone.replaceWith(phoneRow); phone.focus(); } }, icon('plus', 'sm'), 'شمارهٔ فروشنده');

  const noteBox = h('textarea', { rows: 3, placeholder: 'یادداشت: چه گفت؟ چه چیزی را باید بپرسم؟', 'aria-label': 'یادداشت', oninput: (e) => { d.note = e.target.value; } }, d.note);
  const call = (result, msg) => async () => {
    const note = noteBox.value;
    d.note = ''; // it goes with the call
    try { await act({ action: 'call', result, note }); if (msg) toast(msg); } catch (_) { d.note = note; }
  };

  // ----- reminder | visit: nothing is scheduled unless it is picked here and saved -----
  const press = (box, on) => $$('button[data-k]', box).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === String(on))));
  const pick = (key, label, on, fn) => h('button', { class: 'chip-btn', type: 'button', 'data-k': key, 'aria-pressed': String(on), onclick: fn }, label);
  const remindChips = h('div', { class: 'chips' }, quickTimes().map(([label]) => pick(label, label, d.remind === label, () => {
    d.remind = d.remind === label ? '' : label; d.day = null; press(remindChips, d.remind); press(dayChips, d.day);
  })), c.nextCallAt ? h('button', { class: 'chip-btn', type: 'button', onclick: () => act({ action: 'schedule', at: null }) }, icon('x', 'sm'), 'برداشتن') : null);
  const dayChips = h('div', { class: 'chips' }, [[0, 'امروز'], [1, 'فردا'], [2, 'پس‌فردا'], [3, dateFa(Date.now() + 3 * DAY).split(' ')[0]]].map(([n, label]) => pick(n, label, d.day === n, () => {
    d.day = d.day === n ? null : n; d.remind = ''; press(dayChips, d.day); press(remindChips, d.remind);
  })));
  const hourSel = h('select', { 'aria-label': 'ساعت بازدید', onchange: (e) => { d.hour = Number(e.target.value); } },
    Array.from({ length: 14 }, (_, i) => i + 8).map((hr) => h('option', { value: hr, selected: hr === d.hour }, `ساعت ${faDigits(hr)}`)));
  const panes = {
    remind: h('div', { class: 'crm-pane' },
      h('div', { class: 'crm-sub' }, c.nextCallAt ? ['تماس بعدی: ', h('b', { class: f.callDue ? 'bad' : null }, whenFa(c.nextCallAt))] : 'یادآوری تماس ندارد'),
      remindChips),
    visit: h('div', { class: 'crm-pane' },
      f.stage === 'visit' && c.visitAt
        ? h('div', { class: 'crm-row wrap' }, h('span', null, 'قرار: ', h('b', { class: f.visitOverdue ? 'bad' : null }, whenFa(c.visitAt))),
          h('button', { class: 'btn sm good', type: 'button', onclick: () => act({ action: 'visited', note: noteBox.value }) }, icon('check', 'sm'), 'بازدید انجام شد'))
        : null,
      dayChips, hourSel),
  };
  const seg = h('div', { class: 'stage-tabs crm-seg', role: 'tablist' });
  const show = (tab) => {
    d.tab = tab;
    for (const b of seg.children) b.setAttribute('aria-selected', String(b.dataset.t === tab));
    for (const k of Object.keys(panes)) panes[k].hidden = k !== tab;
  };
  for (const [k, label] of [['remind', 'یادآوری'], ['visit', 'بازدید']]) seg.append(h('button', { type: 'button', role: 'tab', 'data-t': k, onclick: () => show(k) }, label));
  show(d.tab || (f.stage === 'visit' ? 'visit' : 'remind'));

  // ----- price, note and one save -----
  const saved = c.offer ? String(Math.round(c.offer)) : '';
  const offer = moneyField({ car: true, placeholder: 'مثلاً ۱۵۰۰', value: d.offer === undefined ? saved : d.offer, 'aria-label': 'قیمت پیشنهادی من' }, (v) => { d.offer = v; });
  const save = async () => {
    const jobs = []; // [request, the draft field it empties, its empty value, message]
    if (d.offer !== undefined && d.offer !== saved) { const n = numIn(d.offer); jobs.push([{ action: 'set', offer: n == null ? null : n }, 'offer', undefined]); }
    if (noteBox.value.trim()) jobs.push([{ action: 'note', text: noteBox.value }, 'note', '']);
    const time = d.tab === 'remind' && quickTimes().find(([label]) => label === d.remind);
    if (time) jobs.push([{ action: 'schedule', at: time[1] }, 'remind', '']);
    if (d.tab === 'visit' && d.day != null) {
      const at = new Date(); at.setDate(at.getDate() + d.day); at.setHours(d.hour, 0, 0, 0);
      jobs.push([{ action: 'visit', at: at.getTime() }, 'day', null, `قرار بازدید ${whenFa(at.getTime())} ثبت شد.`]);
    }
    if (!jobs.length) { toast('چیزی برای ثبت انتخاب یا نوشته نشده', 'err'); return; }
    for (const [body, key, empty] of jobs) {
      const old = d[key];
      d[key] = empty;
      try { await act(body); } catch (_) { d[key] = old; return; }
    }
    toast((jobs.find((j) => j[3]) || [])[3] || 'ثبت شد.');
  };

  return h('div', { class: 'crm' },
    f.sold ? h('div', { class: 'crm-alert' }, icon('alert'), 'این آگهی از سایت حذف شده؛ احتمالاً فروخته شده است.') : null,
    f.visitOverdue ? h('div', { class: 'crm-alert' }, icon('alert'), 'زمان بازدید گذشته؛ نتیجه را ثبت کنید.') : null,
    c.phone || d.phone ? phoneRow : addPhone,
    h('div', { class: 'crm-calls' },
      h('button', { class: 'btn good', type: 'button', onclick: call('answered') }, 'جواب داد'),
      h('button', { class: 'btn', type: 'button', onclick: call('no-answer', 'ثبت شد؛ تماس بعدی خودکار زمان‌بندی شد.') }, 'جواب نداد'),
      h('button', { class: 'btn', type: 'button', title: 'خاموش / در دسترس نیست', onclick: call('off') }, 'خاموش')),
    f.missed ? h('span', { class: 'muted crm-sub' }, `${fa(f.missed)} بار پشت سر هم جواب نداده`) : null,
    h('div', { class: 'crm-block' }, seg, panes.remind, panes.visit),
    h('div', { class: 'crm-pair' },
      h('div', { class: 'field' }, h('span', null, 'قیمت پیشنهادی من'), offer,
        p.price && c.offer ? h('small', { class: 'muted' }, `${formatPrice(Math.abs(p.price - c.offer))} ${c.offer < p.price ? 'کمتر' : 'بیشتر'} از قیمت آگهی`) : null),
      h('label', { class: 'field' }, h('span', null, 'یادداشت'), noteBox)),
    h('button', { class: 'btn accent crm-save', type: 'button', onclick: save }, 'ثبت'),
    timeline(c));
}

/** Green chips for recent repairs and extras (red for bad signs), from the ad text. */
function valueChips(p, max = 99) {
  const tags = P.valueTags(p);
  const good = tags.filter((t) => !t.bad).slice(0, max);
  const bad = tags.filter((t) => t.bad);
  return [...bad.map((t) => h('span', { class: 'vtag bad' }, icon('alert', 'sm'), t.label)),
    ...good.map((t) => h('span', { class: 'vtag' }, icon('check', 'sm'), t.label))];
}

/** Blue chips for the options written in the ad («۴ گرم»، «پانوراما»، «فول»…). */
function optionChips(p, max = 99) {
  return (P.optionLabels ? P.optionLabels(p) : []).slice(0, max).map((o) => h('span', { class: 'vtag opt' }, o.label));
}

/** Drawer: «آپشن‌ها», and how much they moved the usual price (when this model has enough ads to tell). */
function optionBlock(p) {
  const chips = optionChips(p);
  if (!chips.length) return null;
  const o = p._deal && p._deal.options;
  const pc = o ? Math.round((o.factor - 1) * 1000) / 10 : 0;
  const worth = o && pc ? `قیمت معمول ${fa(Math.abs(pc))}٪ ${pc > 0 ? 'بیشتر' : 'کمتر'} حساب شد` : 'اثرشان روی قیمت هنوز معلوم نیست';
  return h('div', { class: 'd-values' }, h('div', { class: 'd-values-h' }, h('b', null, 'آپشن‌ها'), h('small', null, worth)),
    h('div', { class: 'conds' }, chips));
}

/** Drawer: «امکانات و تعمیرات» with roughly how much they are worth. */
function valueBlock(p) {
  const tags = P.valueTags(p);
  if (!tags.length) return null;
  const b = P.valueBoost(tags);
  const worth = Math.abs(b) < 0.002 ? '' : b > 0 ? `حدود ${fa(Math.round(b * 1000) / 10)}٪ ارزش بیشتر` : `حدود ${fa(Math.round(-b * 1000) / 10)}٪ ارزش کمتر`;
  return h('div', { class: 'd-values' }, h('div', { class: 'd-values-h' }, h('b', null, 'امکانات و تعمیرات'), worth ? h('small', null, worth) : null),
    h('div', { class: 'conds' }, valueChips(p)));
}

/** Drawer: where this ad's price sits against «قیمت‌یاب» for the same model, trim and year. */
function guideLine(p) {
  const g = typeof guideOf === 'function' && p.price && !p._noDeal ? guideOf(p) : null; // no verdict, no percent against the guide either
  if (!g) return null;
  // With a price bar, all the numbers for this ad are there (one set, its mileage and body
  // counted in). A second «market / good buy» line here only contradicted it.
  if (p._deal) return h('div', { class: 'd-guide' }, h('a', { href: `#/prices?model=${encodeURIComponent(g.modelKey)}` }, 'قیمت همهٔ سال‌ها و تیپ‌های این مدل در قیمت‌یاب'));
  const diff = (p.price - g.market) / g.market;
  const pct = fa(Math.abs(Math.round(diff * 100)));
  const where = Math.abs(diff) < 0.01 ? 'هم‌قیمت بازار' : diff < 0 ? `${pct}٪ زیر قیمت بازار` : `${pct}٪ بالای قیمت بازار`;
  const boost = P.valueBoost(P.valueTags(p));
  const why = diff > 0.01 && boost > 0.002
    ? `ولی امکانات و تعمیرات تازه‌اش حدود ${fa(Math.round(Math.min(boost, diff) * 100))}٪ از این اختلاف را توجیه می‌کند`
    : null;
  return h('div', { class: 'd-guide' },
    h('span', null, 'قیمت بازار ', h('b', { class: 'num' }, formatPrice(g.market)), ` · ${where}`),
    why ? h('span', { class: 'why' }, why) : null,
    h('span', null, 'خرید خوب تا ', h('b', { class: 'num' }, formatPrice(g.buyGood))),
    h('a', { href: `#/prices?model=${encodeURIComponent(g.modelKey)}` }, 'قیمت‌یاب'));
}

/** Zero-km ad: Bama's market (and factory) price of the day for that model, trim and year. */
function zeroKmLine(p) {
  if (!p.price || (p.mileage != null && p.mileage > 1000)) return null;
  const market = bamaNewPriceFor(p, 'بازار');
  if (!market) return null;
  const factory = bamaNewPriceFor(p, 'کارخانه');
  const diff = p.price - market.price;
  const pct = Math.round((Math.abs(diff) / market.price) * 100);
  return h('div', { class: 'pbar-new' }, icon('trend', 'sm'),
    h('span', null, 'قیمت روز صفر در باما: ', h('b', { class: 'num' }, formatPrice(market.price)),
      factory ? [' · کارخانه ', h('b', { class: 'num' }, formatPrice(factory.price))] : null,
      h('small', null, ` (${market.trim || market.model}${market.note ? `، ${market.note}` : ''}) — این آگهی ${pct < 1 ? 'هم‌قیمت آن' : `${fa(pct)}٪ ${diff < 0 ? 'ارزان‌تر' : 'گران‌تر'}`}`)));
}

/** A used car: today's new price of the same kind (gearbox, engine) from Bama, and the ceiling it sets. */
function usedNewLine(p, d) {
  const nc = d && d.newCar;
  if (!nc) return null;
  const cap = NojaDeals.newCarCeiling(p, nc);
  return h('div', { class: 'pbar-new' }, icon('trend', 'sm'),
    h('span', null, `صفر همین نوع، مدل ${faYear(nc.year)}، امروز در باما: `, h('b', { class: 'num' }, nc.min === nc.max ? formatPrice(nc.max) : `${formatPrice(nc.min)} تا ${formatPrice(nc.max)}`),
      cap ? h('small', null, ` — کارکردهٔ مدل ${faYear(p.year)} نباید بیشتر از حدود ${formatPrice(cap)} حساب شود${d.capped ? ' (قیمت معمول به همین محدود شد)' : ''}`) : null));
}

const ZONE_TEXT = { suspect: 'مشکوک — خیلی ارزان', great: 'قیمت عالی', good: 'قیمت خوب', fair: 'قیمت معقول', high: 'گران' };

/**
 * Drawer: where the price sits on a bar of the usual price for this car (model, trim, year,
 * mileage and body), with what to pay: great / good / fair / too much. Divar's own word, if any.
 */
function priceBar(p) {
  const d = p._deal;
  // fewer than 5 ads of the same model, trim and year: no bar, no percent; a faint approximate guide as information
  if (!d && p._noDeal && p.price && !NojaDeals.isInstallment(p)) {
    const g = p._noDeal.guide;
    return h('div', { class: 'pbar-note' }, `مقایسهٔ کافی نداریم (${fa(p._noDeal.n)} آگهی هم‌سال).`,
      g ? h('div', { class: 'pbar-approx' }, g.allTrims ? `راهنمای تقریبی: میانهٔ همین مدل و سال در همهٔ تیپ‌ها (${fa(g.n)} آگهی) حدود ${formatPrice(g.market)} تومان — فقط اطلاعات است، حکم قیمت نیست.` : `راهنمای تقریبی: میانهٔ همین مدل و تیپ در سال‌های ${faYear(g.years[0])} تا ${faYear(g.years[1])} (${fa(g.n)} آگهی) حدود ${formatPrice(g.market)} تومان — فقط اطلاعات است، حکم قیمت نیست.`) : null,
      p.year ? h('div', { class: 'pbar-fill' }, fillButton(fillInfoOf(p), p._noDeal.n)) : null);
  }
  if (d && d.uncertain) return h('div', { class: 'pbar-note' }, 'قیمت معمول نامطمئن است: ', (d.reasons || [])[0] || 'نمونهٔ هم‌مدل و هم‌تیپ کم است', '. درصد ارزانی یا گرانی نشان داده نمی‌شود.');
  const v = d && NojaDeals.priceVerdict(p.price, d.expected, d.fairTop);
  const divar = (p.fields || {})['ارزیابی قیمت'];
  const divarLine = divar ? h('div', { class: 'pbar-divar' }, 'ارزیابی سایت: ', h('b', null, divar)) : null;
  // A down payment is not the price of the car: no bar.
  if (p.price && NojaDeals.isInstallment(p)) {
    return h('div', { class: 'pbar z-none' }, h('div', { class: 'pbar-h' }, h('b', null, 'ارزیابی قیمت'), h('span', { class: 'pbar-verdict warn' }, 'اقساطی')),
      h('small', { class: 'pbar-note' }, 'قیمت این آگهی احتمالاً پیش‌پرداخت یا اقساطی است و با قیمت بازار قابل مقایسه نیست. قیمت نقدی را از فروشنده بپرسید.'), divarLine);
  }
  if (!v) {
    return h('div', { class: 'pbar z-none' }, h('div', { class: 'pbar-h' }, h('b', null, 'ارزیابی قیمت'), h('span', { class: 'pbar-verdict' }, 'نامشخص')),
      h('small', { class: 'pbar-note' }, 'از این مدل هنوز آگهی کافی نخوانده‌ام. با یک جستجوی این مدل در «جستجوی ماشین» قیمتش معلوم می‌شود.'), divarLine);
  }
  // The bar runs from 20% under to 20% over the usual price.
  const lo = d.expected * 0.8;
  const hi = d.expected * 1.2;
  const at = (n) => `${Math.max(0, Math.min(100, ((n - lo) / (hi - lo)) * 100))}%`;
  // The seller lowered the price: by how much, and how the old price would have been judged.
  const ph = (p._ad && p._ad.priceHistory) || [];
  const was = ph.length > 1 ? Math.max(...ph.slice(0, -1).map((x) => x.price || 0)) : 0;
  const dropLine = was > p.price ? (() => {
    const old = NojaDeals.priceVerdict(was, d.expected, d.fairTop);
    return h('div', { class: 'pbar-drop' }, icon('trend', 'sm'),
      `قیمت را ${formatPrice(was - p.price)} کم کرد: از ${formatPrice(was)} (${ZONE_TEXT[old.zone]}) به ${formatPrice(p.price)} (${ZONE_TEXT[v.zone]})`);
  })() : null;
  const amount = formatPrice(Math.abs(Math.round(v.diff / 1e6) * 1e6));
  const newLine = zeroKmLine(p) || usedNewLine(p, d);
  const bubble = Math.abs(v.diff) < d.expected * 0.01 ? 'هم‌قیمت بازار'
    : v.diff < 0 ? `${amount} پایین‌تر از قیمت معمول` : `${amount} بالاتر از قیمت معمول`;
  return h('div', { class: `pbar z-${v.zone}` },
    h('div', { class: 'pbar-h' }, h('b', null, 'ارزیابی قیمت'), h('span', { class: `pbar-verdict${d.caution ? ' warn' : ''}` }, ZONE_TEXT[v.zone], d.caution && v.zone !== 'suspect' ? ' — با احتیاط' : v.zone === 'suspect' ? '' : d.approx || d.spread > 0.15 ? ' (تقریبی)' : '')),
    h('div', { class: 'pbar-track-wrap' },
      // shifted by its own width in the same proportion, so it stays inside the box at the ends
      h('div', { class: 'pbar-bubble', style: `inset-inline-start:${at(p.price)};transform:translateX(-${at(p.price)})` }, bubble),
      h('div', { class: 'pbar-track' },
        h('span', { class: 'seg great', style: `inset-inline-start:0;width:${at(v.great)}` }),
        h('span', { class: 'seg good', style: `inset-inline-start:${at(v.great)};width:calc(${at(v.good)} - ${at(v.great)})` }),
        h('span', { class: 'seg fair', style: `inset-inline-start:${at(v.good)};width:calc(${at(v.fair)} - ${at(v.good)})` }),
        h('span', { class: 'seg high', style: `inset-inline-start:${at(v.fair)};inset-inline-end:0` }),
        was > p.price ? h('span', { class: 'pbar-was', title: `قیمت قبلی: ${formatPrice(was)}`, style: `inset-inline-start:${at(was)}` }) : null,
        h('span', { class: 'pbar-dot', style: `inset-inline-start:${at(p.price)}` }))),
    v.zone === 'suspect' ? h('div', { class: 'pbar-suspect' }, icon('alert', 'sm'),
      `${fa(Math.round((1 - p.price / d.expected) * 100))}٪ زیر قیمت معمول؛ ماشین سالم این‌قدر ارزان نیست. احتمالاً پیش‌پرداخت، قسطی، قیمت اشتباه، تصادفی سنگین یا کلاهبرداری است — بدون دیدن مدارک و ماشین هیچ پولی واریز نکنید.`) : null,
    dropLine,
    newLine,
    h('ul', { class: 'pbar-advice' },
      h('li', { class: 'great' }, h('i'), 'عالی: تا ', h('b', { class: 'num' }, formatPrice(v.great))),
      h('li', { class: 'good' }, h('i'), 'خوب: تا ', h('b', { class: 'num' }, formatPrice(v.good))),
      h('li', { class: 'fair' }, h('i'), 'معقول: تا ', h('b', { class: 'num' }, formatPrice(v.fair))),
      h('li', { class: 'high' }, h('i'), 'گران: بالای ', h('b', { class: 'num' }, formatPrice(v.fair)))),
    h('small', { class: 'pbar-note' }, `${d.approx ? 'تقریبی — ' : ''}از روی ${d.approx === 'few' ? 'فقط ' : ''}${fa(d.peers)} آگهی ${d.approx === 'years' ? 'همین مدل و تیپ از سال‌های نزدیک' : d.approx === 'trims' ? 'همین مدل با تیپ‌های دیگر' : 'هم‌مدل و هم‌سال'} (بدون خودِ این آگهی)، با کارکرد و ${d.body && d.body.level && d.body.level !== 'clean' ? `بدنهٔ «${d.body.label}»` : 'بدنهٔ'} همین ماشین.`),
    d.options ? h('small', { class: 'pbar-note' }, `آپشن‌های این آگهی هم حساب شد (${d.options.notes.join('، ')})، از روی فرق قیمت آگهی‌های همین مدل با و بدون آن‌ها.`) : null,
    // what it was compared with, so a verdict can be checked by eye
    d.range ? h('small', { class: 'pbar-note' }, `قیمت آن آگهی‌ها از ${formatPrice(d.range[0])} تا ${formatPrice(d.range[1])}`,
      d.medKm != null && p.mileage != null ? `؛ کارکرد معمولشان ${fa(Math.round(d.medKm / 1000))} هزار، این ماشین ${fa(Math.round(p.mileage / 1000))} هزار` : '',
      // spread of the middle half of the prices (one odd ad at either end does not count)
      d.spread > 0.15 ? ' — قیمت‌ها خیلی پراکنده‌اند، با احتیاط قضاوت کنید.' : '.') : null,
    divarLine);
}

function dealBox(deal) {
  if (!deal || (!deal.level && !deal.reasons.length)) return null;
  const title = deal.level === 'caution' ? 'با احتیاط' : deal.level === 'dealer' ? 'ارزان، ولی نمایشگاهی' : deal.deal ? 'چرا پیشنهاد ویژه است؟' : 'مقایسه با آگهی‌های مشابه';
  return h('div', { class: `deal-box ${deal.level || 'plain'}` },
    h('div', { class: 'deal-box-h' }, icon(deal.level === 'caution' ? 'alert' : deal.level === 'dealer' ? 'store' : 'flame', 'sm'), title),
    h('ul', null,
      deal.reasons.map((r) => h('li', { class: 'ok' }, icon('check', 'sm'), r)),
      deal.warnings.map((w) => h('li', { class: 'warn' }, icon('alert', 'sm'), w))),
    h('small', null, `قیمت معمول این مدل و سال با این کارکرد و این بدنه: ${formatPrice(deal.expected)} تومان`));
}

function timeline(c) {
  const items = (c.notes || []).slice().reverse();
  if (!items.length) return null;
  return h('ol', { class: 'timeline' }, items.slice(0, 40).map((n) => h('li', { class: `tl-${n.kind}` },
    h('span', { class: 'tl-dot' }), h('div', null, h('div', { class: 'tl-text' }, n.text), h('small', null, agoFa(n.t))))));
}

function openDrawer(token, keepScroll) {
  if (!B) return;
  const p = B.posts.find((x) => x.token === token);
  if (!p) return;
  // the online panel's lists carry a lighter post: the whole one (every photo and field) comes now, and the drawer is drawn again
  if (p.thin && !p._loadingFull) {
    p._loadingFull = true;
    api(`/api/ads/${encodeURIComponent(token)}`).then((r) => {
      const ad = App.rawAds && App.rawAds.get(token);
      if (ad && ad.post) { Object.assign(ad.post, r.post); delete ad.post.thin; delete ad.post.imagesN; }
      for (const q of [p, ...(App.marketPosts || []).filter((x) => x.token === token)]) { Object.assign(q, r.post); delete q.thin; delete q.imagesN; }
      if (overlay && overlay.kind === 'drawer' && overlay.token === token) openDrawer(token, true);
    }).catch(() => { p._loadingFull = false; });
  }
  const prevScroll = keepScroll && overlay && overlay.kind === 'drawer' && overlay.token === token ? $('.drawer-body') && $('.drawer-body').scrollTop : 0;
  const list = B.list || [];
  const idx = list.findIndex((x) => x.token === token);
  const go = (d) => { const n = list[idx + d]; if (n) openDrawer(n.token); };
  const imgs = (p.images || []).map(safeImg).filter(Boolean);
  let gi = 0;
  const mainImg = imgs.length ? h('img', { src: imgs[0], alt: p.title, referrerpolicy: 'no-referrer' }) : null;
  const counter = h('span', { class: 'count num' }, imgs.length ? `${fa(1)} / ${fa(imgs.length)}` : '');
  const thumbs = h('div', { class: 'thumbs' });
  const show = (i) => {
    gi = (i + imgs.length) % imgs.length;
    mainImg.src = imgs[gi];
    counter.textContent = `${fa(gi + 1)} / ${fa(imgs.length)}`;
    $$('button', thumbs).forEach((b, j) => b.setAttribute('aria-current', String(j === gi)));
  };
  imgs.forEach((src, i) => thumbs.append(h('button', { type: 'button', 'aria-current': String(i === 0), 'aria-label': `عکس ${fa(i + 1)}`, onclick: () => show(i) },
    h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }))));
  const d = delta(p, B.median);
  const url = safeDivarUrl(p.url);
  const cmp = B.compare.has(p.token);

  const specRows = [
    ['مدل', p.year ? yearFa(p.year) : p.yearText], ['کارکرد', p.mileage != null ? `${fa(p.mileage)} کیلومتر` : p.mileageText],
    ['رنگ', p.color], ['گیربکس', p.gearbox], ['سوخت', p.fuel], ['برند و تیپ', p.brand],
    ['بدنه', p.body], ['موتور', p.engine], ['شاسی', p.chassis], ['بیمهٔ شخص ثالث', p.insurance], ['معاوضه', p.exchange],
  ].filter(([, v]) => v);
  const shown = new Set(['کارکرد', 'مدل (سال تولید)', 'رنگ', 'برند و تیپ', 'نوع سوخت', 'موتور', 'شاسی جلو', 'شاسی عقب', 'بدنه', 'مهلت بیمهٔ شخص ثالث', 'گیربکس', 'قیمت پایه', 'معاوضه']);
  const extra = Object.entries(p.fields || {}).filter(([k]) => !shown.has(k) && !/قیمت/.test(k));
  const ph = (p._ad && p._ad.priceHistory) || [];

  const scrim = h('div', { class: 'scrim', onclick: closeOverlay });
  const panel = h('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': p.title },
    h('div', { class: 'drawer-head' },
      h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'بستن', onclick: closeOverlay }, icon('x')),
      h('span', { class: 'grow num' }, idx >= 0 ? `آگهی ${fa(idx + 1)} از ${fa(list.length)}` : ''),
      h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'آگهی قبلی', disabled: idx <= 0, onclick: () => go(-1) }, icon('right')),
      h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'آگهی بعدی', disabled: idx < 0 || idx >= list.length - 1, onclick: () => go(1) }, icon('left'))),
    h('div', { class: 'drawer-body' },
      h('div', { class: 'd-section crm-sum' },
        h('div', { class: 'crm-sum-h' }, h('h2', { class: 'd-title' }, p.title), crmMenu(p)),
        publishedLine(p, 'where d-where'),
        p.publishedAt ? h('div', { class: 'muted', style: 'font-size:12.5px;margin-top:2px' }, `انتشار آگهی: ${dateTimeFa(p.publishedAt)}${p.publishedApprox ? ' (تقریبی)' : ''}`) : null,
        h('div', { class: 'd-price' },
          p.price ? h('div', { class: 'price num' }, formatPrice(p.price), ' ', h('small', null, 'تومان')) : h('div', { class: 'price none' }, p.priceText || 'بدون قیمت'),
          p._f ? stageChip(p._f.stage) : null,
          d ? h('span', { class: `delta ${d.cls}` }, d.text) : null,
          priceChangeBadge(p),
          sellerBadge(p),
          sourceChip(p),
          usageChip(p, true))),
      h('div', { class: 'd-section' }, crmSection(p)),
      h('div', { class: 'gallery' }, mainImg || h('div', null, icon('image', 'lg'), ' بدون عکس'),
        imgs.length > 1 ? [
          h('button', { class: 'nav prev', type: 'button', 'aria-label': 'عکس قبلی', onclick: () => show(gi - 1) }, icon('right')),
          h('button', { class: 'nav next', type: 'button', 'aria-label': 'عکس بعدی', onclick: () => show(gi + 1) }, icon('left')),
          counter] : null),
      imgs.length > 1 ? thumbs : null,
      h('div', { class: 'd-section' },
        priceBar(p),
        guideLine(p),
        ph.length > 1 ? h('div', { class: 'where', style: 'margin-top:6px' }, icon('trend', 'sm'),
          `تاریخچهٔ قیمت: ${ph.map((x) => formatPrice(x.price)).join(' ← ')}`) : null,
        p._ad && p._ad.firstSeenAt ? h('div', { class: 'where', style: 'margin-top:4px' }, icon('clock', 'sm'), `اولین بار ${agoFa(p._ad.firstSeenAt)} دیده شد`) : null,
        dealBox(p._deal),
        h('details', { class: 'd-more', open: CRM_OPEN.more || null, ontoggle: (e) => { CRM_OPEN.more = e.target.open; } },
          h('summary', null, `مشخصات خودرو و چرا «${sellerLabel(p)}»؟`),
          h('div', { class: 'why' }, h('b', null, `چرا «${sellerLabel(p)}»؟ `), (p.sellerReasons || []).join('، ')),
          bodyTagChip(p),
          optionBlock(p),
          valueBlock(p),
          h('div', { class: 'specs' }, specRows.map(([k, v]) => {
            const c = ['بدنه', 'موتور', 'شاسی'].includes(k) ? conditionClass(v) : null;
            return h('div', { class: 'spec' }, h('div', { class: 'k' }, k), h('div', { class: `v${c ? ` ${c}` : ''}` }, v));
          }), extra.map(([k, v]) => h('div', { class: 'spec' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v))))),
        p.description ? [h('h3', { class: 'd-h' }, 'توضیحات فروشنده'), h('p', { class: 'desc' }, p.description)] : null)),
    h('div', { class: 'drawer-foot' },
      url ? h('a', { class: 'btn primary', href: url, target: '_blank', rel: 'noopener' }, icon('external'), `دیدن آگهی در ${siteIn(p.source)}`) : null,
      h('button', { class: 'btn cmp-toggle', type: 'button', 'aria-pressed': String(cmp), onclick: () => toggleCompare(p.token) }, icon('compare'), cmp ? 'در مقایسه' : 'مقایسه')));

  openOverlay([scrim, panel], (e) => {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') go(1);
    else if (e.key === 'ArrowRight') go(-1);
  }, { kind: 'drawer', token });
  if (prevScroll) $('.drawer-body', panel).scrollTop = prevScroll;
  else $('.drawer-head button', panel).focus();
}

function openCompare() {
  const items = Array.from(B.compare).map((t) => B.posts.find((p) => p.token === t)).filter(Boolean);
  const best = (fn, dir) => {
    const vals = items.map(fn).filter((v) => v != null);
    if (vals.length < 2 || new Set(vals).size < 2) return null;
    return dir < 0 ? Math.min(...vals) : Math.max(...vals);
  };
  const minPrice = best((p) => p.price, -1);
  const minKm = best((p) => p.mileage, -1);
  const maxYear = best((p) => P.shamsiYear(p.year), 1);
  const rows = [
    ['', (p) => { const img = safeImg((p.images || [])[0]); return img ? h('img', { src: img, alt: '', referrerpolicy: 'no-referrer' }) : ''; }],
    ['عنوان', (p) => h('b', null, p.title)],
    ['مرحله', (p) => stageChip(p._f.stage)],
    ['قیمت', (p) => h('span', { class: p.price != null && p.price === minPrice ? 'best' : null }, p.price ? `${formatPrice(p.price)} تومان` : (p.priceText || '—'))],
    ['مدل', (p) => h('span', { class: p.year != null && P.shamsiYear(p.year) === maxYear ? 'best' : null }, p.year ? yearFa(p.year) : '—')],
    ['کارکرد', (p) => h('span', { class: p.mileage != null && p.mileage === minKm ? 'best' : null }, p.mileage != null ? `${fa(p.mileage)} کیلومتر` : '—')],
    ['فروشنده', (p) => sellerBadge(p)],
    ['رنگ', (p) => p.color || '—'], ['گیربکس', (p) => p.gearbox || '—'],
    ['بدنه', (p) => h('span', { class: conditionClass(p.body) === 'bad' ? 'cond bad' : null }, p.body || '—')],
    ['موتور', (p) => h('span', { class: conditionClass(p.engine) === 'bad' ? 'cond bad' : null }, p.engine || '—')],
    ['شاسی', (p) => p.chassis || '—'], ['بیمه', (p) => p.insurance || '—'], ['محل', (p) => P.placeOf(p.subtitle) || '—'], ['انتشار', (p) => (p.publishedAt ? (p.publishedApprox ? roughAgoFa(p.publishedAt) : agoFa(p.publishedAt)) : '—')],
    ['', (p) => (safeDivarUrl(p.url) ? h('a', { class: 'btn sm', href: safeDivarUrl(p.url), target: '_blank', rel: 'noopener' }, icon('external', 'sm'), 'آگهی‌ها') : '')],
  ];
  const scrim = h('div', { class: 'scrim', onclick: closeOverlay });
  const modal = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'مقایسهٔ آگهی‌ها' },
    h('div', { class: 'modal-head' }, h('h2', null, 'مقایسهٔ آگهی‌ها'),
      h('button', { class: 'btn ghost icon-only', type: 'button', 'aria-label': 'بستن', onclick: closeOverlay }, icon('x'))),
    h('div', { class: 'modal-body' }, h('table', { class: 'compare' },
      h('tbody', null, rows.map(([label, fn]) => h('tr', null, h('th', { scope: 'row' }, label), items.map((p) => h('td', null, fn(p)))))))));
  openOverlay([scrim, modal], null, { kind: 'compare' });
  $('.modal-head button', modal).focus();
}

function exportCsv() {
  const posts = B.list || [];
  const cols = [
    ['عنوان', (p) => p.title], ['مرحله', (p) => stageLabel(p._f.stage)], ['شمارهٔ فروشنده', (p) => (p._ad && p._ad.crm && p._ad.crm.phone) || ''],
    ['نوع فروشنده', sellerLabel], ['قیمت (تومان)', (p) => p.price ?? p.priceText],
    ['مدل', (p) => p.year ?? p.yearText], ['کارکرد', (p) => p.mileage ?? p.mileageText], ['رنگ', (p) => p.color],
    ['گیربکس', (p) => p.gearbox], ['سوخت', (p) => p.fuel], ['بدنه', (p) => p.body], ['موتور', (p) => p.engine],
    ['شاسی', (p) => p.chassis], ['بیمه', (p) => p.insurance], ['برند و تیپ', (p) => p.brand], ['معاوضه', (p) => p.exchange],
    ['محل', (p) => P.placeOf(p.subtitle)], ['انتشار آگهی', (p) => (p.publishedAt ? `${dateTimeFa(p.publishedAt)}${p.publishedApprox ? ' (تقریبی)' : ''}` : '')], ['لینک', (p) => p.url], ['توضیحات', (p) => p.description],
  ];
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [cols.map(([k]) => esc(k)).join(','), ...posts.map((p) => cols.map(([, fn]) => esc(fn(p))).join(','))];
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `radyab-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
