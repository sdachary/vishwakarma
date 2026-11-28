/**
 * Circuit Breaker Pattern Implementation
 * Prevents cascading failures when OCI API is consistently failing
 */

export class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold || 5;
    this.resetTimeout = options.resetTimeout || 60000; // 1 minute
    this.halfOpenRequests = options.halfOpenRequests || 3;
    this.failures = 0;
    this.successes = 0;
    this.lastFailure = 0;
    this.state = 'closed'; // closed, open, half-open
    this.halfOpenSuccesses = 0;
  }

  getState() {
    return this.state;
  }

  isAvailable() {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      if (Date.now() - this.lastFailure > this.resetTimeout) {
        this.state = 'half-open';
        this.halfOpenSuccesses = 0;
        return true;
      }
      return false;
    }
    // half-open: allow limited requests
    return this.halfOpenSuccesses < 3;
  }

  async execute(fn) {
    if (!this.isAvailable()) {
      throw new Error(`Circuit breaker OPEN - failing fast`);
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  onSuccess() {
    this.failures = 0;
    if (this.state === 'half-open') {
      this.halfOpenSuccesses++;
      if (this.halfOpenSuccesses >= 3) {
        this.state = 'closed';
        this.halfOpenSuccesses = 0;
      }
    } else {
      this.state = 'closed';
    }
  }

  onFailure() {
    this.failures++;
    this.lastFailure = Date.now();
    if (this.state === 'half-open') {
      this.state = 'open';
    } else if (this.failures >= 5) {
      this.state = 'open';
    }
  }

  reset() {
    this.failures = 0;
    this.successes = 0;
    this.state = 'closed';
    this.halfOpenSuccesses = 0;
  }
}

// Global circuit breakers per region
const circuitBreakers = new Map();

export function getCircuitBreaker(region) {
  if (!circuitBreakers.has(region)) {
    circuitBreakers.set(region, new CircuitBreaker());
  }
  return circuitBreakers.get(region);
}

export function resetAllCircuitBreakers() {
  for (const cb of circuitBreakers.values()) {
    cb.reset();
  }
}