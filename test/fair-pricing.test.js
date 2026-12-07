const test = require('node:test');
const assert = require('node:assert/strict');
const { calculate } = require('../fair-pricing.js');
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
test('the platform takes 10 percent of each transaction and the creator receives the rest', () => {
  const r = calculate({ amount: 20, count: 100 });
  close(r.gross, 2000); close(r.platform, 200); close(r.creator, 1800);
  close(r.unitPlatform, 2); close(r.unitCreator, 18);
  close(r.platform + r.creator, r.gross);
});
test('no sales means no fee', () => {
  for (const input of [{ amount: 20, count: 0 }, { amount: 0, count: 50 }]) {
    const r = calculate(input); close(r.gross, 0); close(r.platform, 0); close(r.creator, 0);
  }
});
test('the fee is rounded to the cent per sale and never exceeds the price', () => {
  const r = calculate({ amount: 0.99, count: 3 });
  close(r.unitPlatform, 0.10); close(r.unitCreator, 0.89);
  close(r.unitPlatform + r.unitCreator, 0.99);
});
test('invalid numbers fail explicitly', () => {
  for (const input of [{ amount: NaN, count: 1 }, { amount: -1, count: 1 }, { amount: 1, count: Infinity }, { amount: 1, count: .5 }, { amount: 1, count: -1 }]) {
    assert.throws(() => calculate(input), RangeError);
  }
});
