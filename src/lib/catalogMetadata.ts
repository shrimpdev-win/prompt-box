import uiCatalog from './catalog-ui.json';
import previous from './catalog-originals.json';
import { catalogFingerprint, fingerprintInCategory, fingerprintText } from './catalogFingerprint';
import type { Category, Library, Prompt } from './types';

export const CATALOG_REVISION = uiCatalog.revision;
export const SAMPLE_LANGUAGES = ['en', 'ko', 'zh', 'ja'] as const;
export type SampleLanguage = typeof SAMPLE_LANGUAGES[number];
export function isSampleLanguage(value: unknown): value is SampleLanguage {
  return SAMPLE_LANGUAGES.includes(value as SampleLanguage);
}

type SampleVariant = { contentFingerprint: string; templateFingerprint: string; templateLength: number };
type SampleIdentity = { categoryId: string; variants: Map<SampleLanguage, SampleVariant>; fingerprints: Set<string> };
const samplesById = new Map<string, SampleIdentity>();
const categoryNames = new Map<string, Set<string>>();
export const categoryNameKey = (name: string) => name.trim().normalize('NFC').toLowerCase();

for (const locale of SAMPLE_LANGUAGES) {
  for (const [id, variant] of Object.entries(uiCatalog.locales[locale].samples)) {
    let sample = samplesById.get(id);
    if (!sample) {
      sample = { categoryId: variant.categoryId, variants: new Map(), fingerprints: new Set() };
      samplesById.set(id, sample);
    }
    sample.variants.set(locale, variant);
    sample.fingerprints.add(variant.contentFingerprint);
  }
  for (const { id, name } of uiCatalog.locales[locale].categories) {
    const names = categoryNames.get(id) ?? new Set<string>();
    names.add(categoryNameKey(name));
    categoryNames.set(id, names);
  }
}
for (const [key, fingerprint] of Object.entries(previous)) {
  const [id] = key.split('/');
  samplesById.get(id)?.fingerprints.add(fingerprint);
}

export function getSampleTemplateLocale(prompt: Prompt): SampleLanguage | undefined {
  const sample = samplesById.get(prompt.id);
  if (!sample) return undefined;
  const candidates = [...sample.variants].filter(([, variant]) => variant.templateLength === prompt.template.length);
  if (candidates.length === 0) return undefined;
  const fingerprint = fingerprintText(prompt.template);
  return candidates.find(([, variant]) => variant.templateFingerprint === fingerprint)?.[0];
}

function originalFingerprint(prompt: Prompt, sample: SampleIdentity, localCategoryName?: string): string | undefined {
  if (prompt.updatedAt !== 0) return undefined;
  const current = catalogFingerprint(prompt);
  if (sample.categoryId === prompt.categoryId) return sample.fingerprints.has(current) ? current : undefined;
  // Migration and import can reuse a local category by name. Compare in the bundled category.
  const knownCategory = localCategoryName !== undefined && categoryNames.get(sample.categoryId)?.has(categoryNameKey(localCategoryName));
  if (!knownCategory && !sample.fingerprints.has(current)) return undefined;
  const canonical = fingerprintInCategory(prompt, sample.categoryId);
  return sample.fingerprints.has(current) || sample.fingerprints.has(canonical) ? canonical : undefined;
}

export function isOriginalSample(prompt: Prompt, localCategoryName?: string): boolean {
  const sample = samplesById.get(prompt.id);
  return sample !== undefined && originalFingerprint(prompt, sample, localCategoryName) !== undefined;
}

export function sampleLanguageChange(prompt: Prompt, language: SampleLanguage, localCategoryName?: string): 'changed' | 'unchanged' | 'preserved' | undefined {
  const sample = samplesById.get(prompt.id);
  const target = sample?.variants.get(language);
  if (!sample || !target) return undefined;
  const fingerprint = originalFingerprint(prompt, sample, localCategoryName);
  if (fingerprint === undefined) return 'preserved';
  return fingerprint === target.contentFingerprint ? 'unchanged' : 'changed';
}

/** Settings only needs the count. Personal prompts skip fingerprinting. */
export function countSampleLanguageChanges(library: Library, language: SampleLanguage): number {
  const localNames = new Map(library.categories.map(({ id, name }) => [id, name]));
  let changed = 0;
  for (const prompt of library.prompts) {
    if (sampleLanguageChange(prompt, language, localNames.get(prompt.categoryId)) === 'changed') changed += 1;
  }
  return changed;
}

export function isOriginalSampleCategory(category: Category): boolean {
  return SAMPLE_LANGUAGES.some(locale => uiCatalog.locales[locale].categories.some(
    c => c.id === category.id && c.name === category.name && c.icon === category.icon,
  ));
}
