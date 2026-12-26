/*
 * Local storage under the data folder:
 *   runs/<id>.json  one file per search run
 *   ads.json        permanent memory of every ad ever read (never reopened unless its price changes),
 *                   plus which saved search each ad belongs to
 *   daily.json      how many ad pages were opened today
 *   backups/        one compressed copy of ads.json per day (kept 30 days)
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const CRM = require('./crm');
const P = require('./parser');
const { newCarDay } = require('./market');

const MAX_RUNS = 30;
const BAMA_PRICES_KEY = '__bama_prices'; // see setBamaPrices
// Daily cap of each site (see caps()): 1 to 2000 ad pages a day, 2000 unless set.
const CAPS_KEY = '__caps';
// How long an ad stays «فعال» / «قدیمی» (days not seen), set in «تنظیمات ← ربات»; see deals.js lifeOf
const LIFE_KEY = '__life';
const CAP_SITES = ['divar', 'bama', 'hamrah', 'k45'];
const DEFAULT_CAP = 5000;
const cleanCap = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(n, 5000) : DEFAULT_CAP; };
const MAX_BACKUPS = 30;
/** Backup files: radyab-YYYY-MM-DD(-n).json.gz; older ones from before the rename are noja-…. */
const BACKUP_NAME_RE = /^(radyab|noja)-\d{4}-\d{2}-\d{2}(-wipe)?(-\d+)?\.json\.gz$/;
/** A backup taken just before «حذف همهٔ جستجوها» carries «-wipe» in its name. */
const WIPE_LABEL = 'قبل از حذف همهٔ جستجوها';
const backupLabel = (name) => (/-wipe(-|\.)/.test(name) ? WIPE_LABEL : '');
/** A saved search of yours (not a hidden entry: the daily check's switch, the caps, Bama's prices). */
const isUserSearch = (key, s) => !String(key).startsWith('__') && !(s && s.criteria && (s.criteria.hidden || s.criteria.caseSearch));

function writeJson(file, data) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
  fs.renameSync(`${file}.tmp`, file);
}

