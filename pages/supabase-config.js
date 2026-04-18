/**
 * Vishwakarma Supabase Configuration
 * Uses app_data schema for client accounts + provisions
 */

const SUPABASE_URL = 'https://facurlopyzmmrjnllsnd.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZhY3VybG9weXptbXJqbmxsc25kIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0MDYyNjksImV4cCI6MjA5MDk4MjI2OX0.qA6BSbd-06rIVTx6QaWoLR2Vxofo2k8xBQ9o6rJdrLE';
const SCHEMA = 'vishwakarma';

const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON);

window.DB = {
    from: (table) => _supabase.schema(SCHEMA).from(table),
    auth: _supabase.auth,
    rpc: (fn, params) => _supabase.schema(SCHEMA).rpc(fn, params),
    _config: { url: SUPABASE_URL }
};

console.log('✅ Vishwakarma → Supabase configured');