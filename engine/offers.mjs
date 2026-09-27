// Provider-offer evidence for the free_tier_only claim.
//
// `free_tier_only: true` asserted in a manifest rots silently: free tiers end,
// quotas tighten, and the manifest keeps passing, so a zero-price order keeps
// auto-approving against a provider cost that no longer exists. So the claim is
// only allowed to skip a human while a NAMED offer is still verified and recent.
// An offer that goes stale surfaces as an error and the service falls back to
// manual approval — the safe direction, because the failure mode is a person
// looking at an order, not a customer being billed.
//
// Vendored from the baldie registry (../baldie/data/free-tier.json) by
// scripts/sync-offers.mjs into engine/offers.generated.mjs, which the Worker
// imports because Workers have no fs.
//
// Pure: no fs, no clock unless asked. __tests__/offers.test.mjs runs this exact
// code, the way __tests__/catalog.test.mjs runs the exact code the Worker runs.

export const OFFER_MAX_AGE_DAYS = 21; // weekly refresh + two weeks of slack

const DAY_MS = 86400000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REQUIRED = ['name', 'url', 'category', 'free_offer', 'status'];
const STATUSES = ['live', 'flagged'];

/**
 * Validate a parsed registry snapshot. Returns the usable offers plus every
 * reason the snapshot is not trustworthy, so a caller can fail closed and a
 * human can see the list rather than one generic error.
 */
export function loadOffers(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, offers: [], errors: ['offers: not an object'] };
  }
  if (!Array.isArray(snapshot.services)) {
    return { ok: false, offers: [], errors: ['offers.services: missing or not an array'] };
  }

  const offers = [];
  const seen = new Set();
  for (const s of snapshot.services) {
    if (!s || typeof s !== 'object') { errors.push('offers.services[]: not an object'); continue; }
    const name = typeof s.name === 'string' ? s.name : '?';
    for (const f of REQUIRED) {
      if (typeof s[f] !== 'string' || !s[f].trim()) errors.push(`offer ${name}: ${f} missing`);
    }
    if (!STATUSES.includes(s.status)) {
      errors.push(`offer ${name}: status "${s.status}" is not live or flagged`);
    }
    // A malformed date is worse than an absent one: it would silently parse to
    // something. Absent is handled as "never verified", which blocks.
    if (s.last_verified !== undefined && !DATE.test(s.last_verified)) {
      errors.push(`offer ${name}: last_verified must be YYYY-MM-DD, got "${s.last_verified}"`);
    }
    if (seen.has(name)) errors.push(`offer ${name}: declared twice`);
    seen.add(name);
    offers.push(s);
  }

  return { ok: errors.length === 0, offers, errors };
}

export function findOffer(offers, name) {
  return (offers || []).find((o) => o.name === name) || null;
}

/**
 * Is this offer still good enough to back a zero-price claim?
 *
 * Age is measured from `last_verified`, NOT from when we fetched the registry.
 * The weekly refresh restamps anything it still finds upstream, so a fetch date
 * would keep every offer looking fresh forever while nobody re-read the terms.
 * A date in the future is treated as unverified — that is a typo, not a gift.
 */
export function isFresh(offer, now, maxAgeDays = OFFER_MAX_AGE_DAYS) {
  if (!offer || offer.status !== 'live') return false;
  if (!DATE.test(offer.last_verified || '')) return false;
  const verified = Date.parse(`${offer.last_verified}T00:00:00Z`);
  if (Number.isNaN(verified)) return false;
  const ageDays = (now - verified) / DAY_MS;
  return ageDays >= 0 && ageDays <= maxAgeDays;
}

/**
 * Why an offer cannot back a zero-price claim. `ok` means it can. The reason is
 * written for a service author, because it is what they will see in CI.
 */
export function offerEvidence(offers, name, now, maxAgeDays = OFFER_MAX_AGE_DAYS) {
  const offer = findOffer(offers, name);
  if (!offer) {
    return { ok: false, offer: null, reason: 'not in the registry — run node scripts/sync-offers.mjs' };
  }
  if (offer.status !== 'live') {
    return { ok: false, offer, reason: `status is ${offer.status}, not live` };
  }
  if (!DATE.test(offer.last_verified || '')) {
    return { ok: false, offer, reason: 'never verified against the provider — check the terms, then set last_verified' };
  }
  const verified = Date.parse(`${offer.last_verified}T00:00:00Z`);
  if (verified > now) {
    return { ok: false, offer, reason: `last_verified ${offer.last_verified} is in the future` };
  }
  if (!isFresh(offer, now, maxAgeDays)) {
    return { ok: false, offer, reason: `last verified ${offer.last_verified}, older than ${maxAgeDays} days` };
  }
  return { ok: true, offer, reason: `verified ${offer.last_verified}` };
}

/**
 * Freshness of every offer, for the sync report. Rows are not a gate: an
 * unreferenced offer going stale is a to-do for whoever verifies offers, not a
 * reason to fail a build.
 */
export function offerStaleness(offers, now, maxAgeDays = OFFER_MAX_AGE_DAYS) {
  return (offers || []).map((o) => {
    const ev = offerEvidence(offers, o.name, now, maxAgeDays);
    return { name: o.name, status: o.status, ok: ev.ok, reason: ev.reason };
  });
}
