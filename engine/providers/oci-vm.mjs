// OCI Compute provider. Same interface as gcp-vm (see index.mjs): the worker
// drives both clouds through identical names, so fulfil and decommission never
// branch on provider.
//
// Auth is OCI request signing: RSA-SHA256 over (request-target), date and
// host (+ body hash headers on writes), with keyId {tenancy}/{user}/{fingerprint}.
// Signed in request memory with WebCrypto — the customer's API key follows the
// same rule as GCP's SA key: decrypted for the request, never stored, never
// leaving the Worker except inside a signature.
//
// `creds` is always the CUSTOMER's identity (`{tenancy, user, fingerprint,
// key}`), authorised by them in their own tenancy. Same argument as GCP: no
// operator credential, no shared tenancy, nothing from env.

import { pemToDer, b64 } from './pem.mjs';

const API_VERSION = '20160918';

const host = (region) => `iaas.${region}.oraclecloud.com`;

/**
 * Always-Free shapes and their ceilings. Anything outside these is provider
 * billing on the customer's card — the manifest's option notes say so, and
 * shape_config bounds below are the enforcement.
 */
export const FREE_SHAPES = {
  'VM.Standard.E2.1.Micro': { describe: 'x86, 1 OCPU, 1GB — Always Free, up to 2 instances per tenancy' },
  'VM.Standard.A1.Flex': { maxOcpus: 2, maxMemoryGbs: 12, describe: 'ARM, Always Free within 2 OCPU + 12GB per tenancy (one 2/12 or two 1/6 instances)' },
};

const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

