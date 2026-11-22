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
import { healthCheck, IMPLEMENTED_PROVIDERS, orderForm, propose, quote, reconcile, termsSnapshot, validateInputs, validateManifest } from '../engine/catalog.mjs';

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
  terms: true,
  project: 'asha-n8n-prod',
  zone: 'us-central1-a',
  machine: 'e2-micro',
  sshPubkey: 'ssh-ed25519 ' + 'A'.repeat(64) + ' asha@laptop',
  ghUser: 'asharao',
  ghToken: 'github_pat_' + 'b'.repeat(40),
  backupRepo: 'https://github.com/asharao/backup.git',
  saEmail: 'n8n@asha-n8n-prod.iam.gserviceaccount.com',
  saKey: '-----BEGIN PRIVATE KEY-----\n' + 'c'.repeat(64) + '\n-----END PRIVATE KEY-----\n',
  hostname: 'n8n.asha.dev',
  tunnelToken: 'eyJhZG1pbiI6' + 'd'.repeat(40),
  n8nEncryptionKey: 'e'.repeat(43) + '=',
};

// n8n reaches the internet through a Cloudflare tunnel, so it declares no inbound
// port at all. These tests are about the *firewall* path, so they run against a
// synthetic firewall-mode variant rather than being deleted — the rule still has to
// work for a service that does open a port.
const fwManifest = (patch = {}) => {
  const { ingress, ...rest } = n8n.provision;
  return { ...n8n, provision: { ...rest, ports: [5678], http_port: 5678, ...patch } };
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

// The option-priced catalogue. The price follows what the customer picked, so the
// invariant worth protecting is that a customer cannot reach a cheaper price than the
// option they get — everything else here is arithmetic.
describe('option pricing', () => {
  // The live catalogue is temporarily restricted to the approved free-tier option.
  // Synthetic variants preserve coverage for the generic option-pricing code path
  // without advertising an unapproved paid option.
  const withMachineOptions = (manifest, options, prices) => ({
    ...manifest,
    inputs: manifest.inputs.map((i) => (i.key === 'machine' ? {
      ...i,
      options,
      option_prices: prices,
      option_notes: Object.fromEntries(options.map((option) => [
        option,
        i.option_notes?.[option] ?? `${option} note`,
      ])),
    } : i)),
  });
  const pricedVariant = withMachineOptions(n8n, ['e2-micro', 'e2-medium'], {
    'e2-micro': 100,
    'e2-medium': 200,
  });
  const priceOf = (manifest, v) => quote([manifest], { now: NOW, values: { machine: v } }).oneTime;
  const table = pricedVariant.inputs.find((i) => i.key === 'machine').option_prices;

  // A value set that satisfies every required input, so a test about cost is not also
  // a test about which fields happen to be filled in.
  const complete = (patch) => ({ ...VALID, ...patch });

  it('currently offers only the approved free-tier machine', () => {
    const machine = n8n.inputs.find((i) => i.key === 'machine');
    assert.deepStrictEqual(machine.options, ['e2-micro']);
    assert.deepStrictEqual(Object.keys(machine.option_prices), ['e2-micro']);
    assert.strictEqual(validateInputs([n8n], complete({ machine: 'e2-medium' })).ok, false);
  });

  it('charges the price of the option actually chosen', () => {
    assert.strictEqual(priceOf(pricedVariant, 'e2-micro'), table['e2-micro']);
    assert.strictEqual(priceOf(pricedVariant, 'e2-medium'), table['e2-medium']);
  });

  it('falls back to list price when nothing is chosen yet', () => {
    // The page renders before a pick exists; it must not show a phantom discount.
    assert.strictEqual(quote([n8n], { now: NOW }).oneTime, n8n.pricing.one_time);
  });

  it('refuses a value that is not a published option, so a cheap pick cannot be posted', () => {
    const bogus = { machine: 'e2-micro-elsewhere' };
    assert.strictEqual(validateInputs([n8n], bogus).ok, false);
    // And even if a caller quoted before validating, the price table has no key for it.
    assert.strictEqual(quote([n8n], { now: NOW, values: bogus }).oneTime, n8n.pricing.one_time);
  });

  it('ignores a price arriving in the request body', () => {
    // The dangerous shape: a client posting {machine:'e2-medium', one_time:1}. The
    // option is what is priced; there is no field for the client to put a number in.
    const cart = quote([pricedVariant], { now: NOW, values: { machine: 'e2-medium', one_time: 1 } });
    assert.strictEqual(cart.oneTime, table['e2-medium']);
  });

  it('requires a price for every option of a customer-driven machine type', () => {
    // A machine type with no price would build for the base fee — the underpay this
    // whole feature exists to make impossible.
    const unpriced = withMachineOptions(n8n, ['e2-micro', 'e2-medium'], { 'e2-micro': 1 });
    const errs = validateManifest(unpriced).errors.join(' ');
    assert.match(errs, /option_prices/);
  });

  it('rejects a price keyed to an option the customer cannot pick', () => {
    const dangling = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? { ...i, option_notes: { 'e2-gigantic': 'x' } } : i)),
    };
    assert.match(validateManifest(dangling).errors.join(' '), /option_notes/);
  });

  it('supports exclusive radio choices and single checkboxes', () => {
    const radio = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? { ...i, type: 'radio' } : i)),
    };
    assert.strictEqual(validateManifest(radio).errors.length, 0);
    assert.strictEqual(quote([radio], { now: NOW, values: { machine: 'e2-micro' } }).oneTime, n8n.pricing.one_time);

    const checkbox = { key: 'backup', type: 'checkbox', label: 'Backup', required: false };
    assert.deepStrictEqual(validateInputs([n8n], { ...VALID, backup: true }).ok, true);
    assert.strictEqual(validateInputs([{ ...n8n, inputs: [...n8n.inputs, checkbox] }], { ...VALID, backup: 'yes' }).ok, false);
  });

  it('requires option details to name a real option with usable text', () => {
    const badOption = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? {
        ...i,
        option_details: { 'e2-gigantic': { benefit: 'Big', tradeoff: 'Costly' } },
      } : i)),
    };
    assert.match(validateManifest(badOption).errors.join(' '), /option_details/);

    const badText = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? {
        ...i,
        option_details: { 'e2-micro': { benefit: ' ', tradeoff: 'Costly' } },
      } : i)),
    };
    assert.match(validateManifest(badText).errors.join(' '), /benefit/);
  });

  it('requires guide anchors, steps and commands to be usable', () => {
    // A guide anchor the page links blindly must be a real slug; a step must
    // be a sentence; a command must be runnable — otherwise the "help" is a
    // link to nowhere, a blank bullet, or a copy button that copies air.
    const badGuide = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? { ...i, guide: 'Has Spaces!' } : i)),
    };
    assert.match(validateManifest(badGuide).errors.join(' '), /guide/);

    const badSteps = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? { ...i, steps: ['Do the thing', '  ', 'x'.repeat(201)] } : i)),
    };
    assert.match(validateManifest(badSteps).errors.join(' '), /steps\[1\]/);

    const badCommand = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? { ...i, command: { label: 'no run here' } } : i)),
    };
    assert.match(validateManifest(badCommand).errors.join(' '), /command\.run/);
  });

  it('keeps field examples short and on fields that can show them', () => {
    // An example is rendered as an input placeholder. A radio card cannot show
    // one, and a paragraph-long "example" is a hint that failed to become help.
    const badType = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'machine' ? { ...i, example: 'e2-micro' } : i)),
    };
    assert.match(validateManifest(badType).errors.join(' '), /example: only plain text fields/);

    const badValue = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'name' ? { ...i, example: 'x'.repeat(121) } : i)),
    };
    assert.match(validateManifest(badValue).errors.join(' '), /example: one short example value/);
  });

  it('links every manifest guide anchor to a real guide section', () => {
    // validateManifest checks the anchor is a slug; this checks it lands
    // somewhere. A section renamed without updating the manifest is a "How to
    // get this" link to nowhere, and nothing else would catch it.
    const page = readFileSync(join(ROOT, 'pages/guide.html'), 'utf8');
    const ids = new Set([...page.matchAll(/id="([a-z0-9-]+)"/g)].map((m) => m[1]));
    // Every service, not just the first: a second service's anchor rots exactly
    // as quietly as the first one's would.
    for (const manifest of MANIFESTS) {
      const anchors = manifest.inputs.filter((i) => i.guide).map((i) => i.guide);
      for (const a of anchors) assert.ok(ids.has(a), `${manifest.id}: guide.html has no section #${a}`);
    }
    const total = MANIFESTS.flatMap((m) => m.inputs.filter((i) => i.guide));
    assert.ok(total.length >= 9, 'credential fields carry guide anchors');
  });

  it('requires a usable product block when services group into variants', () => {
    // The order page groups by product.id and cards by variant_label. A bad
    // slug breaks grouping silently; a missing label renders an empty card.
    const badSlug = { ...n8n, product: { id: 'N8N!', title: 'n8n', blurb: 'b' }, variant_label: 'GCP' };
    assert.match(validateManifest(badSlug).errors.join(' '), /product\.id/);
    const noLabel = { ...n8n, product: { id: 'n8n', title: 'n8n', blurb: 'b' }, variant_label: undefined };
    assert.match(validateManifest(noLabel).errors.join(' '), /variant_label/);
    const noBlurb = { ...n8n, product: { id: 'n8n', title: 'n8n', blurb: '' }, variant_label: 'GCP' };
    assert.match(validateManifest(noBlurb).errors.join(' '), /product/);
  });

  it('warns instead of refusing when the requirement exceeds the free tier', () => {
    // Owner decision 2026-09-28: comply, disclose, do not veto. Uses a complete value
    // set so `ok` reflects the over-free-tier question and nothing else.
    const full = complete({ machine: 'e2-medium', zone: 'asia-south1-a' });
    const big = validateInputs([pricedVariant], full);
    assert.strictEqual(big.ok, true, 'an over-free-tier request must still be accepted');
    assert.ok(big.warnings.some((w) => /e2-medium/.test(w)), 'the paid box must be disclosed');
    assert.ok(big.warnings.some((w) => /asia-south1/.test(w)), 'the paid region must be disclosed');
  });

  it('says nothing about cost for the free box in a free region', () => {
    const free = validateInputs([n8n], complete({ machine: 'e2-micro', zone: 'us-central1-a' }));
    assert.strictEqual(free.ok, true);
    assert.deepStrictEqual(free.warnings, []);
  });
});

