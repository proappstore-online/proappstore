const { test, expect } = require('@playwright/test');
const baseURL = process.env.PAS_FAIR_BASE_URL || 'http://127.0.0.1:4173';

test('pricing model states the 10 percent transaction fee and updates the split', async ({ page }) => {
  await page.goto(baseURL + '/fair-pricing');
  await expect(page.getByText('No subscription', { exact: true }).first()).toBeVisible();
  await expect(page.locator('#fair-creator')).toHaveText('$1,800.00');
  await expect(page.locator('#fair-platform')).toHaveText('$200.00');
  await page.locator('[name=amount]').fill('9.99');
  await page.locator('[name=count]').fill('3');
  await expect(page.locator('#fair-unit-platform')).toHaveText('$1.00');
  await expect(page.locator('#fair-unit-creator')).toHaveText('$8.99');
  await page.locator('[name=count]').fill('0');
  await expect(page.locator('#fair-platform')).toHaveText('$0.00');
  await page.locator('[name=count]').fill('1.5');
  await expect(page.locator('#fair-results')).toBeHidden();
  await expect(page.getByRole('alert')).toContainText('Enter valid values');
});

test('calculator fits narrow and desktop screens in both themes', async ({ page }) => {
  await page.goto(baseURL + '/fair-pricing');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator('#calculator').scrollIntoViewIfNeeded();
      await expect(page.locator('#fair-creator')).toBeVisible();
    }
  }
});
