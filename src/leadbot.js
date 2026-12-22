/*
 * The bot's part in «پیگیری لید»: it only reads the leads (from the host, the one home of the
 * leads) and sends back, in a separate field, the ads that fit each open buyer (src/leadmatch.js).
 * The host makes a buyer «فوری» when a new good ad fits ("۲ آگهی تازه جور شد"). The bot never
 * writes a lead itself.
 */
'use strict';

const D = require('./deals');
const CRM = require('./crm');
const M = require('./leadmatch');
const B = require('./budget');

const MIN_BUDGET = 1.3e9;        // no auto-search for a budget under 1.3 billion toman (was 2 billion until Dec 2026)
const AUTO_PER_DAY = 10;         // lead auto-searches a day
const SAME_SEARCH_MS = 12 * 3600000;
const AUTO_SITES = ['divar', 'bama', 'hamrah'];

/** Cash buyers first, then trades, then the other buyers (the order kept inside each group). */
const leadRank = (l) => (l.want && l.want.cash ? 0 : l.type === 'trade' ? 1 : 2);

/**
 * The searches an open lead with no ad (or a budget too short) needs: one per wanted model, or one by
 * budget when it has no model. Never for a top budget under 1.3B. Returns [{ id, label, yearMin, yearMax, lo, hi }].
 */
function autoSearchesFor(leads) {
  const out = [];
  const seen = new Set();
  for (const l of leads.slice().sort((a, b) => leadRank(a) - leadRank(b))) {
    const w = l.want || {};
    if (!(Number(w.priceMax) >= MIN_BUDGET)) continue;
    const band = M.priceBand(w);
    const models = (w.models || []).filter((m) => m && m.label);
    for (const m of models.length ? models : [null]) {
      const x = { label: m ? m.label.replace(/\s*\(.*\)$/, '') : '', yearMin: w.yearMin || null, yearMax: w.yearMax || null, lo: Math.round(band.lo), hi: Math.round(band.hi) };
      const k = [x.label, x.yearMin, x.yearMax, x.lo, x.hi].join('|');
      if (seen.has(k)) continue; // leads that share a model (and years, band) share one search
      seen.add(k);
      out.push(x);
    }
  }
  return out;
}

const CAR_MODELS = require('./car-models');
const faToEn = (s) => String(s).replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
const nameKey = (s) => faToEn(s).replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim().toLowerCase();
const CAR_KEYS = CAR_MODELS.map((m) => [nameKey(m), m]);

/**
 * A bare model («206») as the catalog names it with its brand («پژو 206»): Bama and Hamrah find a model by brand + model.
 * A name that already is a catalog name is kept; an unknown or an unclear one is returned as it came.
 */
function fullModelName(label) {
  const k = nameKey(label || '');
  if (!k) return label;
  if (CAR_KEYS.some(([key]) => key === k)) return label;
  const hit = CAR_KEYS.filter(([key]) => key.endsWith(` ${k}`)).sort((a, b) => a[0].length - b[0].length);
  return hit.length && (hit.length === 1 || hit[0][0].length < hit[1][0].length) ? hit[0][1] : label;
}

/** The criteria of one search on one site, or null when that site cannot take it (Bama and Hamrah need a model). */
function autoCriteria(x, site) {
  const base = { city: 'tehran', yearMin: x.yearMin, yearMax: x.yearMax, priceMin: x.lo, priceMax: x.hi, maxAgeDays: 10, maxAds: 40 };
  if (site === 'divar') {
    const searchUrl = x.label ? B.divarModelUrl(x.label, { city: 'tehran', yearMin: x.yearMin, yearMax: x.yearMax, priceMin: x.lo, priceMax: x.hi }) : '';
    return { ...base, source: 'divar', query: x.label, searchUrl: searchUrl || undefined };
  }
  if (!x.label) return null;
  return { ...base, source: site, query: fullModelName(x.label) };
}