describe('proposals', () => {
  // propose() answers product → services → requirements with ranked placements.
  // Every fee below comes from the manifests, never from the test — pinning a
  // literal would only re-test the number and rot on every price change.
  const req = (product, pins = {}) => ({ product, ...pins });

  it('rejects empty, oversized, and unresolvable requirements', () => {
    assert.deepStrictEqual(propose(MANIFESTS, { now: NOW }).placements, []);
    assert.ok(propose(MANIFESTS, { requirements: [], now: NOW }).errors.length, 'empty');
    assert.ok(propose(MANIFESTS, {
      requirements: Array.from({ length: 9 }, (_, i) => req(`p${i}`)), now: NOW,
    }).errors.length, 'bounded');
    assert.ok(propose(MANIFESTS, { requirements: [req('nope')], now: NOW }).errors.length, 'unknown product');
    assert.ok(propose(MANIFESTS, { requirements: [req('n8n', { machine: 'e2-giant' })], now: NOW }).errors.length, 'unpickable machine');
    assert.ok(propose(MANIFESTS, { requirements: [req('n8n', { provider: 'azure-vm' })], now: NOW }).errors.length, 'unimplemented provider');
    for (const r of [
      propose(MANIFESTS, { requirements: [req('nope')], now: NOW }),
      propose(MANIFESTS, { requirements: [req('n8n', { machine: 'e2-giant' })], now: NOW }),
    ]) {
      assert.deepStrictEqual(r.placements, [], 'an error is never half an answer');
    }
  });

  it('proposes defaults and an all-free placement for one product', () => {
    const { placements, errors } = propose(MANIFESTS, { requirements: [req('n8n')], now: NOW });
    assert.deepStrictEqual(errors, []);
    const ids = placements.map((p) => p.id);
    assert.ok(ids.includes('defaults'), 'always answers the defaults');
    assert.ok(ids.includes('free'), 'an all-free placement exists while both clouds have free tiers');
    const free = placements.find((p) => p.id === 'free');
    assert.ok(free.lines.every((l) => l.providerStatus === 'free'), 'free means free on every line');
    assert.strictEqual(free.providerBilled, false);
    assert.strictEqual(free.vayaOneTime, n8n.pricing.one_time, 'fee from the manifest, not the test');
    assert.ok(free.lines.every((l) => typeof l.providerNote === 'string' && l.providerNote), 'every line explains its provider cost');
  });

  it('places repeated requirements independently', () => {
    // Two n8n requirements with no pins: each resolves to its own cheapest-free
    // line. Cross-requirement quota distribution (one box per free tier, so the
    // second spills to the other cloud) is future work — the placement shape
    // already carries per-line provider/machine/region, which is what a
    // quota-aware ranker will need.
    const { placements, errors } = propose(MANIFESTS, { requirements: [req('n8n'), req('n8n')], now: NOW });
    assert.deepStrictEqual(errors, []);
    const free = placements.find((p) => p.id === 'free');
    assert.ok(free, 'two free boxes are placeable');
    assert.strictEqual(free.lines.length, 2);
    assert.ok(free.lines.every((l) => l.providerStatus === 'free'));
    assert.strictEqual(free.vayaOneTime, n8n.pricing.one_time * 2);
  });

  it('honours pins and discloses what they cost', () => {
    const oci = propose(MANIFESTS, { requirements: [req('n8n', { provider: 'oci-vm' })], now: NOW });
    assert.deepStrictEqual(oci.errors, []);
    assert.ok(oci.placements[0].lines.every((l) => l.provider === 'oci-vm'), 'provider pin filters variants');

    const paid = propose(MANIFESTS, { requirements: [req('n8n', { region: 'asia-south1' })], now: NOW });
    assert.deepStrictEqual(paid.errors, []);
    assert.strictEqual(paid.placements[0].providerBilled, true, 'a pinned paid region is disclosed, not vetoed');
    assert.ok(paid.placements[0].lines.every((l) => l.providerStatus === 'billed'));
    assert.ok(!paid.placements.some((p) => p.id === 'free'), 'no all-free placement when the pin forbids it');

    const big = propose(
      [{
        ...n8n,
        inputs: n8n.inputs.map((i) => (i.key === 'machine' ? {
          ...i,
          options: ['e2-micro', 'e2-medium'],
          option_prices: { 'e2-micro': n8n.pricing.one_time, 'e2-medium': 1999800 },
          option_notes: { ...(i.option_notes || {}), 'e2-medium': 'paid box note' },
        } : i)),
      }, MANIFESTS.find((m) => m.id === 'n8n-oci')],
      { requirements: [req('n8n', { machine: 'e2-medium' })], now: NOW },
    );
    assert.deepStrictEqual(big.errors, []);
    assert.ok(big.placements[0].lines.every((l) => l.service === 'n8n-selfhosted'),
      'a machine only GCP sells filters the Oracle variant out');
    assert.strictEqual(big.placements[0].providerBilled, true, 'matches the validateInputs warning logic');
  });

  it('never quotes a price the catalogue did not publish', () => {
    const { placements } = propose(MANIFESTS, { requirements: [req('n8n')], now: NOW });
    const table = n8n.inputs.find((i) => i.key === 'machine').option_prices;
    for (const p of placements) {
      for (const l of p.lines) {
        const manifest = MANIFESTS.find((m) => m.id === l.service);
        const input = (manifest.inputs || []).find((i) => i.option_prices);
        const expected = input?.option_prices?.[l.machine] ?? manifest.pricing.one_time;
        assert.strictEqual(l.vayaFee, expected, `${l.service}/${l.machine} priced from its own table`);
      }
    }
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
    const p = { ...fwManifest().provision, http_port: 8080 };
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
    assert.deepStrictEqual(healthCheck(fwManifest()), {
      type: 'http', url: 'http://{host}:5678/healthz', expect: 200,
    });
  });

  it('probes a bare VM at its firewall-host IP, which the fulfil loop injects as {host}', () => {
    // The bare-VM services are firewall-mode: no tunnel, no hostname input. The
    // public IP is only known after creation, so the fulfil loop resolves it and
    // passes values.host — the readiness URL must be built for exactly that.
    for (const id of ['vm-gcp', 'vm-oci']) {
      const m = MANIFESTS.find((x) => x.id === id);
      assert.ok(m, `${id} is published`);
      assert.deepStrictEqual(healthCheck(m), {
        type: 'http', url: 'http://{host}:8080/healthz', expect: 200,
      });
      assert.ok(!m.provision.ingress, `${id} must be firewall-mode, not tunnel`);
      assert.ok((m.provision.ports || []).includes(8080), `${id} opens the health port`);
    }
  });

  it('sells a bare VM at the ₹4,999 door-opener price (owner, 2026-10-14)', () => {
    for (const id of ['vm-gcp', 'vm-oci']) {
      const m = MANIFESTS.find((x) => x.id === id);
      const cart = quote([m], { now: NOW, values: { machine: 'e2-micro' } });
      assert.strictEqual(cart.oneTime, 499900, `${id} setup is ₹4,999`);
      assert.strictEqual(cart.recurring, 0, `${id} Care is opt-in, never auto-billed`);
      assert.ok(cart.oneTime < n8n.pricing.one_time, `${id} must undercut the n8n fee`);
      assert.strictEqual(cart.autoApprovable, false, 'a paid setup needs a human to approve it');
    }
  });

  it('checks a tunnel service at its hostname, because no VM IP is reachable', () => {
    // The Worker cannot dial 127.0.0.1 on someone else's VM. For a tunnel service
    // the customer's hostname is the only route in, so that is what gets probed.
    assert.deepStrictEqual(healthCheck(n8n), {
      type: 'http', url: 'https://{hostname}/healthz', expect: 200,
    });
  });

  it('lets a tunnel service declare no ports, and refuses an empty one otherwise', () => {
    assert.ok(validateManifest(n8n).ok, 'a tunnel service needs no ingress rule at all');
    const noPorts = (({ ingress, ...rest }) => ({ ...n8n, provision: rest }))(n8n);
    assert.ok(validateManifest(noPorts).errors.some((e) => /provision.ports/.test(e)));
  });

  it('requires the tunnel token to be a secret with a destruction rule', () => {
    const inputs = n8n.inputs.map((i) => (i.key === 'tunnelToken' ? { ...i, wipe_after: 'never' } : i));
    const r = validateManifest({ ...n8n, inputs });
    assert.ok(r.errors.some((e) => /ingress.token_input/.test(e)));
  });
});

