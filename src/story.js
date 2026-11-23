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
const FILE_RE = /^(story\.mp4|frame-\d{1,2}\.png)$/;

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
    fs.writeFileSync(this.settingsFile, JSON.stringify({ hour: h }));
    return h;
  }

  /** Builds today's story (again, when `force`). Resolves when done. */
  make(force = false) {
    if (!this.enabled || this.busy) return Promise.resolve(false);
    const day = localDay();
    const out = path.join(this.dir, day, 'story.mp4');
    if (!force && fs.existsSync(out)) return Promise.resolve(false);
    this.busy = true;
    this.lastError = '';
    return new Promise((resolve) => {
      execFile(process.execPath, [path.join(this.root, 'tools', 'make-story.js')], { cwd: this.root, timeout: 15 * 60 * 1000 }, (err, stdout) => {
        this.busy = false;
        if (err) { this.lastError = String(err.message || err).split('\n')[0]; this.log(err); resolve(false); return; }
        this.log(`story: ${String(stdout).trim().split('\n').pop()}`);
        resolve(true);
      });
    });
  }

  /** Time for today's? (its hour has come and it is not built yet) */
  due() {
    if (new Date().getHours() < this.hour) return;
    this.make(false).catch(() => {});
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
