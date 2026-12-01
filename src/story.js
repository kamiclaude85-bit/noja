/*
 * Daily Instagram story (tools/make-story.js), built on this PC into media/stories/<day>/:
 * frame-1.png … and story.mp4. Once a day from its hour (11:00 unless set in «تنظیمات»), after
 * the morning price check. The panel lists the recent days, plays and downloads them, and can
 * build today's again.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const DEFAULT_HOUR = 11;
const localDay = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA');
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const FILE_RE = /^(story\.mp4|meta\.json|frame-\d{1,2}\.png)$/;
const STALE_RETRY = 30 * 60 * 1000; // after «stale data», look again only this often

class Story {
  constructor({ root, dataDir, log = () => {}, enabled = true }) {
    this.root = root;
    this.dir = path.join(root, 'media', 'stories');
    this.settingsFile = path.join(dataDir, 'story.json');
    this.log = log;
    this.enabled = enabled; // only for the real data folder (not for tests)
    this.busy = false;
    this.lastError = '';
  }

  get hour() {
    try { const h = Number(JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')).hour); return h >= 0 && h <= 23 ? h : DEFAULT_HOUR; } catch (_) { return DEFAULT_HOUR; }
  }

  setHour(hour) {
    const h = Math.round(Number(hour));
    if (!(h >= 0 && h <= 23)) throw new Error('ساعت نامعتبر است.');
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch (_) { /* new */ }
    fs.writeFileSync(this.settingsFile, JSON.stringify({ ...s, hour: h }));
    return h;
  }

  /** Builds today's story (again, when `force`). Resolves when done. */
  make(force = false) {
    if (!this.enabled || this.busy) return Promise.resolve(false);
    const day = localDay();
    const out = path.join(this.dir, day, 'story.mp4');
    if (!force && fs.existsSync(out)) return Promise.resolve(false);
    if (!force && this.staleAt && Date.now() - this.staleAt < STALE_RETRY) return Promise.resolve(false);
    this.busy = true;
    this.lastError = '';
    return new Promise((resolve) => {
      execFile(process.execPath, [path.join(this.root, 'tools', 'make-story.js')], { cwd: this.root, timeout: 15 * 60 * 1000 }, (err, stdout) => {
        this.busy = false;
        if (err) { this.lastError = String(err.message || err).split('\n')[0]; this.log(err); resolve(false); return; }
        this.log(`story: ${String(stdout).trim().split('\n').pop()}`);
        const m = this.meta(day);
        this.staleAt = m && m.stale ? Date.now() : 0; // old data: no story, try again later
        resolve(!(m && m.stale));
      });
    });
  }

  /** Time for today's? (its hour has come and it is not built yet) Then on to the online panel. */
  due() {
    this.upload().catch(() => {}); // a day built earlier and not sent yet (no internet then)
    if (new Date().getHours() < this.hour) return;
    this.make(false).then((built) => { if (built) this.upload().catch(() => {}); }).catch(() => {});
  }

  // ---------- sending to the online panel (so it can be seen on the phone) ----------
  get sent() {
    try { return JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')).sent || {}; } catch (_) { return {}; }
  }

  setSent(sent) {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch (_) { /* new */ }
    fs.writeFileSync(this.settingsFile, JSON.stringify({ ...s, sent }));
  }

  /**
   * Sends the days of the last week not sent yet (or built again since) to the online panel, one
   * file after another. `cloud`: the bot's Cloud (set by app.js); nothing when not connected.
   */
  async upload() {
    const cloud = this.cloud;
    if (!this.enabled || this.uploading || !cloud || !cloud.enabled) return 0;
    this.uploading = true;
    let n = 0;
    try {
      const sent = this.sent;
      for (const d of this.info(7).days) {
        const dir = path.join(this.dir, d.day);
        const files = [...d.frames, ...(d.video ? ['story.mp4'] : []), ...(d.meta ? ['meta.json'] : [])];
        if (!d.video) continue; // still being built
        // built again since it was sent: its video is newer
        const stamp = Math.round(fs.statSync(path.join(dir, 'story.mp4')).mtimeMs);
        if (sent[d.day] === stamp) continue;
        for (const f of files) { await cloud.uploadStoryFile(d.day, f, fs.readFileSync(path.join(dir, f))); n++; }
        sent[d.day] = stamp;
        for (const k of Object.keys(sent)) if (!this.info(7).days.some((x) => x.day === k)) delete sent[k];
        this.setSent(sent);
      }
    } catch (e) {
      this.log(`story upload: ${e.message}`);
    } finally {
      this.uploading = false;
    }
    if (n) this.log(`story: ${n} file(s) sent to the online panel`);
    return n;
  }

  /** The day's notes (meta.json: data date, cars, cars with no photo), or null. */
  meta(day) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, day, 'meta.json'), 'utf8')); } catch (_) { return null; }
  }

  /** The recent days: [{ day, video, frames: ['frame-1.png', …] }], newest first. */
  info(limit = 7) {
    let days = [];
    try { days = fs.readdirSync(this.dir).filter((d) => DAY_RE.test(d)).sort().reverse().slice(0, limit); } catch (_) { /* none yet */ }
    return {
      enabled: this.enabled,
      hour: this.hour,
      busy: this.busy,
      lastError: this.lastError,
      today: localDay(),
      days: days.map((day) => {
        let files = [];
        try { files = fs.readdirSync(path.join(this.dir, day)); } catch (_) { /* gone */ }
        return {
          day,
          video: files.includes('story.mp4'),
          meta: files.includes('meta.json') ? this.meta(day) : null,
          frames: files.filter((f) => /^frame-\d+\.png$/.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])),
        };
      }),
    };
  }

  /** Full path of one file of a day, or null (names are checked: nothing outside the folder). */
  file(day, name) {
    if (!DAY_RE.test(day) || !FILE_RE.test(name)) return null;
    const f = path.join(this.dir, day, name);
    return fs.existsSync(f) ? f : null;
  }
}

module.exports = { Story, localDay };
