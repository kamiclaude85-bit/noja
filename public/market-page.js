/*
 * «تحلیل بازار»: which way prices are going (src/market.js), as a report: the direction and how
 * sure it is, a few plain sentences, the three signs, and every model on its own.
 */
'use strict';

const MARKET_DIR = {
  up: { text: 'صعودی', icon: '↑', cls: 'up' },
  down: { text: 'نزولی', icon: '↓', cls: 'down' },
  steady: { text: 'ثابت', icon: '→', cls: 'steady' },
  unclear: { text: 'نامعلوم', icon: '↕', cls: 'unclear' },
  unknown: { text: 'داده کم', icon: '…', cls: 'unknown' },
};
const MARKET_SURE = { high: 'اطمینان زیاد', mid: 'اطمینان متوسط', low: 'اطمینان کم' };

// in words, not with a sign (a minus sign jumps to the wrong side in right-to-left text)
const pctFa = (x) => (x == null ? '—' : Math.abs(x) < 0.0005 ? 'بی‌تغییر' : `${fa(Math.abs(Math.round(x * 1000) / 10))}٪ ${x > 0 ? 'افزایش' : 'کاهش'}`);

/** A small line of the days' middle prices (1.00 = the period's usual price). */
function marketSpark(points, w = 140, hgt = 36) {
  if (!points || points.length < 2) return h('span', { class: 'muted' }, '—');
  const vs = points.map((p) => p.v);
  const lo = Math.min(...vs, 0.99); const hi = Math.max(...vs, 1.01);
  const x = (i) => 3 + (i / (points.length - 1)) * (w - 6);
  const y = (v) => 3 + (1 - (v - lo) / (hi - lo)) * (hgt - 6);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('width', w); svg.setAttribute('height', hgt);
  svg.setAttribute('class', 'spark');
  svg.setAttribute('aria-hidden', 'true');
  const base = document.createElementNS(svg.namespaceURI, 'line');
  base.setAttribute('x1', 0); base.setAttribute('x2', w); base.setAttribute('y1', y(1)); base.setAttribute('y2', y(1)); base.setAttribute('class', 'spark-base');
  const line = document.createElementNS(svg.namespaceURI, 'polyline');
  line.setAttribute('points', points.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' '));
  line.setAttribute('class', 'spark-line');
  svg.append(base, line);
  return svg;
}

/** Model key → its name, from the ads. */
function modelNames() {
  const out = new Map();
  for (const p of App.marketPosts || []) { const m = P.modelOf(p); if (m.key && !out.has(m.key)) out.set(m.key, m.label); }
  return out;
}

/** The price index of one model over the last 60 days (first day = 100) and how long its archived ads stayed on the market. */
function modelIndexCard(modelKey) {
  const idx = NojaDeals.priceIndex(App.marketPosts || [], { life: App.life });
  const s = idx.series(`m:${modelKey}`);
  const days = NojaDeals.marketDays(App.marketRecords || [], { life: App.life }).get(modelKey);
  const dFa = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('fa-IR', { day: 'numeric', month: 'long' });
  const body = s && s.length > 1 ? (() => {
    const first = s[0]; const last = s[s.length - 1];
    const change = last.v / first.v - 1;
    return [
      h('p', { class: 'big num' }, pctFa(change), h('small', { class: 'muted' }, ` از ${dFa(first.day)} تا ${dFa(last.day)}`)),
      marketSpark(s.map((x) => ({ v: x.v / 100 })), 560, 120),
      h('small', { class: 'muted' }, 'شاخص هم‌سنگ: هر آگهی تازه و هر تغییر قیمت، بعد از اصلاح بدنه و کارکرد، با قیمت معمول هم‌مدل و هم‌تیپ و هم‌سال خودش سنجیده می‌شود؛ میانهٔ هر روز، بعد میانگین ۷ روزه (روز اول = ۱۰۰). پس روزی که فقط ماشین‌های قدیمی آگهی شوند شاخص تکان نمی‌خورد. قیمت‌های قدیمی‌تر با همین شاخص به امروز آورده می‌شوند.'),
    ];
  })() : [h('p', { class: 'muted' }, 'هنوز آگهی تازهٔ کافی برای ساختن شاخص این مدل نیست (به شاخص برند یا کل بازار تکیه می‌شود).')];
  return h('section', { class: 'card index-card' }, h('div', { class: 'card-h' }, h('h2', null, icon('trend', 'sm'), 'شاخص قیمت این مدل')),
    ...body,
    days ? h('p', { class: 'muted', style: 'margin:10px 0 0' }, `میانهٔ روزهای روی بازار: `, h('b', { class: 'num' }, `${fa(days.median)} روز`), ` (از روی ${fa(days.n)} آگهی بایگانی‌شده)`) : null);
}

