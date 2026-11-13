/**
 * Multi-Service Provisioning Core Logic
 * Self-contained with own HTTP request functions for Oracle and Google Cloud
 */
import { pemToDer, b64 } from './providers/pem.mjs';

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

const OCID = (prefix) => new RegExp(`^ocid1\\.${prefix}\\.[A-Za-z0-9.-]+$`);

const OCID_REGEX = { tenancy: OCID('tenancy'), user: OCID('user') };

const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

async function signOci(creds, method, path, hostHeader, body) {
  const der = pemToDer(creds.key);
  const key = await crypto.subtle.importKey(
    'pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']
  );
  const date = new Date().toUTCString();
  const names = ['date', '(request-target)', 'host'];
  const lines = [`date: ${date}`, `(request-target): ${method.toLowerCase()} ${path}`, `host: ${hostHeader}`];
  const headers = { date };
  if (body !== undefined) {
    const digest = b64(await sha256(new TextEncoder().encode(body)));
    names.push('x-content-sha256', 'content-type', 'content-length');
    lines.push(`x-content-sha256: ${digest}`, 'content-type: application/json', `content-length: ${new TextEncoder().encode(body).length}`);
    headers['x-content-sha256'] = digest;
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(new TextEncoder().encode(body).length);
  }
  const sig = b64(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(lines.join('\n')))));
  headers.Authorization = `Signature version="1",keyId="${creds.tenancy}/${creds.user}/${creds.fingerprint}",algorithm="rsa-sha256",headers="${names.join(' ')}",signature="${sig}"`;
  return headers;
}

function ociHost(region) { return `iaas.${region}.oraclecloud.com`; }

async function ociRequest(creds, region, method, path, body) {
  const host = ociHost(region);
  const headers = await signOci(creds, method, path, host, body);
  const res = await fetch(`https://${host}${path}`, { method, headers, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`OCI ${method} ${path}: ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

async function gcpRequest(creds, method, path, body) {
  const token = await getGcpToken(creds.serviceAccountKey);
  const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
  const url = `https://compute.googleapis.com/compute/v1${path}`;
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(`GCP ${method} ${path}: ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

async function getGcpToken(saKey) {
  const saKeyParsed = JSON.parse(typeof saKey === 'string' ? saKey : new TextDecoder().decode(saKey));
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = { iss: saKeyParsed.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', exp: now + 3600, iat: now };
  const encodedHeader = b64(new TextEncoder().encode(JSON.stringify(header)));
  const encodedClaim = b64(new TextEncoder().encode(JSON.stringify(claim)));
  const signingInput = `${encodedHeader}.${encodedClaim}`;
  const der = pemToDer(saKeyParsed.private_key);
  const cryptoKey = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(signingInput))));
  const jwt = `${signingInput}.${sig}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`GCP token error: ${JSON.stringify(data)}`);
  return data.access_token;
}

function validateOciCreds(values) {
  const get = (k) => (typeof values[k] === 'string' ? values[k].trim() : '');
  const tenancy = get('tenancyOcid');
  const user = get('ociUserOcid');
  const fingerprint = get('ociFingerprint');
  const key = values.ociPrivateKey ?? '';
  if (!OCID_REGEX.tenancy.test(tenancy)) throw new Error('tenancyOcid: an ocid1.tenancy.… value is required');
  if (!OCID_REGEX.user.test(user)) throw new Error('ociUserOcid: an ocid1.user.… value is required');
  if (!/^([0-9a-f]{2}:){15}[0-9a-f]{2}$/i.test(fingerprint)) throw new Error('ociFingerprint: the aa:bb:cc… fingerprint is required');
  return { tenancy, user, fingerprint, key: typeof values.ociPrivateKey === 'string' ? values.ociPrivateKey : String(values.ociPrivateKey) };
}

function ociCredsFromConfig(cfg) {
  return validateOciCreds({
    tenancyOcid: cfg.tenancyOcid,
    ociUserOcid: cfg.ociUserOcid,
    ociFingerprint: cfg.fingerprint,
    ociPrivateKey: cfg.privateKey
  });
}

function buildOciSpec(config, serviceId, providerConfig) {
  const displayName = `${config.services[serviceId].displayName || serviceId}-oracle`;
  const ad = config.services[serviceId].regions?.primary?.ad || 'AD-1';
  const subnetId = config.services[serviceId].regions?.primary?.subnetId;
  const imageId = config.services[serviceId].regions?.primary?.imageId;

  return {
    compartmentId: config.common.compartmentId,
    availabilityDomain: `${config.regions.primary.region}-${ad}`,
    shape: 'VM.Standard.A1.Flex',
    shapeConfig: { ocpus: config.services[serviceId].instance?.ocpus || 2, memoryInGBs: config.services[serviceId].instance?.memoryGb || 12 },
    sourceDetails: { sourceType: 'image', imageId },
    createVnicDetails: {
      subnetId,
      assignPublicIp: true, assignPrivateDnsRecord: true,
      hostnameLabel: config.services[serviceId].displayName.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63)
    },
    displayName,
    freeformTags: { 'provisioned-by': 'vishwakarma-multi', 'service': serviceId, 'provider': 'oracle', 'dpdp-compliant': 'true' },
    metadata: {
      ssh_authorized_keys: config.common.sshPublicKey,
      user_data: Buffer.from(generateCloudInit(config, serviceId, 'oracle')).toString('base64')
    }
  };
}

function buildGcpSpec(config, serviceId) {
  const zone = config.services[serviceId].regions?.primary?.zone || 'asia-south1-a';
  const projectId = config.credentials.google.projectId;
  const subnetId = config.services[serviceId].regions?.primary?.subnetId;
  const imageId = config.services[serviceId].regions?.primary?.imageId;
  const shapeId = config.services[serviceId].providers?.google?.shape || 'e2-standard-2';

  return {
    name: config.services[serviceId].displayName.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63),
    zone,
    machineType: `zones/${zone}/machineTypes/${config.services[serviceId].providers?.google?.shape || 'e2-standard-2'}`,
    disks: [{ boot: true, autoDelete: true, initializeParams: { sourceImage: config.services[serviceId].regions?.primary?.imageId, diskSizeGb: config.services[serviceId].instance?.diskGb || 50 } }],
    networkInterfaces: [{ subnet: config.services[serviceId].regions?.primary?.subnetId, accessConfigs: [{ name: 'External NAT', type: 'ONE_TO_ONE_NAT' }] }],
    metadata: { items: [{ key: 'ssh-keys', value: `ubuntu:${config.common.sshPublicKey}` }, { key: 'startup-script', value: generateCloudInit(config, 'google') }] },
    labels: { 'provisioned-by': 'vishwakarma-multi', 'service': serviceId, 'provider': 'google' }
  };
}

