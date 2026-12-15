/*
 * The case page's two data rules: an inspection result keeps its meaning (approve → pass, has defects → issues, reject → fail + the ad is rejected),
 * and a booked visit is not a made visit (only a registered result sets the track step 'visited'). Server part run by PHP itself.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const W = require('../public/case-workspace.js');

function findPhp() {
  for (const c of [process.env.PHP_BIN, 'php', 'C:/xampp/php/php.exe'].filter(Boolean)) {
    try { execFileSync(c, ['-v'], { stdio: 'ignore' }); return c; } catch (_) { /* next */ }
  }
  return null;
}
const php = findPhp();
const skip = php ? false : 'PHP is not installed';
const LIB = (f) => path.join(__dirname, '..', 'host', 'lib', f).split(path.sep).join('/');
const entry = (b) => JSON.parse(execFileSync(php, ['-r', `define('RADYAB', true); if (!class_exists('CrmError')) { class CrmError extends Exception {} } require '${LIB('casework.php')}'; $b = json_decode(stream_get_contents(STDIN), true); try { echo json_encode(case_inspection_entry($b, ['at' => 1, 'note' => $b['note'] ?? ''])); } catch (CrmError $e) { echo json_encode(['error' => $e->getMessage()]); }`], { input: JSON.stringify(b), encoding: 'utf8' }));

test('inspection: approve → pass, not rejected', { skip }, () => {
  const r = entry({ result: 'pass' });
  assert.equal(r.entry.result, 'pass');
  assert.equal(r.reject, false);
});
test('inspection: has defects → issues, the defects text stays, the ad stays active', { skip }, () => {
  const r = entry({ result: 'issues', note: 'ضربه به گلگیر' });
  assert.equal(r.entry.result, 'issues');
  assert.equal(r.entry.note, 'ضربه به گلگیر');
  assert.equal(r.reject, false);
});
test('inspection: reject → fail, the ad is rejected with a listed reason (سایر when none)', { skip }, () => {
  let r = entry({ result: 'fail' });
  assert.equal(r.entry.result, 'fail'); assert.equal(r.reject, true); assert.equal(r.reason, 'سایر');
  r = entry({ result: 'fail', reason: 'شاسی آسیب‌دیده' });
  assert.equal(r.reason, 'شاسی آسیب‌دیده');
  assert.ok(entry({ result: 'maybe' }).error, 'an unknown result is refused');
});
test('inspection: the page maps every dialog outcome faithfully', () => {
  assert.equal(W.cwInspectResult('ok'), 'pass');
  assert.equal(W.cwInspectResult('issues'), 'issues');
  assert.equal(W.cwInspectResult('reject'), 'fail');
  assert.equal(W.cwInspectResult('x'), null);
});
test('inspection pills: three different results, old values still shown', () => {
  const s = (res) => ({ state: 'seen', stageIdx: 5, track: { inspection_done: res ? { result: res } : {} } });
  const txt = (res) => W.cwPillOf('expert', s(res), null, String)[1];
  assert.equal(txt('pass'), 'کارشناسی: تأیید شد');
  assert.equal(txt('issues'), 'کارشناسی: دارای ایراد');
  assert.equal(W.cwPillOf('expert', s('issues'), null, String)[0], 'p-wa');
  assert.equal(txt(undefined), 'کارشناسی', 'unknown/old: as before');
  assert.notEqual(txt('issues'), txt('pass'));
});

const visit = (o) => ({ id: 'V1', leadId: 'L1', adToken: 'T1', at: 5000, status: 'planned', ...o });
test('visit: a booked appointment is not a visit made', () => {
  const st = W.cwVisitState([visit()], 'L1', 'T1');
  assert.equal(st.kind, 'booked');
  const s = { state: 'seen', stageIdx: 0, track: {} };
  assert.equal(W.cwKey(s, st), 'visit');
  assert.deepEqual(W.cwPillOf('visit', s, st, (t) => `at${t}`), ['p-inf', 'بازدید: at5000'], 'the pill shows the appointment');
  assert.equal(s.track.visited, undefined, 'the track is not changed');
});
test('visit: a registered result (or the visited step) shows «بازدید شد»; other ads and cancelled visits do not count', () => {
  assert.equal(W.cwVisitState([visit({ status: 'done', result: 'liked' })], 'L1', 'T1').kind, 'done');
  assert.equal(W.cwPillOf('visit', { track: { visited: { at: 1 } } }, W.cwVisitState([visit()], 'L1', 'T1'), String)[1], 'بازدید شد');
  assert.equal(W.cwVisitState([visit({ status: 'cancelled' })], 'L1', 'T1'), null);
  assert.equal(W.cwVisitState([visit()], 'L1', 'T2'), null);
  assert.equal(W.cwVisitState([visit()], 'L2', 'T1'), null);
  assert.equal(W.cwKey({ state: 'new', track: {} }, null), 'new');
});
