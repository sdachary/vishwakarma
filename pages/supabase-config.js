// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
/**
 * Vishwakarma Configuration — served dynamically by _worker.js
 * This static file is a fallback for local dev only.
 * In production, the worker serves the dynamic version.
 */

const SUPABASE_URL = 'http://localhost:8787';
const SUPABASE_ANON = '';
const BETTER_AUTH_URL = 'http://acharylab.140.245.227.176.nip.io/api/auth';
const SCHEMA = 'vishwakarma';

const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON);

window.DB = {
    from: (table) => _supabase.schema(SCHEMA).from(table),
    rpc: (fn, params) => _supabase.schema(SCHEMA).rpc(fn, params),
    _config: { url: SUPABASE_URL, betterAuthUrl: BETTER_AUTH_URL }
};

window.auth = {
  signIn: (email, password) => fetch('/api/auth/sign-in', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email,password}) }).then(r=>r.json()),
  signUp: (email, password, name) => fetch('/api/auth/sign-up', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email,password,name,app:'vishwakarma'}) }).then(r=>r.json()),
  signOut: (token) => fetch('/api/auth/sign-out', { method:'POST', headers:{'Content-Type':'application/json','Authorization':'Bearer '+token} }).then(r=>r.json()),
  forgotPassword: (email) => fetch('/api/auth/forget-password', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email}) }).then(r=>r.json()),
  resetPassword: (token, password) => fetch('/api/auth/reset-password', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token,password}) }).then(r=>r.json()),
  getSession: (token) => fetch('/api/auth/session', { method:'GET', headers:{'Authorization':'Bearer '+token} }).then(r=>r.json()),
};

console.log('✅ Vishwakarma → Better-Auth configured');