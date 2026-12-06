// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Visual regression tests for Provider Guide

import { test, expect } from '@playwright/test';

const PROVIDER_BASE = process.env.PROVIDER_BASE || 'http://localhost:8080';

test.describe('Provider Guide — Visual Regression', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/login`);
  });

  test('provider guide renders correctly', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/guide`);
    await page.waitForLoadState('networkidle');
    
    // Check main elements
    await expect(page.locator('h1')).toContainText('User Guide');
    await expect(page.locator('text=Everything you need to know')).toBeVisible();
    
    // Check getting started section
    await expect(page.locator('text=Getting Started')).toBeVisible();
    await expect(page.locator('text=For Compute Providers')).toBeVisible();
    
    // Check key features
    await expect(page.locator('text=Key Features')).toBeVisible();
    await expect(page.locator('text=Node Registration')).toBeVisible();
    await expect(page.locator('text=Job Distribution')).toBeVisible();
    await expect(page.locator('text=Heartbeat Monitoring')).toBeVisible();
    await expect(page.locator('text=Earnings Tracking')).toBeVisible();
    
    // Check common tasks
    await expect(page.locator('text=Common Tasks')).toBeVisible();
    await expect(page.locator('text=Register as a Compute Provider')).toBeVisible();
    await expect(page.locator('text=Monitor Your Jobs')).toBeVisible();
    await expect(page.locator('text=Check Your Earnings')).toBeVisible();
    await expect(page.locator('text=Request a Withdrawal')).toBeVisible();
    await expect(page.locator('text=Monitor Node Health')).toBeVisible();
    
    // Check earnings model
    await expect(page.locator('text=Earnings Model')).toBeVisible();
    await expect(page.locator('table')).toBeVisible();
    
    // Check scheduler & reliability
    await expect(page.locator('text=Scheduler')).toBeVisible();
    await expect(page.locator('text=Stale detection')).toBeVisible();
    await expect(page.locator('text=Job reassignment')).toBeVisible();
    
    // Check security & privacy
    await expect(page.locator('text=Security & Privacy')).toBeVisible();
    
    // Check troubleshooting
    await expect(page.locator('text=Troubleshooting')).toBeVisible();
    await expect(page.locator('table')).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-guide.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('provider guide responsive at mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${PROVIDER_BASE}/provider/guide`);
    await page.waitForLoadState('networkidle');
    
    await expect(page.locator('h1')).toContainText('User Guide');
    await expect(page.locator('text=Getting Started')).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-guide-mobile.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('guide has proper heading hierarchy', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/guide`);
    await page.waitForLoadState('networkidle');
    
    // Check heading hierarchy
    const h1 = page.locator('h1');
    await expect(h1).toHaveCount(1);
    
    const h2s = page.locator('h2');
    await expect(h2s.first()).toBeVisible();
    
    const h3s = page.locator('h3');
    await expect(h3s.first()).toBeVisible();
  });
});