/** Queue the searches (ahead of the daily auto ones), at most 10 a day, none twice in 12 hours or while queued/running. */
function queueAutoSearches(cloud, leads, now, log) {
  if (!cloud || typeof cloud.enqueue !== 'function' || !cloud.scanner) return 0;
  const { searchKey } = require('./scanner');
  const { cleanCriteria } = require('./server');
  const day = new Date(now).toLocaleDateString('en-CA');
  const st = cloud.st && cloud.st.leadAuto && cloud.st.leadAuto.day === day ? cloud.st.leadAuto : { day, n: 0, ran: {} };
  const ran = {};
  for (const [k, t] of Object.entries(st.ran || {})) if (now - t < SAME_SEARCH_MS) ran[k] = t;
  st.ran = ran;
  const busy = new Set();
  for (const c of (cloud.pending || []).concat((cloud.scanner.runs || []).map((r) => r.criteria))) { try { busy.add(searchKey(c)); } catch (_) { /* skip */ } }
  const list = [];
  for (const x of autoSearchesFor(leads)) {
    if (st.n >= AUTO_PER_DAY) break;
    const mine = [];
    for (const site of AUTO_SITES) {
      const c0 = autoCriteria(x, site);
      if (!c0) continue;
      const c = cleanCriteria(c0);
      const key = [x.label, x.yearMin, x.yearMax, x.lo, x.hi, c.city, site].join('|');
      if (ran[key] || busy.has(searchKey(c))) continue;
      mine.push({ ...c, lead: true });
      ran[key] = now;
    }
    if (!mine.length) continue;
    st.n++;
    list.push(...mine);
  }
  if (!list.length) return 0;
  cloud.saveState({ leadAuto: st });
  cloud.enqueue(list);
  log(`lead auto-search: ${list.length} queued`);
  return list.length;
}

const EVERY = 10 * 60 * 1000;

/**
 * One round: read what is needed to match the open buyers (GET /api/leads/match-feed: id, type and the
 * wanted car — never a name, phone or Instagram; nothing is kept on disk), match them with the ads
 * read so far, send the matches.
 */
async function leadMatchTick({ cloud, store, now = Date.now(), log = () => {} }) {
  if (!cloud || !cloud.enabled) return { skipped: 'no-cloud' };
  let got;
  try { got = await cloud.leadCall('GET', 'leads/match-feed'); } catch (e) { return { skipped: 'offline' }; }
  if (got.status !== 200 || !Array.isArray(got.json.leads)) { log(`lead feed: ${got.status}`); return { error: got.status }; }
  // the Chinese makes of «تنظیمات ← پیگیری لید» (null: the default list)
  M.setChineseMakes(got.json.chinese || null);
  const leads = got.json.leads.filter((l) => l && l.want && l.type !== 'seller' && l.type !== 'partner');
  if (!leads.length) return { sent: 0 };
  const posts = Object.values(store.db.ads).filter((r) => r.post).map((r) => D.marketPost(r, CRM.ACTIVE_STAGES));
  const bp = store.db.searches.__bama_prices;
  const life = store.life();
  const deals = D.computeDeals(posts, { now, life, newPrices: bp && bp.criteria && bp.criteria.bamaPrices ? bp.criteria.bamaPrices.items : null });
  const need = [];
  const matches = M.matchesPayload(leads, posts, deals, { now, life, onMatch: (l, m) => { if (m.noActive || m.insufficient) need.push(l); } });
  // the auto-search is only for paid buyers in a working stage (the others see a short list of personal ads)
  try { queueAutoSearches(cloud, need.filter((l) => M.fullAccess(l)), now, log); } catch (e) { log(`lead auto-search: ${e.message}`); }
  const r = await cloud.leadCall('POST', 'leads/matches', { at: now, matches });
  if (r.status !== 200) { log(`lead matches: ${r.status} ${(r.json && r.json.error) || ''}`); return { error: r.status }; }
  return { sent: Object.keys(matches).length, urgent: r.json.urgent || 0 };
}

/** Every 10 minutes (the first a minute after start), while the online panel is set up. */
function startLeadMatching({ cloud, store, log = () => {} }) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await leadMatchTick({ cloud, store, log }); } catch (e) { log(`lead matches: ${e.message}`); } finally { running = false; }
  };
  const first = setTimeout(run, 60000);
  const timer = setInterval(run, EVERY);
  if (first.unref) first.unref();
  if (timer.unref) timer.unref();
  return { run, stop: () => { clearTimeout(first); clearInterval(timer); } };
}

module.exports = { fullModelName, autoCriteria, autoSearchesFor, queueAutoSearches, leadMatchTick, startLeadMatching, EVERY };
