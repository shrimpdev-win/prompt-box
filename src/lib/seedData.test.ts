// Consistency checks for the bundled seed library (src/lib/seed-data.json).
// Each rule collects every offending item so one run reports all problems.

import { describe, expect, it } from 'vitest';
import seedJson from './seed-data.json';
import { parseVariables } from './template';
import { CATEGORY_ICONS, type Library } from './types';
import guide from './catalog-guide.json';
import legacy from './legacy-catalog.json';
import { fillTemplate } from './template';

const seed = seedJson as unknown as Library;
const prompts = seed.prompts ?? [];
const categories = seed.categories ?? [];

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) dupes.add(value);
    seen.add(value);
  }
  return [...dupes];
}

describe('seed-data.json', () => {
  it('retires all old prompt IDs and gives every new prompt a complete, traversable workflow', () => {
    expect(prompts.filter(p => Object.prototype.hasOwnProperty.call(legacy, p.id))).toEqual([]);
    expect(seed.catalogRevision).toBe(guide.revision);
    expect(guide.entries.map(e => e.id)).toEqual(prompts.map(p => p.id));
    for (const group of new Set(guide.entries.map(e => e.group))) {
      const entries = guide.entries.filter(e => e.group === group);
      entries.forEach((entry, index) => {
        expect(entry.order).toBe(index);
        expect(entry.previousId).toBe(entries[index - 1]?.id ?? null);
        expect(entry.nextId).toBe(entries[index + 1]?.id ?? null);
        expect(entry.inputs.length).toBeGreaterThan(0);
        expect(entry.outputs.length).toBeGreaterThan(0);
        expect(entry.checks.length).toBeGreaterThanOrEqual(3);
      });
    }
  });

  it('ships five concise essentials per category', () => {
    expect(categories).toHaveLength(8);
    expect(prompts).toHaveLength(40);
    for (const category of categories) {
      expect(prompts.filter(p => p.categoryId === category.id), category.name).toHaveLength(5);
    }
    for (const prompt of prompts) {
      expect(prompt.template.length, prompt.id).toBeLessThanOrEqual(1200);
    }
  });

  it('provides actionable inputs, steps, outputs, gates and handoff in every rendered prompt', () => {
    for (const prompt of prompts) {
      for (const heading of ['역할과 목표', '입력', '수행 절차', '산출물 형식', '완료 기준', '다음 단계 인계']) {
        expect(prompt.template, prompt.id).toContain(`## ${heading}`);
      }
      expect(prompt.variables.every(v => v.description.length > 10), prompt.id).toBe(true);
      const rendered = fillTemplate(prompt.template, Object.fromEntries(prompt.variables.map(v => [v.name, `${v.name} 입력 예시`])));
      expect(parseVariables(rendered), prompt.id).toEqual([]);
      expect(prompt.template.length, prompt.id).toBeLessThan(100_000);
    }
  });
  it('is a version 1 library with valid settings', () => {
    expect(seed.version).toBe(1);
    expect(Array.isArray(seed.categories)).toBe(true);
    expect(Array.isArray(seed.prompts)).toBe(true);
    expect(categories.length).toBeGreaterThan(0);
    expect(['system', 'light', 'dark']).toContain(seed.settings?.theme);
    expect(typeof seed.settings?.globalShortcut).toBe('string');
    expect(typeof seed.settings?.closeToTray).toBe('boolean');
  });

  it('has unique ids', () => {
    expect(duplicates(categories.map((c) => c.id))).toEqual([]);
    expect(duplicates(prompts.map((p) => p.id))).toEqual([]);
    expect([...categories, ...prompts].filter((x) => typeof x.id !== 'string' || !x.id.trim())).toEqual([]);
  });

  it('only uses existing categories', () => {
    const ids = new Set(categories.map((c) => c.id));
    expect(prompts.filter((p) => !ids.has(p.categoryId)).map((p) => `${p.id} → ${p.categoryId}`)).toEqual([]);
  });

  it("lists each prompt's variables exactly as the template uses them, in order", () => {
    const problems = prompts
      .filter((p) => JSON.stringify((p.variables ?? []).map((v) => v.name)) !== JSON.stringify(parseVariables(p.template)))
      .map((p) => ({
        id: p.id,
        variables: (p.variables ?? []).map((v) => v.name),
        template: parseVariables(p.template),
      }));
    expect(problems).toEqual([]);
  });

  it('gives select variables options and a default among them', () => {
    const problems: string[] = [];
    for (const p of prompts) {
      for (const v of p.variables ?? []) {
        if (v.kind !== 'select') continue;
        if (!Array.isArray(v.options) || v.options.length === 0) problems.push(`${p.id}.${v.name}: no options`);
        else if (!v.options.includes(v.defaultValue)) {
          problems.push(`${p.id}.${v.name}: default "${v.defaultValue}" not in options`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('uses well-formed variable specs', () => {
    const problems: string[] = [];
    for (const p of prompts) {
      for (const v of p.variables ?? []) {
        if (!['text', 'multiline', 'select'].includes(v.kind)) problems.push(`${p.id}.${v.name}: kind ${v.kind}`);
        if (!Array.isArray(v.options)) problems.push(`${p.id}.${v.name}: options missing`);
        else if (v.kind !== 'select' && v.options.length > 0) problems.push(`${p.id}.${v.name}: options on ${v.kind}`);
        if (typeof v.defaultValue !== 'string') problems.push(`${p.id}.${v.name}: defaultValue missing`);
        if (typeof v.description !== 'string') problems.push(`${p.id}.${v.name}: description missing`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('passes the backend prompt validation', () => {
    const problems: string[] = [];
    for (const p of prompts) {
      if (typeof p.title !== 'string' || !p.title.trim()) problems.push(`${p.id}: empty title`);
      else if ([...p.title.trim()].length > 200) problems.push(`${p.id}: title over 200 chars`);
      if (typeof p.template !== 'string' || !p.template.trim()) problems.push(`${p.id}: empty template`);
      for (const field of ['description', 'usageNote'] as const) {
        if (typeof p[field] !== 'string') problems.push(`${p.id}: ${field} missing`);
      }
      const tags = p.tags ?? [];
      if (tags.length > 20) problems.push(`${p.id}: more than 20 tags`);
      if (tags.some((t) => typeof t !== 'string' || !t.trim() || t !== t.trim())) {
        problems.push(`${p.id}: untrimmed or empty tag`);
      }
      if (duplicates(tags.map((t) => t.trim().toLowerCase())).length > 0) problems.push(`${p.id}: duplicate tags`);
    }
    expect(problems).toEqual([]);
  });

  it('has valid usage fields and timestamps', () => {
    const problems: string[] = [];
    for (const p of prompts) {
      if (typeof p.favorite !== 'boolean') problems.push(`${p.id}: favorite`);
      if (!Number.isInteger(p.useCount) || p.useCount < 0) problems.push(`${p.id}: useCount`);
      if (p.lastUsedAt !== null && typeof p.lastUsedAt !== 'number') problems.push(`${p.id}: lastUsedAt`);
      if (typeof p.createdAt !== 'number' || typeof p.updatedAt !== 'number') problems.push(`${p.id}: timestamps`);
    }
    expect(problems).toEqual([]);
  });

  it('has valid, uniquely named and ordered categories', () => {
    const problems: string[] = [];
    for (const c of categories) {
      if (!(CATEGORY_ICONS as readonly string[]).includes(c.icon)) problems.push(`${c.id}: icon ${c.icon}`);
      if (typeof c.name !== 'string' || !c.name.trim()) problems.push(`${c.id}: empty name`);
      else if ([...c.name.trim()].length > 40) problems.push(`${c.id}: name over 40 chars`);
      if (typeof c.order !== 'number') problems.push(`${c.id}: order`);
    }
    expect(problems).toEqual([]);
    expect(duplicates(categories.map((c) => c.name.trim().toLowerCase()))).toEqual([]);
    expect(duplicates(categories.map((c) => String(c.order)))).toEqual([]);
  });
});
