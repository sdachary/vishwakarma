// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSettlement,
  computeBatchSettlements,
  fmtPaise,
  calculateAvailableBalance,
  validateWithdrawal,
} from '../engine/marketplace/settle.mjs';

describe('settle - computeSettlement', () => {
  test('computes 80/20 split correctly for 10000 paise (₹100)', () => {
    const result = computeSettlement({ gross_paise: 10000, commission_rate_bps: 2000 });
    assert.strictEqual(result.gross_paise, 10000);
    assert.strictEqual(result.commission_paise, 2000); // 20%
    assert.strictEqual(result.net_paise, 8000); // 80%
    assert.strictEqual(result.commission_rate_bps, 2000);
  });

  test('computes split for odd amounts (floor division)', () => {
    const result = computeSettlement({ gross_paise: 10001, commission_rate_bps: 2000 });
    assert.strictEqual(result.gross_paise, 10001);
    assert.strictEqual(result.commission_paise, 2000); // floor(10001 * 0.2) = 2000
    assert.strictEqual(result.net_paise, 8001); // remainder
  });

  test('handles 0% commission (provider gets 100%)', () => {
    const result = computeSettlement({ gross_paise: 5000, commission_rate_bps: 0 });
    assert.strictEqual(result.commission_paise, 0);
    assert.strictEqual(result.net_paise, 5000);
  });

  test('handles 100% commission (platform gets all)', () => {
    const result = computeSettlement({ gross_paise: 5000, commission_rate_bps: 10000 });
    assert.strictEqual(result.commission_paise, 5000);
    assert.strictEqual(result.net_paise, 0);
  });

  test('split always adds up exactly', () => {
    for (const gross of [1, 100, 1000, 9999, 10000, 12345, 99999]) {
      for (const rate of [0, 100, 500, 1000, 2000, 3000, 5000, 9999, 10000]) {
        const result = computeSettlement({ gross_paise: gross, commission_rate_bps: rate });
        assert.strictEqual(
          result.gross_paise,
          result.commission_paise + result.net_paise,
          `Split mismatch for gross=${gross}, rate=${rate}`
        );
      }
    }
  });

  test('throws on negative gross_paise', () => {
    assert.throws(() => computeSettlement({ gross_paise: -1 }), /non-negative integer/);
  });

  test('throws on non-integer gross_paise', () => {
    assert.throws(() => computeSettlement({ gross_paise: 100.5 }), /non-negative integer/);
  });

  test('throws on invalid commission_rate_bps', () => {
    assert.throws(() => computeSettlement({ gross_paise: 1000, commission_rate_bps: -1 }), /between 0 and 10000/);
    assert.throws(() => computeSettlement({ gross_paise: 1000, commission_rate_bps: 10001 }), /between 0 and 10000/);
    assert.throws(() => computeSettlement({ gross_paise: 1000, commission_rate_bps: 100.5 }), /between 0 and 10000/);
  });
});

describe('settle - computeBatchSettlements', () => {
  test('computes settlements for multiple jobs', () => {
    const jobs = [
      { id: 'job-1', payload: { gross_paise: 10000 } },
      { id: 'job-2', payload: { gross_paise: 5000 } },
      { id: 'job-3', payload: { gross_paise: 0 } },
    ];
    const results = computeBatchSettlements(jobs, 2000);
    assert.strictEqual(results.length, 3);
    assert.strictEqual(results[0].job_id, 'job-1');
    assert.strictEqual(results[0].net_paise, 8000);
    assert.strictEqual(results[1].job_id, 'job-2');
    assert.strictEqual(results[1].net_paise, 4000);
    assert.strictEqual(results[2].job_id, 'job-3');
    assert.strictEqual(results[2].net_paise, 0);
  });

  test('handles jobs without gross_paise', () => {
    const jobs = [{ id: 'job-1', payload: {} }];
    const results = computeBatchSettlements(jobs, 2000);
    assert.strictEqual(results[0].gross_paise, 0);
    assert.strictEqual(results[0].net_paise, 0);
  });
});

