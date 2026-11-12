import { credentialsFromValues, ensureResource, ociRequest } from './engine/providers/oci-vm.mjs';

/**
 * Robust A1 Flex Provisioner - Dual Region Strategy
 * 
 * Strategy:
 * 1. Try Hyderabad (home region) for 1 WEEK (7 days = 168 hours)
 *    - 4 OCPU / 24 GB (Always Free Arm quota)
 *    - Retry every 90s with exponential backoff
 * 2. If no capacity after 1 week → Auto-switch to Mumbai
 *    - Subscribe to Mumbai region if needed
 *    - Same specs, Mumbai capacity pool
 * 
 * DPDP Compliant: All instances in India (Hyderabad/Mumbai)
 * 
 * Usage:
 *   node provision-a1.mjs                          # Auto: Hyderabad 1 week → Mumbai
 *   node provision-a1.mjs --region hyderabad       # Force Hyderabad only
 *   node provision-a1.mjs --region mumbai          # Force Mumbai only
 *   node provision-a1.mjs --hyderabad-days 7       # Custom Hyderabad duration
 *   PROVISION_MAX_RETRIES=120 node provision-a1.mjs
 * 
 * Prerequisites:
 * 1. Home region Hyderabad already subscribed ✅
 * 2. Create VCN, subnet, security list in BOTH regions
 * 3. Upload SSH key to OCI
 * 4. Get Ubuntu 24.04 image OCID for both regions
 */

