import { categoryNameKey, isOriginalSampleCategory, sampleLanguageChange, type SampleLanguage } from './catalogMetadata';
import type { Library } from './types';

export interface SampleLanguageResult { library: Library; changed: number; preserved: number }

/** Replace only bundled originals that are still present. */
export function planSampleLanguageWithCatalog(library: Library, language: SampleLanguage, target: Library): SampleLanguageResult {
  const next = structuredClone(library);
  const localCategoryNames = new Map(library.categories.map(category => [category.id, category.name]));
  const replacements = new Map(target.prompts.map(prompt => [prompt.id, prompt]));
  const originalIds = new Set<string>();
  let changed = 0;
  let preserved = 0;
  next.prompts = next.prompts.map(prompt => {
    const replacement = replacements.get(prompt.id);
    if (!replacement) return prompt;
    const change = sampleLanguageChange(prompt, language, localCategoryNames.get(prompt.categoryId));
    if (change === undefined || change === 'preserved') { preserved += 1; return prompt; }
    originalIds.add(prompt.id);
    if (change === 'changed') changed += 1;
    return { ...structuredClone(replacement), categoryId: prompt.categoryId, favorite: prompt.favorite, useCount: prompt.useCount,
      lastUsedAt: prompt.lastUsedAt, createdAt: prompt.createdAt, updatedAt: prompt.updatedAt };
  });
  // A bundled category is renamed only if it contains bundled originals.
  if (changed) for (const category of next.categories) {
    const replacement = target.categories.find(item => item.id === category.id);
    if (!replacement || library.prompts.some(p => p.categoryId === category.id && !originalIds.has(p.id))) continue;
    const collision = next.categories.some(c => c.id !== category.id && categoryNameKey(c.name) === categoryNameKey(replacement.name));
    if (isOriginalSampleCategory(category) && !collision) category.name = replacement.name;
  }
  return { library: next, changed, preserved };
}
