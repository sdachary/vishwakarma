// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Provider job endpoints: create (consumer) / next (provider) / complete / fail / mine

import { pgQuery } from '../../api/shared/db.mjs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Provider-Key',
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

async function verifyProviderKey(request, env) {
  const auth = request.headers.get('Authorization');
  const headerKey = request.headers.get('X-Provider-Key');
  const key = headerKey || (auth?.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!key) return { ok: false, error: errorJson('UNAUTHORIZED', 'Provider key required', {}, 401) };
  const keyHash = await hashKey(key);
  const res = await pgQuery(env, 'resources', {
    params: { 'key_hash': `eq.${keyHash}`, 'limit': '1' },
    single: true,
  });
  if (!res.ok) return { ok: false, error: errorJson('INTERNAL_ERROR', 'Database error', {}, 500) };
  const resource = Array.isArray(res.data) ? res.data[0] : res.data;
  if (!resource) return { ok: false, error: errorJson('UNAUTHORIZED', 'Invalid provider key', {}, 401) };
  return { ok: true, resource };
}

async function hashKey(key) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(key));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace('/api/provider/jobs', '');
  const method = request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  // POST /api/provider/jobs — create a job (consumer side)
  if (method === 'POST' && path === '') {
    const { verifyAuth } = await import('../../auth.mjs');
    const user = await verifyAuth(request, env);
    if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401);

    const body = await request.json().catch(() => ({}));
    const { kind, payload, requiredCapability } = body;

    if (!kind) return errorJson('VALIDATION_ERROR', 'kind is required', {}, 400);
    if (!payload || typeof payload !== 'object') return errorJson('VALIDATION_ERROR', 'payload is required and must be an object', {}, 400);

    const inserted = await pgQuery(env, 'jobs', {
      method: 'POST',
      body: {
        kind,
        payload,
        required_capability: requiredCapability || null,
        status: 'pending',
      },
      single: true,
    });

    if (!inserted.ok || !inserted.data) {
      return errorJson('INTERNAL_ERROR', 'Failed to create job', {}, 500);
    }

    const job = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
    return json({
      success: true,
      job: {
        id: job.id,
        kind: job.kind,
        payload: job.payload,
        required_capability: job.required_capability,
        status: job.status,
        created_at: job.created_at,
      },
    });
  }

  // GET /api/provider/jobs/next — provider claims next pending job (FOR UPDATE SKIP LOCKED)
  if (method === 'GET' && path === '/next') {
    const authResult = await verifyProviderKey(request, env);
    if (!authResult.ok) return authResult.error;
    const resource = authResult.resource;

    // Since PostgREST doesn't directly support FOR UPDATE SKIP LOCKED,
    // we implement the claim as a transaction-like pattern:
    // 1. Find a pending job
    // 2. Try to claim it with a conditional update
    const pendingRes = await pgQuery(env, 'jobs', {
      params: {
        'status': 'eq.pending',
        'order': 'created_at.asc',
        'limit': '1',
      },
    });

    if (!pendingRes.ok || !pendingRes.data?.length) {
      return json({ job: null, message: 'No pending jobs' });
    }

    const pendingJob = Array.isArray(pendingRes.data) ? pendingRes.data[0] : pendingRes.data;

    // Try to claim it atomically
    const claimedRes = await pgQuery(env, 'jobs', {
      method: 'PATCH',
      body: {
        status: 'assigned',
        assigned_resource_id: resource.id,
        attempts: pendingJob.attempts + 1,
        updated_at: new Date().toISOString(),
      },
      params: {
        'id': `eq.${pendingJob.id}`,
        'status': 'eq.pending', // Only claim if still pending
      },
      single: true,
    });

    if (!claimedRes.ok || !claimedRes.data) {
      // Job was claimed by another provider, try again
      return json({ job: null, message: 'Job claimed by another provider, retry' });
    }

    const job = Array.isArray(claimedRes.data) ? claimedRes.data[0] : claimedRes.data;
    return json({
      job: {
        id: job.id,
        kind: job.kind,
        payload: job.payload,
        required_capability: job.required_capability,
        status: job.status,
        attempts: job.attempts,
        created_at: job.created_at,
      },
    });
  }

  // POST /api/provider/jobs/:id/complete — mark job as completed
  if (method === 'POST' && path.match(/^\/[^/]+\/complete$/)) {
    const jobId = path.split('/')[1];
    const authResult = await verifyProviderKey(request, env);
    if (!authResult.ok) return authResult.error;
    const resource = authResult.resource;

    const body = await request.json().catch(() => ({}));
    const { result } = body;

    if (!result || typeof result !== 'object') {
      return errorJson('VALIDATION_ERROR', 'result is required and must be an object', {}, 400);
    }

    // Verify this job is assigned to this resource
    const jobRes = await pgQuery(env, 'jobs', {
      params: { 'id': `eq.${jobId}`, 'assigned_resource_id': `eq.${resource.id}`, 'limit': '1' },
      single: true,
    });

    if (!jobRes.ok || !jobRes.data) {
      return errorJson('NOT_FOUND', 'Job not found or not assigned to this resource', {}, 404);
    }

    const job = Array.isArray(jobRes.data) ? jobRes.data[0] : jobRes.data;
    if (job.status !== 'assigned' && job.status !== 'running') {
      return errorJson('BAD_REQUEST', `Job is ${job.status}, cannot complete`, {}, 409);
    }

    const completed = await pgQuery(env, 'jobs', {
      method: 'PATCH',
      body: {
        status: 'completed',
        result,
        updated_at: new Date().toISOString(),
      },
      params: { 'id': `eq.${jobId}` },
      single: true,
    });

    if (!completed.ok) {
      return errorJson('INTERNAL_ERROR', 'Failed to complete job', {}, 500);
    }

    return json({ success: true });
  }

  // POST /api/provider/jobs/:id/fail — mark job as failed
  if (method === 'POST' && path.match(/^\/[^/]+\/fail$/)) {
    const jobId = path.split('/')[1];
    const authResult = await verifyProviderKey(request, env);
    if (!authResult.ok) return authResult.error;
    const resource = authResult.resource;

    const body = await request.json().catch(() => ({}));
    const { error } = body;

    if (!error || typeof error !== 'string') {
      return errorJson('VALIDATION_ERROR', 'error is required and must be a string', {}, 400);
    }

    const jobRes = await pgQuery(env, 'jobs', {
      params: { 'id': `eq.${jobId}`, 'assigned_resource_id': `eq.${resource.id}`, 'limit': '1' },
      single: true,
    });

    if (!jobRes.ok || !jobRes.data) {
      return errorJson('NOT_FOUND', 'Job not found or not assigned to this resource', {}, 404);
    }

    const job = Array.isArray(jobRes.data) ? jobRes.data[0] : jobRes.data;
    if (job.status !== 'assigned' && job.status !== 'running') {
      return errorJson('BAD_REQUEST', `Job is ${job.status}, cannot fail`, {}, 409);
    }

    const failed = await pgQuery(env, 'jobs', {
      method: 'PATCH',
      body: {
        status: 'failed',
        error,
        updated_at: new Date().toISOString(),
      },
      params: { 'id': `eq.${jobId}` },
      single: true,
    });

    if (!failed.ok) {
      return errorJson('INTERNAL_ERROR', 'Failed to mark job as failed', {}, 500);
    }

    return json({ success: true });
  }

  // GET /api/provider/jobs/mine — list jobs for the authenticated provider's resources
  if (method === 'GET' && path === '/mine') {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401);
    }

    const { verifyAuth } = await import('../../auth.mjs');
    const user = await verifyAuth(request, env);
    if (!user) return errorJson('UNAUTHORIZED', 'Invalid session', {}, 401);

    const providerRes = await pgQuery(env, 'providers', {
      params: { 'client_id': `eq.${user.id}` },
    });
    if (!providerRes.ok || !providerRes.data?.length) {
      return json({ jobs: [], count: 0 });
    }
    const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

    const resourcesRes = await pgQuery(env, 'resources', {
      params: { 'provider_id': `eq.${provider.id}` },
    });
    const resourceIds = resourcesRes.ok && resourcesRes.data
      ? resourcesRes.data.map((r) => r.id)
      : [];

    if (!resourceIds.length) {
      return json({ jobs: [], count: 0 });
    }

    // Get jobs assigned to any of this provider's resources
    const jobsRes = await pgQuery(env, 'jobs', {
      params: {
        'assigned_resource_id': `in.(${resourceIds.join(',')})`,
        'order': 'created_at.desc',
        'limit': '100',
      },
    });

    const jobs = jobsRes.ok ? jobsRes.data : [];
    return json({
      jobs: jobs.map((j) => ({
        id: j.id,
        kind: j.kind,
        payload: j.payload,
        required_capability: j.required_capability,
        status: j.status,
        assigned_resource_id: j.assigned_resource_id,
        attempts: j.attempts,
        result: j.result,
        error: j.error,
        created_at: j.created_at,
        updated_at: j.updated_at,
      })),
      count: jobs.length,
    });
  }

  return errorJson('NOT_FOUND', 'Endpoint not found', {}, 404);
}