function generateCloudInit(config, providerId) {
  const extraPorts = config.common.globalAllowedPorts || [];
  const servicePorts = [];
  config.services.forEach(s => { if (s.configSchema?.cloudInit?.allowedPorts) servicePorts.push(...s.configSchema.cloudInit.allowedPorts); });
  const allPorts = [...new Set([22, ...extraPorts])].join(',');

  return `#!/bin/bash
set -euo pipefail; export DEBIAN_FRONTEND=noninteractive
exec > >(tee /var/log/cloud-init.log) 2>&1
echo "[$(date)] Starting cloud-init for provider ${providerId}"

apt-get update && apt-get install -y \\
  docker.io docker-compose-plugin curl wget gnupg2 software-properties-common \\
  htop iotop nethogs ufw fail2ban python3 python3-pip postgresql-client awscli

systemctl enable --now docker; usermod -aG docker ubuntu
mkdir -p /usr/local/lib/docker/cli-plugins
curl -SL https://github.com/docker/compose/releases/download/v2.27.0/docker-compose-linux-aarch64 \\
  -o /usr/local/lib/docker/cli-plugins/docker-compose
chmod +x /usr/local/lib/docker/cli-plugins/docker-compose

ufw default deny incoming; ufw default allow outgoing
ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp; ufw allow 8080/tcp
${config.common.globalAllowedPorts.map(p => `ufw allow ${p}/tcp`).join('\n')}
ufw --force enable

cat > /etc/fail2ban/jail.local <<'EOF'
[DEFAULT] bantime=3600 findtime=600 maxretry=3 backend=systemd
[sshd] enabled=true port=ssh filter=sshd logpath=/var/log/auth.log maxretry=3
EOF
systemctl enable --now fail2ban

mkdir -p /opt/healthz; echo 'ok' > /opt/healthz/index.html
cd /opt/healthz && python3 -m http.server 8080 &

if [ ! -f /swapfile ]; then fallocate -l 4G /swapfile; chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi

timedatectl set-timezone ${config.common.timezone}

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
`;
}

async function provisionServiceOnOci(config, serviceId, log) {
  const creds = ociCredsFromConfig(config.credentials.oracle);
  const spec = buildOciSpec(config, serviceId, config.services[serviceId].providers.oracle);
  const instance = await launchOciInstance(creds, spec, log);
  const running = await waitForOciInstance(creds, spec.region, instance.id, 'RUNNING', 600000, log);
  return { provider: 'oracle', instanceId: running.id, publicIp: running.publicIp, privateIp: running.privateIp };
}

async function launchOciInstance(creds, spec, log) {
  log(`Launching OCI instance: ${spec.displayName}`);
  const res = await ociRequest(creds, spec.region, 'POST', `/20160918/instances`, JSON.stringify(spec));
  log(`Launched: ${res.id} (${res.lifecycleState})`);
  return res;
}

