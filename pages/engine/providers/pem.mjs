// Shared key plumbing for cloud providers. Both GCP (JWT assertion) and OCI
// (request signing) start from the same customer artifact — an armored RSA PEM
// as the console hands it over — so the parsing lives here once, not once per
// cloud. Providers stay independently shippable: they import this, never each
// other.

/**
 * PEM to raw DER. Handles newlines still escaped as \n (copied out of a JSON
 * key file) and bare base64. Fails fast with a readable error: a corrupted
 * paste should read as "bad key", not as a crypto TypeError three awaits deep
 * or, worse, "the cloud is down".
 */
export function pemToDer(key) {
  const text = String(key || '');
  if (!/-----BEGIN [A-Z ]+-----/.test(text) || !/-----END [A-Z ]+-----/.test(text)) {
    throw new Error('key: not a PEM block — paste the full key including both marker lines');
  }
  const body = text
    .replace(/\\n/g, '\n')
    .replace(/-----[A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  if (body.length < 100) {
    throw new Error('key: PEM body too short — likely truncated on copy');
  }
  try {
    return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  } catch {
    throw new Error('key: not valid base64 — re-copy from the source file');
  }
}

/** Standard base64 of bytes (OCI signatures, digests). */
export function b64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
