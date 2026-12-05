// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Provider Scheduler — Cloudflare Cron Worker
//
// Why this is a separate Worker: Cloudflare Pages projects cannot have Cron
// Triggers. Wrangler rejects a Pages config that carries `[triggers] crons`
// ("Configuration file for Pages projects does not support \"triggers\""),
// so the scheduled() export in the Pages worker is never dispatched.
//
// This Worker handles:
// - Stale resource detection (resources that haven't sent a heartbeat)
// - Job reassignment (jobs assigned to stale resources)
// - Job retry (failed jobs that haven't exceeded max attempts)
// - Settlement processing (completed jobs -> settlements)

import { pgQuery } from '../pages/_worker.js';

const STALE_THRESHOLD_MINUTES = 10; // Resource is stale after 10 minutes without heartbeat
const MAX_JOB_ATTEMPTS = 3;
const REASSIGN_DELAY_MINUTES = 5; // Wait 5 min before reassigning a job from a stale resource

const worker = {
  async scheduled(controller, env, ctx) {
    console.log(JSON.stringify({
      job: 'provider-scheduler',
      cron: controller?.cron || null,
      at: new Date().toISOString(),
    }));

    ctx.waitUntil(runScheduler(env));
  },

  // Manual trigger. Guarded by CRON_SECRET.
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/run') {
      return new Response('provider-scheduler', { status: 200 });
    }
    if (!env.CRON_SECRET || request.headers.get('X-Cron-Secret') !== env.CRON_SECRET) {
      return new Response('Unauthorized', { status: 401 });
    }
    await runScheduler(env);
    return new Response(JSON.stringify({ ok: true, at: new Date().toISOString() }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  },
};

async function runScheduler(env) {
  const start = Date.now();
  const results = {
    staleResources: 0,
    reassignedJobs: 0,
    retriedJobs: 0,
    processedSettlements: 0,
    errors: [],
  };

  try {
    // 1. Detect stale resources and mark them as draining
    results.staleResources = await detectStaleResources(env);

    // 2. Reassign jobs from stale resources
    results.reassignedJobs = await reassignStaleJobs(env);

    // 3. Retry failed jobs that haven't exceeded max attempts
    results.retriedJobs = await retryFailedJobs(env);

    // 4. Process completed jobs into settlements
    results.processedSettlements = await processSettlements(env);

  } catch (e) {
    results.errors.push(e.message);
    console.error('Scheduler error:', e);
  }

  console.log(JSON.stringify({
    job: 'provider-scheduler',
    duration_ms: Date.now() - start,
    ...results,
  }));
}

// Detect resources that haven't sent a heartbeat within the threshold
async function detectStaleResources(env) {
  const threshold = new Date(Date.now() - STALE_THRESHOLD_MINUTES * 60 * 1000).toISOString();

  // Find resources that are active but haven't sent a heartbeat recently
  const staleRes = await pgQuery(env, 'resources', {
    params: {
      'status': 'eq.active',
      'updated_at': `lt.${threshold}`,
      'limit': '100',
    },
  });

  if (!staleRes.ok || !staleRes.data?.length) return 0;

  const staleResources = Array.isArray(staleRes.data) ? staleRes.data : [staleRes.data];
  let count = 0;

  for (const resource of staleResources) {
    // Mark as draining - no new jobs will be assigned
    const updated = await pgQuery(env, 'resources', {
      method: 'PATCH',
      body: { status: 'draining', updated_at: new Date().toISOString() },
      params: { 'id': `eq.${resource.id}` },
    });

    if (updated.ok) count++;
  }

  return count;
}

