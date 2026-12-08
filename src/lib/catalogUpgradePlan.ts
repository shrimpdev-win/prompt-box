import legacy from './legacy-catalog.json';
import { CATALOG_REVISION } from './catalogMetadata';
import { catalogFingerprint } from './catalogFingerprint';
import type { Library } from './types';

const legacyPrints: Readonly<Record<string, string>> = legacy;

export function needsCatalogUpgrade(library: Library): boolean {
  return (library.catalogRevision ?? 0) < CATALOG_REVISION
    && library.prompts.some(p => Object.prototype.hasOwnProperty.call(legacyPrints, p.id));
}

/** Pure plan. The caller must back up and persist before publishing the result. */
export function planCatalogUpgradeWithSeed(library: Library, now: number, seed: Library): Library | null {
  if (!needsCatalogUpgrade(library)) return null;
  const next: Library = JSON.parse(JSON.stringify(library));
  // Preserve edits even if they still have a bundled ID.
  next.prompts = next.prompts.filter(p => {
    const original = legacyPrints[p.id];
    return p.updatedAt !== 0 || typeof original !== 'string' || original !== catalogFingerprint(p);
  });
  const categoryMap = new Map<string, string>();
  const fold = (s: string) => s.trim().normalize('NFC').toLowerCase();
  for (const category of seed.categories) {
    const found = next.categories.find(c => c.id === category.id)
      ?? next.categories.find(c => fold(c.name) === fold(category.name));
    if (found) categoryMap.set(category.id, found.id);
    else {
      next.categories.push({ ...category, order: next.categories.length });
      categoryMap.set(category.id, category.id);
    }
  }
  const ids = new Set(next.prompts.map(p => p.id));
  for (const prompt of seed.prompts) {
    if (!ids.has(prompt.id)) next.prompts.push({ ...structuredClone(prompt), categoryId: categoryMap.get(prompt.categoryId)!, createdAt: now });
  }
  next.catalogRevision = CATALOG_REVISION;
  return next;
}
