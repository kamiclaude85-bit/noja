/** Team alerts: recipient selection with the team pref on/off, and one notification per user. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const PERM_OWNER = 'owner';

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:\\xampp\\php\\php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const php = findPhp();
if (!php) { console.log('teamalerts test skipped: PHP not found (set PHP_BIN)'); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-ta-'));
try {
  const site = path.join(dir, 'site');
  fs.mkdirSync(path.join(site, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'host', 'lib'), path.join(site, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(site, 'config.php'), `<?php
const RADYAB_DB_DRIVER = 'sqlite';
const RADYAB_DB_HOST = 'localhost';
const RADYAB_DB_NAME = '';
const RADYAB_DB_USER = '';
const RADYAB_DB_PASS = '';
const RADYAB_DB_SQLITE = __DIR__ . '/data/radyab.sqlite';
const RADYAB_BOT_KEY = 'rk_test';
`);
  const raw = execFileSync(php, ['-d', 'display_errors=1', path.join(ROOT, 'tests', 'php', 'teamalerts-check.php'), site], { encoding: 'utf8', maxBuffer: 1 << 24 });
  const start = raw.indexOf('{"');
  assert.ok(start >= 0, 'no result: ' + raw.slice(0, 600));
  assert.ok(start === 0 || !/(Warning|Notice|Deprecated|Fatal error)/.test(raw.slice(0, start)), 'PHP warning: ' + raw.slice(0, start).slice(0, 400));
  const o = JSON.parse(raw.slice(start));
  const team = Object.fromEntries(o.defaults);
  assert.deepEqual([team.mgr, team.s1, team.s2], [false, false, false], 'team alerts are OFF by default for everybody');
  assert.deepEqual(o.staleIgnored, [false, false], 'an old stored team=true is ignored');
  assert.deepEqual(o.teamOffRcpts, ['s1'], 'team off: only the assignee hears an event');
  assert.equal(o.teamOn.length, 3, 'assignee + owner + manager');
  assert.ok(o.teamOn.includes('s1') && o.teamOn.includes('mgr*') && o.teamOn.some((x) => x !== 's1' && x !== 'mgr*' && x.endsWith('*')), 'the assignee plainly, the team members marked');
  assert.deepEqual(o.dedupe.filter((x) => x.startsWith('mgr')), ['mgr'], 'a manager who is also the assignee is one entry, not a team one');
  assert.equal(o.dedupe.length, 2);
  assert.equal(o.bossOff.length, 2, 'owner turned the team off: not in the list');
  assert.deepEqual(o.salesCannot[0], false, 'a sales user cannot turn the team on');
  assert.ok(!o.salesCannot[1].some((x) => x.startsWith('s2')));
  assert.deepEqual(o.allOff, ['s1'], 'every team pref off: only the assignee');
  assert.deepEqual(o.sent.map(([u]) => u), ['s1', 'mgr', PERM_OWNER], 'a new lead goes only to its assignee (unassigned: the owner), even with the team on');
  assert.ok(o.sent.every(([, t]) => t.startsWith('لید جدید: نیما ') && !t.startsWith('[')), 'the title carries the name');
  assert.ok(o.sent.every(([, t]) => t.includes('۰۹۱۲۰۰۰۰۰۰۰')), 'and the phone');
  assert.ok(o.sent.every(([, , b]) => b === 'پژو 206 می‌خواهم'), 'the body has no «اینستاگرام: @x comment:» wrapper');
  console.log('teamalerts test: all checks passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
