'use strict';
/* =========================================================
   «جستجوی ماشین»: one form for finding cars — which cars (Divar's own makes and models),
   budget, model year, mileage, a few more filters folded away. From it the bot can be sent
   to Divar, or the best buys among the ads already read are shown — each judged against
   its own model and year.
   ========================================================= */

/** Divar's makes, models and trims, as Divar's own filter lists them (divar-cars.json, built by tools/divar-cars.js). */
const CATALOG = { brands: null, loading: null, items: null, models: null };
function loadCatalog() {
  if (CATALOG.brands) return Promise.resolve(CATALOG.brands);
  if (!CATALOG.loading) {
    // the trims of each model (j.trims) come with it, for the car picker's trim step
    CATALOG.loading = Promise.all([
      fetch('divar-cars.json').then((r) => r.json()).catch(() => ({})),
      // the market names users saved («یادت بماند»)
      api('/api/market-names').then((r) => P.setMarketNames(r.items)).catch(() => {}),
    ]).then(([j]) => { CATALOG.imgBase = j.imgBase || ''; CATALOG.trims = j.trims || {}; CATALOG.brands = j.brands || []; return CATALOG.brands; });
  }
  return CATALOG.loading;
}

/**
 * Everything you can pick, all from Divar's own list (divar-cars.json): a whole make («رانا»), one
 * model («پژو 206») or one trim («بنز کلاس E E350»). `n` is the name folded for matching what is typed.
 */
function catalogItems() {
  if (CATALOG.items) return CATALOG.items;
  const out = [];
  const seen = new Set();
  const add = (i) => { if (!i.path || seen.has(i.path)) return; seen.add(i.path); out.push({ ...i, key: i.path, n: foldName(i.fa) }); };
  const trims = (list) => { for (const t of list || []) { add({ fa: t.fa, path: t.path, img: t.img, kind: 'trim' }); trims(t.trims); } };
  for (const b of CATALOG.brands || []) {
    add({ fa: b.fa, path: b.path || b.slug, img: b.img, origin: b.origin || '', brand: true, kind: 'brand' });
    for (const m of b.models || []) { add({ fa: m.fa, path: m.path || `${b.slug}/${m.slug}`, img: m.img, kind: 'model' }); trims(m.trims); }
  }
  if (CATALOG.brands) CATALOG.items = out;
  return out;
}

// Persian spellings of the Latin letters («اس دی» = SD, «ای» = E): car names mix both
const LETTER_FA = { ای: 'e', بی: 'b', سی: 'c', دی: 'd', اف: 'f', جی: 'g', اچ: 'h', آی: 'i', کی: 'k', ال: 'l', ام: 'm', ان: 'n', اس: 's', تی: 't', یو: 'u', وی: 'v', ایکس: 'x', وای: 'y', زد: 'z', پی: 'p', آر: 'r' };
/** A name folded for matching: no case, no spaces or marks, one spelling for digits. */
function foldName(t) { return P.normalizeText(String(t || '')).replace(/[\s\-_.()/،,+]+/g, ''); }
/**
 * What was typed, as the spellings it may mean: as typed, and with Persian letter names turned into
 * letters («206 اس دی» → «206sd»), spaces and marks left out.
 */
function foldQueries(text) {
  const q = P.normalizeText(String(text || '')).trim();
  const out = new Set([q.replace(/[\s\-_.()/،,+]+/g, '')]);
  const words = q.split(/[\s\-_.()/،,+]+/).filter(Boolean);
  if (words.some((w) => LETTER_FA[w])) out.add(words.map((w) => LETTER_FA[w] || w).join(''));
  return [...out].filter(Boolean);
}

/**
 * Divar's models, grouped the way ads are grouped here («نیسان پاترول 2 در» and «… 4 در» are both
 * «نیسان پاترول»): Map of model key → { key, label, names } (names: every Divar name of it, for searching).
 */
function catalogModels() {
  if (CATALOG.models) return CATALOG.models;
  const out = new Map();
  for (const b of CATALOG.brands || []) {
    for (const x of (b.models && b.models.length ? b.models : [b])) {
      const m = P.modelOf({ brand: x.fa });
      if (!m.key) continue;
      const e = out.get(m.key) || { key: m.key, label: m.label, names: '' };
      e.names += ` ${P.normalizeText(x.fa)}`;
      out.set(m.key, e);
    }
  }
  return (CATALOG.models = out);
}

// ---------- car rows: photo, exact name, short line (docs/car-picker-mock.html) ----------
const CAR_ROWS = 8; // only these few carry a photo
const faDigitsOf = (v) => String(v).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
const modelKeyOf = (name) => P.modelOf({ brand: name }).key;