describe('docker host', () => {
  const ids = ['docker-gcp', 'docker-oci'];
  const dockers = ids.map((id) => MANIFESTS.find((m) => m.id === id));

  it('is published on both clouds as one product, contract-clean', () => {
    dockers.forEach((m, n) => {
      assert.ok(m, `${ids[n]} is published`);
      assert.strictEqual(m.product.id, 'docker-host', 'the order page groups by product id');
      assert.deepStrictEqual(validateManifest(m), { ok: true, errors: [] });
    });
    assert.deepStrictEqual(dockers.map((m) => m.variant_label).sort(), ['Google Cloud', 'Oracle Cloud']);
  });

  it('opens 22 and 8080 only — the Docker API is never a firewall port', () => {
    // An unauthenticated Docker socket on a public IP is root for whoever
    // finds it, so the daemon stays on its unix socket and SSH is the route in.
    for (const m of dockers) {
      assert.deepStrictEqual(m.provision.ports, [22, 8080], `${m.id} opens SSH and readiness only`);
      assert.ok(!m.provision.ingress, `${m.id} must be firewall-mode, not tunnel`);
      assert.deepStrictEqual(healthCheck(m), {
        type: 'http', url: 'http://{host}:8080/healthz', expect: 200,
      });
    }
  });

  it('installs Docker before the readiness unit answers, so healthz means ready', () => {
    for (const m of dockers) {
      const boot = m.provision.bootstrap;
      assert.match(boot, /docker-ce docker-ce-cli containerd\.io docker-buildx-plugin docker-compose-plugin/);
      assert.ok(
        boot.indexOf('docker compose version') < boot.indexOf('systemctl restart "${HEALTHZ_SERVICE}"'),
        `${m.id}: the install must finish before healthz can go green`,
      );
      assert.ok(!/tcp:\/\/|2375/.test(boot), `${m.id} must not bind the Docker API to a port`);
    }
    // Both clouds ship the same artifact — one install, one source of truth.
    assert.strictEqual(dockers[0].provision.bootstrap, dockers[1].provision.bootstrap);
  });

  it('steps above the ₹4,999 door-opener and below n8n, with Care opt-in', () => {
    const bare = MANIFESTS.find((m) => m.id === 'vm-gcp').pricing.one_time;
    for (const m of dockers) {
      const cart = quote([m], { now: NOW, values: { machine: 'e2-micro' } });
      assert.strictEqual(cart.oneTime, 699900, `${m.id} setup is ₹6,999`);
      assert.strictEqual(cart.recurring, 0, 'Care is opt-in, never auto-billed');
      assert.ok(cart.oneTime > bare, 'ladder: Docker Host sits above the ₹4,999 bare VM');
      assert.ok(cart.oneTime < n8n.pricing.one_time, 'undercuts the n8n setup fee');
      assert.strictEqual(cart.autoApprovable, false, 'a paid setup needs a human to approve it');
    }
  });
});

