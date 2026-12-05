// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Settlement engine — pure functions for computing earnings and splits
//
// This replaces karma's services/earnings_engine.py. All money is integer paise.
// The provider's share (80%) is a SETTING held in chitragupta's
// workspace_members.default_commission_rate, not a constant here.

/**
 * Compute the settlement split for a completed job.
 *
 * @param {Object} params
 * @param {number} params.gross_paise - Gross amount in paise (from job payload)
 * @param {number} [params.commission_rate_bps=2000] - Platform commission in basis points (2000 = 20%)
 * @returns {Object} Settlement breakdown
 */
export function computeSettlement({ gross_paise, commission_rate_bps = 2000 }) {
  if (!Number.isInteger(gross_paise) || gross_paise < 0) {
    throw new Error('gross_paise must be a non-negative integer');
  }
  if (!Number.isInteger(commission_rate_bps) || commission_rate_bps < 0 || commission_rate_bps > 10000) {
    throw new Error('commission_rate_bps must be an integer between 0 and 10000');
  }

  // Commission in paise (floor division)
  const commission_paise = Math.floor((gross_paise * commission_rate_bps) / 10000);
  // Net to provider (remainder)
  const net_paise = gross_paise - commission_paise;

  // Verify the split adds up exactly
  if (gross_paise !== commission_paise + net_paise) {
    throw new Error('Settlement split does not add up');
  }

  return {
    gross_paise,
    commission_paise,
    net_paise,
    commission_rate_bps,
    currency: 'INR',
  };
}

/**
 * Compute settlements for multiple jobs at once.
 */
export function computeBatchSettlements(jobs, commission_rate_bps = 2000) {
  return jobs.map((job) => {
    const gross_paise = job.payload?.gross_paise || 0;
    return {
      job_id: job.id,
      ...computeSettlement({ gross_paise, commission_rate_bps }),
    };
  });
}

/**
 * Format paise as a currency string for display.
 */
export function fmtPaise(paise, currency = 'INR') {
  const minor = { JPY: 0, KRW: 0 }[currency] ?? 2;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    minimumFractionDigits: minor,
    maximumFractionDigits: minor,
  }).format((paise || 0) / 10 ** minor);
}

/**
 * Parse a currency string back to paise.
 * Returns null if parsing fails.
 */
export function parsePaise(str, currency = 'INR') {
  if (typeof str !== 'string') return null;
  const minor = { JPY: 0, KRW: 0 }[currency] ?? 2;
  try {
    const parts = new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: minor,
      maximumFractionDigits: minor,
    }).formatToParts(Number(str.replace(/[^\d.-]/g, '')));
    // This is a best-effort reverse; better to store paise directly
    const num = Number(str.replace(/[^\d.-]/g, ''));
    return Math.round(num * 10 ** minor);
  } catch {
    return null;
  }
}

/**
 * Calculate provider's available balance from settlements and withdrawals.
 */
export function calculateAvailableBalance(settlements, withdrawals) {
  const totalNet = settlements.reduce((sum, s) => sum + Number(s.net_paise || 0), 0);
  const totalWithdrawn = withdrawals
    .filter((w) => w.status === 'paid')
    .reduce((sum, w) => sum + Number(w.amount_paise || 0), 0);
  const totalPending = withdrawals
    .filter((w) => w.status === 'requested' || w.status === 'processing')
    .reduce((sum, w) => sum + Number(w.amount_paise || 0), 0);

  return {
    total_net_paise: totalNet,
    total_withdrawn_paise: totalWithdrawn,
    total_pending_paise: totalPending,
    available_paise: totalNet - totalWithdrawn - totalPending,
    currency: 'INR',
  };
}

/**
 * Validate a withdrawal request.
 */
export function validateWithdrawal({ amount_paise, available_paise, upi_id, kyc_state }) {
  if (!Number.isInteger(amount_paise) || amount_paise <= 0) {
    return { valid: false, error: 'amount_paise must be a positive integer' };
  }
  if (amount_paise > available_paise) {
    return { valid: false, error: `Insufficient balance. Available: ${fmtPaise(available_paise)}` };
  }
  if (!upi_id || typeof upi_id !== 'string' || !upi_id.includes('@')) {
    return { valid: false, error: 'Valid UPI ID required' };
  }
  if (kyc_state === 'rejected') {
    return { valid: false, error: 'KYC rejected. Cannot process withdrawal.' };
  }
  return { valid: true };
}