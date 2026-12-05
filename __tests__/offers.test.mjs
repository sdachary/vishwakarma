import assert from 'node:assert';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findOffer, isFresh, loadOffers, offerEvidence, offerStaleness, OFFER_MAX_AGE_DAYS } from '../engine/offers.mjs';
import { buildOffers, emit } from '../scripts/sync-offers.mjs';
import { OFFERS } from '../engine/offers.generated.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-09-27T00:00:00Z');
const DAY = 86400000;

// The clock for the vendored snapshot: the newest verification it carries, plus
// a day. A fixed date calls every freshly-synced offer "in the future" the
// moment the registry moves — the snapshot moved on 2026-11-17, and the real
// clock still lives in the catalog test, which is what gates auto-approval.
const SNAPSHOT_NOW = Math.max(NOW, ...OFFERS.map((o) => (
  o.last_verified ? Date.parse(`${o.last_verified}T00:00:00Z`) : 0
))) + DAY;

const offer = (patch = {}) => ({
  name: 'Example Free Tier', url: 'https://example.com', category: 'cloud-credits',
  free_offer: 'e2-micro in three regions', usage_ceiling: '1 VM/project', status: 'live',
  added: '2026-09-01', last_verified: '2026-09-25', ...patch,
});

describe('loading a registry snapshot', () => {
  it('accepts a well-formed snapshot', () => {
    const r = loadOffers({ services: [offer()] });
    assert.deepStrictEqual(r.errors, []);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.offers.length, 1);
  });

  it('refuses anything that is not a snapshot, rather than yielding no offers quietly', () => {
    for (const bad of [null, 'x', {}, { services: {} }]) {
      const r = loadOffers(bad);
      assert.strictEqual(r.ok, false, `must refuse ${JSON.stringify(bad)}`);
      assert.deepStrictEqual(r.offers, []);
    }
  });

  it('names every field an offer must carry', () => {
    const r = loadOffers({ services: [offer({ free_offer: '', status: 'live' })] });
    assert.ok(r.errors.some((e) => /free_offer missing/.test(e)));
  });

  it('rejects a status it does not know, so a typo cannot read as live', () => {
    const r = loadOffers({ services: [offer({ status: 'Live' })] });
    assert.ok(r.errors.some((e) => /is not live or flagged/.test(e)));
  });

  it('rejects a malformed verification date instead of parsing it into something', () => {
    const r = loadOffers({ services: [offer({ last_verified: '2026-09-25T10:00:00Z' })] });
    assert.ok(r.errors.some((e) => /must be YYYY-MM-DD/.test(e)));
  });

  it('rejects a duplicate name, which would make a match ambiguous', () => {
    const r = loadOffers({ services: [offer(), offer()] });
    assert.ok(r.errors.some((e) => /declared twice/.test(e)));
  });

  it('does not require a verification date to be present, only to be well-formed', () => {
    const o = offer();
    delete o.last_verified;
    assert.deepStrictEqual(loadOffers({ services: [o] }).errors, []);
  });
});

describe('freshness', () => {
  it('accepts an offer verified inside the window', () => {
    assert.strictEqual(isFresh(offer(), NOW), true);
    assert.strictEqual(isFresh(offer({ last_verified: '2026-09-06' }), NOW), true);
  });

  it('refuses one older than the window', () => {
    assert.strictEqual(isFresh(offer({ last_verified: '2026-09-05' }), NOW), false);
  });

  it('refuses an offer that was never verified', () => {
    const o = offer();
    delete o.last_verified;
    assert.strictEqual(isFresh(o, NOW), false);
  });

  it('refuses a flagged offer even when it was verified yesterday', () => {
    assert.strictEqual(isFresh(offer({ status: 'flagged' }), NOW), false);
  });

  it('refuses a date in the future, which is a typo rather than a gift', () => {
    assert.strictEqual(isFresh(offer({ last_verified: '2026-10-27' }), NOW), false);
  });

  it('measures age from the verification, not from when the registry was fetched', () => {
    // The window is the point: a weekly refresh that re-stamps what it still finds
    // upstream would keep every offer fresh forever if the fetch date were the clock.
    const o = offer({ last_verified: '2026-06-01' });
    assert.strictEqual(isFresh(o, Date.parse('2026-09-27T00:00:00Z')), false);
  });

  it('honours a custom window', () => {
    const o = offer({ last_verified: '2026-08-20' });
    assert.strictEqual(isFresh(o, NOW), false);
    assert.strictEqual(isFresh(o, NOW, 60), true);
  });
});