describe('Care tier', () => {
  // Owner decision 2026-10-14: every VM service carries an optional Care line at
  // ₹499/mo — the catalogue previously sold zero recurring on anything but n8n,
  // while the market charges ₹450–980/mo for panel-level management alone.
  it('offers Care at ₹499/mo on every VM service, opt-in and never auto-billed', () => {
    for (const id of ['vm-gcp', 'vm-oci', 'docker-gcp', 'docker-oci',
      'vaultwarden-gcp', 'vaultwarden-oci', 'uptime-gcp', 'uptime-oci']) {
      const m = MANIFESTS.find((x) => x.id === id);
      assert.ok(m, `${id} is published`);
      assert.strictEqual(m.pricing.recurring, 49900, `${id} Care is ₹499/mo`);
      assert.strictEqual(m.pricing.recurring_cadence, 'monthly');
      assert.strictEqual(m.pricing.recurring_optional, true, `${id} Care must be opt-in`);

      const base = quote([m], { now: NOW, values: { machine: 'e2-micro' } });
      assert.strictEqual(base.recurring, 0, `${id}: the default cart never bills Care`);
      const opted = quote([m], { now: NOW, values: { machine: 'e2-micro' }, recurring: { [id]: true } });
      assert.strictEqual(opted.recurring, 49900, `${id}: the opted-in cart bills Care`);
      assert.strictEqual(opted.oneTime, base.oneTime, 'Care never moves the setup fee');
    }
  });

  it('leaves n8n Care alone until its scope is decided', () => {
    // Priced 300000 today; market comparison says reprice or justify — the owner
    // chose to scope Care first. This pin exists so the decision is visible, not
    // to lock the number.
    assert.strictEqual(n8n.pricing.recurring, 300000, 'n8n Care is unchanged pending scope');
    assert.strictEqual(n8n.pricing.recurring_optional, true);
  });
});

