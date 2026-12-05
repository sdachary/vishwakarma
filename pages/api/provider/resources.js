// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Provider resource endpoints: register / heartbeat / status / mine / delete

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

async function getProviderByKey(env, keyHash) {
  const res = await pgQuery(env, 'resources', {
    params: { 'key_hash': `eq.${keyHash}`, 'limit': '1' },
    single: true,
  });
  if (!res.ok) return res;
  const resource = Array.isArray(res.data) ? res.data[0] : res.data;
  return { ...res, data: resource };
}

async function getProviderById(env, resourceId) {
  const res = await pgQuery(env, 'resources', {
    params: { 'id': `eq.${resourceId}`, 'limit': '1' },
    single: true,
  });
  if (!res.ok) return res;
  const resource = Array.isArray(res.data) ? res.data[0] : res.data;
  return { ...res, data: resource };
}

async function verifyProviderKey(request, env) {
  const auth = request.headers.get('Authorization');
  const headerKey = request.headers.get('X-Provider-Key');
  const key = headerKey || (auth?.startsWith('Bearer ') ? auth.slice(7) : null);
  if (!key) return { ok: false, error: errorJson('UNAUTHORIZED', 'Provider key required', {}, 401) };
  const keyHash = await hashKey(key);
  const resource = await getProviderByKey(env, keyHash);
  if (!resource.ok || !resource.data) {
    return { ok: false, error: errorJson('UNAUTHORIZED', 'Invalid provider key', {}, 401) };
  }
  return { ok: true, resource: resource.data };
}