/**
 * Everything the market page draws, as plain data (computed with the same code as ever). It is also what the server keeps
 * as the «ready-made» page, so the next visitor does not have to download the whole archive.
 */
function marketSnapshot() {
  const records = App.marketRecords || [];
  const newHistory = App.bamaPrices && App.bamaPrices.history;
  const reports = {};
  for (const d of [7, 30]) reports[d] = NojaMarket.marketReport(records, { days: d, newHistory });
  const idx = NojaDeals.priceIndex(App.marketPosts || [], { life: App.life });
  const names = modelNames();
  const models = idx.models().slice(0, 40).map((m) => ({ model: m.model, n: m.n, label: names.get(m.model) || m.model }));
  const series = {};
  for (const m of models) series[m.model] = (idx.series(`m:${m.model}`) || []).map((x) => ({ day: x.day, v: x.v }));
  const days = Array.from(NojaDeals.marketDays(records, { life: App.life }).entries()).sort((x, y) => y[1].n - x[1].n).slice(0, 20)
    .map(([key, v]) => ({ key, label: names.get(key) || key, median: v.median, n: v.n }));
  return { reports, models, series, days, generatedAt: Date.now(), archiveN: App.archiveN || 0 };
}

/** «تحلیل بازار»: the index of any model with enough ads, and the days on the market of each model. */
function indexAndDaysCards(snap) {
  const models = snap.models;
  const box = h('div');
  const draw = (key) => {
    const s = snap.series[key];
    box.replaceChildren(...(s && s.length > 1 ? [
      h('p', { class: 'big num' }, pctFa(s[s.length - 1].v / s[0].v - 1), h('small', { class: 'muted' }, ' در ۶۰ روز اخیر')),
      marketSpark(s.map((x) => ({ v: x.v / 100 })), 560, 120)] : [h('p', { class: 'muted' }, 'داده کم است.')]));
  };
  const sel = h('select', { 'aria-label': 'مدل', onchange: (e) => draw(e.target.value) }, models.map((m) => h('option', { value: m.model }, `${m.label} (${fa(m.n)})`)));
  if (models.length) draw(models[0].model);
  const rows = snap.days;
  return [
    h('section', { class: 'card index-card' }, h('div', { class: 'card-h' }, h('h2', null, icon('trend', 'sm'), 'شاخص قیمت مدل‌ها'), models.length ? sel : null),
      models.length ? box : h('p', { class: 'muted' }, 'هنوز هیچ مدلی آگهی تازهٔ کافی برای شاخص ندارد.'),
      h('small', { class: 'muted' }, 'روز اول = ۱۰۰؛ هر آگهی تازه و هر تغییر قیمت با هم‌مدل و هم‌تیپ و هم‌سال خودش سنجیده می‌شود (میانگین ۷ روزه) و برای اصلاح قیمت‌های قدیمی در «پیشنهاد ویژه» و «قیمت‌یاب» به کار می‌رود.')),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('clock', 'sm'), 'میانهٔ روزهای روی بازار')),
      rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'market-table' },
        h('thead', null, h('tr', null, ['مدل', 'میانهٔ روزها', 'آگهی بایگانی‌شده'].map((t) => h('th', null, t)))),
        h('tbody', null, rows.map((v) => h('tr', null, h('td', null, h('a', { href: `#/prices?model=${encodeURIComponent(v.key)}` }, v.label)), h('td', { class: 'num' }, fa(v.median)), h('td', { class: 'num' }, fa(v.n)))))))
        : h('p', { class: 'muted' }, 'هنوز آگهی بایگانی‌شدهٔ کافی نیست. آگهی‌ای که از سایت حذف شود یا چند روز دیده نشود به بایگانی می‌رود؛ از روی آن‌ها معلوم می‌شود هر مدل چند روز روی بازار می‌ماند.')),
  ];
}

