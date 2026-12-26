/* Wires Chrome, the bot and the local control panel together. */
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { Store } = require('./store');
const { ScannerPool } = require('./pool');
const { createServer, cleanCriteria } = require('./server');
const { followUpSearches } = require('./budget');
const { Notifier } = require('./notify');
const { Cloud } = require('./cloud');
const { PriceHistory } = require('./history');
const { Story } = require('./story');
const { Updater } = require('./updater');
const { Health } = require('./health');
const { dueSearches, localDay, planPriceCheck, dailyCheckDue, trackPlan, verifyPlan, DEFAULT_HOUR } = require('./daily');
const D = require('./deals');
const CRM = require('./crm');
const { searchKey } = require('./scanner');

const ROOT = path.join(__dirname, '..');

/**
 * Open Google Chrome with Radyab's own profile. Logging in to Divar once in this
 * window is remembered for next time (the profile is kept in ./chrome-profile).
 */
async function launchChrome({ profileDir, executablePath }) {
  const { chromium } = require('playwright-core');
  fs.mkdirSync(profileDir, { recursive: true });
  // The window starts out of sight at a normal size (see window.js); a window out of sight is still
  // drawn and timed like a visible one (Chrome would otherwise slow it down).
  const base = {
    headless: false, viewport: null, locale: 'fa-IR',
    args: ['--window-position=-32000,-32000', '--window-size=1366,900', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  };
  const attempts = executablePath
    ? [{ executablePath }]
    : [{ channel: 'chrome' }, { channel: 'msedge' }];
  let lastErr;
  for (const extra of attempts) {
    try {
      return await chromium.launchPersistentContext(profileDir, { ...base, ...extra });
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    'گوگل کروم پیدا نشد. لطفاً Google Chrome را نصب کنید، یا مسیر آن را در متغیر NOJA_CHROME_PATH بگذارید.\n'
    + `(${lastErr && lastErr.message ? lastErr.message.split('\n')[0] : lastErr})`,
  );
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const tryPort = (p, left) => {
      server.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && left > 0) tryPort(p + 1, left - 1);
        else reject(err);
      });
      server.listen(p, '127.0.0.1', () => resolve(server.address().port));
    };
    tryPort(port, 10);
  });
}

/**
 * Start everything. `context` can be injected (tests); otherwise Chrome is launched.
 */
