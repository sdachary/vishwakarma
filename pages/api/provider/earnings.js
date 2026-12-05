// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Provider earnings endpoint: from settlements + chitragupta ledger

import { pgQuery } from '../../api/shared/db.mjs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders, ...extra },
  });
}

function errorJson(code, message, details = {}, status = 400, extra = {}) {
  return json({ error: { code, message, details } }, status, extra);
}

function fmtMoney(paise, currency = 'INR') {
  const minor = { JPY: 0, KRW: 0 }[currency] ?? 2;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    minimumFractionDigits: minor,
    maximumFractionDigits: minor,
  }).format((paise || 0) / 10 ** minor);
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace('/api/provider/earnings', '');
  const method = request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  // GET /api/provider/earnings — get earnings summary and history
  if (method === 'GET' && path === '') {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401);
    }

    const { verifyAuth } = await import('../../auth.mjs');
    const user = await verifyAuth(request, env);
    if (!user) return errorJson('UNAUTHORIZED', 'Invalid session', {}, 401);

    // Get provider profile
    const providerRes = await pgQuery(env, 'providers', {
      params: { 'client_id': `eq.${user.id}`, 'limit': '1' },
      single: true,
    });
    if (!providerRes.ok || !providerRes.data) {
      return errorJson('NOT_FOUND', 'Provider profile not found', {}, 404);
    }
    const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

    // Get settlements (local record)
    const settlementsRes = await pgQuery(env, 'settlements', {
      params: { 'provider_id': `eq.${provider.id}`, 'order': 'created_at.desc' },
    });
    const settlements = settlementsRes.ok ? settlementsRes.data : [];

    // Get withdrawals
    const withdrawalsRes = await pgQuery(env, 'withdrawals', {
      params: { 'provider_id': `eq.${provider.id}`, 'order': 'requested_at.desc' },
    });
    const withdrawals = withdrawalsRes.ok ? withdrawalsRes.data : [];

    // Calculate totals
    const totalGross = settlements.reduce((sum, s) => sum + Number(s.gross_paise || 0), 0);
    const totalCommission = settlements.reduce((sum, s) => sum + Number(s.commission_paise || 0), 0);
    const totalNet = settlements.reduce((sum, s) => sum + Number(s.net_paise || 0), 0);
    const totalWithdrawn = withdrawals
      .filter((w) => w.status === 'paid')
      .reduce((sum, w) => sum + Number(w.amount_paise || 0), 0);
    const availableForWithdrawal = totalNet - totalWithdrawn;

    // Also fetch from chitragupta ledger for verification
    // The ledger is the source of truth for money
    let ledgerEarnings = null;
    if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        // Query chitragupta's commission_entries for this provider
        // The provider is a member of "Vayalabs Marketplace" workspace
        const ledgerRes = await fetch(
          `${env.SUPABASE_URL}/rest/v1/commission_entries?partner_id=eq.${provider.id}&select=gross_paise,commission_paise,net_paise,period_start,period_end,status`,
          {
            headers: {
              'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
              'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
              'Accept': 'application/json',
              'Accept-Profile': 'chitragupta',
              'Content-Profile': 'chitragupta',
            },
          }
        );
        if (ledgerRes.ok) {
          ledgerEarnings = await ledgerRes.json();
        }
      } catch (e) {
        console.warn('Failed to fetch ledger earnings:', e);
      }
    }

    return json({
      provider: {
        id: provider.id,
        display_name: provider.display_name,
        upi_id: provider.upi_id,
        kyc_state: provider.kyc_state,
        status: provider.status,
      },
      summary: {
        total_gross_paise: totalGross,
        total_commission_paise: totalCommission,
        total_net_paise: totalNet,
        total_withdrawn_paise: totalWithdrawn,
        available_for_withdrawal_paise: availableForWithdrawal,
        currency: 'INR',
        // Formatted for display
        total_gross: fmtMoney(totalGross),
        total_commission: fmtMoney(totalCommission),
        total_net: fmtMoney(totalNet),
        total_withdrawn: fmtMoney(totalWithdrawn),
        available_for_withdrawal: fmtMoney(availableForWithdrawal),
      },
      settlements: settlements.map((s) => ({
        id: s.id,
        job_id: s.job_id,
        gross_paise: s.gross_paise,
        commission_paise: s.commission_paise,
        net_paise: s.net_paise,
        currency: s.currency,
        ledger_txn_id: s.ledger_txn_id,
        created_at: s.created_at,
        gross: fmtMoney(s.gross_paise),
        commission: fmtMoney(s.commission_paise),
        net: fmtMoney(s.net_paise),
      })),
      withdrawals: withdrawals.map((w) => ({
        id: w.id,
        amount_paise: w.amount_paise,
        upi_id: w.upi_id,
        status: w.status,
        ledger_txn_id: w.ledger_txn_id,
        requested_at: w.requested_at,
        paid_at: w.paid_at,
        amount: fmtMoney(w.amount_paise),
      })),
      ledger_verification: ledgerEarnings ? {
        entries: ledgerEarnings.map((e) => ({
          gross_paise: e.gross_paise,
          commission_paise: e.commission_paise,
          net_paise: e.net_paise,
          period_start: e.period_start,
          period_end: e.period_end,
          status: e.status,
          gross: fmtMoney(e.gross_paise),
          commission: fmtMoney(e.commission_paise),
          net: fmtMoney(e.net_paise),
        })),
        source: 'chitragupta_ledger',
      } : null,
    });
  }

  // POST /api/provider/earnings/withdraw — request a withdrawal
  if (method === 'POST' && path === '/withdraw') {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401);
    }

    const { verifyAuth } = await import('../../auth.mjs');
    const user = await verifyAuth(request, env);
    if (!user) return errorJson('UNAUTHORIZED', 'Invalid session', {}, 401);

    const providerRes = await pgQuery(env, 'providers', {
      params: { 'client_id': `eq.${user.id}`, 'limit': '1' },
      single: true,
    });
    if (!providerRes.ok || !providerRes.data) {
      return errorJson('NOT_FOUND', 'Provider profile not found', {}, 404);
    }
    const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

    if (!provider.upi_id) {
      return errorJson('VALIDATION_ERROR', 'UPI ID not configured. Add it in provider setup.', {}, 400);
    }

    if (provider.kyc_state === 'rejected') {
      return errorJson('VALIDATION_ERROR', 'KYC rejected. Cannot process withdrawal.', {}, 400);
    }

    // Calculate available balance
    const settlementsRes = await pgQuery(env, 'settlements', {
      params: { 'provider_id': `eq.${provider.id}` },
    });
    const settlements = settlementsRes.ok ? settlementsRes.data : [];
    const totalNet = settlements.reduce((sum, s) => sum + Number(s.net_paise || 0), 0);

    const withdrawalsRes = await pgQuery(env, 'withdrawals', {
      params: { 'provider_id': `eq.${provider.id}`, 'status': 'in.(requested,processing,paid)' },
    });
    const pendingWithdrawals = withdrawalsRes.ok ? withdrawalsRes.data : [];
    const totalPending = pendingWithdrawals.reduce((sum, w) => sum + Number(w.amount_paise || 0), 0);
    const totalPaid = pendingWithdrawals.filter((w) => w.status === 'paid').reduce((sum, w) => sum + Number(w.amount_paise || 0), 0);
    const available = totalNet - totalPaid - totalPending;

    const body = await request.json().catch(() => ({}));
    const { amount_paise } = body;

    if (!amount_paise || typeof amount_paise !== 'number' || amount_paise <= 0) {
      return errorJson('VALIDATION_ERROR', 'amount_paise must be a positive integer', {}, 400);
    }

    if (amount_paise > available) {
      return errorJson('VALIDATION_ERROR', `Insufficient balance. Available: ${fmtMoney(available)}`, {}, 400);
    }

    const inserted = await pgQuery(env, 'withdrawals', {
      method: 'POST',
      body: {
        provider_id: provider.id,
        amount_paise,
        upi_id: provider.upi_id,
        status: 'requested',
      },
      single: true,
    });

    if (!inserted.ok || !inserted.data) {
      return errorJson('INTERNAL_ERROR', 'Failed to create withdrawal request', {}, 500);
    }

    const withdrawal = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
    return json({
      success: true,
      withdrawal: {
        id: withdrawal.id,
        amount_paise: withdrawal.amount_paise,
        upi_id: withdrawal.upi_id,
        status: withdrawal.status,
        requested_at: withdrawal.requested_at,
        amount: fmtMoney(withdrawal.amount_paise),
      },
    });
  }

  return errorJson('NOT_FOUND', 'Endpoint not found', {}, 404);
}