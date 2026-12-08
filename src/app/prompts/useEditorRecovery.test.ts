import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyDraft } from './editorModel';
import { clearEditorRecovery, readEditorRecovery, writeEditorRecovery } from './editorRecovery';
import { useEditorRecovery } from './useEditorRecovery';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('recovery across editing sessions', () => {
  it('does not erase a newer session recovery when an earlier save finishes', () => {
    const old = renderHook(useEditorRecovery);
    act(() => { old.result.current.remember({ ...emptyDraft('c'), title: '이전 세션' }); });
    const next = { ...emptyDraft('c'), title: '다음 세션의 새 입력' };
    writeEditorRecovery(next);
    let cleared = true;
    act(() => { cleared = old.result.current.clear({ saved: true }); });
    expect(cleared).toBe(false);
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: next });
  });

  it('does not overwrite a newer record when an earlier editor unmounts', () => {
    const old = renderHook(useEditorRecovery);
    act(() => { old.result.current.remember({ ...emptyDraft('c'), title: '이전 세션' }); });
    const next = { ...emptyDraft('c'), title: '보존할 새 세션' };
    writeEditorRecovery(next);
    old.unmount();
    const first = readEditorRecovery();
    expect(clearEditorRecovery()).toBeNull();
    const second = readEditorRecovery();
    expect([first, second]).toEqual(expect.arrayContaining([
      { kind: 'ready', draft: next },
      { kind: 'ready', draft: { ...emptyDraft('c'), title: '이전 세션' } },
    ]));
  });

  it('does not discard a recovery offer that another session has since replaced', () => {
    writeEditorRecovery({ ...emptyDraft('c'), title: '처음 제안한 복구본' });
    const offer = renderHook(useEditorRecovery);
    const next = { ...emptyDraft('c'), title: '다른 세션에서 바뀐 복구본' };
    writeEditorRecovery(next);
    act(() => { offer.result.current.clear(); });
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: next });
    expect(offer.result.current.recovery).toEqual({ kind: 'ready', draft: next });
    act(() => { offer.result.current.clear(); });
    expect(readEditorRecovery()).toEqual({ kind: 'empty' });
  });

  it('lets the user discard this session without deleting another session recovery', () => {
    const current = renderHook(useEditorRecovery);
    act(() => { current.result.current.remember({ ...emptyDraft('c'), title: '버릴 현재 입력' }); });
    const other = { ...emptyDraft('c'), title: '다른 세션은 보존' };
    writeEditorRecovery(other);
    let cleared = false;
    act(() => { cleared = current.result.current.clear(); });
    expect(cleared).toBe(true);
    current.unmount();
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: other });
  });
});
