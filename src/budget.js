/*
 * «خرید با بودجه» on the PC: after the price-range search finishes, find the cars it turned
 * up that have too few same-model, same-year ads to judge their price, and line up a search
 * for each of those models (slowly, one after another, within the daily cap).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const D = require('./deals');
const P = require('./parser');

const MAX_FOLLOW_UPS = 6;

let CARS = null;
/** Divar's own value for a model, from its catalog (public/divar-cars.json): «پژو 206» → «peugeot/206». '' if none. */
function divarPathOf(label) {
  if (!CARS) {
    CARS = new Map();
    try {
      const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'divar-cars.json'), 'utf8'));
      for (const b of j.brands || []) for (const m of b.models || []) { const k = P.normalizeText(m.fa); if (!CARS.has(k)) CARS.set(k, m.path); }
    } catch (_) { /* no catalog: the model name is searched as text */ }
  }
  return CARS.get(P.normalizeText(label || '')) || '';
}

/** The search address Divar takes for a model (exact, from the catalog), or '' when the catalog has no such model. */
function divarModelUrl(label, { city = 'tehran', yearMin, yearMax, priceMin, priceMax } = {}) {
  const p = divarPathOf(label);
  if (!p) return '';
  const q = new URLSearchParams();
  if (yearMin || yearMax) q.set('production-year', `${yearMin || ''}-${yearMax || ''}`);
  if (priceMin || priceMax) q.set('price', `${priceMin || ''}-${priceMax || ''}`);
  const qs = q.toString();
  return `https://divar.ir/s/${encodeURIComponent(city || 'tehran')}/car/${p.split('/').map(encodeURIComponent).join('/')}${qs ? `?${qs}` : ''}`;
}

/** Searches to queue after a budget run (criteria objects), biggest gaps first. */
function followUpSearches(store, run) {
  const c = run.criteria || {};
  const b = c.budget;
  if (!b || !(b.max > 0)) return [];
  const periodMs = Number(c.maxAgeDays) > 0 ? Number(c.maxAgeDays) * 86400000 : null;
  const posts = Object.values(store.db.ads)
    .filter((r) => r.post && (!periodMs || !r.post.publishedAt || Date.now() - r.post.publishedAt <= periodMs))
    .map((r) => require('./deals').marketPost(r, require('./crm').ACTIVE_STAGES));

  const { missing } = D.budgetPicks(posts, null, { min: b.min, max: b.max, personalOnly: b.personalOnly });
  const out = [];
  for (const m of missing) {
    if (!m.year || !m.label || m.label === 'نامشخص') continue;
    // Divar's year filter is in Persian years; foreign cars are listed by Western year.
    const years = [m.year, m.year]; // Divar filters exactly the year given, Shamsi or Gregorian: no conversion
    out.push({
      query: m.label, searchUrl: divarModelUrl(m.label, { city: c.city, yearMin: years[0], yearMax: years[1] }) || undefined, yearMin: years[0], yearMax: years[1], city: c.city, maxAds: 40,
      maxAgeDays: c.maxAgeDays, speed: c.speed, dailyLimit: c.dailyLimit, batch: c.batch,
    });
    if (out.length >= MAX_FOLLOW_UPS) break;
  }
  return out;
}

module.exports = { followUpSearches, divarPathOf, divarModelUrl, MAX_FOLLOW_UPS };