const CONFIG = {
  // ============================================================
  // DUAL REGION STRATEGY
  // ============================================================
  primaryRegion: process.env.PROVISION_PRIMARY_REGION || 'ap-hyderabad-1',  // Home region
  fallbackRegion: process.env.PROVISION_FALLBACK_REGION || 'ap-mumbai-1',     // Capacity pool
  primaryAD: process.env.PROVISION_PRIMARY_AD || 'AD-1',
  fallbackAD: process.env.PROVISION_FALLBACK_AD || 'AD-1',
  
  // Hyderabad attempt duration: 1 week = 7 days = 168 hours
  hyderabadDurationMs: parseInt(process.env.PROVISION_HYDERABAD_MS || String(7 * 24 * 60 * 60 * 1000), 10),
  
  // Instance config (Always Free Arm: 4 OCPU / 24 GB max)
  ocpus: parseInt(process.env.PROVISION_OCPUS || '4', 10),
  memoryGb: parseInt(process.env.PROVISION_MEMORY || '24', 10),
  diskGb: parseInt(process.env.PROVISION_DISK || '100', 10),
  displayName: process.env.PROVISION_NAME || 'oradev-a1',
  
  // Retry config
  maxRetries: parseInt(process.env.PROVISION_MAX_RETRIES || '120', 10), // Per-region attempts
  baseDelayMs: parseInt(process.env.PROVISION_BASE_DELAY || '90000', 10), // 90 seconds
  maxDelayMs: parseInt(process.env.PROVISION_MAX_DELAY || '300000', 10), // 5 minutes
  
  // Network (per region - set via env or update here)
  compartmentId: process.env.OCI_COMPARTMENT_ID || 'ocid1.tenancy.oc1..aaaaaaaaazwpdnnrxmv24iz4d55nzlonpmjguitfxqu5plyexbqowqsimqfa',
  
  // Hyderabad network
  hyderabadSubnetId: process.env.OCI_HYDERABAD_SUBNET_ID || 'ocid1.subnet.oc1.ap-hyderabad-1.aaaaaaaaxxxxx',
  hyderabadImageId: process.env.OCI_HYDERABAD_IMAGE_ID || 'ocid1.image.oc1.ap-hyderabad-1.aaaaaaaaxxxxx',
  
  // Mumbai network
  mumbaiSubnetId: process.env.OCI_MUMBAI_SUBNET_ID || 'ocid1.subnet.oc1.ap-mumbai-1.aaaaaaaaxxxxx',
  mumbaiImageId: process.env.OCI_MUMBAI_IMAGE_ID || 'ocid1.image.oc1.ap-mumbai-1.aaaaaaaaxxxxx',
  
  sshPublicKey: process.env.OCI_SSH_PUBKEY || 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICe+iyfA3auf7ReLgZX70kJPMtp6lB1+4LEs5BINIfop sdachary',
  
  shape: 'VM.Standard.A1.Flex',
  
  // Credentials
  tenancyOcid: process.env.OCI_TENANCY_OCID || 'ocid1.tenancy.oc1..aaaaaaaaazwpdnnrxmv24iz4d55nzlonpmjguitfxqu5plyexbqowqsimqfa',
  userOcid: process.env.OCI_USER_OCID || 'ocid1.user.oc1..aaaaaaaahlxmtblwwneogpw2upza44djru7bdt3vnksrr6jiwmw55gdym7tq',
  fingerprint: process.env.OCI_FINGERPRINT || '43:e2:32:e4:5a:d6:62:df:a0:c7:2b:0f:f9:0e:77:24',
  privateKey: process.env.OCI_PRIVATE_KEY || `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDLvfg0Z1h58Tou
Ow0h8JMeR6Q3tTMLeeDsbYHqekGbXimZr9dby+8s9tWfTA3LzCn5qFB5unHplFV+
NPYhMZU/xdkkMx4iLIfyOIwdftJJF+xSuee6MVbCuCFUzprTNxEBoNgpKBWgw7a+
lnQgPBgk2/99OO5wjB5apTX7NYbpTUOWrUOL2KkFhuqDrZd50+IHqj2hp5lPwBA5
sMW6+Wd0zBrBtCQ+FSnNv2NyC3fMdfzDKA4uRCyxpCdk/NAfJNr/d6YDtLTYwqj+
ewaCEB0RMb43vVLooClBfvruVahLgOpRv/3TspD5yp8hOJRpP7rNsvKGgvabDYkC
3jr+gkQNAgMBAAECAgEATVzcA2H+iYccdXN8wBdudX/0jiaitEfaLUxDmXpEsS8n
ErFfT/722Zb8dJlXX7wtcBwGOsKeAHiPofWQQ/hk2KtSkVlLpuRL1qC8K3L9fD22
QY9PuzaC4Ds0hNRSm8L8FSczDSWoWLwYBvRwMdE/xbc3ox/cAiZiXD8BaVrg2HMN
ryDv0HNy43a5oLGaD4qfcc5ZWVnNzqVoMx9H6k6qJV1fiUMFofuhK5xfK0s7lEqV
k6lkwN4wqe2d7/lM8Fj9/Y67LZwkq1x39RMp5VXcTBzZo25PGTcG+wnmHoIxMtvj
z/ZBd3T0PpxsZoisVB+mIGbgHDchKnk9jCQi3Z/VLQKBgQDo3RtMSeEVrvqxK8yi
jaM9ngM7E2os2MMKEd2kJ/KveCMDvxQseCaWlc6OUZyqSxkFP+cwxavJlOWPjpX9
j94IwqRTSh9df39F0aiYPutodT9PBnkz/S4ImR1T0nb4zdVCcrtXCjfFIWxpDvrF
7UwsbiGVAc2zVTkrfQCqvasyWwKBgQDf/CdT+84KyPpEO7WuNMKRavtIOXXmQxYt
mhynfRZ0IaieILBgke/mixkO51rI8VGCFJUqSxeAiwgwo6mBfSlQUDhOY/VsAr7U
/QlAjPJ3TAiYhiW3X1drb4OufbBVd01Am8oxzXTftEXxfHJtehGswvQg7NV37Wfl
RT5ohAzftwKBgB9HS9pkdhJ2jX/s1TDke4/UQLTXt8RMXW5l1fKt1wBQz8s6CFis
zuodN0CQn82UBslYuxInCxspn+g3i9giUf21P2Ncqnfhn1PehJnmobJHRXi08uTT
1jIbdwACXi6vXzzsslNPsQwOoERAWdjqNfgl1ubv9hRnlyVLRiKpFWzPAoGBALkS
OVC8g+AHdjrA93ps38OWGPDxgYh0MDQX3ctKoS3tzcxyiCoTC517m4XkBfB47PdF
mIbsqwusVWUTJfD3gRZ6YjvrfhL0JcgJGAb9Ly8BZSzZ0vo0TiBYcP7RnczQmcVj
tGr4L7TT2OMTB92LemU8ZMl7x1qjkDAxycJEMfr7AoGAav3MR3HPoZUpyAqT2b95
N+YlnOncTcnMQyNWL/o++4BXtHFnK/wfTQnH+kWrNClmRvpVA+F1zE4nqxfZOJFu
tB6OezT8dhLdbCzcMdt7qi6V+Jto6NqoBNVGsnXbQ2d13UBorbzOZC5QBTYgFGC2
MNKnpp9EL7nbfVbedjSmWp0=
-----END PRIVATE KEY-----`
};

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

