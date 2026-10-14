// Provider registry. The engine's entire capability surface: a service may only
// require a provider listed here, so a new service cannot reach a capability the
// engine has not implemented.
//
// The list is the guardrail, so it is deliberately short. The retired OCI path
// delegated to GitHub Actions → terraform; oci-vm below is its in-worker
// replacement, driven through the same interface as gcp-vm so the worker never
// branches on provider.

import * as gcpVm from './gcp-vm.mjs';
import * as ociVm from './oci-vm.mjs';
import * as script from './script.mjs';
import * as guide from './guide.mjs';

export const PROVIDERS = { 'gcp-vm': gcpVm, 'oci-vm': ociVm, script, guide };

export const IDS = Object.keys(PROVIDERS);

export function get(name) {
  const provider = PROVIDERS[name];
  if (!provider) throw new Error(`unknown provider: ${name}`);
  return provider;
}