// Reassign jobs that were assigned to stale/draining resources
async function reassignStaleJobs(env) {
  // Find jobs assigned to resources that are now draining or disabled
  // and have been in assigned/running state for more than REASSIGN_DELAY_MINUTES
  const reassignThreshold = new Date(Date.now() - REASSIGN_DELAY_MINUTES * 60 * 1000).toISOString();

  const staleResourcesRes = await pgQuery(env, 'resources', {
    params: { 'status': 'in.(draining,disabled)' },
  });
  if (!staleResourcesRes.ok || !staleResourcesRes.data?.length) return 0;

  const staleResourceIds = Array.isArray(staleResourcesRes.data)
    ? staleResourcesRes.data.map((r) => r.id)
    : [staleResourcesRes.data.id];

  if (!staleResourceIds.length) return 0;

  const jobsRes = await pgQuery(env, 'jobs', {
    params: {
      'assigned_resource_id': `in.(${staleResourceIds.join(',')})`,
      'status': 'in.(assigned,running)',
      'updated_at': `lt.${reassignThreshold}`,
      'limit': '50',
    },
  });

  if (!jobsRes.ok || !jobsRes.data?.length) return 0;

  const jobs = Array.isArray(jobsRes.data) ? jobsRes.data : [jobsRes.data];
  let count = 0;

  for (const job of jobs) {
    // Reset job to pending so it can be claimed by another resource
    const updated = await pgQuery(env, 'jobs', {
      method: 'PATCH',
      body: {
        status: 'pending',
        assigned_resource_id: null,
        updated_at: new Date().toISOString(),
      },
      params: { 'id': `eq.${job.id}` },
    });

    if (updated.ok) count++;
  }

  return count;
}

// Retry failed jobs that haven't exceeded max attempts
async function retryFailedJobs(env) {
  const jobsRes = await pgQuery(env, 'jobs', {
    params: {
      'status': 'eq.failed',
      'attempts': `lt.${MAX_JOB_ATTEMPTS}`,
      'limit': '50',
    },
  });

  if (!jobsRes.ok || !jobsRes.data?.length) return 0;

  const jobs = Array.isArray(jobsRes.data) ? jobsRes.data : [jobsRes.data];
  let count = 0;

  for (const job of jobs) {
    // Reset to pending for retry
    const updated = await pgQuery(env, 'jobs', {
      method: 'PATCH',
      body: {
        status: 'pending',
        assigned_resource_id: null,
        error: null,
        updated_at: new Date().toISOString(),
      },
      params: { 'id': `eq.${job.id}` },
    });

    if (updated.ok) count++;
  }

  return count;
}

// Process completed jobs into settlements
async function processSettlements(env) {
  // Find completed jobs that don't have a settlement yet
  const jobsRes = await pgQuery(env, 'jobs', {
    params: {
      'status': 'eq.completed',
      'limit': '100',
    },
  });

  if (!jobsRes.ok || !jobsRes.data?.length) return 0;

  const completedJobs = Array.isArray(jobsRes.data) ? jobsRes.data : [jobsRes.data];
  let count = 0;

  for (const job of completedJobs) {
    if (!job.assigned_resource_id) continue;

    // Get the resource to find the provider
    const resourceRes = await pgQuery(env, 'resources', {
      params: { 'id': `eq.${job.assigned_resource_id}`, 'limit': '1' },
      single: true,
    });
    if (!resourceRes.ok || !resourceRes.data) continue;
    const resource = Array.isArray(resourceRes.data) ? resourceRes.data[0] : resourceRes.data;

    // Get provider
    const providerRes = await pgQuery(env, 'providers', {
      params: { 'id': `eq.${resource.provider_id}`, 'limit': '1' },
      single: true,
    });
    if (!providerRes.ok || !providerRes.data) continue;
    const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

    // Calculate settlement amounts
    // The provider keeps 80%, platform takes 20% (from chitragupta workspace_members.default_commission_rate)
    // For now, use the hardcoded 80/20 split. The actual rate comes from chitragupta.
    const grossPaise = job.payload?.gross_paise || 0;
    if (!grossPaise) continue; // Skip if no gross amount specified

    const commissionPaise = Math.floor(grossPaise * 0.2); // 20% platform commission
    const netPaise = grossPaise - commissionPaise; // 80% to provider

    // Check if settlement already exists
    const existingRes = await pgQuery(env, 'settlements', {
      params: { 'job_id': `eq.${job.id}`, 'limit': '1' },
      single: true,
    });
    if (existingRes.ok && existingRes.data) continue; // Already settled

    // Create settlement record
    const inserted = await pgQuery(env, 'settlements', {
      method: 'POST',
      body: {
        provider_id: provider.id,
        job_id: job.id,
        gross_paise: grossPaise,
        commission_paise: commissionPaise,
        net_paise: netPaise,
        currency: 'INR',
      },
      single: true,
    });

    if (inserted.ok) count++;
  }

  return count;
}

export default worker;