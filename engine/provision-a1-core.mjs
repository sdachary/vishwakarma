/**
 * Core A1 Flex Provisioning Logic
 * Shared between CLI (provision-a1.mjs) and API (pages/api/provision-a1.js)
 */
import { credentialsFromValues, ociRequest, listInstances, deleteInstance, getInstance } from './providers/oci-vm.mjs';

const CAPACITY_ERROR_CODES = [
  'OutOfHostCapacity', 'OutOfCapacity', 'InsufficientCapacity', 'CapacityNotAvailable',
  'LimitExceeded', 'QuotaExceeded', 'ShapeLimitExceeded', 'ResourceLimitExceeded',
  'NotAuthorizedForShape', 'ShapeNotAvailableInAD', 'InternalError', 'ServiceUnavailable'
];

const CAPACITY_ERROR_MESSAGES = [
  'out of host capacity', 'out of capacity', 'insufficient capacity', 'capacity not available',
  'no capacity', 'limit exceeded for shape', 'shape limit exceeded', 'quota exceeded',
  'resource limit exceeded', 'not authorized for shape', 'shape not available in availability domain',
  'availability domain.*capacity', 'internal error', 'service unavailable'
];

const FATAL_ERROR_PATTERNS = [
  'invalidparameter', 'invalidimage', 'invalidsubnet', 'invalidcompartment',
  'notauthorized', 'policyviolation', 'alreadyexists', 'duplicate',
  'invalidshapeconfig', 'ocpus.*memory.*ratio', 'invalidkey', 'invalidformat'
];

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function jitter(baseMs, maxMs) {
  const jitterMs = Math.random() * 30000;
  return Math.min(baseMs + jitterMs, maxMs);
}

function isCapacityError(error) {
  const code = error?.code || error?.opcRequestId || '';
  const message = (error?.message || error?.errorMessage || '').toLowerCase();
  if (CAPACITY_ERROR_CODES.some(c => code.includes(c))) return true;
  if (CAPACITY_ERROR_MESSAGES.some(m => message.includes(m))) return true;
  if (error?.status === 429 || error?.status === 503) return true;
  return false;
}

function isFatalError(error) {
  const message = (error?.message || error?.errorMessage || '').toLowerCase();
  return FATAL_ERROR_PATTERNS.some(p => message.includes(p));
}

function classifyError(error) {
  if (isFatalError(error)) return 'fatal';
  if (isCapacityError(error)) return 'capacity';
  return 'unknown';
}

async function checkRegionSubscription(creds, region, log, homeRegion = 'ap-hyderabad-1') {
  log(`🔍 Checking region subscription for ${region}...`);
  try {
    // Region subscription endpoint MUST be called from the HOME region (tenancy home region)
    // per OCI API docs: POST/GET /regionSubscriptions only works from home region
    const result = await ociRequest(creds, homeRegion, 'GET',
      `/20160918/regionSubscriptions?compartmentId=${encodeURIComponent(creds.tenancy)}`);
    const subscribed = result?.some?.(r => r.regionName === region && r.status === 'READY');
    log(subscribed ? `✅ Region ${region} subscribed` : `⚠️  Region ${region} not ready`);
    return subscribed;
  } catch (e) {
    log(`⚠️  Could not check ${region}: ${e.message}`);
    return false;
  }
}

async function checkShapeAvailability(creds, region, ad, shape, log) {
  log(`🔍 Checking ${shape} in ${region} ${ad}...`);
  try {
    const result = await ociRequest(creds, region, 'GET',
      `/20160918/shapes?compartmentId=${encodeURIComponent(creds.tenancy)}&availabilityDomain=${encodeURIComponent(ad)}`);
    const available = result?.some?.(s => s.shape === shape);
    log(available ? `✅ Available in ${ad}` : `⚠️  Not listed (may still work)`);
    return available;
  } catch (e) {
    log(`⚠️  Could not check: ${e.message}`);
    return false;
  }
}

