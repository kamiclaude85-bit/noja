/*
 * Connection to the online panel (e.g. https://radyab.car-gozin.com).
 *
 * Every ~20 seconds the bot on this PC checks in with the host:
 *   - sends what changed here: ads it read (and their follow-up, if changed here),
 *     saved searches, bot runs, its state (busy / today's count), messages for the phone;
 *   - gets back: follow-up changes made in the online panel (the newer change wins),
 *     searches you asked for on the phone, and run commands (stop / pause / …).
 * The Divar account and Chrome never leave this PC.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { cleanCriteria } = require('./server');
const P = require('./parser');

const SYNC_EVERY = 20000;
// «کاری برای من هست؟» (/bot/poll): a tiny request between the full check-ins
const POLL_FAST = 3000; // a search is running, or someone used the panel in the last 2 minutes
const POLL_SLOW = 10000;
const BATCH = 150; // ads per request, so the first full upload is sent in parts

/**
 * POST JSON over a fresh connection, with up to 30 s to connect. (Node's fetch gives up
 * connecting after 10 s and reuses idle connections that the network may have dropped;
 * from Iran a new connection to the host sometimes takes ~10 s.) Returns a fetch-like response.
 */
function postJson(url, { headers = {}, body = '', timeout = 60000 } = {}) {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const req = mod.request(u, {
      method: 'POST', agent: false, timeout: 30000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json: async () => JSON.parse(text) });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    const all = setTimeout(() => req.destroy(new Error('timeout')), timeout);
    req.on('close', () => clearTimeout(all));
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * GET the same way as postJson (Node's own https, a fresh connection each time): on some PCs
 * Node's fetch() to the host fails («fetch failed») while this always works (seen on the
 * laptop in Nov 2026: its update checks failed, its syncs did not).
 */
function getRaw(url, { headers = {}, timeout = 60000 } = {}) {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const req = mod.request(u, { method: 'GET', agent: false, timeout: 30000, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, buffer: buf, json: async () => JSON.parse(buf.toString('utf8')) });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    const all = setTimeout(() => req.destroy(new Error('timeout')), timeout);
    req.on('close', () => clearTimeout(all));
    req.on('error', reject);
    req.end();
  });
}

/** Any request with a JSON body (or none) over a fresh connection, like postJson. */
function requestJson(method, url, { headers = {}, body = null, timeout = 60000 } = {}) {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? require('node:https') : require('node:http');
  const data = body == null ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = mod.request(u, {
      method, agent: false, timeout: 30000,
      headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = {};
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (_) { json = {}; }
        resolve({ status: res.statusCode, json });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    const all = setTimeout(() => req.destroy(new Error('timeout')), timeout);
    req.on('close', () => clearTimeout(all));
    req.on('error', reject);
    req.end(data || undefined);
  });
}

/** What of a run shows in the online list: when it changes after being sent, it must be sent again. */
function runSig(run) {
  return [run.status, run.finishedAt || 0, Object.keys(run.posts || {}).length, (run.items || []).length, (run.stats && run.stats.newAds) || 0].join('|');
}

