/**
 * Capacity-Aware Provisioner with Dry-Run Support
 * Checks OCI capacity before attempting provisioning
 */

import { ociRequest } from './providers/oci-vm.mjs';

export class CapacityAwareProvisioner {
  constructor(config, log) {
    this.config = config;
    this.log = log;
    this.capacityCache = new Map(); // region+shape -> {available, checkedAt, ttl}
  }

  async checkCapacity(creds, region, shape) {
    const key = `${region}:${shape}`;
    const cached = this.capacityCache.get(key);
    if (cached && Date.now() - cached.checkedAt < cached.ttl) {
      this.log(`📊 Capacity cache hit for ${key}: ${cached.available ? 'available' : 'unavailable'}`);
      return cached.available;
    }

    this.log(`🔍 Checking capacity for ${shape} in ${region}...`);
    
    try {
      // Dry-run launch to check capacity (OCI supports dryRun parameter)
      const spec = {
        compartmentId: this.config.oci.compartmentId,
        availabilityDomain: `${region}-AD-1`,
        shape: shape,
        shapeConfig: { ocpus: 1, memoryInGBs: 6 }, // minimal for capacity check
        sourceDetails: { sourceType: 'image', imageId: 'ocid1.image.oc1..dummy' },
        createVnicDetails: { subnetId: 'dummy', assignPublicIp: false },
        displayName: `capacity-check-${Date.now()}`,
        freeformTags: { 'dry-run': 'true', 'purpose': 'capacity-check' }
      };
      
      await ociRequest(this.creds, region, 'POST', `/20160918/instances?dryRun=true`, JSON.stringify(spec));
      this.capacityCache.set(key, { available: true, checkedAt: Date.now(), ttl: 900000 });
      this.log(`✅ Capacity available for ${shape} in ${region}`);
      return true;
    } catch (e) {
      const available = !this.isCapacityError(e);
      const ttl = available ? 900000 : 300000; // 15 min if available, 5 min if not
      this.capacityCache.set(key, { available, checkedAt: Date.now(), ttl });
      
      if (!available) {
        this.log(`❌ No capacity for ${shape} in ${region}: ${e.message}`);
      }
      return available;
    }
  }

  isCapacityError(error) {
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
    
    const code = error?.code || error?.opcRequestId || '';
    const message = (error?.message || error?.errorMessage || '').toLowerCase();
    
    if (CAPACITY_ERROR_CODES.some(c => code.includes(c))) return true;
    if (CAPACITY_ERROR_MESSAGES.some(m => message.includes(m))) return true;
    if (error?.status === 429 || error?.status === 503) return true;
    return false;
  }

  async waitForCapacity(creds, region, shape, maxWaitMs = 3600000) {
    const start = Date.now();
    this.log(`⏳ Waiting for capacity for ${shape} in ${region}...`);
    
    while (Date.now() - start < maxWaitMs) {
      if (await this.checkCapacity(creds, region, shape)) {
        this.log(`✅ Capacity now available for ${shape} in ${region}`);
        return true;
      }
      this.log(`⏳ No capacity for ${shape} in ${region}, waiting 5 min...`);
      await new Promise(resolve => setTimeout(resolve, 300000)); // 5 min
    }
    
    this.log(`❌ Timeout waiting for capacity for ${shape} in ${region}`);
    return false;
  }
}