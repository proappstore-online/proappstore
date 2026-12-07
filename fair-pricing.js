/* Educational calculator only: no billing or tracking. Platform fee is 10% of each transaction. */
(function () {
  'use strict';
  const FEE_RATE = 0.10;
  function calculate({ amount, count }) {
    for (const value of [amount, count]) {
      if (!Number.isFinite(value) || value < 0) throw new RangeError('Use finite, nonnegative values.');
    }
    if (!Number.isInteger(count)) throw new RangeError('Use a whole number of sales.');
    const unitPlatform = Math.round(amount * FEE_RATE * 100) / 100;
    const unitCreator = Math.round((amount - unitPlatform) * 100) / 100;
    return {
      gross: amount * count,
      platform: unitPlatform * count,
      creator: unitCreator * count,
      unitPlatform, unitCreator,
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { calculate, FEE_RATE };
  if (typeof document === 'undefined') return;
  const form = document.getElementById('fair-calculator');
  if (!form) return;
  form.addEventListener('submit', event => event.preventDefault());
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  function render() {
    const error = document.getElementById('fair-error');
    const results = document.getElementById('fair-results');
    if (!form.checkValidity()) {
      error.textContent = 'Enter valid values in every field to calculate the split.';
      results.hidden = true;
      return;
    }
    const result = calculate({ amount: Number(form.elements.amount.value), count: Number(form.elements.count.value) });
    error.textContent = '';
    results.hidden = false;
    document.getElementById('fair-creator').textContent = money.format(result.creator);
    document.getElementById('fair-share').textContent = '90% of ' + money.format(result.gross) + ' in sales';
    document.getElementById('fair-gross').textContent = money.format(result.gross);
    document.getElementById('fair-platform').textContent = money.format(result.platform);
    document.getElementById('fair-unit-platform').textContent = money.format(result.unitPlatform);
    document.getElementById('fair-unit-creator').textContent = money.format(result.unitCreator);
  }
  form.addEventListener('input', render);
  render();
})();