async function hashKey(key) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(key));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function generateKey() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace('/api/provider/resources', '');
  const method = request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  // POST /api/provider/resources/register — register a new resource
  if (method === 'POST' && path === '/register') {
    const body = await request.json().catch(() => ({}));
    const { kind, specs } = body;

    if (!kind || !['compute', 'storage', 'bandwidth'].includes(kind)) {
      return errorJson('VALIDATION_ERROR', 'kind must be one of: compute, storage, bandwidth', {}, 400);
    }
    if (!specs || typeof specs !== 'object') {
      return errorJson('VALIDATION_ERROR', 'specs is required and must be an object', {}, 400);
    }

    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401);
    }

    // Verify the user's session and get their provider profile
    const { verifyAuth } = await import('../../auth.mjs');
    const user = await verifyAuth(request, env);
    if (!user) {
      return errorJson('UNAUTHORIZED', 'Invalid session', {}, 401);
    }

    // Get provider profile for this client
    const providerRes = await pgQuery(env, 'providers', {
      params: { 'client_id': `eq.${user.id}`, 'limit': '1' },
      single: true,
    });
    if (!providerRes.ok || !providerRes.data) {
      return errorJson('NOT_FOUND', 'Provider profile not found. Complete provider setup first.', {}, 404);
    }
    const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

    const key = generateKey();
    const keyHash = await hashKey(key);

    const inserted = await pgQuery(env, 'resources', {
      method: 'POST',
      body: {
        provider_id: provider.id,
        kind,
        specs,
        key_hash: keyHash,
        status: 'active',
      },
      single: true,
    });

    if (!inserted.ok || !inserted.data) {
      return errorJson('INTERNAL_ERROR', 'Failed to register resource', {}, 500);
    }

    const resource = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
    return json({
      success: true,
      resource: {
        id: resource.id,
        kind: resource.kind,
        specs: resource.specs,
        status: resource.status,
        created_at: resource.created_at,
      },
      key, // Return the key ONLY on registration - never again
    });
  }

  // POST /api/provider/resources/heartbeat — heartbeat from a resource
  if (method === 'POST' && path === '/heartbeat') {
    const authResult = await verifyProviderKey(request, env);
    if (!authResult.ok) return authResult.error;
    const resource = authResult.resource;

    const body = await request.json().catch(() => ({}));
    const { cpuPct, memPct, metadata } = body;

    // Update resource status and last heartbeat
    const now = new Date().toISOString();
    await pgQuery(env, 'resources', {
      method: 'PATCH',
      body: {
        status: 'active',
        updated_at: now,
      },
      params: { 'id': `eq.${resource.id}` },
      single: true,
    });

    // Record heartbeat
    await pgQuery(env, 'resource_heartbeats', {
      method: 'POST',
      body: {
        resource_id: resource.id,
        cpu_pct: typeof cpuPct === 'number' ? cpuPct : null,
        mem_pct: typeof memPct === 'number' ? memPct : null,
        metadata: metadata || {},
      },
      single: true,
    });

    return json({ success: true, timestamp: now });
  }

  // GET /api/provider/resources/status — get resource status (by key)
  if (method === 'GET' && path === '/status') {
    const authResult = await verifyProviderKey(request, env);
    if (!authResult.ok) return authResult.error;
    const resource = authResult.resource;

    return json({
      id: resource.id,
      kind: resource.kind,
      specs: resource.specs,
      status: resource.status,
      trust_score: resource.trust_score,
      success_count: resource.success_count,
      failure_count: resource.failure_count,
      created_at: resource.created_at,
      updated_at: resource.updated_at,
    });
  }

  // GET /api/provider/resources/mine — list resources for the authenticated provider
  if (method === 'GET' && path === '/mine') {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401);
    }

    const { verifyAuth } = await import('../../auth.mjs');
    const user = await verifyAuth(request, env);
    if (!user) {
      return errorJson('UNAUTHORIZED', 'Invalid session', {}, 401);
    }

    const providerRes = await pgQuery(env, 'providers', {
      params: { 'client_id': `eq.${user.id}` },
    });
    if (!providerRes.ok || !providerRes.data?.length) {
      return json({ resources: [], count: 0 });
    }
    const provider = Array.isArray(providerRes.data) ? providerRes.data[0] : providerRes.data;

    const resourcesRes = await pgQuery(env, 'resources', {
      params: { 'provider_id': `eq.${provider.id}`, 'order': 'created_at.desc' },
    });
    const resources = resourcesRes.ok ? resourcesRes.data : [];

    return json({
      resources: resources.map((r) => ({
        id: r.id,
        kind: r.kind,
        specs: r.specs,
        status: r.status,
        trust_score: r.trust_score,
        success_count: r.success_count,
        failure_count: r.failure_count,
        created_at: r.created_at,
        updated_at: r.updated_at,
      })),
      count: resources.length,
    });
  }

  // DELETE /api/provider/resources/:id — delete a resource
  if (method === 'DELETE' && path.match(/^\/[^/]+$/)) {
    const resourceId = path.slice(1);
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401);
    }

    const { verifyAuth } = await import('../../auth.mjs');
    const user = await verifyAuth(request, env);
    if (!user) {
      return errorJson('UNAUTHORIZED', 'Invalid session', {}, 401);
    }

    // Verify ownership
    const resourceRes = await getProviderById(env, resourceId);
    if (!resourceRes.ok || !resourceRes.data) {
      return errorJson('NOT_FOUND', 'Resource not found', {}, 404);
    }
    const resource = resourceRes.data;

    // Check provider ownership via provider -> client
    const providerRes = await pgQuery(env, 'providers', {
      params: { 'id': `eq.${resource.provider_id}`, 'client_id': `eq.${user.id}`, 'limit': '1' },
      single: true,
    });
    if (!providerRes.ok || !providerRes.data) {
      return errorJson('NOT_FOUND', 'Resource not found', {}, 404);
    }

    // Soft delete - mark as disabled
    const deleted = await pgQuery(env, 'resources', {
      method: 'PATCH',
      body: { status: 'disabled', updated_at: new Date().toISOString() },
      params: { 'id': `eq.${resourceId}` },
      single: true,
    });

    if (!deleted.ok) {
      return errorJson('INTERNAL_ERROR', 'Failed to delete resource', {}, 500);
    }

    return json({ success: true });
  }

  return errorJson('NOT_FOUND', 'Endpoint not found', {}, 404);
}