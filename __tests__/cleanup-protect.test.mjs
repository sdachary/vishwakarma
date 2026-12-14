// The cleanup workflow keeps the newest 5 Pages deployments per project. That is
// not enough on its own: the deployment serving a project's custom domain can be
// older than 5 previews, and deleting it rolls the project back to a preview.
// cleanup.yml protects it via liveDeploymentIds(); this fails if that guard is
// removed, because the oldest deployment below IS the one with the domain.
//
// Run: node --test __tests__/cleanup-protect.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const WORKFLOW = new URL('../.github/workflows/cleanup.yml', import.meta.url);
const ACCOUNT = '0123456789abcdef0123456789abcdef';

function extractedScript() {
  const yml = readFileSync(WORKFLOW, 'utf8');
  const m = yml.match(/node <<'EOF'\n([\s\S]*?)\n\s*EOF\n/);
  assert.ok(m, 'cloudflare heredoc not found in cleanup.yml');
  const src = m[1].split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
  // Make the fire-and-forget call awaitable so the test can inspect its result.
  return src.replace(/\n\s*cleanup\(\);\s*$/, '\nglobalThis.__cleanup = cleanup();\n');
}

// eslint-disable-next-line no-new-func
function buildFetch(state) {
  const ok = (result) => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, result }),
    text: async () => JSON.stringify({ success: true, result }),
  });
  return async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const path = url.replace(/^https:\/\/api\.cloudflare\.com\/client\/v4/, '');
    if (path === '/user/tokens/verify') return ok({ status: 'active' });
    if (method === 'DELETE') { state.deleted.push(path); return ok({}); }
    if (path === `/accounts/${ACCOUNT}/pages/projects?limit=100`) return ok([{ name: 'demo' }]);
    if (path === `/accounts/${ACCOUNT}/pages/projects/demo`) {
      return ok({ name: 'demo', domains: ['demo.example.com'] });
    }
    if (path === `/accounts/${ACCOUNT}/pages/projects/demo/deployments?limit=100`) {
      // Newest first: 7 previews, then the live production deployment (oldest).
      const deps = [];
      for (let i = 0; i < 7; i++) {
        deps.push({ id: `preview-${i}`, created_on: `2026-12-${String(10 - i).padStart(2, '0')}T00:00:00Z`, aliases: [] });
      }
      deps.push({
        id: 'live-prod',
        created_on: '2026-12-01T00:00:00Z',
        aliases: ['https://demo.example.com', 'https://demo.pages.dev'],
      });
      return ok(deps);
    }
    if (path.endsWith('/workers/scripts?page=1&per_page=100')) return ok([]);
    throw new Error(`unexpected request ${method} ${path}`);
  };
}

test('the Pages deployment serving a custom domain is never deleted', async () => {
  const state = { deleted: [] };
  const env = {
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    CLOUDFLARE_API_TOKEN: 'test-token',
    DRY_RUN: 'false',
  };
  const sandbox = {
    fetch: buildFetch(state),
    console: { log() {}, warn() {}, error: (...a) => { throw new Error(a.join(' ')); } },
    process: { env, exit: (c) => { throw new Error(`process.exit(${c})`); } },
    Date,
    Set,
    Array,
    JSON,
    Number,
    String,
    Object,
    RegExp,
    Math,
  };
  vm.createContext(sandbox);
  vm.runInContext(extractedScript(), sandbox);
  await sandbox.__cleanup;

  assert.ok(!state.deleted.some((p) => p.includes('live-prod')), `live deployment deleted: ${JSON.stringify(state.deleted)}`);
  // 5 newest previews stay by RETAIN, the live one stays by protection -> 2 go.
  assert.equal(state.deleted.filter((p) => p.includes('preview-')).length, 2, 'expected only the 2 previews beyond RETAIN to be deleted');
});
