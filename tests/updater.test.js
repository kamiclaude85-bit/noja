'use strict';

// The watchdog (boot.js): restart after an update (code 75), put the old version back when a new
// one breaks while on trial, and end with the bot when it is switched off (code 0).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BOOT = fs.readFileSync(path.join(__dirname, '..', 'boot.js'), 'utf8');

/** A folder with boot.js and a tiny src/index.js. */
function folder(indexJs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-boot-'));
  fs.writeFileSync(path.join(root, 'boot.js'), BOOT);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'index.js'), indexJs);
  fs.mkdirSync(path.join(root, 'data', 'updates'), { recursive: true });
  return root;
}
const run = (root) => spawnSync(process.execPath, [path.join(root, 'boot.js')], { cwd: root, encoding: 'utf8', timeout: 30000 });
const runs = (root) => (fs.existsSync(path.join(root, 'runs.txt')) ? fs.readFileSync(path.join(root, 'runs.txt'), 'utf8') : '');

test('watchdog: a new version that breaks on trial is replaced by the old one', () => {
  // the "new" version breaks at once; the backup ("old") version runs and is switched off
  const root = folder("require('fs').appendFileSync(require('path').join(__dirname,'..','runs.txt'),'new;'); process.exit(1);");
  const backup = path.join(root, 'data', 'updates', 'backup', 'src');
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(path.join(backup, 'index.js'), "require('fs').appendFileSync(require('path').join(__dirname,'..','runs.txt'),'old;'); process.exit(0);");
  fs.writeFileSync(path.join(root, 'data', 'updates', 'pending.json'), JSON.stringify({ from: 'v1', to: 'v2', at: Date.now() }));
  const r = run(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runs(root), 'new;old;');
  assert.ok(!fs.existsSync(path.join(root, 'data', 'updates', 'pending.json')));
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'data', 'updates', 'failed.json'), 'utf8')).v2, 'v2 is not tried again');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data', 'updates', 'last.json'), 'utf8')).status, 'rolled-back');
});

test('watchdog: code 75 starts the new version; code 0 ends it', () => {
  // first run asks for a restart (as after an update), the second ends
  const root = folder("const fs=require('fs'),p=require('path').join(__dirname,'..','runs.txt'); const n=fs.existsSync(p)?fs.readFileSync(p,'utf8').length:0; fs.appendFileSync(p,'x'); process.exit(n?0:75);");
  const r = run(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runs(root), 'xx');
  assert.match(r.stdout, /starting the new version/);
});

test('watchdog: code 0 right after an update was put in still starts the new version', () => {
  // first run: puts an update in (pending.json) and ends with 0 (the race of Nov 2026);
  // second run: the new version confirms it (pending.json gone) and is switched off
  const root = folder("const fs=require('fs'),path=require('path'),p=path.join(__dirname,'..','runs.txt'),u=path.join(__dirname,'..','data','updates','pending.json'); const n=fs.existsSync(p)?fs.readFileSync(p,'utf8').length:0; fs.appendFileSync(p,'x'); if(!n) fs.writeFileSync(u, JSON.stringify({from:'v1',to:'v2',at:Date.now()})); else fs.rmSync(u,{force:true}); process.exit(0);");
  const r = run(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runs(root), 'xx');
});
