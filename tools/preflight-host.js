#!/usr/bin/env node
/*
 * Preflight of the online-panel package: tries the built folder (dist/radyab-host) the way the host will
 * install it, before it is handed over. Run by tools/build-host.js; it can be run by itself:
 *
 *   node tools/preflight-host.js [dist/radyab-host]
 *
 *   1. php -l on every PHP file;
 *   2. the real update rules (host/update_core.php): no error, nothing refused that should go;
 *      the package is installed on a copy (all or none), compared with the package, and rolled back;
 *   3. the installed copy is started (PHP's own server), set up, signed in to, and asked for its state
 *      and for update.php's info (so a package that installs but does not start is caught);
 * and only if all of it passes it writes preflight.json into the folder: the hash of every file. The host
 * installs html, json and the update code (update.php, update_core.php) only from a package that has it.
 */
'use strict';

require('../tests/csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}

function walk(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base)); else out.push(path.relative(base, p).replace(/\\/g, '/'));
  }
  return out;
}

async function preflight(dir, { quiet = false } = {}) {
  const log = (m) => { if (!quiet) console.log(`preflight: ${m}`); };
  const php = findPhp();
  if (!php) throw new Error('preflight needs PHP (set PHP_BIN)');
  const fail = (m) => { throw new Error(`preflight FAILED: ${m}`); };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-pre-'));
  let server = null;
  try {
    // 1) syntax of every PHP file
    const phpFiles = walk(dir).filter((f) => f.endsWith('.php'));
    for (const f of phpFiles) {
      try { execFileSync(php, ['-l', path.join(dir, f)], { stdio: 'pipe' }); } catch (e) { fail(`${f}: ${String(e.stdout || e.message).trim().split('\n')[0]}`); }
    }
    log(`${phpFiles.length} PHP files: no syntax error`);

    // 2) the update rules, installation on a copy and rollback
    let res;
    try {
      res = JSON.parse(execFileSync(php, [path.join(ROOT, 'tools', 'php', 'preflight.php'), dir, work], { encoding: 'utf8' }));
    } catch (e) {
      let j = null; try { j = JSON.parse(String(e.stdout)); } catch (_) { /* none */ }
      fail(j ? j.errors.join(' | ') : String(e.message).slice(0, 300));
    }
    log(`update rules: ${res.applied} files install, ${res.skipped.length} refused (${res.skipped.join(', ') || 'none'}), rollback restores them`);

    // 3) the installed copy runs
    const port = 8133;
    const site = res.site;
    fs.cpSync(path.join(dir, 'lib'), path.join(site, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(site, 'data'), { recursive: true });
    fs.copyFileSync(path.join(dir, 'lib', '.htaccess'), path.join(site, 'data', '.htaccess'));
    for (const f of walk(dir)) { if (!f.startsWith('data/') && !fs.existsSync(path.join(site, f))) { fs.mkdirSync(path.dirname(path.join(site, f)), { recursive: true }); fs.copyFileSync(path.join(dir, f), path.join(site, f)); } }
    fs.rmSync(path.join(site, 'config.php'), { force: true });
    server = spawn(php, ['-d', 'display_errors=1', '-S', `127.0.0.1:${port}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore' });
    const base = `http://127.0.0.1:${port}/`;
    // every answer is read to its end: Node 24's fetch fails when a large body is left unread and PHP closes the connection
    const call = async (url, opts) => { const r = await fetch(url, opts); const body = await r.text(); return { status: r.status, headers: r.headers, body }; };
    for (let i = 0; i < 50; i++) { try { await call(base); break; } catch (_) { await sleep(100); } }
    const form = new URLSearchParams({ user: 'owner', pass: 'preflight-pass-1', pass2: 'preflight-pass-1' });
    const setup = (await call(`${base}setup.php`, { method: 'POST', body: form })).body;
    if (!/rk_[a-f0-9]{40}/.test(setup)) fail('the installed copy did not set up');
    const login = await call(`${base}api/session`, { method: 'POST', body: JSON.stringify({ user: 'owner', pass: 'preflight-pass-1' }) });
    if (login.status !== 200) fail(`sign-in answered ${login.status}`);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const state = await call(`${base}api/state`, { headers: { cookie } });
    if (state.status !== 200) fail(`api/state answered ${state.status}`);
    const info = await call(`${base}update.php?action=info`, { headers: { cookie } });
    if (info.status !== 200) fail(`update.php answered ${info.status}`);
    const idx = await call(base);
    if (idx.status !== 200) fail(`index answered ${idx.status}`);
    log('the installed copy starts, signs in, answers api/state and update.php');

    // all passed: the attestation the package carries
    fs.writeFileSync(path.join(dir, 'preflight.json'), JSON.stringify({ ok: true, at: new Date().toISOString(), files: res.hashes }, null, 2));
    log('passed: preflight.json written');
    return { ok: true, files: Object.keys(res.hashes).length, refused: res.skipped };
  } finally {
    if (server) server.kill();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { preflight };

if (require.main === module) {
  preflight(path.resolve(process.argv[2] || path.join(ROOT, 'dist', 'radyab-host'))).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
