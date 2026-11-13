#!/usr/bin/env node
/**
 * A1 Flex Provisioner - CLI Entry Point
 * Reads config from file or environment variables
 * Uses shared core module
 */

import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { provisionWithConfig, deprovisionWithConfig } from './engine/provision-a1-core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

async function loadConfig() {
  // Priority: 1. Config file 2. Environment variables 3. Defaults
  let config = {};

  // 1. Try config file
  const configPath = join(__dirname, '..', 'config', 'provision-a1.json');
  try {
    const fileContent = await readFile(configPath, 'utf-8');
    config = JSON.parse(fileContent);
    console.log(`📂 Loaded config from ${configPath}`);
  } catch (e) {
    console.log('📂 No config file found, using environment variables');
  }

  // 2. Override with environment variables
  if (process.env.OCI_TENANCY_OCID) config.oci = config.oci || {};
  if (process.env.OCI_TENANCY_OCID) config.oci.tenancyOcid = process.env.OCI_TENANCY_OCID;
  if (process.env.OCI_USER_OCID) config.oci = config.oci || {}, config.oci.userOcid = process.env.OCI_USER_OCID;
  if (process.env.OCI_FINGERPRINT) config.oci = config.oci || {}, config.oci.fingerprint = process.env.OCI_FINGERPRINT;
  if (process.env.OCI_PRIVATE_KEY) config.oci = config.oci || {}, config.oci.privateKey = process.env.OCI_PRIVATE_KEY;
  if (process.env.OCI_COMPARTMENT_ID) config.oci = config.oci || {}, config.oci.compartmentId = process.env.OCI_COMPARTMENT_ID;

  if (process.env.OCI_HYDERABAD_SUBNET_ID) config.regions = config.regions || {}, config.regions.primary = config.regions.primary || {}, config.regions.primary.subnetId = process.env.OCI_HYDERABAD_SUBNET_ID;
  if (process.env.OCI_HYDERABAD_IMAGE_ID) config.regions = config.regions || {}, config.regions.primary = config.regions.primary || {}, config.regions.primary.imageId = process.env.OCI_HYDERABAD_IMAGE_ID;
  if (process.env.OCI_MUMBAI_SUBNET_ID) config.regions = config.regions || {}, config.regions.fallback = config.regions.fallback || {}, config.regions.fallback.subnetId = process.env.OCI_MUMBAI_SUBNET_ID;
  if (process.env.OCI_MUMBAI_IMAGE_ID) config.regions = config.regions || {}, config.regions.fallback = config.regions.fallback || {}, config.regions.fallback.imageId = process.env.OCI_MUMBAI_IMAGE_ID;

  if (process.env.OCI_SSH_PUBKEY) config.instance = config.instance || {}, config.instance.sshPublicKey = process.env.OCI_SSH_PUBKEY;

  if (process.env.PROVISION_OCPUS) config.instance = config.instance || {}, config.instance.ocpus = parseInt(process.env.PROVISION_OCPUS);
  if (process.env.PROVISION_MEMORY) config.instance = config.instance || {}, config.instance.memoryGb = parseInt(process.env.PROVISION_MEMORY);
  if (process.env.PROVISION_NAME) config.instance = config.instance || {}, config.instance.displayName = process.env.PROVISION_NAME;

  if (process.env.PROVISION_HYDERABAD_DAYS) config.strategy = config.strategy || {}, config.strategy.primaryDurationDays = parseInt(process.env.PROVISION_HYDERABAD_DAYS);
  if (process.env.PROVISION_MAX_RETRIES) config.strategy = config.strategy || {}, config.strategy.maxRetriesPerRegion = parseInt(process.env.PROVISION_MAX_RETRIES);

  return config;
}

