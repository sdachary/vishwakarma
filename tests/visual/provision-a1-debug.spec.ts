import { test, expect } from '@playwright/test';

test.describe('Debug Provision A1 Page', () => {
  const adminPassword = process.env.ADMIN_PASSWORD || 'test-admin-password';

  test.beforeEach(async ({ page }) => {
    await page.setExtraHTTPHeaders({
      'Authorization': `Basic ${Buffer.from(`admin:${adminPassword}`).toString('base64')}`
    });
  });

  test('page loads and shows basic structure', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', msg => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });
    page.on('pageerror', error => {
      errors.push(error.message);
    });

    await page.goto('/provision-a1.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(2000);

    console.log('Console errors:', errors);
    
    // Check what's on the page
    const html = await page.content();
    console.log('Page title:', await page.title());
    console.log('Body text (first 500 chars):', (await page.locator('body').innerText()).slice(0, 500));
    
    // Check for template section
    const stepTemplate = await page.locator('#step-template').count();
    const templateGrid = await page.locator('#templateGrid').count();
    const wizardContainer = await page.locator('#wizardContainer').count();
    
    console.log('#step-template count:', stepTemplate);
    console.log('#templateGrid count:', templateGrid);
    console.log('#wizardContainer count:', wizardContainer);
    
    // Check for script errors
    expect(errors.length).toBe(0);
  });

  test('JavaScript executes and populates templates', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', msg => {
      if (msg.type() === 'error') {
        errors.push(msg.text());
      }
    });

    await page.goto('/provision-a1.html', { waitUntil: 'networkidle' });
    await page.waitForTimeout(3000);

    // Check if template cards are rendered
    const templateCards = await page.locator('.template-card').count();
    console.log('Template cards rendered:', templateCards);
    
    // Check if loadTemplates ran
    const templateGridHtml = await page.locator('#templateGrid').innerHTML();
    console.log('templateGrid HTML length:', templateGridHtml.length);
    console.log('templateGrid HTML (first 200):', templateGridHtml.slice(0, 200));
    
    expect(errors.length).toBe(0);
  });
});