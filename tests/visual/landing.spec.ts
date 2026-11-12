import { test, expect } from '@playwright/test';

test('landing page loads services', async ({ page }) => {
  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      console.log('CONSOLE ERROR:', msg.text());
    }
  });
  page.on('pageerror', error => {
    console.log('PAGE ERROR:', error.message);
  });
  
  await page.goto('https://vishwakarma.vayalabs.in/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  
  // Check if services are rendered
  const svcCount = await page.locator('.svc').count();
  console.log('Service cards rendered:', svcCount);
  
  // Check if skeleton loaders are still visible
  const skeletonCount = await page.locator('.skeleton').count();
  console.log('Skeleton loaders visible:', skeletonCount);
  
  // Check for error messages
  const errorMsg = await page.locator('.lp-card:has-text("could not be loaded")').count();
  console.log('Error messages:', errorMsg);
  
  console.log('Errors captured:', errors);
  
  expect(svcCount).toBeGreaterThan(0);
});
