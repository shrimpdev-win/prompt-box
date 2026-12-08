// Small localStorage helpers for UI-only state. Every access is guarded:
// storage can be unavailable (private mode, blocked site data) and the app
// must keep working without it.
import type { Prompt } from '../../lib/types';

export type VariableValues = Record<string, Record<string, string>>;
export type ValueOptOuts = Map<string, Set<string>>;

export const INPUT_RESET_KEY = 'promptbox.input-reset.v1';
export const VALUES_STORAGE_KEY = 'promptbox.values.v1';
export const VALUE_OPT_OUTS_STORAGE_KEY = 'promptbox.value-opt-outs.v1';
const FIELD_PREFIX = 'promptbox.value-field.v2:';
let inputScope: string | undefined;

export function useInputScope(generation: string): void {
  inputScope = generation;
}

function policyKey(scope = inputScope): string {
  return scope ? VALUE_OPT_OUTS_STORAGE_KEY + ':' + encodeURIComponent(scope) : VALUE_OPT_OUTS_STORAGE_KEY;
}

function fieldPrefix(scope = inputScope): string {
  return FIELD_PREFIX + encodeURIComponent(scope ?? '') + ':';
}

export function inputFieldKey(id: string, name: string, scope = inputScope): string {
  return fieldPrefix(scope) + JSON.stringify([id, name]);
}

/** Sample scopes before an authoritative backend read, so later scopes are never swept. */
export function storedInputScopes(): Set<string> {
  const scopes = new Set<string>();
  try {
    const storage = window.localStorage;
    const policyPrefix = VALUE_OPT_OUTS_STORAGE_KEY + ':';
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key === VALUES_STORAGE_KEY || key === VALUE_OPT_OUTS_STORAGE_KEY) scopes.add('');
      else if (key?.startsWith(FIELD_PREFIX)) scopes.add(decodeURIComponent(key.slice(FIELD_PREFIX.length).split(':', 1)[0]));
      else if (key?.startsWith(policyPrefix)) scopes.add(decodeURIComponent(key.slice(policyPrefix.length)));
    }
  } catch { /* Any inaccessible scopes are checked on the next backend read. */ }
  return scopes;
}

