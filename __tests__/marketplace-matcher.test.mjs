// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { matchJobToResource, getMatchingResources, hasCapability } from '../engine/marketplace/matcher.mjs';

const sampleResources = [
  {
    id: 'res-1',
    kind: 'compute',
    specs: { cpu_cores: 4, memory: '16gb', gpu: false, architecture: 'x86_64', capabilities: ['docker'] },
    status: 'active',
    trust_score: 80,
    success_count: 10,
    failure_count: 1,
  },
  {
    id: 'res-2',
    kind: 'compute',
    specs: { cpu_cores: 8, memory: '32gb', gpu: true, architecture: 'arm64', capabilities: ['docker', 'k8s'] },
    status: 'active',
    trust_score: 90,
    success_count: 50,
    failure_count: 0,
  },
  {
    id: 'res-3',
    kind: 'compute',
    specs: { cpu_cores: 2, memory: '8gb', gpu: false, architecture: 'x86_64', capabilities: ['docker'] },
    status: 'active',
    trust_score: 50,
    success_count: 5,
    failure_count: 5,
  },
  {
    id: 'res-4',
    kind: 'storage',
    specs: { capacity: '1tb', type: 'ssd' },
    status: 'active',
    trust_score: 70,
    success_count: 20,
    failure_count: 0,
  },
  {
    id: 'res-5',
    kind: 'compute',
    specs: { cpu_cores: 16, memory: '64gb', gpu: true, architecture: 'x86_64', capabilities: ['docker', 'k8s', 'ml'] },
    status: 'draining',
    trust_score: 95,
    success_count: 100,
    failure_count: 2,
  },
];

describe('matcher - hasCapability', () => {
  test('detects GPU capability', () => {
    const r = { specs: { gpu: true } };
    assert.strictEqual(hasCapability(r, 'gpu'), true);
  });

  test('detects GPU count capability', () => {
    const r = { specs: { gpu_count: 2 } };
    assert.strictEqual(hasCapability(r, 'gpu'), true);
  });

  test('detects memory capability', () => {
    const r = { specs: { memory: '32gb' } };
    assert.strictEqual(hasCapability(r, 'memory:16gb'), true);
    assert.strictEqual(hasCapability(r, 'memory:64gb'), false);
  });

  test('detects CPU capability', () => {
    const r = { specs: { cpu_cores: 8 } };
    assert.strictEqual(hasCapability(r, 'cpu:4'), true);
    assert.strictEqual(hasCapability(r, 'cpu:16'), false);
  });

  test('detects architecture capability', () => {
    const r = { specs: { architecture: 'arm64' } };
    assert.strictEqual(hasCapability(r, 'arch:arm64'), true);
    assert.strictEqual(hasCapability(r, 'arch:x86_64'), false);
  });

  test('detects custom capabilities array', () => {
    const r = { specs: { capabilities: ['docker', 'k8s', 'ml'] } };
    assert.strictEqual(hasCapability(r, 'docker'), true);
    assert.strictEqual(hasCapability(r, 'ml'), true);
    assert.strictEqual(hasCapability(r, 'unknown'), false);
  });
});

describe('matcher - matchJobToResource', () => {
  test('returns null for empty resources', () => {
    const job = { kind: 'compute', payload: {} };
    assert.strictEqual(matchJobToResource(job, []), null);
  });

  test('returns null when no resources match kind', () => {
    const job = { kind: 'bandwidth', payload: {} };
    assert.strictEqual(matchJobToResource(job, sampleResources), null);
  });

  test('filters out non-active resources', () => {
    const job = { kind: 'compute', payload: {} };
    // res-5 is draining, should not be selected even though it has highest score
    const result = matchJobToResource(job, sampleResources);
    assert.notStrictEqual(result?.id, 'res-5');
  });

  test('matches by kind', () => {
    const job = { kind: 'storage', payload: {} };
    const result = matchJobToResource(job, sampleResources);
    assert.strictEqual(result?.id, 'res-4');
  });

  test('matches required capability - GPU', () => {
    const job = { kind: 'compute', payload: {}, required_capability: 'gpu' };
    const result = matchJobToResource(job, sampleResources);
    // Only res-2 has GPU and is active
    assert.strictEqual(result?.id, 'res-2');
  });

  test('matches required capability - memory', () => {
    const job = { kind: 'compute', payload: {}, required_capability: 'memory:16gb' };
    const result = matchJobToResource(job, sampleResources);
    // res-1 (16gb) and res-2 (32gb) match, res-2 has higher score
    assert.strictEqual(result?.id, 'res-2');
  });

  test('matches required capability - CPU', () => {
    const job = { kind: 'compute', payload: {}, required_capability: 'cpu:8' };
    const result = matchJobToResource(job, sampleResources);
    // res-2 (8 cores) and res-5 (16 cores, but draining) - res-2 should win
    assert.strictEqual(result?.id, 'res-2');
  });

  test('prefers higher trust score when capabilities match', () => {
    const job = { kind: 'compute', payload: {} };
    const result = matchJobToResource(job, sampleResources);
    // res-2 has trust 90, res-1 has 80, res-3 has 50
    assert.strictEqual(result?.id, 'res-2');
  });

  test('considers success rate in scoring', () => {
    const resources = [
      {
        id: 'res-a',
        kind: 'compute',
        specs: { cpu_cores: 4, memory: '16gb' },
        status: 'active',
        trust_score: 80,
        success_count: 100,
        failure_count: 0, // 100% success
      },
      {
        id: 'res-b',
        kind: 'compute',
        specs: { cpu_cores: 4, memory: '16gb' },
        status: 'active',
        trust_score: 80,
        success_count: 50,
        failure_count: 50, // 50% success
      },
    ];
    const job = { kind: 'compute', payload: {} };
    const result = matchJobToResource(job, resources);
    assert.strictEqual(result?.id, 'res-a');
  });

  test('handles new resources with no history', () => {
    const resources = [
      {
        id: 'res-new',
        kind: 'compute',
        specs: { cpu_cores: 4, memory: '16gb' },
        status: 'active',
        trust_score: 50,
        success_count: 0,
        failure_count: 0,
      },
      {
        id: 'res-old',
        kind: 'compute',
        specs: { cpu_cores: 4, memory: '16gb' },
        status: 'active',
        trust_score: 50,
        success_count: 10,
        failure_count: 0,
      },
    ];
    const job = { kind: 'compute', payload: {} };
    const result = matchJobToResource(job, resources);
    // Both have same trust, but res-old has proven success
    assert.strictEqual(result?.id, 'res-old');
  });
});

describe('matcher - getMatchingResources', () => {
  test('returns all matching resources with scores', () => {
    const job = { kind: 'compute', payload: {} };
    const matches = getMatchingResources(job, sampleResources);
    assert.strictEqual(matches.length, 3); // res-1, res-2, res-3 (res-5 is draining)
    assert.ok(matches[0].match_score >= matches[1].match_score);
    assert.ok(matches[1].match_score >= matches[2].match_score);
  });

  test('includes capability match in score', () => {
    const job = { kind: 'compute', payload: {}, required_capability: 'gpu' };
    const matches = getMatchingResources(job, sampleResources);
    assert.strictEqual(matches.length, 1);
    assert.strictEqual(matches[0].id, 'res-2');
  });
});