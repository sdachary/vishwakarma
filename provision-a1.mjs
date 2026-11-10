import { credentialsFromValues, ensureResource } from './engine/providers/oci-vm.mjs';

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

const provision = {
  provider: "oci-vm",
  machine_type: "VM.Standard.A1.Flex",
  shape_config: { ocpus: 2, memory_gbs: 12 },
  image: { os: "Canonical Ubuntu", version: "24.04" },
  disk_gb: 50,
  zone_key: "ad",
  ssh_key: "sshPubkey",
  ssh_user: "ubuntu",
  scope_key: "compartment",
  region_key: "region",
  subnet_key: "subnet",
  ports: [22, 8080],
  network_tags: ["vm-a1-oci"],
  http_port: 8080,
  health_path: "/healthz"
};

async function main() {
  try {
    const creds = credentialsFromValues(values);
    console.log("Credentials validated");
    
    const spec = {
      compartment: values.compartment,
      region: values.region,
      ad: values.ad,
      subnet: values.subnet,
      shape: provision.machine_type,
      shapeConfig: provision.shape_config,
      displayName: "oradev-a1",
      serviceId: "vm-a1-oci",
      pubkey: values.sshPubkey,
      startup: `#!/bin/bash
# cloud-init user-data for readiness
apt-get update && apt-get install -y docker.io docker-compose-plugin curl
systemctl enable --now docker
# readiness endpoint
mkdir -p /opt/healthz
echo 'ok' > /opt/healthz/index.html
cd /opt/healthz && python3 -m http.server 8080 &
`
    };
    
    console.log("Launching instance...");
    const result = await ensureResource(creds, provision, spec);
    console.log("Result:", JSON.stringify(result, null, 2));
    
    if (result.instance) {
      console.log("\nInstance created!");
      console.log("OCID:", result.instance.id);
      console.log("State:", result.instance.lifecycleState);
      console.log("Public IP:", result.instance.publicIp || "(pending - check VNIC)");
    }
  } catch (e) {
    console.error("Error:", e.message);
    if (e.response) console.error("Response:", await e.response.text());
    process.exit(1);
  }
}

main();
