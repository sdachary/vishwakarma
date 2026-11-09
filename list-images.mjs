import { pemToDer, b64 } from './engine/providers/pem.mjs';
import { credentialsFromValues } from './engine/providers/oci-vm.mjs';

const values = {
  tenancyOcid: "ocid1.tenancy.oc1..aaaaaaaaazwpdnnrxmv24iz4d55nzlonpmjguitfxqu5plyexbqowqsimqfa",
  ociUserOcid: "ocid1.user.oc1..aaaaaaaahlxmtblwwneogpw2upza44djru7bdt3vnksrr6jiwmw55gdym7tq",
  ociFingerprint: "43:e2:32:e4:5a:d6:62:df:a0:c7:2b:0f:f9:0e:77:24",
  ociPrivateKey: `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDLvfg0Z1h58Tou
Ow0h8JMeR6Q3tTMLeeDsbYHqekGbXimZr9dby+8s9tWfTA3LzCn5qFB5unHplFV+
NPYhMZU/xdkkMx4iLIfyOIwdftJJF+xSuee6MVbCuCFUzprTNxEBoNgpKBWgw7a+
lnQgPBgk2/99OO5wjB5apTX7NYbpTUOWrUOL2KkFhuqDrZd50+IHqj2hp5lPwBA5
sMW6+Wd0zBrBtCQ+FSnNv2NyC3fMdfzDKA4uRCyxpCdk/NAfJNr/d6YDtLTYwqj+
ewaCEB0RMb43vVLooClBfvruVahLgOpRv/3TspD5yp8hOJRpP7rNsvKGgvabDYkC
3jr+gkQNAgMBAAECggEATVzcA2H+iYccdXN8wBdudX/0jiaitEfaLUxDmXpEsS8n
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
-----END PRIVATE KEY-----`,
  compartment: "ocid1.tenancy.oc1..aaaaaaaaazwpdnnrxmv24iz4d55nzlonpmjguitfxqu5plyexbqowqsimqfa",
  region: "ap-hyderabad-1",
  ad: "Uocm:AP-HYDERABAD-1-AD-1",
  subnet: "ocid1.subnet.oc1.ap-hyderabad-1.aaaaaaaan5d2narzc6o4drsnhbrpqcjaeyauvqj7inwzyh3kewiekeamzbqq",
  sshPubkey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICe+iyfA3auf7ReLgZX70kJPMtp6lB1+4LEs5BINIfop sdachary"
};

async function main() {
  const creds = credentialsFromValues(values);
  const API_VERSION = '20160918';
  const host = (region) => `iaas.${region}.oraclecloud.com`;
  
  async function sha256(bytes) { return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)); }
  async function sign(oci, method, path, hostHeader, body) {
    const der = pemToDer(oci.key);
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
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
  
  const q = new URLSearchParams({
    compartmentId: values.compartment,
    operatingSystem: 'Canonical Ubuntu',
    operatingSystemVersion: '24.04',
    sortBy: 'TIMECREATED',
    sortOrder: 'DESC',
    limit: '20',
  });
  const found = await oci(creds, values.region, 'GET', `/${API_VERSION}/images?${q}`);
  console.log("Images found:", (found.items || []).map(i => ({ id: i.id, name: i.displayName, state: i.lifecycleState, os: i.operatingSystem, version: i.operatingSystemVersion })));
  
  // Also try without version
  const q2 = new URLSearchParams({
    compartmentId: values.compartment,
    operatingSystem: 'Canonical Ubuntu',
    sortBy: 'TIMECREATED',
    sortOrder: 'DESC',
    limit: '20',
  });
  const found2 = await oci(creds, values.region, 'GET', `/${API_VERSION}/images?${q2}`);
  console.log("\nAll Ubuntu images:", (found2.items || []).map(i => ({ id: i.id, name: i.displayName, state: i.lifecycleState, os: i.operatingSystem, version: i.operatingSystemVersion })));
}

main();
