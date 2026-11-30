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
  const matches = M.matchesPayload(leads, posts, deals, { now, life });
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

module.exports = { leadMatchTick, startLeadMatching, EVERY };
