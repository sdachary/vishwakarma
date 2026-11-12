/**
 * Secret Management API Endpoints
 * 
 * Endpoints:
 * GET    /api/secrets              - List all secrets (metadata only)
 * GET    /api/secrets/:name        - Get secret value (requires auth)
 * GET    /api/secrets/:name/meta   - Get secret metadata
 * GET    /api/secrets/:name/audit  - Get audit log
 * POST   /api/secrets              - Create new secret
 * PUT    /api/secrets/:name        - Update/rotate secret
 * DELETE /api/secrets/:name        - Soft delete secret
 * POST   /api/secrets/terraform    - Export for Terraform
 * POST   /api/secrets/check-expiry - Check expired secrets
 */

import { SecretManager } from '../engine/secret-manager.mjs';

let secretManager = null;

async function getSecretManager(env) {
  if (!secretManager) {
    secretManager = new SecretManager(env);
    await secretManager.initialize();
  }
  return secretManager;
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Credentials': 'true',
    'Vary': 'Origin'
  };
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || '';
  const method = request.method;

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  const secretManager = await getSecretManager(env);

  try {
    const path = url.pathname.replace('/api/secrets', '');
    const secretName = params?.name || path.replace(/^\/|\/$/g, '');

    // GET /api/secrets - List all secrets
    if (method === 'GET' && (!path || path === '/')) {
      const secrets = await secretManager.listSecrets();
      return jsonResponse({ secrets }, 200, origin);
    }

    // GET /api/secrets/:name/meta - Get metadata
    if (method === 'GET' && secretName.endsWith('/meta')) {
      const name = secretName.replace('/meta', '');
      const meta = await secretManager.getSecretMetadata(name);
      if (!meta) return jsonResponse({ error: 'Not found' }, 404, origin);
      return jsonResponse({ secret: meta }, 200, origin);
    }

    // GET /api/secrets/:name/audit - Get audit log
    if (method === 'GET' && secretName.endsWith('/audit')) {
      const name = secretName.replace('/audit', '');
      const limit = parseInt(url.searchParams.get('limit') || '100');
      const logs = await secretManager.getAuditLog(name, limit);
      return jsonResponse({ logs }, 200, origin);
    }

    // GET /api/secrets/:name - Get secret value
    if (method === 'GET' && secretName) {
      const { value, version, metadata } = await secretManager.getSecret(secretName);
      return jsonResponse({ name: secretName, value, version, metadata }, 200, origin);
    }

    // POST /api/secrets - Create new secret
    if (method === 'POST' && (!path || path === '/')) {
      const body = await request.json();
      const { name, value, metadata } = body;
      if (!name || !value) {
        return jsonResponse({ error: 'name and value required' }, 400, origin);
      }
      const result = await secretManager.setSecret(name, value, metadata || {});
      return jsonResponse({ secret: result }, 201, origin);
    }

    // PUT /api/secrets/:name - Rotate/update secret
    if (method === 'PUT' && secretName) {
      const body = await request.json();
      const { value, rotatedBy } = body;
      if (!value) return jsonResponse({ error: 'value required' }, 400, origin);
      const result = await secretManager.rotateSecret(secretName, value, rotatedBy || 'api');
      return jsonResponse({ secret: result }, 200, origin);
    }

    // DELETE /api/secrets/:name - Soft delete
    if (method === 'DELETE' && secretName) {
      const body = await request.json().catch(() => ({}));
      const deletedBy = body.deletedBy || 'api';
      await secretManager.deleteSecret(secretName, deletedBy);
      return jsonResponse({ success: true, deleted: secretName }, 200, origin);
    }

    // POST /api/secrets/terraform - Export for Terraform
    if (method === 'POST' && path === '/terraform') {
      const body = await request.json().catch(() => ({}));
      const tfVars = await secretManager.exportForTerraform(body.prefix || '');
      const tfDefinitions = secretManager.generateTerraformVariables(body.prefix || '');
      return jsonResponse({ variables: tfVars, definitions: tfDefinitions }, 200, origin);
    }

    // POST /api/secrets/check-expiry - Check expired secrets
    if (method === 'POST' && path === '/check-expiry') {
      const expired = await secretManager.checkExpirations();
      return jsonResponse({ expired, count: expired.length }, 200, origin);
    }

    return jsonResponse({ error: 'Not found' }, 404, origin);

  } catch (e) {
    console.error('Secret API error:', e);
    return jsonResponse({ error: e.message }, 500, origin);
  }
}

function jsonResponse(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin) }
  });
}