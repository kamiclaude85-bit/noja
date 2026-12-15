/*
 * The "bad package" tests of the host update (update.php, update_core.php, update_rescue.php), on a real PHP
 * server with a copy of the built host. Prints every step.
 *
 *   A  a package with a syntax error is refused and not one file changes
 *   B  config.php, .htaccess, svg, update_rescue.php, data/ in a package are refused; html/json only with a passed preflight
 *   C  without «backup.manage» (or with no permissions in the session) apply and rollback answer 403
 *   D  after a good update the rescue link restores the code (also when the program is broken); the second use,
 *      an expired link and a GET do nothing; it includes none of the program
 *   E  a write that fails half-way puts every file back (and the files the update created are removed)
 *
 *   node tests/update.e2e.js        (needs PHP; PHP_BIN if it is not on the PATH)
 */
'use strict';

require('./csrf-fetch');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8134;
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const say = (m) => console.log(m);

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
  return out.sort();
}

/** A hash of every file of the install except what an update never touches and what changes by itself. */
function snapshot(site) {
  const o = {};
  for (const f of walk(site)) if (!f.startsWith('data/')) o[f] = sha(fs.readFileSync(path.join(site, f)));
  return o;
}

function zipOf(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-zip-'));
  for (const [rel, data] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), data); }
  const out = path.join(os.tmpdir(), `radyab-pkg-${crypto.randomBytes(4).toString('hex')}.zip`);
  const entries = fs.readdirSync(dir);
  if (process.platform === 'win32') execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', out, '-C', dir, ...entries], { stdio: 'ignore' });
  else execFileSync('zip', ['-qr', out, ...entries], { cwd: dir, stdio: 'ignore' });
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

