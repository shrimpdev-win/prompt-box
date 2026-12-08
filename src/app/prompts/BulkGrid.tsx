import { t, useLocale } from '../../lib/i18n';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { exportLibrary, loadLibrary, pickExportPath } from '../../lib/api';
import { samePromptContent } from '../../lib/promptContent';
import type { BulkAction, Prompt } from '../../lib/types';
import { formatNumber } from '../../lib/format';
import { Button, Dialog, Select, TextBox } from '../../ui';
import { useVirtualRows } from '../../ui/useVirtualRows';
import { getState, selectCategories, selectVisiblePrompts, useActions, useAppState } from '../store';
import { tagKey } from '../store/selectors';
import { errorMessage } from '../store/actions';
import { splitList } from './editorModel';
import './BulkGrid.css';

const selectionChanged = '선택한 항목이 변경되어 작업을 취소했어요. 목록을 확인한 뒤 다시 실행해 주세요.';

export interface BulkGridDraft {
  category: string;
  tags: string;
  used: string;
  star: string;
  selected: Set<string>;
  tagEdit: string;
  target: string;
  filtersOpen?: boolean;
}

export interface BulkSummary { total: number; filtered: number; selected: number }

interface BulkOperation {
  busy: boolean;
  onChange?: (completedIds?: ReadonlySet<string>) => void;
}

// A grid session can unmount while its picker or backend request is still open.
// Use the shell's stable ref as the owner, including when it replaces the draft.
const operations = new WeakMap<RefObject<BulkGridDraft | null>, BulkOperation>();
function operationFor(retained?: RefObject<BulkGridDraft | null>): BulkOperation {
  if (!retained) return { busy: false };
  const pending = operations.get(retained);
  if (pending) return pending;
  const operation = { busy: false };
  operations.set(retained, operation);
  return operation;
}

function withoutCompleted(selected: Set<string>, completed: ReadonlySet<string>) {
  return new Set([...selected].filter(id => !completed.has(id)));
}

export function formatBulkSummary({ total, filtered, selected }: BulkSummary) {
  return t("전체 {0}개 중 결과 {1}개 · 선택 {2}개", formatNumber(total), formatNumber(filtered), formatNumber(selected));
}

function filterRows(base: Prompt[], category: string, tags: string, used: string, star: string) {
  const wanted = splitList(tags).map(tagKey);
  const cutoff = Date.now() - 30 * 86400000;
  return base.filter(p =>
    (!category || p.categoryId === category) &&
    (star === 'all' || p.favorite === (star === 'yes')) &&
    (used === 'all' || (used === 'never' ? p.useCount === 0 :
      p.lastUsedAt !== null && (used === 'recent' ? p.lastUsedAt >= cutoff : p.lastUsedAt < cutoff))) &&
    wanted.every(tag => p.tags.some(value => tagKey(value) === tag)));
}

function sameTargets(before: readonly Prompt[], after: readonly Prompt[]) {
  if (before === after) return true;
  if (before.length !== after.length) return false;
  const current = new Map(after.map(prompt => [prompt.id, prompt]));
  return before.every(prompt => {
    const next = current.get(prompt.id);
    return next && (next === prompt || (prompt.favorite === next.favorite && samePromptContent(prompt, next)));
  });
}