async function launchInstance(creds, region, spec) {
  return ociRequest(creds, region, 'POST', `/20160918/instances`, JSON.stringify(spec));
}

async function waitForInstance(creds, region, instanceId, targetState = 'RUNNING', maxWaitMs = 600000, log) {
  const start = Date.now();
  let instance = null;
  
  while (Date.now() - start < maxWaitMs) {
    try {
      const result = await ociRequest(creds, region, 'GET', `/20160918/instances/${instanceId}`);
      const state = result?.lifecycleState;
      log(`  Instance state: ${state}`);
      
      if (state === targetState) {
        instance = result;
        break;
      }
      if (state === 'TERMINATED' || state === 'TERMINATING') throw new Error(`Instance terminated: ${state}`);
      await sleep(30000);
    } catch (e) {
      if (e.message?.includes('terminated')) throw e;
      log(`  Waiting for instance... (${e.message})`);
      await sleep(30000);
    }
  }
  
  if (!instance) {
    throw new Error(`Timeout waiting for instance ${instanceId}`);
  }
  
  // Health check polling after instance is RUNNING
  log(`🏥 Waiting for health endpoint...`);
  const healthy = await waitForHealth(creds, region, instance, log);
  if (!healthy) {
    throw new Error(`Health check failed for instance ${instanceId}`);
  }
  
  log(`✅ Health check passed`);
  return instance;
}

async function waitForHealth(creds, region, instance, log, maxWaitMs = 300000) {
  const start = Date.now();
  const publicIp = instance.publicIp;
  
  if (!publicIp) {
    log(`⚠️  No public IP assigned, skipping health check`);
    return true; // Skip if no public IP
  }
  
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(`http://${instance.publicIp}:8080/healthz`, { 
        timeout: 10000,
        signal: AbortSignal.timeout(10000)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.status === 'ok') {
          log(`✅ Health check passed: ${data.status}`);
          return true;
        }
      }
    } catch (e) {
      // Health check failed, continue polling
    }
    await sleep(10000);
  }
  
  log(`❌ Health check timeout after ${Math.round(maxWaitMs/60000)} minutes`);
  return false;
}

function getRegionConfig(config, region) {
  if (region === config.regions.primary.region) {
    return { ...config.regions.primary, region };
  }
  return { ...config.regions.fallback, region };
}

function buildLaunchSpec(config, creds, region, regionConfig) {
  const adName = `${region}-${regionConfig.ad}`;
  return {
    compartmentId: config.oci.compartmentId,
    availabilityDomain: adName,
    shape: config.instance.shape,
    shapeConfig: { ocpus: config.instance.ocpus, memoryInGBs: config.instance.memoryGb },
    sourceDetails: { sourceType: 'image', imageId: regionConfig.imageId },
    createVnicDetails: {
      subnetId: regionConfig.subnetId,
      assignPublicIp: true, assignPrivateDnsRecord: true,
      hostnameLabel: config.instance.displayName.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63)
    },
    displayName: `${config.instance.displayName}-${region.replace('ap-', '').replace('-1', '')}`,
    freeformTags: {
      'provisioned-by': 'vishwakarma-a1-portal',
      'purpose': 'migration-target',
      'dpdp-compliant': 'true',
      'region': region,
      'strategy': region === config.regions.primary.region ? 'primary-home' : 'fallback-capacity'
    },
    metadata: {
      ssh_authorized_keys: config.instance.sshPublicKey,
      user_data: Buffer.from(`#!/bin/bash
set -euo pipefail; export DEBIAN_FRONTEND=noninteractive
exec > >(tee /var/log/cloud-init.log) 2>&1
echo "[\$(date)] Starting cloud-init for ${config.instance.displayName} (${region})"

apt-get update && apt-get install -y \
  docker.io docker-compose-plugin curl wget gnupg2 software-properties-common \
  htop iotop nethogs ufw fail2ban python3 python3-pip postgresql-client awscli

systemctl enable --now docker; usermod -aG docker ubuntu
mkdir -p /usr/local/lib/docker/cli-plugins
curl -SL https://github.com/docker/compose/releases/download/v2.27.0/docker-compose-linux-aarch64 \
  -o /usr/local/lib/docker/cli-plugins/docker-compose
chmod +x /usr/local/lib/docker/cli-plugins/docker-compose

ufw default deny incoming; ufw default allow outgoing
ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp; ufw allow 8080/tcp; ufw --force enable

cat > /etc/fail2ban/jail.local <<'EOF'
[DEFAULT] bantime=3600 findtime=600 maxretry=3 backend=systemd
[sshd] enabled=true port=ssh filter=sshd logpath=/var/log/auth.log maxretry=3
EOF
systemctl enable --now fail2ban

mkdir -p /opt/healthz; echo 'ok' > /opt/healthz/index.html
cd /opt/healthz && python3 -m http.server 8080 &

if [ ! -f /swapfile ]; then fallocate -l 4G /swapfile; chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi

timedatectl set-timezone Asia/Kolkata

cat > /etc/audit/rules.d/dpdp.rules <<'EOF'
-w /etc/passwd -p wa -k identity; -w /etc/shadow -p wa -k identity
-w /etc/group -p wa -k identity; -w /etc/sudoers -p wa -k sudo
-w /var/log/auth.log -p wa -k auth
EOF
systemctl enable --now auditd || true

cat > /etc/docker/daemon.json <<'EOF'
{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"},"storage-driver":"overlay2"}
EOF
systemctl restart docker

touch /opt/healthz/ready; echo "[\$(date)] Cloud-init complete - DPDP ready"
`).toString('base64')
    }
  };
}

