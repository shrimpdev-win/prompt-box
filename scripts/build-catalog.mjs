import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { categories, compileEntry } from '../catalog/shared.mjs';
import { development } from '../catalog/development.mjs';
import { writing, translation, summary } from '../catalog/communication.mjs';
import { work, study } from '../catalog/work-learning.mjs';
import { marketing, imageCreation } from '../catalog/creative.mjs';
import { localized, compileLocalized } from '../catalog/localized.mjs';

const groups = { dev: development, writing, translation, summary, work, study, marketing, image: imageCreation };
const entries = Object.entries(groups).flatMap(([group, items]) => items.map((item, i) => compileEntry(item, group, i, items)));
const seed = {
  version: 1, catalogRevision: 3, categories, prompts: entries.map(e => e.prompt),
  settings: { theme: 'system', language: 'system', globalShortcut: 'CommandOrControl+Shift+Space', closeToTray: true, hideAfterCopy: false, autoPaste: true },
};
const guide = { revision: 3, entries: entries.map(e => e.guide) };
const catalogs = { ko: { library: seed, guide } };
for (const [locale, source] of Object.entries(localized)) {
  if (source.entries.length !== 40 || source.fields.length !== 8 || source.when.length !== source.entries.length || source.when.some(note => !note.trim())) {
    throw new Error(`Incomplete catalog: ${locale}`);
  }
  for (const [title, goal, steps, outputs, checks] of source.entries) {
    if (!title || !goal || steps.length !== 3 || outputs.length !== 2 || checks.length !== 3) throw new Error(`Incomplete entry: ${locale}/${title}`);
  }
  catalogs[locale] = compileLocalized(source, seed, guide);
}
const previous = JSON.parse(fs.readFileSync(new URL('../catalog/previous-ko.json', import.meta.url), 'utf8'));
function fingerprintText(content) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(content)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}
function fingerprint(p) {
  return fingerprintText(JSON.stringify([p.title, p.description, p.usageNote, p.categoryId, p.tags, p.template,
    p.variables.map(v => [v.name, v.kind, v.options, v.defaultValue, v.description,
      ...(v.rememberLastInput === false ? [false] : [])])]));
}
const originals = Object.fromEntries(previous.prompts.map(p => [p.id, fingerprint(p)]));
const previousFingerprintsPath = new URL('../catalog/previous-fingerprints.json', import.meta.url);
if (fs.existsSync(previousFingerprintsPath)) {
  Object.assign(originals, JSON.parse(fs.readFileSync(previousFingerprintsPath, 'utf8')));
}
// Keep recognizing localized examples that used title-only notes.
for (const [locale, source] of Object.entries(localized)) {
  for (const [index, prompt] of catalogs[locale].library.prompts.entries()) {
    const usageNote = `${source.legacyWhen} ${source.entries[index][0]}`;
    originals[`${prompt.id}/${locale}`] = fingerprint({ ...prompt, usageNote });
  }
}
const uiLocales = Object.fromEntries(Object.entries(catalogs).map(([locale, bundle]) => [locale, {
  categories: bundle.library.categories.map(({ id, name, icon }) => ({ id, name, icon })),
  samples: Object.fromEntries(bundle.library.prompts.map(prompt => [prompt.id, {
    categoryId: prompt.categoryId,
    contentFingerprint: fingerprint(prompt),
    templateFingerprint: fingerprintText(prompt.template),
    templateLength: prompt.template.length,
  }])),
}]));
const catalogGuides = Object.fromEntries(Object.entries(catalogs).map(([locale, bundle]) => [locale, bundle.guide.entries]));
const browserLibraries = Object.entries(localized).map(([locale]) => [`catalog-library-${locale}.json`, catalogs[locale].library]);
let stale = false;
for (const [name, data] of [
  ['seed-data.json', seed], ['catalog-guide.json', guide], ['catalogs.json', catalogs],
  ['catalog-originals.json', originals], ['catalog-ui.json', { revision: seed.catalogRevision, locales: uiLocales }],
  ['catalog-guides.json', catalogGuides],
  ...browserLibraries,
]) {
  const path = fileURLToPath(new URL(`../src/lib/${name}`, import.meta.url));
  const content = `${JSON.stringify(data, null, 2)}\n`;
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(path) || fs.readFileSync(path, 'utf8').replace(/\r\n/g, '\n') !== content) {
      console.error(`${name} is out of date. Run: node scripts/build-catalog.mjs`);
      stale = true;
    }
  } else fs.writeFileSync(path, content);
}
console.log(`${entries.length} prompts: ${Object.entries(groups).map(([key, items]) => `${key} ${items.length}`).join(', ')}`);
if (stale) process.exitCode = 1;
