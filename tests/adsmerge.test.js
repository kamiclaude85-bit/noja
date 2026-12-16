'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { keepArchive } = require('../public/ads-merge.js');

test('full reload keeps archived ads, live ones win', () => {
  const prev = new Map([['a', { token: 'a', v: 'old-live' }], ['arch', { token: 'arch', v: 'archived' }]]);
  const m = keepArchive(prev, [{ token: 'a', v: 'new-live' }, { token: 'b', v: 'new' }]);
  assert.deepEqual([...m.keys()].sort(), ['a', 'arch', 'b']);
  assert.equal(m.get('a').v, 'new-live');
  assert.equal(m.get('arch').v, 'archived');
});

test('without a loaded archive only the live answer is held', () => {
  const m = keepArchive(null, [{ token: 'x' }]);
  assert.deepEqual([...m.keys()], ['x']);
});