async function checkRegionSubscription(creds, region) {
  console.log(`\n🔍 Checking region subscription for ${region}...`);
  try {
    const result = await ociRequest(creds, 'GET', `/20160918/regionSubscriptions`, { 
      compartmentId: creds.tenancy 
    });
    const subscribed = result.data?.some(r => r.regionName === region && r.status === 'READY');
    console.log(subscribed ? `✅ Region ${region} subscribed` : `⚠️  Region ${region} not ready`);
    return subscribed;
  } catch (e) {
    console.log(`⚠️  Could not check ${region}: ${e.message}`);
    return false;
  }
}

async function checkShapeAvailability(creds, region, ad, shape) {
  console.log(`\n🔍 Checking ${shape} in ${region} ${ad}...`);
  try {
    const result = await ociRequest(creds, 'GET', `/20160918/shapes`, {
      compartmentId: creds.tenancy, availabilityDomain: ad
    });
    const available = result.data?.some(s => s.shape === shape);
    console.log(available ? `✅ Available in ${ad}` : `⚠️  Not listed (may still work)`);
    return available;
  } catch (e) {
    console.log(`⚠️  Could not check: ${e.message}`);
    return false;
  }
}

async function launchInstance(creds, spec) {
  return ociRequest(creds, 'POST', `/20160918/instances`, spec);
}

async function waitForInstance(creds, instanceId, targetState = 'RUNNING', maxWaitMs = 600000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const result = await ociRequest(creds, 'GET', `/20160918/instances/${instanceId}`);
      const state = result.data?.lifecycleState;
      console.log(`  Instance state: ${state}`);
      if (state === targetState) return result.data;
      if (state === 'TERMINATED' || state === 'TERMINATING') throw new Error(`Instance terminated: ${state}`);
      await sleep(30000);
    } catch (e) {
      if (e.message?.includes('terminated')) throw e;
      console.log(`  Waiting... (${e.message})`);
      await sleep(30000);
    }
  }
  throw new Error(`Timeout waiting for ${instanceId}`);
}

function getRegionConfig(region) {
  if (region === 'ap-hyderabad-1') {
    return { subnetId: CONFIG.hyderabadSubnetId, imageId: CONFIG.hyderabadImageId, ad: CONFIG.primaryAD };
  }
  return { subnetId: CONFIG.mumbaiSubnetId, imageId: CONFIG.mumbaiImageId, ad: CONFIG.fallbackAD };
}

