/* The bot's side of the error log: cleaning (the same cases as the host's PHP), no lead words, the queue. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scrub, entryOf, ErrorQueue } = require('../src/errlog');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'scrub-cases.json'), 'utf8'));

test('scrub: phone numbers, ad tokens, keys, session ids and e-mails never stay (same cases as the host)', () => {
  for (const [input, want] of CASES) assert.equal(scrub(input), want, input);
  assert.equal(scrub('x'.repeat(500)).length <= 300, true, 'cut to 300');
});

test('an error from the leads code keeps only its kind', () => {
  const e = new TypeError('cannot read name of علی رضایی 09123456789');
  const w = entryOf(e, { path: '/home/x/src/leadmatch.js', line: 12 });
  assert.equal(w.message, 'TypeError (در بخش لیدها)');
  assert.equal(w.path, 'leadmatch.js');
  assert.ok(!/علی|0912/.test(JSON.stringify(w)));
  // any other file: cleaned, kept
  const o = entryOf(new Error('boom 09121112222'), { path: 'scanner.js', line: 9 });
  assert.equal(o.message, 'boom [شماره]');
  assert.equal(o.line, 9);
});

test('the queue is kept on disk, sent in order, and dropped when it went up', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radyab-eq-'));
  const q = new ErrorQueue(dir);
  q.add(new Error('first'), { path: 'a.js', line: 1 });
  q.add(new Error('second token=abcd1234'), { path: 'b.js', line: 2 });
  const again = new ErrorQueue(dir); // after a restart
  assert.deepEqual(again.peek().map((e) => e.message), ['first', 'second [محرمانه]']);
  again.drop(1);
  assert.deepEqual(new ErrorQueue(dir).peek().map((e) => e.message), ['second [محرمانه]']);
  // it never throws and never grows without end
  for (let i = 0; i < 100; i++) q.add(new Error(`e${i}`), { path: 'c.js' });
  assert.ok(q.peek(500).length <= 60);
  assert.doesNotThrow(() => q.add(null));
  fs.rmSync(dir, { recursive: true, force: true });
});
