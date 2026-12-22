export type Plan = 'free' | 'pro';
export type Feature = 'capture' | 'search' | 'export' | 'cloudSync' | 'paywall';

export interface Entitlement {
  plan: Plan;
  validUntil?: number;
}

export interface EntitlementSource {
  current(): Entitlement;
}

export const localEntitlements: EntitlementSource = { current: () => ({ plan: 'free' }) };

export const featureFlags: Readonly<Record<Feature, boolean>> = {
  capture: true,
  search: true,
  export: true,
  cloudSync: false,
  paywall: true,
};

const proFeatures = new Set<Feature>(['cloudSync']);

export function effectivePlan(entitlement: Entitlement, now = Date.now()): Plan {
  if (entitlement.validUntil !== undefined && entitlement.validUntil <= now) return 'free';
  return entitlement.plan;
}

export function hasFeature(
  feature: Feature,
  entitlement: Entitlement = localEntitlements.current(),
  flags = featureFlags,
  now = Date.now(),
): boolean {
  return flags[feature] && (!proFeatures.has(feature) || effectivePlan(entitlement, now) === 'pro');
}