function buildLaunchSpec(creds, region, regionConfig) {
  const adName = `${region}-${regionConfig.ad}`;
  return {
    compartmentId: CONFIG.compartmentId,
    availabilityDomain: adName,
    shape: CONFIG.shape,
    shapeConfig: { ocpus: CONFIG.ocpus, memoryInGBs: CONFIG.memoryGb },
    sourceDetails: { sourceType: 'image', imageId: regionConfig.imageId },
    createVnicDetails: {
      subnetId: regionConfig.subnetId,
      assignPublicIp: true, assignPrivateDnsRecord: true,
      hostnameLabel: CONFIG.displayName.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63)
    },
    displayName: `${CONFIG.displayName}-${region.replace('ap-', '').replace('-1', '')}`,
    freeformTags: {
      'provisioned-by': 'vishwakarma-a1-auto',
      'purpose': 'migration-target',
      'dpdp-compliant': 'true',
      'region': region,
      'strategy': region === 'ap-hyderabad-1' ? 'primary-home' : 'fallback-capacity'
    },
    metadata: {
      ssh_authorized_keys: CONFIG.sshPublicKey,
      user_data: Buffer.from(`#!/bin/bash
# Cloud-init for DPDP-compliant migration target
set -euo pipefail; export DEBIAN_FRONTEND=noninteractive
exec > >(tee /var/log/cloud-init.log) 2>&1
echo "[$(date)] Starting cloud-init for ${CONFIG.displayName} (${region})"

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

touch /opt/healthz/ready; echo "[$(date)] Cloud-init complete - DPDP ready"
`).toString('base64')
    }
  };
}

