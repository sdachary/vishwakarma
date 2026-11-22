// Pure catalog logic. No fs, no Worker globals — so __tests__/catalog.test.mjs
// exercises the exact code the Worker runs.
//
// The engine executes DATA, never service-repo code. A service is a manifest; the
// engine owns a fixed provider set. So a service can only be composed from
// capabilities the engine already implements, which is what makes separate repos
// safe rather than remote-code-execution-by-config.

import { offerEvidence } from './offers.mjs';

// 'guide' is a delivery provider: it hands over a document (a section of
// pages/serverless-guides.html) instead of creating a resource, so it has no
// provisioning verbs — see providers/guide.mjs.
export const IMPLEMENTED_PROVIDERS = ['gcp-vm', 'oci-vm', 'script', 'guide'];
export const INPUT_TYPES = [
  'text', 'textarea', 'email', 'number', 'select', 'radio', 'checkbox', 'secret', 'consent',
];

// Order-level inputs live here, once, so a field shared by several services is
// collected exactly once and a service cannot weaken it.
export const ORDER_INPUTS = [
  { key: 'name', type: 'text', label: 'Your name', group: 'You', required: true,
    example: 'Asha Rao' },
  { key: 'email', type: 'email', label: 'Email', group: 'You', required: true,
    example: 'asha@example.com',
    pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' },
  { key: 'paymentRef', type: 'text', label: 'UPI / bank reference', group: 'Payment',
    hint: 'UTR or transaction id, so we can match your payment.',
    example: 'UTR123456789', required: true, pattern: '^[\\s\\S]{4,80}$' },
  { key: 'contactPref', type: 'select', label: 'Contact preference', group: 'You',
    options: ['auto', 'call'], required: true, default: 'auto' },
  { key: 'notes', type: 'textarea', label: 'Notes', group: 'You', required: false,
    example: 'Need SSH access from my laptop and a backup repository.' },
  // DPDP: the order record itself must carry proof consent was given, so this is
  // enforced server-side. A client-side checkbox we trust would be theatre.
  // The wording also carries the provider-cost disclosure. We do not collect Google's
  // charges — they land on the customer's own card — so this tick, stored on the order,
  // is the record that they were told before they paid. That is what makes it a
  // disclosure rather than a courtesy.
  { key: 'consent', type: 'consent', label: 'Privacy consent', group: 'Payment', required: true },
  // Terms acceptance is a second, separate tick — not folded into privacy.
  // Privacy says what happens to their data; terms says what happens to their
  // money. One checkbox cannot prove agreement to two different things.
  { key: 'terms', type: 'consent', label: 'Terms acceptance', group: 'Payment', required: true },
];

const ZONE = /^([a-z]+-[a-z]+\d+)-[a-z]$/;

const isInt = (v) => Number.isInteger(v);

// The engine's enforced subset of service-manifest.schema.json. The schema is the
// published contract for service authors (and what their own CI should check);
// this is what the runtime actually guarantees.
//
// `opts.offers` is the vendored provider-offer registry. Pass it and the engine
// also checks that a service declaring an offer can actually point at one that is
// still verified — so a typo or a dead free tier fails the build instead of
// waiting for a zero-price order to skip a human on a false claim.
export function validateManifest(m, opts = {}) {
  const e = [];
  if (!m || typeof m !== 'object') return { ok: false, errors: ['manifest: not an object'] };

  for (const k of ['id', 'contract', 'title', 'pricing', 'inputs', 'requires']) {
    if (m[k] === undefined) e.push(`${k}: missing`);
  }
  if (e.length) return { ok: false, errors: e };

  if (!/^[a-z][a-z0-9-]{2,39}$/.test(m.id)) e.push('id: must be a lowercase slug');
  if (m.contract !== 1) e.push(`contract: engine implements 1, got ${m.contract}`);
  if (m.product !== undefined) {
    if (!/^[a-z][a-z0-9-]{2,39}$/.test(m.product.id || '')) e.push('product.id: must be a lowercase slug');
    if (!m.product.title || !m.product.blurb) e.push('product: title and blurb are required when product is set');
    if (!m.variant_label) e.push('product: variant_label is required — the variant card needs a short cloud name');
  }

  const p = m.pricing;
  if (p.currency !== 'INR') e.push('pricing.currency: must be INR');
  if (!isInt(p.one_time) || p.one_time < 0) e.push('pricing.one_time: integer paise, >= 0');
  if (p.recurring !== undefined && (!isInt(p.recurring) || p.recurring < 0)) {
    e.push('pricing.recurring: integer paise, >= 0');
  }
  if (p.recurring && !p.recurring_cadence) e.push('pricing.recurring_cadence: required when recurring');
  if (p.promo && !/^\d{4}-\d{2}-\d{2}$/.test(p.promo.expires_at || '')) {
    e.push('pricing.promo.expires_at: YYYY-MM-DD, so an expired promo reverts to list price');
  }

  const seen = new Set();
  for (const i of m.inputs || []) {
    if (!i.key || !i.type || !i.label) { e.push('inputs[]: key, type and label are required'); continue; }
    if (!INPUT_TYPES.includes(i.type)) e.push(`inputs.${i.key}.type: ${i.type} not supported`);
    if (seen.has(i.key)) e.push(`inputs.${i.key}: declared twice in one manifest`);
    seen.add(i.key);
    if ((i.type === 'select' || i.type === 'radio') && !(i.options || []).length) {
      e.push(`inputs.${i.key}: ${i.type} needs options`);
    }
    if (i.type === 'checkbox' && (i.options || []).length) {
      e.push(`inputs.${i.key}: checkbox is a single true/false choice and takes no options`);
    }
    // A price or a note keyed to an option the customer cannot pick is dead config that
    // reads as "we priced this" in review, so it is a build error, not a warning.
    for (const field of ['option_prices', 'option_notes']) {
      if (!i[field]) continue;
      for (const k of Object.keys(i[field])) {
        if (!i.options.includes(k)) e.push(`inputs.${i.key}.${field}: "${k}" is not one of this input's options`);
      }
    }
    for (const k of Object.keys(i.option_details || {})) {
      if (!i.options.includes(k)) e.push(`inputs.${i.key}.option_details: "${k}" is not one of this input's options`);
      for (const field of ['benefit', 'tradeoff']) {
        const value = i.option_details[k]?.[field];
        if (value !== undefined && (typeof value !== 'string' || !value.trim())) {
          e.push(`inputs.${i.key}.option_details.${k}.${field}: use a short sentence or omit it`);
        }
      }
    }
    // A guide anchor that matches no section is a link to nowhere — the one
    // thing worse than no help. The order page trusts this anchor blindly.
    if (i.guide !== undefined && !/^[a-z0-9-]+$/.test(i.guide)) {
      e.push(`inputs.${i.key}.guide: anchor slug (lowercase, digits, hyphens), matching a section in pages/guide.html`);
    }
    // An example becomes an input placeholder, so it has to be one short value on
    // a field that can actually show one — never a hint masquerading as a sample.
    if (i.example !== undefined) {
      if (!['text', 'textarea', 'email'].includes(i.type)) e.push(`inputs.${i.key}.example: only plain text fields can show an example`);
      else if (typeof i.example !== 'string' || !i.example.trim() || i.example.length > 120) {
        e.push(`inputs.${i.key}.example: one short example value (120 chars), or omit it`);
      }
    }
    for (const [n, step] of (i.steps || []).entries()) {
      if (typeof step !== 'string' || !step.trim()) e.push(`inputs.${i.key}.steps[${n}]: one sentence, or omit it`);
      else if (step.length > 200) e.push(`inputs.${i.key}.steps[${n}]: one sentence (200 chars) — the walkthrough lives in the guide`);
    }
    if (i.command !== undefined && (typeof i.command.run !== 'string' || !i.command.run.trim())) {
      e.push(`inputs.${i.key}.command.run: the exact runnable command, so the copy button copies something real`);
    }
    if (i.pattern) {
      try { new RegExp(i.pattern); } catch { e.push(`inputs.${i.key}.pattern: invalid regex`); }
    }
    // A secret with no destruction rule would sit in the order record forever.
    if (i.type === 'secret' && !i.wipe_after) {
      e.push(`inputs.${i.key}: secret needs wipe_after (provision_success | never)`);
    }
  }

  const r = m.requires || {};
  if (!(r.providers || []).length) e.push('requires.providers: at least one');
  for (const p of r.providers || []) {
    if (!IMPLEMENTED_PROVIDERS.includes(p)) {
      e.push(`requires.providers: ${p} is not implemented by the engine`);
    }
  }
  if (r.allowed_regions && !r.allowed_regions.length) e.push('requires.allowed_regions: empty');
  if (r.allowed_regions && r.allowed_regions.some((x) => !/^[a-z]{2}-[a-z-]+\d+$/.test(x))) {
    e.push('requires.allowed_regions: e.g. us-central1 or ap-hyderabad-1 (region, not zone)');
  }

  // The dangerous flag cannot be set without the evidence flag. This is the
  // structural form of "total == 0 is a billing fact, not a provisioning pass".
  if (m.auto_approvable && r.free_tier_only !== true) {
    e.push('auto_approvable: requires requires.free_tier_only — zero price must be backed by zero provider cost');
  }
  // free_tier_only is the author's own assertion, so it can rot in place. The
  // offer name is the one thing that can go stale and be caught, so a service that
  // skips humans has to say which registry offer is the evidence.
  if (m.auto_approvable && !r.offer) {
    e.push('auto_approvable: requires requires.offer — name the provider offer that backs the zero cost');
  }
  if (r.offer && opts.offers) {
    const ev = offerEvidence(opts.offers, r.offer, opts.now ?? Date.now());
    if (!ev.ok) e.push(`requires.offer: ${r.offer} — ${ev.reason}`);
  }

  // A guide service delivers a document, not a machine. It must point at a
  // section that exists (a link to nowhere is the one thing worse than no help,
  // and the order page/email trusts this anchor blindly), and a guide-only
  // service must not declare provision — fulfil runs provision blocks, so one
  // here would try to build a document.
  const providers = r.providers || [];
  if (providers.includes('guide') && !/^[a-z0-9-]+$/.test(m.guide_anchor || '')) {
    e.push('guide_anchor: required slug for a guide service (lowercase, digits, hyphens) — a section id in pages/serverless-guides.html');
  }
  if (providers.length === 1 && providers[0] === 'guide' && m.provision) {
    e.push('provision: a guide-only service builds nothing — remove it; fulfil would try to run this build');
  }

  // What the customer does with the thing they just bought. A URL with no
  // instructions is a support ticket waiting to happen, so a service that
  // builds owes next steps — and they are rendered verbatim in the handover
  // email and the portal, which is why they must be plain sentences: an
  // angle bracket would be eaten as an HTML tag in the email and hand the
  // customer a blank step.
  if (m.provision && (!Array.isArray(m.handover) || !m.handover.length)) {
    e.push('handover: a built service owes the customer next steps — what to do with the URL you just delivered');
  }
  for (const [n, step] of (Array.isArray(m.handover) ? m.handover.entries() : [])) {
    if (typeof step !== 'string' || !step.trim()) e.push(`handover[${n}]: one sentence, or omit handover entirely`);
    else if (step.length > 200) e.push(`handover[${n}]: one sentence (200 chars) — the full walkthrough lives in the guide`);
    else if (/[<>]/.test(step)) e.push(`handover[${n}]: plain text only — angle brackets render as tags in the handover email`);
  }

  if (providers.some((p) => p.endsWith('-vm'))) validateProvision(m, e);

  return { ok: e.length === 0, errors: e };
}

// A VM service must say how to build the VM, in data. The provider stays generic
// so one implementation serves every service instead of gaining a service branch.
function validateProvision(m, e) {
  const p = m.provision;
  const keys = new Set((m.inputs || []).map((i) => i.key));
  const byKey = new Map((m.inputs || []).map((i) => [i.key, i]));
  if (!p) { e.push('provision: a -vm service must declare how to build the resource'); return; }
  if (!IMPLEMENTED_PROVIDERS.includes(p.provider)) {
    e.push(`provision.provider: ${p.provider} is not implemented`);
  }
  // `guide` is implemented — as a delivery of documents. A build block pointing
  // at it would pass the check above and fail at fulfil with a missing verb.
  if (p.provider === 'guide') {
    e.push('provision.provider: guide builds nothing — a guide service must not declare provision');
  }
  for (const field of ['machine_type', 'image']) {
    if (!p[field]) e.push(`provision.${field}: required`);
  }
  for (const [field, label] of [['zone_key', 'zone'], ['ssh_key', 'SSH public key']]) {
    if (!p[field]) e.push(`provision.${field}: required`);
    else if (!keys.has(p[field])) e.push(`provision.${field}: "${p[field]}" is not a declared input`);
  }
  if (p.machine_type_key) {
    // The pick has to be a closed set the engine can price. An option_prices map is
    // what turns "bigger than free tier" from a refused request into a priced one, so a
    // customer-driven machine type with no price behind it would silently fall back to
    // the base fee — the exact underpay this exists to prevent.
    if (!keys.has(p.machine_type_key)) e.push(`provision.machine_type_key: "${p.machine_type_key}" is not a declared input`);
    else {
      const i = byKey.get(p.machine_type_key);
      if (i.type !== 'select' && i.type !== 'radio') e.push(`provision.machine_type_key: "${p.machine_type_key}" must be type=select or type=radio`);
      else {
        // EVERY option needs a price, not just one. A partial table leaves the
        // unpriced options silently falling back to the base fee, which is the
        // underpay this is all meant to prevent.
        const missing = (i.options || []).filter((o) => i.option_prices?.[o] == null);
        if (missing.length) {
          e.push(`provision.machine_type_key: "${p.machine_type_key}" needs an option_prices entry for every option — unpriced (${missing.join(', ')}) would build for the base fee`);
        }
      }
    }
    // OCI shapes need their own bounds: an A1.Flex without ocpus/memory is an
    // API rejection at fulfil time, and one above the free ceilings is provider
    // billing the option notes must disclose. Validate the ceilings here so a
    // too-big box fails the build, not the customer's install.
    if (p.provider === 'oci-vm' && p.shape_config !== undefined) {
      const sc = p.shape_config;
      if (!Number.isInteger(sc?.ocpus) || sc.ocpus < 1 || sc.ocpus > 2) {
        e.push('provision.shape_config.ocpus: integer 1–2 (the Always Free ceiling)');
      }
      if (!Number.isInteger(sc?.memory_gbs) || sc.memory_gbs < 1 || sc.memory_gbs > 12) {
        e.push('provision.shape_config.memory_gbs: integer 1–12 (the Always Free ceiling)');
      }
    }
  }
  // OCI addressing: compartment + subnet come from declared inputs, named here.
  // The subnet is customer-provided on purpose — its security lists stay theirs
  // to own, and the engine never touches networking it was not asked to manage.
  if (p.provider === 'oci-vm') {
    for (const [field, label] of [['scope_key', 'compartment'], ['subnet_key', 'subnet']]) {
      if (field === 'scope_key' && !p[field]) continue; // defaults to the `project` input
      if (!p[field]) e.push(`provision.${field}: required for oci-vm (the customer's ${label})`);
      else if (!keys.has(p[field])) e.push(`provision.${field}: "${p[field]}" is not a declared input`);
    }
    if (p.image !== undefined && typeof p.image !== 'string' && (typeof p.image !== 'object' || !p.image.os)) {
      e.push('provision.image: an image OCID or {os, version} to resolve at fulfil time — pinned OCIDs rot per region');
    }
  }

  // A tunnel service dials out, so it creates no ingress rule at all and the port
  // list is legitimately empty. Everything firewall-shaped is then meaningless —
  // including the http_port/ports agreement, which exists only to stop the health
  // check being pointed at a port the rule never opened.
  const tunnel = p.ingress?.mode === 'tunnel';
  if (!tunnel) {
    if (!(p.network_tags || []).length) e.push('provision.network_tags: the firewall rule targets these');
    if (!(p.ports || []).length) e.push('provision.ports: the firewall rule opens these');
    if (p.http_port && !(p.ports || []).includes(p.http_port)) {
      e.push('provision.http_port: must be one of provision.ports, or the health check is firewalled off');
    }
  } else {
    for (const [field, want] of [['token_input', 'secret'], ['hostname_key', 'text']]) {
      const key = p.ingress[field];
      if (!key || !byKey.has(key)) e.push(`provision.ingress.${field}: must name a declared input`);
      else if (byKey.get(key).type !== want) e.push(`provision.ingress.${field}: "${key}" must be type=${want}`);
      else if (want === 'secret' && byKey.get(key).wipe_after !== 'provision_success') {
        e.push(`provision.ingress.${field}: the tunnel token lands on a disk, so it needs wipe_after=provision_success`);
      }
    }
  }
  if (!p.health_path) e.push('provision.health_path: the readiness gate, e.g. /healthz');

  for (const [name, value] of Object.entries(p.env || {})) {
    for (const ref of value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
      if (!keys.has(ref[1])) e.push(`provision.env.${name}: references undeclared input "${ref[1]}"`);
    }
  }

  for (const key of Object.keys(p.secret_env || {})) {
    const input = byKey.get(key);
    if (!input) e.push(`provision.secret_env.${key}: not a declared input`);
    else if (input.type !== 'secret') e.push(`provision.secret_env.${key}: must be type=secret`);
    else if (input.wipe_after !== 'provision_success') {
      e.push(`provision.secret_env.${key}: must be wipe_after=provision_success — a secret baked into a disk that outlives the order record needs a destruction rule`);
    }
  }
}

/**
 * The readiness check the engine runs after provisioning, derived from the
 * manifest so the port is stated once rather than in both provision and verify.
 *
 * For a tunnel service there is no VM IP to dial: the route in is the customer's
 * own hostname, which is also the only way the Worker can ever see the service.
 */
export function healthCheck(manifest) {
  const p = manifest.provision;
  // Nothing was built, so there is nothing to probe: a guide order hands over a
  // document, and null is how fulfil knows to skip readiness for it.
  if (!p) return null;
  const url = p.ingress?.mode === 'tunnel'
    ? `https://{${p.ingress.hostname_key}}${p.health_path}`
    : `http://{host}:${p.http_port}${p.health_path}`;
  return { type: 'http', url, expect: 200 };
}

// Promo is honoured only while unexpired. Past the date the line reverts to list
// price, which pushes the order to manual approval rather than silently free.
function effectiveOneTime(m, now) {
  const promo = m.pricing.promo;
  if (!promo) return m.pricing.one_time;
  const expires = Date.parse(`${promo.expires_at}T23:59:59Z`);
  return Number.isNaN(expires) || now <= expires ? promo.one_time : m.pricing.one_time;
}

/**
 * The one-time fee for a service, given what the customer actually picked.
 *
 * Q1-C pending pricing, kept here until the owner discussion concludes:
 * e2-small 1699800, e2-medium 1999800. These options stay out of the live
 * manifest until their prices are final; re-add them to service.json options,
 * option_prices and option_notes together, never one table without the others.
 *
 * A select input carrying `option_prices` replaces the base price for the service, so
 * "the catalogue shows the price the customer demands" is one lookup. It reads the
 * manifest's own table keyed by the validated value — never a number off the request —
 * so the price a customer is quoted and the option they are held to cannot drift apart.
 * An unrecognised value falls back to the base price, which is why validateInputs has
 * to run first and reject anything outside `options`.
 */
function getSvc(key, m, values = {}) {
  const v = values || {};
  if (m?.id && v[m.id] && typeof v[m.id] === 'object' && v[m.id][key] != null) return v[m.id][key];
  if (v[key] != null && typeof v[key] !== 'object') return v[key];
  // also check if any namespaced service has it
  for (const k of Object.keys(v)) {
    if (k === key) continue;
    if (m && k !== m.id) continue;
    const ns = v[k];
    if (ns && typeof ns === 'object' && ns[key] != null) return ns[key];
  }
  if (!m) {
    for (const k of Object.keys(v)) {
      const ns = v[k];
      if (ns && typeof ns === 'object' && ns[key] != null) return ns[key];
    }
  }
  return undefined;
}

function strSvc(key, m, values = {}) {
  const vv = getSvc(key, m, values);
  return typeof vv === 'string' ? vv.trim() : '';
}

function selectedOneTime(m, values, now) {
  const base = effectiveOneTime(m, now);
  const pick = (m.inputs || []).find((i) => i.option_prices && getSvc(i.key, m, values) != null);
  if (!pick) return base;
  const chosen = getSvc(pick.key, m, values);
  const priced = pick.option_prices?.[chosen];
  // A value outside the table means validateInputs has not run yet, or the customer
  // is asking for a price we never published. Charge list rather than guess.
  return typeof priced === 'number' ? priced : base;
}

/**
 * Machine candidates for one variant: every priced option, or the fixed box.
 * `free` mirrors the validateInputs warning — anything but the manifest's own
 * machine_type is provider-billed — so proposal and disclosure can never disagree.
 */
function machineOptions(m, now) {
  const key = m.provision?.machine_type_key;
  const input = (m.inputs || []).find((i) => i.key === key);
  if (key && input?.options?.length) {
    return input.options.map((o) => ({
      machine: o,
      fee: typeof input.option_prices?.[o] === 'number' ? input.option_prices[o] : effectiveOneTime(m, now),
      free: o === m.provision.machine_type,
    }));
  }
  return [{ machine: m.provision?.machine_type || null, fee: effectiveOneTime(m, now), free: true }];
}

function regionStatus(m, region) {
  if (!region) {
    return { status: 'unknown', note: 'No region pinned — pick one at order time; outside the free list it bills to your card.' };
  }
  const allowed = m.requires.allowed_regions || [];
  if (!allowed.length) {
    return { status: 'unknown', note: 'No free-tier region list published for this service.' };
  }
  return allowed.includes(region)
    ? { status: 'free', note: `${region} is inside the free tier — the provider bills nothing.` }
    : { status: 'billed', note: `${region} is outside the free-tier regions (${allowed.join(', ')}) — the provider bills it to your own card.` };
}

/**
 * Propose placements for a set of requirements: product → services →
 * requirements → the concrete resources a customer can choose.
 *
 * Each requirement names a product (or a single service id) and may pin
 * machine, region, or provider. The engine answers with up to three ranked
 * placements: the defaults, the cheapest all-free one (multi-cloud when the
 * catalogue allows it — n8n on GCP *and* Oracle free tiers is exactly how a
 * customer pays us while paying the providers nothing), and the cheapest
 * overall. Every line carries the Vaya fee and the provider-billed split, so
 * the page shows both without inventing either number.
 *
 * Pure and bounded: at most 8 requirements, prices read from the manifests
 * like quote() does, regions stay at region granularity (zones are an
 * order-time detail). An unresolvable requirement is an error, not a guess —
 * a half-answer the UI cannot render honestly.
 */
export function propose(manifests, opts = {}) {
  const { requirements = [], now = Date.now() } = opts;
  const errors = [];
  if (!requirements.length) errors.push('requirements: name at least one product');
  if (requirements.length > 8) errors.push('requirements: at most 8 products per proposal');
  if (errors.length) return { placements: [], errors };

  const groups = new Map();
  for (const m of manifests) {
    const pid = m.product?.id || m.id;
    if (!groups.has(pid)) groups.set(pid, []);
    groups.get(pid).push(m);
  }

  const makeLine = (m, mo, region) => {
    const st = regionStatus(m, region);
    // Both halves bill independently: a paid box in a free region still bills,
    // and so does a free box outside its regions. Either one flips the line.
    const status = mo.free ? st.status : 'billed';
    const note = mo.free ? st.note
      : `"${mo.machine}" is a paid machine type — the provider bills it to your own card, separately from our fee.`;
    return {
      product: m.product?.id || m.id,
      service: m.id,
      variantLabel: m.variant_label || m.title,
      provider: m.provision?.provider || null,
      machine: mo.machine,
      region,
      vayaFee: mo.fee,
      currency: m.pricing.currency,
      providerStatus: status,
      providerNote: note,
      freeTierRegions: m.requires.allowed_regions || [],
    };
  };

  // One requirement → the candidate lines that can satisfy it.
  const candidatesFor = (req) => {
    const group = groups.get(req.product) ||
      (manifests.find((m) => m.id === req.product) ? [manifests.find((m) => m.id === req.product)] : null);
    if (!group) return { error: `requirements: unknown product "${req.product}"` };
    const variants = req.provider ? group.filter((m) => m.provision?.provider === req.provider) : group;
    if (!variants.length) return { error: `requirements: product "${req.product}" has no ${req.provider} variant` };

    const lines = [];
    for (const m of variants) {
      const machines = machineOptions(m, now).filter((o) => !req.machine || o.machine === req.machine);
      if (req.machine && !machines.length) continue;
      for (const mo of machines) {
        const regions = req.region ? [req.region] : [...(m.requires.allowed_regions || [])];
        if (!regions.length) {
          lines.push(makeLine(m, mo, null));
          continue;
        }
        for (const region of regions) lines.push(makeLine(m, mo, region));
      }
    }
    if (!lines.length) return { error: `requirements: nothing in "${req.product}" satisfies the pins` };
    return { lines };
  };

  const resolved = [];
  for (const req of requirements) {
    if (!req || typeof req.product !== 'string') {
      errors.push('requirements: each entry names a product');
      continue;
    }
    const r = candidatesFor(req);
    if (r.error) errors.push(r.error);
    else resolved.push({ req, lines: r.lines });
  }
  if (errors.length) return { placements: [], errors };

  const rankLines = (lines) => [...lines].sort((a, b) =>
    (a.providerStatus === 'free' ? 0 : 1) - (b.providerStatus === 'free' ? 0 : 1) ||
    a.vayaFee - b.vayaFee);

  const build = (id, title, lines, note) => ({
    id,
    title,
    lines,
    vayaOneTime: lines.reduce((s, l) => s + l.vayaFee, 0),
    currency: lines[0]?.currency || 'INR',
    providerBilled: lines.some((l) => l.providerStatus !== 'free'),
    note,
  });

  const defaults = resolved.map(({ lines }) => {
    const firstService = manifests.find((x) => x.id === lines[0].service);
    const defMachine = firstService.provision?.machine_type;
    return rankLines(lines.filter((l) => l.machine === defMachine))[0] || rankLines(lines)[0];
  });
  const placements = [build(
    'defaults', 'As specified',
    defaults,
    'Each product on its default variant, machine, and a free-tier region.',
  )];

  const freeLines = resolved.map(({ lines }) => rankLines(lines.filter((l) => l.providerStatus === 'free'))[0]);
  if (freeLines.every(Boolean)) {
    placements.push(build(
      'free', 'Cheapest all-free',
      freeLines,
      'Every service on a free-tier machine in a free-tier region — providers bill nothing. Multi-cloud when the catalogue allows it.',
    ));
  }

  const cheapest = resolved.map(({ lines }) => rankLines(lines)[0]);
  const key = (lines) => lines.map((l) => `${l.service}|${l.machine}|${l.region}`).join(';');
  if (!placements.some((p) => key(p.lines) === key(cheapest))) {
    placements.push(build(
      'cheapest', 'Cheapest overall',
      cheapest,
      'Lowest Vaya fee regardless of provider billing — check the per-line split.',
    ));
  }

  return { placements, errors: [] };
}

function mergeInputs(manifests) {
  const byKey = new Map();
  const put = (input) => {
    const prev = byKey.get(input.key);
    if (!prev) { byKey.set(input.key, { ...input }); return null; }
    if (prev.type !== input.type) return `inputs.${input.key}: type conflict between services`;
    return null;
  };
  const errors = [];
  for (const i of ORDER_INPUTS) put(i);
  for (const m of manifests) for (const i of m.inputs || []) {
    const err = put(i);
    if (err) errors.push(err);
    else if (byKey.get(i.key)) {
      // required is the OR of every service that needs the field
      byKey.get(i.key).required = byKey.get(i.key).required || !!i.required;
    }
  }
  return { inputs: [...byKey.values()], errors };
}

/**
 * A payment reference can only match a payment. A free cart demanding a UTR
 * would be proof of money that never moved — so paymentRef is required exactly
 * when the cart costs something (every service today does: the guides carry
 * the ₹499 setup fee since 2026-10-15), and the rendered form and
 * validateInputs both read this rule.
 */
function paymentRefRequired(inputs, oneTime) {
  if (oneTime > 0) return inputs;
  return inputs.map((i) => (i.key === 'paymentRef' ? { ...i, required: false } : i));
}

/**
 * The form a customer actually fills in for these services: ORDER_INPUTS merged
 * with every service's own inputs.
 *
 * Exported so the order page renders from the same list validateInputs enforces.
 * A page that hardcoded its own field list is a page that silently drifts — a new
 * required input appears server-side and the customer only finds out at submit.
 */
export function orderForm(manifests) {
  return paymentRefRequired(mergeInputs(manifests).inputs, quote(manifests, {}).oneTime);
}

/**
 * Build a cart. The caller supplies manifests that have already passed
 * validateManifest — never a client-supplied price.
 */
export function quote(manifests, opts = {}) {
  const { contactPref = 'auto', recurring = {}, values = {}, now = Date.now(), offers = [] } = opts;

  const lines = manifests.map((m) => {
    const takeRecurring = recurring[m.id] ?? !(m.pricing.recurring_optional !== false);
    return {
      id: m.id,
      title: m.title,
      oneTime: selectedOneTime(m, values, now),
      recurring: takeRecurring ? (m.pricing.recurring || 0) : 0,
      recurringCadence: m.pricing.recurring_cadence || null,
      promo: m.pricing.promo ? m.pricing.promo.one_time === effectiveOneTime(m, now) : false,
      providers: m.requires.providers,
    };
  });

  const oneTime = lines.reduce((s, l) => s + l.oneTime, 0);
  const recurringTotal = lines.reduce((s, l) => s + l.recurring, 0);
  const { inputs, errors } = mergeInputs(manifests);
  const providers = [...new Set(manifests.flatMap((m) => m.requires.providers))];

  // Auto-approval needs ALL of: a zero one-time total, every line opted in, every
  // line provably free at the provider, and no request for a human conversation.
  // The provider claim is re-checked HERE, not only at build time, because an offer
  // can go stale between deploys. No offers passed means no evidence, so the answer
  // is no — a caller that has not wired the registry yet gets manual approval.
  const autoApprovable =
    oneTime === 0 &&
    lines.length > 0 &&
    contactPref !== 'call' &&
    manifests.every((m) => m.auto_approvable && m.requires.free_tier_only === true &&
      !!m.requires.offer && offerEvidence(offers, m.requires.offer, now).ok);

  return { lines, oneTime, recurring: recurringTotal, inputs, providers, autoApprovable, errors };
}

/**
 * Bind an order to the terms it was quoted under.
 *
 * Prices and limits change — a service that was free becomes paid, a free-tier
 * quota is tightened. If the engine re-reads the registry at approve time, the
 * customer is charged a price they never saw. So the quote is snapshotted onto the
 * order and nothing is ever re-priced silently.
 *
 * Deliberately records input KEYS, never values: the snapshot is retained after
 * provisioning long after every secret has been wiped.
 */
export function termsSnapshot(manifests, opts = {}) {
  const cart = quote(manifests, opts);
  return Object.freeze({
    contract: 1,
    quoted_at: new Date(opts.now ?? Date.now()).toISOString(),
    lines: Object.freeze(cart.lines.map((l) => Object.freeze({ ...l }))),
    one_time_total: cart.oneTime,
    recurring_total: cart.recurring,
    auto_approvable: cart.autoApprovable,
    inputs: Object.freeze(
      cart.inputs.map((i) => Object.freeze({ key: i.key, type: i.type, required: !!i.required })),
    ),
  });
}

/**
 * Compare a stored quote against the registry as it stands now.
 *
 * `requote` is the only safe answer to a price change. Honouring the old price
 * forever is a liability; silently charging the new one is a bait-and-switch.
 * The customer re-confirms, and the new terms are snapshotted in turn.
 */
export function reconcile(snapshot, manifests, opts = {}) {
  const cart = quote(manifests, opts);
  const drift = [];
  if (cart.oneTime !== snapshot.one_time_total) {
    drift.push({ kind: 'one_time', quoted: snapshot.one_time_total, current: cart.oneTime });
  }
  if (cart.recurring !== snapshot.recurring_total) {
    drift.push({ kind: 'recurring', quoted: snapshot.recurring_total, current: cart.recurring });
  }
  return { drift, action: drift.length ? 'requote' : 'proceed' };
}

/**
 * Server-side input validation, driven entirely by the manifest.
 *
 * Also returns `warnings`: costs the customer will bear at the provider rather than
 * through us. These do NOT block the order. The owner decision (2026-09-28) is that we
 * comply with a requirement that exceeds free resources instead of refusing it — our
 * job is the setup, the platform's own cloud is theirs. What we owe them is the warning,
 * so the cost is disclosed before they pay rather than discovered on the invoice.
 */
export function validateInputs(manifests, values = {}) {
  const { inputs } = mergeInputs(manifests);
  const errors = [];
  const warnings = [];
  const str = (k) => (typeof values[k] === 'string' ? values[k].trim() : '');

  // Required-ness is per-cart, not per-field: paymentRef stops being required
  // when the cart costs nothing, on the same rule orderForm renders from — so
  // the form the customer saw and the check the server runs can never disagree.
  // Everything else keeps its manifest flag.
  const needs = new Map(
    paymentRefRequired(inputs, quote(manifests, { values }).oneTime).map((i) => [i.key, i.required]),
  );

  for (const i of inputs) {
    const required = needs.get(i.key);
    if (i.type === 'consent') {
      const c = getSvc(i.key, null, values);
      if (required && c !== true) errors.push(`${i.key}: please accept ${i.label.toLowerCase()}`);
      continue;
    }
    if (i.type === 'checkbox') {
      const checked = getSvc(i.key, null, values);
      if (checked === undefined || checked === null) {
        if (required) errors.push(`${i.key}: ${i.hint || 'required'}`);
        continue;
      }
      if (typeof checked !== 'boolean') errors.push(`${i.key}: must be true or false`);
      continue;
    }
    const decl = manifests.find((m) => (m.inputs || []).some((x) => x.key === i.key));
    const v = decl ? strSvc(i.key, decl, values) : strSvc(i.key, null, values);
    if (!v) {
      if (required) errors.push(`${i.key}: ${i.hint || 'required'}`);
      continue;
    }
    if (i.pattern && !new RegExp(i.pattern).test(v)) errors.push(`${i.key}: ${i.hint || 'invalid format'}`);
    if ((i.type === 'select' || i.type === 'radio') && (i.options || []).length && !i.options.includes(v)) {
      errors.push(`${i.key}: must be one of ${i.options.join(', ')}`);
    }
  }

  // Cost disclosure, not a veto. A region outside the free-tier list means Google
  // bills the customer's own card — that is their money and their call, and refusing
  // would also refuse a legitimate reason to be in a particular region (data
  // residency, proximity to their users). So it warns and the order proceeds.
  for (const m of manifests) {
    const allowed = m.requires.allowed_regions;
    if (!allowed || !allowed.length) continue;
    for (const key of Object.keys(values || {})) {
      const raw = getSvc(key, m, values);
      if (typeof raw !== 'string') continue;
      const match = raw.trim().match(ZONE);
      if (match && !allowed.includes(match[1])) {
        warnings.push(`${key}: ${match[1]} is outside the free-tier regions (${allowed.join(', ')}) — Google will bill this to your own card`);
      }
    }
  }

  // A machine type outside the free tier is the same situation on the compute side.
  // The manifest's own machine_type is the one priced as free-tier, so any other
  // pick is a bigger box that Google bills to the customer's card.
  for (const m of manifests) {
    const key = m.provision?.machine_type_key;
    if (!key) continue;
    const pick = strSvc(key, m, values);
    if (pick && pick !== m.provision.machine_type) {
      warnings.push(`${key}: "${pick}" is a paid machine type — Google bills it to your own card, separately from our fee`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}