// ---------- the ready-made page kept on the server ----------
const MARKET_FRESH_MS = 60 * 60 * 1000; // an older one is drawn at once but the archive is fetched to renew it
const MARKET_POST_GAP = 10 * 60 * 1000;
const marketSaved = { state: 'idle', snap: null, ageAt: 0, ageMs: 0, lastPost: 0 };

/** The whole archive is here: draw from it, and leave the numbers on the server for the next visitor. */
function marketCanSave() {
  const owner = App.perms && App.perms.includes('*');
  return App.scoped && App.archiveLoaded && (owner || (App.me && App.me.role === 'manager')) && (typeof canAds !== 'function' || canAds());
}
function marketSave(snap) {
  if (!marketCanSave() || Date.now() - marketSaved.lastPost < MARKET_POST_GAP) return;
  marketSaved.lastPost = Date.now();
  api('/api/market-snapshot', { method: 'POST', body: snap }).catch(() => { /* refused: keep our own numbers; no retry before the gap has passed */ });
}
function marketLoadSaved() {
  marketSaved.state = 'loading';
  api('/api/market-snapshot').then((r) => {
    marketSaved.snap = r && r.snapshot ? r.snapshot : null;
    marketSaved.ageMs = r && r.at ? Math.max(0, (r.now || Date.now()) - r.at) : 0;
    marketSaved.ageAt = Date.now();
  }).catch(() => {}).finally(() => {
    marketSaved.state = 'done';
    if (PAGE.name === 'market' && PAGE.update) PAGE.update();
  });
}

