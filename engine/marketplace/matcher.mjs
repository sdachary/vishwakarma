// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// Capability matcher — pure functions for resource selection by capability
//
// This replaces karma's services/capability_matcher.py. The matcher selects
// the best resource for a job based on capability match, trust score, and load.

/**
 * Match a job to the best available resource.
 *
 * @param {Object} job - The job to match
 * @param {string} job.kind - Job kind (e.g., 'compute', 'inference')
 * @param {Object} job.payload - Job payload
 * @param {string} [job.required_capability] - Required capability tag
 * @param {Array<Object>} resources - Available resources
 * @param {string} resources[].id - Resource UUID
 * @param {string} resources[].kind - Resource kind ('compute', 'storage', 'bandwidth')
 * @param {Object} resources[].specs - Resource specifications
 * @param {string} resources[].status - Resource status
 * @param {number} resources[].trust_score - Trust score (0-100)
 * @param {number} resources[].success_count - Successful jobs count
 * @param {number} resources[].failure_count - Failed jobs count
 * @returns {Object|null} Best matching resource or null if none
 */
export function matchJobToResource(job, resources) {
  if (!resources?.length) return null;

  // Filter to active resources of matching kind
  const candidates = resources.filter((r) => {
    if (r.status !== 'active') return false;
    if (r.kind !== job.kind && job.kind !== 'any') return false;
    if (job.required_capability && !hasCapability(r, job.required_capability)) return false;
    return true;
  });

  if (!candidates.length) return null;

  // Score each candidate
  const scored = candidates.map((r) => ({
    resource: r,
    score: scoreResource(r, job),
  }));

  // Sort by score descending
  scored.sort((a, b) => b.score - a.score);

  return scored[0].resource;
}

/**
 * Check if a resource has a required capability.
 * Capabilities are derived from resource specs.
 */
export function hasCapability(resource, capability) {
  const specs = resource.specs || {};

  // GPU capability
  if (capability === 'gpu') {
    return specs.gpu === true || specs.gpu_count > 0;
  }

  // Memory capability (e.g., 'memory:32gb')
  if (capability.startsWith('memory:')) {
    const required = parseMemory(capability.split(':')[1]);
    const available = parseMemory(specs.memory);
    return available >= required;
  }

  // CPU capability (e.g., 'cpu:8')
  if (capability.startsWith('cpu:')) {
    const required = parseInt(capability.split(':')[1], 10);
    const available = parseInt(specs.cpu_cores || specs.cpu, 10);
    return available >= required;
  }

  // Architecture capability (e.g., 'arch:arm64')
  if (capability.startsWith('arch:')) {
    const required = capability.split(':')[1];
    return specs.architecture === required;
  }

  // Custom capability tags in specs.capabilities array
  if (specs.capabilities?.includes(capability)) return true;

  return false;
}

/**
 * Parse memory string like '32gb', '16gb', '512mb' to MB.
 */
function parseMemory(str) {
  if (!str) return 0;
  const s = String(str).toLowerCase().trim();
  if (s.endsWith('gb')) return parseInt(s, 10) * 1024;
  if (s.endsWith('mb')) return parseInt(s, 10);
  if (s.endsWith('kb')) return parseInt(s, 10) / 1024;
  return parseInt(s, 10) || 0;
}

/**
 * Score a resource for a job.
 * Higher score = better match.
 * Factors:
 * - Capability match (required capabilities get bonus)
 * - Trust score (higher is better)
 * - Success rate (higher is better)
 * - Load (fewer assigned jobs is better - would need job count)
 */
function scoreResource(resource, job) {
  let score = 0;

  // Base score from trust (0-100)
  score += resource.trust_score || 0;

  // Success rate bonus (0-50)
  const total = (resource.success_count || 0) + (resource.failure_count || 0);
  if (total > 0) {
    const successRate = resource.success_count / total;
    score += successRate * 50;
  } else {
    score += 25; // Neutral for new resources
  }

  // Capability match bonus
  if (job.required_capability && hasCapability(resource, job.required_capability)) {
    score += 30;
  }

  // Kind match bonus
  if (resource.kind === job.kind) {
    score += 20;
  }

  // Specs bonus - prefer resources that exceed requirements
  if (job.payload?.min_memory_mb && resource.specs?.memory) {
    const available = parseMemory(resource.specs.memory);
    if (available >= job.payload.min_memory_mb) {
      score += 10;
    }
  }
  if (job.payload?.min_cpu_cores && resource.specs?.cpu_cores) {
    if (resource.specs.cpu_cores >= job.payload.min_cpu_cores) {
      score += 10;
    }
  }

  // Small random tiebreaker to avoid always picking the same resource
  score += Math.random() * 0.01;

  return score;
}

/**
 * Get all resources that match a job's requirements (for debugging/analysis).
 */
export function getMatchingResources(job, resources) {
  return resources.filter((r) => {
    if (r.status !== 'active') return false;
    if (r.kind !== job.kind && job.kind !== 'any') return false;
    if (job.required_capability && !hasCapability(r, job.required_capability)) return false;
    return true;
  }).map((r) => ({
    ...r,
    match_score: scoreResource(r, job),
  })).sort((a, b) => b.match_score - a.match_score);
}