import catalogsJson from './catalogs.json';
import { isSampleLanguage, type SampleLanguage } from './catalogMetadata';
import { planSampleLanguageWithCatalog, type SampleLanguageResult } from './sampleLanguagePlan';
import type { Library } from './types';

export { isOriginalSample, isSampleLanguage, SAMPLE_LANGUAGES, type SampleLanguage } from './catalogMetadata';
export type { SampleLanguageResult } from './sampleLanguagePlan';
export const catalogs = catalogsJson as unknown as Record<SampleLanguage, {
  library: Library;
  guide: typeof catalogsJson.ko.guide;
}>;
/** Only replace originals that are still present. Never refill deleted samples. */
export function planSampleLanguage(library: Library, language: SampleLanguage): SampleLanguageResult {
  if (!isSampleLanguage(language)) throw new Error('지원하지 않는 예제 언어예요.');
  return planSampleLanguageWithCatalog(library, language, catalogs[language].library);
}
