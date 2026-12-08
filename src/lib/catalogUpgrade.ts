import seed from './seed-data.json';
import { planCatalogUpgradeWithSeed } from './catalogUpgradePlan';
import type { Library } from './types';

export { catalogFingerprint, fingerprintInCategory } from './catalogFingerprint';
export { CATALOG_REVISION } from './catalogMetadata';

/** Pure plan. The caller must back up and persist before publishing the result.
 * Empty/personal-only libraries and already upgraded libraries stay untouched.
 */
export function planCatalogUpgrade(library: Library, now: number): Library | null {
  return planCatalogUpgradeWithSeed(library, now, seed as Library);
}
