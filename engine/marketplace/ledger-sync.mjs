// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Ledger sync — syncs settlements from vishwakarma to chitragupta ledger
//
// This replaces karma's services/sync_service.py. The settlement runs through
// the chitragupta ledger which already exists and is live (KAN-163, KAN-166):
// - POST /api/v1/karma/transaction (completed job → income row)
// - POST /api/v1/karma/payout (withdrawal → withdrawal row with provider as partner_id)
// - POST /api/v1/karma/sync (monthly summary with machine key)

import { pgQuery } from '../pages/api/shared/db.mjs';

const CHITRAGUPTA_API = '/api/v1/karma';

/**
 * Sync a completed job settlement to the chitragupta ledger.
 * Creates a transaction row in the marketplace workspace.
 */
export async function syncSettlementToLedger(env, settlement) {
  const { provider_id, job_id, gross_paise, commission_paise, net_paise, created_at } = settlement;

  // Get provider details for partner_id
  const providerRes = await pgQuery(env, 'providers', {
    params: { 'id': `eq.${provider_id}`, 'limit': '1' },
    single: true,
  });
  if (!providerRes.ok || !providerRes.data) {
    throw new Error(`Provider ${provider_id} not found`);
  }
  const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

  // The provider must be a member of the "Vayalabs Marketplace" workspace
  // The partner_id in chitragupta is the workspace_members row for this provider
  // We need to find or create the member row

  // For now, we'll use the provider's member_id (stored in a separate mapping)
  // In production, this would be looked up from the chitragupta workspace_members table
  const partnerId = provider.member_id || provider.id; // fallback to provider id

  const payload = {
    workspace_id: 'vayalabs-marketplace', // The marketplace workspace slug
    partner_id: partnerId,
    gross_paise,
    commission_paise,
    net_paise,
    currency: 'INR',
    period_start: new Date(created_at).toISOString().split('T')[0],
    period_end: new Date(created_at).toISOString().split('T')[0],
    type: 'provider_earning',
    metadata: {
      job_id,
      provider_id,
      settlement_id: settlement.id,
      source: 'vishwakarma_marketplace'
    }
  };

  const res = await fetch(`${env.SUPABASE_URL}${CHITRAGUPTA_API}/transaction`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Accept': 'application/json',
      'Accept-Profile': 'chitragupta',
      'Content-Profile': 'chitragupta',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`Ledger transaction failed: ${res.status} - ${JSON.stringify(err)}`);
  }

  const data = await res.json();
  return data;
}

/**
 * Sync a withdrawal request to the chitragupta ledger.
 * Creates a payout row in the marketplace workspace.
 */
export async function syncWithdrawalToLedger(env, withdrawal) {
  const { provider_id, amount_paise, upi_id, requested_at } = withdrawal;

  const providerRes = await pgQuery(env, 'providers', {
    params: { 'id': `eq.${provider_id}`, 'limit': '1' },
    single: true,
  });
  if (!providerRes.ok || !providerRes.data) {
    throw new Error(`Provider ${provider_id} not found`);
  }
  const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

  const partnerId = provider.member_id || provider.id;

  const payload = {
    workspace_id: 'vayalabs-marketplace',
    partner_id: partnerId,
    amount_paise,
    upi_id,
    status: 'requested',
    period_start: new Date(requested_at).toISOString().split('T')[0],
    period_end: new Date(requested_at).toISOString().split('T')[0],
    type: 'provider_withdrawal',
    metadata: {
      provider_id,
      withdrawal_id: withdrawal.id,
      source: 'vishwakarma_marketplace'
    }
  };

  const res = await fetch(`${env.SUPABASE_URL}${CHITRAGUPTA_API}/payout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Accept': 'application/json',
      'Accept-Profile': 'chitragupta',
      'Content-Profile': 'chitragupta',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`Ledger payout failed: ${res.status} - ${JSON.stringify(err)}`);
  }

  const data = await res.json();
  return data;
}

/**
 * Monthly sync — sends summary to chitragupta using the machine key.
 * This is the existing KAN-166 endpoint that uses a machine key.
 */
export async function syncMonthlySummary(env, providerId, periodStart, periodEnd) {
  const settlementsRes = await pgQuery(env, 'settlements', {
    params: {
      'provider_id': `eq.${providerId}`,
      'created_at': `gte.${periodStart}`,
      'created_at': `lte.${periodEnd}`,
    },
  });

  const settlements = settlementsRes.ok ? settlementsRes.data : [];

  const summary = {
    provider_id: providerId,
    period_start: periodStart,
    period_end: periodEnd,
    total_gross_paise: settlements.reduce((sum, s) => sum + Number(s.gross_paise || 0), 0),
    total_commission_paise: settlements.reduce((sum, s) => sum + Number(s.commission_paise || 0), 0),
    total_net_paise: settlements.reduce((sum, s) => sum + Number(s.net_paise || 0), 0),
    count: settlements.length,
  };

  const res = await fetch(`${env.SUPABASE_URL}${CHITRAGUPTA_API}/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
      'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'X-Machine-Key': env.KARMA_SYNC_KEY, // Machine key from KAN-166
      'Accept': 'application/json',
      'Accept-Profile': 'chitragupta',
      'Content-Profile': 'chitragupta',
    },
    body: JSON.stringify(summary),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`Monthly sync failed: ${res.status} - ${JSON.stringify(err)}`);
  }

  return res.json();
}

/**
 * Process pending settlements — sync them to chitragupta ledger.
 * Called by the cron scheduler after processing completed jobs.
 */
export async function processPendingSettlements(env) {
  // Find settlements that haven't been synced to ledger yet
  const settlementsRes = await pgQuery(env, 'settlements', {
    params: {
      'ledger_txn_id': 'is.null',
      'limit': '50',
    },
  });

  if (!settlementsRes.ok || !settlementsRes.data?.length) {
    return { synced: 0, errors: [] };
  }

  const settlements = Array.isArray(settlementsRes.data) ? settlementsRes.data : [settlementsRes.data];
  let synced = 0;
  const errors = [];

  for (const settlement of settlements) {
    try {
      const result = await syncSettlementToLedger(env, settlement);
      // Update settlement with ledger_txn_id
      await pgQuery(env, 'settlements', {
        method: 'PATCH',
        body: { ledger_txn_id: result.transaction_id || result.id },
        params: { 'id': `eq.${settlement.id}` },
      });
      synced++;
    } catch (e) {
      errors.push({ settlement_id: settlement.id, error: e.message });
    }
  }

  return { synced, errors };
}

/**
 * Process pending withdrawals — sync them to chitragupta ledger.
 */
export async function processPendingWithdrawals(env) {
  const withdrawalsRes = await pgQuery(env, 'withdrawals', {
    params: {
      'ledger_txn_id': 'is.null',
      'status': 'in.(requested,processing)',
      'limit': '50',
    },
  });

  if (!withdrawalsRes.ok || !withdrawalsRes.data?.length) {
    return { synced: 0, errors: [] };
  }

  const withdrawals = Array.isArray(withdrawalsRes.data) ? withdrawalsRes.data : [withdrawalsRes.data];
  let synced = 0;
  const errors = [];

  for (const withdrawal of withdrawals) {
    try {
      const result = await syncWithdrawalToLedger(env, withdrawal);
      await pgQuery(env, 'withdrawals', {
        method: 'PATCH',
        body: { ledger_txn_id: result.payout_id || result.id },
        params: { 'id': `eq.${withdrawal.id}` },
      });
      synced++;
    } catch (e) {
      errors.push({ withdrawal_id: withdrawal.id, error: e.message });
    }
  }

  return { synced, errors };
}