describe('settle - fmtPaise', () => {
  test('formats paise as INR currency', () => {
    assert.strictEqual(fmtPaise(10000), '₹100.00');
    assert.strictEqual(fmtPaise(100), '₹1.00');
    assert.strictEqual(fmtPaise(1), '₹0.01');
    assert.strictEqual(fmtPaise(0), '₹0.00');
    assert.strictEqual(fmtPaise(12345), '₹123.45');
  });

  test('handles zero-decimal currencies', () => {
    // Intl.NumberFormat includes currency code for JPY/KRW in en-IN locale
    assert.match(fmtPaise(10000, 'JPY'), /10,000/);
    assert.match(fmtPaise(10000, 'KRW'), /10,000/);
  });
});

describe('settle - calculateAvailableBalance', () => {
  test('calculates balance correctly', () => {
    const settlements = [
      { net_paise: 8000 },
      { net_paise: 4000 },
      { net_paise: 2000 },
    ];
    const withdrawals = [
      { amount_paise: 5000, status: 'paid' },
      { amount_paise: 2000, status: 'requested' },
      { amount_paise: 1000, status: 'processing' },
      { amount_paise: 3000, status: 'rejected' }, // Should not count
    ];
    const result = calculateAvailableBalance(settlements, withdrawals);
    assert.strictEqual(result.total_net_paise, 14000);
    assert.strictEqual(result.total_withdrawn_paise, 5000);
    assert.strictEqual(result.total_pending_paise, 3000);
    assert.strictEqual(result.available_paise, 6000); // 14000 - 5000 - 3000
  });

  test('handles empty arrays', () => {
    const result = calculateAvailableBalance([], []);
    assert.strictEqual(result.total_net_paise, 0);
    assert.strictEqual(result.available_paise, 0);
  });
});

describe('settle - validateWithdrawal', () => {
  test('validates correct withdrawal', () => {
    const result = validateWithdrawal({
      amount_paise: 5000,
      available_paise: 10000,
      upi_id: 'user@upi',
      kyc_state: 'verified',
    });
    assert.strictEqual(result.valid, true);
  });

  test('rejects negative amount', () => {
    const result = validateWithdrawal({
      amount_paise: -100,
      available_paise: 10000,
      upi_id: 'user@upi',
      kyc_state: 'verified',
    });
    assert.strictEqual(result.valid, false);
    assert.match(result.error, /positive integer/);
  });

  test('rejects zero amount', () => {
    const result = validateWithdrawal({
      amount_paise: 0,
      available_paise: 10000,
      upi_id: 'user@upi',
      kyc_state: 'verified',
    });
    assert.strictEqual(result.valid, false);
  });

  test('rejects amount exceeding available', () => {
    const result = validateWithdrawal({
      amount_paise: 15000,
      available_paise: 10000,
      upi_id: 'user@upi',
      kyc_state: 'verified',
    });
    assert.strictEqual(result.valid, false);
    assert.match(result.error, /Insufficient balance/);
  });

  test('rejects invalid UPI ID', () => {
    const result = validateWithdrawal({
      amount_paise: 5000,
      available_paise: 10000,
      upi_id: 'invalid-upi',
      kyc_state: 'verified',
    });
    assert.strictEqual(result.valid, false);
    assert.match(result.error, /UPI ID/);
  });

  test('rejects missing UPI ID', () => {
    const result = validateWithdrawal({
      amount_paise: 5000,
      available_paise: 10000,
      upi_id: '',
      kyc_state: 'verified',
    });
    assert.strictEqual(result.valid, false);
  });

  test('rejects rejected KYC', () => {
    const result = validateWithdrawal({
      amount_paise: 5000,
      available_paise: 10000,
      upi_id: 'user@upi',
      kyc_state: 'rejected',
    });
    assert.strictEqual(result.valid, false);
    assert.match(result.error, /KYC rejected/);
  });

  test('allows pending KYC', () => {
    const result = validateWithdrawal({
      amount_paise: 5000,
      available_paise: 10000,
      upi_id: 'user@upi',
      kyc_state: 'pending',
    });
    assert.strictEqual(result.valid, true);
  });

  test('allows not_started KYC', () => {
    const result = validateWithdrawal({
      amount_paise: 5000,
      available_paise: 10000,
      upi_id: 'user@upi',
      kyc_state: 'not_started',
    });
    assert.strictEqual(result.valid, true);
  });
});