function renderMarket(view, params) {
  const days = Number(params.get('days')) === 7 ? 7 : 30;
  let snap;
  let note = null;
  const needArchive = App.scoped && !App.archiveLoaded && (typeof canAds !== 'function' || canAds());
  if (!needArchive) {
    snap = marketSnapshot();
    marketSave(snap);
  } else {
    if (marketSaved.state === 'idle') marketLoadSaved();
    if (marketSaved.state === 'loading') { view.replaceChildren(h('div', { class: 'page' }, h('h2', null, 'تحلیل بازار'), h('section', { class: 'card', role: 'status', style: 'padding:18px' }, h('div', { class: 'skeleton' })))); return; }
    if (!marketSaved.snap) { if (App.archiveGate(view, 'تحلیل بازار')) return; snap = marketSnapshot(); } else {
      snap = marketSaved.snap;
      const age = marketSaved.ageMs + (Date.now() - marketSaved.ageAt);
      const mins = Math.max(1, Math.round(age / 60000));
      const ago = mins >= 120 ? `${fa(Math.round(mins / 60))} ساعت` : `${fa(mins)} دقیقه`;
      note = h('small', { class: 'muted' }, `محاسبهٔ آماده از ${ago} پیش${age > MARKET_FRESH_MS ? ' — در حال به‌روز شدن از آرشیو…' : ''}`);
      if (age > MARKET_FRESH_MS && !App.archiveState.error) App.ensureArchive();
    }
  }
  const r = snap.reports[days];
  const o = r.overall;
  const d = MARKET_DIR[o.dir];
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'بازهٔ زمانی' },
    [[7, '۷ روز اخیر'], [30, '۳۰ روز اخیر']].map(([v, t]) =>
      h('button', { type: 'button', 'aria-pressed': String(days === v), onclick: () => { location.hash = `#/market?days=${v}`; } }, t)));

  const hero = h('section', { class: `card market-hero m-${d.cls}` },
    h('div', { class: 'mh-dir' }, h('span', { class: 'mh-icon' }, d.icon), h('div', null,
      h('small', null, 'بازار ماشین‌های کارکرده'),
      h('b', null, d.text),
      o.perWeek != null ? h('span', { class: 'num' }, `${pctFa(o.perWeek)} در هفته`) : null)),
    h('div', { class: 'mh-side' },
      h('span', { class: `chip-status${o.sure === 'high' ? ' on' : ''}` }, MARKET_SURE[o.sure]),
      h('small', { class: 'muted' }, `${fa(o.n)} آگهی تازه از ${fa(o.groups)} مدل و تیپ و سال، در ${fa(o.days)} روز`),
      marketSpark(o.points, 220, 54)));

  const summary = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('note', 'sm'), 'خلاصه')),
    h('ul', { class: 'market-summary' }, r.summary.map((s) => h('li', null, s))));

  const s = r.sellers;
  const tot = s.down + s.up;
  const signs = h('div', { class: 'market-signs' },
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('car', 'sm'), 'قیمت آگهی‌های تازه')),
      h('p', { class: 'big num' }, o.perWeek == null ? '—' : `${pctFa(o.perWeek)} در هفته`),
      h('small', { class: 'muted' }, 'هر آگهی فقط با هم‌مدل و هم‌تیپ و هم‌سال خودش مقایسه می‌شود (با کارکرد و بدنه)، بعد میانگین وزنی روزها.')),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('trend', 'sm'), 'رفتار فروشنده‌ها')),
      tot ? h('div', { class: 'ud-bar', title: `${fa(s.down)} کاهش، ${fa(s.up)} افزایش` },
        h('span', { class: 'ud-down', style: `width:${(s.down / tot) * 100}%` }), h('span', { class: 'ud-up', style: `width:${(s.up / tot) * 100}%` })) : null,
      h('p', null, tot ? `${fa(s.down)} نفر قیمت را کم کردند، ${fa(s.up)} نفر زیاد` : 'در این بازه کسی قیمتش را عوض نکرده.'),
      s.median != null ? h('small', { class: 'muted' }, `تغییر معمول: ${pctFa(s.median)}`) : null),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('store', 'sm'), 'قیمت صفر (باما)')),
      h('p', { class: 'big num' }, r.newCars.change == null ? '—' : pctFa(r.newCars.change)),
      h('small', { class: 'muted' }, r.newCars.change == null ? 'هنوز فهرست قیمت صفرِ دو روز مختلف نداریم.'
        : `${fa(r.newCars.models)} مدل، از ${new Date(`${r.newCars.first}T12:00:00`).toLocaleDateString('fa-IR', { day: 'numeric', month: 'long' })} تا ${new Date(`${r.newCars.last}T12:00:00`).toLocaleDateString('fa-IR', { day: 'numeric', month: 'long' })}`)));

  const rows = r.models.map((m) => {
    const md = MARKET_DIR[m.dir];
    return h('tr', null,
      h('td', null, h('a', { href: `#/prices?model=${encodeURIComponent(m.key)}` }, m.label)),
      h('td', null, h('span', { class: `m-pill m-${md.cls}` }, md.icon, ' ', md.text), m.perWeek != null && (m.dir === 'up' || m.dir === 'down') ? h('small', { class: 'num' }, ` ${pctFa(m.perWeek)}`) : null),
      h('td', { class: 'num' }, fa(m.n)),
      h('td', { class: 'num' }, m.down + m.up ? `${fa(m.down)} کم، ${fa(m.up)} زیاد` : '—'),
      h('td', { class: 'num' }, m.newChange == null ? '—' : pctFa(m.newChange)),
      h('td', { class: 'spark-cell' }, marketSpark(m.points)));
  });
  const table = h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, icon('list', 'sm'), 'مدل به مدل')),
    rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'market-table' },
      h('thead', null, h('tr', null, ['مدل', 'جهت', 'آگهی تازه', 'فروشنده‌ها', 'صفر', 'روند'].map((t) => h('th', null, t)))),
      h('tbody', null, rows))) : h('p', { class: 'muted' }, 'هنوز هیچ مدلی آگهی تازهٔ کافی ندارد.'),
    h('small', { class: 'muted' }, '«نامعلوم» یعنی قیمت‌ها روزبه‌روز بالا و پایین می‌روند و جهت روشنی ندارند؛ «داده کم» یعنی هنوز آگهی تازهٔ کافی نیست.'));

  view.replaceChildren(h('div', { class: 'page narrow-ish market-page' },
    pageHead('تحلیل بازار', 'جهت قیمت‌ها از روی آگهی‌هایی که ربات خوانده؛ هیچ آگهی‌ای دوباره باز نمی‌شود.', seg),
    hero, summary, signs, ...indexAndDaysCards(snap), table, note));
}
