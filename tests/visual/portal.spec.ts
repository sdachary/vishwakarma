import { test, expect } from '@playwright/test';

test.describe('Visual Regression - Portal', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/portal.html');
  });

  test('stat cards', async ({ page }) => {
    await expect(page.locator('.stats-grid')).toHaveScreenshot('stats-grid.png');
  });

  test('table view', async ({ page }) => {
    await expect(page.locator('.table-wrap')).toHaveScreenshot('table-view.png');
  });

  test('sidebar', async ({ page }) => {
    await expect(page.locator('.sidebar')).toHaveScreenshot('sidebar.png');
  });

  test('full portal', async ({ page }) => {
    await expect(page).toHaveScreenshot('full-portal.png', {
      fullPage: true,
      maxDiffPixels: 200,
    });
  });
});