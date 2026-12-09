/*
 * «تحلیل بازار»: which way prices are going, from what the bot already has (no ad is opened again).
 *
 * Three signs, each on its own and then together:
 *   1. Used-car asking prices — every ad is compared only with its own model + trim + year (its
 *      price as if clean, moved to the group's usual mileage, over the group's middle price), so
 *      a week with more Dena ads than 206 ads does not look like a price rise. The days' middles
 *      of these ratios, weighted by how many ads each day has, give the trend (% a week).
 *      Only fresh ads count (first read within 3 days of being posted), dated by posting: an old
 *      ad read late says nothing about today's prices.
 *   2. Sellers — ads whose price changed in the period: how many lowered, how many raised, by how much.
 *   3. New cars — Bama's daily market price of each model (newest year), first day against last.
 * Rising / falling / steady: more than ±1% a week. How sure: by days of data and number of ads.
 *
 * Works in Node and in the panel (window.NojaMarket).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.NojaMarket = factory(root);
}(typeof self !== 'undefined' ? self : this, (root) => {
  'use strict';

  const P = root.NojaParser || (typeof require === 'function' ? require('./parser') : null);
  const D = root.NojaDeals || (typeof require === 'function' ? require('./deals') : null);
  const DAY = 864e5;
  const STEADY = 0.01; // within ±1% a week: steady
  const FRESH_DAYS = 3;
  const MIN_DAY_ADS = 8; // a day with fewer fresh ads is not a point on the line
  const MIN_GROUP = 4; // a model + trim + year needs this many fresh ads to give ratios

  const localDay = (t) => new Date(t).toLocaleDateString('en-CA');
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  // ---------- new-car prices: one number a model a day ----------
  /** Bama's list → { 'پژو 207i': price } — the middle market price of each model's newest year. */
  function newCarDay(items) {
    const by = new Map();
    for (const r of items || []) {
      if (r.kind !== 'بازار' || !(r.price > 0)) continue;
      const name = P.divarModelName(`${r.make} ${r.model}`);
      const key = P.modelOf({ brand: name }).key || P.normalizeText(name);
      const y = P.shamsiYear(r.year) || 0;
      const g = by.get(key) || { year: 0, prices: [] };
      if (y > g.year) { g.year = y; g.prices = []; }
      if (y === g.year) g.prices.push(r.price);
      by.set(key, g);
    }
    const out = {};
    for (const [k, g] of by) out[k] = Math.round(median(g.prices));
    return out;
  }

  // ---------- 1. used-car asking prices ----------
  function usedTrend(records, now, days) {
    const from = now - days * DAY;
    // fresh ads, dated by posting
    const rows = [];
    for (const a of records) {
      const p = a.post;
      if (!p || !(p.price > 0) || !p.year || D.isInstallment(p) || D.isHavaleh(p) || (D.isBuyAd && D.isBuyAd(p))) continue;
      const seen = a.firstSeenAt || p.firstSeenAt;
      const at = p.publishedAt && !p.publishedApprox ? p.publishedAt : seen;
      if (!at || !seen || seen - at > FRESH_DAYS * DAY || at < from || at > now) continue;
      const c = P.bodyCondition(a.crm && a.crm.bodyCondition ? { ...p, bodyManual: a.crm.bodyCondition } : p);
      if (c.level === 'accident') continue;
      rows.push({ p, at, price: (a.priceHistory && a.priceHistory[0] && a.priceHistory[0].price) || p.price, factor: c.factor || 1 });
    }
    // each model + trim + year: its middle price (as if clean, at its usual mileage)
    const groups = new Map();
    for (const r of rows) {
      const m = P.modelOf(r.p);
      const k = `${m.key}|${D.trimOf(r.p)}|${P.shamsiYear(r.p.year)}`;
      if (!groups.has(k)) groups.set(k, { key: k, model: m.key, label: m.label, list: [] });
      groups.get(k).list.push(r);
    }
    const ratios = [];
    for (const g of groups.values()) {
      if (g.list.length < MIN_GROUP) continue;
      const kms = g.list.filter((r) => r.p.mileage != null).map((r) => r.p.mileage);
      const medKm = kms.length ? median(kms) : null;
      const clean = (r) => {
        let v = r.price / r.factor;
        // about 1% per 10,000 km, kept within ±15%
        if (medKm != null && r.p.mileage != null) v *= Math.min(1.15, Math.max(0.85, 1 + ((r.p.mileage - medKm) / 10000) * 0.01));
        return v;
      };
      const mid = median(g.list.map(clean));
      for (const r of g.list) {
        const q = clean(r) / mid;
        if (q > 0.7 && q < 1.4) ratios.push({ day: localDay(r.at), t: r.at, q, model: g.model, label: g.label });
      }
    }
    return { ratios, groups: [...groups.values()].filter((g) => g.list.length >= MIN_GROUP).length };
  }

  /** Days' middles of the ratios and the weighted line through them: { points, perWeek, n, days }. */
  function trendOf(ratios) {
    const byDay = new Map();
    for (const r of ratios) { if (!byDay.has(r.day)) byDay.set(r.day, []); byDay.get(r.day).push(r.q); }
    const points = [...byDay.entries()].filter(([, qs]) => qs.length >= MIN_DAY_ADS)
      .map(([day, qs]) => ({ day, t: Date.parse(`${day}T12:00:00`), v: median(qs), n: qs.length })).sort((a, b) => a.t - b.t);
    if (points.length < 3) return { points, perWeek: null, n: ratios.length, days: points.length };
    // least squares, each day weighted by its number of ads
    let sw = 0; let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
    for (const p of points) { const w = p.n; const x = (p.t - points[0].t) / DAY; sw += w; sx += w * x; sy += w * p.v; sxx += w * x * x; sxy += w * x * p.v; }
    const slope = (sw * sxy - sx * sy) / (sw * sxx - sx * sx || 1);
    const mean = sy / sw;
    // how far the slope can be off: the days' scatter around the line (weights scaled to average 1)
    const k = points.length;
    const xm = sx / sw;
    let rss = 0; let sxxc = 0;
    for (const p of points) {
      const w = (p.n * k) / sw; const x = (p.t - points[0].t) / DAY;
      const fit = sy / sw + slope * (x - xm);
      rss += w * (p.v - fit) ** 2; sxxc += w * (x - xm) ** 2;
    }
    const se = k > 2 && sxxc > 0 ? Math.sqrt(rss / (k - 2) / sxxc) : Infinity;
    return { points, perWeek: (slope * 7) / mean, se: (se * 7) / mean, n: ratios.length, days: k };
  }

  // ---------- 2. sellers who changed their price ----------
  function sellers(records, now, days) {
    const from = now - days * DAY;
    let down = 0; let up = 0; const changes = [];
    const byModel = new Map();
    for (const a of records) {
      const h = a.priceHistory || [];
      if (h.length < 2 || !a.post) continue;
      const last = h[h.length - 1];
      if (last.t < from) continue;
      // the price before this period against the newest one
      const before = [...h].reverse().find((x) => x.t < from) || h[0];
      if (!(before.price > 0) || !(last.price > 0) || before.price === last.price) continue;
      const c = (last.price - before.price) / before.price;
      if (Math.abs(c) > 0.4) continue; // a typo, not a price change
      if (c < 0) down++; else up++;
      changes.push(c);
      const m = P.modelOf(a.post);
      const s = byModel.get(m.key) || { down: 0, up: 0 };
      if (c < 0) s.down++; else s.up++;
      byModel.set(m.key, s);
    }
    return { down, up, median: changes.length ? median(changes) : null, byModel };
  }

  // ---------- 3. new cars ----------
  function newCars(history, now, days) {
    const dayKeys = Object.keys(history || {}).sort();
    const from = localDay(now - days * DAY);
    const inside = dayKeys.filter((d) => d >= from);
    if (inside.length < 2) return { first: inside[0] || null, last: inside[0] || null, change: null, byModel: new Map() };
    const a = history[inside[0]]; const b = history[inside[inside.length - 1]];
    const byModel = new Map();
    const cs = [];
    for (const k of Object.keys(b)) {
      if (!(a[k] > 0)) continue;
      const c = (b[k] - a[k]) / a[k];
      if (Math.abs(c) > 0.5) continue;
      byModel.set(k, c);
      cs.push(c);
    }
    return { first: inside[0], last: inside[inside.length - 1], change: cs.length ? median(cs) : null, models: cs.length, byModel };
  }

  // a rise or fall only when it stands out of the days' scatter (twice its error); otherwise
  // «steady» when small, «unclear» when the line is steep but the days jump about
  const dirOf = (perWeek, se = 0) => {
    if (perWeek == null) return 'unknown';
    if (Math.abs(perWeek) <= STEADY) return 'steady';
    if (Math.abs(perWeek) < 2 * se) return 'unclear';
    return perWeek > 0 ? 'up' : 'down';
  };
  const sureOf = (days, n) => (days >= 21 && n >= 300 ? 'high' : days >= 10 && n >= 120 ? 'mid' : 'low');

  /**
   * The report. records: [{ post, firstSeenAt, priceHistory }]; newHistory: { day: newCarDay() }.
   * { days, overall: { dir, perWeek, sure, points }, sellers, newCars, models: [...], summary: [lines] }
   */
  function marketReport(records, { now = Date.now(), days = 30, newHistory = null } = {}) {
    const used = usedTrend(records, now, days);
    const all = trendOf(used.ratios);
    const sel = sellers(records, now, days);
    const nc = newCars(newHistory, now, days);
    // per model: its own line (same ratios, its ads only)
    const byModel = new Map();
    for (const r of used.ratios) { if (!byModel.has(r.model)) byModel.set(r.model, { key: r.model, label: r.label, ratios: [] }); byModel.get(r.model).ratios.push(r); }
    const models = [...byModel.values()].map((m) => {
      const t = trendOf(m.ratios);
      const s = sel.byModel.get(m.key) || { down: 0, up: 0 };
      return {
        key: m.key, label: m.label, n: m.ratios.length, perWeek: t.perWeek, se: t.se, dir: dirOf(t.perWeek, t.se), sure: sureOf(t.days, t.n * 2.5),
        points: t.points, down: s.down, up: s.up, newChange: nc.byModel.has(m.key) ? nc.byModel.get(m.key) : null,
      };
    }).filter((m) => m.n >= 12).sort((a, b) => b.n - a.n);
    const overall = { dir: dirOf(all.perWeek, all.se), perWeek: all.perWeek, se: all.se, sure: sureOf(all.days, all.n), points: all.points, n: all.n, days: all.days, groups: used.groups };

    // a few plain sentences
    const pc = (x) => `${Math.abs(Math.round(x * 1000) / 10).toLocaleString('fa-IR')}٪`;
    const fa = (n) => Number(n).toLocaleString('fa-IR');
    const faDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('fa-IR', { day: 'numeric', month: 'long' });
    const summary = [];
    if (overall.dir === 'unknown') summary.push('هنوز آگهی تازهٔ کافی برای دیدن جهت بازار نیست.');
    else if (overall.dir === 'unclear') summary.push(`قیمت‌ها این روزها بالا و پایین می‌روند و جهت روشنی ندارند (از روی ${fa(overall.n)} آگهی تازه).`);
    else summary.push(`قیمت ماشین‌های کارکرده ${overall.dir === 'up' ? `رو به بالاست، حدود ${pc(overall.perWeek)} در هفته` : overall.dir === 'down' ? `رو به پایین است، حدود ${pc(overall.perWeek)} در هفته` : 'تقریباً ثابت است'} (از روی ${fa(overall.n)} آگهی تازه در ${fa(overall.days)} روز).`);
    if (sel.down + sel.up) {
      summary.push(`${fa(sel.down)} فروشنده قیمتشان را کم کرده‌اند و ${fa(sel.up)} نفر زیاد${sel.median != null ? `؛ تغییر معمول ${sel.median < 0 ? 'کاهش' : 'افزایش'} ${pc(sel.median)}` : ''}${sel.down > sel.up * 2 ? ' — فروشنده‌ها برای فروش عجله دارند.' : sel.up > sel.down * 2 ? ' — فروشنده‌ها قیمت بالا می‌برند.' : '.'}`);
    }
    if (nc.change != null) summary.push(`قیمت بازار ماشین‌های صفر (باما) از ${faDay(nc.first)} تا ${faDay(nc.last)} ${Math.abs(nc.change) < 0.005 ? 'تقریباً ثابت مانده' : `${nc.change > 0 ? 'بالا رفته' : 'پایین آمده'}، حدود ${pc(nc.change)}`}.`);
    const movers = models.filter((m) => m.dir === 'up' || m.dir === 'down').slice(0, 3);
    if (movers.length) summary.push(`بیشترین حرکت: ${movers.map((m) => `${m.label} ${m.dir === 'up' ? '↑' : '↓'} ${pc(m.perWeek)} در هفته`).join('، ')}.`);
    if (overall.sure === 'low') summary.push('اطمینان کم است: داده‌ها هنوز کم‌اند و با گذشت روزها دقیق‌تر می‌شود.');
    return { days, now, overall, sellers: { down: sel.down, up: sel.up, median: sel.median }, newCars: { first: nc.first, last: nc.last, change: nc.change, models: nc.models || 0 }, models, summary };
  }

  return { marketReport, newCarDay, STEADY };
}));