/** Divar's card photo of each model (else of one of its trims). */
function cardByModel() {
  if (CATALOG.cards) return CATALOG.cards;
  const out = new Map();
  const items = catalogItems().filter((i) => i.img && i.kind !== 'brand');
  for (const i of items.filter((x) => x.kind === 'model').concat(items.filter((x) => x.kind === 'trim'))) {
    const k = modelKeyOf(i.fa);
    if (!out.has(k)) out.set(k, i.img);
  }
  return (CATALOG.cards = out);
}
/** Without a card: the first photo of the newest ad of that model. Read again after a minute. */
let AD_PHOTOS = { at: 0, map: new Map() };
function adPhoto(key) {
  if (Date.now() - AD_PHOTOS.at > 60000) {
    const map = new Map();
    for (const a of allAds()) {
      const p = a.post;
      const url = p.images && p.images[0];
      if (!url) continue;
      const k = P.modelOf(p).key;
      const at = p.publishedAt || a.firstSeenAt || 0;
      if (!map.has(k) || map.get(k).at < at) map.set(k, { url, at });
    }
    AD_PHOTOS = { at: Date.now(), map };
  }
  const hit = AD_PHOTOS.map.get(key);
  return hit ? hit.url : '';
}
/** The photo of a pick: a catalog entry's own card, a market name's generation card, the model's, an ad's. */
function carPhoto(i) {
  let img = i.img;
  if (!img && i.market && i.market.gen) {
    const want = i.market.gen === 'ydf' ? 'kia/cerato/yd-facelift' : 'kia/cerato/yd-automatic';
    img = (catalogItems().find((x) => x.img && decodeURIComponent(x.path).toLowerCase().replace(/ /g, '-').includes(want.split('/').pop())) || {}).img;
  }
  const name = i.market ? i.market.models[0] : i.fa;
  if (!img && !i.brand) img = cardByModel().get(modelKeyOf(name));
  return img ? CATALOG.imgBase + img : i.brand ? '' : adPhoto(modelKeyOf(name));
}
/** «۲۰۱۴ تا ۲۰۱۸ · وارداتی» */
function carSub(i) {
  const name = i.market ? i.market.models[0] : i.fa;
  // with no year an imported name reads as assembled; Divar names the assembled ones apart, so ask as a Western year
  const bare = carClass({ brand: name }).origin;
  const origin = bare === 'ایرانی' ? bare : carClass({ brand: name, year: 2016 }).origin || '';
  if (i.market) return [i.market.yearMin ? `${faDigitsOf(i.market.yearMin)} تا ${faDigitsOf(i.market.yearMax)}` : '', origin].filter(Boolean).join(' · ');
  return [i.brand ? 'همهٔ مدل‌ها' : i.kind === 'trim' ? 'تیپ' : '', origin].filter(Boolean).join(' · ');
}
function carRow(i, title, onclick) {
  const url = carPhoto(i);
  const pic = h('span', { class: 'car-pic' }, url ? h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null);
  return h('button', { class: 'car-row', type: 'button', role: 'option', onclick }, pic, h('span', { class: 'car-name' }, h('b', null, title), h('small', null, carSub(i))));
}

/** What a wanted-car field may suggest: market names and models (a trim cannot be kept in a wish). */
function wantRows(text) {
  const qs = foldQueries(text);
  if (!qs.length) return [];
  const names = P.marketSuggest(text).map((e) => ({ title: e.label || e.name, value: e.name, item: { market: e }, want: globalThis.NojaLeadParse.marketItem(e) }));
  const hits = [...catalogModels().values()].filter((e) => { const n = foldName(`${e.label} ${e.names}`); return qs.some((q) => n.includes(q)); })
    .sort((a, b) => Number(qs.includes(foldName(b.label))) - Number(qs.includes(foldName(a.label))) || a.label.length - b.label.length);
  return names.concat(hits.map((e) => ({ title: e.label, value: e.label, item: { fa: e.label, kind: 'model' }, want: { label: e.label, keys: [e.key] } })));
}
/**
 * Rows under a wanted-car field. multi: the field is a «،» list and the row replaces its last part.
 * Gives back the field wrapped with its list; `onPick(want)` gets { label, keys, … }.
 */
function carSuggestOn(input, { multi = false, onPick = null } = {}) {
  const box = h('div', { class: 'car-rows', role: 'listbox', hidden: true, onmousedown: (e) => e.preventDefault() });
  const typed = () => (multi ? input.value.split(/[،,]/).pop() : input.value).trim();
  let picking = false;
  const draw = async () => {
    const q = typed();
    if (picking || P.normalizeText(q).length < 2) { box.hidden = true; return; }
    await loadCatalog();
    if (typed() !== q) return;
    const rows = wantRows(q).slice(0, CAR_ROWS);
    box.replaceChildren(...rows.map((r) => carRow(r.item, r.title, (e) => {
      e.preventDefault();
      const before = multi ? input.value.split(/[،,]/).slice(0, -1).map((x) => x.trim()).filter(Boolean) : [];
      input.value = multi ? `${[...before, r.value].join('، ')}، ` : r.value;
      picking = true; input.dispatchEvent(new Event('input', { bubbles: true })); picking = false;
      box.hidden = true;
      if (onPick) onPick(r.want);
    })));
    box.hidden = !rows.length;
  };
  input.setAttribute('autocomplete', 'off');
  input.addEventListener('input', draw);
  input.addEventListener('blur', () => { box.hidden = true; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) { e.stopPropagation(); box.hidden = true; } });
  return h('div', { class: 'car-pick' }, input, box);
}

// Shown before typing: popular Iranian and imported choices (only those Divar actually lists).
const POPULAR = ['peugeot/206', 'pride', 'runna', 'dena', 'samand', 'tiba', 'saipa-shahin', 'quick', 'peugeot/pars',
  'renault/megan', 'nissan/maxima-im', 'hyundai/elantra', 'kia/cerato', 'toyota/corolla'];

const BUDGET_PREF = 'radyab.budget2';
// Folded sections the user opened or closed stay that way when the page redraws.
const BUDGET_OPEN = {};
let BUDGET_TYPED = ''; // words in the model box, kept while the page redraws itself
// The bot settings are kept on this device; the car, budget and filters only while you stay on
// the page (a search opened again starts empty).
const BUDGET_KEEP = ['speed', 'maxAds', 'sites', 'once']; // once: names given without «یادت بماند»
let BUDGET_MEM = {};
function budgetPrefs() {
  const saved = prefs.get(BUDGET_PREF, {});
  const keep = Object.fromEntries(BUDGET_KEEP.filter((k) => saved[k] != null).map((k) => [k, saved[k]]));
  return { from: '', to: '', picks: [], origin: '', yearMin: '', yearMax: '', gearbox: '', personal: false, bodyOk: false, chassisOk: false, kmMax: '',
    speed: 'slow', maxAds: '100', link: '', sites: 'both', ...keep, ...BUDGET_MEM };
}

/** Divar search address for one pick (or for all cars) with the limits and filters. */
function divarBudgetUrl(path, o) {
  const q = new URLSearchParams();
  if (o.q) q.set('q', o.q);
  if (o.min || o.max) q.set('price', `${o.min || ''}-${o.max || ''}`);
  if (o.yearMin || o.yearMax) q.set('production-year', `${o.yearMin || ''}-${o.yearMax || ''}`);
  if (o.kmMax) q.set('usage', `-${o.kmMax}`);
  if (!path && o.origin) q.set('brand_model_manufacturer_origin', o.origin);
  if (o.gearbox) q.set('gearbox', o.gearbox);
  if (o.personal) q.set('business-type', 'personal');
  if (o.bodyOk) q.set('body_status', 'intact');
  if (o.chassisOk) q.set('chassis_status', 'both-healthy');
  return P.divarCarUrl(o.city || budgetCities(), path, q);
}