describe('wishlist close: Vaultwarden + Uptime Monitor (owner, 2026-10-14)', () => {
  // The last three of the 13 wishlist items were decided by the owner in one
  // pass: Nextcloud dropped (the free Syncthing guide already answers the need),
  // the other two built as paid provisioned services — provisioned only, no
  // guide versions. Prices are owner-set, so these pins lock the decision
  // itself, not a formula.
  const built = [
    ['vaultwarden-gcp', 499900],
    ['vaultwarden-oci', 499900],
    ['uptime-gcp', 349900],
    ['uptime-oci', 349900],
  ];

  it('publishes both services on both clouds at the owner-set price', () => {
    for (const [id, price] of built) {
      const m = MANIFESTS.find((x) => x.id === id);
      assert.ok(m, `${id} is published`);
      assert.strictEqual(m.pricing.one_time, price, `${id} setup price`);
      const machine = m.inputs.find((i) => i.key === 'machine');
      if (machine) {
        assert.strictEqual(machine.option_prices[machine.default], price,
          `${id}: the machine option the customer picks carries the same price`);
      }
      assert.strictEqual(m.auto_approvable, false, 'a paid setup is approved by a human');

      const cart = quote([m], { now: NOW, values: { machine: 'e2-micro' } });
      assert.strictEqual(cart.oneTime, price, `${id} quotes its own price`);
      assert.strictEqual(cart.recurring, 0, `${id}: Care stays opt-in in the default cart`);
    }
  });

  it('reaches the world only through the customer tunnel, health checked from outside', () => {
    for (const [id] of built) {
      const m = MANIFESTS.find((x) => x.id === id);
      assert.strictEqual(m.provision.ingress.mode, 'tunnel', `${id}: no port is opened on the machine`);
      assert.deepStrictEqual(m.provision.ports, [], `${id}: no firewall or security list is touched`);
      const hc = healthCheck(m);
      assert.strictEqual(hc.expect, 200);
      assert.strictEqual(hc.url,
        `https://{${m.provision.ingress.hostname_key}}${m.provision.health_path}`,
        `${id} readiness runs through the public hostname`);
    }
    // Vaultwarden answers /alive as itself; Kuma serves its dashboard at / —
    // either way the tunnel path, not a raw IP, is what fulfil probes.
    assert.strictEqual(healthCheck(MANIFESTS.find((m) => m.id === 'vaultwarden-gcp')).url,
      'https://{hostname}/alive');
    assert.strictEqual(healthCheck(MANIFESTS.find((m) => m.id === 'uptime-gcp')).url,
      'https://{hostname}/');
  });

  it('drops Nextcloud — the free Syncthing guide covers the need', () => {
    assert.ok(!MANIFESTS.some((m) => m.id.startsWith('nextcloud')),
      'owner decided the heaviest build is not worth it (2026-10-14)');
  });
});