class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    this.runsDir = path.join(dataDir, 'runs');
    fs.mkdirSync(this.runsDir, { recursive: true });
    this.timers = new Map();
    // What changed since the online panel last heard from us (see src/cloud.js).
    this.changes = { ads: new Set(), crm: new Set(), searches: false, runs: new Set(), seen: new Map() };

    this.dailyFile = path.join(dataDir, 'daily.json');
    this.daily = { date: '', count: 0 };
    try { this.daily = JSON.parse(fs.readFileSync(this.dailyFile, 'utf8')); } catch (_) { /* empty */ }

    this.adsFile = path.join(dataDir, 'ads.json');
    this.db = { ads: {}, searches: {}, version: 0 };
    try { this.db = { ads: {}, searches: {}, version: 0, ...JSON.parse(fs.readFileSync(this.adsFile, 'utf8')) }; } catch (_) { /* empty */ }
    require('./parser').setMarketNames(this.marketNames());
    this.reclassifyAll();
    this.migrateSeen();
    this.fillNewCarHistory();

    this.backupDir = path.join(dataDir, 'backups');
    fs.mkdirSync(this.backupDir, { recursive: true });
    this.closeStaleRuns();
    this.ensureDailyCheck();
  }

  /**
   * At start: a run still marked as running was cut off (the bot or its Chrome was closed).
   * Mark it stopped, and send the latest runs to the online panel again, so it does not show
   * an old «در حال جمع کردن» forever.
   */
  closeStaleRuns() {
    const ACTIVE = ['starting', 'waiting-login', 'collecting', 'reading', 'resting', 'blocked', 'paused'];
    let files = [];
    try { files = fs.readdirSync(this.runsDir).filter((f) => f.endsWith('.json')); } catch (_) { return; }
    const recent = files.map((f) => [f, fs.statSync(path.join(this.runsDir, f)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(0, 8);
    for (const [f] of recent) {
      const run = this.loadRun(f.replace(/\.json$/, ''));
      if (!run) continue;
      if (ACTIVE.includes(run.status)) {
        run.status = 'stopped';
        run.message = 'ربات بسته شد و این جستجو نیمه‌کاره ماند. آگهی‌هایی که خوانده بود، مانده‌اند.';
        run.finishedAt = run.finishedAt || Date.now();
        run.activity = '';
        run.waitUntil = null;
        writeJson(this.runFile(run.id), run);
      }
      this.changes.runs.add(run.id);
    }
  }

  /** Apply the current personal/dealer rule to every saved ad (rules improve over time). */
  reclassifyAll() {
    for (const [token, rec] of Object.entries(this.db.ads || {})) {
      if (!rec || !rec.post) continue;
      const sig = () => `${rec.post.brand}|${rec.post.seller}|${rec.post.sellerConfidence}|${(rec.post.sellerReasons || []).join()}|${rec.post.publishedAt || ''}|${(rec.post.images || []).join()}`;
      const before = sig();
      P.reclassifySaved(rec.post);
      require('./bama').alignModel(rec.post);
      // Photos saved as 200×200 thumbnails: the full-size ones.
      if (Array.isArray(rec.post.images)) rec.post.images = rec.post.images.map(P.fullImage);
      // The panel says «سایت» where it used to name the site.
      if (Array.isArray(rec.post.sellerReasons)) {
        rec.post.sellerReasons = rec.post.sellerReasons.map((r) => String(r).replace('در مشخصات دیوار', 'در مشخصات آگهی').replace('دیوار این آگهی را شخصی', 'سایت این آگهی را شخصی'));
      }
      // Ads saved before the publish date was read: estimate it from «X ساعت پیش» at read time.
      P.estimatePublished(rec.post, rec.lastReadAt || rec.firstSeenAt);
      // Ads saved before the city had its own field: taken from the address line (the panel
      // reads it the same way, so this alone is not sent to the online panel again).
      if (rec.post.city === undefined) { const c = P.adCity(rec.post); if (c) rec.post.city = c; }
      if (before !== sig()) this.changes.ads.add(token);
    }
  }

  /**
   * Ads kept before «last seen» existed: last seen = when last read (else first seen). The online
   * panel works the same number out from the same fields, so nothing has to be sent.
   */
  migrateSeen() {
    for (const rec of Object.values(this.db.ads || {})) {
      if (rec && !rec.lastSeenAt) rec.lastSeenAt = rec.lastReadAt || rec.firstSeenAt || 0;
    }
  }

  /**
   * The bot saw these ads' cards in a site's list (no page opened): last seen = now. Ads this bot
   * does not know yet are left (they get it when they are read). An ad already seen in the last 2
   * hours is not written again. The online panel hears it as a small {token: time} list.
   */
  markSeen(tokens, now = Date.now()) {
    let n = 0;
    for (const t of tokens) {
      const rec = this.db.ads[t];
      if (!rec || !rec.post || now - (rec.lastSeenAt || 0) < 2 * 3600000) continue;
      rec.lastSeenAt = now;
      this.changes.seen.set(t, now);
      n++;
    }
    if (n) { this.bump(); this.scheduleFlush(); }
    return n;
  }

  /** The ad life settings: { activeDays, oldDays } (3 and 10 unless set). */
  life() {
    const s = this.db.searches[LIFE_KEY];
    return require('./deals').cleanLife(s && s.criteria && s.criteria.life);
  }

  /** The market names in use: the online panel's (synced) and this PC's own; a deleted one is kept but left out. */
  marketNames() {
    return (this.db.hostMarketNames || []).concat((this.db.marketNames || []).filter((x) => !x.deleted));
  }

  saveMarketName(body) {
    const P = require('./parser');
    const item = P.cleanMarketName({ ...body, id: `M${Date.now().toString(36)}` });
    if (!item) return null;
    this.db.marketNames = [...(this.db.marketNames || []), item];
    P.setMarketNames(this.marketNames());
    this.scheduleFlush();
    return item;
  }

  deleteMarketName(id) {
    for (const x of this.db.marketNames || []) if (x.id === id) x.deleted = Date.now();
    require('./parser').setMarketNames(this.marketNames());
    this.scheduleFlush();
  }

  setHostMarketNames(list) {
    if (JSON.stringify(list) === JSON.stringify(this.db.hostMarketNames || [])) return;
    this.db.hostMarketNames = list;
    require('./parser').setMarketNames(this.marketNames());
    this.scheduleFlush();
  }

  setLife(life) {
    const clean = require('./deals').cleanLife(life);
    this.db.searches[LIFE_KEY] = { tokens: [], createdAt: Date.now(), criteria: { hidden: true, life: clean } };
    this.changes.searches = true;
    this.bump();
    this.scheduleFlush();
    return clean;
  }

  /** Mark everything as changed, so the online panel gets a full copy (first connection). */
  markAllChanged() {
    for (const [token, rec] of Object.entries(this.db.ads)) {
      this.changes.ads.add(token);
      if (rec.crm) this.changes.crm.add(token);
    }
    this.changes.searches = true;
    for (const f of fs.readdirSync(this.runsDir)) if (f.endsWith('.json')) this.changes.runs.add(f.replace(/\.json$/, ''));
  }

  /** A follow-up change made in the online panel. The newer change wins. Returns true if applied. */
  setCrmFromHost(token, crm) {
    const rec = this.db.ads[token];
    if (!rec || !crm) return false;
    if (rec.crm && (rec.crm.updatedAt || 0) >= (crm.updatedAt || 0)) return false;
    rec.crm = crm;
    this.changes.crm.delete(token);
    this.bump();
    this.scheduleFlush();
    return true;
  }

  /** Bumped on every change, so the UI can ask "anything new?" cheaply. */
  get version() { return this.db.version || 0; }
  bump() { this.db.version = (this.db.version || 0) + 1; }

  // ---------- daily counter ----------
  /** How many ad pages the bot opened today (local date): on one site, or on all of them. */
  dailyCount(site) {
    const today = new Date().toLocaleDateString('en-CA');
    if (this.daily.date !== today) this.daily = { date: today, count: 0, bySite: {} };
    // a day file from before the count per site: what was opened was on the first site
    if (!this.daily.bySite) this.daily.bySite = this.daily.count ? { divar: this.daily.count } : {};
    return site ? this.daily.bySite[site] || 0 : this.daily.count;
  }

  /** Today's count of each site: { divar: 12, bama: 3 … }. */
  dailyCounts() { this.dailyCount(); return { ...this.daily.bySite }; }

  countView(site = 'divar') {
    this.dailyCount();
    this.daily.count++;
    this.daily.bySite[site] = (this.daily.bySite[site] || 0) + 1;
    // Times of the ad pages opened in the last 24 h (for the captcha log: how busy was the bot?).
    const now = Date.now();
    this.daily.times = (this.daily.times || []).filter((t) => now - t < 24 * 3600000);
    this.daily.times.push(now);
    writeJson(this.dailyFile, this.daily);
  }

  /** Ad pages opened in the last `ms` milliseconds. */
  viewsSince(ms) {
    const from = Date.now() - ms;
    return (this.daily.times || []).filter((t) => t >= from).length;
  }

  // ---------- captcha / «درخواست زیاد» log ----------
  // Every time Divar asks for a captcha or says «too many requests», what led to it is kept here,
  // so Divar's limits can be worked out later (data/blocks.json, last 2000 events).
  logBlock(ev) {
    const file = path.join(this.dir, 'blocks.json');
    let list = [];
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first one */ }
    list.push(ev);
    writeJson(file, list.slice(-2000));
  }

  listBlocks() {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, 'blocks.json'), 'utf8')); } catch (_) { return []; }
  }

  // ---------- runs ----------
  runFile(id) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('bad run id');
    return path.join(this.runsDir, `${id}.json`);
  }

  loadRun(id) {
    try { return JSON.parse(fs.readFileSync(this.runFile(id), 'utf8')); } catch (_) { return null; }
  }

  saveRunNow(run) {
    writeJson(this.runFile(run.id), run);
    this.changes.runs.add(run.id);
  }

  /** Debounced save, so a long scan does not rewrite the file after every ad. */
  saveRun(run, immediate) {
    clearTimeout(this.timers.get(run.id));
    if (immediate) { this.timers.delete(run.id); this.saveRunNow(run); return; }
    this.timers.set(run.id, setTimeout(() => { this.timers.delete(run.id); this.saveRunNow(run); }, 1000));
  }

  listRuns() {
    // newest first by time («reread_…» runs used to sort above every dated run by their name)
    const stamp = (f) => { try { return fs.statSync(path.join(this.runsDir, f)).mtimeMs; } catch (_) { return 0; } };
    const files = fs.readdirSync(this.runsDir).filter((f) => f.endsWith('.json')).map((f) => [f, stamp(f)]).sort((a, b) => b[1] - a[1]).map(([f]) => f);
    for (const old of files.slice(MAX_RUNS)) {
      fs.rmSync(path.join(this.runsDir, old), { force: true });
      this.changes.runs.delete(old.replace(/\.json$/, ''));
    }
    return files.slice(0, MAX_RUNS).map((f) => {
      const run = this.loadRun(f.replace(/\.json$/, ''));
      if (!run) return null;
      return {
        id: run.id,
        createdAt: run.createdAt,
        status: run.status,
        criteria: run.criteria,
        found: run.items.length,
        read: Object.keys(run.posts).length,
        newCount: run.stats && run.stats.newAds != null ? run.stats.newAds : null,
      };
    }).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  // ---------- permanent ad memory ----------
  /** The stored record of an ad, or null if the bot has never read it. */
  knownAd(token) {
    return this.db.ads[token] || null;
  }

  /** Remember a freshly read ad. Keeps its price history when the price changes. */
  rememberAd(post, searchKey) {
    const now = Date.now();
    const prev = this.db.ads[post.token];
    const rec = prev || { firstSeenAt: now, priceHistory: [] };
    if (post.price != null) {
      const last = rec.priceHistory[rec.priceHistory.length - 1];
      if (!last || last.price !== post.price) rec.priceHistory.push({ t: now, price: post.price });
    }
    if (post.city === undefined) { const c = P.adCity(post); if (c) post.city = c; }
    rec.post = post;
    rec.lastReadAt = now;
    rec.lastSeenAt = now; // opened: it is on the site now
    delete rec.removed;
    this.db.ads[post.token] = rec;
    this.changes.ads.add(post.token);
    if (searchKey) this.addToSearch(searchKey, post.token);
    this.bump();
    this.scheduleFlush();
    return rec;
  }

  /**
   * A known ad's new price read from a search's list (the morning check), without opening it: the
   * price and its history change; the rest of the ad stays as last read. Returns the ad.
   */
  listPrice(token, price, searchKey) {
    const rec = this.db.ads[token];
    if (!rec || !rec.post || !(price > 0)) return rec ? rec.post : null;
    const now = Date.now();
    rec.priceHistory = rec.priceHistory || [];
    const last = rec.priceHistory[rec.priceHistory.length - 1];
    if (!last || last.price !== price) rec.priceHistory.push({ t: now, price });
    rec.post = { ...rec.post, price, priceFromList: now };
    rec.lastListAt = now;
    rec.lastSeenAt = now;
    this.changes.ads.add(token);
    if (searchKey) this.addToSearch(searchKey, token);
    this.bump();
    this.scheduleFlush();
    return rec.post;
  }

  /** Remember that an ad was deleted on Divar, so it is not retried. */
  markRemoved(token, searchKey) {
    const rec = this.db.ads[token] || { firstSeenAt: Date.now(), priceHistory: [] };
    rec.removed = Date.now();
    this.db.ads[token] = rec;
    this.changes.ads.add(token);
    if (searchKey) this.addToSearch(searchKey, token);
    this.bump();
    this.scheduleFlush();
  }

  /** Ads this search is still following up (active stages), for the daily re-check. */
  trackedTokens(key) {
    return this.searchTokens(key).filter((t) => {
      const rec = this.db.ads[t];
      return rec && rec.post && !rec.removed && rec.crm && CRM.ACTIVE_STAGES.includes(rec.crm.stage);
    });
  }

  // ---------- follow-up ----------
  applyCrm(token, body) {
    const rec = this.db.ads[token];
    if (!rec || !rec.post) throw new Error('آگهی پیدا نشد');
    CRM.applyAction(rec, body);
    this.changes.crm.add(token);
    this.bump();
    this.scheduleFlush();
    return rec;
  }

  /** Everything the UI needs: every ad with its follow-up data, and the saved searches. */
  exportAds() {
    const bySearch = {};
    for (const [key, s] of Object.entries(this.db.searches)) for (const t of s.tokens) (bySearch[t] || (bySearch[t] = [])).push(key);
    const ads = [];
    for (const [token, rec] of Object.entries(this.db.ads)) {
      if (!rec.post) continue;
      ads.push({
        token,
        post: rec.post,
        crm: rec.crm || null,
        removed: rec.removed || null,
        firstSeenAt: rec.firstSeenAt,
        lastReadAt: rec.lastReadAt,
        lastSeenAt: rec.lastSeenAt || rec.lastReadAt || rec.firstSeenAt || null,
        priceHistory: rec.priceHistory || [],
        searches: bySearch[token] || [],
      });
    }
    const searches = Object.entries(this.db.searches).map(([key, s]) => ({
      key, criteria: s.criteria || null, lastRunAt: s.lastRunAt || null, createdAt: s.createdAt, count: s.tokens.length, auto: s.auto || null, fill: s.fill || null,
    }));
    return { version: this.version, ads, searches };
  }

  // ---------- backups ----------
  listBackups() {
    return fs.readdirSync(this.backupDir).filter((f) => BACKUP_NAME_RE.test(f))
      .map((name) => { const st = fs.statSync(path.join(this.backupDir, name)); return { name, size: st.size, t: st.mtimeMs, label: backupLabel(name) }; })
      .sort((a, b) => b.t - a.t || (a.name < b.name ? 1 : -1));
  }

  backupPath(name) {
    if (!BACKUP_NAME_RE.test(name)) throw new Error('نام پشتیبان نامعتبر');
    return path.join(this.backupDir, name);
  }

  /**
   * «پیگیری لید» lives on the online panel only. A version before that kept a copy of the leads
   * here (data/leads.json, and inside backups): remove it — the file, and the leads in any backup.
   * Returns how many places held leads.
   */
  purgeLeadCopies() {
    let n = 0;
    const dataDir = path.dirname(this.backupDir);
    for (const f of ['leads.json', 'leads.json.tmp']) {
      const file = path.join(dataDir, f);
      if (fs.existsSync(file)) { fs.rmSync(file, { force: true }); n++; }
    }
    for (const b of this.listBackups()) {
      const file = path.join(this.backupDir, b.name);
      try {
        const obj = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
        if (!obj || !('leads' in obj)) continue;
        delete obj.leads;
        const st = fs.statSync(file);
        fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(obj)));
        fs.utimesSync(file, st.atime, st.mtime); // keep its date (the list is sorted by it)
        n++;
      } catch (_) { /* not ours */ }
    }
    return n;
  }

  /** Write a compressed backup. `force` makes an extra one even if today's exists. */
  backupNow(force, tag) {
    const day = new Date().toLocaleDateString('en-CA');
    let name = tag === 'wipe' ? `radyab-${day}-wipe-${Date.now() % 100000}.json.gz` : `radyab-${day}.json.gz`;
    if (!tag && fs.existsSync(path.join(this.backupDir, name))) {
      if (!force) return null;
      name = `radyab-${day}-${Date.now() % 100000}.json.gz`;
    }
    // ads and searches only: the leads live on the online panel, with its own backups
    const payload = JSON.stringify({ app: 'radyab', kind: 'backup', createdAt: Date.now(), db: this.db });
    fs.writeFileSync(path.join(this.backupDir, name), zlib.gzipSync(payload));
    for (const old of this.listBackups().slice(MAX_BACKUPS)) fs.rmSync(path.join(this.backupDir, old.name), { force: true });
    return name;
  }

  /** Replace all ad data with a backup (takes a fresh backup of the current data first). */
  restore(obj) {
    const db = obj && obj.db;
    if (!db || typeof db !== 'object' || typeof db.ads !== 'object' || typeof db.searches !== 'object') {
      throw new Error('این فایل پشتیبان ردیاب نیست');
    }
    this.backupNow(true);
    // the mark of the last «حذف همهٔ جستجوها» stays: the searches brought back are wanted again
    this.db = { ads: db.ads, searches: db.searches, version: (this.db.version || 0) + 1, wipedAt: this.db.wipedAt || 0, marketNames: this.db.marketNames, hostMarketNames: this.db.hostMarketNames };
    this.reclassifyAll();
    this.markAllChanged();
    this.flush();
    return Object.keys(this.db.ads).length;
  }

  addToSearch(key, token) {
    const s = this.db.searches[key] || (this.db.searches[key] = { tokens: [], createdAt: Date.now() });
    if (!s.tokens.includes(token)) { s.tokens.push(token); this.changes.searches = true; this.bump(); }
  }

  /** Every ad this saved search has found so far (newest first). */
  searchTokens(key) {
    const s = this.db.searches[key];
    return s ? s.tokens.slice() : [];
  }

  /** Daily automatic recheck settings of a saved search ({ on, hour, full }). */
  setAuto(key, auto) {
    const s = this.db.searches[key];
    if (!s) throw new Error('این جستجو پیدا نشد');
    s.auto = auto;
    this.changes.searches = true;
    this.bump();
    this.scheduleFlush();
    return s;
  }

  /**
   * The daily price check's switch and last check: a hidden saved search (see daily.js), made
   * once, switched off.
   */
  ensureDailyCheck() {
    const { DAILY_KEY } = require('./daily');
    if (this.db.searches[DAILY_KEY]) return;
    this.db.searches[DAILY_KEY] = { tokens: [], createdAt: Date.now(), auto: { on: true, hour: require('./daily').DEFAULT_HOUR, full: false }, criteria: { hidden: true, dailyCheck: {} } };
    this.changes.searches = true;
    this.scheduleFlush();
  }

  dailyCheck() { return this.db.searches[require('./daily').DAILY_KEY] || null; }

  /** Today's price check was lined up: { day, at, keys, idle, merged, by }. */
  markDailyCheck(info) {
    this.ensureDailyCheck();
    const s = this.dailyCheck();
    s.criteria = { hidden: true, dailyCheck: info };
    s.lastRunAt = info.at;
    this.changes.searches = true;
    this.bump();
    this.scheduleFlush();
  }

  /** Today's check of old ads (are they still on the site?) was lined up (daily.js verifyPlan). */
  markVerifyCheck(day) {
    this.ensureDailyCheck();
    this.dailyCheck().lastVerifyDay = day;
    this.scheduleFlush();
  }

  /** Today's re-check of followed-up ads with no saved search was lined up (daily.js trackPlan). */
  markTrackCheck(day) {
    this.ensureDailyCheck();
    this.dailyCheck().lastTrackDay = day;
    this.scheduleFlush();
  }

  /**
   * Daily cap of each site (ad pages a day), set in «تنظیمات». Kept as a hidden saved search, so
   * it reaches the online panel with the searches. Missing or odd values: DEFAULT_CAP.
   */
  caps() {
    const s = this.db.searches[CAPS_KEY];
    const c = (s && s.criteria && s.criteria.caps) || {};
    return Object.fromEntries(CAP_SITES.map((id) => [id, cleanCap(c[id])]));
  }

  capFor(site) { return this.caps()[site] || DEFAULT_CAP; }

  setCaps(caps) {
    const next = { ...this.caps() };
    for (const id of CAP_SITES) if (caps && caps[id] != null && caps[id] !== '') next[id] = cleanCap(caps[id]);
    this.db.searches[CAPS_KEY] = { tokens: [], createdAt: Date.now(), criteria: { hidden: true, caps: next } };
    this.changes.searches = true;
    this.bump();
    this.scheduleFlush();
    return next;
  }

  /** Remember that today's automatic check of this search was lined up. */
  markAutoRan(key, day) {
    const s = this.db.searches[key];
    if (!s) return;
    s.lastAutoDay = day;
    this.changes.searches = true;
    this.scheduleFlush();
  }

  /**
   * Delete one saved search: only the search itself goes (and, with `withRuns`, its run history).
   * No ad is ever deleted — the ads, their price history and follow-up stay for the price analysis,
   * like in deleteAllSearches. A backup is written first. `keyOf(criteria)` gives a run's search key.
   * Followed-up ads this search held are still re-checked once a day (see orphanTracked).
   * Returns { removedRuns, backup }.
   */
  deleteSearch(key, keyOf, { withRuns = false } = {}) {
    const s = this.db.searches[key];
    if (!s) throw new Error('این جستجو پیدا نشد');
    let backup = null;
    try { backup = this.backupNow(true); } catch (_) { /* the daily backup is still there */ }
    delete this.db.searches[key];
    const out = { removedRuns: 0, backup };
    if (withRuns) {
      const gone = this.gone();
      for (const f of fs.readdirSync(this.runsDir)) {
        if (!f.endsWith('.json')) continue;
        const id = f.replace(/\.json$/, '');
        const run = this.loadRun(id);
        let same = false;
        try { same = !!(run && keyOf && keyOf(run.criteria || {}) === key); } catch (_) { /* not this search */ }
        if (!same) continue;
        clearTimeout(this.timers.get(id));
        this.timers.delete(id);
        fs.rmSync(path.join(this.runsDir, f), { force: true });
        this.changes.runs.delete(id);
        gone.runs.push(id);
        out.removedRuns++;
      }
      gone.runs = gone.runs.slice(-500);
    }
    this.changes.searches = true;
    this.bump();
    this.flush();
    return out;
  }

  /** How many saved searches of yours there are (hidden entries not counted). */
  userSearchCount() {
    return Object.entries(this.db.searches).filter(([k, s]) => isUserSearch(k, s)).length;
  }

  /**
   * «حذف همهٔ جستجوها»: every saved search of yours made up to `at` goes (searches made after it
   * stay). Ads, their price history and follow-up stay as they are. Hidden entries (the daily
   * check's switch, the caps, Bama's prices) stay. With `withRuns`, the run history goes too.
   * A backup is written first, and `at` is kept (db.wipedAt): a search made before it that the
   * online panel still has is not taken back (see host bot_sync).
   * The caller makes sure no search is running (Cloud.wipeAll stops them first).
   */
  deleteAllSearches({ at = Date.now(), withRuns = false } = {}) {
    let backup = null;
    try { backup = this.backupNow(true, 'wipe'); } catch (_) { /* the daily backup is still there */ }
    let removed = 0;
    for (const [key, s] of Object.entries(this.db.searches)) {
      if (!isUserSearch(key, s) || (s.createdAt || 0) > at) continue;
      delete this.db.searches[key];
      removed++;
    }
    let removedRuns = 0;
    if (withRuns) {
      const gone = this.gone();
      for (const f of fs.readdirSync(this.runsDir)) {
        if (!f.endsWith('.json')) continue;
        const id = f.replace(/\.json$/, '');
        clearTimeout(this.timers.get(id));
        this.timers.delete(id);
        fs.rmSync(path.join(this.runsDir, f), { force: true });
        this.changes.runs.delete(id);
        gone.runs.push(id);
        removedRuns++;
      }
      gone.runs = gone.runs.slice(-500);
    }
    this.db.wipedAt = Math.max(this.db.wipedAt || 0, at);
    this.changes.searches = true;
    this.bump();
    this.flush();
    return { removed, removedRuns, backup };
  }

  /**
   * Saved searches brought back by a backup restored in the online panel: the ones missing here
   * are added (their ads that this PC does not know are left out). Returns how many were added.
   */
  mergeSearches(searches) {
    let added = 0;
    for (const [key, s] of Object.entries(searches || {})) {
      if (!s || typeof s !== 'object' || !isUserSearch(key, s) || this.db.searches[key]) continue;
      this.db.searches[key] = { ...s, tokens: (Array.isArray(s.tokens) ? s.tokens : []).filter((t) => this.db.ads[t]) };
      added++;
    }
    if (added) { this.changes.searches = true; this.bump(); this.scheduleFlush(); }
    return added;
  }

  /**
   * Ads you are following up that no saved search of yours holds any more (its search was
   * deleted, or all of them were): { site: [token…] }. They are re-checked once a day on their own
   * (see app.js trackCheck), so deleting searches never stops the follow-up checks.
   */
  orphanTracked() {
    const held = new Set();
    for (const [k, s] of Object.entries(this.db.searches)) if (isUserSearch(k, s)) for (const t of s.tokens || []) held.add(t);
    const out = {};
    for (const [t, rec] of Object.entries(this.db.ads)) {
      if (held.has(t) || !rec || !rec.post || rec.removed || !rec.crm || !CRM.ACTIVE_STAGES.includes(rec.crm.stage)) continue;
      const site = ['bama', 'hamrah', 'k45'].includes(rec.post.source) ? rec.post.source : 'divar';
      (out[site] || (out[site] = [])).push(t);
    }
    return out;
  }

  /** Deleted ads and runs the online panel has not heard about yet. */
  gone() {
    return this.db.gone || (this.db.gone = { ads: [], runs: [] });
  }

  /** The online panel has deleted these too. */
  clearGone(sent) {
    if (!sent || !this.db.gone) return;
    const ads = new Set(sent.ads); const runs = new Set(sent.runs);
    this.db.gone.ads = this.db.gone.ads.filter((t) => !ads.has(t));
    this.db.gone.runs = this.db.gone.runs.filter((id) => !runs.has(id));
    this.scheduleFlush();
  }

  /**
   * Bama's daily new-car prices. Kept as a hidden entry of the searches list, so they reach the
   * online panel the way searches already do (the panel takes them out of the list).
   */
  /**
   * The new-car history began in Nov 2026; the days before it are in the daily backups (each
   * holds that day's Bama list). Filled once, from the backups, for the days it lacks.
   */
  fillNewCarHistory() {
    const entry = this.db.searches[BAMA_PRICES_KEY];
    const bp = entry && entry.criteria && entry.criteria.bamaPrices;
    if (!bp) return;
    const history = { ...(bp.history || {}) };
    const before = Object.keys(history).length;
    const dir = path.join(this.dir, 'backups');
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => BACKUP_NAME_RE.test(f)); } catch (_) { /* none */ }
    for (const f of files) {
      const day = (f.match(/\d{4}-\d{2}-\d{2}/) || [])[0];
      if (!day || history[day]) continue;
      try {
        const b = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f))));
        const s = ((b.db && b.db.searches) || b.searches || {})[BAMA_PRICES_KEY];
        const old = s && s.criteria && s.criteria.bamaPrices;
        if (old && !old.partial && old.items && old.items.length >= 400) history[new Date(old.at).toLocaleDateString('en-CA')] = newCarDay(old.items);
      } catch (_) { /* a broken backup: skip it */ }
    }
    if (!bp.partial && bp.items && bp.items.length >= 400) history[new Date(bp.at).toLocaleDateString('en-CA')] = history[new Date(bp.at).toLocaleDateString('en-CA')] || newCarDay(bp.items);
    if (Object.keys(history).length === before) return;
    for (const d of Object.keys(history).sort().slice(0, -45)) delete history[d];
    bp.history = history;
    this.changes.searches = true;
  }

  setBamaPrices(items) {
    // A read cut short (stopped, or the page ended early) only renews the makes it reached; the
    // other makes keep yesterday's rows, so a partial list never wipes the full one.
    const old = this.db.searches[BAMA_PRICES_KEY];
    const oldItems = (old && old.criteria && old.criteria.bamaPrices && old.criteria.bamaPrices.items) || [];
    const seen = new Set(items.map((r) => r.make));
    // cut short: read again at the next Bama search (not «done for today»)
    const partial = oldItems.length > 0 && items.length < oldItems.length * 0.8;
    items = [...items, ...oldItems.filter((r) => !seen.has(r.make))];
    // one number a model a day, for «تحلیل بازار» (market.js): the last 45 days
    const history = { ...((old && old.criteria && old.criteria.bamaPrices && old.criteria.bamaPrices.history) || {}) };
    if (!partial) history[new Date().toLocaleDateString('en-CA')] = newCarDay(items);
    for (const d of Object.keys(history).sort().slice(0, -45)) delete history[d];
    this.db.searches[BAMA_PRICES_KEY] = { tokens: [], createdAt: Date.now(), criteria: { hidden: true, bamaPrices: { at: Date.now(), items, partial, history } } };
    this.changes.searches = true;
    this.bump();
    this.scheduleFlush();
  }

  bamaPricesAt() {
    const s = this.db.searches[BAMA_PRICES_KEY];
    const bp = s && s.criteria && s.criteria.bamaPrices;
    // a list read only partly (or saved short before this check existed): due again
    if (!bp || bp.partial || (bp.items || []).length < 400) return 0;
    return bp.at || 0;
  }

  /** What a «تکمیل آمار» run left on its search: { at, reason: 'enough' | 'none' | 'some', n } (src/fill.js). */
  setFillState(key, st) {
    const s = this.db.searches[key];
    if (!s) return;
    s.fill = st;
    this.changes.searches = true;
    this.bump();
    this.scheduleFlush();
  }

  touchSearch(key, criteria) {
    const s = this.db.searches[key] || (this.db.searches[key] = { tokens: [], createdAt: Date.now() });
    // what only one run needs (the daily check's extras) is not kept with the search
    const { daily, trackKeys, ...rest } = criteria;
    s.criteria = { ...rest, recheckAll: false, auto: false };
    s.lastRunAt = Date.now();
    // started by hand (not by a daily check): the search is in use
    if (!criteria.auto) s.lastHandAt = s.lastRunAt;
    this.changes.searches = true;
    this.bump();
    this.scheduleFlush();
  }

  scheduleFlush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), 1500);
  }

  flush() {
    clearTimeout(this.flushTimer);
    writeJson(this.adsFile, this.db);
  }
}

module.exports = { Store, LIFE_KEY, CAPS_KEY, CAP_SITES, DEFAULT_CAP, isUserSearch, WIPE_LABEL };
