import catalogGuides from './catalog-guides.json';
import { getSampleTemplateLocale, SAMPLE_LANGUAGES, type SampleLanguage } from './catalogMetadata';
import { catalogFingerprint } from './catalogFingerprint';
import originals from './catalog-originals.json';
import type { Prompt } from './types';

export type CatalogEntry = typeof catalogGuides.ko[number] & { locale: SampleLanguage };
const entries = new Map(SAMPLE_LANGUAGES.map(locale => [locale, catalogGuides[locale].map(entry => ({ ...entry, locale }))]));
export function getCatalogEntries(locale: SampleLanguage = 'ko'): CatalogEntry[] { return entries.get(locale)!; }
export function getCatalogEntry(id: string, locale: SampleLanguage = 'ko'): CatalogEntry | undefined {
  return getCatalogEntries(locale).find(entry => entry.id === id);
}

/** Edited templates must be explained by their actual contents, not an outdated bundled guide. */
export function getPromptCatalogEntry(prompt: Prompt): CatalogEntry | undefined {
  const locale = getSampleTemplateLocale(prompt);
  if (locale) return getCatalogEntry(prompt.id, locale);
  const previous = (originals as Record<string, string>)[prompt.id];
  if (typeof previous === 'string' && previous === catalogFingerprint(prompt)) return getCatalogEntry(prompt.id, 'ko');
  return undefined;
}