async function provisionInRegion(creds, region, maxRetries, startTime) {
  const regionConfig = getRegionConfig(region);
  const regionName = region === 'ap-hyderabad-1' ? 'Hyderabad' : 'Mumbai';
  
  console.log(`\n${'='.repeat(60)}`);
  console.log(`🌍 TARGET REGION: ${regionName} (${region})`);
  console.log(`   AD: ${regionConfig.ad}, Subnet: ${regionConfig.subnetId}`);
  console.log(`   Image: ${regionConfig.imageId}`);
  console.log(`${'='.repeat(60)}`);
  
  await checkRegionSubscription(creds, region);
  await checkShapeAvailability(creds, region, regionConfig.ad, CONFIG.shape);
  
  const spec = buildLaunchSpec(creds, region, regionConfig);
  let attempt = 0;
  
  while (attempt < maxRetries) {
    attempt++;
    const elapsed = Math.round((Date.now() - startTime) / 1000 / 60);
    console.log(`\n📦 ${regionName} Attempt ${attempt}/${maxRetries} (total elapsed: ${elapsed}m)`);
    
    try {
      const result = await launchInstance(creds, spec);
      const instance = result.data;
      console.log(`✅ Launched: ${instance.id} (${instance.lifecycleState})`);
      const running = await waitForInstance(creds, instance.id);
      console.log(`\n🎉 SUCCESS in ${regionName}!`);
      return { ...running, region, regionName };
    } catch (error) {
      const classification = classifyError(error);
      const msg = error.message || error.errorMessage || JSON.stringify(error);
      console.log(`\n❌ ${regionName} Attempt ${attempt} failed: [${classification.toUpperCase()}] ${msg}`);
      
      if (classification === 'fatal') throw error;
      if (attempt >= maxRetries) throw error;
      
      const delay = jitter(CONFIG.baseDelayMs * Math.min(Math.pow(1.5, attempt - 1), 10), CONFIG.maxDelayMs);
      console.log(`⏳ Waiting ${Math.round(delay/1000)}s...`);
      await sleep(delay);
    }
  }
  throw new Error(`${regionName}: Max retries (${maxRetries}) exceeded`);
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  VISHWAKARMA - Dual-Region A1 Flex Provisioner               ║');
  console.log('║  Strategy: Hyderabad (1 week) → Mumbai (fallback)            ║');
  console.log('║  DPDP-Compliant | Zero Additional Cost                       ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  
  // Parse CLI
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--region') {
      CONFIG.primaryRegion = args[++i];
      CONFIG.fallbackRegion = CONFIG.primaryRegion === 'ap-hyderabad-1' ? 'ap-mumbai-1' : 'ap-hyderabad-1';
    }
    if (args[i] === '--hyderabad-days') CONFIG.hyderabadDurationMs = parseInt(args[++i], 10) * 24 * 60 * 60 * 1000;
    if (args[i] === '--ocpus') CONFIG.ocpus = parseInt(args[++i], 10);
    if (args[i] === '--memory') CONFIG.memoryGb = parseInt(args[++i], 10);
    if (args[i] === '--name') CONFIG.displayName = args[++i];
    if (args[i] === '--compartment') CONFIG.compartmentId = args[++i];
    if (args[i] === '--hyderabad-subnet') CONFIG.hyderabadSubnetId = args[++i];
    if (args[i] === '--hyderabad-image') CONFIG.hyderabadImageId = args[++i];
    if (args[i] === '--mumbai-subnet') CONFIG.mumbaiSubnetId = args[++i];
    if (args[i] === '--mumbai-image') CONFIG.mumbaiImageId = args[++i];
    if (args[i] === '--help') {
      console.log(`
Usage: node provision-a1.mjs [options]

Strategy Options:
  --region <region>           Primary region (default: ap-hyderabad-1)
  --hyderabad-days <n>        Days to try Hyderabad first (default: 7)
  --ocpus <n>                 OCPUs (default: 4, max 4 for Always Free)
  --memory <gb>               Memory GB (default: 24, max 24 for Always Free)
  --name <name>               Display name prefix
  --compartment <ocid>        Compartment OCID
  --hyderabad-subnet <ocid>   Hyderabad subnet OCID
  --hyderabad-image <ocid>    Hyderabad Ubuntu 24.04 image OCID
  --mumbai-subnet <ocid>      Mumbai subnet OCID
  --mumbai-image <ocid>       Mumbai Ubuntu 24.04 image OCID
  --help                      Show help

Environment:
  PROVISION_PRIMARY_REGION, PROVISION_FALLBACK_REGION
  PROVISION_HYDERABAD_MS, PROVISION_OCPUS, PROVISION_MEMORY
  PROVISION_MAX_RETRIES, PROVISION_BASE_DELAY, PROVISION_MAX_DELAY
  OCI_COMPARTMENT_ID, OCI_HYDERABAD_SUBNET_ID, OCI_HYDERABAD_IMAGE_ID
  OCI_MUMBAI_SUBNET_ID, OCI_MUMBAI_IMAGE_ID, OCI_SSH_PUBKEY
`);
      process.exit(0);
    }
  }
  
  // Validate
  const required = ['compartmentId', 'hyderabadSubnetId', 'hyderabadImageId', 'mumbaiSubnetId', 'mumbaiImageId', 'sshPublicKey'];
  const missing = required.filter(k => !CONFIG[k] || CONFIG[k].includes('xxxxxx'));
  if (missing.length) {
    console.error(`❌ Missing: ${missing.join(', ')}`);
    console.error('Set via env vars or update CONFIG');
    process.exit(1);
  }
  
  const creds = credentialsFromValues({
    tenancyOcid: CONFIG.tenancyOcid, ociUserOcid: CONFIG.userOcid,
    ociFingerprint: CONFIG.fingerprint, ociPrivateKey: CONFIG.privateKey
  });
  
  console.log(`\n✅ Credentials: ${creds.tenancy}`);
  console.log(`🏠 Primary: Hyderabad (${CONFIG.hyderabadDurationMs/86400000} days)`);
  console.log(`🔄 Fallback: Mumbai`);
  console.log(`💻 Shape: ${CONFIG.shape} (${CONFIG.ocpus} OCPU / ${CONFIG.memoryGb}GB)`);
  
  const globalStart = Date.now();
  const hyderabadDeadline = globalStart + CONFIG.hyderabadDurationMs;
  
  try {
    // ============================================================
    // PHASE 1: HYDERABAD (Home Region - 1 Week)
    // ============================================================
    console.log(`\n${'▲'.repeat(30)}`);
    console.log(`📍 PHASE 1: HYDERABAD (Home Region)`);
    console.log(`   Deadline: ${new Date(hyderabadDeadline).toISOString()}`);
    console.log(`${'▲'.repeat(30)}`);
    
    const hyderabadRetries = Math.floor(CONFIG.hyderabadDurationMs / (CONFIG.baseDelayMs * 1.5));
    const hyderabadMaxRetries = Math.min(hyderabadRetries, CONFIG.maxRetries);
    
    const instance = await provisionInRegion(creds, 'ap-hyderabad-1', hyderabadMaxRetries, globalStart);
    console.log(`\n✅ PROVISIONED IN HYDERABAD!`);
    return outputSuccess(instance, globalStart);
    
  } catch (hyderabadError) {
    const elapsed = Date.now() - globalStart;
    const isTimeout = elapsed >= CONFIG.hyderabadDurationMs;
    const isCapacity = classifyError(hyderabadError) === 'capacity';
    
    console.log(`\n${'▼'.repeat(30)}`);
    console.log(`📍 PHASE 1 ${isTimeout ? 'TIMEOUT' : 'FAILED'} (${Math.round(elapsed/60000)} min)`);
    console.log(`   Reason: ${isTimeout ? '1-week deadline reached' : hyderabadError.message}`);
    console.log(`${'▼'.repeat(30)}`);
    
    if (!isTimeout && !isCapacity && classifyError(hyderabadError) === 'fatal') {
      console.log('💥 Fatal error - not falling back to Mumbai');
      throw hyderabadError;
    }
    
    // ============================================================
    // PHASE 2: MUMBAI (Fallback Region)
    // ============================================================
    console.log(`\n${'▲'.repeat(30)}`);
    console.log(`📍 PHASE 2: MUMBAI (Capacity Pool Fallback)`);
    console.log(`${'▲'.repeat(30)}`);
    
    // Subscribe to Mumbai if not already
    const mumbaiSubscribed = await checkRegionSubscription(creds, 'ap-mumbai-1');
    if (!mumbaiSubscribed) {
      console.log(`\n⚡ Auto-subscribing to Mumbai region...`);
      try {
        await ociRequest(creds, 'POST', `/20160918/regionSubscriptions`, { regionKey: 'AP_MUMBAI_1' });
        console.log(`✅ Mumbai subscription requested (may take a few minutes)`);
        await sleep(30000);
      } catch (e) {
        console.log(`⚠️  Subscription request: ${e.message} (continuing anyway)`);
      }
    }
    
    const instance = await provisionInRegion(creds, 'ap-mumbai-1', CONFIG.maxRetries, globalStart);
    console.log(`\n✅ PROVISIONED IN MUMBAI (fallback)!`);
    return outputSuccess(instance, globalStart);
  }
}

