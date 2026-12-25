#!/usr/bin/env node
/*
 * Build the online-panel packages for the host:
 *   dist/radyab-host/        the files to put on radyab.car-gozin.com
 *   dist/radyab-host.zip     first install (cPanel → File Manager → Extract)
 *   dist/ردیاب-آپدیت.zip      later updates, from inside the panel («پشتیبان» → «به‌روزرسانی ردیاب»)
 * The panel files (public/) are the same ones the PC uses.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist', 'radyab-host');

fs.rmSync(path.join(ROOT, 'dist'), { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// the readable versions: the part whose files changed goes up by .01 (before anything is copied)
require('./version-labels')({
  panel: ['public', 'host', ...['parser.js', 'deals.js', 'car-models.js', 'market.js', 'leads.js', 'leadparse.js', 'xlsx.js', 'leadmatch.js'].map((f) => `src/${f}`)],
  bot: require('../src/updater').CODE.filter((n) => n !== 'version.json'),
});

// Panel
fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true, filter: (f) => !/\.[ot]tf$/i.test(f) }); // the panel takes .woff2 only
fs.copyFileSync(path.join(ROOT, 'src', 'parser.js'), path.join(OUT, 'parser.js'));
fs.copyFileSync(path.join(ROOT, 'src', 'deals.js'), path.join(OUT, 'deals.js'));
fs.copyFileSync(path.join(ROOT, 'src', 'car-models.js'), path.join(OUT, 'car-models.js'));
fs.copyFileSync(path.join(ROOT, 'src', 'market.js'), path.join(OUT, 'market.js'));
// «پیگیری لید»: the same rules on both panels
for (const f of ['leads.js', 'leadparse.js', 'xlsx.js', 'leadmatch.js']) fs.copyFileSync(path.join(ROOT, 'src', f), path.join(OUT, f));
// Server side
for (const f of ['api.php', 'setup.php', 'cron.php', 'update.php', 'update_core.php', 'update_rescue.php', 'manifest.php', 'offline.php', 'pwa-icon.php', '.htaccess']) fs.copyFileSync(path.join(ROOT, 'host', f), path.join(OUT, f));
fs.cpSync(path.join(ROOT, 'host', 'lib'), path.join(OUT, 'lib'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'data'));
fs.copyFileSync(path.join(ROOT, 'host', 'lib', '.htaccess'), path.join(OUT, 'data', '.htaccess'));

// Version: shown in the panel («به‌روزرسانی ردیاب») and checked by update.php.
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
let commit = '';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim(); } catch (_) { /* no git */ }
const now = new Date();
const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '-');
const version = `${pkg.version}-${stamp}`;
fs.writeFileSync(path.join(OUT, 'version.json'), JSON.stringify({ app: 'radyab', version, commit, builtAt: now.getTime() }, null, 2));

// The version on every script and stylesheet link, so a browser holding an old copy fetches the new
// one right after an install instead of whenever its cache runs out.
const indexFile = path.join(OUT, 'index.html');
const tagged = fs.readFileSync(indexFile, 'utf8').replace(/(<(?:script|link)\b[^>]*?\b(?:src|href)=")(?!https?:|\/\/|data:)([^"?#]+\.(?:js|css))"/g, `$1$2?v=${stamp}"`);
fs.writeFileSync(indexFile, tagged);

/** Zip a folder with plain names (api.php, lib/boot.php …), not «./api.php». */
function zipDir(dir, zipFile, skip = []) {
  const entries = fs.readdirSync(dir).filter((n) => !skip.includes(n));
  if (process.platform === 'win32') {
    // Windows' own tar writes .zip files (-a picks the format from the name).
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tar, ['-a', '-c', '-f', zipFile, '-C', dir, ...entries], { stdio: 'inherit' });
  } else {
    execFileSync('zip', ['-qr', zipFile, ...entries], { cwd: dir, stdio: 'inherit' });
  }
}

// The package is tried the way the host will install it (tools/preflight-host.js) before it is zipped; a package
// that fails is not made. A passed preflight leaves preflight.json (the hash of every file) in the folder.
(async () => {
await require('./preflight-host').preflight(OUT);
  const zip = path.join(ROOT, 'dist', 'radyab-host.zip');
  const upd = path.join(ROOT, 'dist', 'ردیاب-آپدیت.zip');
  zipDir(OUT, zip);
  // Windows' tar cannot write a Persian file name: build under a plain name, then rename.
  const updTmp = path.join(ROOT, 'dist', 'radyab-update.zip');
  zipDir(OUT, updTmp, ['data']);
  fs.renameSync(updTmp, upd);
  console.log(`built ${path.relative(ROOT, OUT)}, ${path.relative(ROOT, zip)} and ${path.relative(ROOT, upd)} (version ${version})`);

  // The bot package for remote updates (src/updater.js): the program files only, with the same
  // version; installed on the online panel at «ثبت و نصب» (POST /api/bot-release) and picked up by
  // the bot on its next check. Files with Persian names travel under a plain name (BOT_ALIASES).
  const { CODE, BOT_ALIASES } = require('../src/updater');
  const BOT = path.join(ROOT, 'dist', 'bot-release');
  fs.mkdirSync(BOT, { recursive: true });
  for (const name of CODE) {
    if (name === 'version.json') continue;
    const from = path.join(ROOT, name);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(BOT, BOT_ALIASES[name] || name), { recursive: true, filter: (f) => !/\.[ot]tf$/i.test(f) });
  }
  fs.writeFileSync(path.join(BOT, 'version.json'), JSON.stringify({ app: 'radyab-bot', version, commit, builtAt: now.getTime() }, null, 2));
  const botZip = path.join(ROOT, 'dist', 'bot-release.zip');
  zipDir(BOT, botZip);
  const botSha = require('node:crypto').createHash('sha256').update(fs.readFileSync(botZip)).digest('hex');
  fs.writeFileSync(path.join(ROOT, 'dist', 'bot-release.json'), JSON.stringify({ version, sha256: botSha, size: fs.statSync(botZip).size }, null, 2));
  console.log(`built dist/bot-release.zip (bot version ${version}, ${Math.round(fs.statSync(botZip).size / 1024)} KB)`);
})().catch((e) => { console.error(e.message); process.exit(1); });
