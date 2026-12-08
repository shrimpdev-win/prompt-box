import { t } from '../../lib/i18n';
import { newId } from '../../lib/id';
import type { VariableSpec } from '../../lib/types';
import type { PromptDraft } from './editorModel';

export const EDITOR_RECOVERY_KEY = 'promptbox.editor-recovery.v1';
const SNAPSHOT_PREFIX = 'promptbox.editor-recovery.v2.';
// Each record is bounded separately. Count UTF-16 units
// because localStorage quotas commonly count two bytes per unit.
export const RECOVERY_MAX_LENGTH = 1_000_000;

export type EditorRecovery =
  | { kind: 'empty' }
  | { kind: 'ready'; draft: PromptDraft }
  | { kind: 'invalid' }
  | { kind: 'unavailable' };

export const recoveryChanged = () => t("다른 창에서 수정한 이력이 있어 복구 초안을 보존했어요.");

export interface RecoverySnapshot {
  recovery: EditorRecovery;
  /** null means empty and undefined means storage was unreadable. */
  record: StoredRecovery | null | undefined;
}
interface StoredRecovery { key: string; raw: string }

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function variable(value: unknown): value is VariableSpec {
  return object(value) && typeof value.name === 'string' &&
    typeof value.kind === 'string' && ['text', 'multiline', 'select'].includes(value.kind) && strings(value.options) &&
    typeof value.defaultValue === 'string' && typeof value.description === 'string' &&
    (value.rememberLastInput === undefined || typeof value.rememberLastInput === 'boolean');
}

function validDraft(value: unknown): value is PromptDraft {
  return object(value) &&
    ['title', 'description', 'usageNote', 'categoryId', 'tagInput', 'template'].every((key) => typeof value[key] === 'string') &&
    strings(value.tags) && Array.isArray(value.variables) && value.variables.every(variable) &&
    object(value.optionsText) && Object.values(value.optionsText).every((item) => typeof item === 'string') &&
    object(value.memory) && Object.values(value.memory).every(variable);
}

export function readEditorRecoverySnapshot(): RecoverySnapshot {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(SNAPSHOT_PREFIX)) keys.push(key);
    }
    // Offer unprocessed drafts one by one, including the previous single-slot format.
    keys.sort().reverse();
    keys.push(EDITOR_RECOVERY_KEY);
    let empty: RecoverySnapshot = { recovery: { kind: 'empty' }, record: null };
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      const snapshot = { recovery: decodeRecovery(raw), record: { key, raw } };
      if (snapshot.recovery.kind !== 'empty') return snapshot;
      if (!empty.record) empty = snapshot;
    }
    return empty;
  } catch {
    return { recovery: { kind: 'unavailable' }, record: undefined };
  }
}

export function readEditorRecovery(): EditorRecovery {
  return readEditorRecoverySnapshot().recovery;
}

function decodeRecovery(raw: string | null): EditorRecovery {
  if (raw === null) return { kind: 'empty' };
  if (raw.length > RECOVERY_MAX_LENGTH) return { kind: 'invalid' };
  try {
    const value: unknown = JSON.parse(raw);
    if (object(value) && value.version === 1 && validDraft(value.draft)) {
      // A complete undo leaves the record on disk without offering an obsolete
      // draft. Only save or explicit discard physically removes the record.
      if (value.changed === false) return { kind: 'empty' };
      return { kind: 'ready', draft: value.draft };
    }
  } catch {
    // Leave corrupt records intact until the user explicitly discards them.
  }
  return { kind: 'invalid' };
}

/** Publish an immutable revision before retiring exactly the one it supersedes.
 * Even two writers that observed the same revision cannot replace each other's new keys. */
export function writeEditorRecovery(draft: PromptDraft, changed = true, expected = readEditorRecoverySnapshot().record):
  { ok: true; record: StoredRecovery } | { ok: false; error: string } {
  try {
    const raw = JSON.stringify({ version: 1, draft, changed });
    if (raw.length > RECOVERY_MAX_LENGTH) {
      return { ok: false, error: t("초안이 커서 최신 복구본을 보관하지 못했어요. 앱을 닫기 전에 저장해 주세요.") };
    }
    if (expected === undefined) return { ok: false, error: recoveryChanged() };
    // A sibling may have superseded our base before this debounce fired.
    // Publish this tab's edits independently and leave the sibling's successor intact.
    const retire = expected && localStorage.getItem(expected.key) === expected.raw;
    const key = SNAPSHOT_PREFIX + Date.now().toString(36).padStart(11, '0') + '.' + newId();
    localStorage.setItem(key, raw);
    if (retire) localStorage.removeItem(expected.key);
    return { ok: true, record: { key, raw } };
  } catch {
    return { ok: false, error: t("이 기기에 최신 복구본을 보관하지 못했어요. 앱을 닫기 전에 저장해 주세요.") };
  }
}

export function clearEditorRecovery(expected = readEditorRecoverySnapshot().record): string | null {
  try {
    if (!expected) return expected === undefined || readEditorRecoverySnapshot().record ? recoveryChanged() : null;
    if (localStorage.getItem(expected.key) !== expected.raw) return recoveryChanged();
    localStorage.removeItem(expected.key);
    return null;
  } catch {
    return t("복구본을 지우지 못했어요. 작성한 내용은 유지했으니 다시 시도해 주세요.");
  }
}
