import assert from 'node:assert';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildManifests, emit } from '../engine/build.mjs';
import { MANIFESTS } from '../engine/manifests.generated.mjs';
import { quote, reconcile, termsSnapshot, validateInputs, validateManifest } from '../engine/catalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const n8n = MANIFESTS.find((m) => m.id === 'n8n-selfhosted');
const NOW = Date.parse('2026-09-27T00:00:00Z');

const withPricing = (m, patch) => ({
  ...m,
  pricing: { ...m.pricing, ...patch },
});

const VALID = {
  name: 'Asha Rao',
  email: 'asha@example.com',
  paymentRef: 'UTR123456789',
  contactPref: 'auto',
  consent: true,
  project: 'asha-n8n-prod',
  zone: 'us-central1-a',
  sshPubkey: 'ssh-ed25519 ' + 'A'.repeat(64) + ' asha@laptop',
  ghUser: 'asharao',
  ghToken: 'github_pat_' + 'b'.repeat(40),
  backupRepo: 'https://github.com/asharao/backup.git',
};

describe('contract', () => {
  it('the shipped n8n manifest satisfies the engine contract', () => {
    assert.deepStrictEqual(validateManifest(n8n), { ok: true, errors: [] });
  });

  it('refuses a contract version the engine does not implement', () => {
    const r = validateManifest({ ...n8n, contract: 2 });
    assert.ok(r.errors.some((e) => /engine implements 1/.test(e)));
  });

  it('will not let auto_approvable stand without free_tier_only evidence', () => {
    const r = validateManifest({
      ...n8n,
      requires: { ...n8n.requires, free_tier_only: false },
    });
    assert.ok(r.errors.some((e) => /free_tier_only/.test(e)));
  });

  it('rejects a provider the engine has not implemented', () => {
    const r = validateManifest({
      ...n8n,
      requires: { ...n8n.requires, providers: ['gcp-vm', 'lambda'] },
    });
    assert.ok(r.errors.some((e) => /lambda is not implemented/.test(e)));
  });

  it('requires a destruction rule on every secret', () => {
    const inputs = n8n.inputs.map((i) => (i.key === 'ghToken' ? { ...i, wipe_after: undefined } : i));
    const r = validateManifest({ ...n8n, inputs });
    assert.ok(r.errors.some((e) => /ghToken: secret needs wipe_after/.test(e)));
  });

  it('requires a promo expiry so an expired promo reverts to list price', () => {
    const r = validateManifest(withPricing(n8n, { promo: { one_time: 0 } }));
    assert.ok(r.errors.some((e) => /promo.expires_at/.test(e)));
  });

  it('generates a module that matches the manifests on disk', () => {
    const { manifests, errors } = buildManifests(ROOT);
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(emit(manifests), readFileSync(join(ROOT, 'engine/manifests.generated.mjs'), 'utf8'));
  });
});

describe('cart', () => {
  it('charges the one-time setup fee and offers Care as an optional line', () => {
    const setup = quote([n8n], { now: NOW });
    assert.strictEqual(setup.oneTime, 599900);
    assert.strictEqual(setup.recurring, 0);

    const withCare = quote([n8n], { now: NOW, recurring: { 'n8n-selfhosted': true } });
    assert.strictEqual(withCare.oneTime, 599900);
    assert.strictEqual(withCare.recurring, 300000);
  });

  it('collects a shared field once, not once per service', () => {
    const cart = quote([n8n, { ...n8n, id: 'other' }], { now: NOW });
    const names = cart.inputs.filter((i) => i.key === 'name');
    assert.strictEqual(names.length, 1);
  });

  it('flags a type conflict instead of silently picking one', () => {
    const other = { ...n8n, id: 'other', inputs: [{ key: 'zone', type: 'select', label: 'Zone' }] };
    assert.ok(quote([n8n, other], { now: NOW }).errors.length > 0);
  });

  it('never lets a client set the price', () => {
    const cart = quote([n8n], { now: NOW });
    assert.strictEqual(cart.oneTime, n8n.pricing.one_time);
    assert.ok(!('clientTotal' in cart));
  });
});

