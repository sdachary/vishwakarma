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
// Nothing supplies `sa` from the environment: the n8n manifest takes the customer's
// service account as an encrypted order input, and POST /api/order/fulfil decrypts
// it in request memory and passes it in. Do not "fix" this by reading an SA from
// env — that would reintroduce the single operator credential this design removed.

import { pemToDer } from './pem.mjs';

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
  const der = pemToDer(sa.private_key);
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

/**
 * Delete the instance. Idempotent: a machine that is already gone is the
 * desired end state, not an error — a retry after a crash between the GCP
 * call and the KV write must converge, not 502.
 *
 * The boot disk carries autoDelete: true (see buildInstanceBody), so it goes
 * with the instance; the ephemeral external IP is released on delete. Tunnel
 * services never got a firewall rule, so there is nothing else to remove —
 * deleteFirewall covers the day a firewall-mode service ships.
 */
export async function deleteInstance(sa, project, zone, name) {
  try {
    await gcp(sa, 'DELETE', `/projects/${project}/zones/${zone}/instances/${name}`);
    return { deleted: true, alreadyGone: false };
  } catch (e) {
    if (String(e).includes('404') || String(e).includes('not found')) {
      return { deleted: false, alreadyGone: true };
    }
    throw e;
  }
}

/**
 * Best-effort removal of the ingress rule. Only meaningful for firewall-mode
 * services; tunnel mode never creates one and must not touch the project's
 * rules. A missing rule is success — something else already cleaned up.
 */
export async function deleteFirewall(sa, project, provision) {
  if (provision.ingress?.mode === 'tunnel') return { deleted: false, skipped: true };
  const name = `allow-${provision.network_tags[0]}`;
  try {
    await gcp(sa, 'DELETE', `/projects/${project}/global/firewalls/${name}`);
    return { deleted: true };
  } catch (e) {
    if (String(e).includes('404') || String(e).includes('not found')) {
      return { deleted: false, alreadyGone: true };
    }
    throw e;
  }
}

export async function getInstance(sa, project, zone, name) {
  return gcp(sa, 'GET', `/projects/${project}/zones/${zone}/instances/${name}`);
}

export function externalIp(_creds, target) {
  const instance = target?.instance;
  return instance?.networkInterfaces?.[0]?.accessConfigs?.[0]?.natIP ?? null;
}

/**
 * Create the instance unless it is already there.
 *
 * A fulfilment that crashed between the GCP call and the KV write must not build a
 * second VM when an admin retries: a second e2-micro is free, but the orphaned one
 * still bills if the customer's account is off the free tier, and the customer is
 * left with two machines and no idea which is theirs. So the lookup is the check.
 */
export async function ensureInstance(sa, provision, spec) {
  try {
    const existing = await getInstance(sa, spec.project, spec.zone, spec.name);
    return { instance: existing, created: false };
  } catch (e) {
    if (!String(e).includes('404') && !String(e).includes('not found')) throw e;
  }
  return { instance: await createInstance(sa, provision, spec), created: true };
}

/**
 * Readiness, not liveness of the machine. An install can leave the instance
 * RUNNING for many minutes before the app answers, so the VM state is not the
 * gate — this is. `timeoutMs` is a parameter because a slow install should not
 * burn the worker's own request budget.
 *
 * Takes a full URL rather than a host: for a tunnel service the thing to probe is
 * the customer's hostname, which no amount of host arithmetic would produce.
 */
export async function probeUrl(url, timeoutMs = 8000) {
  if (!url) return false;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function probeHealth(host, provision, timeoutMs = 8000) {
  if (!host) return false;
  return probeUrl(`http://${host}:${provision.http_port}${provision.health_path}`, timeoutMs);
}

export const id = 'gcp-vm';

/**
 * Provider interface (see engine/providers/index.mjs): the worker drives every
 * cloud through these names, so fulfil and decommission never branch on
 * provider. Signatures stay native per cloud; the record carries both the
 * human fields (project/zone/instance) and the opaque providerRef.
 */
export function credentialsFromValues(values) {
  const email = typeof values.saEmail === 'string' ? values.saEmail.trim() : '';
  const key = typeof values.saKey === 'string' ? values.saKey : '';
  if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    throw new Error('saEmail: a service-account email is required');
  }
  pemToDer(key); // throws a readable error on garbage; the key itself is never logged
  return { client_email: email, private_key: key };
}

export function buildSpec(values, provision, naming) {
  const svcSlug = naming.serviceId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
  return {
    project: values.project,
    zone: values[provision.zone_key || 'zone'] || values.zone,
    // Normalized aliases the worker records from — same values, second names,
    // so the worker never learns what a zone is called.
    scope: values.project,
    area: values[provision.zone_key || 'zone'] || values.zone,
    region: null,
    // RFC1035: lowercase alphanumerics and hyphens. Service-scoped so two
    // services on one order never share a name.
    name: `${svcSlug}-${naming.orderSlug}`.slice(0, 63),
    serviceId: naming.serviceId,
    pubkey: values[provision.ssh_key || 'sshPubkey'],
  };
}

/** Stable ref stored on the resource record; the delete path reads this back. */
export function instanceRef(instance) {
  return instance?.name || null;
}

export async function ensureResource(creds, provision, spec) {
  // A tunnel service has no ingress rule to create, and no reason to ask
  // for one: it dials out. Skipping is the whole point of the mode.
  if (provision.ingress?.mode !== 'tunnel') {
    await ensureFirewall(creds, spec.project, provision);
  }
  return ensureInstance(creds, provision, spec);
}

export async function removeResource(creds, provision, resource) {
  const result = await deleteInstance(creds, resource.project, resource.zone, resource.instance);
  await deleteFirewall(creds, resource.project, provision);
  return result;
}