async function main() {
  const php = findPhp();
  if (!php) { console.log('update e2e skipped: PHP not found (set PHP_BIN)'); return; }
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'build-host.js')], { stdio: 'ignore' });
  const built = path.join(ROOT, 'dist', 'radyab-host');
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-upd-'));
  const sessions = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-sess-'));
  fs.cpSync(built, site, { recursive: true });
  fs.rmSync(path.join(site, 'preflight.json'), { force: true });
  const server = spawn(php, ['-d', 'display_errors=1', '-d', 'opcache.enable=0', '-d', 'opcache.enable_cli=0', '-d', `session.save_path=${sessions}`, '-S', `127.0.0.1:${PORT}`, '-t', site, path.join(ROOT, 'host', 'dev-router.php')], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { await (await fetch(BASE)).text(); break; } /* read to the end: Node 24 fails on an unread large body */ catch (_) { await sleep(100); } }
    await fetch(`${BASE}setup.php`, { method: 'POST', body: new URLSearchParams({ user: 'owner', pass: 'test-pass-123', pass2: 'test-pass-123' }) });
    const login = await fetch(`${BASE}api/session`, { method: 'POST', body: JSON.stringify({ user: 'owner', pass: 'test-pass-123' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const info = async (ck) => fetch(`${BASE}update.php?action=info`, { headers: { cookie: ck } });
    const token = (await (await info(cookie)).json()).token;
    const post = async (action, fields, file, ck = cookie, tok = token) => {
      const fd = new FormData();
      fd.append('action', action); fd.append('token', tok);
      for (const [k, v] of Object.entries(fields || {})) fd.append(k, v);
      if (file) fd.append('pkg', new Blob([fs.readFileSync(file)]), 'p.zip');
      const r = await fetch(`${BASE}update.php`, { method: 'POST', body: fd, headers: { cookie: ck } });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    const good = () => {
      // the package of this build, with its preflight, as the host receives it
      const files = {};
      for (const f of walk(built)) if (!f.startsWith('data/')) files[f] = fs.readFileSync(path.join(built, f));
      return files;
    };
    const backups = () => (fs.existsSync(path.join(site, 'data', 'update_backups')) ? fs.readdirSync(path.join(site, 'data', 'update_backups')).filter((n) => n.startsWith('backup_')) : []);
    const configBefore = fs.readFileSync(path.join(site, 'config.php'), 'utf8');
    const rescueBefore = sha(fs.readFileSync(path.join(site, 'update_rescue.php')));
    const htaBefore = sha(fs.readFileSync(path.join(site, '.htaccess')));

    // ---------- (A) syntax error ----------
    say('\n(A) a package with a syntax error');
    let before = snapshot(site);
    const nBackups = backups().length;
    const bad = good();
    bad['lib/boot.php'] = Buffer.concat([bad['lib/boot.php'], Buffer.from('\nfunction broken( {\n')]);
    bad['lib/leads.php'] = Buffer.concat([bad['lib/leads.php'], Buffer.from('\n// this one is fine\n')]);
    let r = await post('apply', {}, zipOf(bad));
    say(`    answer: ${r.status} — ${r.body.error}`);
    say(`    errors: ${JSON.stringify(r.body.errors)}`);
    assert.equal(r.status, 422);
    assert.ok(r.body.errors.some((e) => e.file === 'lib/boot.php' && /سینتکس/.test(e.reason)), 'the syntax error is named');
    const after = snapshot(site);
    assert.deepEqual(after, before, 'not one file changed (lib/leads.php too: all or none)');
    assert.equal(backups().length, nBackups, 'no backup made: nothing was going to be written');
    say(`    ${Object.keys(after).length} files compared: identical; backups before ${nBackups}, after ${backups().length}`);

    // ---------- (B) refused files ----------
    say('\n(B) files no package may change, and html/json without a preflight');
    before = snapshot(site);
    const files = good();
    files['config.php'] = Buffer.from('<?php // an attacker\'s config\n');
    files['.htaccess'] = Buffer.from('Deny from none\n');
    files['lib/.htaccess'] = Buffer.from('Allow from all\n');
    files['icons/logo.svg'] = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    files['update_rescue.php'] = Buffer.from('<?php echo "replaced"; ');
    files['data/radyab.sqlite'] = Buffer.from('not a database');
    files['uploads/x.php'] = Buffer.from('<?php echo 1;');
    files['.env'] = Buffer.from('SECRET=1');
    files['lib/extra.sh'] = Buffer.from('echo hi');
    r = await post('apply', {}, zipOf(files));
    say(`    answer: ${r.status}, applied ${r.body.applied}, refused ${r.body.skipped}`);
    for (const s of r.body.skippedFiles) say(`      refused: ${s.file} — ${s.reason}`);
    assert.equal(r.status, 200);
    const refused = r.body.skippedFiles.map((s) => s.file);
    for (const f of ['config.php', '.htaccess', 'lib/.htaccess', 'icons/logo.svg', 'update_rescue.php', 'data/radyab.sqlite', 'uploads/x.php', '.env', 'lib/extra.sh', 'preflight.json']) {
      assert.ok(refused.includes(f), `${f} refused`);
    }
    assert.equal(fs.readFileSync(path.join(site, 'config.php'), 'utf8'), configBefore, 'config.php unchanged');
    assert.equal(sha(fs.readFileSync(path.join(site, '.htaccess'))), htaBefore, '.htaccess unchanged');
    assert.equal(sha(fs.readFileSync(path.join(site, 'update_rescue.php'))), rescueBefore, 'update_rescue.php unchanged');
    for (const f of ['icons/logo.svg', 'uploads/x.php', '.env', 'lib/extra.sh']) assert.ok(!fs.existsSync(path.join(site, f)), `${f} not created`);
    say('    config.php, .htaccess, update_rescue.php unchanged; svg, uploads, .env, .sh not created');
    // html / json: only with the preflight that names exactly that content
    before = snapshot(site);
    const noPre = good(); delete noPre['preflight.json']; noPre['index.html'] = Buffer.concat([noPre['index.html'], Buffer.from('\n<!-- x -->')]);
    r = await post('apply', {}, zipOf(noPre));
    say(`    html without preflight.json: ${r.status} — ${(r.body.errors || []).map((e) => `${e.file}: ${e.reason}`).join(' | ')}`);
    assert.equal(r.status, 422);
    const tampered = good(); tampered['index.html'] = Buffer.concat([tampered['index.html'], Buffer.from('\n<!-- changed after the preflight -->')]);
    r = await post('apply', {}, zipOf(tampered));
    say(`    html changed after the preflight: ${r.status} — ${(r.body.errors || []).map((e) => `${e.file}: ${e.reason}`).join(' | ')}`);
    assert.equal(r.status, 422);
    const tamperedJson = good(); tamperedJson['version.json'] = Buffer.from(JSON.stringify({ app: 'radyab', version: 'evil' }));
    r = await post('apply', {}, zipOf(tamperedJson));
    say(`    json changed after the preflight: ${r.status}`);
    assert.equal(r.status, 422);
    const selfUpdate = good(); selfUpdate['update.php'] = Buffer.concat([selfUpdate['update.php'], Buffer.from('\n// self\n')]);
    r = await post('apply', {}, zipOf(selfUpdate));
    say(`    update.php changed after the preflight: ${r.status}`);
    assert.equal(r.status, 422);
    assert.deepEqual(snapshot(site), before, 'nothing changed by the refused packages');
    // size cap
    const big = good(); big['blob.txt'] = crypto.randomBytes(9 * 1024 * 1024);
    r = await post('apply', {}, zipOf(big));
    say(`    a package over 8 MB: ${r.status} — ${(r.body.errors || [{}])[0].reason || r.body.error}`);
    assert.ok([422, 400].includes(r.status));
    assert.deepEqual(snapshot(site), before);

    // ---------- (C) permission ----------
    say('\n(C) without «backup.manage»');
    const forge = (name, data) => { const id = crypto.randomBytes(8).toString('hex'); fs.writeFileSync(path.join(sessions, `sess_${id}`), data); return `radyab_s=${id}`; };
    const noPerm = forge('a', 'radyab_user|s:6:"sales1";radyab_perms|a:2:{i:0;s:10:"leads.view";i:1;s:9:"dash.view";}radyab_csrf|s:8:"abcdef12";');
    const noPerms = forge('b', 'radyab_user|s:6:"sales2";radyab_csrf|s:8:"abcdef12";');
    const mayUpdate = forge('c', 'radyab_user|s:5:"admin";radyab_perms|a:1:{i:0;s:13:"backup.manage";}radyab_csrf|s:8:"abcdef12";');
    const pkgGood = zipOf(good());
    before = snapshot(site);
    for (const [label, ck] of [['has other permissions', noPerm], ['has no permissions in the session', noPerms]]) {
      const a = await post('apply', {}, pkgGood, ck, 'abcdef12');
      const b = await post('rollback', { backup: backups()[0] || 'backup_x' }, null, ck, 'abcdef12');
      const i = await info(ck);
      say(`    user who ${label}: apply ${a.status}, rollback ${b.status}, info ${i.status} — ${a.body.error}`);
      assert.equal(a.status, 403); assert.equal(b.status, 403); assert.equal(i.status, 403);
    }
    assert.deepEqual(snapshot(site), before, 'nothing changed');
    const ok = await info(mayUpdate);
    say(`    a user with «backup.manage»: info ${ok.status}`);
    assert.equal(ok.status, 200);
    assert.equal((await fetch(`${BASE}update.php?action=info`)).status, 401, 'not signed in: 401');

    // ---------- (D) the rescue link ----------
    say('\n(D) the rescue link after a good update');
    const stamp = `\n// update marker ${Date.now()}\n`;
    const upd = good();
    upd['errors.js'] = Buffer.concat([upd['errors.js'], Buffer.from(stamp)]);
    upd['lib/boot.php'] = Buffer.concat([upd['lib/boot.php'], Buffer.from('\n// a harmless change\n')]);
    const oldErrors = fs.readFileSync(path.join(site, 'errors.js'));
    const oldBoot = fs.readFileSync(path.join(site, 'lib', 'boot.php'));
    r = await post('apply', {}, zipOf(upd));
    say(`    update: ${r.status}, ${r.body.applied} files, backup ${r.body.backup}, rescue link ${r.body.rescue ? 'given' : 'MISSING'}`);
    assert.equal(r.status, 200);
    assert.match(r.body.rescue, /^update_rescue\.php\?t=[a-f0-9]{48}$/);
    assert.ok(fs.readFileSync(path.join(site, 'errors.js'), 'utf8').includes('update marker'), 'the update is in place');
    const saved = JSON.parse(fs.readFileSync(path.join(site, 'data', 'update_rescue.json'), 'utf8'));
    assert.ok(!JSON.stringify(saved).includes(r.body.rescue.split('=')[1]), 'only the hash of the token is kept');
    // the program is broken after the update: the rescue must still work
    fs.writeFileSync(path.join(site, 'lib', 'boot.php'), '<?php this is broken (');
    // (a file changed behind opcache's back is seen after its revalidate time: wait for it)
    let broken = false;
    const answers = async () => { const x = await fetch(`${BASE}api/state`, { headers: { cookie } }); const t = await x.text(); return x.status === 200 && t.trim().startsWith('{'); };
    for (let i = 0; i < 12 && !broken; i++) { broken = !(await answers()); if (!broken) await sleep(500); }
    assert.ok(broken, 'the panel is broken');
    say('    the program is broken (lib/boot.php): the panel no longer answers');
    // a GET restores nothing
    let g = await fetch(BASE + r.body.rescue);
    assert.equal(g.status, 200);
    assert.match(await g.text(), /برگردان/);
    assert.ok(fs.readFileSync(path.join(site, 'errors.js'), 'utf8').includes('update marker'), 'a GET restored nothing');
    say('    a GET (a chat app previewing the link) restores nothing');
    // the POST restores
    const tokenR = r.body.rescue.split('=')[1];
    const p1 = await fetch(`${BASE}update_rescue.php`, { method: 'POST', body: new URLSearchParams({ t: tokenR }) });
    const p1t = await p1.text();
    say(`    POST: ${p1.status} — ${p1t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 120)}`);
    assert.equal(p1.status, 200);
    assert.deepEqual(fs.readFileSync(path.join(site, 'errors.js')), oldErrors, 'errors.js is back');
    assert.deepEqual(fs.readFileSync(path.join(site, 'lib', 'boot.php')), oldBoot, 'the broken lib/boot.php is back');
    assert.equal(await answers(), true, 'the panel works again');
    say('    the code is back; the panel answers again');
    // the second time: void
    const p2 = await fetch(`${BASE}update_rescue.php`, { method: 'POST', body: new URLSearchParams({ t: tokenR }) });
    say(`    the same link again: ${p2.status}`);
    assert.equal(p2.status, 403);
    // expired
    r = await post('apply', {}, zipOf(upd));
    const t2 = r.body.rescue.split('=')[1];
    const rec = JSON.parse(fs.readFileSync(path.join(site, 'data', 'update_rescue.json'), 'utf8'));
    rec.expires = Math.floor(Date.now() / 1000) - 10;
    fs.writeFileSync(path.join(site, 'data', 'update_rescue.json'), JSON.stringify(rec));
    const p3 = await fetch(`${BASE}update_rescue.php`, { method: 'POST', body: new URLSearchParams({ t: t2 }) });
    say(`    a link older than 2 hours: ${p3.status}`);
    assert.equal(p3.status, 403);
    assert.equal((await fetch(`${BASE}update_rescue.php?t=wrong`)).status, 403, 'a wrong token');
    assert.equal((await fetch(`${BASE}update_rescue.php`)).status, 403, 'no token');
    // it includes nothing of the program
    const code = fs.readFileSync(path.join(site, 'update_rescue.php'), 'utf8');
    assert.ok(!/\b(?:require|include)(?:_once)?\b/i.test(code.replace(/\/\*[\s\S]*?\*\//, '')), 'update_rescue.php includes no file');
    say('    update_rescue.php has no require/include');
    // and update.php can roll back too
    const rb = await post('rollback', { backup: backups().sort().pop() });
    say(`    rollback by update.php: ${rb.status}, ${rb.body.restored} files`);
    assert.equal(rb.status, 200);

    // ---------- (E) a failing write puts everything back ----------
    say('\n(E) a write that fails half-way (update_core.php, PHP)');
    const out = JSON.parse(execFileSync(php, [path.join(ROOT, 'tests', 'php', 'update-check.php'), site], { encoding: 'utf8' }));
    say(`    ${JSON.stringify(out)}`);
    assert.equal(out.ok, false, 'the update reports failure');
    assert.equal(out.unchanged, true, 'every file is as it was (the ones already written went back)');
    assert.equal(out.createdRemoved, true, 'a file the update created is removed again');
    assert.equal(out.good, true, 'the same files install when nothing fails');
    assert.equal(out.rollbackNew, true, 'a rollback removes the files the update created');

    // ---------- (F) a backup made by the OLD update.php is read and put back by the new one ----------
    say('\n(F) a backup made by the old update.php (the one on the host now)');
    const oldSrc = fs.readFileSync(path.join(__dirname, 'fixtures', 'old-update.php'), 'utf8');
    const newUpdate = fs.readFileSync(path.join(site, 'update.php'));
    fs.writeFileSync(path.join(site, 'update.php'), oldSrc); // the host's update.php as it is today
    const oldBefore = fs.readFileSync(path.join(site, 'errors.js'));
    const oldCss = fs.readFileSync(path.join(site, 'app.css'));
    const f0 = good();
    f0['errors.js'] = Buffer.concat([f0['errors.js'], Buffer.from('\n// from the old updater\n')]);
    f0['app.css'] = Buffer.concat([f0['app.css'], Buffer.from('\n/* old updater */\n')]);
    f0['brand-new-file.js'] = Buffer.from('// the update creates this');
    const oldInfo = await (await info(cookie)).json();
    const oldRes = await post('apply', {}, zipOf(f0), cookie, oldInfo.token);
    say(`    old update.php applied a package: ${oldRes.status}, backup ${oldRes.body.backup}`);
    assert.equal(oldRes.status, 200, JSON.stringify(oldRes.body));
    assert.ok(fs.existsSync(path.join(site, 'brand-new-file.js')));
    const oldBackup = oldRes.body.backup;
    assert.ok(fs.existsSync(path.join(site, 'data', 'update_backups', oldBackup, '.meta.json')), 'old backup format: .meta.json');
    // now the new update.php is put in, as the install will do, and it lists and rolls the old backup back
    fs.writeFileSync(path.join(site, 'update.php'), newUpdate);
    const listed = await (await info(cookie)).json();
    const entry = listed.backups.find((b) => b.id === oldBackup);
    assert.ok(entry, 'the new update.php lists the old backup');
    say(`    the new update.php lists it: ${entry.files} files, from ${entry.from}`);
    const oldRb = await post('rollback', { backup: oldBackup }, null, cookie, listed.token);
    say(`    rollback of the old backup by the new update.php: ${oldRb.status}, ${oldRb.body.restored} files restored`);
    assert.equal(oldRb.status, 200, JSON.stringify(oldRb.body));
    assert.deepEqual(fs.readFileSync(path.join(site, 'errors.js')), oldBefore, 'errors.js is back');
    assert.deepEqual(fs.readFileSync(path.join(site, 'app.css')), oldCss, 'app.css is back');
    assert.ok(!fs.existsSync(path.join(site, 'brand-new-file.js')), 'the file the old update created is removed');
    say('    files back as they were, the created file removed');

    say('\nupdate e2e OK — A syntax error refused and nothing changed · B protected files refused, html/json/update code need the preflight, 8 MB cap · C 403 without backup.manage · D rescue link restores (also with the program broken), once, 2 hours, no includes · E all or none');
  } finally {
    server.kill();
    for (const d of [site, sessions]) fs.rmSync(d, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