describe('approval gate', () => {
  const promo = withPricing(n8n, { promo: { one_time: 0, expires_at: '2026-12-31' } });

  it('auto-approves a zero cart of promo lines', () => {
    assert.strictEqual(quote([promo], { now: NOW }).autoApprovable, true);
  });

  it('stops auto-approving once the promo expires', () => {
    const later = Date.parse('2027-01-05T00:00:00Z');
    const cart = quote([promo], { now: later });
    assert.strictEqual(cart.oneTime, 599900);
    assert.strictEqual(cart.autoApprovable, false);
  });

  it('does not auto-approve a cart that costs money', () => {
    assert.strictEqual(quote([n8n], { now: NOW }).autoApprovable, false);
  });

  it('does not auto-approve when the customer asked to talk to a human', () => {
    assert.strictEqual(quote([promo], { now: NOW, contactPref: 'call' }).autoApprovable, false);
  });

  it('does not auto-approve a zero cart that includes a paid-for-resource service', () => {
    const costly = {
      ...withPricing(n8n, { promo: { one_time: 0, expires_at: '2026-12-31' } }),
      id: 'costly',
      auto_approvable: false,
    };
    assert.strictEqual(quote([promo, costly], { now: NOW }).autoApprovable, false);
  });
});

describe('terms integrity across a price change', () => {
  // The scenario that matters: a service that was free becomes paid. The order
  // placed last week must not be re-priced this week.
  const wasFree = withPricing(n8n, { one_time: 0, recurring: 0, recurring_cadence: null });
  const nowPaid = { ...wasFree, pricing: { one_time: 299900, recurring: 0 } };

  it('binds an order to the price it was quoted at', () => {
    const snap = termsSnapshot([wasFree], { now: NOW });
    assert.strictEqual(snap.one_time_total, 0);
    assert.strictEqual(snap.auto_approvable, true);
  });

  it('detects the drift and refuses to silently re-price', () => {
    const snap = termsSnapshot([wasFree], { now: NOW });
    const r = reconcile(snap, [nowPaid], { now: NOW });
    assert.strictEqual(r.action, 'requote');
    assert.deepStrictEqual(r.drift, [{ kind: 'one_time', quoted: 0, current: 299900 }]);
  });

  it('lets an unchanged order through', () => {
    const snap = termsSnapshot([n8n], { now: NOW });
    assert.strictEqual(reconcile(snap, [n8n], { now: NOW }).action, 'proceed');
  });

  it('flags a recurring price change as well as a one-time change', () => {
    const snap = termsSnapshot([n8n], { now: NOW });
    const dearer = withPricing(n8n, { recurring: 350000 });
    const r = reconcile(snap, [dearer], { now: NOW, recurring: { 'n8n-selfhosted': true } });
    assert.ok(r.drift.some((d) => d.kind === 'recurring' && d.current === 350000));
  });

  it('retains the keys it collected but never the values', () => {
    const snap = termsSnapshot([n8n], { now: NOW });
    assert.ok(snap.inputs.some((i) => i.key === 'ghToken' && i.type === 'secret'));
    const serialised = JSON.stringify(snap);
    assert.ok(!serialised.includes(VALID.ghToken));
    assert.ok(!serialised.includes(VALID.sshPubkey));
  });

  it('cannot be mutated after the fact', () => {
    const snap = termsSnapshot([n8n], { now: NOW });
    assert.throws(() => { 'use strict'; snap.one_time_total = 0; }, TypeError);
  });
});

describe('server-side input validation', () => {
  it('accepts a complete, valid order', () => {
    assert.deepStrictEqual(validateInputs([n8n], VALID), { ok: true, errors: [] });
  });

  it('refuses consent that is not a real boolean', () => {
    const r = validateInputs([n8n], { ...VALID, consent: 'true' });
    assert.ok(r.errors.some((e) => /consent/.test(e)));
  });

  it('keeps the free-tier region gate that prevents billing the customer', () => {
    const r = validateInputs([n8n], { ...VALID, zone: 'europe-west1-a' });
    assert.ok(r.errors.some((e) => /europe-west1 would be billed/.test(e)));
  });

  it('rejects a malformed PAT and a non-https backup repo', () => {
    const r = validateInputs([n8n], { ...VALID, ghToken: 'hunter2', backupRepo: 'http://github.com/a/b.git' });
    assert.ok(r.errors.some((e) => /ghToken/.test(e)));
    assert.ok(r.errors.some((e) => /backupRepo/.test(e)));
  });

  it('requires every order-level field, not just the service ones', () => {
    const r = validateInputs([n8n], { project: VALID.project });
    assert.ok(r.errors.some((e) => /email/.test(e)));
    assert.ok(r.errors.some((e) => /paymentRef/.test(e)));
    assert.ok(r.errors.some((e) => /consent/.test(e)));
  });
});