function scopeFields(storage: Storage, scope = inputScope): string[] {
  const prefix = fieldPrefix(scope);
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

export function isInputStorageKey(key: string): boolean {
  return inputScope !== undefined && (key === policyKey() || key.startsWith(fieldPrefix()) || (!inputScope && key === VALUES_STORAGE_KEY));
}

/** Erase only a generation known to have been replaced. Never sweep a potentially newer generation. */
export function eraseInputScope(scope: string): boolean {
  if (scope === inputScope) return false;
  try {
    const storage = window.localStorage;
    for (const key of scopeFields(storage, scope)) storage.removeItem(key);
    storage.removeItem(policyKey(scope));
    if (!scope) storage.removeItem(VALUES_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage unavailable or full: the value simply isn't remembered.
  }
}

/** Last typed variable values per prompt (promptId → name → value). */
export function loadVariableValues(): VariableValues {
  return tryLoadVariableValues() ?? {};
}

/** null means storage could not be read; callers must retain their in-memory input. */
export function tryLoadVariableValues(): VariableValues | null {
  if (inputScope === undefined) return {};
  try {
    const storage = window.localStorage;
    const out: VariableValues = Object.create(null);
    const legacy = !inputScope && storage.getItem(VALUES_STORAGE_KEY);
    if (legacy) {
      const policy = loadValueOptOuts();
      if (!policy) return null;
      const parsed: unknown = JSON.parse(legacy);
      if (!isRecord(parsed)) return null;
      // If migration could not finish, keep verified older inputs available without rewriting the source.
      for (const [id, fields] of Object.entries(parsed)) {
        if (!isRecord(fields)) continue;
        for (const [name, value] of Object.entries(fields)) {
          if (typeof value === 'string' && !policy.get(id)?.has(name)) (out[id] ??= Object.create(null))[name] = value;
        }
      }
    }
    const prefix = fieldPrefix();
    for (const key of scopeFields(storage)) {
      const ids: unknown = JSON.parse(key.slice(prefix.length));
      if (!Array.isArray(ids) || ids.length !== 2 || !ids.every(id => typeof id === 'string')) return null;
      const [id, name] = ids as [string, string];
      const record = storage.getItem(key);
      if (record === null) continue;
      const value: unknown = JSON.parse(record);
      if (typeof value !== 'string') return null;
      (out[id] ??= Object.create(null))[name] = value;
    }
    return out;
  } catch {
    return null;
  }
}

/** Independent fields are independent writes, even when two windows read the same old snapshot. */
export function saveVariableValues(values: VariableValues, previous: VariableValues): boolean {
  if (inputScope === undefined) return false;
  try {
    const storage = window.localStorage;
    // A partially migrated legacy source must not resurrect fields edited before its retry.
    if (!inputScope && storage.getItem(VALUES_STORAGE_KEY) !== null) return false;
    const policy = loadValueOptOuts();
    for (const id of new Set([...Object.keys(previous), ...Object.keys(values)])) {
      const before = previous[id] ?? Object.create(null);
      const after = values[id] ?? Object.create(null);
      for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const value = Object.prototype.hasOwnProperty.call(after, name) ? after[name] : null;
        if (Object.prototype.hasOwnProperty.call(before, name) && before[name] === value) continue;
        const key = inputFieldKey(id, name);
        if (value === null || policy?.get(id)?.has(name)) storage.removeItem(key);
        else if (!policy) return false;
        else storage.setItem(key, JSON.stringify(value));
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function collectValueOptOuts(prompts: readonly Prompt[]): ValueOptOuts {
  const result: ValueOptOuts = new Map();
  for (const prompt of prompts) {
    for (const spec of prompt.variables) {
      if (spec.rememberLastInput !== false) continue;
      const names = result.get(prompt.id) ?? new Set<string>();
      names.add(spec.name);
      result.set(prompt.id, names);
    }
  }
  return result;
}

export function loadValueOptOuts(scope = inputScope): ValueOptOuts | null {
  try {
    const raw = window.localStorage.getItem(policyKey(scope));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) {
      const result: ValueOptOuts = new Map();
      for (const [id, names] of Object.entries(parsed)) {
        if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) return null;
        result.set(id, new Set(names as string[]));
      }
      return result;
    }
  } catch {
    // The library still supplies the policy if storage cannot be read.
  }
  return null;
}

/** Move v1 bytes once, before enabling edits. A normal edit never rewrites another field. */
export async function migrateLegacyInputs(prompts: readonly Prompt[]): Promise<boolean> {
  try {
    const storage = window.localStorage;
    if (storage.getItem(VALUES_STORAGE_KEY) === null) return true;
    if (!navigator.locks) return false;
    return await navigator.locks.request('promptbox.input-migration.v2', { mode: 'exclusive' }, () => {
      const raw = storage.getItem(VALUES_STORAGE_KEY);
      if (raw === null) return true;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return false;
      const shared = loadValueOptOuts('');
      if (!shared && storage.getItem(policyKey('')) !== null) return false;
      const optedOut = collectValueOptOuts(prompts);
      const ids = new Set(prompts.map(prompt => prompt.id));
      for (const [id, fields] of Object.entries(parsed)) {
        if (!ids.has(id) || !isRecord(fields)) continue;
        for (const [name, value] of Object.entries(fields)) {
          const key = inputFieldKey(id, name, '');
          if (typeof value === 'string' && !optedOut.get(id)?.has(name) && !shared?.get(id)?.has(name) && storage.getItem(key) === null) {
            storage.setItem(key, JSON.stringify(value));
          }
        }
      }
      storage.removeItem(VALUES_STORAGE_KEY);
      return true;
    });
  } catch {
    return false;
  }
}

/** Publish policy before removing any values, so peers can retain their own current input. */
export function publishValueOptOuts(previous: ValueOptOuts | null, next: ValueOptOuts): {
  shared: ValueOptOuts;
  saved: boolean;
} {
  const stored = loadValueOptOuts();
  if (stored === null) {
    try {
      // An unreadable or corrupt policy must never be replaced with a less restrictive one.
      if (window.localStorage.getItem(policyKey()) !== null) return { shared: next, saved: false };
    } catch {
      return { shared: next, saved: false };
    }
  }
  const shared = stored ?? new Map(previous ?? []);
  const before = previous ?? new Map(shared);
  let changed = stored === null;
  for (const id of new Set([...before.keys(), ...next.keys()])) {
    const oldNames = before.get(id) ?? new Set<string>();
    const newNames = next.get(id) ?? new Set<string>();
    const names = new Set(shared.get(id));
    for (const name of oldNames) {
      if (!newNames.has(name)) changed = names.delete(name) || changed;
    }
    for (const name of newNames) {
      if (!oldNames.has(name) && !names.has(name)) {
        names.add(name);
        changed = true;
      }
    }
    if (names.size) shared.set(id, names);
    else shared.delete(id);
  }
  if (!changed) return { shared, saved: true };
  try {
    const data = Object.fromEntries([...shared].map(([id, names]) => [id, [...names]]));
    window.localStorage.setItem(policyKey(), JSON.stringify(data));
    return { shared, saved: true };
  } catch {
    return { shared, saved: false };
  }
}

export function withoutValueFields(
  values: VariableValues,
  fields: ReadonlyMap<string, { has(name: string): boolean }>,
): VariableValues {
  let result = values;
  for (const [id, names] of fields) {
    if (!Object.prototype.hasOwnProperty.call(values, id)) continue;
    const entries = Object.entries(values[id]);
    const kept = entries.filter(([name]) => !names.has(name));
    if (kept.length === entries.length) continue;
    if (result === values) result = Object.assign(Object.create(null), values);
    if (kept.length) result[id] = Object.fromEntries(kept);
    else delete result[id];
  }
  return result;
}