async function startApp(opts = {}) {
  const dataDir = opts.dataDir || path.join(ROOT, 'data');
  const context = opts.context || await launchChrome({
    profileDir: opts.profileDir || process.env.NOJA_PROFILE_DIR || path.join(ROOT, 'chrome-profile'),
    executablePath: opts.executablePath || process.env.NOJA_CHROME_PATH,
  });
  const baseLog = opts.log || ((e) => console.error(e));
  // errors go to the online panel's error log with the next sync (cleaned of anything private, src/errlog.js)
  const { ErrorQueue } = require('./errlog');
  const errq = new ErrorQueue(dataDir);
  const log = (e) => { baseLog(e); if (e instanceof Error) errq.add(e); };
  // a crash the watchdog restarts from: written down before the process ends, sent after the restart
  if (!opts.noCrashHook && !startApp.hooked) {
    startApp.hooked = true;
    process.on('uncaughtExceptionMonitor', (e) => { try { errq.add(e); } catch (_) { /* silent */ } });
  }
  const store = new Store(dataDir);
  // «پیگیری لید» is on the online panel only: no copy of a customer's name or phone stays on this PC
  // (once per data folder; an older version kept data/leads.json and leads in the backups)
  try {
    const mark = path.join(dataDir, 'no-lead-copies');
    if (fs.existsSync(path.join(dataDir, 'leads.json')) || !fs.existsSync(mark)) {
      const n = store.purgeLeadCopies();
      if (n) log(`removed ${n} old copies of the leads`);
      fs.writeFileSync(mark, `${new Date().toISOString()}\n`);
    }
  } catch (e) { log(e); }
  // A search that was still running when the bot was closed last time: mark it as stopped.
  for (const r of store.listRuns()) {
    if (['done', 'stopped', 'error'].includes(r.status)) continue;
    const run = store.loadRun(r.id);
    if (!run) continue;
    run.status = 'stopped';
    run.finishedAt = run.finishedAt || Date.now();
    run.waitUntil = null;
    run.activity = '';
    run.message = `ربات وسط کار بسته شد؛ ${Object.keys(run.posts || {}).length.toLocaleString('fa-IR')} آگهی خوانده و ذخیره شد. برای ادامه، «بررسی جدیدها» را بزنید.`;
    store.saveRunNow(run);
  }
  const notifier = new Notifier({ store, dataDir, log, apiBases: opts.notifyApiBases });
  let cloud = null;
  let health = null;
  const onFinish = (run, kind) => {
    if (!cloud) return;
    // «پایان» on a batch search («خرید با بودجه») stops the rest of the batch too.
    if (kind === 'stopped' && run.criteria && run.criteria.batch) cloud.dropBatch(run.criteria.batch);
    // A budget price-range search: line up the same-model searches it needs.
    if (kind === 'done' && run.criteria && run.criteria.budget) {
      try {
        const more = followUpSearches(store, run).map((c) => cleanCriteria(c));
        if (more.length) cloud.enqueue(more);
      } catch (e) { log(e); }
    }
    setTimeout(() => cloud.startPending(), 3000); // next search in line
  };
  // One bot for Divar and one for Bama, side by side (see pool.js).
  const scanner = new ScannerPool({ context, store, log, onEvent: (run, kind) => {
    if (cloud) cloud.syncSoon();
    if (['done', 'stopped', 'error'].includes(kind)) { onFinish(run, kind); if (health) health.runEnded(run, kind); }
    return notifier.runEvent(run, kind);
  } });
  // Online panel (optional): set up from «پنل آنلاین» in the PC panel.
  cloud = new Cloud({ store, scanner, context, dataDir, log, fetchImpl: opts.fetchImpl });
  cloud.errq = errq;
  Object.defineProperty(notifier, 'forward', { get: () => (cloud.enabled ? (m) => cloud.forward(m) : null) });
  cloud.start();
  if (cloud.enabled) cloud.sync().catch(() => {});
  // «پیگیری لید»: the ads that fit each open buyer go to the host every 10 minutes (leadbot.js)
  if (!opts.noLeadMatching) require("./leadbot").startLeadMatching({ cloud, store, log });
  if (!opts.noLeadMatching) require("./casebot").startCaseBot({ cloud, store, log });
  // the daily story: only for the real data folder (not for tests)
  const story = new Story({ root: ROOT, dataDir, log, enabled: dataDir === path.join(ROOT, 'data') });
  story.cloud = cloud; // each day's story also goes to the online panel
  // Divar's car list, read again once a week (catalogrefresh.js): the real data folder only
  const catalogTimer = dataDir === path.join(ROOT, 'data') && !opts.context
    ? require('./catalogrefresh').startCatalogRefresh({ context, root: ROOT, dataDir, cloud, log, isIdle: () => !scanner.busy })
    : null;
  // remote update (updater.js): put in when the bot is free, then index.js restarts under boot.js
  const updater = new Updater({
    root: ROOT, dataDir, cloud, log, onReady: opts.onUpdate || null,
    // free = no search running and no story being built; searches waiting in line do not count
    // (they are kept on disk and start again after the restart — a line held by a full daily
    // cap kept an update waiting a whole day, Nov 2026)
    isIdle: () => !scanner.busy && !story.busy,
  });
  cloud.updater = updater; // its version and state go up with every sync
  // the bot's own health check (health.js): stuck searches ended, a still line started, a morning report
  health = new Health({
    dataDir, scanner, cloud, store, log,
    send: (kind, key, text, o) => notifier.send(kind, key, text, o),
    restart: process.env.RADYAB_SUPERVISED === '1' && opts.onUpdate ? () => opts.onUpdate(75) : null,
  });
  cloud.onWipe = (w) => health.noteWipe(w);
  // a «حذف همهٔ جستجوها» that was waiting for a search to stop when the bot was closed
  if (cloud.st.wipeLater) cloud.finishWipe();
  const healthTimer = setInterval(() => { health.check().catch(log); }, 2 * 60 * 1000);
  healthTimer.unref();
  const server = createServer({ scanner, store, context, notifier, cloud, story, updater, quit: opts.onQuit });
  const port = await listen(server, opts.port || 4777);
  const panelUrl = `http://127.0.0.1:${port}/`;

  // every window Chrome opens for the bot stays out of sight too
  if (!opts.context) {
    const { hideWindow, enable } = require('./window');
    enable();
    context.on('page', (p) => { hideWindow(p).catch(() => {}); });
    for (const p of context.pages()) hideWindow(p).catch(() => {});
  }
  // After 10 minutes with no search, the bot's Chrome lets go of the sites' pages (they held
  // ~2.5 GB while doing nothing): every tab but one is closed and that one goes blank. The next
  // search opens its own tab as always; signing in to the sites is kept (it is in the profile).
  if (!opts.context) {
    const IDLE_MS = opts.idleTrimMs || Number(process.env.NOJA_IDLE_TRIM_MS) || 10 * 60 * 1000;
    let lastBusy = Date.now();
    let trimmed = false;
    const trim = async () => {
      if (scanner.busy || (cloud && cloud.pending.length)) { lastBusy = Date.now(); trimmed = false; return; }
      // a sign-in window opened from the panel: left alone for half an hour
      if (context.radyabHoldUntil && Date.now() < context.radyabHoldUntil) return;
      if (trimmed || Date.now() - lastBusy < IDLE_MS) return;
      trimmed = true;
      const pages = context.pages();
      for (const p of pages.slice(1)) await p.close().catch(() => {});
      if (pages[0]) await pages[0].goto('about:blank').catch(() => {});
    };
    const trimTimer = setInterval(() => { trim().catch(log); }, 60 * 1000);
    trimTimer.unref();
  }

  // The panel opens in your own browser (http://127.0.0.1:4777), not in the bot's Chrome.
  if (opts.openPanel === true) {
    const [first] = context.pages();
    const page = first || await context.newPage();
    await page.goto(panelUrl);
  }

  // Daily backup of the ad memory and follow-up notes (like Noja's daily backup).
  try { store.backupNow(false); } catch (e) { (opts.log || console.error)(e); }
  // Daily price history (history.js): today's market prices, renewed every hour (the last one counts).
  const history = new PriceHistory(dataDir);
  const snapshot = () => {
    try { history.snapshot(Object.values(store.db.ads).filter((r) => r.post).map((r) => D.marketPost(r, CRM.ACTIVE_STAGES)), Date.now(), store.life()); } catch (e) { log(e); }
  };
  setTimeout(snapshot, 30 * 1000).unref();
  const backupTimer = setInterval(() => { try { store.backupNow(false); } catch (_) { /* retry next hour */ } snapshot(); }, 60 * 60 * 1000);
  backupTimer.unref();

  // Daily Instagram story (story.js): once a day from its hour, built on this PC.
  const storyDue = () => story.due();
  const storyTimer = setInterval(storyDue, 30 * 60 * 1000);
  storyTimer.unref();
  setTimeout(storyDue, 2 * 60 * 1000).unref();

  // Phone reminders: check every minute for due calls and visits.
  const notifyTimer = setInterval(() => { notifier.tick().catch(log); }, 60 * 1000);
  // Waiting searches held by the daily cap start again after midnight.
  const queueTimer = setInterval(() => { try { cloud.startPending(); } catch (_) { /* next time */ } }, 30 * 60 * 1000);
  queueTimer.unref();

  const busyKeys = () => {
    const busy = new Set(cloud.pending.map((c) => searchKey(c)));
    for (const r of scanner.runs) busy.add(searchKey(r.criteria));
    return busy;
  };
  // Daily price check of all saved searches (daily.js): by its hour, or now from the panel.
  const dailyNow = (by = 'auto') => {
    const now = Date.now();
    const plan = planPriceCheck(store.db.searches, store.db.ads, CRM.ACTIVE_STAGES, now, busyKeys());
    store.markDailyCheck({ day: localDay(now), at: now, keys: plan.items.map((x) => x.key), idle: plan.idle, merged: plan.merged, by });
    // one batch for the whole check: «توقف» on any of its searches stops the rest of it too
    const batch = `d${localDay(now).replace(/-/g, '')}${by === 'hand' ? 'h' : ''}`;
    if (plan.items.length) cloud.enqueue(plan.items.map((x) => cleanCriteria({ ...x.criteria, batch })));
    // then the old ads (3–10 days unseen) are opened to learn whether they are gone: at most 100 a site, within the cap
    try {
      const dc = store.dailyCheck();
      if (!(dc && dc.lastVerifyDay === localDay(now))) {
        const posts = Object.values(store.db.ads).filter((r) => r.post).map((r) => D.marketPost(r, CRM.ACTIVE_STAGES));
        const wouldBe = new Set();
        for (const [t, d] of D.computeDeals(posts, { now, newPrices: null, life: store.life(), ignoreLife: true })) if (d.level === 'hot' || d.level === 'good' || d.level === 'buy') wouldBe.add(t);
        const remaining = {};
        for (const id of ['divar', 'bama', 'hamrah', 'k45']) remaining[id] = Math.max(0, store.capFor(id) - store.dailyCount(id));
        const plan2 = verifyPlan(store.db.ads, { now, life: store.life(), wouldBe, remaining, busyKeys: busyKeys() });
        if (plan2.length) cloud.enqueue(plan2.map((x) => cleanCriteria({ ...x.criteria, batch })));
        store.markVerifyCheck(localDay(now));
      }
    } catch (e) { log(e); }
    cloud.syncSoon();
    return { queued: plan.items.length, idle: plan.idle, merged: plan.merged };
  };
  cloud.dailyNow = dailyNow;

  // Daily automatic check of saved searches: every 10 minutes, line up the ones whose time has come.
  const autoCheck = () => {
    try {
      if (dailyCheckDue(store.dailyCheck(), Date.now())) dailyNow('auto');
      const busy = busyKeys();
      // followed-up ads no saved search holds: re-checked once a day on their own
      const dc = store.dailyCheck();
      const hour = dc && dc.auto && Number.isInteger(dc.auto.hour) ? dc.auto.hour : DEFAULT_HOUR;
      const track = trackPlan(store.orphanTracked(), store.db.ads, { now: Date.now(), hour, lastDay: (dc && dc.lastTrackDay) || '', busyKeys: busy });
      if (track.length || (new Date().getHours() >= hour && (!dc || dc.lastTrackDay !== localDay(Date.now())))) store.markTrackCheck(localDay(Date.now()));
      if (track.length) cloud.enqueue(track.map((x) => cleanCriteria(x.criteria)));
      const due = dueSearches(store.db.searches, Date.now(), busy);
      if (!due.length) return;
      const today = localDay(Date.now());
      for (const d of due) store.markAutoRan(d.key, today);
      cloud.enqueue(due.map((d) => cleanCriteria(d.criteria)));
    } catch (e) { log(e); }
  };
  const autoTimer = setInterval(autoCheck, opts.autoCheckMs || 10 * 60 * 1000);
  autoTimer.unref();
  setTimeout(autoCheck, opts.autoFirstMs || 60 * 1000).unref();
  notifyTimer.unref();

  const close = async () => {
    clearInterval(backupTimer);
    if (catalogTimer) clearInterval(catalogTimer);
    clearInterval(storyTimer);
    clearInterval(updateTimer);
    clearInterval(healthTimer);
    clearInterval(notifyTimer);
    clearInterval(queueTimer);
    clearInterval(autoTimer);
    cloud.stop();
    server.close();
    store.flush();
  };
  // a newer version on the online panel: looked for 2 minutes after the start, then every 5
  const updateTimer = setInterval(() => { updater.check().catch(() => {}); }, 5 * 60 * 1000);
  updateTimer.unref();
  setTimeout(() => { updater.check().catch(() => {}); }, 2 * 60 * 1000).unref();

  return { context, scanner, store, notifier, cloud, server, port, panelUrl, close, autoCheck, updater, health };
}

module.exports = { startApp, launchChrome };
