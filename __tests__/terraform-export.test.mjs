import assert from 'node:assert';
import { describe, it } from 'node:test';

import { SecretManager } from '../engine/secret-manager.mjs';

// Fake KV with the subset of the Cloudflare API SecretManager touches.
function fakeKV() {
  const map = new Map();
  return {
    async get(k) { return map.get(k) ?? null; },
    async put(k, v) { map.set(k, v); },
    async list({ prefix } = {}) {
      return { keys: [...map.keys()].filter((k) => k.startsWith(prefix || '')).map((name) => ({ name })) };
    },
    _map: map,
  };
}

async function manager() {
  const sm = new SecretManager({ SECRETS_KV: fakeKV() });
  await sm.initialize();
  return sm;
}

describe('terraformExport', () => {
  it('emits one sensitive variable per secret, values in tfvars', async () => {
    const sm = await manager();
    await sm.setSecret('db_password', 's3cret!');
    const { count, files } = await sm.terraformExport();
    assert.strictEqual(count, 1);
    assert.match(files['variables.tf'], /variable "db_password" \{[\s\S]*sensitive   = true/);
    assert.match(files['terraform.tfvars'], /^db_password = "s3cret!"/m);
  });

  it('HCL-escapes quotes, backslashes, newlines and ${ templates', async () => {
    const sm = await manager();
    await sm.setSecret('tricky', 'say "hi" \\ stay ${unsafe}\nmulti');
    const { files } = await sm.terraformExport();
    const line = files['terraform.tfvars'].split('\n').find((l) => l.startsWith('tricky = '));
    assert.strictEqual(line, 'tricky = "say \\"hi\\" \\\\ stay $${unsafe}\\nmulti"');
  });

  it('skips deleted secrets and normalises names', async () => {
    const sm = await manager();
    await sm.setSecret('live-key', 'a');
    await sm.setSecret('Dead.Key 2', 'b');
    await sm.deleteSecret('Dead.Key 2', 'test');
    const { count, files } = await sm.terraformExport();
    assert.strictEqual(count, 1);
    assert.ok(!files['terraform.tfvars'].includes('dead'));
  });

  it('prefix filters the export', async () => {
    const sm = await manager();
    await sm.setSecret('alpha_one', '1');
    await sm.setSecret('beta_two', '2');
    const { count } = await sm.terraformExport('alpha');
    assert.strictEqual(count, 1);
  });
});
