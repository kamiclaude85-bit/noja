/*
 * Which cars the daily story shows (tools/make-story.js draws them). Pure code: no files except the
 * catalog (the maker under a name) and the photo list passed in, so it can be tested.
 *
 * The numbers are the panel's own: posts come from deals.marketPost, and priceGuide takes only the
 * live ads (active and old, never archived) and the same usual price the panel shows.
 *
 * A day's five cars: 3 of the POOL (the 12 most advertised, in turn) and 2 «تازه‌ها» (models whose
 * ads of the last 30 days are more than the 30 days before, or that buyers ask for in the leads).
 * A model with 5–7 ads may come as «تقریبی» (at most one a day). Nothing repeats two days in a row.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const P = require('./parser');
const D = require('./deals');

const ROOT = path.join(__dirname, '..');
const DAY = 864e5;
const POOL = 12;
const PER_DAY = 5;
const FIXED = 3; // of the pool; the rest are «تازه‌ها»
const SURE_ADS = 8; // this many ads of a model, trim and year: its usual price is sure
const MIN_ADS = 5; // fewer: no frame; between: a frame marked «تقریبی»
const STALE_DAYS = 2; // data older than this is not used

// The maker under the name. Divar's catalog files Iran Khodro and Saipa cars under the model
// («دنا», «شاهین»), so these two go by the model's first word; others by the catalog's brand.
const IKCO = /^(دنا|پژو|سمند|رانا|سورن|تارا|ری|هایما)$/;
const SAIPA = /^(شاهین|ساینا|کوییک|سایپا|پراید|تیبا|اطلس|سهند|زامیاد)$/;
let CATALOG = null;
function makerOf(modelKey) {
  const first = modelKey.split(' ')[0];
  if (IKCO.test(first)) return 'ایران‌خودرو';
  if (SAIPA.test(first)) return first === 'زامیاد' ? 'زامیاد' : 'سایپا';
  if (!CATALOG) { try { CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'divar-cars.json'), 'utf8')); } catch (_) { CATALOG = { brands: [] }; } }
  for (const b of CATALOG.brands || []) {
    for (const m of b.models || []) {
      const k = P.normalizeText(m.fa);
      if (k === modelKey || modelKey.startsWith(`${k} `) || k.startsWith(`${modelKey} `)) return P.normalizeText(b.fa) === first ? '' : b.fa;
    }
  }
  return '';
}

/** A short name for the frame: the model and its trim, without the engine size and filler words. */
function frameName(label, trim) {
  const words = String(trim || '').split(/\s+/).filter((w) => w && !/^\d+(\.\d+)?$|^لیتر$|^بنزینی$/.test(w));
  let name = label;
  for (const w of words) { if (`${name} ${w}`.length > 30) break; name += ` ${w}`; }
  return name;
}

const familyOf = (modelKey) => String(modelKey).split(' ').slice(0, 2).join(' ');

/** When the data was last fresh: the newest time any ad was seen or read. */
function dataAt(posts) {
  let t = 0;
  for (const p of posts) t = Math.max(t, Number(p.lastSeenAt) || 0, Number(p.lastReadAt) || 0, Number(p.firstSeenAt) || 0);
  return t || null;
}
const isStale = (at, now = Date.now()) => !at || now - at > STALE_DAYS * DAY;

/** Ads that first appeared in the last 30 days and in the 30 days before, by model family. */
function trendOf(posts, now) {
  const by = new Map();
  for (const p of posts) {
    const t = Number(p.firstSeenAt) || 0;
    if (!t) continue;
    const age = now - t;
    if (age < 0 || age > 60 * DAY) continue;
    const f = familyOf(P.modelOf(p).key);
    const e = by.get(f) || { recent: 0, before: 0 };
    if (age <= 30 * DAY) e.recent++; else e.before++;
    by.set(f, e);
  }
  return by;
}

/** How many buyers ask for a model: demand = [{ label, keys, n }] (the leads' own, no names). */
function demandOf(modelKey, demand) {
  let n = 0;
  for (const d of demand || []) {
    const ks = [d.label, ...(d.keys || [])].map((x) => P.normalizeText(String(x || ''))).filter(Boolean);
    if (ks.some((k) => k === modelKey || modelKey.startsWith(`${k} `) || k.startsWith(`${modelKey} `))) n += d.n || 1;
  }
  return n;
}

/**
 * Every car the story may show: one per model family — its most advertised trim and year with
 * MIN_ADS+ live ads — with today's new price when Bama has it. A car no longer made (no new price)
 * is compared with another model year of the same trim (`other`), so every frame has its two bars.
 */
