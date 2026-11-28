/**
 * Provisioning Audit Trail with Narad Integration
 * Tracks all provisioning events for governance and Narad integration
 */

export class ProvisioningAudit {
  constructor(env, sendLog) {
    this.env = env;
    this.log = sendLog;
    this.auditKv = env.AUDIT_KV || env.RESOURCES; // Use dedicated AUDIT_KV namespace
    this.requestId = crypto.randomUUID();
    this.startTime = Date.now();
    this.phases = [];
    this.outcome = null;
    this.error = null;
  }

  logPhase(phase, details = {}) {
    const entry = {
      phase,
      timestamp: new Date().toISOString(),
      elapsedMs: Date.now() - this.startTime,
      details
    };
    this.phases.push(entry);
    this.log(`📋 [AUDIT] ${phase}: ${JSON.stringify(details)}`);
  }

  recordError(error) {
    this.error = {
      message: error.message,
      stack: error.stack,
      code: error.code,
      status: error.status,
      timestamp: new Date().toISOString()
    };
  }

  setOutcome(outcome) {
    this.outcome = outcome;
  }

  async finalize() {
    const auditRecord = {
      requestId: this.requestId,
      userId: this.env.USER_ID || 'unknown',
      startedAt: new Date(this.startTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - this.startTime,
      phases: this.phases,
      outcome: this.outcome,
      error: this.error,
      config: this.sanitizeConfig(this.config)
    };

    // Store in audit KV
    if (this.auditKv) {
      await this.auditKv.put(
        `audit:provision:${this.requestId}`,
        JSON.stringify(auditRecord)
      );
    }

    // Notify Narad
    await this.notifyNarad('provision.complete', {
      requestId: this.requestId,
      outcome: this.outcome,
      durationMs: Date.now() - this.startTime,
      error: this.error
    });

    return auditRecord;
  }

  sanitizeConfig(config) {
    // Remove sensitive fields from audit
    const sanitized = JSON.parse(JSON.stringify(config));
    if (sanitized.oci) {
      delete sanitized.oci.privateKey;
    }
    return sanitized;
  }

  async notifyNarad(event, payload) {
    if (!this.env.NARAD_WEBHOOK_URL) return;
    
    try {
      await fetch(this.env.NARAD_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event,
          timestamp: new Date().toISOString(),
          payload
        })
      });
    } catch (e) {
      this.log(`⚠️  Narad notification failed: ${e.message}`);
    }
  }
}

/**
 * Enhanced provisionWithConfig with audit trail
 */
export async function provisionWithAudit(config, env, sendLog) {
  const audit = new ProvisioningAudit(env, sendLog);
  audit.config = config;
  
  // Wrap the original provisionWithConfig
  const originalLog = (msg, type) => console.log(msg);
  
  try {
    // Import the core provisioning function dynamically
    const { provisionWithConfig } = await import('./provision-a1-core.mjs');
    const result = await provisionWithConfig(config, env, (msg) => console.log(msg));
    
    audit.setOutcome('success');
    return result;
  } catch (error) {
    audit.recordError(error);
    audit.setOutcome('failed');
    throw error;
  } finally {
    await audit.finalize();
  }
}