async function sign(oci, method, path, hostHeader, body) {
  const der = pemToDer(oci.key);
  const key = await crypto.subtle.importKey(
    'pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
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
  headers.Authorization = `Signature version="1",keyId="${oci.tenancy}/${oci.user}/${oci.fingerprint}",algorithm="rsa-sha256",headers="${names.join(' ')}",signature="${sig}"`;
  return headers;
}

async function oci(creds, region, method, path, body) {
  const h = host(region);
  const headers = await sign(creds, method, path, h, body);
  const res = await fetch(`https://${h}${path}`, { method, headers, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`oci ${method} ${path}: ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

const OCID = (prefix) => new RegExp(`^ocid1\\.${prefix}\\.[A-Za-z0-9.-]+$`);

// Region-aware signed request, exposed for provision-a1-core (dual-region A1
// provisioner). Same signature as the private oci(): creds {tenancy, user,
// fingerprint, key}, region, method, path, body.
export const ociRequest = oci;

export function credentialsFromValues(values) {
  const get = (k) => (typeof values[k] === 'string' ? values[k].trim() : '');
  const tenancy = get('tenancyOcid');
  const user = get('ociUserOcid');
  const fingerprint = get('ociFingerprint');
  const key = values.ociPrivateKey ?? '';
  if (!OCID('tenancy').test(tenancy)) throw new Error('tenancyOcid: an ocid1.tenancy.… value is required');
  if (!OCID('user').test(user)) throw new Error('ociUserOcid: an ocid1.user.… value is required');
  if (!/^([0-9a-f]{2}:){15}[0-9a-f]{2}$/i.test(fingerprint)) {
    throw new Error('ociFingerprint: the aa:bb:cc:… fingerprint from the API key screen is required');
  }
  pemToDer(key); // throws a readable error on garbage; the key itself is never logged
  return { tenancy, user, fingerprint, key: typeof key === 'string' ? key : String(key) };
}

export function buildSpec(values, provision, naming) {
  const displayName = `${naming.serviceId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20)}-${naming.orderSlug}`.slice(0, 63);
  const compartment = values[provision.scope_key || 'compartment'];
  const ad = values[provision.zone_key || 'ad'];
  return {
    compartment,
    region: values[provision.region_key || 'region'],
    ad,
    // Normalized aliases the worker records from — same values, second names.
    scope: compartment,
    area: ad,
    name: displayName,
    subnet: values[provision.subnet_key],
    shape: provision.machine_type,
    shapeConfig: provision.shape_config || null,
    displayName,
    serviceId: naming.serviceId,
    pubkey: values[provision.ssh_key || 'sshPubkey'],
  };
}

/**
 * Image resolution without pinned OCIDs: Oracle retires images per region, so
 * a manifest-pinned OCID rots. `provision.image` is either an OCID (used as-is)
 * or `{os, version}` (resolved to the newest compatible image at fulfil time).
 */
export async function resolveImage(creds, compartment, region, image) {
  if (typeof image === 'string') return image;
  if (!image || typeof image !== 'object' || !image.os) {
    throw new Error('provision.image: an image OCID or {os, version} to resolve');
  }
  const q = new URLSearchParams({
    compartmentId: compartment,
    operatingSystem: image.os,
    ...(image.version ? { operatingSystemVersion: image.version } : {}),
    sortBy: 'TIMECREATED',
    sortOrder: 'DESC',
    limit: '20',
  });
  const found = await oci(creds, region, 'GET', `/${API_VERSION}/images?${q}`);
  const usable = (found.items || []).find((i) => i.lifecycleState === 'AVAILABLE');
  if (!usable) throw new Error(`provision.image: no AVAILABLE image for ${image.os} ${image.version || ''} in ${region}`.trim());
  return usable.id;
}

export function buildLaunchBody(provision, spec, imageId) {
  const body = {
    availabilityDomain: spec.ad,
    compartmentId: spec.compartment,
    displayName: spec.displayName,
    shape: spec.shape,
    sourceDetails: { sourceType: 'image', imageId },
    createVnicDetails: { subnetId: spec.subnet, assignPublicIp: true },
    metadata: {
      ssh_authorized_keys: spec.pubkey,
      // base64 user_data is what cloud-init consumes on OCI.
      user_data: b64(new TextEncoder().encode(spec.startup)),
    },
    freeformTags: { 'managed-by': 'vishwakarma', service: spec.serviceId },
  };
  if (spec.shapeConfig) {
    body.shapeConfig = { ocpus: spec.shapeConfig.ocpus, memoryInGBs: spec.shapeConfig.memory_gbs };
  }
  return body;
}

export async function launchInstance(creds, provision, spec) {
  const imageId = await resolveImage(creds, spec.compartment, spec.region, provision.image);
  return oci(creds, spec.region, 'POST', `/${API_VERSION}/instances`, JSON.stringify(buildLaunchBody(provision, spec, imageId)));
}

export async function getInstance(creds, compartment, region, ocid) {
  return oci(creds, region, 'GET', `/${API_VERSION}/instances/${encodeURIComponent(ocid)}`);
}

export async function listInstances(creds, compartment, region, displayName) {
  const q = new URLSearchParams({ compartmentId: compartment, displayName, limit: '10' });
  const found = await oci(creds, region, 'GET', `/${API_VERSION}/instances?${q}`);
  return found.items || [];
}

/**
 * Launch unless a live instance with our display name is already there — the
 * same crash-between-call-and-write guard fulfil relies on for GCP. OCI allows
 * duplicate display names, so the lookup is by compartment + name + a
 * non-terminal lifecycle state, not by uniqueness.
 */
export async function ensureInstance(creds, provision, spec) {
  const existing = (await listInstances(creds, spec.compartment, spec.region, spec.displayName))
    .find((i) => !['TERMINATED', 'TERMINATING'].includes(i.lifecycleState));
  if (existing) return { instance: existing, created: false };
  return { instance: await launchInstance(creds, provision, spec), created: true };
}

export async function ensureResource(creds, provision, spec) {
  return ensureInstance(creds, provision, spec);
}

/** No-op by policy, not by omission: the subnet is customer-provided, so its
 * security lists are theirs to own. Touching them would widen our blast radius
 * into networking we were never asked to manage. */
export async function ensureFirewall() {
  return { skipped: true, reason: 'customer subnet security lists are untouched' };
}

/**
 * Terminate the instance; the boot volume goes with it (explicit
 * preserveBootVolume=false). Already-terminated is convergence, not failure.
 */
export async function deleteInstance(creds, compartment, region, ocid) {
  try {
    await oci(creds, region, 'DELETE', `/${API_VERSION}/instances/${encodeURIComponent(ocid)}?preserveBootVolume=false`);
    return { deleted: true, alreadyGone: false };
  } catch (e) {
    if (/\b404\b/.test(String(e)) || String(e).includes('NotFound') || String(e).includes('not found')) {
      return { deleted: false, alreadyGone: true };
    }
    throw e;
  }
}

export async function removeResource(creds, provision, resource) {
  // Firewall cleanup intentionally absent — see ensureFirewall.
  return deleteInstance(creds, resource.project, resource.region || resource.zone, resource.providerRef);
}

/** The OCID is the only stable handle: display names are not unique on OCI. */
export function instanceRef(instance) {
  return instance?.id || null;
}

export async function externalIp(creds, target) {
  // The public IP lives on the VNIC, not the instance: two calls. Best effort —
  // tunnel-mode readiness never needs it, so a failure here must not fail a
  // handover that is otherwise healthy.
  if (target?.instance?.publicIp) return target.instance.publicIp;
  try {
    const q = new URLSearchParams({ compartmentId: target.project, instanceId: target.providerRef, limit: '5' });
    const atts = await oci(creds, target.region, 'GET', `/${API_VERSION}/vnicAttachments?${q}`);
    const vnicId = (atts.items || [])[0]?.vnicId;
    if (!vnicId) return null;
    const vnic = await oci(creds, target.region, 'GET', `/${API_VERSION}/vnics/${encodeURIComponent(vnicId)}`);
    return vnic.publicIp || null;
  } catch {
    return null;
  }
}

export const id = 'oci-vm';