function candidates({ posts, newItems = [], now = Date.now(), life = null, demand = [] }) {
  const byToken = new Map(posts.map((p) => [p.token, p]));
  const guide = D.priceGuide(posts, { now, life });
  const trend = trendOf(posts, now);
  const best = new Map();
  for (const g of guide) {
    if (!g.enough || g.n < MIN_ADS) continue;
    const ref = byToken.get(g.tokens[0]);
    if (!ref) continue;
    let nc = D.newCarFor(ref, newItems);
    if (nc && !(g.market < nc.max)) nc = null;
    const family = familyOf(g.modelKey);
    const old = best.get(family);
    if (old && old.n >= g.n) continue;
    const m = P.modelOf(ref);
    const year = P.shamsiYear(g.year) || g.year;
    let other = null;
    if (!nc) {
      const trimOf = g.key.split('|').slice(0, -1).join('|');
      for (const o of guide) {
        if (o === g || !o.enough || o.key.split('|').slice(0, -1).join('|') !== trimOf) continue;
        const oy = P.shamsiYear(o.year) || o.year;
        if (oy === year) continue;
        if (!other || Math.abs(oy - year) < Math.abs(other.year - year) || (Math.abs(oy - year) === Math.abs(other.year - year) && o.n > other.n)) other = { year: oy, used: o.market, n: o.n };
      }
    }
    const tr = trend.get(family) || { recent: 0, before: 0 };
    best.set(family, {
      family, modelKey: g.modelKey, label: m.label, name: frameName(m.label, m.trim), maker: makerOf(g.modelKey), brand: ref.brand, gearbox: ref.gearbox, year,
      used: g.market, n: g.n, buyGood: g.buyGood, medKm: g.medKm, other,
      approx: g.n < SURE_ADS, recent: tr.recent, before: tr.before, asked: demandOf(g.modelKey, demand),
      ...(nc ? { fresh: nc.max, freshYear: nc.year, off: Math.round((1 - g.market / nc.max) * 100) } : {}),
    });
  }
  return Array.from(best.values());
}

/**
 * Today's cars from the candidates (`photoFor(modelKey)` says which have a photo). Returns
 * { cars, noPhoto }: each car has kind 'fixed' | 'fresh' and `approx`; `noPhoto` lists the sure
 * candidates that still have no photo in media/cars (most advertised first).
 * `prev`: the families shown the day before (never again the next day).
 */
function pickCars(all, { now = new Date(), photoFor = () => null, prev = [] } = {}) {
  const skip = new Set(prev);
  for (const c of all) { c.photo = photoFor(c.modelKey); c.hasPhoto = !!c.photo; }
  const sure = all.filter((c) => !c.approx).sort((a, b) => b.n - a.n);
  const pool = sure.slice(0, POOL);
  const noPhoto = sure.filter((c) => !c.hasPhoto).map((c) => ({ name: c.name, label: c.label, file: `${c.label}.jpg`, n: c.n }));
  const chosen = [];
  const used = new Set();
  const take = (c, kind) => { chosen.push({ ...c, kind }); used.add(c.family); };
  // three of the pool, taking turns; today's turn starts where yesterday's ended
  if (pool.length) {
    const dayNo = Math.floor((now.getTime() - now.getTimezoneOffset() * 60000) / 864e5);
    const start = (dayNo * FIXED) % pool.length;
    for (let i = 0; i < pool.length && chosen.length < FIXED; i++) {
      const c = pool[(start + i) % pool.length];
      if (!skip.has(c.family) && !used.has(c.family)) take(c, 'fixed');
    }
  }
  // two «تازه‌ها»: more ads this month than the month before, or asked for by buyers
  const score = (c) => c.asked * 10 + Math.max(0, c.recent - c.before);
  const fresh = all.filter((c) => !used.has(c.family) && !skip.has(c.family) && (c.asked > 0 || c.recent > c.before))
    .sort((a, b) => score(b) - score(a) || b.n - a.n);
  let approx = 0;
  for (const c of fresh) {
    if (chosen.length >= PER_DAY) break;
    if (used.has(c.family)) continue;
    if (c.approx && approx >= 1) continue; // one approximate frame a day at most
    if (c.approx) approx++;
    take(c, 'fresh');
  }
  // not enough «تازه‌ها»: the rest from the pool
  for (const c of pool) {
    if (chosen.length >= PER_DAY) break;
    if (!used.has(c.family) && !skip.has(c.family)) take(c, 'fixed');
  }
  return { cars: chosen, noPhoto };
}

module.exports = { candidates, pickCars, dataAt, isStale, makerOf, frameName, familyOf, STALE_DAYS, MIN_ADS, SURE_ADS, POOL, PER_DAY, FIXED };
