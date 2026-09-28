// Generic GCP Compute Engine provider. Every service-specific value comes from
// the manifest's `provision` block, so this file serves every service instead of
// growing an n8n branch. indra's original gcp.js hardcoded the network tag, the
// 5678 port and a 'managed-by: indra-provisioner' label; those are now data.
//
// GCP REST from a Worker: sign a service-account JWT with WebCrypto, no
// googleapis SDK — nothing to install, nothing to keep updated.
//
// `sa` is always the CUSTOMER's service account (`{client_email, private_key}`),
// authorised by them in their own project. There is deliberately no operator SA,
// no shared project, and no GCP_SA_JSON anywhere in this engine — a single
// operator credential across customers is the model this replaced.
// Nothing supplies `sa` yet: the n8n manifest takes the customer's project ID and
// PAT but no service-account input, and no production caller invokes
// createInstance. P1 wires the credential in; until then these exports are
// exercised only by tests. Do not "fix" this by reading an SA from env.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/compute';
const API = 'https://compute.googleapis.com/compute/v1';

const b64url = (input) => {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function accessToken(sa) {
  const der = Uint8Array.from(atob(sa.private_key), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600,
  }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key,
    new TextEncoder().encode(`${head}.${body}`));
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${head}.${body}.${b64url(new Uint8Array(sig))}`,
    }),
  });
  if (!res.ok) throw new Error(`gcp auth failed: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

async function gcp(sa, method, path, body) {
  const token = await accessToken(sa);
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`gcp ${method} ${path}: ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

/**
 * Ingress rule for the service's declared ports. Idempotent: a 409 means the
 * rule already exists, which is the desired state on a re-provision.
 */
export function buildFirewallBody(provision) {
  return {
    name: `allow-${provision.network_tags[0]}`,
    network: 'global/networks/default',
    direction: 'INGRESS',
    targetTags: provision.network_tags,
    allowed: provision.ports.map((p) => ({ IPProtocol: 'tcp', ports: [String(p)] })),
  };
}

export async function ensureFirewall(sa, project, provision) {
  try {
    await gcp(sa, 'POST', `/projects/${project}/global/firewalls`, buildFirewallBody(provision));
  } catch (e) {
    if (!String(e).includes('alreadyExists')) throw e;
  }
}

/** The instance resource, derived entirely from the manifest's provision block. */
export function buildInstanceBody(provision, spec) {
  const zone = spec.zone;
  return {
    name: spec.name,
    machineType: `zones/${zone}/machineTypes/${provision.machine_type}`,
    tags: { items: provision.network_tags },
    // Traceable to the order that caused it, which is what makes an unexpected
    // monthly charge explainable.
    labels: { 'managed-by': 'vishwakarma', service: spec.serviceId },
    disks: [{
      boot: true,
      autoDelete: true,
      type: 'PERSISTENT',
      initializeParams: {
        sourceImage: provision.image,
        diskSizeGb: String(provision.disk_gb),
        diskType: `zones/${zone}/diskTypes/pd-standard`,
      },
    }],
    networkInterfaces: [{
      network: 'global/networks/default',
      accessConfigs: [{ name: 'External NAT', type: 'ONE_TO_ONE_NAT' }],
    }],
    metadata: {
      items: [
        { key: 'startup-script', value: spec.startup },
        { key: 'ssh-keys', value: `${provision.ssh_user}:${spec.pubkey}` },
      ],
    },
  };
}

export async function createInstance(sa, provision, spec) {
  return gcp(sa, 'POST',
    `/projects/${spec.project}/zones/${spec.zone}/instances`,
    buildInstanceBody(provision, spec));
}

export async function getInstance(sa, project, zone, name) {
  return gcp(sa, 'GET', `/projects/${project}/zones/${zone}/instances/${name}`);
}

export function externalIp(instance) {
  return instance?.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP ?? null;
}

/**
 * Readiness, not liveness of the machine. An install can leave the instance
 * RUNNING for many minutes before the app answers, so the VM state is not the
 * gate — this is. `timeoutMs` is a parameter because a slow install should not
 * burn the worker's own request budget.
 */
export async function probeHealth(host, provision, timeoutMs = 8000) {
  if (!host) return false;
  try {
    const url = `http://${host}:${provision.http_port}${provision.health_path}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export const id = 'gcp-vm';
