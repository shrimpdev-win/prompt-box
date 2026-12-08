import { english } from './locales/en.mjs';
import { chinese } from './locales/zh.mjs';
import { japanese } from './locales/ja.mjs';
import { field, renderInputs } from './shared.mjs';

export const localized = { en: english, zh: chinese, ja: japanese };
export function compileLocalized(source, base, baseGuide) {
  const groups = ['dev', 'writing', 'translation', 'summary', 'work', 'study', 'marketing', 'image'];
  const library = structuredClone(base);
  library.categories.forEach((category, index) => { category.name = source.categories[index]; });
  const guide = structuredClone(baseGuide);
  library.prompts = base.prompts.map((prompt, index) => {
    const groupIndex = Math.floor(index / 5);
    const group = groups[groupIndex];
    const [name, goal, steps, outputs, checks] = source.entries[index];
    const title = `${source.prefixes[groupIndex]} ${String(index % 5).padStart(2, '0')} · ${name}`;
    const example = source.examples[prompt.id];
    const variables = example?.fields ?? source.fields[groupIndex].map(([name, description]) => field(name, description));
    const nextName = index % 5 < 4 ? source.entries[index + 1][0] : undefined;
    const handoff = source.handoff(nextName, outputs[0]);
    const section = (heading, text) => `## ${heading}\n${text}`;
    const bullets = items => items.map(item => `- ${item}`).join('\n');
    const template = [
      `# ${title}`, section(source.headings[0], goal),
      section(source.headings[1], renderInputs(variables, example?.systemInput)),
      source.principles + (group === 'translation' ? '' : ` ${source.replyLanguage}`),
      section(source.headings[2], steps.map((step, i) => `${i + 1}. ${step}`).join('\n')),
      section(source.headings[3], bullets(outputs)), section(source.headings[4], bullets(checks)),
      section(source.headings[5], handoff),
    ].join('\n\n');
    const inputs = [example?.preparation, ...variables.map(v => v.description)].filter(Boolean);
    const tags = [source.categories[groupIndex], source.keywords[groupIndex][index % 5]];
    guide.entries[index] = { ...guide.entries[index], title, phase: name, inputs, outputs, checks, handoff };
    return { ...prompt, title, description: goal, usageNote: source.when[index], tags, template, variables };
  });
  return { library, guide };
}
