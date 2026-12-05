/*
 * «تکمیل آمار این مدل»: a search that gathers more ads of one model, trim and year, so the price
 * verdict (src/deals.js: 5 ads of the same model, trim and year) can be given.
 *
 * The panel (laptop or online) sends { fill: { modelKey, label, trim, trimKey, year } } through the
 * ordinary queue; the bot turns it into a saved search (this file), marked with `criteria.fill`,
 * and runs it with its fixed rules (slow pace, no captcha bypass, no contact button, the site's daily cap).
 *
 * Rules kept here (pure, tested in tests/fill.test.js):
 *  - one search per model + trim + year; an equal search that already exists is not made twice
 *  - it only jumps ahead of the ordinary queue while the site's daily cap has room
 *  - it stops by itself when 5 comparable same-year ads are there, or when a whole round found
 *    nothing new («آگهی هم‌سال کافی در بازار نیست»); after that it is not run again for 7 days
 *    unless asked by hand (`force`)
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const P = require('./parser');
const D = require('./deals');

const NEED = 5; // same-year ads for a verdict (deals.DEAL_PEERS)
const REST_DAYS = 7;
const DAY = 864e5;

/** What the panel may send: { modelKey, label, trim, trimKey, year } or null. */
function cleanFill(f) {
  if (!f || typeof f !== 'object') return null;
  const year = Math.round(Number(f.year));
  const modelKey = String(f.modelKey || '').slice(0, 120);
  const label = String(f.label || '').slice(0, 100);
  if (!modelKey || !label || !(year > 1300 && year < 2100)) return null;
  return { modelKey, label, trim: String(f.trim || '').slice(0, 100), trimKey: String(f.trimKey || '').slice(0, 160), year };
}

/** The group of an ad: the same key deals.js groups by (Persian and Western years are one year). */
const fillKey = (f) => `${f.modelKey}|${f.trimKey || ''}|${P.shamsiYear(f.year)}`;

let CATALOG = null;
function catalog() {
  if (!CATALOG) { try { CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'divar-cars.json'), 'utf8')); } catch (_) { CATALOG = { brands: [] }; } }
  return CATALOG;
}

/** Divar's own path for a model, and for its trim when the catalog has that trim: «hyundai/elantra/1500cc». '' if none. */
function divarPath(label, trim) {
  const k = P.normalizeText(label || '');
  const t = P.normalizeText(trim || '');
  for (const b of catalog().brands || []) {
    for (const m of b.models || []) {
      if (P.normalizeText(m.fa) !== k) continue;
      if (t) {
        const hit = (m.trims || []).filter((x) => { const fa = P.normalizeText(x.fa); return fa === `${k} ${t}` || fa.endsWith(` ${t}`); });
        if (hit.length === 1) return hit[0].path;
      }
      return m.path;
    }
  }
  return '';
}

/** Divar's address for it: the whole country (a market has no city), that model (and trim), that exact year. */
function divarUrl(pathStr, year) {
  const q = new URLSearchParams({ 'production-year': `${year}-${year}` });
  return `https://divar.ir/s/iran/car/${pathStr.split('/').map(encodeURIComponent).join('/')}?${q}`;
}

/** The saved search behind the button, as search criteria. */
function criteriaOf(fill, base = {}) {
  const p = divarPath(fill.label, fill.trim);
  return {
    ...base,
    source: 'divar',
    query: `${fill.label}${fill.trim ? ` ${fill.trim}` : ''}`.trim(),
    searchUrl: p ? divarUrl(p, fill.year) : undefined,
    yearMin: fill.year,
    yearMax: fill.year,
    city: 'iran',
    maxAds: 80,
    maxAgeDays: 10, // same as the 10-day «قدیمی» rule
    speed: 'slow', // slow and human, like everything the bot does
    fill,
  };
}

/** Keys an equal search may have: Divar's address, or the model's text with the same year. */
function equalKeys(criteria, keyOf) {
  const out = new Set([keyOf(criteria)]);
  const c = criteria;
  // the same model and year searched by hand as text: with the trim or with the model only, in either city
  for (const query of [c.query, c.fill && c.fill.label]) {
    if (!query) continue;
    for (const city of ['iran', 'tehran']) out.add(keyOf({ city, query, yearMin: c.yearMin, yearMax: c.yearMax }));
  }
  return out;
}

/** How many ads of this group the data holds: { n, enough } (the panel's own guide, live ads only). */
function count(posts, fill, { now = Date.now(), life = null } = {}) {
  const key = fillKey(fill);
  const g = D.priceGuide(posts, { now, life }).find((x) => x.key === key);
  if (!g) return { n: 0, enough: false };
  return { n: g.enough ? g.n : g.total, enough: !!g.enough && g.n >= NEED };
}

/** The result a finished fill run leaves on its search: { at, reason: 'enough' | 'none' | 'some', n }. */
function outcome({ enough, n, newAds, now = Date.now() }) {
  return { at: now, reason: enough ? 'enough' : newAds > 0 ? 'some' : 'none', n };
}

/** Resting: a round that found nothing new keeps the search from running again for 7 days (unless forced). */
const resting = (st, now = Date.now()) => !!(st && st.reason === 'none' && now - (st.at || 0) < REST_DAYS * DAY);

module.exports = { NEED, REST_DAYS, cleanFill, fillKey, divarPath, divarUrl, criteriaOf, equalKeys, count, outcome, resting };