class Cloud {
  // ---------- «پیگیری لید»: the leads live on the host only ----------
  /**
   * The bot's own lead requests, with the bot key: GET leads/match-feed (no names or phones) and
   * POST leads/matches. { status, json }. Throws (offline) when the panel is not set up or out of reach.
   * Nothing a lead says is written to this PC's disk.
   */
  async leadCall(method, pathname, body) {
    if (!this.enabled) { const e = new Error('پنل آنلاین وصل نیست.'); e.offline = true; throw e; }
    const url = `${this.cfg.url}api/${pathname.replace(/^\/+/, '')}`;
    const headers = { 'x-radyab-key': this.cfg.key };
    try {
      if (this.fetch) {
        const r = await this.fetch(url, { method, headers: body == null ? headers : { ...headers, 'content-type': 'application/json' }, body: body == null ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) });
        return { status: r.status, json: await r.json().catch(() => ({})) };
      }
      return await requestJson(method, url, { headers, body, timeout: 60000 });
    } catch (err) {
      const e = new Error('پنل آنلاین در دسترس نیست (اینترنت یا هاست).');
      e.offline = true;
      throw e;
    }
  }

  /** Sends one file of the daily story to the online panel (see host /api/bot/story). */
  async uploadStoryFile(day, name, buf) {
    if (!this.enabled) return false;
    const url = `${this.cfg.url}api/bot/story?${new URLSearchParams({ day, name })}`;
    const headers = { 'content-type': 'application/octet-stream', 'x-radyab-key': this.cfg.key };
    const res = this.fetch
      ? await this.fetch(url, { method: 'POST', headers, body: buf, signal: AbortSignal.timeout(120000) })
      : await postJson(url, { headers, body: buf, timeout: 120000 });
    if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(b.error || `پاسخ پنل: ${res.status}`); }
    return true;
  }

  /** The refreshed car list (catalogrefresh.js) for the online panel (see host /api/bot/catalog). */
  async uploadCatalog(data) {
    if (!this.enabled) return false;
    const url = `${this.cfg.url}api/bot/catalog`;
    const headers = { 'content-type': 'application/json', 'x-radyab-key': this.cfg.key };
    const body = Buffer.from(JSON.stringify(data));
    const res = this.fetch
      ? await this.fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(120000) })
      : await postJson(url, { headers, body, timeout: 120000 });
    if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(b.error || `پاسخ پنل: ${res.status}`); }
    return true;
  }

  // ---------- remote update (updater.js) ----------
  /** GET from the online panel with the bot key; tried 3 times, like the sync. */
  async botGet(pathname, timeout) {
    const url = `${this.cfg.url}${pathname}`;
    const headers = { 'x-radyab-key': this.cfg.key };
    let res;
    for (let attempt = 1; ; attempt++) {
      try {
        if (this.fetch) {
          const r = await this.fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
          const buf = Buffer.from(await r.arrayBuffer());
          res = { ok: r.ok, status: r.status, buffer: buf, json: async () => JSON.parse(buf.toString('utf8')) };
        } else res = await getRaw(url, { headers, timeout });
        break;
      } catch (e) {
        if (attempt >= 3) throw new Error('اتصال به پنل آنلاین برای آپدیت برقرار نشد؛ کمی بعد دوباره امتحان می‌شود');
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
    if (!res.ok) { const b = await res.json().catch(() => ({})); throw new Error(b.error || `پاسخ پنل: ${res.status}`); }
    return res;
  }

  /** The newest bot package on the online panel: { version, sha256, size, at } (version null if none). */
  async botRelease() {
    if (!this.enabled) return null;
    return (await this.botGet('api/bot/release', 30000)).json();
  }

  async botReleaseZip() {
    return (await this.botGet('api/bot/release/zip', 180000)).buffer;
  }

  constructor({ store, scanner, context, dataDir, log = () => {}, fetchImpl }) {
    this.store = store;
    this.scanner = scanner;
    this.context = context;
    this.log = log;
    this.fetch = fetchImpl;
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'settings.json');
    this.stateFile = path.join(dataDir, 'cloud-state.json');
    this.cfg = { url: '', key: '' };
    try { this.cfg = { ...this.cfg, ...(JSON.parse(fs.readFileSync(this.file, 'utf8')).cloud || {}) }; } catch (_) { /* none */ }
    this.st = { cursor: 0, uploaded: false };
    try { this.st = { ...this.st, ...JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) }; } catch (_) { /* none */ }
    this.events = [];   // messages for the phone, delivered by the host
    // Searches from the phone waiting for the bot to be free (kept on disk, so a restart does not lose them).
    this.pending = Array.isArray(this.st.pending) ? this.st.pending : [];
    this.status = { lastSyncAt: null, lastError: null };
    this.timer = null;
    this.running = false;
  }

  get enabled() { return !!(this.cfg.url && this.cfg.key); }

  publicSettings() {
    return {
      url: this.cfg.url,
      hasKey: !!this.cfg.key,
      key: this.cfg.key ? `••••${this.cfg.key.slice(-4)}` : '',
      connected: this.enabled && !!this.status.lastSyncAt && !this.status.lastError,
      lastSyncAt: this.status.lastSyncAt,
      lastError: this.status.lastError,
      pending: this.pending.length,
    };
  }

  /** Save the address and key (from the PC panel), then connect right away. */
  async configure({ url, key }) {
    let u = String(url == null ? this.cfg.url : url).trim();
    if (u) {
      if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
      let parsed;
      try { parsed = new URL(u); } catch (_) { throw new Error('نشانی پنل درست نیست.'); }
      const local = /^(localhost|127\.0\.0\.1)$/.test(parsed.hostname);
      if (parsed.protocol !== 'https:' && !local) throw new Error('نشانی پنل باید با https شروع شود.');
      u = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}/`;
    }
    const k = key == null || key === '' ? this.cfg.key : String(key).trim();
    if (k && !/^rk_[a-f0-9]{40}$/.test(k)) throw new Error('کلید ربات درست نیست؛ باید با rk_ شروع شود (از صفحهٔ راه‌اندازی پنل).');
    const changedTarget = u !== this.cfg.url;
    this.cfg = { url: u, key: u ? k : '' };
    let all = {};
    try { all = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (_) { /* none */ }
    all.cloud = this.cfg;
    fs.writeFileSync(this.file, JSON.stringify(all, null, 2));
    if (changedTarget) { this.saveState({ cursor: 0, uploaded: false }); this.markedAll = false; }
    this.status = { lastSyncAt: null, lastError: null };
    if (this.enabled) await this.sync();
    this.start();
    return this.publicSettings();
  }

  saveState(patch) {
    this.st = { ...this.st, ...patch };
    try { fs.writeFileSync(this.stateFile, JSON.stringify(this.st)); } catch (e) { this.log(e); }
  }

  start() {
    clearInterval(this.timer);
    if (!this.enabled) return;
    this.timer = setInterval(() => { this.sync().catch(() => {}); }, SYNC_EVERY);
    this.timer.unref();
    this.pollLater(POLL_FAST);
  }

  stop() { clearInterval(this.timer); clearTimeout(this.pollTimer); this.timer = null; this.stopped = true; }

  pollLater(ms) {
    this.stopped = false;
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => this.poll().then((next) => { if (!this.stopped) this.pollLater(next); }), ms);
    if (this.pollTimer.unref) this.pollTimer.unref();
  }

  /**
   * One light check: is a command or a search waiting on the panel? While someone watches, the
   * state of the running searches goes with it when it changed. Returns when to ask again.
   */
  async poll() {
    const busy = !!(this.scanner && this.scanner.busy);
    try {
      const live = busy ? this.scanner.runs : [];
      const ids = live.map((r) => r.id);
      const runs = this.watching ? live.map((r) => ({ id: r.id, status: r.status, message: r.message, activity: r.activity, waitUntil: r.waitUntil, toVisit: r.toVisit, stats: r.stats })) : [];
      const sig = JSON.stringify(runs);
      const url = `${this.cfg.url}api/bot/poll`;
      const headers = { 'x-radyab-key': this.cfg.key };
      const payload = { state: { busy: ids[0] || null, busyAll: ids }, runs: sig === this.pollSig ? [] : runs };
      const res = this.fetch
        ? await this.fetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) })
        : await postJson(url, { headers, body: JSON.stringify(payload), timeout: 15000 });
      if (res.status === 404) return 5 * 60000; // an older panel: only the full check-ins
      if (!res.ok) return POLL_SLOW;
      const body = await res.json().catch(() => ({}));
      this.pollSig = sig;
      this.watching = !!body.watching;
      if (Number(body.work) > 0) await this.sync();
    } catch (_) { return POLL_SLOW; } // the host is away: the full check-in reports it
    return busy || this.watching ? POLL_FAST : POLL_SLOW;
  }

  /** Check in again in a moment (after a command, or when a search changes state). */
  syncSoon(ms = 1500) {
    if (!this.enabled) return;
    clearTimeout(this.soon);
    this.soon = setTimeout(() => {
      if (this.running) { this.syncSoon(1000); return; } // one is on its way: again after it
      this.sync().catch(() => {});
    }, ms);
  }

  /** A message for the phone (run finished, captcha…); the host sends it with its settings. */
  forward(msg) {
    if (!this.enabled) return false;
    this.events.push(msg);
    clearTimeout(this.soon);
    this.soon = setTimeout(() => this.sync().catch(() => {}), 1500);
    return true;
  }

  // ---------- one check-in ----------
  buildPayload() {
    const s = this.store;
    const ch = s.changes;
    if (!this.st.uploaded && !this.markedAll) { s.markAllChanged(); this.markedAll = true; }
    const tokens = Array.from(new Set([...ch.ads, ...ch.crm])).slice(0, BATCH);
    const ads = [];
    for (const t of tokens) {
      const rec = s.db.ads[t];
      if (!rec) continue;
      const a = {
        token: t, post: rec.post || null, removed: rec.removed || null,
        firstSeenAt: rec.firstSeenAt || null, lastReadAt: rec.lastReadAt || null, priceHistory: rec.priceHistory || [],
      };
      if (rec.lastSeenAt) a.lastSeenAt = rec.lastSeenAt;
      if (ch.crm.has(t) && rec.crm) a.crm = rec.crm;
      ads.push(a);
    }
    const runs = [];
    const runSigs = {};
    // 5 at a time; a run whose file is gone (only the newest 30 are kept) is dropped from the
    // list — left in, a few of them held the first places and no run went up (Nov 2026)
    for (const id of Array.from(ch.runs)) {
      if (runs.length >= 5) break;
      const run = this.scanner.runById(id) || s.loadRun(id);
      if (run) { runs.push(this.slimRun(run)); runSigs[id] = runSig(run); }
      else ch.runs.delete(id);
    }
    // ads seen in a list (not opened): only their time goes up, as a small {token: time} list
    const seenTokens = Array.from(ch.seen.keys()).filter((t) => !tokens.includes(t)).slice(0, 1500);
    const seen = {};
    for (const t of seenTokens) seen[t] = ch.seen.get(t);
    const busy = this.scanner.busy && this.scanner.current ? this.scanner.current.id : null;
    const busyAll = this.scanner.runs.map((r) => r.id);
    // Ads and runs deleted here («حذف جستجو»), so the online panel deletes them too.
    const g = s.gone();
    const gone = { ads: g.ads.filter((t) => !s.db.ads[t]).slice(0, 500), runs: g.runs.slice(0, 100) };
    const hasGone = gone.ads.length || gone.runs.length;
    return {
      payload: {
        since: this.st.cursor,
        state: { busy, busyAll, busyKey: this.busyKey(), busyKeys: this.scanner.runs.map((r) => { try { return require('./scanner').searchKey(r.criteria); } catch (_) { return null; } }).filter(Boolean), loggedIn: this.loggedIn == null ? null : this.loggedIn, update: this.updater ? this.updater.status() : null, today: s.dailyCount(), todayBy: s.dailyCounts(), dailyLimit: this.dailyLimit || 2000, pending: this.pending.length,
          queue: this.pending.slice(0, 40).map((c) => ({ id: c.qid, createdAt: c.queuedAt, criteria: c })) },
        ads,
        gone: hasGone ? gone : undefined,
        seen: seenTokens.length ? seen : undefined,
        // the last «حذف همهٔ جستجوها» done here: the panel takes back no search made before it
        wipedAt: s.db.wipedAt || 0,
        searches: ch.searches ? s.db.searches : undefined,
        runs,
        events: this.events.slice(),
        // errors of this bot, already cleaned (src/errlog.js): the online panel's error log
        errors: this.errq && this.errq.peek(20).length ? this.errq.peek(20) : undefined,
      },
      sent: { tokens, seenTokens, runs: runs.map((r) => r.id), runSigs, searches: ch.searches, events: this.events.length, errors: this.errq ? this.errq.peek(20).length : 0, gone: hasGone ? gone : null },
    };
  }

  /** The saved search being run right now (or null). */
  busyKey() {
    if (!this.scanner.busy || !this.scanner.current || !this.scanner.current.criteria) return null;
    try { return require('./scanner').searchKey(this.scanner.current.criteria); } catch (_) { return null; }
  }

  /** Take a deleted search out of the waiting line. */
  dropKey(key) {
    const { searchKey } = require('./scanner');
    this.pending = this.pending.filter((c) => { try { return searchKey(c) !== key; } catch (_) { return true; } });
    this.saveState({ pending: this.pending });
  }

  /** «حذف جستجو» asked for in the online panel; waits if that search is running right now. */
  deleteSearch(key, withRuns = false) {
    if (this.busyKey() === key) {
      // kept on disk as { key, withRuns } (older files hold the bare key)
      const later = (this.st.delLater || []).filter((d) => (typeof d === 'string' ? d : d.key) !== key);
      later.push({ key, withRuns: !!withRuns });
      this.saveState({ delLater: later });
      return;
    }
    try { this.store.deleteSearch(key, require('./scanner').searchKey, { withRuns: !!withRuns }); } catch (_) { /* already gone */ }
    this.dropKey(key);
  }

  /**
   * «حذف همهٔ جستجوها», from the PC panel or from the online panel (a 'wipe' command).
   * w: { at, withRuns, by, from: 'laptop' | 'online' }. Every saved search made up to `at` goes,
   * and the waiting line is emptied; ads and follow-up stay. A search running now is stopped
   * first (it finishes the ad it has open); the deletion waits for it (kept on disk, so a restart
   * does not lose it). Returns { removed, count, waiting, already }.
   */
  wipeAll(w = {}) {
    // one already waiting: the later of the two marks counts
    const at = Math.max(Number(w.at) || Date.now(), this.st.wipeLater ? this.st.wipeLater.at : 0);
    if (at <= (this.store.db.wipedAt || 0) && !this.st.wipeLater) return { removed: 0, count: 0, already: true };
    const job = { at, withRuns: !!w.withRuns, by: String(w.by || '').slice(0, 60), from: w.from === 'online' ? 'online' : 'laptop', askedAt: Date.now() };
    const count = this.store.userSearchCount();
    this.pending = [];
    this.saveState({ pending: [], delLater: [], wipeLater: job });
    const running = this.scanner.runs;
    for (const r of running) this.scanner.control(r.id, 'stop');
    if (this.scanner.busy) { this.waitWipe(); return { removed: 0, count, waiting: true }; }
    return { ...this.finishWipe(), count };
  }

  waitWipe() {
    clearInterval(this.wipeTimer);
    this.wipeTimer = setInterval(() => { if (!this.scanner.busy) this.finishWipe(); }, 1000);
    if (this.wipeTimer.unref) this.wipeTimer.unref();
  }

  /** The deletion asked for by wipeAll, once no search is running. */
  finishWipe() {
    const w = this.st.wipeLater;
    clearInterval(this.wipeTimer);
    this.wipeTimer = null;
    if (!w) return { removed: 0 };
    if (this.scanner.busy) { this.waitWipe(); return { removed: 0, waiting: true }; }
    const r = this.store.deleteAllSearches({ at: w.at, withRuns: w.withRuns });
    // asked for by hand after the deletion was: kept (the automatic ones were for deleted searches)
    this.pending = this.pending.filter((c) => !c.auto && (c.queuedAt || 0) > w.askedAt);
    this.saveState({ pending: this.pending, wipeLater: null });
    const where = w.from === 'online' ? 'پنل آنلاین' : 'پنل لپ‌تاپ';
    this.log(`[radyab] حذف همهٔ جستجوها: ${r.removed} جستجو${w.withRuns ? ` و ${r.removedRuns} اجرا` : ''} پاک شد — از ${where}${w.by ? ` (${w.by})` : ''}، ${new Date(w.askedAt).toISOString()}؛ پشتیبان: ${r.backup || '—'}`);
    if (this.onWipe) { try { this.onWipe({ ...w, ...r, doneAt: Date.now() }); } catch (e) { this.log(e); } }
    this.syncSoon();
    return { removed: r.removed, removedRuns: r.removedRuns, backup: r.backup };
  }

  /** Deletions that were waiting for their search to finish. */
  deleteWaiting() {
    const later = this.st.delLater || [];
    if (!later.length) return;
    this.saveState({ delLater: [] });
    for (const d of later) this.deleteSearch(typeof d === 'string' ? d : d.key, typeof d === 'string' ? true : !!d.withRuns);
  }

  /** Ads in a run are sent separately; the run itself only keeps what belongs to it. */
  slimRun(run) {
    const posts = {};
    for (const [t, p] of Object.entries(run.posts || {})) {
      posts[t] = this.store.db.ads[t] && this.store.db.ads[t].post
        ? { token: t, order: p.order, isNew: p.isNew, priceChange: p.priceChange || null, removed: p.removed || null, firstSeenAt: p.firstSeenAt || null }
        : p;
    }
    return { ...run, posts };
  }

  async sync() {
    if (!this.enabled || this.running) return false;
    this.running = true;
    this.startPending(); // searches from the phone start when the bot is free, even if the host is slow to answer
    try {
      if (this.context) {
        const { isLoggedIn } = require('./scanner');
        this.loggedIn = await isLoggedIn(this.context).catch(() => null);
      }
      this.deleteWaiting();
      const { payload, sent } = this.buildPayload();
      const body1 = JSON.stringify(payload);
      // A new connection to the host sometimes times out; try again right away before giving up.
      let res;
      for (let attempt = 1; ; attempt++) {
        try {
          const url = `${this.cfg.url}api/bot/sync`;
          res = this.fetch
            ? await this.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-radyab-key': this.cfg.key }, body: body1, signal: AbortSignal.timeout(60000) })
            : await postJson(url, { headers: { 'x-radyab-key': this.cfg.key }, body: body1 });
          break;
        } catch (netErr) {
          if (attempt >= 3) throw new Error('اتصال به پنل آنلاین برقرار نشد (اینترنت یا هاست). ربات کمی بعد دوباره امتحان می‌کند.');
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `پاسخ پنل: ${res.status}`);

      // Only now forget what was sent (a failed request is simply sent again next time).
      const ch = this.store.changes;
      for (const t of sent.tokens) { ch.ads.delete(t); ch.crm.delete(t); ch.seen.delete(t); }
      for (const t of sent.seenTokens || []) ch.seen.delete(t);
      // A run that changed while the request was on its way (it finished: «تمام شد») stays in the list, so its last state is sent next time.
      for (const id of sent.runs) {
        if (this.scanner.runById(id)) continue;
        const now = sent.runSigs && sent.runSigs[id] ? this.store.loadRun(id) : null;
        if (now && runSig(now) !== sent.runSigs[id]) continue;
        ch.runs.delete(id);
      }
      if (sent.searches) ch.searches = false;
      if (sent.gone && body.gone) this.store.clearGone(sent.gone); // an older panel does not answer: keep them for later
      this.events.splice(0, sent.events);
      if (this.errq && sent.errors) this.errq.drop(sent.errors);
      if (!ch.ads.size && !ch.crm.size && !this.st.uploaded) this.saveState({ uploaded: true });

      if (Array.isArray(body.marketNames)) this.store.setHostMarketNames(body.marketNames);
      for (const { token, crm } of body.crm || []) this.store.setCrmFromHost(token, crm);
      for (const q of body.queue || []) this.take(q);
      if ((body.queue || []).length) this.syncSoon(800); // the panel sees the result at once
      // a deletion of all searches in the online panel whose command did not reach us (lost reply)
      if ((Number(body.wipedAt) || 0) > (this.store.db.wipedAt || 0) && !this.st.wipeLater) {
        this.wipeAll({ at: Number(body.wipedAt), from: 'online', by: 'همگام‌سازی' });
      }
      this.saveState({ cursor: body.cursor || this.st.cursor });
      this.status = { lastSyncAt: Date.now(), lastError: null };
      this.startPending();
      // More to upload (first connection): continue right away.
      if (ch.ads.size || ch.crm.size || ch.seen.size) setTimeout(() => this.sync().catch(() => {}), 500);
      return true;
    } catch (e) {
      this.status = { lastSyncAt: this.status.lastSyncAt, lastError: String(e && e.message ? e.message : e) };
      return false;
    } finally {
      this.running = false;
    }
  }

  /** A search or a command from the phone. */
  /** Add searches to the waiting line (phone, «خرید با بودجه»). Returns how many are waiting. */
  enqueue(list) {
    for (const c of list) {
      if (c.fill) { this.enqueueFill(c); continue; }
      const bad = P.priceError(c); // old saved, daily and lead searches too
      if (bad) { this.log(`search not queued «${c.query || ''}»: ${bad}`); continue; }
      if (c.lead) {
        // a lead's search goes ahead of the daily automatic price-check items
        const i = this.pending.findIndex((x) => x.auto);
        this.pending.splice(i < 0 ? this.pending.length : i, 0, { ...c, qid: Math.random().toString(36).slice(2, 10), queuedAt: Date.now() });
        continue;
      }
      this.pending.push({ ...c, qid: Math.random().toString(36).slice(2, 10), queuedAt: Date.now() });
    }
    this.saveState({ pending: this.pending });
    setTimeout(() => this.startPending(), 500);
    return this.pending.length;
  }

  /**
   * «تکمیل آمار این مدل» (src/fill.js): one saved search per model + trim + year, never two equal ones.
   * An equal search that is waiting only moves up; one that exists (made by hand) is the one that runs.
   * It goes before the ordinary line only while its site's daily cap has room. Returns
   * 'queued' | 'running' | 'rest' (found nothing new in the last 7 days; `fillForce` runs it anyway).
   */
  enqueueFill(c) {
    const F = require('./fill');
    const { searchKey } = require('./scanner');
    const { siteOf } = require('./pool');
    const { isUserSearch } = require('./store');
    const crit = cleanCriteria(F.criteriaOf(c.fill)); // the same cleaning as every search
    const eq = F.equalKeys(crit, searchKey);
    const site = siteOf(crit);
    const room = this.store.dailyCount(site) < this.store.capFor(site);
    const put = (item) => { if (room) this.pending.unshift(item); else this.pending.push(item); };
    const waiting = this.pending.findIndex((x) => { try { return eq.has(searchKey(x)); } catch (_) { return false; } });
    if (waiting >= 0) {
      const [item] = this.pending.splice(waiting, 1);
      put(item);
      this.saveState({ pending: this.pending });
      return 'queued';
    }
    if (this.scanner.runs.some((r) => { try { return eq.has(searchKey(r.criteria)); } catch (_) { return false; } })) return 'running';
    const key = Array.from(eq).find((k) => this.store.db.searches[k] && isUserSearch(k, this.store.db.searches[k]));
    let run = crit;
    if (key) {
      const s = this.store.db.searches[key];
      if (s.criteria && s.criteria.fill) {
        if (!c.fillForce && F.resting(s.fill)) return 'rest';
      } else {
        run = { ...s.criteria }; // a search made by hand, the same one: it runs, as it is
      }
    }
    put({ ...run, qid: Math.random().toString(36).slice(2, 10), queuedAt: Date.now() });
    this.saveState({ pending: this.pending });
    setTimeout(() => this.startPending(), 500);
    return 'queued';
  }

  dequeue(qid) {
    this.pending = this.pending.filter((c) => c.qid !== qid);
    this.saveState({ pending: this.pending });
    this.syncSoon();
  }

  /** Change the order of the waiting searches: to = 'top' | 'up' | 'down'. */
  moveQueued(qid, to) {
    const i = this.pending.findIndex((c) => c.qid === qid);
    if (i < 0) return false;
    const [item] = this.pending.splice(i, 1);
    const at = to === 'top' ? 0 : to === 'up' ? Math.max(0, i - 1) : Math.min(this.pending.length, i + 1);
    this.pending.splice(at, 0, item);
    this.saveState({ pending: this.pending });
    this.syncSoon();
    return true;
  }

  /** Empty the waiting list. */
  clearQueue() {
    this.pending = [];
    this.saveState({ pending: this.pending });
    this.syncSoon();
  }

  /** «پایان» on a search that is part of a batch stops the rest of that batch too. */
  dropBatch(batch) {
    if (!batch) return;
    this.pending = this.pending.filter((c) => c.batch !== batch);
    this.saveState({ pending: this.pending });
  }

  take(q) {
    if (q.kind === 'scan') {
      this.enqueue([cleanCriteria(q.body || {})]);
    } else if (q.kind === 'auto') {
      // Daily automatic check switched on/off in the online panel.
      const { cleanAuto } = require('./daily');
      try { this.store.setAuto(String((q.body || {}).key || ''), cleanAuto(q.body)); } catch (_) { /* search gone */ }
      this.syncSoon();
    } else if (q.kind === 'caps') {
      // daily cap of each site, changed in the online panel
      this.store.setCaps(q.body || {});
      this.syncSoon();
    } else if (q.kind === 'daily') {
      // «بررسی قیمت همین حالا» in the online panel
      if (this.dailyNow) this.dailyNow('hand');
    } else if (q.kind === 'del') {
      // «حذف جستجو» in the online panel.
      this.deleteSearch(String((q.body || {}).key || ''), !!(q.body || {}).withRuns);
      this.syncSoon();
    } else if (q.kind === 'life') {
      // how long an ad is «فعال» / «قدیمی», changed in the online panel
      this.store.setLife(q.body || {});
      this.syncSoon();
    } else if (q.kind === 'wipe') {
      // «حذف همهٔ جستجوها» in the online panel
      const b = q.body || {};
      this.wipeAll({ at: b.at, withRuns: !!b.withRuns, by: b.by, from: 'online' });
      this.syncSoon();
    } else if (q.kind === 'searches') {
      // a backup restored in the online panel brought saved searches back
      this.store.mergeSearches((q.body || {}).searches);
      this.syncSoon();
    } else if (q.kind === 'queue') {
      // order / remove waiting searches from the online panel
      const { qid, action, to } = q.body || {};
      if (action === 'remove') this.dequeue(String(qid || ''));
      else if (action === 'move') this.moveQueued(String(qid || ''), to);
      else if (action === 'clear') this.clearQueue();
    } else if (q.kind === 'cmd') {
      const { runId, action } = q.body || {};
      if (['continue', 'pause', 'resume', 'stop', 'cancel'].includes(action) && this.scanner.control(runId, action)) {
        this.syncSoon(); // let the panel see the change right away
      }
    }
  }

  startPending() {
    // The first waiting search of each site whose bot is free starts: a Divar search and a Bama
    // search can run together; within one site the order is kept.
    if (this.st.wipeLater) return; // all searches are being deleted: nothing new starts
    let started = false;
    const { SITE_IDS, siteOf } = require('./pool');
    for (const site of SITE_IDS) {
      const i = this.pending.findIndex((c) => siteOf(c) === site);
      if (i < 0 || !this.scanner.free(this.pending[i])) continue;
      // Daily cap reached: the rest waits until tomorrow (checked again every hour).
      const cap = this.store.capFor(site);
      if (this.store.dailyCount(site) >= cap) continue;
      try {
        this.scanner.start(this.pending[i]);
      } catch (e) { this.log(e); continue; } // not started: it stays in line
      this.pending.splice(i, 1);
      started = true;
    }
    if (started) this.saveState({ pending: this.pending });
  }
}

module.exports = { Cloud };
