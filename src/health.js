/*
 * The bot's own health check (Nov 2026: something got stuck almost every day and was only found
 * by hand). Every 2 minutes it looks at itself and fixes what it can:
 *   - a search that has not moved for 20 minutes (not resting, not waiting for you) is ended and
 *     the next one in line starts; if it does not end within 5 more minutes (Chrome hung), the
 *     bot restarts itself under the watchdog (boot.js);
 *   - searches waiting in line while their site is free and under its daily cap are started;
 *   - three searches in a row ending in an error, or a line that does not move: a message to you.
 * Every morning (from 9) it sends a short report of the day before.
 * The online panel itself tells you when the bot has not checked in for 15 minutes (host
 * notify.php), since a bot that is off cannot say so.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIN = 60 * 1000;
const STUCK_MS = 20 * MIN;
const CANCEL_GRACE_MS = 5 * MIN;
const QUEUE_STUCK_MS = 15 * MIN;
const REPORT_HOUR = 9;
const ERRORS_IN_A_ROW = 3;
const KEEP_DAYS = 14;
const MOVING = ['starting', 'collecting', 'reading'];
const SITE_FA = { divar: 'دیوار', bama: 'باما', hamrah: 'همراه مکانیک', k45: 'خودرو۴۵' };

const fa = (n) => Number(n || 0).toLocaleString('fa-IR');
const localDay = (t) => new Date(t).toLocaleDateString('en-CA');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };

class Health {
  /**
   * scanner: ScannerPool; cloud: Cloud (its waiting line); store: Store (daily caps);
   * send(kind, key, text, {urgent}): a message to the phone; restart(): restart under boot.js
   * (null when not supervised).
   */
  constructor({ dataDir, scanner, cloud, store, send, restart = null, now = () => Date.now(), log = () => {} }) {
    this.file = path.join(dataDir, 'health.json');
    this.scanner = scanner;
    this.cloud = cloud;
    this.store = store;
    this.send = send;
    this.restart = restart;
    this.now = now;
    this.log = log;
    this.watch = new Map(); // run id → { sig, since, cancelledAt }
    this.queueIdleSince = null;
    this.errorsInRow = 0;
    this.st = readJson(this.file) || { days: {}, reportedDay: '' };
    this.day().starts++;
    this.save();
  }

  save() {
    const days = Object.keys(this.st.days).sort();
    for (const d of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete this.st.days[d];
    try { fs.writeFileSync(this.file, JSON.stringify(this.st, null, 2)); } catch (e) { this.log(e); }
  }

  day(t = this.now()) {
    const d = localDay(t);
    if (!this.st.days[d]) this.st.days[d] = { starts: 0, runs: 0, done: 0, errors: 0, stopped: 0, newAds: 0, priceChanged: 0, repairs: [] };
    return this.st.days[d];
  }

  repaired(text) {
    const d = this.day();
    d.repairs.push({ at: this.now(), text });
    if (d.repairs.length > 50) d.repairs.splice(0, d.repairs.length - 50);
    this.save();
  }

  /**
   * «حذف همهٔ جستجوها» was done (Cloud.finishWipe): who, from where, when and how many are kept
   * in health.json (the last 20), next to the day's repairs.
   */
  noteWipe(w) {
    const entry = { at: w.doneAt || this.now(), askedAt: w.askedAt || null, from: w.from === 'online' ? 'online' : 'laptop', by: w.by || '',
      removed: w.removed || 0, removedRuns: w.removedRuns || 0, withRuns: !!w.withRuns, backup: w.backup || null };
    this.st.wipes = [...(this.st.wipes || []), entry].slice(-20);
    this.repaired(`حذف همهٔ جستجوها از ${entry.from === 'online' ? 'پنل آنلاین' : 'پنل لپ‌تاپ'}${entry.by ? ` (${entry.by})` : ''}: ${fa(entry.removed)} جستجو`);
  }

  /** A run ended (from the scanner's events). */
  runEnded(run, kind) {
    if (!['done', 'stopped', 'error'].includes(kind)) return;
    const d = this.day();
    const st = run.stats || {};
    d.runs++;
    if (kind === 'done') d.done++;
    else if (kind === 'error') d.errors++;
    else d.stopped++;
    d.newAds += st.newAds || 0;
    d.priceChanged += st.priceChanged || 0;
    this.watch.delete(run.id);
    this.save();
    if (kind === 'error') {
      this.errorsInRow++;
      if (this.errorsInRow === ERRORS_IN_A_ROW) {
        const msg = String(run.message || '').slice(0, 200);
        this.send('needsYou', `health:errors:${run.id}`, `⚠️ ردیاب: ${fa(ERRORS_IN_A_ROW)} جستجو پشت سر هم با خطا تمام شد.\nآخرین خطا: ${msg}`);
      }
    } else if (kind === 'done') this.errorsInRow = 0;
  }

  /** Every 2 minutes. */
  async check() {
    const now = this.now();
    await this.checkRuns(now);
    this.checkQueue(now);
    await this.morningReport(now);
  }

  async checkRuns(now) {
    const live = new Set();
    for (const run of this.scanner.runs) {
      live.add(run.id);
      const sig = [run.status, (run.items || []).length, Object.keys(run.posts || {}).length, run.message || '', run.activity || ''].join('|');
      const w = this.watch.get(run.id);
      // resting between ads, or waiting for you (captcha, sign-in, «مکث»): not stuck
      const resting = (run.waitUntil && run.waitUntil > now) || !MOVING.includes(run.status);
      if (!w || w.sig !== sig || resting) {
        if (w && w.cancelledAt && w.sig !== sig) w.cancelledAt = null;
        this.watch.set(run.id, { sig, since: now, cancelledAt: w && w.sig === sig ? w.cancelledAt : null });
        continue;
      }
      const q = (run.criteria && run.criteria.query) || 'جستجو';
      if (!w.cancelledAt && now - w.since >= STUCK_MS) {
        w.cancelledAt = now;
        this.scanner.control(run.id, 'cancel');
        this.repaired(`جستجوی «${q}» ۲۰ دقیقه جلو نرفته بود؛ بسته شد`);
        this.log(`health: run ${run.id} stuck, cancelled`);
      } else if (w.cancelledAt && now - w.cancelledAt >= CANCEL_GRACE_MS) {
        this.watch.delete(run.id);
        if (this.restart) {
          this.repaired(`جستجوی «${q}» بسته نشد (کروم جواب نمی‌داد)؛ ربات از نو روشن شد`);
          this.log('health: run would not end, restarting');
          await this.restart();
        } else {
          this.send('needsYou', `health:hung:${run.id}`, `⚠️ ردیاب: جستجوی «${q}» گیر کرده و بسته نمی‌شود. لطفاً ربات را یک بار ببندید و دوباره باز کنید.`, { urgent: true });
        }
      }
    }
    for (const id of this.watch.keys()) if (!live.has(id)) this.watch.delete(id);
  }

  /** Searches in line whose site is free and under its cap: started; a line that still does not move, told. */
  checkQueue(now) {
    const pending = (this.cloud && this.cloud.pending) || [];
    const { siteOf } = require('./pool');
    const ready = pending.filter((c) => {
      const site = siteOf(c);
      return this.scanner.free(c) && this.store.dailyCount(site) < this.store.capFor(site);
    });
    if (!ready.length) { this.queueIdleSince = null; return; }
    if (this.queueIdleSince == null) { this.queueIdleSince = now; return; }
    if (now - this.queueIdleSince < QUEUE_STUCK_MS / 3) return;
    const before = pending.length;
    try { this.cloud.startPending(); } catch (e) { this.log(e); }
    if (this.cloud.pending.length < before) {
      this.repaired(`صف جستجو ایستاده بود؛ دوباره راه افتاد (${fa(before)} جستجو در صف)`);
      this.queueIdleSince = null;
    } else if (now - this.queueIdleSince >= QUEUE_STUCK_MS) {
      this.send('needsYou', `health:queue:${localDay(now)}`, `⚠️ ردیاب: ${fa(before)} جستجو در صف است ولی هیچ‌کدام شروع نمی‌شود. لطفاً پنل را ببینید.`);
    }
  }

  /** The report of the day before, once a day from REPORT_HOUR. */
  async morningReport(now) {
    const today = localDay(now);
    if (this.st.reportedDay === today || new Date(now).getHours() < REPORT_HOUR) return;
    const text = this.report(now);
    this.st.reportedDay = today;
    this.save();
    await this.send('health', `health:report:${today}`, text);
  }

  report(now = this.now()) {
    const y = localDay(now - 24 * 60 * MIN);
    const d = this.st.days[y] || { starts: 0, runs: 0, done: 0, errors: 0, stopped: 0, newAds: 0, priceChanged: 0, repairs: [] };
    const lines = ['🩺 گزارش سلامت ردیاب (دیروز)'];
    lines.push(`جستجوها: ${fa(d.runs)} (${fa(d.done)} کامل، ${fa(d.stopped)} نیمه‌کاره، ${fa(d.errors)} خطا)`);
    lines.push(`آگهی جدید: ${fa(d.newAds)} — تغییر قیمت: ${fa(d.priceChanged)}`);
    if (d.starts > 1) lines.push(`ربات ${fa(d.starts)} بار روشن شد`);
    if (d.repairs.length) {
      lines.push(`خودش درست کرد (${fa(d.repairs.length)}):`);
      for (const r of d.repairs.slice(-5)) lines.push(`• ${r.text}`);
    } else lines.push('مشکلی پیش نیامد ✅');
    const pending = (this.cloud && this.cloud.pending) || [];
    if (pending.length) lines.push(`الان در صف: ${fa(pending.length)} جستجو`);
    const counts = this.store.dailyCounts ? this.store.dailyCounts() : {};
    const full = Object.keys(SITE_FA).filter((s) => (counts[s] || 0) >= this.store.capFor(s));
    if (full.length) lines.push(`سقف امروز پر شده: ${full.map((s) => SITE_FA[s]).join('، ')}`);
    return lines.join('\n');
  }
}

module.exports = { Health, STUCK_MS, CANCEL_GRACE_MS, QUEUE_STUCK_MS, REPORT_HOUR };
