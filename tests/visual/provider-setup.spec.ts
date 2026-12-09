// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Visual regression tests for Provider Setup

import { test, expect } from '@playwright/test';

const PROVIDER_BASE = process.env.PROVIDER_BASE || 'http://localhost:8080';

test.describe('Provider Setup — Visual Regression', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/login`);
  });

  test('provider setup renders correctly', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/setup`);
    await page.waitForLoadState('networkidle');
    
    // Check main elements
    await expect(page.locator('h1')).toContainText('Set Up Your Node');
    await expect(page.locator('text=Turn your computer into a compute provider')).toBeVisible();
    
    // Check quick start section
    await expect(page.locator('text=Quick Start')).toBeVisible();
    await expect(page.locator('text=One-Click with Docker')).toBeVisible();
    
    // Check steps
    await expect(page.locator('.step').first()).toBeVisible();
    await expect(page.locator('text=Install Docker')).toBeVisible();
    await expect(page.locator('text=Run the Agent')).toBeVisible();
    await expect(page.locator('text=Verify in Dashboard')).toBeVisible();
    
    // Check manual setup section
    await expect(page.locator('text=Manual Setup (Python)')).toBeVisible();
    
    // Check troubleshooting
    await expect(page.locator('text=Troubleshooting')).toBeVisible();
    await expect(page.locator('.issue').first()).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-setup.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('provider setup responsive at mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${PROVIDER_BASE}/provider/setup`);
    await page.waitForLoadState('networkidle');
    
    await expect(page.locator('h1')).toContainText('Set Up Your Node');
    await expect(page.locator('.step').first()).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-setup-mobile.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('copy buttons exist for commands', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/setup`);
    await page.waitForLoadState('networkidle');
    
    // Check copy buttons exist
    const copyButtons = page.locator('.copy-btn');
    await expect(copyButtons.first()).toBeVisible();
    await expect(copyButtons.nth(1)).toBeVisible();
    await expect(copyButtons.nth(2)).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-setup-copy-buttons.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });
});