import assert from 'node:assert';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildManifests, emit } from '../engine/build.mjs';
import { MANIFESTS } from '../engine/manifests.generated.mjs';
import { buildEnv, buildStartup } from '../engine/providers/script.mjs';
import { buildFirewallBody, buildInstanceBody } from '../engine/providers/gcp-vm.mjs';
import { IDS } from '../engine/providers/index.mjs';
import { healthCheck, IMPLEMENTED_PROVIDERS, quote, reconcile, termsSnapshot, validateInputs, validateManifest } from '../engine/catalog.mjs';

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

// The registry the engine is handed at quote time. Synthetic on purpose: the
// committed snapshot moves when baldie refreshes, and a test that tracked it would
// fail on a date rather than on a behaviour.
const OFFERS = [{ name: 'Example Free Tier', status: 'live', last_verified: '2026-09-25' }];

// A free service carrying the evidence an auto-approvable one now needs. n8n cannot
// be this: we charge it a setup fee, and the only offer it would rely on (Google
// Cloud free tier) has never been verified against Google.
const free = (patch = {}) => ({
  ...n8n,
  id: 'free-thing',
  auto_approvable: true,
  requires: { ...n8n.requires, offer: 'Example Free Tier' },
  ...patch,
});

describe('contract', () => {
  it('the shipped n8n manifest satisfies the engine contract', () => {
    assert.deepStrictEqual(validateManifest(n8n), { ok: true, errors: [] });
  });

  it('refuses a contract version the engine does not implement', () => {
    const r = validateManifest({ ...n8n, contract: 2 });
    assert.ok(r.errors.some((e) => /engine implements 1/.test(e)));
  });

  it('will not let auto_approvable stand without free_tier_only evidence', () => {
    const r = validateManifest(free({ requires: { ...n8n.requires, free_tier_only: false } }));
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
    // Read the price off the manifest rather than hardcoding it — this asserts
    // cart arithmetic, not the price, which is an owner decision that changes.
    const SETUP = n8n.pricing.one_time;
    const CARE = n8n.pricing.recurring;

    const setup = quote([n8n], { now: NOW });
    assert.strictEqual(setup.oneTime, SETUP);
    assert.strictEqual(setup.recurring, 0);

    const withCare = quote([n8n], { now: NOW, recurring: { 'n8n-selfhosted': true } });
    assert.strictEqual(withCare.oneTime, SETUP);
    assert.strictEqual(withCare.recurring, CARE);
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
  // A zero cart of a free service: list price plus an unexpired zero promo, which is
  // how a launch offer reaches a real customer.
  const atZero = (patch = {}) =>
    free({ pricing: { ...n8n.pricing, promo: { one_time: 0, expires_at: '2026-12-31' } }, ...patch });

  it('auto-approves a zero cart of promo lines backed by a fresh offer', () => {
    assert.strictEqual(quote([atZero()], { now: NOW, offers: OFFERS }).autoApprovable, true);
  });

  it('will not skip a human on a free tier the author merely asserted', () => {
    // n8n is exactly this shape: free_tier_only, no offer evidence. It must not
    // auto-approve even at a zero total, because nothing is checking the claim.
    assert.strictEqual(quote([atZero({ requires: { ...n8n.requires } })],
      { now: NOW, offers: OFFERS }).autoApprovable, false);
  });

  it('refuses to skip a human when the caller wired no registry in', () => {
    // Fail closed. A deploy that forgets to pass offers loses automation, not safety.
    assert.strictEqual(quote([atZero()], { now: NOW }).autoApprovable, false);
  });

  it('refuses to skip a human on a stale offer, however confident the manifest is', () => {
    const stale = [{ name: 'Example Free Tier', status: 'live', last_verified: '2026-06-01' }];
    assert.strictEqual(quote([atZero()], { now: NOW, offers: stale }).autoApprovable, false);
  });

  it('refuses to skip a human on an offer that was never verified', () => {
    const unverified = [{ name: 'Example Free Tier', status: 'live' }];
    assert.strictEqual(quote([atZero()], { now: NOW, offers: unverified }).autoApprovable, false);
  });

  it('refuses to skip a human on a flagged offer', () => {
    const flagged = [{ name: 'Example Free Tier', status: 'flagged', last_verified: '2026-09-26' }];
    assert.strictEqual(quote([atZero()], { now: NOW, offers: flagged }).autoApprovable, false);
  });

  it('refuses to skip a human on an offer name that is not in the registry', () => {
    assert.strictEqual(quote([atZero({ requires: { ...n8n.requires, offer: 'Google Cloud' } })],
      { now: NOW, offers: OFFERS }).autoApprovable, false);
  });

  it('fails the build on a service whose offer does not exist', () => {
    const r = validateManifest(free({ requires: { ...n8n.requires, offer: 'Google Cloud' } }),
      { offers: OFFERS, now: NOW });
    assert.ok(r.errors.some((e) => /requires.offer: Google Cloud/.test(e)));
  });

  it('will not let auto_approvable stand without a named offer', () => {
    const r = validateManifest(free({ requires: { ...n8n.requires } }));
    assert.ok(r.errors.some((e) => /auto_approvable: requires requires.offer/.test(e)));
  });

  it('accepts a service that names an offer the registry can back', () => {
    const r = validateManifest(free(), { offers: OFFERS, now: NOW });
    assert.deepStrictEqual(r.errors, []);
  });

  it('stops auto-approving once the promo expires', () => {
    const later = Date.parse('2027-01-05T00:00:00Z');
    const cart = quote([atZero()], { now: later, offers: OFFERS });
    assert.strictEqual(cart.oneTime, n8n.pricing.one_time);
    assert.strictEqual(cart.autoApprovable, false);
  });

  it('does not auto-approve a cart that costs money', () => {
    assert.strictEqual(quote([n8n], { now: NOW, offers: OFFERS }).autoApprovable, false);
  });

  it('does not auto-approve when the customer asked to talk to a human', () => {
    assert.strictEqual(quote([atZero()], { now: NOW, offers: OFFERS, contactPref: 'call' }).autoApprovable, false);
  });

  it('does not auto-approve a zero cart that includes a paid-for-resource service', () => {
    const costly = free({ id: 'costly', auto_approvable: false });
    assert.strictEqual(quote([atZero(), costly], { now: NOW, offers: OFFERS }).autoApprovable, false);
  });
});

describe('terms integrity across a price change', () => {
  // The scenario that matters: a service that was free becomes paid. The order
  // placed last week must not be re-priced this week.
  const wasFree = {
    ...n8n,
    id: 'free-thing',
    auto_approvable: true,
    requires: { ...n8n.requires, offer: 'Example Free Tier' },
    pricing: { currency: 'INR', one_time: 0, recurring: 0, recurring_cadence: null },
  };
  const nowPaid = { ...wasFree, pricing: { one_time: 299900, recurring: 0 } };
  const OPTS = { now: NOW, offers: [{ name: 'Example Free Tier', status: 'live', last_verified: '2026-09-25' }] };

  it('binds an order to the price it was quoted at', () => {
    const snap = termsSnapshot([wasFree], OPTS);
    assert.strictEqual(snap.one_time_total, 0);
    assert.strictEqual(snap.auto_approvable, true);
  });

  it('detects the drift and refuses to silently re-price', () => {
    const snap = termsSnapshot([wasFree], OPTS);
    const r = reconcile(snap, [nowPaid], OPTS);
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

describe('provider boundary', () => {
  it('the registry and the contract agree on what exists', () => {
    // Guards the drift that would let a service declare a provider the engine
    // has no implementation for — the schema enum a service author codes against
    // is only trustworthy while this holds.
    assert.deepStrictEqual([...IDS].sort(), [...IMPLEMENTED_PROVIDERS].sort());
  });

  it('rejects a zone_key that is not a declared input', () => {
    const p = { ...n8n.provision, zone_key: 'datacentre' };
    const r = validateManifest({ ...n8n, provision: p });
    assert.ok(r.errors.some((e) => /provision.zone_key: "datacentre" is not a declared input/.test(e)));
  });

  it('rejects a health check on a port the firewall does not open', () => {
    const p = { ...n8n.provision, http_port: 8080 };
    const r = validateManifest({ ...n8n, provision: p });
    assert.ok(r.errors.some((e) => /must be one of provision.ports/.test(e)));
  });

  it('refuses to bake a secret into the VM without a destruction rule', () => {
    const inputs = n8n.inputs.map((i) => (i.key === 'ghToken' ? { ...i, wipe_after: 'never' } : i));
    const r = validateManifest({ ...n8n, inputs });
    assert.ok(r.errors.some((e) => /wipe_after=provision_success/.test(e)));
  });

  it('requires a -vm service to declare provision at all', () => {
    const m = { ...n8n };
    delete m.provision;
    assert.ok(validateManifest(m).errors.some((e) => /provision: a -vm service/.test(e)));
  });

  it('derives the readiness check from provision instead of a second copy', () => {
    assert.deepStrictEqual(healthCheck(n8n), {
      type: 'http', url: 'http://{host}:5678/healthz', expect: 200,
    });
  });
});

describe('gcp-vm provider', () => {
  const spec = {
    project: 'asha-n8n-prod', zone: 'us-central1-a', name: 'n8n-abc123',
    serviceId: 'n8n-selfhosted', pubkey: 'ssh-ed25519 AAAA...', startup: '#!/bin/bash\ntrue\n',
  };

  it('builds the instance from manifest data, not hardcoded n8n values', () => {
    const body = buildInstanceBody(n8n.provision, spec);
    assert.strictEqual(body.machineType, 'zones/us-central1-a/machineTypes/e2-micro');
    assert.deepStrictEqual(body.tags.items, ['n8n-selfhosted']);
    assert.deepStrictEqual(body.labels, {
      'managed-by': 'vishwakarma', service: 'n8n-selfhosted',
    });
    assert.match(body.metadata.items[1].value, /^n8n:ssh-ed25519/);
    assert.strictEqual(body.disks[0].initializeParams.diskSizeGb, '30');
  });

  it('opens exactly the declared ports in the firewall rule', () => {
    // A provider that hardcoded 5678 would silently open — or fail to open — the
    // wrong port for every service that is not n8n.
    assert.deepStrictEqual(buildFirewallBody(n8n.provision), {
      name: 'allow-n8n-selfhosted',
      network: 'global/networks/default',
      direction: 'INGRESS',
      targetTags: ['n8n-selfhosted'],
      allowed: [{ IPProtocol: 'tcp', ports: ['5678'] }],
    });
  });

  it('would serve a different service unchanged, given its own provision block', () => {
    // The point of the manifest boundary: a second VM service needs data, not code.
    const other = {
      ...n8n.provision,
      machine_type: 'e2-small', network_tags: ['other-svc'], ports: [80, 443],
      http_port: 443, health_path: '/readyz', ssh_user: 'app', disk_gb: 20,
    };
    const body = buildInstanceBody(other, { ...spec, zone: 'us-east1-b' });
    assert.strictEqual(body.machineType, 'zones/us-east1-b/machineTypes/e2-small');
    assert.deepStrictEqual(body.tags.items, ['other-svc']);
    assert.match(body.metadata.items[1].value, /^app:ssh-ed25519/);
    assert.deepStrictEqual(buildFirewallBody(other).allowed, [
      { IPProtocol: 'tcp', ports: ['80'] },
      { IPProtocol: 'tcp', ports: ['443'] },
    ]);
  });
});

describe('script provider', () => {
  it('locks the env file down before writing the secrets into it', () => {
    const script = buildStartup('n8n-selfhosted', 'echo hi', 'A=1');
    assert.ok(script.indexOf('umask 077') < script.indexOf('PROVISION_ENV_EOF'));
    assert.ok(script.includes('chmod 600 "$ENV_SRC"'));
  });

  it('tells the artifact where the env landed instead of assuming', () => {
    // Regression: the engine wrote /tmp/.env.provision while the bootstrap
    // defaulted to /tmp/.env.gcp, so every VM would have died on its missing-env
    // check. The engine exports ENV_SRC, so the artifact needs no knowledge of
    // the path and the two can never drift apart again.
    const script = buildStartup('n8n-selfhosted', 'echo hi', 'A=1');
    const exported = /export ENV_SRC=(\S+)/.exec(script);
    assert.ok(exported, 'ENV_SRC must be exported for the artifact');
    assert.ok(script.includes(`cat > "$ENV_SRC" <<`), 'the env must be written to the exported path');
  });

  it('the n8n bootstrap honours the ENV_SRC the engine exports', () => {
    const bootstrap = readFileSync(join(ROOT, 'services/n8n-selfhosted/bootstrap.sh'), 'utf8');
    assert.match(bootstrap, /ENV_SRC="\$\{ENV_SRC:-/,
      'bootstrap must read ENV_SRC, otherwise the engine cannot place the env file');
  });

  it('rejects an env line that is not KEY=value', () => {
    assert.throws(() => buildStartup('s', 'x', 'rm -rf /'), /KEY=value/);
  });

  it('injects only secrets the manifest promised to destroy', () => {
    const values = { ghToken: 'github_pat_' + 'b'.repeat(40) };
    assert.strictEqual(buildEnv(n8n, values), 'GITHUB_TOKEN=' + values.ghToken);
  });

  it('refuses to inject a secret with no destruction rule', () => {
    const manifest = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'ghToken' ? { ...i, wipe_after: 'never' } : i)),
    };
    assert.throws(() => buildEnv(manifest, { ghToken: 'x' }), /wipe_after=provision_success/);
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