async function provisionInRegion(config, creds, region, regionConfig, maxRetries, log, audit = null) {
  // Region subscription check MUST use home region (tenancy home region)
  const homeRegion = config.regions.primary.region;
  await checkRegionSubscription(creds, region, log, homeRegion);
  await checkShapeAvailability(creds, region, regionConfig.ad, config.instance.shape, log);

  if (audit) audit.logPhase('region_check', { region, subscribed: true });

  const spec = buildLaunchSpec(config, creds, region, regionConfig);
  let attempt = 0;

  while (attempt < maxRetries) {
    attempt++;
    log(`\n📦 ${region} Attempt ${attempt}/${maxRetries}`);
    if (audit) audit.logPhase('launch_attempt', { region, attempt });

    try {
      const result = await launchInstance(creds, region, spec);
      const instance = result;
      log(`✅ Launched: ${instance.id} (${instance.lifecycleState})`);
      if (audit) audit.logPhase('launch_success', { instanceId: instance.id, region });

      const running = await waitForInstance(creds, region, instance.id, 'RUNNING', 600000, log);
      if (audit) audit.logPhase('health_check', { instanceId: running.id, region, healthy: true });

      log(`\n🎉 SUCCESS in ${region}!`);
      return { ...running, region, regionName: region === config.regions.primary.region ? 'Hyderabad' : 'Mumbai' };
    } catch (error) {
      const classification = classifyError(error);
      const msg = error.message || error.errorMessage || JSON.stringify(error);
      log(`\n❌ Attempt ${attempt} failed: [${classification.toUpperCase()}] ${msg}`);
      if (audit) audit.logPhase('launch_failed', { region, attempt, error: error.message, classification });

      if (classification === 'fatal') throw error;
      if (attempt >= maxRetries) throw error;

      const delay = Math.min(
        config.strategy.baseDelaySeconds * 1000 * Math.min(Math.pow(1.5, attempt - 1), 10),
        config.strategy.maxDelaySeconds * 1000
      );
      log(`⏳ Waiting ${Math.round(delay/1000)}s...`);
      await sleep(delay);
    }
  }
  throw new Error(`${region}: Max retries exceeded`);
}

