import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyDraft, setTemplate, setVariableOptionsText, updateVariable } from './editorModel';
import { clearEditorRecovery, EDITOR_RECOVERY_KEY, readEditorRecovery, readEditorRecoverySnapshot, RECOVERY_MAX_LENGTH, writeEditorRecovery } from './editorRecovery';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('editor recovery storage', () => {
  it.each(['legacy', 'current'] as const)('preserves a concurrent write between comparison and deletion of a %s record', format => {
    const initial = { ...emptyDraft('c'), title: 'old' };
    const next = { ...initial, title: 'other tab' };
    if (format === 'legacy') localStorage.setItem(EDITOR_RECOVERY_KEY, JSON.stringify({ version: 1, draft: initial }));
    else writeEditorRecovery(initial);
    const previous = readEditorRecoverySnapshot().record!;
    const read = Storage.prototype.getItem;
    const observer = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(function (this: Storage, key) {
      const observed = read.call(this, key);
      expect(key).toBe(previous.key);
      expect(writeEditorRecovery(next, true, previous).ok).toBe(true);
      return observed;
    });
    expect(clearEditorRecovery(previous)).toBeNull();
    observer.mockRestore();
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: next });
  });

  it('retains both drafts when two writers publish from the same observed revision', () => {
    const initial = { ...emptyDraft('c'), title: 'shared' };
    writeEditorRecovery(initial);
    const previous = readEditorRecoverySnapshot().record!;
    const read = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(function (this: Storage, key) {
      const observed = read.call(this, key);
      expect(writeEditorRecovery({ ...initial, title: 'other' }, true, previous).ok).toBe(true);
      return observed;
    });
    expect(writeEditorRecovery({ ...initial, title: 'current' }, true, previous).ok).toBe(true);
    const offeredTitles = [];
    for (let i = 0; i < 2; i++) {
      const offered = readEditorRecoverySnapshot();
      expect(offered.recovery.kind).toBe('ready');
      if (offered.recovery.kind === 'ready') offeredTitles.push(offered.recovery.draft.title);
      expect(clearEditorRecovery(offered.record)).toBeNull();
    }
    expect(offeredTitles.sort()).toEqual(['current', 'other']);
    expect(readEditorRecovery()).toEqual({ kind: 'empty' });
  });

  it('keeps both editors recoverable when a delayed edit starts after its shared base was retired', () => {
    const initial = { ...emptyDraft('c'), title: 'legacy' };
    localStorage.setItem(EDITOR_RECOVERY_KEY, JSON.stringify({ version: 1, draft: initial }));
    const base = readEditorRecoverySnapshot().record!;
    const first = writeEditorRecovery({ ...initial, title: 'first' }, true, base);
    expect(first.ok).toBe(true);
    const delayed = writeEditorRecovery({ ...initial, title: 'delayed' }, true, base);
    expect(delayed.ok).toBe(true);
    if (!first.ok) throw new Error('missing first snapshot');
    expect(clearEditorRecovery(first.record)).toBeNull();
    expect(readEditorRecovery()).toMatchObject({ kind: 'ready', draft: { title: 'delayed' } });
  });
  it('round-trips incomplete text and variable settings that temporarily disappeared', () => {
    let draft = setTemplate({ ...emptyDraft('missing-category'), title: '  작업 중  ', tagInput: '미완성 태그' }, '{{톤}}');
    draft = updateVariable(draft, '톤', { kind: 'select', defaultValue: '친근하게' });
    draft = setVariableOptionsText(draft, '톤', '친근하게, ');
    draft = setTemplate(draft, '{{톤');
    expect(writeEditorRecovery(draft)).toMatchObject({ ok: true });
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft });
  });

  it.each(['{broken', JSON.stringify({ version: 2, draft: emptyDraft('c') }), JSON.stringify({ version: 1, draft: { title: 'bad' } })])(
    'keeps malformed or future records until explicit discard: %s', (raw) => {
      localStorage.setItem(EDITOR_RECOVERY_KEY, raw);
      expect(readEditorRecovery()).toEqual({ kind: 'invalid' });
      expect(localStorage.getItem(EDITOR_RECOVERY_KEY)).toBe(raw);
      expect(clearEditorRecovery()).toBeNull();
      expect(readEditorRecovery()).toEqual({ kind: 'empty' });
    },
  );

  it('rejects oversized snapshots without evicting the last recoverable draft', () => {
    const previous = { ...emptyDraft('c'), title: '보존할 내용' };
    writeEditorRecovery(previous);
    expect(writeEditorRecovery({ ...previous, template: '가'.repeat(RECOVERY_MAX_LENGTH) })).toMatchObject({ ok: false, error: expect.stringContaining('초안이 커서') });
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: previous });
  });

  it('rejects malformed variable kinds instead of coercing them into valid strings', () => {
    const draft = setTemplate(emptyDraft('c'), '{{입력}}');
    const raw = JSON.stringify({ version: 1, draft: { ...draft, variables: [{ ...draft.variables[0], kind: ['text'] }] } });
    localStorage.setItem(EDITOR_RECOVERY_KEY, raw);
    expect(readEditorRecovery()).toEqual({ kind: 'invalid' });
    expect(localStorage.getItem(EDITOR_RECOVERY_KEY)).toBe(raw);
  });

  it('reports quota and read/delete failures without claiming success', () => {
    const draft = { ...emptyDraft('c'), title: '이전 초안' };
    writeEditorRecovery(draft);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(writeEditorRecovery({ ...draft, title: '새 입력' })).toMatchObject({ ok: false, error: expect.stringContaining('보관하지 못했어요') });
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(clearEditorRecovery()).toContain('지우지 못했어요');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(readEditorRecovery()).toEqual({ kind: 'unavailable' });
  });
});
