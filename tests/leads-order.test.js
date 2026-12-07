/* Lead order for experts: newest created first (id as tiebreak), no created time last; a new note does not move a lead. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/leads');

test('byNewest: created desc, id tiebreak, missing created last, updates do not matter', () => {
  const leads = [
    { id: 'a', createdAt: 100 },
    { id: 'z', createdAt: 300, notes: [{ t: 9e12 }], updatedAt: 9e12 }, // just got a note: still by created
    { id: 'm' },                                                       // imported without a created time
    { id: 'b', createdAt: 300 },
    { id: 'c', createdAt: 200 },
  ];
  assert.deepEqual(leads.slice().sort(L.byNewest).map((l) => l.id), ['z', 'b', 'c', 'a', 'm']);
});
