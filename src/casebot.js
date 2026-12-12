/*
 * The bot's part in «بخش مشتری» of an active case: read the open cases from the host (id and the wanted car only),
 * line up their searches by themselves (every 3 hours in working hours, equal searches fetched once for all the
 * cases that share them, a daily cap, the case that waited longest first), match the ads read so far with the same
 * matcher the panel uses (leadmatch.js matchCase) and send the tokens back. The host keeps the states and makes the alerts.
 */
'use strict';

const D = require('./deals');
const CRM = require('./crm');
const M = require('./leadmatch');
const { autoCriteria } = require('./leadbot');

const EVERY = 10 * 60 * 1000;
const GAP_MS = 3 * 3600000;       // a case is searched again after 3 hours
const HOURS = [8, 22];            // working hours (the PC clock is Tehran time)
const DAILY_CAP = 150;            // searches a day for all cases (separate from the 10 of the leads)
const SITES = ['divar', 'bama', 'hamrah'];

const workingNow = (now) => { const h = new Date(now).getHours(); return h >= HOURS[0] && h < HOURS[1]; };

/** The search a case needs: its model, years and price band; null when it has no model. */
function searchOf(want) {
  const w = want || {};
  const m = (w.models || []).find((x) => x && x.label);
  if (!m) return null;
  const band = M.priceBand(w);
  const yearMin = Math.max(Number(w.minYear) || 0, Number(w.yearMin) || 0) || null;
  return { label: m.label.replace(/\s*\(.*\)$/, ''), yearMin, yearMax: w.yearMax || null, lo: Math.round(band.lo), hi: Math.round(band.hi || 0) };
}

/**
 * Which searches to queue now. cases: [{ id, want, runNow }]; st: { day, n, last: {caseId: ms}, handled: {caseId: ms}, ran: {key: ms} }.
 * Equal searches (model, years, band, site) are one fetch for every case that holds them. The cases that waited longest go first;
 * when the cap is reached the rest wait (their `last` stays old, so they are first next time) and `skipped` says how many.
 */
function planCaseSearches(cases, st, now, busy = new Set(), cap = DAILY_CAP) {
  const out = [];
  const keyOf = (x, site) => [x.label, x.yearMin, x.yearMax, x.lo, x.hi, site].join('|');
  const due = cases.filter((c) => {
    const handedNow = (c.runNow || 0) > ((st.handled || {})[c.id] || 0);
    return handedNow || (workingNow(now) && now - ((st.last || {})[c.id] || 0) >= GAP_MS);
  }).sort((a, b) => ((st.last || {})[a.id] || 0) - ((st.last || {})[b.id] || 0));
  let skipped = 0;
  const done = new Set();
  const served = [];
  for (const c of due) {
    const x = searchOf(c.want);
    if (!x) { (st.last = st.last || {})[c.id] = now; continue; }
    const need = SITES.map((site) => ({ site, key: keyOf(x, site) })).filter((s) => !done.has(s.key) && !busy.has(s.key) && !((st.ran || {})[s.key] && now - st.ran[s.key] < GAP_MS && !(c.runNow > ((st.handled || {})[c.id] || 0))));
    const cost = need.filter((s) => autoCriteria(x, s.site)).length;
    if (st.n + cost > cap) { skipped++; continue; }
    for (const s of need) {
      const crit = autoCriteria(x, s.site);
      if (!crit) continue;
      done.add(s.key);
      st.n++;
      (st.ran = st.ran || {})[s.key] = now;
      out.push({ ...crit, lead: true, caseSearch: true });
    }
    served.push(c);
  }
  // every case whose searches were lined up (or already fresh through a shared one) counts as served
  for (const c of due) {
    if (served.includes(c) || (!skipped && !out.length)) { (st.last = st.last || {})[c.id] = now; (st.handled = st.handled || {})[c.id] = Math.max(c.runNow || 0, (st.handled || {})[c.id] || 0); }
  }
  return { list: out, skipped };
}

async function caseTick({ cloud, store, now = Date.now(), log = () => {} }) {
  if (!cloud || !cloud.enabled) return { skipped: 'no-cloud' };
  let got;
  try { got = await cloud.leadCall('GET', 'cases/match-feed'); } catch (e) { return { skipped: 'offline' }; }
  if (got.status !== 200 || !Array.isArray(got.json.cases)) { log(`case feed: ${got.status}`); return { error: got.status }; }
  const cases = got.json.cases.filter((c) => c && c.want);
  if (!cases.length) return { sent: 0 };
  // searches
  try {
    const day = new Date(now).toLocaleDateString('en-CA');
    const prev = cloud.st && cloud.st.caseAuto;
    const st = prev && prev.day === day ? prev : { day, n: 0, last: (prev && prev.last) || {}, handled: (prev && prev.handled) || {}, ran: {} };
    const { searchKey } = require('./scanner');
    const { cleanCriteria } = require('./server');
    const busy = new Set();
    for (const c of (cloud.pending || []).concat((cloud.scanner.runs || []).map((r) => r.criteria))) { try { busy.add(searchKey(c)); } catch (_) { /* skip */ } }
    const { list, skipped } = planCaseSearches(cases, st, now, new Set());
    const fresh = list.map((c) => cleanCriteria(c)).filter((c) => { try { return !busy.has(searchKey(c)); } catch (_) { return true; } });
    cloud.saveState({ caseAuto: st });
    if (fresh.length) { cloud.enqueue(fresh.map((c, i) => ({ ...c, lead: true, caseSearch: true }))); log(`case searches: ${fresh.length} queued, ${st.n}/${DAILY_CAP} today`); }
    if (skipped) log(`case searches: daily cap ${DAILY_CAP} reached, ${skipped} case(s) wait for the next round`);
  } catch (e) { log(`case searches: ${e.message}`); }
  // matches
  const posts = Object.values(store.db.ads).filter((r) => r.post).map((r) => D.marketPost(r, CRM.ACTIVE_STAGES));
  const bp = store.db.searches.__bama_prices;
  const life = store.life();
  const deals = D.computeDeals(posts, { now, life, newPrices: bp && bp.criteria && bp.criteria.bamaPrices ? bp.criteria.bamaPrices.items : null });
  const matches = {};
  for (const c of cases) {
    const r = M.matchCase(c.want, posts, deals, { now, life });
    if (!r) continue;
    matches[c.id] = { items: r.items.slice(0, 200).map((x) => ({ t: x.token, inB: x.inB })) };
  }
  const res = await cloud.leadCall('POST', 'cases/matches', { at: now, matches });
  if (res.status !== 200) { log(`case matches: ${res.status}`); return { error: res.status }; }
  return { sent: Object.keys(matches).length, alerts: res.json.alerts || 0 };
}

function startCaseBot({ cloud, store, log = () => {} }) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await caseTick({ cloud, store, log }); } catch (e) { log(`case bot: ${e.message}`); } finally { running = false; }
  };
  const first = setTimeout(run, 90000);
  const timer = setInterval(run, EVERY);
  if (first.unref) first.unref();
  if (timer.unref) timer.unref();
  return { run, stop: () => { clearTimeout(first); clearInterval(timer); } };
}

module.exports = { planCaseSearches, searchOf, caseTick, startCaseBot, DAILY_CAP, GAP_MS };
