/*
 * Remote update of the bot. At «ثبت و نصب» the newest bot package goes to the online panel
 * (host /api/bot-release); every few minutes the bot asks for it (/api/bot/release, with its key).
 * When it is newer than this copy and the bot is free (no search running or waiting, no story
 * being built), the bot:
 *   1. downloads it and checks its fingerprint (sha256),
 *   2. unpacks it into data/updates/stage (Windows' own tar reads zip files),
 *   3. keeps the current program files in data/updates/backup,
 *   4. puts the new ones in place — only the program (CODE): never data/, chrome-profile/,
 *      runtime/, media/ or node_modules/,
 *   5. writes data/updates/pending.json and ends with code 75; the watchdog (boot.js) starts the
 *      new version, and puts the old one back if the new one breaks before it has run a minute
 *      (index.js removes pending.json after that minute).
 * Only under the watchdog (RADYAB_SUPERVISED), never in a folder with data/no-auto-update (the
 * development copy), and a version that once failed is not tried again.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// what a bot package holds and an update replaces
const CODE = ['src', 'public', 'tools', 'package.json', 'boot.js', 'radyab.vbs', 'radyab.ps1', 'start.bat', 'نصب-روی-این-لپ-تاپ.bat', 'version.json'];
const RESTART = 75;
// files with Persian names travel in the package under a plain name (Windows' tar mangles them)
const BOT_ALIASES = { 'نصب-روی-این-لپ-تاپ.bat': 'setup-this-laptop.bat' };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };

/** The version of the program in this folder (version.json), or '' for a copy never updated. */
function localVersion(root) {
  const v = readJson(path.join(root, 'version.json'));
  return (v && v.version) || '';
}

class Updater {
  constructor({ root, dataDir, cloud, isIdle = () => true, onReady = null, log = () => {} }) {
    this.root = root;
    this.dir = path.join(dataDir, 'updates');
    this.dataDir = dataDir;
    this.cloud = cloud;
    this.isIdle = isIdle;
    this.onReady = onReady;
    this.log = log;
    this.busy = false;
    this.waiting = null; // a newer version waiting for the bot to be free
    this.lastError = '';
  }

  get version() { return localVersion(this.root); }

  get enabled() {
    return process.env.RADYAB_SUPERVISED === '1' && !!this.onReady && !fs.existsSync(path.join(this.dataDir, 'no-auto-update'));
  }

  status() {
    let label = null; // the readable number («v1.01»), from this program's own files
    try { label = require(path.join(this.root, 'public', 'labels.js')).bot; } catch (_) { /* a copy from before the labels */ }
    return { label, version: this.version || 'dev', enabled: this.enabled, waiting: this.waiting, lastError: this.lastError, lastCheckAt: this.lastCheckAt || null, last: readJson(path.join(this.dir, 'last.json')) };
  }

  /** Called after the bot has run a minute: the update in trial worked. */
  confirm() {
    const pending = readJson(path.join(this.dir, 'pending.json'));
    if (!pending) return;
    fs.writeFileSync(path.join(this.dir, 'last.json'), JSON.stringify({ ...pending, status: 'ok', endedAt: Date.now() }, null, 2));
    fs.rmSync(path.join(this.dir, 'pending.json'), { force: true });
    this.log(`update: version ${pending.to} is running`);
  }

  async check() {
    if (!this.enabled || this.busy || !this.cloud || !this.cloud.enabled) return false;
    this.busy = true;
    try {
      const info = await this.cloud.botRelease();
      // reached the panel: an older error no longer says anything
      this.lastError = '';
      this.lastCheckAt = Date.now();
      if (!info || !info.version || !(info.version > this.version)) { this.waiting = null; return false; }
      const failed = readJson(path.join(this.dir, 'failed.json')) || {};
      if (failed[info.version]) return false;
      if (!this.isIdle()) { this.waiting = info.version; return false; }
      await this.install(info);
      return true;
    } catch (e) {
      this.lastError = e.message;
      this.log(`update: ${e.message}`);
      return false;
    } finally {
      this.busy = false;
    }
  }

  async install(info) {
    const from = this.version;
    fs.mkdirSync(this.dir, { recursive: true });
    const buf = await this.cloud.botReleaseZip();
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== info.sha256) throw new Error('اثرانگشت بستهٔ آپدیت نمی‌خواند؛ نصب نشد');
    const zip = path.join(this.dir, 'release.zip');
    fs.writeFileSync(zip, buf);
    const stage = path.join(this.dir, 'stage');
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage);
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(fs.existsSync(tar) ? tar : 'tar', ['-x', '-f', zip, '-C', stage]);
    if (!fs.existsSync(path.join(stage, 'src', 'index.js')) || localVersion(stage) !== info.version) throw new Error('بستهٔ آپدیت ناقص است؛ نصب نشد');
    // the program now in use, to go back to
    const backup = path.join(this.dir, 'backup');
    fs.rmSync(backup, { recursive: true, force: true });
    fs.mkdirSync(backup);
    for (const name of CODE) if (fs.existsSync(path.join(this.root, name))) fs.cpSync(path.join(this.root, name), path.join(backup, name), { recursive: true });
    // the new program in place (whole folders, so files removed in the new version go too)
    for (const name of CODE) {
      const from = path.join(stage, BOT_ALIASES[name] || name);
      if (!fs.existsSync(from)) continue;
      fs.rmSync(path.join(this.root, name), { recursive: true, force: true });
      fs.cpSync(from, path.join(this.root, name), { recursive: true });
    }
    fs.writeFileSync(path.join(this.dir, 'pending.json'), JSON.stringify({ from, to: info.version, at: Date.now() }, null, 2));
    fs.rmSync(stage, { recursive: true, force: true });
    this.log(`update: version ${info.version} installed, restarting`);
    await this.onReady(RESTART);
  }
}

module.exports = { Updater, localVersion, CODE, RESTART, BOT_ALIASES };
