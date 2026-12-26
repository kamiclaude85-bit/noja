/*
 * The weekly refresh of Divar's car catalog (catalog.js) by the bot, so new models and trims show up
 * without a new version. The good copy is never replaced by an empty or much smaller one
 * (catalog.acceptable); the new one is kept in the data folder, served by the PC panel and sent to
 * the online panel. A failed try is made again the next day.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const C = require('./catalog');

const DAY = 86400000;
const EVERY = 7 * DAY;
const PHOTO_PAGES = 60; // at most this many search pages a week for new photos

const readState = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return {}; } };

/** The newer of the catalog the program carries and the one refreshed in the data folder. */
function currentFile(root, dataDir) {
  const own = path.join(dataDir, 'divar-cars.json');
  const shipped = path.join(root, 'public', 'divar-cars.json');
  const a = C.readCatalog(own);
  const b = C.readCatalog(shipped);
  return a && (!b || (a.builtAt || 0) > (b.builtAt || 0)) ? own : shipped;
}

/** Is it time: a week after the last good one, a day after a failed try. */
const due = (state, now) => now - (state.doneAt || 0) >= EVERY && now - (state.triedAt || 0) >= DAY;

async function refreshOnce({ context, root, dataDir, cloud = null, log = () => {} }) {
  const old = C.readCatalog(currentFile(root, dataDir));
  const page = await context.newPage();
  try {
    const data = await C.fetchTree(page);
    if (!C.acceptable(data, old)) throw new Error('فهرست تازهٔ خودروها خالی یا خیلی کوچک‌تر بود؛ همان فهرست قبلی ماند');
    C.carryOver(data.brands, old);
    // photos the other copy has (added by hand to the program's own, or found here earlier) stay too
    for (const file of [path.join(root, 'public', 'divar-cars.json'), path.join(dataDir, 'divar-cars.json')]) C.carryOver(data.brands, C.readCatalog(file));
    data.trims = C.trimsByModel(data.brands);
    data.imgTried = (old && old.imgTried) || {};
    await C.collectImages(page, data, { limit: PHOTO_PAGES, log });
    C.writeCatalog(path.join(dataDir, 'divar-cars.json'), data);
    // the online panel keeps its own copy; a failure here does not undo the one on this PC
    if (cloud && cloud.enabled) await cloud.uploadCatalog(data).catch((e) => log(e));
    return data;
  } finally {
    await page.close().catch(() => {});
  }
}

/** Looked at every hour; runs only while no search is running. Returns the timer. */
function startCatalogRefresh({ context, root, dataDir, cloud, isIdle = () => true, log = () => {}, now = () => Date.now() }) {
  const stateFile = path.join(dataDir, 'catalog-state.json');
  let busy = false;
  const tick = async () => {
    const state = readState(stateFile);
    if (busy || !due(state, now()) || !isIdle()) return;
    busy = true;
    try {
      state.triedAt = now();
      fs.writeFileSync(stateFile, JSON.stringify(state));
      await refreshOnce({ context, root, dataDir, cloud, log });
      state.doneAt = now();
      fs.writeFileSync(stateFile, JSON.stringify(state));
    } catch (e) { log(e); } finally { busy = false; }
  };
  const timer = setInterval(() => { tick().catch(log); }, 60 * 60 * 1000);
  timer.unref();
  setTimeout(() => { tick().catch(log); }, 20 * 60 * 1000).unref();
  return timer;
}

module.exports = { startCatalogRefresh, refreshOnce, currentFile, due };
