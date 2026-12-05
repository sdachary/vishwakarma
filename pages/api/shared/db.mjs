// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Shared database helpers — extracted from _worker.js for reuse by provider APIs

// PostgREST queries using service role
export async function pgQuery(env, table, options = {}) {
  const { method = 'GET', body, params, single, schema = 'vishwakarma' } = options;
  let url = `${env.SUPABASE_URL}/rest/v1/${table}`;
  if (params) url += '?' + new URLSearchParams(params).toString();
  const headers = {
    'Content-Type': 'application/json',
    'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
    'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Accept': 'application/json',
    'Accept-Profile': schema,
    'Content-Profile': schema,
  };
  if (single && (method === 'POST' || method === 'PATCH')) headers['Prefer'] = 'return=representation';
  const resp = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await resp.text();
  try { return { data: text ? JSON.parse(text) : null, status: resp.status, ok: resp.ok }; }
  catch { return { data: text, status: resp.status, ok: resp.ok }; }
}

// PostgREST answers a single-object GET with 406 when the query matched no row
// (or more than one). Asking for a list instead keeps "no such row" a 200 with
// an empty array, so a missing user is never mistaken for a broken database.
export function firstRow(data) {
  if (Array.isArray(data)) return data[0] || null;
  return data || null;
}

export function hasRow(data) {
  if (Array.isArray(data)) return data.length > 0;
  return Boolean(data);
}