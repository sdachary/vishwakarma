// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Visual regression tests for Provider Wallet

import { test, expect } from '@playwright/test';

const PROVIDER_BASE = process.env.PROVIDER_BASE || 'http://localhost:8080';

test.describe('Provider Wallet — Visual Regression', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/login`);
  });

  test('provider wallet renders correctly', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/wallet`);
    await page.waitForLoadState('networkidle');
    
    // Check main elements
    await expect(page.locator('h1')).toContainText('Wallet');
    await expect(page.locator('text=Manage your earnings')).toBeVisible();
    
    // Check balance section
    await expect(page.locator('.balance-section')).toBeVisible();
    await expect(page.locator('.balance-amount')).toBeVisible();
    
    // Check stats grid
    await expect(page.locator('.stats-grid')).toBeVisible();
    await expect(page.locator('.stat-card').first()).toBeVisible();
    
    // Check payout section
    await expect(page.locator('.payout-section')).toBeVisible();
    await expect(page.locator('text=Request Withdrawal')).toBeVisible();
    await expect(page.locator('#payoutDest')).toBeVisible();
    await expect(page.locator('#payoutAmount')).toBeVisible();
    
    // Check transactions
    await expect(page.locator('.transactions-section')).toBeVisible();
    await expect(page.locator('text=Recent Transactions')).toBeVisible();
    
    // Check ledger verification
    await expect(page.locator('.ledger-verification')).toBeVisible();
    await expect(page.locator('text=Ledger Verification')).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-wallet.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('provider wallet responsive at mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${PROVIDER_BASE}/provider/wallet`);
    await page.waitForLoadState('networkidle');
    
    await expect(page.locator('h1')).toContainText('Wallet');
    await expect(page.locator('.balance-amount')).toBeVisible();
    
    await expect(page).toHaveScreenshot('provider-wallet-mobile.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });

  test('withdrawal modal opens', async ({ page }) => {
    await page.goto(`${PROVIDER_BASE}/provider/wallet`);
    await page.waitForLoadState('networkidle');
    
    // Click withdraw button
    await page.click('#withdrawBtn');
    
    // Check modal opens
    await expect(page.locator('#withdrawModal')).toBeVisible();
    await expect(page.locator('#withdrawModal h2')).toContainText('Request Withdrawal');
    
    // Check form fields
    await expect(page.locator('#withdrawDest')).toBeVisible();
    await expect(page.locator('#withdrawAmount')).toBeVisible();
    
    await expect(page).toHaveScreenshot('withdrawal-modal.png', {
      maxDiffPixels: 100,
      threshold: 0.2
    });
  });
});