/** What the bot is doing right now, when it matters for starting a search. */
function searchNotices() {
  const out = [];
  if (App.state.busy) {
    out.push(h('div', { class: 'notice' }, icon('loader'), h('div', { class: 'grow' }, 'ربات در حال یک جستجوی دیگر است؛ جستجوی تازه در نوبت می‌ماند.'),
      h('a', { class: 'btn sm', href: `#/run/${encodeURIComponent(App.state.busy)}` }, 'دیدن پیشرفت')));
  }
  if (App.host && !App.bot.online) {
    out.push(h('div', { class: 'notice' }, icon('clock'),
      h('div', { class: 'grow' }, h('b', null, 'کامپیوتر خاموش است. '), 'جستجو در صف می‌ماند و با روشن شدن ربات شروع می‌شود.')));
  }
  // (no sign-in reminder: reading ads needs no account; the account button in the header stays)
  return out;
}

function renderBudget(view, params) {
  if (!CATALOG.brands) { view.replaceChildren(h('div', { class: 'page' }, h('p', { class: 'muted' }, 'در حال بارگذاری…'))); loadCatalog().then(() => render()); return; }
  const s = budgetPrefs();
  const save = (patch) => {
    Object.assign(s, patch);
    BUDGET_MEM = { ...s };
    prefs.set(BUDGET_PREF, Object.fromEntries(BUDGET_KEEP.map((k) => [k, s[k]])));
  };
  // Prices are typed in millions; a big number is taken as toman.
  const toToman = (v) => { const n = P.parseNumber(v); return n == null ? 0 : (n < 100000 ? n * 1e6 : n); };
  // Years as Divar filters them: Persian («۹۸» → 1398; a Western year → its Persian one).
  // Divar filters exactly the year given (Persian or Western): no conversion
  const toYear = (v) => P.normalizeYear(v) || null;
  const shown = params.get('go') === '1';
  const caution = params.get('view') === 'caution';
  const items = catalogItems();
  const byKey = new Map(items.map((i) => [i.key, i]));

  // ---- 1. which cars ----
  // A pick is one of Divar's makes or models, or just the words typed («پاترول»: every ad that says so).
  const marketPick = (e) => ({ key: `m:${e.name}`, fa: P.marketLabel(e), market: e });
  const nameRow = (name) => P.marketName(name) || (s.once || []).find((e) => e.name === name) || null;
  const pickOf = (k) => byKey.get(k) || (/^t:./.test(k) ? { key: k, fa: k.slice(2), text: true } : /^m:./.test(k) && nameRow(k.slice(2)) ? marketPick(nameRow(k.slice(2))) : null);
  // A typed text (any case, spacing, Persian or Latin letters) → every make, model and trim of Divar's list whose name has it.
  const matching = (text) => {
    const qs = foldQueries(text);
    if (!qs.length) return [];
    const rank = { brand: 0, model: 1, trim: 2 };
    return items.filter((i) => qs.some((q) => i.n.includes(q) || i.key.toLowerCase().includes(q)))
      .sort((a, b) => Number(qs.includes(b.n)) - Number(qs.includes(a.n)) || rank[a.kind] - rank[b.kind] || a.fa.length - b.fa.length);
  };
  let picks = (s.picks || []).filter(pickOf);
  const chips = h('div', { class: 'pick-chips' });
  const sugg = h('div', { class: 'pick-sugg', role: 'listbox' });
  const search = h('input', { placeholder: 'مثلاً ۲۰۶، رانا، مگان، ماکسیما…', 'aria-label': 'جستجوی مدل', value: BUDGET_TYPED });
  const originSeg = h('div', { class: 'seg' }, [['', 'همه'], ['domestic', 'ایرانی'], ['foreign', 'وارداتی']].map(([v, t]) => h('button', {
    type: 'button', 'aria-pressed': String((s.origin || '') === v), onclick: (e) => { save({ origin: v }); $$('button', originSeg).forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); },
  }, t)));
  const drawPicks = () => {
    chips.replaceChildren(...picks.map((k) => h('button', { class: 'pick-chip', type: 'button', title: 'حذف', onclick: () => { picks = picks.filter((x) => x !== k); save({ picks }); drawPicks(); drawSugg(); } },
      pickOf(k).fa, icon('x', 'sm'))));
    originSeg.hidden = picks.length > 0; // with chosen models, «ایرانی / وارداتی» is not needed
  };
  const addPick = (key) => { if (!picks.includes(key)) picks = [...picks, key].slice(0, 8); save({ picks }); search.value = ''; BUDGET_TYPED = ''; drawPicks(); drawSugg(); };
  // Words typed but no suggestion tapped still count: the one model they name, else the words themselves.
  const takeTyped = () => {
    const text = search.value.replace(/\s+/g, ' ').trim();
    const q = P.normalizeText(text);
    if (!q) return;
    const market = P.marketName(text);
    if (market) return addPick(`m:${market.name}`);
    const list = matching(text);
    const one = list.find((i) => foldQueries(text).includes(i.n)) || (list.length === 1 ? list[0] : null);
    addPick(one ? one.key : `t:${text}`);
  };
  const drawSugg = () => {
    const q = P.normalizeText(search.value);
    let list;
    if (q) {
      list = matching(search.value).slice(0, 30); // all that match, not only the first
    } else {
      // Nothing typed: a few popular ones to start from — not once a car has been chosen.
      list = picks.length ? [] : POPULAR.slice(0, 8).map((k) => byKey.get(k)).filter(Boolean);
    }
    list = list.filter((i) => !picks.includes(i.key));
    const names = (q ? P.marketSuggest(search.value) : []).map(marketPick).filter((i) => !picks.includes(i.key));
    // a saved name can be removed by the owner
    const owner = !App.perms || App.perms.includes('*');
    // the first few as rows with a photo, the rest as before
    const pickIt = (i) => () => { addPick(i.key); search.focus(); };
    const rowNames = q ? names.slice(0, CAR_ROWS) : [];
    const rows = q ? list.slice(0, CAR_ROWS - rowNames.length) : [];
    list = list.slice(rows.length);
    const named = names.flatMap((i) => [
      rowNames.includes(i) ? carRow(i, i.market.label || i.market.name, pickIt(i)) : h('button', { class: 'chip-btn', type: 'button', role: 'option', onclick: pickIt(i) }, i.fa),
      owner && i.market.id ? h('button', { class: 'chip-btn', type: 'button', title: `حذف نام «${i.market.name}»`, 'aria-label': `حذف نام ${i.market.name}`, onclick: async () => {
        if (!confirm(`نام «${i.market.name}» برای همه حذف شود؟`)) return;
        try { P.setMarketNames((await api(`/api/market-names/${i.market.id}`, { method: 'DELETE' })).items); drawSugg(); } catch (e) { toast(e.message, 'err'); }
      } }, icon('x', 'sm')) : null,
    ]);
    const all = q && list.length + rows.length > 1 && !picks.includes(`t:${search.value.trim()}`) ? [h('button', { class: 'chip-btn', type: 'button', role: 'option', onclick: () => { takeTyped(); search.focus(); } }, h('b', null, `همهٔ «${search.value.trim()}»ها`))] : [];
    sugg.replaceChildren(...named.filter(Boolean), ...rows.map((i) => carRow(i, i.fa, pickIt(i))), ...all, ...list.map((i) => h('button', { class: 'chip-btn', type: 'button', role: 'option', onclick: () => { addPick(i.key); search.focus(); } },
      i.brand ? h('b', null, i.fa) : i.fa, i.brand ? h('small', null, 'همهٔ مدل‌ها') : null)),
    ...(q && !list.length && !rows.length && !names.length ? [h('span', { class: 'muted' }, 'در فهرست سایت نیست؛ با همین نوشته جستجو می‌شود.')] : []));
  };
  search.addEventListener('input', drawSugg);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter' && search.value.trim()) { e.preventDefault(); takeTyped(); } });

  // ---- 2. budget, model year, mileage ----
  const fromIn = moneyField({ car: true, store: 'million', placeholder: 'مثلاً ۱۰۰۰', value: s.from });
  const toIn = moneyField({ car: true, store: 'million', placeholder: 'مثلاً ۲۰۰۰', value: s.to });
  const yMinIn = h('input', { inputmode: 'numeric', placeholder: 'مثلاً ۹۵', value: s.yearMin });
  const yMaxIn = h('input', { inputmode: 'numeric', placeholder: 'مثلاً ۱۴۰۲', value: s.yearMax });
  const km = unitField({ suffix: 'کیلومتر', placeholder: 'مثلاً ۱۵۰٬۰۰۰', value: s.kmMax });

  // ---- 3. more filters (folded) ----
  const gear = h('select', null, [['', 'فرقی نمی‌کند'], ['automatic', 'اتوماتیک'], ['manual', 'دنده‌ای']].map(([v, t]) => h('option', { value: v, selected: s.gearbox === v }, t)));
  const personal = h('input', { type: 'checkbox', checked: !!s.personal });
  const bodyOk = h('input', { type: 'checkbox', checked: !!s.bodyOk });
  const chassisOk = h('input', { type: 'checkbox', checked: !!s.chassisOk });
  const nMore = [s.gearbox, s.personal, s.bodyOk, s.chassisOk].filter(Boolean).length;
  const more = h('details', { class: 'adv', open: BUDGET_OPEN.more ?? nMore > 0, ontoggle: (e) => { BUDGET_OPEN.more = e.target.open; } },
    h('summary', null, icon('sliders', 'sm'), nMore ? `فیلترهای بیشتر (${fa(nMore)})` : 'فیلترهای بیشتر', icon('down', 'sm')),
    h('div', { class: 'adv-grid' },
      h('label', { class: 'field' }, h('span', null, 'گیربکس'), gear),
      h('label', { class: 'check wide' }, personal, 'فقط فروشندهٔ شخصی'),
      h('label', { class: 'check wide' }, bodyOk, 'بدنهٔ سالم و بی‌رنگ'),
      h('label', { class: 'check wide' }, chassisOk, 'شاسی‌ها سالم و پلمب')));

  // ---- 4. how the bot works (folded) ----
  const speed = h('select', null, [['slow', 'آهسته — طبیعی‌ترین رفتار'], ['normal', 'معمولی'], ['fast', 'سریع']].map(([v, t]) => h('option', { value: v, selected: (s.speed || 'slow') === v }, t)));
  const maxAds = unitField({ suffix: 'آگهی', value: s.maxAds });
  const link = h('input', { dir: 'ltr', placeholder: 'https://divar.ir/s/tehran/car/…', value: s.link });
  const recheck = h('input', { type: 'checkbox' });
  const bot = h('details', { class: 'adv', open: BUDGET_OPEN.bot ?? !!s.link, ontoggle: (e) => { BUDGET_OPEN.bot = e.target.open; } },
    h('summary', null, icon('gear', 'sm'), 'تنظیمات ربات', icon('down', 'sm')),
    h('div', { class: 'adv-grid' },
      h('label', { class: 'field' }, h('span', null, 'سرعت ربات'), speed),
      h('label', { class: 'field' }, h('span', null, 'حداکثر آگهی جدید در هر جستجو'), maxAds,
        h('span', { class: 'help' }, `امروز ${fa(App.state.today || 0)} آگهی باز شده`)),
      h('label', { class: 'field wide' }, h('span', null, 'یا لینک یک جستجوی آماده در سایت آگهی‌ها یا باما'), link,
        h('span', { class: 'help' }, 'اگر خودتان در سایت آگهی‌ها یا باما فیلتر کرده‌اید، لینک صفحه را اینجا بگذارید؛ به‌جای انتخاب‌های بالا همین جستجو می‌شود.')),
      h('label', { class: 'check wide' }, recheck, 'این بار همهٔ آگهی‌ها دوباره باز شوند (کندتر؛ معمولاً لازم نیست)')));

  const err = h('p', { class: 'form-error', role: 'alert' });
  // which cities (kept on this device): any set of them, or «همهٔ شهرها» alone
  const cityChips = h('div', { class: 'quick city-chips', role: 'group', 'aria-label': 'شهرها' },
    [['iran', 'همهٔ شهرها'], ...CITIES.filter(([v]) => v !== 'iran')].map(([v, t]) => h('button', {
      class: 'chip-btn', type: 'button', 'data-city': v, 'aria-pressed': String(searchCities().includes(v)),
      onclick: () => {
        const cur = searchCities().filter((x) => x !== 'iran');
        const next = v === 'iran' ? ['iran'] : cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
        if (!next.length) return; // at least one
        setSearchCities(next);
        $$('button', cityChips).forEach((b) => b.setAttribute('aria-pressed', String(next.includes(b.dataset.city))));
        const own = $('.city-sel');
        if (own) own.replaceWith(topCity()); // the top filter names the chosen cities
      },
    }, t)));
  // where the bot looks: any of the four sites (kept on this device; old «both / divar / bama» read too)
  const SITE_ORDER = ['divar', 'bama', 'hamrah', 'k45'];
  const siteList = () => {
    const v = s.sites;
    if (Array.isArray(v)) return SITE_ORDER.filter((x) => v.includes(x));
    return v === 'divar' ? ['divar'] : v === 'bama' ? ['bama'] : SITE_ORDER.slice();
  };
  const siteName = () => { const l = siteList(); return l.length === SITE_ORDER.length ? 'همهٔ سایت‌ها' : l.map((x) => SITE_FA[x]).join('، '); };
  const goBtn = h('button', { class: 'btn primary lg', type: 'submit' }, icon('search'), `جستجو در ${siteName()}`);
  const sitesSeg = h('div', { class: 'quick sites' }, SITE_ORDER.map((v) => h('button', {
    class: 'chip-btn', type: 'button', 'aria-pressed': String(siteList().includes(v)),
    onclick: (e) => {
      const cur = siteList();
      const next = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
      if (!next.length) return; // at least one
      save({ sites: next });
      e.currentTarget.setAttribute('aria-pressed', String(next.includes(v)));
      goBtn.lastChild.textContent = `جستجو در ${siteName()}`;
    },
  }, SITE_FA[v])));
  const showBtn = h('button', { class: 'btn lg', type: 'button' }, icon('flame'), 'بهترین‌های خوانده‌شده');
  const form = h('form', { class: 'search-card budget-form', autocomplete: 'off', novalidate: true },
    h('div', { class: 'field-label' }, 'چه ماشینی؟', h('small', null, ' (خالی بگذارید یعنی همه)')),
    chips, h('label', { class: 'pick-search' }, icon('search'), search), sugg, originSeg,
    h('div', { class: 'field-label' }, 'بودجه (میلیون تومان؛ عدد زیر ۱۰۰ یعنی میلیارد)'),
    h('div', { class: 'search-row two' },
      h('label', { class: 'field' }, h('span', null, 'از'), fromIn),
      h('label', { class: 'field' }, h('span', null, 'تا'), toIn)),
    h('div', { class: 'search-row' },
      h('label', { class: 'field' }, h('span', null, 'مدل از سال'), yMinIn),
      h('label', { class: 'field' }, h('span', null, 'تا سال'), yMaxIn),
      h('label', { class: 'field' }, h('span', null, 'حداکثر کارکرد (کیلومتر)'), km)),
    more, bot,
    h('div', { class: 'field-label' }, 'کجا بگردد؟'), sitesSeg,
    h('div', { class: 'field-label' }, 'کدام شهرها؟'), cityChips,
    h('div', { class: 'form-actions' }, goBtn, showBtn),
    err);
  // What is typed stays, even if the page redraws itself before a button is pressed.
  const keep = () => {
    BUDGET_TYPED = search.value;
    save({ from: moneyDigits(fromIn.value), to: moneyDigits(toIn.value), yearMin: yMinIn.value.trim(), yearMax: yMaxIn.value.trim(), kmMax: moneyDigits(km.value),
      gearbox: gear.value, personal: personal.checked, bodyOk: bodyOk.checked, chassisOk: chassisOk.checked,
      speed: speed.value, maxAds: moneyDigits(maxAds.value), link: link.value.trim() });
  };
  form.addEventListener('input', keep);
  form.addEventListener('change', keep);

  // ---- the limits, as numbers ----
  const limits = () => {
    const min = toToman(s.from); const max = toToman(s.to);
    const yb = P.yearBounds(toYear(s.yearMin), toYear(s.yearMax));
    return { min, max, yMin: yb.min, yMax: yb.max, kmMax: P.parseNumber(s.kmMax) || null, warning: P.yearWarning(toYear(s.yearMin), toYear(s.yearMax)) };
  };
  const check = () => {
    takeTyped();
    keep();
    err.textContent = '';
    const L = limits();
    if (L.warning) toast(L.warning); // «از» and «تا» in two calendars: read as Western
    if (L.min && L.max && L.min > L.max) { err.textContent = 'بودجهٔ «از» بیشتر از «تا» است.'; return null; }
    if (L.yMin && L.yMax && L.yMin > L.yMax) { err.textContent = 'سال «از» بیشتر از «تا» است.'; return null; }
    return L;
  };

  // ---- send the bot to Divar ----
  const pickItems = () => picks.map(pickOf);
  // Where on Divar a pick is searched: its own page; typed words → the models they name, else Divar's text search.
  const divarTargets = (i) => {
    if (i.market) {
      // the site's own trim category first («سراتو YD»), then the model's page for ads naming no trim
      const own = P.officialTrims(i.market, items).map((x) => ({ path: x.path, name: x.fa, market: i.market, official: true }));
      return own.concat((i.market.scan || i.market.models).map((m) => {
        const x = items.find((c) => c.kind === 'model' && P.normalizeText(c.fa) === P.normalizeText(m));
        return { path: x ? x.path : '', q: x ? undefined : m, name: m, market: i.market };
      }));
    }
    if (!i.text) return [{ path: i.path, name: i.fa }];
    const list = matching(i.fa);
    const models = list.filter((x) => !x.brand);
    const found = (models.length ? models : list).slice(0, 12).map((x) => ({ path: x.path, name: x.fa }));
    return found.length ? found : [{ path: '', q: i.fa, name: i.fa }];
  };
  // A typed name no catalog model or alias has: say which sources will miss it, offer the closest models.
  const nameWarn = h('div', { class: 'notice', role: 'alert', hidden: true });
  let acceptedNames = '';
  const bigrams = (t) => { const x = P.normalizeText(t).replace(/\s+/g, ''); return new Set(Array.from({ length: Math.max(x.length - 1, 0) }, (_, i) => x.slice(i, i + 2))); };
  const closest = (text) => {
    const a = bigrams(text);
    const score = (name) => { const b = bigrams(name); let n = 0; for (const g of a) if (b.has(g)) n++; return a.size && b.size ? (2 * n) / (a.size + b.size) : 0; };
    return items.filter((i) => i.kind === 'model').map((i) => ({ i, s: Math.max(score(i.fa), score(i.fa.split(' ').slice(1).join(' '))) }))
      .filter((x) => x.s > 0.2).sort((x, y) => y.s - x.s).slice(0, 4).map((x) => x.i);
  };
  const namesKnown = (L, btn) => {
    const unknown = pickItems().filter((i) => i.text && !matching(i.fa).length);
    const key = unknown.map((i) => i.key).join('|');
    nameWarn.hidden = true;
    if (!unknown.length || key === acceptedNames) return true;
    const sites = siteList();
    const fail = sites.filter((x) => x !== 'divar' && !(s.personal && (x === 'hamrah' || x === 'k45'))).map((x) => SITE_FA[x]);
    nameWarn.replaceChildren(icon('alert'), h('div', { class: 'grow' },
      h('b', null, `«${unknown.map((i) => i.fa).join('»، «')}» در فهرست خودروها نیست.`),
      h('div', null, [fail.length ? `${fail.join('، ')} آن را پیدا نمی‌کنند.` : '', sites.includes('divar') ? 'دیوار فقط با همین نوشته جستجوی متنی می‌کند.' : ''].filter(Boolean).join(' ')),
      ...unknown.map(nameForm),
      h('div', { class: 'quick' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => { acceptedNames = key; nameWarn.hidden = true; searchDivar(L, btn); } }, 'با همین نوشته ادامه بده'))));
    err.after(nameWarn);
    nameWarn.hidden = false;
    nameWarn.scrollIntoView({ block: 'nearest' });
    return false;
  };
  // «النترا MD»: the closest base model and the years it means, as the user says; kept for everyone with «یادت بماند».
  const nameForm = (u) => {
    const near = closest(u.fa);
    if (!near.length) return null;
    const model = h('select', { 'aria-label': 'مدل پایه' }, near.map((c) => h('option', { value: c.fa }, c.fa)));
    const from = h('input', { inputmode: 'numeric', placeholder: 'مثلاً ۲۰۱۱' });
    const to = h('input', { inputmode: 'numeric', placeholder: 'مثلاً ۲۰۱۶' });
    const remember = h('input', { type: 'checkbox' });
    const msg = h('div', { class: 'muted', role: 'alert' });
    const add = async () => {
      let row = P.cleanMarketName({ name: u.fa, models: [model.value], yearMin: from.value, yearMax: to.value });
      if (!row) { msg.textContent = 'سال «از» و «تا» را از یک تقویم و به ترتیب وارد کنید.'; return; }
      if (remember.checked) {
        try { const r = await api('/api/market-names', { method: 'POST', body: row }); P.setMarketNames(r.items); row = r.item; } catch (e) { msg.textContent = e.message; return; }
      } else save({ once: [...(s.once || []).filter((e) => e.name !== row.name), row].slice(-8) });
      picks = picks.map((k) => (k === u.key ? `m:${row.name}` : k));
      save({ picks }); drawPicks(); drawSugg(); nameWarn.hidden = true;
    };
    return h('div', { class: 'name-form' },
      h('div', null, `منظور از «${u.fa}» کدام مدل و چه سال‌هایی است؟`),
      h('label', { class: 'field' }, h('span', null, 'مدل پایه'), model),
      h('div', { class: 'search-row two' }, h('label', { class: 'field' }, h('span', null, 'از سال'), from), h('label', { class: 'field' }, h('span', null, 'تا سال'), to)),
      h('label', { class: 'check' }, remember, 'یادت بماند'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: add }, 'اضافه کن'), msg);
  };
  const searchDivar = async (L, btn) => {
    if (!s.link && !namesKnown(L, btn)) return;
    const cities = searchCities();
    const where = cityCriteria(cities);
    const o = { city: cities, min: L.min, max: L.max, yearMin: L.yMin, yearMax: L.yMax, kmMax: L.kmMax, origin: s.origin, gearbox: s.gearbox, personal: s.personal, bodyOk: s.bodyOk, chassisOk: s.chassisOk };
    const base = { ...where, maxAgeDays: reviewPeriod(), maxAds: P.parseNumber(s.maxAds) || 100, speed: s.speed || 'slow', recheckAll: recheck.checked,
      priceMin: L.min || null, priceMax: L.max || null, yearMin: L.yMin, yearMax: L.yMax, mileageMax: L.kmMax };
    let list;
    if (s.link) {
      if (!/^https:\/\/([a-z0-9-]+\.)?(divar\.ir\/s\/|bama\.ir\/car|hamrah-mechanic\.com\/cars-for-sale|khodro45\.com\/buy-car)/.test(s.link)) { err.textContent = 'لینک باید نشانی یک صفحهٔ جستجوی سایت آگهی‌ها، باما (bama.ir/car/…)، همراه مکانیک (hamrah-mechanic.com/cars-for-sale/…) یا خودرو۴۵ (khodro45.com/buy-car/…) باشد.'; return; }
      // A ready-made Divar search: its own filters are the limits.
      list = [{ city: 'iran', maxAgeDays: base.maxAgeDays, maxAds: base.maxAds, speed: base.speed, recheckAll: base.recheckAll, searchUrl: s.link }];
    } else {
      const seen = new Set();
      const picked = pickItems();
      if (!picked.length && !L.min && !L.max) { err.textContent = 'ماشین یا بودجه را مشخص کنید.'; search.focus(); return; }
      const same = (t) => t.path + (t.q || '') + (t.market ? t.market.name : '');
      const targets = (picked.length ? picked.flatMap(divarTargets) : [{ path: '', name: '' }]).filter((t) => !seen.has(same(t)) && seen.add(same(t))).slice(0, 12);
      const sites = siteList();
      list = [];
      // each car on every chosen site, one after another (so a long list still covers the first cars everywhere)
      for (const t of targets) {
        // a market name has its own years (a narrower range typed here wins) and its model only
        let per = base; let opts = o;
        if (t.market) {
          const y = P.marketYears(t.market, L.yMin, L.yMax);
          if (!y) { err.textContent = `سال واردشده با «${P.marketLabel(t.market)}» نمی‌خواند.`; return; }
          // the official trim says the generation itself: only years typed here narrow it
          per = { ...base, yearMin: t.official ? L.yMin : y.min, yearMax: t.official ? L.yMax : y.max, only: { models: t.market.models, yearMin: y.min, yearMax: y.max, not: t.market.not, gen: t.market.gen } };
          opts = t.official ? o : { ...o, yearMin: y.min, yearMax: y.max };
        }
        if (sites.includes('divar')) list.push({ ...per, query: t.name, searchUrl: divarBudgetUrl(t.path, { ...opts, q: t.q }) });
        if (t.official) continue; // only the site above has that category
        // Bama, Hamrah Mechanic, Khodro45: the same cars, found by name (make → model) on their pages.
        // Bama and Khodro45 have one city in the address: one search per city.
        const each = where.cities ? where.cities.map((city) => ({ ...per, city, cities: undefined, byCity: true })) : [per];
        if (sites.includes('bama')) list.push(...each.map((x) => ({ ...x, source: 'bama', query: t.name || '', personalOnly: !!s.personal })));
        // the two companies sell their own cars: not with «فقط شخصی». Hamrah's list is picked by city on the page.
        if (sites.includes('hamrah') && !s.personal) list.push({ ...per, source: 'hamrah', query: t.name || '' });
        if (sites.includes('k45') && !s.personal) list.push(...each.map((x) => ({ ...x, source: 'k45', query: t.name || '' })));
      }
      // nothing is left out silently: a long line is said first
      if (list.length > 40 && !confirm(`${fa(list.length)} جستجو در نوبت ربات می‌رود (${citiesText(cities)}). ادامه بدهم؟`)) return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.replaceChildren(spinner(), 'در حال ارسال…');
    const queue = async () => {
      const batch = list.length > 1 ? Math.random().toString(36).slice(2, 10) : '';
      // the server takes 20 at a time
      for (let i = 0; i < list.length; i += 20) await api('/api/scan-batch', { method: 'POST', body: { items: list.slice(i, i + 20).map((x) => ({ ...x, batch })) } });
      toast(list.length > 1 ? `${fa(list.length)} جستجو در نوبت ربات گذاشته شد (${citiesText(searchCities())}).` : 'جستجو در نوبت ربات گذاشته شد.');
      await App.refreshState();
      location.hash = '#/runs';
    };
    try {
      if (list.length === 1 && !App.state.busy) await startScan(list[0]);
      else await queue();
    } catch (e) {
      // The bot turned out to be busy: line the search up instead.
      if (e.body && e.body.id) { try { await queue(); return; } catch (e2) { err.textContent = e2.message; } } else err.textContent = e.message;
      toast(err.textContent, 'err');
      btn.disabled = false;
      btn.textContent = label;
    }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); const L = check(); if (L) searchDivar(L, goBtn); });
  showBtn.addEventListener('click', () => { if (check()) location.hash = '#/search?go=1'; });
  drawPicks();
  drawSugg();

  function topCity() { return citySelect(() => { App.computeGuide(); render(); }); }
  const head = pageHead('جستجوی ماشین', 'ماشین و محدوده‌ات را بگو؛ ربات از سایت آگهی‌ها جمع می‌کند و بهترین‌ها را با هم‌مدل و هم‌سال خودشان می‌سنجد.',
    [topCity(), periodSelect(() => { App.computeGuide(); render(); })]);
  if (!shown) {
    const y = window.scrollY; // a redraw keeps the place on the page
    view.replaceChildren(h('div', { class: 'page narrow' }, head, form, ...searchNotices()));
    window.scrollTo(0, y);
    return;
  }

  // ---- the best buys among the ads already read ----
  const L = limits();
  const picked = pickItems();
  // years outside the name's own range leave nothing
  const yearsOf = (e) => { const y = P.marketYears(e, L.yMin, L.yMax); return y ? { yearMin: y.min, yearMax: y.max } : { yearMin: 9999, yearMax: 9999 }; };
  // a market name's ad was already held to its years (Persian ones converted), as the bot does
  const byName = (p) => picked.some((i) => i.market && P.marketMatch(p, { ...i.market, ...yearsOf(i.market) }));
  const wanted = (p) => {
    if (!picked.length) return true;
    const name = P.normalizeText(`${p.brand || ''} ${p.title || ''}`);
    return picked.some((i) => (i.market ? P.marketMatch(p, { ...i.market, ...yearsOf(i.market) }) : i.text ? P.normalizeText(i.fa).split(' ').every((w) => name.includes(w)) : false) || (!i.market && name.includes(P.normalizeText(i.fa.replace(/^(?:خودرو\s*)/, '')))));
  };
  const posts = allAds().filter((a) => inCity(a) && inPeriod(a) && stageOf(a) !== 'rejected' && lifeOfAd(a).status === 'active').map((a) => NojaDeals.marketPost(a, App.meta.activeStages))
    .filter(wanted)
    .filter((p) => picked.length || !s.origin || !p.year || (s.origin === 'foreign' ? p.year > 1900 : p.year < 1700))
    .filter((p) => p.year == null || byName(p) || P.yearInRange(p.year, L.yMin, L.yMax))
    .filter((p) => !s.gearbox || !p.gearbox || (s.gearbox === 'automatic' ? /اتومات/.test(p.gearbox) : /دنده/.test(p.gearbox)))
    .filter((p) => !s.bodyOk || bodyClean(p))
    .filter((p) => !s.chassisOk || !/ضرب|تصادف|تعویض/.test(p.chassis || ''));
  const r = NojaDeals.budgetPicks(posts, App.deals, { min: L.min, max: L.max || Infinity, personalOnly: !!s.personal, kmMax: L.kmMax });
  const good = r.picks.filter((x) => !x.caution);
  const bad = r.picks.filter((x) => x.caution);
  const byToken = new Map(r.picks.map((x) => [x.token, x]));
  const gatherMissing = async () => {
    const batch = Math.random().toString(36).slice(2, 10);
    const list = r.missing.filter((m) => m.year && m.label !== 'نامشخص').slice(0, 6).map((m) => {
      const ys = [m.year, m.year]; // Divar filters exactly the year given: no conversion
      return { query: m.label, yearMin: ys[0], yearMax: ys[1], ...cityCriteria(budgetCities()), maxAgeDays: reviewPeriod(), maxAds: 40, speed: 'slow', batch };
    });
    try { await api('/api/scan-batch', { method: 'POST', body: { items: list } }); toast(`${fa(list.length)} جستجوی هم‌مدل در نوبت ربات گذاشته شد.`); await App.refreshState(); location.hash = '#/runs'; } catch (e) { toast(e.message, 'err'); }
  };

  const what = picked.length ? picked.map((i) => i.fa).join('، ') : ({ domestic: 'ماشین‌های ایرانی', foreign: 'ماشین‌های وارداتی' }[s.origin] || 'همهٔ ماشین‌ها');
  const bits = [what];
  if (L.min || L.max) bits.push(L.min && L.max ? `${formatPrice(L.min)} تا ${formatPrice(L.max)}` : L.min ? `از ${formatPrice(L.min)}` : `تا ${formatPrice(L.max)}`);
  if (L.yMin || L.yMax) bits.push(L.yMin === L.yMax ? `مدل ${faYear(L.yMin)}` : `مدل ${L.yMin ? faYear(L.yMin) : '…'} تا ${L.yMax ? faYear(L.yMax) : '…'}`);
  if (L.kmMax) bits.push(`تا ${fa(Math.round(L.kmMax / 1000))} هزار کیلومتر`);
  const divarBtn = h('button', { class: 'btn sm primary', type: 'button', onclick: () => searchDivar(L, divarBtn) }, icon('search', 'sm'), 'جستجو در آگهی‌ها');
  const summary = h('div', { class: 'budget-summary' },
    h('div', { class: 'grow' },
      h('b', null, bits.join(' · ')),
      h('small', null, r.total ? `${fa(r.total)} آگهی در حافظه؛ ${fa(r.picks.length)} تا با هم‌مدل‌هایشان مقایسه شدند.` : 'هنوز آگهی‌ای از این‌ها در حافظه نیست.')),
    h('a', { class: 'btn sm', href: '#/search' }, icon('sliders', 'sm'), 'تغییر'),
    divarBtn);
  const missing = r.missing.length ? h('div', { class: 'notice' }, icon('alert'), h('div', { class: 'grow' },
    h('b', null, 'هم‌مدل کافی برای مقایسه ندارند: '),
    r.missing.slice(0, 6).map((m, i) => [i ? '، ' : '', h('bdi', null, `${m.label}${m.year ? ` ${faYear(m.year)}` : ''}`), ` (${fa(m.count)})`])),
    h('button', { class: 'btn sm', type: 'button', onclick: gatherMissing }, icon('refresh', 'sm'), 'جمع‌آوری هم‌مدل‌ها')) : null;
  const nav = (patch) => { const q = new URLSearchParams({ go: '1', ...(caution ? { view: 'caution' } : {}), ...patch }); for (const [k, v] of Array.from(q.entries())) if (!v) q.delete(k); location.hash = `#/search?${q}`; };
  const tabs = h('div', { class: 'stage-tabs', role: 'tablist' },
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(!caution), onclick: () => nav({ view: '' }) }, icon('flame', 'sm'), 'بهترین خریدها', h('small', { class: 'num' }, fa(good.length))),
    h('button', { role: 'tab', type: 'button', 'aria-selected': String(caution), onclick: () => nav({ view: 'caution' }) }, icon('alert', 'sm'), 'با احتیاط', h('small', { class: 'num' }, fa(bad.length))));

  const box = h('div');
  view.replaceChildren(h('div', { class: 'page wide' }, head, summary, err, missing, tabs, box));
  const list = caution ? bad : good;
  mountBrowser({
    root: box,
    key: 'budget',
    criteria: {},
    getPosts: () => list.map((x, i) => ({ ...x.post, isNew: false, priceChange: null, order: i })),
    rowNote: (p) => {
      const x = byToken.get(p.token);
      if (!x) return null;
      return h('div', { class: 'why-row' },
        h('span', { class: 'rank num' }, fa(list.indexOf(x) + 1)),
        h('span', { class: 'why-good' }, x.reasons.slice(0, 3).join(' · ')),
        x.warnings.length ? h('span', { class: 'why-bad' }, x.warnings.slice(0, 2).join(' · ')) : null);
    },
    title: (n) => `${caution ? 'با احتیاط' : 'بهترین خریدها'} — ${fa(n)} آگهی`,
    emptyTitle: r.total ? 'آگهی قابل مقایسه‌ای نیست' : 'هنوز آگهی‌ای نیست',
    emptyText: '«جستجو در آگهی‌ها» را بزنید؛ ربات آگهی‌های همین ماشین‌ها در این محدوده را جمع می‌کند.',
  });
  B.sort = 'default';
  renderResults();
}
