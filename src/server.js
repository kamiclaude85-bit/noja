/* Small local web server (127.0.0.1 only) that serves the control panel and talks to the bot. */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const P = require('./parser');
const { isLoggedIn, DEFAULT_DAILY_LIMIT, searchKey } = require('./scanner');
const { cleanAuto } = require('./daily');
const CRM = require('./crm');

const PUBLIC = path.join(__dirname, '..', 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function send(res, code, body, type) {
  res.writeHead(code, { 'content-type': type || 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

/** { city } of a search; several chosen cities: also `cities` (never with «iran», which is all of them). */
function cleanCities(b) {
  const ok = (c) => typeof c === 'string' && /^[a-z-]{2,30}$/.test(c);
  const list = Array.from(new Set((Array.isArray(b.cities) ? b.cities : []).filter(ok))).slice(0, 30);
  if (list.includes('iran')) return { city: 'iran' };
  if (list.length > 1) return { city: list[0], cities: list };
  // byCity: one of the per-city searches of several chosen cities (Bama, Khodro45)
  return { city: list[0] || (ok(b.city) ? b.city : 'tehran'), ...(b.byCity ? { byCity: true } : {}) };
}

function cleanCriteria(b) {
  const num = (v) => { const n = P.parseNumber(v); return n == null ? null : n; };
  const year = (v) => { const n = num(v); return n == null ? null : P.normalizeYear(n); };
  let searchUrl = String(b.searchUrl || '').trim();
  let source = ['bama', 'hamrah', 'k45'].includes(b.source) ? b.source : 'divar';
  if (searchUrl) {
    try {
      const u = new URL(searchUrl);
      const divar = /(^|\.)divar\.ir$/.test(u.hostname) && u.pathname.startsWith('/s/');
      const bama = /(^|\.)bama\.ir$/.test(u.hostname) && u.pathname.startsWith('/car');
      // همراه مکانیک / خودرو۴۵: their buy pages
      const co = require('./companies').siteOfUrl(u.href);
      const coOk = co && (co === 'hamrah' ? u.pathname.startsWith('/cars-for-sale') : u.pathname.startsWith('/buy-car'));
      if (u.protocol !== 'https:' || !(divar || bama || coOk)) searchUrl = '';
      else { searchUrl = u.href; source = bama ? 'bama' : coOk ? co : 'divar'; }
    } catch (_) { searchUrl = ''; }
  }
  return {
    // where to read: «divar», «bama», «hamrah» or «k45» (a link decides it by itself)
    source,
    personalOnly: !!b.personalOnly,
    bamaSort: b.bamaSort === 'cheapest' ? 'cheapest' : '',
    query: String(b.query || '').trim().slice(0, 100),
    ...cleanCities(b),
    keyword: String(b.keyword || '').trim().slice(0, 50),
    yearMin: year(b.yearMin),
    yearMax: year(b.yearMax),
    // a market name picked in the car search («سراتو YD»): that model and its years only
    only: b.only ? P.cleanMarketName({ name: 'only', ...b.only }, true) : null,
    priceMin: num(b.priceMin),
    priceMax: num(b.priceMax),
    mileageMax: num(b.mileageMax),
    maxAds: Math.min(Math.max(num(b.maxAds) || 150, 1), 1000),
    // «آگهی‌های تا چه مدت پیش؟» in days; 0 = all. Default: one month.
    maxAgeDays: b.maxAgeDays === undefined || b.maxAgeDays === null || b.maxAgeDays === '' ? 10 : Math.min(Math.max(Number(b.maxAgeDays) || 0, 0), 3650),
    strictYear: !!b.strictYear,
    speed: ['slow', 'normal', 'fast', 'test'].includes(b.speed) ? b.speed : 'normal',
    dailyLimit: Math.min(Math.max(num(b.dailyLimit) || DEFAULT_DAILY_LIMIT, 1), 5000),
    // Signing in to the site is not needed to read ads (only phone numbers need it, and they are
    // never read). Searches saved with «true» before this change are not held up either.
    requireLogin: false,
    recheckAll: !!b.recheckAll,
    // Started by the daily automatic check (not by hand).
    auto: !!b.auto,
    // Part of the daily price check; trackKeys: searches whose followed-up ads this run re-checks too.
    daily: !!b.daily,
    trackKeys: Array.isArray(b.trackKeys) ? b.trackKeys.filter((k) => typeof k === 'string' && k.length < 300).slice(0, 40) : [],
    // only re-check these followed-up ads (no saved search holds them any more; see app.js)
    trackOnly: !!b.trackOnly,
    // «تکمیل آمار این مدل»: a search that gathers the ads of one model, trim and year (src/fill.js)
    fill: require('./fill').cleanFill(b.fill),
    fillForce: !!b.fillForce,
    // trackOnly that opens old ads (not followed up) to see whether they are still on the site
    verify: !!b.verify,
    trackTokens: Array.isArray(b.trackTokens) ? b.trackTokens.filter((t) => typeof t === 'string' && /^[A-Za-z0-9_-]{4,32}$/.test(t)).slice(0, 300) : [],
    trackRecheckHours: b.trackRecheckHours != null && Number(b.trackRecheckHours) >= 0 ? Number(b.trackRecheckHours) : 20,
    searchUrl,
    // Searches started together («خرید با بودجه»): one id, so «پایان» can stop all of them.
    batch: /^[a-z0-9]{4,16}$/.test(b.batch || '') ? b.batch : '',
    // «خرید با بودجه»: after this price-range search, gather the same-model ads of what it found.
    budget: b.budget && Number(b.budget.max) > 0 ? { min: Number(b.budget.min) || 0, max: Number(b.budget.max), personalOnly: !!b.budget.personalOnly } : null,
  };
}

/**
 * A saved search keeps its own copy of each ad from the day it ran. Show the ad as it is
 * remembered now (re-read later, or with a newer seller rule), keeping what belongs to
 * that search: its order, «جدید», the price change it saw, and «removed».
 */
function latestPost(post, store) {
  const rec = store && store.knownAd(post.token);
  if (!rec || !rec.post) return post;
  const { order, isNew, priceChange, removed, firstSeenAt } = post;
  return { ...rec.post, order, isNew, priceChange, removed, firstSeenAt };
}

function publicRun(run, store) {
  if (!run) return null;
  return {
    id: run.id,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
    criteria: run.criteria,
    status: run.status,
    message: run.message,
    activity: run.activity || '',
    waitUntil: run.waitUntil || null,
    stats: run.stats || null,
    toVisit: run.toVisit != null ? run.toVisit : null,
    collectStop: run.collectStop || null,
    sourceUrl: run.sourceUrl,
    items: run.items,
    posts: Object.values(run.posts).map((p) => latestPost(p, store)),
    errors: run.errors,
  };
}

function createServer({ scanner, store, context, notifier, cloud, story = null, updater = null, quit }) {
  return http.createServer(async (req, res) => {
    try {
      // Only accept requests from the panel itself (blocks other websites poking the local API).
      const origin = req.headers.origin;
      if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return send(res, 403, { error: 'forbidden' });

      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;

      // «پیگیری لید» lives on the online panel only: this PC has no /api/leads and keeps no
      // customer's name or phone (its menu just opens the online panel; the bot reads match-feed).
      if (p === '/api/state' && req.method === 'GET') {
        return send(res, 200, {
          busy: scanner.busy ? scanner.current.id : null,
          busyAll: scanner.runs.map((r) => r.id), // Divar and Bama can run together
          update: updater ? updater.status() : null, // version and remote updates (updater.js)
          loggedIn: await isLoggedIn(context).catch(() => false),
          today: store.dailyCount(),
          todayBy: store.dailyCounts(),
          dailyLimit: DEFAULT_DAILY_LIMIT,
          runs: store.listRuns(),
          // Searches waiting their turn (phone, «خرید با بودجه»)
          queue: cloud ? cloud.pending.map((c) => ({ id: c.qid, createdAt: c.queuedAt, criteria: c })) : [],
        });
      }
      // Several searches, one after another (they wait their turn; the daily cap is respected).
      // an error in this panel's page: kept (cleaned) until the next sync takes it to the online panel's error log
      if (p === '/api/log-error' && req.method === 'POST') {
        const b = await readBody(req);
        if (cloud && cloud.errq) cloud.errq.add(new Error(String(b.message || '').slice(0, 600)), { path: b.path, line: b.line });
        return send(res, 200, { ok: true });
      }
      if (p === '/api/scan-batch' && req.method === 'POST' && cloud) {
        const items = (await readBody(req)).items;
        if (!Array.isArray(items) || !items.length || items.length > 20) return send(res, 400, { error: 'فهرست جستجو نامعتبر است.' });
        const list = items.map(cleanCriteria);
        const bad = list.map(P.priceError).find(Boolean);
        if (bad) return send(res, 400, { error: bad });
        const n = cloud.enqueue(list);
        return send(res, 200, { queued: true, count: n });
      }
      // Daily automatic check of a saved search: { key, on, hour, full }.
      if (p === '/api/search-auto' && req.method === 'POST') {
        const b = await readBody(req);
        const saved = store.db.searches[String(b.key || '')];
        const bad = b.on && saved && P.priceError(saved.criteria);
        if (bad) return send(res, 400, { error: bad });
        try {
          const s = store.setAuto(String(b.key || ''), cleanAuto(b));
          return send(res, 200, { ok: true, auto: s.auto });
        } catch (e) { return send(res, 404, { error: e.message }); }
      }
      // How long an ad stays «فعال» / «قدیمی»: { activeDays: 3, oldDays: 10 }.
      // market names saved by users: this PC's own and, read-only, the online panel's
      if (p === '/api/market-names' && req.method === 'GET') return send(res, 200, { items: store.marketNames() });
      if (p === '/api/market-names' && req.method === 'POST') {
        const item = store.saveMarketName(await readBody(req));
        return item ? send(res, 200, { item, items: store.marketNames() }) : send(res, 400, { error: 'نام، مدل و بازهٔ سال را درست وارد کنید.' });
      }
      const nameId = /^\/api\/market-names\/(M[a-z0-9]+)$/.exec(p);
      if (nameId && req.method === 'DELETE') { store.deleteMarketName(nameId[1]); return send(res, 200, { items: store.marketNames() }); }
      if (p === '/api/life' && req.method === 'POST') {
        const life = store.setLife(await readBody(req));
        if (cloud) cloud.syncSoon();
        return send(res, 200, { ok: true, life });
      }
      // Daily cap of each site: { divar: 5000, bama: 5000, hamrah: 5000, k45: 5000 }.
      if (p === '/api/caps' && req.method === 'POST') {
        const caps = store.setCaps(await readBody(req));
        if (cloud) { cloud.syncSoon(); cloud.startPending(); }
        return send(res, 200, { ok: true, caps });
      }
      // Daily price check of all saved searches, now: { queued, keys }.
      if (p === '/api/daily-check' && req.method === 'POST' && cloud && cloud.dailyNow) {
        return send(res, 200, cloud.dailyNow('hand'));
      }
      // Delete a saved search (no ad is deleted; its run history only with withRuns): { key, withRuns }.
      if (p === '/api/search-delete' && req.method === 'POST') {
        const body = await readBody(req);
        const key = String(body.key || '');
        if (scanner.runs.some((r) => searchKey(r.criteria || {}) === key)) {
          return send(res, 409, { error: 'این جستجو الان در حال اجراست؛ اول «پایان» را بزنید.' });
        }
        try {
          const r = store.deleteSearch(key, searchKey, { withRuns: !!body.withRuns });
          if (cloud) { cloud.dropKey(key); cloud.syncSoon(); }
          return send(res, 200, { ok: true, ...r });
        } catch (e) { return send(res, 404, { error: e.message }); }
      }
      // «حذف همهٔ جستجوها»: { confirm: 'حذف', withRuns }. A running search is stopped first.
      if (p === '/api/search-delete-all' && req.method === 'POST' && cloud) {
        const b = await readBody(req);
        if (String(b.confirm || '').trim() !== 'حذف') return send(res, 400, { error: 'برای حذف، کلمهٔ «حذف» را بنویسید.' });
        return send(res, 200, { ok: true, ...cloud.wipeAll({ withRuns: !!b.withRuns, from: 'laptop', by: 'پنل لپ‌تاپ' }) });
      }
      const qm = p.match(/^\/api\/queue\/([a-z0-9]+)$/);
      if (qm && req.method === 'DELETE' && cloud) { cloud.dequeue(qm[1]); return send(res, 200, { ok: true }); }
      const mm = p.match(/^\/api\/queue\/([a-z0-9]+)\/move$/);
      if (mm && req.method === 'POST' && cloud) {
        const to = String((await readBody(req)).to || '');
        if (!['top', 'up', 'down'].includes(to)) return send(res, 400, { error: 'جای تازه نامعتبر است.' });
        cloud.moveQueued(mm[1], to);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/queue' && req.method === 'DELETE' && cloud) { cloud.clearQueue(); return send(res, 200, { ok: true }); }
      if (p === '/api/scan' && req.method === 'POST') {
        const criteria = cleanCriteria(await readBody(req));
        const bad = P.priceError(criteria);
        if (bad) return send(res, 400, { error: bad });
        if (!criteria.query && !criteria.searchUrl && !criteria.priceMin && !criteria.priceMax) {
          return send(res, 400, { error: 'نام خودرو یا محدودهٔ قیمت (یا لینک جستجوی آگهی‌ها) را وارد کنید.' });
        }
        if (!scanner.free(criteria)) return send(res, 409, { error: `یک جستجوی ${require('./pool').SITE_NAMES[require('./pool').siteOf(criteria)]} در حال انجام است.`, id: scanner.scannerFor(criteria).current.id });
        const run = scanner.start(criteria);
        return send(res, 200, { id: run.id });
      }
      if (p === '/api/login' && req.method === 'POST') {
        const page = await context.newPage();
        context.radyabHoldUntil = Date.now() + 30 * 60 * 1000; // not tidied away while signing in (app.js)
        await page.goto('https://divar.ir/', { waitUntil: 'domcontentloaded' }).catch(() => {});
        // signing in is up to you: the window comes forward (close the tab when done)
        await require('./window').showWindow(page);
        return send(res, 200, { ok: true });
      }
      // «استوری روزانه» in the settings (story.js)
      if (p === '/api/story' && req.method === 'GET') {
        return send(res, 200, story ? story.info() : { enabled: false, days: [] });
      }
      if (p === '/api/story' && req.method === 'POST' && story) {
        const b = await readBody(req);
        if (b.hour != null) story.setHour(b.hour);
        if (b.make) { if (story.busy) return send(res, 409, { error: 'استوری در حال ساخته شدن است.' }); story.make(true).then((built) => built && story.upload()).catch(() => {}); }
        return send(res, 200, story.info());
      }
      let sm = p.match(/^\/api\/story\/(\d{4}-\d{2}-\d{2})\/([\w.-]+)$/);
      if (sm && req.method === 'GET' && story) {
        const f = story.file(sm[1], sm[2]);
        if (!f) return send(res, 404, { error: 'not found' });
        const type = f.endsWith('.mp4') ? 'video/mp4' : 'image/png';
        const headers = { 'content-type': type, 'cache-control': 'no-store' };
        if (url.searchParams.get('download')) headers['content-disposition'] = `attachment; filename="radyab-${sm[1]}-${sm[2]}"`;
        res.writeHead(200, headers);
        fs.createReadStream(f).pipe(res);
        return;
      }
      // «خاموش کردن ربات» in the settings (the bot runs out of sight, with no window to close)
      if (p === "/api/quit" && req.method === "POST" && quit) {
        send(res, 200, { ok: true });
        setTimeout(() => quit(), 300);
        return;
      }
      let m = p.match(/^\/api\/runs\/([A-Za-z0-9_-]+)$/);
      if (m && req.method === 'GET') {
        const run = scanner.runById(m[1]) || store.loadRun(m[1]);
        return run ? send(res, 200, publicRun(run, store)) : send(res, 404, { error: 'not found' });
      }
      m = p.match(/^\/api\/runs\/([A-Za-z0-9_-]+)\/(continue|pause|resume|stop|cancel|focus)$/);
      if (m && req.method === 'POST') {
        if (!scanner.control(m[1], m[2])) return send(res, 409, { error: 'این جستجو فعال نیست.' });
        return send(res, 200, { ok: true });
      }

      // ---- ads + follow-up ----
      if (p === '/api/ads' && req.method === 'GET') {
        const since = Number(url.searchParams.get('since'));
        if (since && since === store.version) return send(res, 200, { unchanged: true, version: since });
        return send(res, 200, {
          ...store.exportAds(),
          stages: CRM.STAGES,
          activeStages: CRM.ACTIVE_STAGES,
          rejectReasons: CRM.REJECT_REASONS,
          callResults: CRM.CALL_RESULTS,
        });
      }
      m = p.match(/^\/api\/ads\/([A-Za-z0-9_-]+)\/crm$/);
      if (m && req.method === 'POST') {
        try {
          const rec = store.applyCrm(m[1], await readBody(req));
          return send(res, 200, { ok: true, version: store.version, crm: rec.crm });
        } catch (e) {
          return send(res, 400, { error: e.message });
        }
      }

      // ---- captcha / «درخواست زیاد» log ----
      if (p === '/api/blocks' && req.method === 'GET') return send(res, 200, { blocks: store.listBlocks() });

      // ---- online panel connection ----
      if (p === '/api/cloud' && req.method === 'GET') return send(res, 200, cloud ? cloud.publicSettings() : { url: '' });
      if (p === '/api/cloud' && req.method === 'POST' && cloud) {
        try { return send(res, 200, await cloud.configure(await readBody(req))); } catch (e) { return send(res, 400, { error: e.message }); }
      }

      // ---- phone reminders ----
      if (p === '/api/settings/notify' && req.method === 'GET') return send(res, 200, notifier.publicSettings());
      if (p === '/api/settings/notify' && req.method === 'POST') {
        try { return send(res, 200, notifier.update(await readBody(req))); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (p === '/api/notify/find-chat' && req.method === 'POST') {
        try { return send(res, 200, await notifier.findChat()); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (p === '/api/notify/test' && req.method === 'POST') {
        try { await notifier.test(); return send(res, 200, { ok: true }); } catch (e) { return send(res, 400, { error: e.message }); }
      }

      // ---- backups ----
      if (p === '/api/backups' && req.method === 'GET') return send(res, 200, { backups: store.listBackups() });
      if (p === '/api/backups' && req.method === 'POST') {
        const name = store.backupNow(true);
        return send(res, 200, { ok: true, name, backups: store.listBackups() });
      }
      if (p === '/api/backups/restore' && req.method === 'POST') {
        if (scanner.busy) return send(res, 409, { error: 'وقتی ربات در حال کار است نمی‌شود پشتیبان را برگرداند.' });
        try {
          const count = store.restore(await readBody(req, 200e6));
          return send(res, 200, { ok: true, count });
        } catch (e) {
          return send(res, 400, { error: e.message });
        }
      }
      m = p.match(/^\/api\/backups\/([A-Za-z0-9._-]+)$/);
      if (m && req.method === 'GET') {
        let file;
        try { file = store.backupPath(m[1]); } catch (e) { return send(res, 400, { error: e.message }); }
        return fs.readFile(file, (err, buf) => {
          if (err) return send(res, 404, { error: 'not found' });
          res.writeHead(200, { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${m[1]}"`, 'cache-control': 'no-store' });
          res.end(buf);
        });
      }

      // Static files
      let file;
      if (p === '/' || p === '/index.html') file = path.join(PUBLIC, 'index.html');
      else if (p === '/parser.js') file = path.join(__dirname, 'parser.js');
      else if (p === '/deals.js') file = path.join(__dirname, 'deals.js');
      else if (p === '/car-models.js') file = path.join(__dirname, 'car-models.js');
      else if (p === '/market.js') file = path.join(__dirname, 'market.js');
      else if (['/leads.js', '/leadparse.js', '/xlsx.js', '/leadmatch.js'].includes(p)) file = path.join(__dirname, p.slice(1));
      else file = path.join(PUBLIC, path.normalize(decodeURIComponent(p)).replace(/^([/\\])+/, ''));
      if (!file.startsWith(PUBLIC) && !['parser.js', 'deals.js', 'car-models.js', 'market.js', 'leads.js', 'leadparse.js', 'xlsx.js', 'leadmatch.js'].map((f) => path.join(__dirname, f)).includes(file)) return send(res, 403, 'forbidden', 'text/plain');
      // the car list: the bot's weekly refresh when it is newer than the shipped one
      if (p === '/divar-cars.json' && store.dir) file = require('./catalogrefresh').currentFile(path.join(__dirname, '..'), store.dir);
      fs.readFile(file, (err, buf) => {
        if (err) return send(res, 404, 'not found', 'text/plain');
        send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream');
      });
    } catch (err) {
      send(res, 500, { error: String(err && err.message ? err.message : err) });
    }
  });
}

module.exports = { createServer, cleanCriteria };
