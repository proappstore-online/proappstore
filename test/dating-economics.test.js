const test = require('node:test');
const assert = require('node:assert/strict');
const { project } = require('../dating-economics.js');
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
const base = { mau: 1000, unitCost: .05, buyPercent: 2, avgSpend: 10 };
test('growth scenarios match the published table: 10 percent fee, 90 percent to the creator', () => {
  for (const mau of [1000, 10000, 100000, 1000000]) {
    const r = project({ ...base, mau });
    close(r.cost, mau * .05); close(r.gross, mau * .2); close(r.platform, mau * .02);
    close(r.creator, mau * .18); close(r.gap, mau * .03);
    close(r.gross, r.platform + r.creator);
  }
});
test('committed subsidy and reserve are distinct and the fee is not double counted', () => {
  const r = project({ ...base, mau: 10000, sponsor: 100, reserve: 1200 });
  close(r.gap, 200); close(r.runway, 6); close(r.platform, 200); close(r.subsidy, 100);
});
test('no sales, break-even, zero users and overhead are explicit', () => {
  const none = project({ ...base, buyPercent: 0 });
  close(none.platform, 0); close(none.gap, 50);
  const even = project({ ...base, buyPercent: 5 });
  close(even.platform, 50); close(even.gap, 0); assert.equal(even.runway, null);
  const empty = project({ ...base, mau: 0, overhead: 100 });
  close(empty.gross, 0); close(empty.gap, 100);
  close(project({ ...base, overhead: 50 }).gap, 80);
});
test('invalid or impossible inputs are rejected', () => {
  for (const override of [{ mau: -1 }, { mau: .5 }, { unitCost: NaN }, { reserve: Infinity }, { buyPercent: 101 }, { sponsor: -1 }, { avgSpend: -1 }]) {
    assert.throws(() => project({ ...base, ...override }), RangeError);
  }
});
