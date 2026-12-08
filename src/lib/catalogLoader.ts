import type { SampleLanguage } from './catalogMetadata';
import type { Library } from './types';

const load = {
  en: () => import('./catalog-library-en.json'),
  ko: () => import('./seed-data.json'),
  zh: () => import('./catalog-library-zh.json'),
  ja: () => import('./catalog-library-ja.json'),
};

/** Only browser seeding, migration, and sample-language apply need template bodies. */
export async function loadCatalogLibrary(language: SampleLanguage): Promise<Library> {
  const { default: library } = await load[language]();
  return library as Library;
}
