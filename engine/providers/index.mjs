// Provider registry. The engine's entire capability surface: a service may only
// require a provider listed here, so a new service cannot reach a capability the
// engine has not implemented.
//
// The list is the guardrail, so it is deliberately short. vishwakarma's existing
// OCI path is not here — it delegates to GitHub Actions → terraform, which is a
// different kind of provider and should be added as one when the OCI service is
// onboarded, not smuggled in as a special case.

import * as gcpVm from './gcp-vm.mjs';
import * as script from './script.mjs';

export const PROVIDERS = { 'gcp-vm': gcpVm, script };

export const IDS = Object.keys(PROVIDERS);

export function get(name) {
  const provider = PROVIDERS[name];
  if (!provider) throw new Error(`unknown provider: ${name}`);
  return provider;
}
