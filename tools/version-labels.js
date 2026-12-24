/* At a build: add .01 to the label of the part (panel / bot) whose shipped files changed since the last one. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'public', 'labels.js');
const SELF = path.join('public', 'labels.js');

/** One hash of these files and folders (line endings and the labels file itself left out). */
function hashOf(names) {
  const files = [];
  const walk = (rel) => {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) return;
    if (fs.statSync(full).isDirectory()) for (const n of fs.readdirSync(full)) walk(path.join(rel, n));
    else if (path.normalize(rel) !== SELF) files.push(path.normalize(rel));
  };
  names.forEach(walk);
  const h = crypto.createHash('sha256');
  for (const f of files.sort()) h.update(f.split(path.sep).join('/')).update(fs.readFileSync(path.join(ROOT, f)).toString('latin1').replace(/\r/g, ''), 'latin1');
  return h.digest('hex').slice(0, 16);
}

const next = (label) => { const [, major, minor] = /^v(\d+)(?:\.(\d+))?$/.exec(label); return `v${major}.${String(Number(minor || 0) + 1).padStart(2, '0')}`; };

/** parts: { panel: [paths], bot: [paths] } → the labels of this build, written back to public/labels.js. */
module.exports = function bumpLabels(parts) {
  let text = fs.readFileSync(FILE, 'utf8');
  // counted from the last committed labels, so building again before a commit does not add another .01
  let base = null;
  try { base = execFileSync('git', ['show', 'HEAD:./public/labels.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch (_) { /* not committed yet: the file's own */ }
  const read = (k) => new RegExp(`${k}: '([^']*)'`).exec(base || text)[1];
  const out = {};
  for (const part of ['panel', 'bot']) {
    const hash = hashOf(parts[part]);
    // no committed labels: the label in the file is this build's
    out[part] = base && read(`${part}Hash`) !== hash ? next(read(part)) : read(part);
    if (out[part] !== read(part)) console.log(`${part} is now ${out[part]}: add its line to VERSIONS.md`);
    text = text.replace(new RegExp(`${part}: '[^']*'`), `${part}: '${out[part]}'`).replace(new RegExp(`${part}Hash: '[^']*'`), `${part}Hash: '${hash}'`);
  }
  fs.writeFileSync(FILE, text);
  return out;
};