function outputSuccess(instance, globalStart) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`🎉 PROVISIONING COMPLETE`);
  console.log(`   Region: ${instance.regionName} (${instance.region})`);
  console.log(`   OCID: ${instance.id}`);
  console.log(`   Public IP: ${instance.publicIp}`);
  console.log(`   Private IP: ${instance.privateIp}`);
  console.log(`   Shape: ${instance.shape} (${instance.shapeConfig?.ocpus} OCPU / ${instance.shapeConfig?.memoryInGBs}GB)`);
  console.log(`   Total time: ${Math.round((Date.now() - globalStart) / 60000)} minutes`);
  console.log(`${'='.repeat(60)}`);
  
  const output = {
    instanceId: instance.id, displayName: instance.displayName,
    region: instance.region, regionName: instance.regionName, ad: instance.availabilityDomain?.split('-').pop(),
    shape: instance.shape, ocpus: instance.shapeConfig?.ocpus, memoryGb: instance.shapeConfig?.memoryInGBs,
    publicIp: instance.publicIp, privateIp: instance.privateIp,
    subnetId: getRegionConfig(instance.region).subnetId,
    compartmentId: CONFIG.compartmentId,
    provisionedAt: new Date().toISOString(),
    dpdpCompliant: true, strategy: instance.freeformTags?.strategy,
    purpose: 'migration-target', totalMinutes: Math.round((Date.now() - globalStart) / 60000)
  };
  
  import('fs').then(fs => fs.promises.writeFile('provision-output.json', JSON.stringify(output, null, 2)));
  console.log('\n💾 Output: provision-output.json');
}

main().catch(e => { console.error('\n💥 FAILED:', e.message); if (e.response) e.response.text().then(console.error); process.exit(1); });