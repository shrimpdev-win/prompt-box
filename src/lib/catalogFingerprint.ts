import type { Prompt } from './types';

const encoder = new TextEncoder();

export function fingerprintText(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of encoder.encode(text)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}

/** FNV-1a over the ordered editable fields, shared byte-for-byte with Rust. */
export function catalogFingerprint(prompt: Prompt): string {
  return fingerprintInCategory(prompt, prompt.categoryId);
}

export function fingerprintInCategory(p: Prompt, categoryId: string): string {
  return fingerprintText(JSON.stringify([
    p.title, p.description, p.usageNote, categoryId, p.tags, p.template,
    p.variables.map(v => [v.name, v.kind, v.options, v.defaultValue, v.description,
      ...(v.rememberLastInput === false ? [false] : [])]),
  ]));
}