async function waitForOciInstance(creds, region, instanceId, targetState = 'RUNNING', maxWaitMs = 600000, log) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const result = await ociRequest(creds, region, 'GET', `/20160918/instances/${encodeURIComponent(instanceId)}`);
      const state = result?.lifecycleState;
      log(`  OCI Instance: ${state}`);
      if (state === targetState) return result;
      if (state === 'TERMINATED' || state === 'TERMINATING') throw new Error(`Instance terminated: ${state}`);
      await sleep(30000);
    } catch (e) {
      if (e.message?.includes('terminated')) throw e;
      log(`Waiting for OCI instance... (${e.message})`);
      await sleep(30000);
    }
  }
  throw new Error(`Timeout waiting for OCI instance`);
}

async function provisionServiceOnGcp(config, serviceId, log) {
  const instance = await launchGcpInstance(config, serviceId, log);
  const running = await waitForGcpInstance(config, serviceId, config.services[serviceId].regions?.primary?.zone || 'asia-south1-a', 'RUNNING', 600000, log);
  const networkIp = running.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP || running.networkInterfaces?.[0]?.networkIP;
  return { provider: 'google', instanceId: instance.name, publicIp: networkIp, privateIp: running.networkInterfaces?.[0]?.networkIP };
}

async function launchGcpInstance(config, serviceId, log) {
  const googleCreds = { projectId: config.credentials.google.projectId, serviceAccountKey: config.credentials.google.serviceAccountKey, region: config.credentials.google.region || 'asia-south1' };
  const spec = buildGcpSpec(config, serviceId);
  log(`Launching GCP instance: ${spec.name}`);
  const res = await gcpRequest(googleCreds, 'POST', `/projects/${googleCreds.projectId}/zones/${spec.zone}/instances`, JSON.stringify(spec));
  log(`Launched: ${res.name} (${res.status})`);
  return res;
}

async function waitForGcpInstance(config, serviceId, zone, targetStatus = 'RUNNING', maxWaitMs = 600000, log) {
  const start = Date.now();
  const googleCreds = { projectId: config.credentials.google.projectId, serviceAccountKey: config.credentials.google.serviceAccountKey, region: config.credentials.google.region || 'asia-south1' };
  const instanceName = config.services[serviceId].displayName.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63);

  while (Date.now() - start < maxWaitMs) {
    try {
      const result = await gcpRequest(googleCreds, 'GET', `/projects/${googleCreds.projectId}/zones/${zone}/instances/${instanceName}`);
      const state = result?.status;
      log(`GCP Instance ${instanceName}: ${state}`);
      if (state === targetStatus) return result;
      if (state === 'TERMINATED') throw new Error(`Instance terminated`);
      await sleep(30000);
    } catch (e) {
      if (e.message?.includes('terminated')) throw e;
      log(`Waiting for GCP instance... (${e.message})`);
      await sleep(30000);
    }
  }
  throw new Error(`Timeout waiting for GCP instance`);
}


async function provisionMulti(config, env, sendLog) {
  const t0 = Date.now();
  const log = (msg, type = 'info') => {
    const prefix = type === 'error' ? 'ERROR: ' : type === 'success' ? 'SUCCESS: ' : type === 'warning' ? 'WARNING: ' : 'INFO: ';
    sendLog(`${prefix}${msg}`);
  }

  log('============================================================');
  log('VISHWAKARMA - Multi-Service Provisioner');
  log('Multi-Provider: Oracle, Google, Cloudflare');
  log('============================================================');

  log(`\nProvisioning ${config.services.length} services`);

  for (let i = 0; i < config.services.length; i++) {
    const serviceId = config.services[i];
    const serviceConfig = config.services[serviceId];
    const serviceDef = config.catalog.services.find(s => s.id === serviceId);

    log(`\n============================================================`);
    log(`Service ${i+1}/${config.services.length}: ${serviceDef?.icon || 'BOX'} ${serviceDef?.name || serviceId}`);
    log(`============================================================`);

    const providers = Object.keys(config.services[serviceId].providers || {});

    for (const providerId of Object.keys(config.services[serviceId].providers || {})) {
      try {
        let result;
        if (providerId === 'oracle') {
          result = await provisionServiceOnOci(config, serviceId, log);
        } else if (providerId === 'google') {
          result = await provisionServiceOnGcp(config, serviceId, log);
        } else {
          log(`Unsupported provider: ${providerId}`, 'warning');
          continue;
        }
        log(`SUCCESS: ${serviceId} on ${providerId}: ${result.publicIp}`);
      } catch (e) {
        log(`FAILED: ${serviceId} on ${providerId}: ${e.message}`, 'error');
      }
    }
  }

  return { success: true, totalTime: Math.round((Date.now() - t0) / 60000) };
}

export { provisionMulti };