describe('handover steps (customer-friendly handover)', () => {
  // A URL with no instructions is a support ticket waiting to happen: every
  // service that builds owes the customer next steps, rendered verbatim in
  // the handover email and the portal — which is why they must be plain
  // sentences (an angle bracket would be eaten as an HTML tag in the email).
  const validate = (handover) => validateManifest({ ...n8n, handover }).errors.join(' ');

  it('refuses a built service that owes the customer nothing', () => {
    assert.match(validate(undefined), /handover: a built service owes the customer next steps/);
    assert.match(validate([]), /handover: a built service owes the customer next steps/);
    assert.match(validate(['']), /handover\[0\]: one sentence/);
    assert.match(validate(['ssh to <the-ip> and you are in']), /angle brackets render as tags/);
    assert.match(validate(['x'.repeat(201)]), /handover\[0\]: one sentence \(200 chars\)/);
  });

  it('ships plain-sentence steps with every service we actually build', () => {
    const builders = MANIFESTS.filter((m) => m.provision);
    assert.ok(builders.length >= 10, 'the provisioned half of the catalogue');
    for (const m of builders) {
      assert.ok(Array.isArray(m.handover) && m.handover.length, `${m.id} tells the customer what to do next`);
      for (const step of m.handover) {
        assert.ok(step.length <= 200 && !/[<>]/.test(step), `${m.id}: short plain sentences`);
      }
    }

    // The promises made when the wishlist was closed: the vault's close-signups
    // command, the monitor's Telegram setup, and n8n keeping its own copy that
    // a bare VM never receives.
    const vw = MANIFESTS.find((m) => m.id === 'vaultwarden-gcp').handover.join(' ');
    assert.match(vw, /sudo cat \/var\/lib\/vaultwarden\/admin_token/, 'the close-signups step names the actual command');
    const up = MANIFESTS.find((m) => m.id === 'uptime-gcp').handover.join(' ');
    assert.match(up, /Telegram/, 'the Telegram alert step exists');
    const n8nSteps = MANIFESTS.find((m) => m.id === 'n8n-selfhosted').handover.join(' ');
    assert.match(n8nSteps, /encryption key/, 'n8n keeps the encryption-key warning that used to be sent to everyone');
    const vmSteps = MANIFESTS.find((m) => m.id === 'vm-gcp').handover.join(' ');
    assert.doesNotMatch(vmSteps, /encryption key/, 'a bare VM never had an encryption key');
  });

  it('leaves guide services without steps — they deliver a document, not a URL', () => {
    for (const m of MANIFESTS.filter((x) => !x.provision)) {
      assert.ok(!m.handover, `${m.id} is a guide: the guide link is the instruction`);
    }
  });
});

