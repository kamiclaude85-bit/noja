#!/usr/bin/env node
/* Entry point: `node src/index.js` (or start.bat / radyab.vbs, which runs it out of sight). */
'use strict';

const { startApp } = require('./app');

// A stray error in one background step must not close the bot in the middle of a search.
process.on('unhandledRejection', (err) => {
  console.error(`Radyab: an error was ignored — ${err && err.message ? err.message.split('\n')[0] : err}`);
});

/** Is a Radyab already answering on this PC (started at Windows start-up, say)? */
async function alreadyRunning() {
  try {
    const r = await fetch('http://127.0.0.1:4777/api/state', { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch (_) { return false; }
}

/** A laptop where the bot must never run: an empty file data/no-bot (it lives in data/, so it stays with this PC and no update touches it). */
function barred() {
  try { return require('fs').existsSync(require('path').join(__dirname, '..', 'data', 'no-bot')); } catch (_) { return false; }
}

(async () => {
  if (barred()) {
    console.log('Radyab: this PC is barred (data/no-bot exists) — the bot does not start here. Delete that file to allow it.');
    process.exit(0);
  }
  if (await alreadyRunning()) {
    console.log('Radyab is already running. Control panel: http://127.0.0.1:4777/');
    process.exit(0);
  }
  console.log('Radyab: starting (Chrome stays out of sight)…');
  let app = null;
  const quit = async () => {
    if (app) {
      await app.close().catch(() => {});
      await app.context.close().catch(() => {});
    }
    process.exit(0);
  };
  // a remote update put in place (updater.js): close Chrome and the panel, end with 75 so the
  // watchdog (boot.js) starts the new version
  // closing Chrome below also fires the 'close' handler further down: it must end with this code
  // too — it ended with 0 and the watchdog took that for «turned off» (Nov 2026: the bot stayed off)
  let exitCode = 0;
  const restartForUpdate = async (code) => {
    exitCode = code;
    if (app) {
      await app.close().catch(() => {});
      await app.context.close().catch(() => {});
    }
    process.exit(code);
  };
  app = await startApp({ onQuit: quit, onUpdate: restartForUpdate });
  // still running after a minute: an update on trial worked (no rollback)
  setTimeout(() => { try { app.updater.confirm(); } catch (_) { /* nothing on trial */ } }, 60 * 1000).unref();
  console.log(`${new Date().toISOString()} Radyab is running. Control panel: ${app.panelUrl}`);
  console.log('To quit: «خاموش کردن ربات» in the panel\'s settings (or Ctrl+C here).');
  app.context.on('close', () => { app.close().finally(() => process.exit(exitCode)); });
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
})().catch((err) => {
  console.error(`\n${err && err.message ? err.message : err}\n`);
  process.exit(1);
});
