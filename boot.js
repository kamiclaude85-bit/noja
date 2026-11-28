#!/usr/bin/env node
/*
 * Radyab's watchdog: radyab.vbs / radyab.ps1 start this, and this starts the bot (src/index.js)
 * and watches it.
 *   - The bot ends with 0 (switched off from the panel, or already running): the watchdog ends too.
 *   - The bot ends with 75: it installed an update (src/updater.js): start the new version.
 *   - The bot breaks while a just-installed update is still on trial (data/updates/pending.json,
 *     removed by the bot once it has run a minute): put the previous version back
 *     (data/updates/backup/), remember that version as failed, and start again.
 *   - The bot breaks otherwise: start it again after 10 s (at most 5 times in 10 minutes).
 * This file is kept small on purpose: an update can replace it, but it only takes effect at the
 * next start of Windows (or of the bot), so a bad update cannot break the rollback itself.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const UPD = path.join(ROOT, 'data', 'updates');
const RESTART = 75;
const log = (m) => console.log(`${new Date().toISOString()} watchdog: ${m}`);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };

/** The previous version back from data/updates/backup (only what the backup holds). */
function rollback(pending) {
  const backup = path.join(UPD, 'backup');
  if (!fs.existsSync(backup)) { log('no backup to go back to'); return false; }
  for (const name of fs.readdirSync(backup)) {
    const dst = path.join(ROOT, name);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(path.join(backup, name), dst, { recursive: true });
  }
  const failed = readJson(path.join(UPD, 'failed.json')) || {};
  failed[pending.to] = Date.now();
  fs.writeFileSync(path.join(UPD, 'failed.json'), JSON.stringify(failed, null, 2));
  fs.writeFileSync(path.join(UPD, 'last.json'), JSON.stringify({ ...pending, status: 'rolled-back', endedAt: Date.now() }, null, 2));
  fs.rmSync(path.join(UPD, 'pending.json'), { force: true });
  log(`update to ${pending.to} did not start; version ${pending.from || 'before'} is back`);
  return true;
}

const crashes = [];
function start() {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'index.js')], {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, RADYAB_SUPERVISED: '1' },
  });
  child.on('exit', (code) => {
    if (code === RESTART) { log('update installed, starting the new version'); start(); return; }
    // an update just put in (pending.json of the last minutes): start it, whatever the code
    const fresh = readJson(path.join(UPD, 'pending.json'));
    if (code === 0 && fresh && Date.now() - (fresh.at || 0) < 5 * 60 * 1000) { log('update installed, starting the new version'); start(); return; }
    if (code === 0) process.exit(0);
    const pending = readJson(path.join(UPD, 'pending.json'));
    if (pending && rollback(pending)) { start(); return; }
    const now = Date.now();
    crashes.push(now);
    while (crashes.length && now - crashes[0] > 10 * 60 * 1000) crashes.shift();
    if (crashes.length > 5) { log('the bot keeps stopping; giving up (see data/bot.log)'); process.exit(1); }
    log(`the bot stopped (code ${code}); starting it again in 10 s`);
    setTimeout(start, 10000);
  });
}

process.on('SIGINT', () => process.exit(0));
start();
