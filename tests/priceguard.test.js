const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/parser');

test('server guard: a car price floor or ceiling under 50 million toman is rejected', () => {
  for (const c of [{ priceMax: 6e6 }, { priceMin: 6e6 }, { searchUrl: 'https://divar.ir/s/tehran/car?price=-6000000' }]) assert.match(P.priceError(c), /۵۰ میلیون/);
  for (const c of [{}, { priceMax: null }, { priceMin: 5e7, priceMax: 6e9 }]) assert.strictEqual(P.priceError(c), '');
});
