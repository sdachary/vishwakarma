/**
 * Vishwakarma Supabase Configuration
 * Uses app_data schema for client accounts + provisions
 */

const SUPABASE_URL = 'https://president-hits-funky-revised.trycloudflare.com';
const SUPABASE_ANON = '72c0bfd35c0fd3f6c3c57590dc115e4678c88efe2ef978a5d515d8411873abf1';
const SCHEMA = 'vishwakarma';

const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON);

window.DB = {
    from: (table) => _supabase.schema(SCHEMA).from(table),
    auth: _supabase.auth,
    rpc: (fn, params) => _supabase.schema(SCHEMA).rpc(fn, params),
    _config: { url: SUPABASE_URL }
};

console.log('✅ Vishwakarma → Supabase configured');