function mockEnvForCore(config) {
  // Create a minimal env-like object for the core module
  return {
    // The core module uses its own logging, we just need to pass config
  };
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║  VISHWAKARMA - A1 Flex Provisioner (CLI)                     ║');
  console.log('║  Dual-Region: Hyderabad (1 week) → Mumbai fallback           ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');

  try {
    const destruct = process.argv.includes('--destruct');
    const config = await loadConfig();

    // Validate required fields — destruct only needs credentials (no subnets,
    // images or SSH key: it looks instances up by compartment + display name).
    const required = destruct ? [
      ['oci', 'tenancyOcid', 'Tenancy OCID'],
      ['oci', 'userOcid', 'User OCID'],
      ['oci', 'fingerprint', 'Fingerprint'],
      ['oci', 'privateKey', 'Private Key'],
      ['oci', 'compartmentId', 'Compartment ID'],
      ['instance', 'displayName', 'Instance Display Name']
    ] : [
      ['oci', 'tenancyOcid', 'Tenancy OCID'],
      ['oci', 'userOcid', 'User OCID'],
      ['oci', 'fingerprint', 'Fingerprint'],
      ['oci', 'privateKey', 'Private Key'],
      ['oci', 'compartmentId', 'Compartment ID'],
      ['regions', 'primary', 'subnetId', 'Primary Subnet ID'],
      ['regions', 'primary', 'imageId', 'Primary Image ID'],
      ['regions', 'fallback', 'subnetId', 'Fallback Subnet ID'],
      ['regions', 'fallback', 'imageId', 'Fallback Image ID'],
      ['instance', 'sshPublicKey', 'SSH Public Key']
    ];

    const missing = [];
    for (const req of required) {
      const label = req[req.length - 1];
      let val = config;
      for (const key of req.slice(0, -1)) val = val?.[key];
      if (!val) missing.push(label);
    }

    if (missing.length > 0) {
      console.error('\n❌ Missing required configuration:');
      missing.forEach(m => console.error(`   - ${m}`));
      console.error('\nProvide via:');
      console.error('  1. Config file: config/provision-a1.json');
      console.error('  2. Environment variables (see --help)');
      process.exit(1);
    }

    console.log('\n✅ Configuration validated');
    console.log(`   Tenancy: ${config.oci.tenancyOcid}`);
    if (!destruct) {
      console.log(`   Primary: ${config.regions?.primary?.region || 'ap-hyderabad-1'}`);
      console.log(`   Fallback: ${config.regions?.fallback?.region || 'ap-mumbai-1'}`);
      console.log(`   Shape: ${config.instance?.shape || 'VM.Standard.A1.Flex'} (${config.instance?.ocpus || 4} OCPU / ${config.instance?.memoryGb || 24}GB)`);
    }

    // Simple logging for CLI
    const sendLog = (msg) => console.log(msg);

    // Run provisioning or termination
    const runner = destruct ? deprovisionWithConfig : provisionWithConfig;
    const result = await runner(config, {}, sendLog);

    if (destruct) {
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('🧨 TERMINATION COMPLETE');
      result.terminated.forEach(t => console.log(`   Terminated: ${t.displayName} (${t.id}) in ${t.region}`));
      if (result.terminated.length === 0) console.log('   No live instances found — nothing to do.');
      console.log(`   Total time: ${result.totalMinutes} minutes`);
      console.log('═══════════════════════════════════════════════════════════════');
      return;
    }

    console.log('\n═══════════════════════════════════════════════════════════════');
    console.log('🎉 PROVISIONING COMPLETE');
    console.log(`   Instance: ${result.displayName} (${result.id})`);
    console.log(`   Region: ${result.regionName} (${result.region})`);
    console.log(`   Public IP: ${result.publicIp}`);
    console.log(`   Strategy: ${result.strategy}`);
    console.log(`   Total time: ${result.totalMinutes} minutes`);
    console.log('═══════════════════════════════════════════════════════════════');

    // Save output
    const { writeFile } = await import('fs');
    const output = {
      instanceId: result.id,
      displayName: result.displayName,
      region: result.region,
      regionName: result.regionName,
      ad: result.availabilityDomain?.split('-').pop(),
      shape: result.shape,
      ocpus: result.shapeConfig?.ocpus,
      memoryGb: result.shapeConfig?.memoryInGBs,
      publicIp: result.publicIp,
      privateIp: result.privateIp,
      compartmentId: config.oci.compartmentId,
      provisionedAt: new Date().toISOString(),
      dpdpCompliant: true,
      strategy: result.strategy,
      purpose: 'migration-target',
      totalMinutes: result.totalMinutes
    };
    await writeFile('provision-output.json', JSON.stringify(output, null, 2));
    console.log('\n💾 Output saved to provision-output.json');

  } catch (error) {
    console.error('\n💥 PROVISIONING FAILED:', error.message);
    if (error.response) {
      const text = await error.response.text();
      console.error('Response:', text);
    }
    process.exit(1);
  }
}

main();