describe('guide services', () => {
  // Owner decision 2026-10-14, repriced 2026-10-15: the retired portal's
  // tier-2/tier-3 wishlist comes back as eight guide services at the ₹499
  // setup fee — no VM, no provision block, delivery is a section of
  // pages/serverless-guides.html handed over at fulfil.
  const guideManifest = (over = {}) => ({
    contract: 1,
    id: 'adblock',
    title: 'NextDNS — ad blocking',
    pricing: { currency: 'INR', one_time: 0 },
    inputs: [],
    requires: { providers: ['guide'] },
    auto_approvable: false,
    guide_anchor: 'nextdns',
    ...over,
  });

  it('accepts a guide-only service and insists its anchor is a real slug', () => {
    const ok = validateManifest(guideManifest());
    assert.strictEqual(ok.ok, true, ok.errors.join('; '));

    const noAnchor = guideManifest();
    delete noAnchor.guide_anchor;
    assert.ok(validateManifest(noAnchor).errors.some((e) => /guide_anchor/.test(e)),
      'a guide with no anchor is a link to nowhere');
    assert.ok(validateManifest(guideManifest({ guide_anchor: 'Next DNS!' })).errors.some((e) => /guide_anchor/.test(e)),
      'the anchor must be a slug');
  });

  it('never builds for a guide, in either direction', () => {
    assert.ok(validateManifest(guideManifest({ provision: { provider: 'gcp-vm' } }))
      .errors.some((e) => /guide-only service builds nothing/.test(e)),
      'a guide-only service cannot declare a build');
    assert.ok(validateManifest({ ...n8n, provision: { ...n8n.provision, provider: 'guide' } })
      .errors.some((e) => /guide builds nothing/.test(e)),
      'a build block cannot name the delivery provider');
  });

  it('has no readiness URL to probe', () => {
    assert.strictEqual(healthCheck(MANIFESTS.find((x) => x.id === 'adblock')), null,
      'a document has nothing to become live');
  });

  it('points every published guide at a section that exists, at the setup fee', () => {
    const page = readFileSync(join(ROOT, 'pages/serverless-guides.html'), 'utf8');
    const ids = new Set([...page.matchAll(/id="([^"]+)"/g)].map((x) => x[1]));
    const guides = MANIFESTS.filter((m) => (m.requires.providers || []).includes('guide'));
    assert.strictEqual(guides.length, 8, 'the whole wishlist tier ships as guides');
    for (const m of guides) {
      assert.strictEqual(m.pricing.one_time, 49900,
        `${m.id}: guides cost the ₹499 setup fee (owner, 2026-10-15)`);
      assert.ok(!m.provision, `${m.id}: nothing to build`);
      assert.ok(ids.has(m.guide_anchor), `${m.id}: serverless-guides.html has no section #${m.guide_anchor}`);
    }
  });

  it('demands a payment reference only when the cart costs money', () => {
    const values = { name: 'Asha Rao', email: 'asha@example.com', contactPref: 'auto', consent: true, terms: true };
    const guide = MANIFESTS.find((x) => x.id === 'adblock');
    const vm = MANIFESTS.find((x) => x.id === 'vm-gcp');
    // The rule is per-cart, not per-delivery-mode: no real service is free any
    // more (owner, 2026-10-15), so the free path pins with a ₹0 cart.
    const freeCart = { ...guide, pricing: { ...guide.pricing, one_time: 0 } };

    const free = validateInputs([freeCart], values);
    assert.strictEqual(free.ok, true, `a free cart must not ask for a UTR: ${free.errors.join('; ')}`);
    const paid = validateInputs([guide], values);
    assert.ok(paid.errors.some((e) => /paymentRef/.test(e)), 'the setup fee makes it a cart that costs money');
    const paidVm = validateInputs([vm], values);
    assert.ok(paidVm.errors.some((e) => /paymentRef/.test(e)), 'a cart that costs money still demands one');

    // The rendered form and the server check read the same rule.
    assert.strictEqual(orderForm([freeCart]).find((i) => i.key === 'paymentRef').required, false);
    assert.strictEqual(orderForm([guide]).find((i) => i.key === 'paymentRef').required, true);
    assert.strictEqual(orderForm([vm]).find((i) => i.key === 'paymentRef').required, true);

    // No offer evidence exists for guides, so nothing is auto-released.
    assert.strictEqual(quote([guide], { now: NOW }).autoApprovable, false);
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
    assert.deepStrictEqual(buildFirewallBody(fwManifest().provision), {
      name: 'allow-n8n-selfhosted',
      network: 'global/networks/default',
      direction: 'INGRESS',
      targetTags: ['n8n-selfhosted'],
      allowed: [{ IPProtocol: 'tcp', ports: ['5678'] }],
    });
  });

  it('opens nothing at all for a tunnel service, which dials out', () => {
    // The tunnel mode is the whole point: n8n is not reachable on a port, so the
    // engine must not go creating a rule that says it is.
    assert.ok(!n8n.provision.ports.length, 'manifest must not declare ports it does not open');
    assert.ok(!n8n.provision.ingress || n8n.provision.ingress.mode === 'tunnel');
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
    const env = buildEnv(n8n, VALID);
    assert.match(env, /^WEBHOOK_URL=https:\/\/n8n\.asha\.dev$/m);
    assert.match(env, /^N8N_SOURCECONTROL_REPO=https:\/\/github\.com\/asharao\/backup\.git$/m);
    assert.match(env, /^N8N_SOURCECONTROL_HTTPS_TOKEN=github_pat_/m);
    assert.match(env, /^N8N_ENCRYPTION_KEY=/m);
    assert.match(env, /^TUNNEL_TOKEN=eyJhZG1pbiI6/m);
  });

  it('never writes the service account key to the VM', () => {
    // The key that builds the instance is an engine-side credential: the box is
    // created with it, then it has no reason to hold it.
    assert.ok(!buildEnv(n8n, VALID).includes(VALID.saKey));
  });

  it('refuses a templated env value with no input behind it', () => {
    assert.throws(() => buildEnv(n8n, { ...VALID, hostname: '' }), /no value/);
  });

  it('refuses to inject a secret with no destruction rule', () => {
    const manifest = {
      ...n8n,
      inputs: n8n.inputs.map((i) => (i.key === 'ghToken' ? { ...i, wipe_after: 'never' } : i)),
    };
    assert.throws(() => buildEnv(manifest, VALID), /wipe_after=provision_success/);
  });
});

describe('server-side input validation', () => {
  it('accepts a complete, valid order', () => {
    assert.deepStrictEqual(validateInputs([n8n], VALID), { ok: true, errors: [], warnings: [] });
  });

  it('refuses consent that is not a real boolean', () => {
    const r = validateInputs([n8n], { ...VALID, consent: 'true' });
    assert.ok(r.errors.some((e) => /consent/.test(e)));
  });

  it('warns about a billed region instead of refusing it', () => {
    // Reversed 2026-09-28: this was a hard error. Compliant rather than restrictive —
    // a customer may have a real reason to be in a given region, and their cloud bill
    // is theirs. What we owe them is the warning, so the cost is disclosed up front.
    const r = validateInputs([n8n], { ...VALID, zone: 'europe-west1-a' });
    assert.strictEqual(r.ok, true, 'a paid region must not veto the order');
    assert.ok(r.warnings.some((w) => /europe-west1/.test(w)));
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