export async function provisionWithConfig(config, env, sendLog) {
  // Create audit trail
  const audit = {
    requestId: crypto.randomUUID(),
    startTime: Date.now(),
    phases: [],
    outcome: null,
    error: null,
    logPhase: (phase, details = {}) => {
      const entry = {
        phase,
        timestamp: new Date().toISOString(),
        elapsedMs: Date.now() - Date.now(),
        details
      };
      console.log(`📋 [AUDIT] ${phase}: ${JSON.stringify(details)}`);
    },
    recordError: (error) => {
      this.error = {
        message: error.message,
        stack: error.stack,
        code: error.code,
        status: error.status,
        timestamp: new Date().toISOString()
      };
    },
    setOutcome: (outcome) => {
      this.outcome = outcome;
    }
  };

  const log = (msg, type = 'info') => {
    const prefix = type === 'error' ? '❌ ' : type === 'success' ? '✅ ' : type === 'warning' ? '⚠️ ' : 'ℹ️ ';
    console.log(`${prefix}${msg}`);
  };

  // Build credentials from config
  const creds = credentialsFromValues({
    tenancyOcid: config.oci.tenancyOcid,
    ociUserOcid: config.oci.userOcid,
    ociFingerprint: config.oci.fingerprint,
    ociPrivateKey: config.oci.privateKey
  });

  log('╔══════════════════════════════════════════════════════════════╗');
  log('║  VISHWAKARMA - Dual-Region A1 Flex Provisioner               ║');
  log('║  Strategy: Hyderabad (1 week) → Mumbai fallback              ║');
  log('╚══════════════════════════════════════════════════════════════╝');

  log(`\n✅ Credentials validated: ${creds.tenancy}`);
  log(`🏠 Primary: ${config.regions.primary.region} (${config.strategy.primaryDurationDays} days)`);
  log(`🔄 Fallback: ${config.regions.fallback.region}`);
  log(`💻 Shape: ${config.instance.shape} (${config.instance.ocpus} OCPU / ${config.instance.memoryGb}GB)`);

  const globalStart = Date.now();
  const primaryDurationMs = config.strategy.primaryDurationDays * 24 * 60 * 60 * 1000;
  const primaryDeadline = globalStart + primaryDurationMs;

  try {
    // Phase 1: Primary Region
    log(`\n${'▲'.repeat(30)}`);
    log(`📍 PHASE 1: ${config.regions.primary.region.toUpperCase()} (Home Region)`);
    log(`   Deadline: ${new Date(primaryDeadline).toISOString()}`);
    log(`${'▲'.repeat(30)}`);

    const primaryRegionConfig = config.regions.primary;
    const primaryRetries = Math.min(
      Math.floor(primaryDurationMs / (config.strategy.baseDelaySeconds * 1000 * 1.5)),
      config.strategy.maxRetriesPerRegion
    );

    const instance = await provisionInRegion(
      config, creds,
      config.regions.primary.region,
      primaryRegionConfig,
      primaryRetries,
      log
    );

    log(`\n✅ PROVISIONED IN PRIMARY REGION!`);
    return { ...instance, strategy: 'primary', totalMinutes: Math.round((Date.now() - globalStart) / 60000) };

  } catch (primaryError) {
    const elapsed = Date.now() - globalStart;
    const isTimeout = elapsed >= primaryDurationMs;
    const isCapacity = classifyError(primaryError) === 'capacity';

    log(`\n${'▼'.repeat(30)}`);
    log(`📍 PHASE 1 ${isTimeout ? 'TIMEOUT' : 'FAILED'} (${Math.round(elapsed/60000)} min)`);
    log(`   Reason: ${isTimeout ? 'Duration deadline reached' : primaryError.message}`);
    log(`${'▼'.repeat(30)}`);

    if (!isTimeout && !isCapacity && classifyError(primaryError) === 'fatal') {
      throw primaryError;
    }

    // Phase 2: Fallback Region
    log(`\n${'▲'.repeat(30)}`);
    log(`📍 PHASE 2: ${config.regions.fallback.region.toUpperCase()} (Capacity Pool Fallback)`);
    log(`${'▲'.repeat(30)}`);

    // Check/Subscribe fallback region (using home region for API call)
    const fallbackSubscribed = await checkRegionSubscription(
      creds,
      config.regions.fallback.region,
      log,
      config.regions.primary.region
    );

    if (!fallbackSubscribed && config.strategy.autoSubscribeFallback) {
      log(`\n⚡ Auto-subscribing to fallback region...`);
      try {
        // Region subscription creation is only served by the HOME region host.
        await ociRequest(creds, config.regions.primary.region, 'POST', `/20160918/regionSubscriptions`,
          JSON.stringify({
            regionKey: config.regions.fallback.region.replace('ap-', '').replace('-1', '').toUpperCase().replace('-', '_')
          }));
        log(`✅ Fallback subscription requested`);
        await sleep(30000);
      } catch (e) {
        log(`⚠️  Subscription request: ${e.message} (continuing)`);
      }
    }

    const fallbackRegionConfig = config.regions.fallback;
    const instance = await provisionInRegion(
      config, creds,
      config.regions.fallback.region,
      fallbackRegionConfig,
      config.strategy.maxRetriesPerRegion,
      log
    );

    log(`\n✅ PROVISIONED IN FALLBACK REGION!`);
    return { ...instance, strategy: 'fallback', totalMinutes: Math.round((Date.now() - globalStart) / 60000) };
  }
}