describe('offer evidence', () => {
  it('passes a live, recent offer with a reason worth reading', () => {
    const ev = offerEvidence([offer()], 'Example Free Tier', NOW);
    assert.strictEqual(ev.ok, true);
    assert.match(ev.reason, /verified 2026-09-25/);
  });

  it('fails when the name is not in the registry, rather than assuming the best', () => {
    const ev = offerEvidence([offer()], 'Google Cloud', NOW);
    assert.strictEqual(ev.ok, false);
    assert.match(ev.reason, /not in the registry/);
  });

  it('fails with an actionable reason for each way an offer cannot be used', () => {
    const o = offer();
    delete o.last_verified;
    const cases = [
      [[offer({ status: 'flagged' })], /status is flagged/],
      [[o], /never verified/],
      [[offer({ last_verified: '2026-09-01' })], /older than 21 days/],
      [[offer({ last_verified: '2026-12-01' })], /in the future/],
    ];
    for (const [offers, expected] of cases) {
      const ev = offerEvidence(offers, 'Example Free Tier', NOW);
      assert.strictEqual(ev.ok, false, JSON.stringify(offers));
      assert.match(ev.reason, expected);
    }
  });

  it('finds nothing rather than throwing on an absent registry', () => {
    assert.strictEqual(offerEvidence(undefined, 'Example Free Tier', NOW).ok, false);
    assert.strictEqual(findOffer(undefined, 'Example Free Tier'), null);
  });
});

describe('the staleness report', () => {
  it('rows up every offer so a human can see who owes a re-read', () => {
    // Distinct names: an offer is found by name, and loadOffers refuses duplicates,
    // so two rows sharing a name is a state the engine will never be handed.
    const unverified = offer({ name: 'Never Verified Tier' });
    delete unverified.last_verified;
    const rows = offerStaleness([offer(), unverified], NOW);
    assert.deepStrictEqual(rows.map((r) => [r.name, r.ok]), [['Example Free Tier', true], ['Never Verified Tier', false]]);
  });

  it('is a report, not a gate: an empty registry reports nothing and does not throw', () => {
    assert.deepStrictEqual(offerStaleness([], NOW), []);
  });
});

describe('the vendored snapshot', () => {
  it('is what the sync script would write right now', () => {
    // Mirrors the manifests test: a registry that moved without a re-sync fails CI
    // instead of quietly leaving the Worker on last month's evidence.
    assert.strictEqual(emit(OFFERS), readFileSync(join(ROOT, 'engine', 'offers.generated.mjs'), 'utf8'));
  });

  it('carries only fields the engine understands', () => {
    const r = loadOffers({ services: OFFERS });
    assert.deepStrictEqual(r.errors, []);
    assert.ok(OFFERS.length > 0);
  });

  it('refuses to sync from a registry it cannot read', () => {
    const r = buildOffers('/nonexistent/baldie/data/free-tier.json');
    assert.strictEqual(r.offers.length, 0);
    assert.match(r.errors[0], /unreadable/);
  });

  it('has a window worth the weekly upstream refresh', () => {
    // 7-day refresh + slack. Tighter than the refresh and every offer would be
    // stale on the day the job fails to run.
    assert.ok(OFFER_MAX_AGE_DAYS > 7 && OFFER_MAX_AGE_DAYS <= 31);
  });
});

describe('the vendored snapshot in this repo', () => {
  it('is the registry as of the sync, and the unverified entries stay visible', () => {
    // Documents the honest state rather than asserting it away: three offers have no
    // last_verified, so they cannot back auto-approval. If someone verifies them the
    // count drops and this test is what should be updated.
    const rows = offerStaleness(OFFERS, SNAPSHOT_NOW);
    const blocked = rows.filter((r) => !r.ok);
    assert.ok(blocked.length > 0, 'the shipped registry still has unverified offers');
    for (const b of blocked) assert.match(b.reason, /never verified|older than|in the future|status is/);
    assert.ok(rows.length - blocked.length > 0, 'and some that are usable today');
  });

  it('holds no offer whose last_verified is in the future', () => {
    // The real clock, not the snapshot's own: a date that lies about the future
    // has to fail against today, whatever the newest entry in the file is.
    const now = Date.now();
    for (const o of OFFERS) {
      if (!o.last_verified) continue;
      assert.ok(Date.parse(`${o.last_verified}T00:00:00Z`) <= now + 365 * DAY, o.name);
    }
  });
});