/** Selection is always limited to the visible result set, including after another window changes it. */
export function BulkGrid({ retained, onSummaryChange }: {
  retained?: RefObject<BulkGridDraft | null>;
  onSummaryChange?(summary: BulkSummary): void;
}) {
  useLocale();
  const total = useAppState(s => s.library?.prompts.length ?? 0);
  const base = useAppState(selectVisiblePrompts);
  const categories = useAppState(selectCategories);
  const actions = useActions();
  const query = useAppState((s) => s.query);
  const view = useAppState((s) => s.view);
  const onlyWithVariables = useAppState((s) => s.onlyWithVariables);
  const [category, setCategory] = useState(() => retained?.current?.category ?? '');
  const [tags, setTags] = useState(() => retained?.current?.tags ?? '');
  const [used, setUsed] = useState(() => retained?.current?.used ?? 'all');
  const [star, setStar] = useState(() => retained?.current?.star ?? 'all');
  const [filtersOpen, setFiltersOpen] = useState(() => retained?.current?.filtersOpen ?? false);
  const filterId = useId();
  const [selected, setSelected] = useState(() => retained?.current?.selected ?? new Set<string>());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [target, setTarget] = useState(() => retained?.current?.target ?? '');
  const [tagEdit, setTagEdit] = useState(() => retained?.current?.tagEdit ?? '');
  const operation = useMemo(() => operationFor(retained), [retained]);
  const [busy, setBusy] = useState(operation.busy);
  const actionHadFocus = useRef(false);
  const editTags = splitList(tagEdit);
  const filterCount = [category, splitList(tags).length, used !== 'all', star !== 'all'].filter(Boolean).length;
  const [confirm, setConfirm] = useState<{ kind: 'delete' | 'merge'; expected: Prompt[] } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    operation.onChange = completed => {
      setBusy(operation.busy);
      if (completed) {
        setSelected(old => withoutCompleted(old, completed));
        setAnchor(old => old && completed.has(old) ? null : old);
      }
    };
    setBusy(operation.busy);
    return () => {
      mounted.current = false;
      delete operation.onChange;
    };
  }, [operation]);
  useLayoutEffect(() => {
    if (retained) retained.current = { category, tags, used, star, selected, target, tagEdit, filtersOpen };
  }, [retained, category, tags, used, star, selected, target, tagEdit, filtersOpen]);
  useEffect(() => {
    if (category && !categories.some((c) => c.id === category)) setCategory('');
    if (target && !categories.some((c) => c.id === target)) setTarget('');
  }, [categories, category, target]);
  const prompts = useMemo(() => filterRows(base, category, tags, used, star), [base, category, tags, used, star]);
  const filters = useMemo(() => ({ query, view, onlyWithVariables, category, tags, used, star }),
    [query, view, onlyWithVariables, category, tags, used, star]);
  const previousFilters = useRef(filters);
  useEffect(() => {
    if (previousFilters.current === filters) return;
    previousFilters.current = filters;
    setSelected(new Set());
    setAnchor(null);
    setFocused(null);
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [filters]);
  useEffect(() => {
    const visible = new Set(prompts.map((p) => p.id));
    setSelected((old) => {
      const remaining = new Set([...old].filter((id) => visible.has(id)));
      return remaining.size === old.size ? old : remaining;
    });
  }, [prompts]);
  const targets = useMemo(() => prompts.filter(p => selected.has(p.id)), [prompts, selected]);
  const ids = useMemo(() => targets.map(p => p.id), [targets]);
  useLayoutEffect(() => {
    if (ids.length || !actionHadFocus.current) return;
    actionHadFocus.current = false;
    if (document.activeElement === document.body) scroll.current?.focus({ preventScroll: true });
  }, [ids.length]);
  const summary = useMemo(() => ({ total, filtered: prompts.length, selected: ids.length }), [total, prompts.length, ids.length]);
  useLayoutEffect(() => { onSummaryChange?.(summary); }, [summary, onSummaryChange]);
  const activeIndex = prompts.findIndex((p) => p.id === anchor);
  const focusedIndex = prompts.findIndex((p) => p.id === focused);
  const rows = useVirtualRows(scroll, prompts.length, 32, Math.max(0, focusedIndex));
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const all = prompts.length > 0 && ids.length === prompts.length;
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = ids.length > 0 && !all;
  }, [ids.length, all]);
  function resetLocalFilters() {
    setCategory('');
    setTags('');
    setUsed('all');
    setStar('all');
  }
  function clearSelection() {
    setSelected(new Set());
    setAnchor(null);
  }
  function toggle(id: string, shift: boolean) {
    if (operation.busy) return;
    const index = prompts.findIndex((p) => p.id === id);
    if (shift && activeIndex >= 0) {
      const range = prompts.slice(Math.min(activeIndex, index), Math.max(activeIndex, index) + 1);
      setSelected(new Set(range.map(prompt => prompt.id)));
      return;
    }
    setSelected((old) => {
      const next = new Set(old);
      if (old.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setAnchor(id);
  }
  function beginAction() {
    if (operation.busy) return false;
    operation.busy = true;
    operation.onChange?.();
    return true;
  }
  function endAction(completedIds?: readonly string[]) {
    const completed = completedIds && new Set(completedIds);
    if (completed && retained?.current) {
      retained.current.selected = withoutCompleted(retained.current.selected, completed);
    }
    operation.busy = false;
    operation.onChange?.(completed);
  }
  async function run(action: BulkAction) {
    if (!ids.length || !beginAction()) return;
    let saved = false;
    try {
      saved = await actions.bulkPrompts(ids, action, targets);
    } catch (error) {
      actions.showToast({ severity: 'critical', title: t("일괄 변경을 저장하지 못했어요"), message: errorMessage(error) });
    } finally {
      endAction(saved ? ids : undefined);
    }
  }

  async function exportSelection() {
    if (!ids.length || !beginAction()) return;
    try {
      const path = await pickExportPath();
      if (path) {
        await exportLibrary(path, ids);
        actions.showToast({ severity: 'success', title: t("{0}개를 내보냈어요", ids.length) });
      }
    } catch (error) {
      actions.showToast({ severity: 'critical', title: t("내보내지 못했어요"), message: errorMessage(error) });
    } finally {
      endAction();
    }
  }

  function matchesView(expected: Prompt[], current: Prompt[]) {
    const draft = retained?.current ?? { category, tags, used, star, selected };
    return sameTargets(expected,
      filterRows(current, draft.category, draft.tags, draft.used, draft.star).filter(prompt => draft.selected.has(prompt.id)));
  }

  function warnSelectionChanged() {
    actions.showToast({ severity: 'caution', title: t(selectionChanged) });
  }

  async function cancelConfirmation() {
    if (operation.busy || !confirm) return;
    const { expected } = confirm;
    setConfirm(null);
    await actions.reloadLibrary();
    if (mounted.current && !matchesView(expected, selectVisiblePrompts(getState()))) warnSelectionChanged();
  }

  async function confirmAction() {
    if (!confirm || !beginAction()) return;
    const { kind, expected } = confirm;
    const confirmedIds = expected.map(prompt => prompt.id);
    let saved = false;
    try {
      // The view check also covers search, category names and time-based filters.
      const library = await loadLibrary();
      if (!mounted.current && !retained?.current) return;
      const state = getState();
      if (!sameTargets(expected, targets) || !matchesView(expected, selectVisiblePrompts(state)) ||
          !matchesView(expected, selectVisiblePrompts({ ...state, library }))) {
        await actions.reloadLibrary();
        warnSelectionChanged();
        return;
      }
      // Preserve the order shown at confirmation, including the first prompt in a merge.
      saved = kind === 'delete'
        ? await actions.deletePrompts(confirmedIds, expected)
        : await actions.runBulkAction(confirmedIds, { kind: 'merge' }, expected);
      if (!saved) {
        await actions.reloadLibrary();
        if (!matchesView(expected, selectVisiblePrompts(getState()))) warnSelectionChanged();
      }
    } catch (error) {
      await actions.reloadLibrary();
      actions.showToast({ severity: 'critical', title: t("일괄 변경을 저장하지 못했어요"), message: errorMessage(error) });
    } finally {
      if (mounted.current) setConfirm(null);
      endAction(saved ? confirmedIds : undefined);
    }
  }
  function keys(e: KeyboardEvent) {
    const element = e.target as HTMLElement;
    if (
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229 ||
      !scroll.current?.contains(element)
    )
      return;
    const row = element.closest<HTMLElement>('[data-bulk-row]');
    const current = row ? Number(row.dataset.bulkRow) : -1;
    if (e.key === 'F2' && current >= 0 && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      actions.openEditPrompt(prompts[current].id);
      return;
    }
    if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) &&
      prompts.length
    ) {
      e.preventDefault();
      e.stopPropagation();
      const index =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? prompts.length - 1
            : Math.max(0, Math.min(prompts.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)));
      setFocused(prompts[index].id);
      requestAnimationFrame(() => {
        const box = scroll.current?.querySelector<HTMLInputElement>(`[data-bulk-index="${index}"]`);
        box?.focus({ preventScroll: true });
        box?.scrollIntoView({ block: 'nearest' });
      });
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA') {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) {
        setSelected(new Set(prompts.map((p) => p.id)));
        setAnchor(null);
      }
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) clearSelection();
    }
    if (e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      if (ids.length && !busy) setConfirm({ kind: 'delete', expected: targets });
    }
  }
  return (
    <section className="pb-bulk" aria-label={t("대량 정리")} onKeyDown={keys}>
      <div className="pb-bulk__controls">
        {(query.trim() || view.kind !== 'all' || onlyWithVariables) && <div className="pb-bulk__upstream">
          <span>{t("상위 검색·보기 필터가 함께 적용돼 있어요.")}</span>
          <Button size="sm" onClick={() => {
            resetLocalFilters();
            actions.setView({ kind: 'all', categoryId: null });
            actions.setOnlyWithVariables(false);
          }}>{t("상위 필터까지 모두 초기화")}</Button>
        </div>}
        <div className="pb-bulk__summary">
          <strong role="status">{formatBulkSummary(summary)}</strong>
          <Button size="sm" aria-expanded={filtersOpen} aria-controls={filterId}
            iconEnd={filtersOpen ? 'chevronUp' : 'chevronDown'} onClick={() => setFiltersOpen(!filtersOpen)}>
            {filtersOpen ? t("필터 접기") : t("필터 펼치기")}
            {filterCount > 0 && <span className="pb-bulk__count">{formatNumber(filterCount)}</span>}
          </Button>
        </div>
        <div id={filterId} className="pb-bulk__filters" hidden={!filtersOpen}>
          <Select
            label={t("분류 필터")}
            value={category}
            onChange={setCategory}
            options={[{ value: '', label: t("모든 카테고리") }, ...categories.map((c) => ({ value: c.id, label: c.name }))]}
          />
          <TextBox label={t("태그 모두 포함")} value={tags} onChange={setTags} placeholder={t("쉼표로 구분")} />
          <Select
            label={t("사용 시점")}
            value={used}
            onChange={setUsed}
            options={[
              { value: 'all', label: t("전체") },
              { value: 'recent', label: t("최근 30일") },
              { value: 'old', label: t("30일 이전") },
              { value: 'never', label: t("사용 안 함") },
            ]}
          />
          <Select
            label={t("즐겨찾기 필터")}
            value={star}
            onChange={setStar}
            options={[
              { value: 'all', label: t("전체") },
              { value: 'yes', label: t("즐겨찾기") },
              { value: 'no', label: t("일반") },
            ]}
          />
          <Button onClick={resetLocalFilters}>{t("조건 초기화")}</Button>
        </div>
        {ids.length > 0 && <div className="pb-bulk__actions" aria-label={t("선택 항목 작업")}
          onFocusCapture={() => { actionHadFocus.current = true; }}
          onBlurCapture={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) actionHadFocus.current = false;
          }}>
          <Select
            aria-label={t("이동할 카테고리")}
            value={target}
            onChange={setTarget}
            options={[{ value: '', label: t("카테고리 선택") }, ...categories.map((c) => ({ value: c.id, label: c.name }))]}
          />
          <Button size="sm"
            disabled={busy || !target}
            onClick={() => void run({ kind: 'move', categoryId: target })}
          >{t("이동")}</Button>
          <Button size="sm" disabled={busy} onClick={() => void run({ kind: 'favorite', value: true })}>{t("즐겨찾기 추가")}</Button>
          <Button size="sm" disabled={busy} onClick={() => void run({ kind: 'favorite', value: false })}>{t("즐겨찾기 해제")}</Button>
          <TextBox
            aria-label={t("일괄 변경할 태그")}
            value={tagEdit}
            onChange={setTagEdit}
            placeholder={t("태그, 쉼표로 구분")}
            maxLength={4000}
          />
          {(['addTags', 'removeTags'] as const).map((kind) => (
            <Button size="sm"
              key={kind}
              disabled={busy || !editTags.length}
              onClick={() => void run({ kind, tags: editTags })}
            >
              {kind === 'addTags' ? t("태그 추가") : t("태그 제거")}
            </Button>
          ))}
          <Button size="sm" disabled={busy} onClick={exportSelection}>{t("선택 내보내기")}</Button>
          <Button size="sm" disabled={busy || ids.length < 2} onClick={() => setConfirm({ kind: 'merge', expected: targets })}>{t("합치기")}</Button>
          <Button size="sm" disabled={busy} onClick={() => setConfirm({ kind: 'delete', expected: targets })}>{t("선택 삭제")}</Button>
          <Button size="sm" disabled={busy} onClick={clearSelection}>{t("선택 해제")}</Button>
        </div>}
      </div>
      <div className="pb-bulk__scroll" ref={scroll} tabIndex={0} aria-label={t("대량 정리 목록")}>
        <div role="table" aria-label={t("프롬프트 대량 정리")} aria-rowcount={prompts.length + 1}>
          <div role="row" className="pb-bulk__row pb-bulk__head">
            <span role="columnheader">
              <input
                ref={selectAll}
                type="checkbox"
                aria-label={t("검색 결과 전체 선택")}
                checked={all}
                disabled={busy}
                onChange={() => {
                  if (all) clearSelection();
                  else {
                    setSelected(new Set(prompts.map((p) => p.id)));
                    setAnchor(null);
                  }
                }}
              />
            </span>
            {[t("이름"), t("카테고리"), t("태그"), t("변수"), t("사용"), t("길이")].map((label) => (
              <span role="columnheader" key={label}>
                {label}
              </span>
            ))}
          </div>
          <div role="rowgroup" style={rows.containerStyle}>
            {rows.indices.map((index) => {
              const p = prompts[index];
              return (
                <div
                  role="row"
                  data-bulk-row={index}
                  aria-rowindex={index + 2}
                  className={`pb-bulk__row${selected.has(p.id) ? ' is-selected' : ''}`}
                  key={p.id}
                  style={rows.rowStyle(index)}
                >
                  <span role="cell">
                    <input
                      type="checkbox"
                      data-bulk-index={index}
                      tabIndex={index === Math.max(0, focusedIndex) ? 0 : -1}
                      onFocus={() => setFocused(p.id)}
                      aria-label={t("{0} 선택", p.title)}
                      checked={selected.has(p.id)}
                      disabled={busy}
                      onChange={() => {}}
                      onClick={(e) => toggle(p.id, e.shiftKey)}
                      onKeyDown={(e) => {
                        if (e.key === ' ' && e.shiftKey) {
                          e.preventDefault();
                          toggle(p.id, true);
                        }
                      }}
                    />
                  </span>
                  <span role="cell">
                    <button type="button" className="pb-bulk__name" tabIndex={index === Math.max(0, focusedIndex) ? 0 : -1}
                      onFocus={() => setFocused(p.id)} onClick={() => actions.openEditPrompt(p.id)} title={p.title}>
                      {p.favorite ? '★ ' : ''}
                      {p.title}
                    </button>
                  </span>
                  <span role="cell">{names.get(p.categoryId)}</span>
                  <span role="cell" title={p.tags.join(', ')}>
                    {p.tags.join(', ') || '—'}
                  </span>
                  <span role="cell">{p.variables.length}</span>
                  <span role="cell">{p.useCount}</span>
                  <span role="cell">{Array.from(p.template).length}</span>
                </div>
              );
            })}
          </div>
        </div>
        {!prompts.length && <p className="pb-bulk__empty">{t("조건에 맞는 프롬프트가 없어요.")}</p>}
      </div>
      <Dialog
        open={confirm !== null}
        returnFocus={() => scroll.current}
        title={t("{0}개 프롬프트를 {1}?", confirm?.expected.length ?? 0, confirm?.kind === 'merge' ? t("합칠까요") : t("삭제할까요"))}
        onClose={cancelConfirmation}
        primary={{
          label: confirm?.kind === 'merge' ? t("합치기") : t("삭제"),
          danger: true,
          disabled: busy || !confirm?.expected.length,
          onClick: confirmAction,
        }}
      >
        <p>
          {confirm?.kind === 'merge'
            ? t("현재 목록 순서로 본문·변수·태그를 첫 항목에 합치고 나머지는 삭제해요. 제목·분류·설명·사용 기록은 첫 항목을 유지하며, 같은 이름의 변수도 처음 설정을 사용해요.")
            : t("선택한 프롬프트를 모두 삭제해요. 다음 삭제 또는 앱 종료 전까지 되돌릴 수 있어요.")}{' '}{t("필요하면 먼저 선택 항목을 내보내 주세요.")}</p>
        {confirm?.kind === 'merge' && <p>{t("「{0}」에 합치고 나머지 {1}개를 삭제해요. 합치기 직전의 첫 항목은 기록에서 확인할 수 있어요.", confirm.expected[0]?.title, formatNumber(confirm.expected.length - 1))}</p>}
      </Dialog>
    </section>
  );
}
