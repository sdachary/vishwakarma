// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Visual regression tests for Provider Dashboard

import { test, expect } from '@playwright/test';

const PROVIDER_BASE = process.env.PROVIDER_BASE || 'http://localhost:8080';

test.describe('Provider Dashboard — Visual Regression', () => {
  test.beforeEach(async ({ page }) => {
    // Mock auth session
    await page.goto(`${PROVIDER_BASE}/login`);
    // In real tests, you'd log in here or use a pre-authenticated context
    // For visual regression, we check the page structure renders correctly
  });

  test('provider dashboard renders correctly', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/dashboard`);
    
    // Wait for page to load
    await page.waitForLoadState('networkidle');
    
    // Check main elements
    await expect(page.locator('h1')).toContainText('Dashboard');
    await expect(page.locator('text=Welcome back')).toBeVisible();
    
    // Check stats grid
    await expect(page.locator('.stats-grid')).toBeVisible();
    await expect(page.locator('.stat-card').first()).toBeVisible();
    
    // Check sections
    await expect(page.locator('text=Recent Jobs')).toBeVisible();
    await expect(page.locator('text=Your Nodes')).toBeVisible();
    
    // Check privacy panel
    await expect(page.locator('#privacy-data')).toBeVisible();
    await expect(page.locator('text=Privacy & Data')).toBeVisible();
    
    // Take screenshot for visual regression
    await expect(page).toHaveScreenshot('provider-dashboard.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('provider dashboard responsive at mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${PROVIDER_BASE}/provider/dashboard`);
    await page.waitForLoadState('networkidle');
    
    // Check mobile layout
    await expect(page.locator('h1')).toContainText('Dashboard');
    await expect(page.locator('.stats-grid')).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-dashboard-mobile.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('provider dashboard responsive at tablet', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(`${PROVIDER_BASE}/provider/dashboard`);
    await page.waitForLoadState('networkidle');
    
    await expect(page).toHaveScreenshot('provider-dashboard-tablet.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('register node modal opens', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/dashboard`);
    await page.waitForLoadState('networkidle');
    
    // Click register node button
    await page.click('#registerNodeBtn');
    
    // Check modal opens
    await expect(page.locator('#registerModal')).toBeVisible();
    await expect(page.locator('#registerModal h2')).toContainText('Register New Node');
    
    // Check form fields
    await expect(page.locator('#nodeName')).toBeVisible();
    await expect(page.locator('#cpuCores')).toBeVisible();
    await expect(page.locator('#ramMb')).toBeVisible();
    await expect(page.locator('#nodeKind')).toBeVisible();
    
    await expect(page).toHaveScreenshot('register-node-modal.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('privacy panel has provider-specific features', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/dashboard`);
    await page.waitForLoadState('networkidle');
    
    // Scroll to privacy panel
    await page.locator('#privacy-data').scrollIntoViewIfNeeded();
    
    // Check provider-specific DPDP features exist
    await expect(page.locator('text=Resource withdrawal')).toBeVisible();
    await expect(page.locator('text=Job history erasure')).toBeVisible();
    await expect(page.locator('text=Provider data export')).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-dpdp-features.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });
});