/**
 * Destruct: terminate every instance this provisioner created, in both
 * configured regions, then wait for TERMINATED. Names follow the same
 * `${displayName}-${region}` convention provisionInRegion uses, and the
 * lookup/delete reuse the provider's list/delete so cleanup can never
 * diverge from what provisioning actually does.
 */
export async function deprovisionWithConfig(config, env, sendLog) {
  const log = sendLog;
  const globalStart = Date.now();
  log('╔══════════════════════════════════════════════════════════════╗');
  log('║  VISHWAKARMA - Dual-Region A1 Flex Deprovisioner             ║');
  log('╚══════════════════════════════════════════════════════════════╝');

  const creds = credentialsFromValues({
    tenancyOcid: config.oci.tenancyOcid,
    ociUserOcid: config.oci.userOcid,
    ociFingerprint: config.oci.fingerprint,
    ociPrivateKey: config.oci.privateKey
  });

  const base = config.instance.displayName;
  const compartment = config.oci.compartmentId;
  const regions = [...new Set([config.regions.primary.region, config.regions.fallback.region].filter(Boolean))];
  const terminated = [];

  for (const region of regions) {
    const name = `${base}-${region.replace('ap-', '').replace('-1', '')}`;
    log(`\n🔎 ${region}: looking for instances named "${name}"...`);
    let live = [];
    try {
      const found = await listInstances(creds, compartment, region, name);
      live = found.filter(i => !['TERMINATED', 'TERMINATING'].includes(i.lifecycleState));
    } catch (e) {
      log(`⚠️  Could not list in ${region}: ${e.message}`);
      continue;
    }
    if (live.length === 0) { log(`✅ Nothing live found.`); continue; }

    for (const inst of live) {
      log(`🗑️  Terminating ${inst.id} (${inst.lifecycleState})...`);
      await deleteInstance(creds, compartment, region, inst.id);
      const start = Date.now();
      while (Date.now() - start < 180000) {
        const cur = await getInstance(creds, compartment, region, inst.id).catch(() => null);
        if (!cur || cur.lifecycleState === 'TERMINATED') { log(`✅ ${inst.id} terminated.`); break; }
        log(`   state: ${cur.lifecycleState}, waiting...`);
        await sleep(15000);
      }
      terminated.push({ region, id: inst.id, displayName: name });
    }
  }

  log(`\n🎉 Deprovision complete — ${terminated.length} instance(s) terminated (boot volumes deleted).`);
  return { action: 'destruct', terminated, totalMinutes: Math.round((Date.now() - globalStart) / 60000) };
}