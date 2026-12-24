const test = require('node:test');
const assert = require('node:assert');
const { tomanToMillion, millionToToman, moneyWords, carToman } = require('../public/ds-money.js');

test('money field conversions: full toman <-> million text, exact, and words', () => {
  // store = toman: typed million (decimals up to 6) -> exact toman, and back
  for (const [m, t] of [['1,500', '1500000000'], ['24.45', '24450000'], ['0.000001', '1'], ['24.450001', '24450001'], ['0', '0']]) {
    assert.strictEqual(millionToToman(m), t);
    assert.strictEqual(tomanToMillion(t).replace(/^0$/, '0'), m.replace(/,/g, '').replace(/^0\.000001$/, '0.000001'));
  }
  assert.strictEqual(millionToToman(''), '');
  assert.strictEqual(tomanToMillion('1234567'), '1.234567'); // never rounded
  assert.strictEqual(millionToToman('۲۴٫۴۵'), '24450000'); // Persian digits and separator
  assert.strictEqual(millionToToman('1500.5'), '1500500000'); // never 15,005
  assert.strictEqual(millionToToman('1500٫5'), '1500500000');
  assert.strictEqual(millionToToman('1500/5'), '1500500000');
  assert.strictEqual(millionToToman('۱۵۰۰'), '1500000000');
  // store = million: whole millions pass through unchanged, words read them as toman x 1e6
  assert.strictEqual(moneyWords('1500000000'), 'یک میلیارد و پانصد میلیون تومان');
  assert.strictEqual(moneyWords('0'), 'صفر تومان');
  assert.strictEqual(moneyWords(''), '');
});

test('car price: a typed number under 100 is billion toman, from 100 on million', () => {
  for (const [typed, toman] of [['6', '6000000000'], ['1.5', '1500000000'], ['۱٫۵', '1500000000'], ['99', '99000000000'], ['100', '100000000'], ['800', '800000000'], ['4,000', '4000000000'], ['', '']]) {
    assert.strictEqual(carToman(typed), toman, typed);
  }
});
