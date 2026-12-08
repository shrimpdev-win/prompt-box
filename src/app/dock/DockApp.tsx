import { t, useLocale, translateStoreMessage } from '../../lib/i18n';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { configureDock, hideDockWindow, isTauri, readClipboard, showLibraryWindow } from '../../lib/api';
import type { Prompt, Settings } from '../../lib/types';
import { usesClipboard } from '../../lib/template';
import { Button, InfoBar, TabList, TextBox, tabPanelProps } from '../../ui';
import { useVirtualRows } from '../../ui/useVirtualRows';
import { VariableForm } from '../prompts/VariableForm';
import { categoryColor } from '../prompts/commands';
import {
  selectCategories,
  selectSelectedPrompt,
  selectVariableValues,
  selectVisiblePrompts,
  saveSettings,
  useActions,
  useAppState,
} from '../store';
import { errorMessage } from '../store/actions';
import { readStorage, writeStorage } from '../store/persistence';
import './dock.css';

type Row = { category: string; color: string; count: number; id: string } | { prompt: Prompt; id: string };
const EMPTY: Record<string, string> = {};
const COLLAPSED_CATEGORIES_KEY = 'promptbox.dock.collapsed.v1';

function collapsedPreferences(): Set<string> {
  try {
    const saved: unknown = JSON.parse(readStorage(COLLAPSED_CATEGORIES_KEY) ?? '[]');
    if (Array.isArray(saved)) {
      return new Set(saved.filter((id): id is string => typeof id === 'string' && id.length > 0));
    }
  } catch {
    // Keep Dock usable when its saved category preferences cannot be read.
  }
  return new Set();
}

function preferences() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('promptbox.dock.v1') ?? '{}');
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const data = value as Record<string, unknown>;
      return { left: data.left === true, pinned: data.pinned !== false };
    }
  } catch {
    // An invalid preference must not prevent the panel from opening.
  }
  return { left: false, pinned: true };
}

export function DockApp() {
  const locale = useLocale();
  const actions = useActions();
  const started = useRef(false);
  const status = useAppState((s) => s.status);
  const error = useAppState((s) => s.error);
  const storeStatus = useAppState((s) => s.storeStatus);
  const dockLeft = useAppState((s) => s.library?.settings.dockLeft);
  const dockPinned = useAppState((s) => s.library?.settings.dockPinned);
  const [dismissedStatus, setDismissedStatus] = useState<typeof storeStatus>(null);
  const toast = useAppState((s) => s.toast);
  const query = useAppState((s) => s.query);
  const prompts = useAppState(selectVisiblePrompts);
  const categories = useAppState(selectCategories);
  const prompt = useAppState(selectSelectedPrompt);
  const values = useAppState((s) => {
    const p = selectSelectedPrompt(s);
    return p ? selectVariableValues(s, p) : EMPTY;
  });
  const [scope, setScope] = useState('category');
  const normalGroups = useState(collapsedPreferences);
  const [normalCollapsed, setNormalCollapsed] = normalGroups;
  const searchGroups = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = query.trim() ? searchGroups : normalGroups;
  const [, setSearchCollapsed] = searchGroups;
  const [preview, setPreview] = useState(false);
  const [prefs, setPrefs] = useState(preferences);
  const initializedPrefs = useRef(false);
  const applyingPrefs = useRef(false);
  const [configuring, setConfiguring] = useState(false);
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  const [searchText, setSearchText] = useState(query);
  const [lastQuery, setLastQuery] = useState(query);
  if (query !== lastQuery) {
    setLastQuery(query);
    if (searchText !== query) setSearchText(query);
  }
  const left = prefs.left === true;
  const pinned = prefs.pinned !== false;
  const tabId = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const previewText = useRef<HTMLPreElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const visible = useMemo(
    () =>
      scope === 'favorites'
        ? prompts.filter((p) => p.favorite)
        : scope === 'recent'
          ? prompts
              .filter((p) => p.lastUsedAt !== null)
              .sort((a, b) => b.lastUsedAt! - a.lastUsedAt!)
              .slice(0, 30)
          : prompts,
    [prompts, scope],
  );
  const rows = useMemo((): Row[] => {
    if (scope !== 'category') return visible.map((p) => ({ prompt: p, id: p.id }));
    const groups = new Map<string, Prompt[]>();
    for (const p of visible) {
      const group = groups.get(p.categoryId) ?? [];
      group.push(p);
      groups.set(p.categoryId, group);
    }
    return categories.flatMap((c, index): Row[] => {
      const group = groups.get(c.id) ?? [];
      if (!group.length) return [];
      return [
        { category: c.name, color: categoryColor(index), id: c.id, count: group.length },
        ...(collapsed.has(c.id) ? [] : group.map((p) => ({ prompt: p, id: p.id }))),
      ];
    });
  }, [visible, categories, scope, collapsed]);
  const rowKey = (row: Row) => `${'prompt' in row ? 'prompt' : 'category'}:${row.id}`;
  const focusedIndex = Math.max(
    0,
    rows.findIndex((row) => rowKey(row) === focusedRow),
  );
  const virtual = useVirtualRows(scroll, rows.length, 32, focusedIndex);
  const selected = prompt && rows.some((row) => 'prompt' in row && row.id === prompt.id) ? prompt : null;
  const template = selected?.template;
  const clipboardDragBlocked = useMemo(() => template !== undefined && usesClipboard(template), [template]);
  const firstPromptId = rows.find((row) => 'prompt' in row)?.id;
  const missing = selected?.variables.filter((v) => !(values[v.name] ?? '').trim()) ?? [];
  const hasValues = selected?.variables.some((v) => !!values[v.name]) ?? false;
  const count = visible.length.toLocaleString(locale);
  const footerMessage = toast ? `${toast.title} ${toast.message ?? ''}`
    : selected ? t("{0}개 · Ctrl+Enter 복사", count) : t("{0}개", count);
  useEffect(() => {
    if (status === 'ready' && !selected && firstPromptId) actions.selectPrompt(firstPromptId);
  }, [status, selected, firstPromptId, actions]);
  useEffect(() => {
    setFocusedRow(null);
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [query, scope]);
  useEffect(() => {
    setSearchCollapsed(previous => previous.size ? new Set() : previous);
  }, [query, setSearchCollapsed]);
  useEffect(() => {
    if (status !== 'ready') return;
    const categoryIds = new Set(categories.map((category) => category.id));
    const present = [...normalCollapsed].filter((id) => categoryIds.has(id));
    if (present.length !== normalCollapsed.size) {
      setNormalCollapsed((current) => new Set([...current].filter((id) => categoryIds.has(id))));
      return;
    }
    writeStorage(COLLAPSED_CATEGORIES_KEY, JSON.stringify(present));
  }, [categories, normalCollapsed, setNormalCollapsed, status]);
  useEffect(() => {
    if (preview) previewText.current?.scrollIntoView({ block: 'nearest' });
    else if (fields.current) fields.current.scrollTop = 0;
  }, [selected?.id, preview]);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      void actions.init();
    }
  }, [actions]);
  const applyPrefs = useCallback(async (next: typeof prefs, patch?: Partial<Pick<Settings, 'dockLeft' | 'dockPinned'>>) => {
    if (applyingPrefs.current) return;
    applyingPrefs.current = true;
    setConfiguring(true);
    try {
      await configureDock(next.left, next.pinned);
      setPrefs(next);
      writeStorage('promptbox.dock.v1', JSON.stringify(next));
      if (patch) await saveSettings(patch);
    } catch (error) {
      actions.showToast({ severity: 'critical', title: t("도킹 설정을 적용하지 못했어요"), message: errorMessage(error) });
    } finally {
      applyingPrefs.current = false;
      setConfiguring(false);
    }
  }, [actions]);
  useEffect(() => {
    if (status !== 'ready' || initializedPrefs.current) return;
    initializedPrefs.current = true;
    void applyPrefs({ left: dockLeft ?? left, pinned: dockPinned ?? pinned });
  }, [applyPrefs, status, dockLeft, dockPinned, left, pinned]);
  async function openLibrary() {
    try {
      if (!isTauri()) window.open('/', 'promptbox-library');
      else await showLibraryWindow(selected?.id ?? null);
    } catch (error) {
      actions.showToast({ severity: 'critical', title: errorMessage(error) });
    }
  }
  const hide = useCallback(() => {
    void hideDockWindow().catch((error) =>
      actions.showToast({ severity: 'critical', title: t("도킹 패널을 숨기지 못했어요"), message: errorMessage(error) }),
    );
  }, [actions]);
  const clearSearch = useCallback(() => {
    setSearchText('');
    actions.setQuery('');
    search.current?.focus();
  }, [actions]);
  function commitSearch(value: string) {
    setSearchText(value);
    actions.setQuery(value);
  }
  function focusMissingVariable() {
    const name = missing[0]?.name;
    if (!name || !fields.current) return;
    const field = Array.from(fields.current.querySelectorAll<HTMLElement>('[data-variable-field]'))
      .find((control) => control.dataset.variableField === name);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest' });
  }
  function focusRow(index: number) {
    const row = rows[index];
    if (!row) return;
    setFocusedRow(rowKey(row));
    if ('prompt' in row) actions.selectPrompt(row.id);
    requestAnimationFrame(() => {
      const button = scroll.current?.querySelector<HTMLButtonElement>(`[data-dock-index="${index}"]`);
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: 'nearest' });
    });
  }
  function listKeys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const page = Math.max(1, Math.floor((scroll.current?.clientHeight ?? 320) / 32) - 1);
    const next = {
      ArrowDown: focusedIndex + 1,
      ArrowUp: focusedIndex - 1,
      Home: 0,
      End: rows.length - 1,
      PageDown: focusedIndex + page,
      PageUp: focusedIndex - page,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      focusRow(Math.max(0, Math.min(rows.length - 1, next)));
    }
    const row = rows[focusedIndex];
    if (row && 'category' in row && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      setCollapsed((old) => {
        const next = new Set(old);
        if (event.key === 'ArrowLeft') next.add(row.id);
        else next.delete(row.id);
        return next;
      });
    }
  }
  useEffect(() => {
    function onKeyDown(e: globalThis.KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyF') {
        e.preventDefault();
        search.current?.focus();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && selected) {
        e.preventDefault();
        void actions.copyFilledPrompt(selected.id);
      } else if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        if (e.target instanceof HTMLElement && fields.current?.contains(e.target)) {
          scroll.current?.focus();
        } else if (e.target === search.current && (searchText || query)) clearSearch();
        else hide();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions, clearSearch, hide, query, searchText, selected]);
  return (
    <main className="pb-dock" aria-label={t("프롬프트박스 도킹 패널")}>
      <header className="pb-dock__header">
        <h1>{t("프롬프트박스")}</h1>
        <Button size="sm" aria-pressed={pinned} disabled={configuring || status !== 'ready'} onClick={() => void applyPrefs({ left, pinned: !pinned }, { dockPinned: !pinned })}>{t("항상 위")}</Button>
        <Button
          size="sm"
          onClick={() => void openLibrary()}
        >{t("라이브러리")}</Button>
        <Button size="sm" aria-label={t("도킹 패널 숨기기")} onClick={hide}>
          ×
        </Button>
      </header>
      <div className="pb-dock__search">
        <TextBox
          ref={search}
          aria-label={t("도킹 검색")}
          placeholder={t("이름, 태그, 본문 검색")}
          value={searchText}
          onChange={(value, event) => {
            if ((event.nativeEvent as Partial<InputEvent>).isComposing && !/^[ㄱ-ㅎ]+$/.test(value)) setSearchText(value);
            else commitSearch(value);
          }}
          onCompositionEnd={(event) => commitSearch(event.currentTarget.value)}
          trailing={searchText && (
            <Button variant="subtle" size="sm" aria-label={t("도킹 검색 지우기")} title={t("검색 지우기 (Esc)")} onClick={clearSearch}>
              ×
            </Button>
          )}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              focusRow(e.key === 'ArrowDown' ? focusedIndex : rows.length - 1);
            }
          }}
        />
        <TabList
          tabs={[
            { id: 'favorites', label: t("즐겨찾기") },
            { id: 'category', label: t("카테고리") },
            { id: 'recent', label: t("최근") },
          ]}
          value={scope}
          onChange={setScope}
          aria-label={t("도킹 범위")}
          idPrefix={tabId}
        />
      </div>
      {status === 'error' && (
        <div className="pb-dock__error" role="alert">
          {error}
          <Button onClick={() => void actions.init()}>{t("다시 시도")}</Button>
        </div>
      )}
      {status === 'loading' && <p role="status">{t("불러오는 중…")}</p>}
      {storeStatus && storeStatus !== dismissedStatus && (storeStatus.mode !== 'normal' || storeStatus.message) && (
        <div className="pb-dock__store-status" role="region" aria-label={t("라이브러리 상태 안내")} tabIndex={0}>
          <InfoBar severity="caution" title={t("라이브러리 파일을 확인해 주세요")} message={translateStoreMessage(storeStatus.message)}
            onClose={() => setDismissedStatus(storeStatus)}
            action={<Button size="sm" onClick={() => void openLibrary()}>{t("라이브러리에서 확인")}</Button>} />
        </div>
      )}
      <div
        ref={scroll}
        className="pb-dock__list"
        {...tabPanelProps(tabId, scope)}
        tabIndex={rows.length ? -1 : 0}
        onKeyDown={listKeys}
      >
        <div style={virtual.containerStyle}>
          {virtual.indices.map((index) => {
            const row = rows[index];
            return (
              <div key={rowKey(row)} style={virtual.rowStyle(index)} className="pb-dock__row">
                {'category' in row ? (
                  <button
                    className="pb-dock__group"
                    style={{ borderInlineStartColor: row.color }}
                    data-dock-index={index}
                    tabIndex={index === focusedIndex ? 0 : -1}
                    onFocus={() => setFocusedRow(rowKey(row))}
                    aria-expanded={!collapsed.has(row.id)}
                    onClick={() =>
                      setCollapsed((old) => {
                        const next = new Set(old);
                        if (next.has(row.id)) next.delete(row.id);
                        else next.add(row.id);
                        return next;
                      })
                    }
                  >
                    {collapsed.has(row.id) ? '▸' : '▾'} {row.category}
                    <span>{row.count}</span>
                  </button>
                ) : (
                  <button
                    className="pb-dock__prompt"
                    data-dock-index={index}
                    tabIndex={index === focusedIndex ? 0 : -1}
                    onFocus={() => setFocusedRow(rowKey(row))}
                    aria-pressed={selected?.id === row.id}
                    title={row.prompt.title}
                    onClick={() => actions.selectPrompt(row.id)}
                    onDoubleClick={() => void actions.copyFilledPrompt(row.id)}
                  >
                    {row.prompt.favorite ? '★ ' : ''}
                    {row.prompt.title}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {status === 'ready' && !rows.length && (
          <div className="pb-dock__empty">
            <p>{query.trim() ? t("검색 결과가 없어요.") : scope === 'favorites' ? t("즐겨찾기가 비어 있어요.") : scope === 'recent' ? t("아직 사용한 프롬프트가 없어요.") : t("프롬프트가 없어요.")}</p>
            {query && <Button size="sm" onClick={clearSearch}>{t("검색 지우기")}</Button>}
            {scope !== 'category' && <Button size="sm" onClick={() => setScope('category')}>{t("카테고리 보기")}</Button>}
            {!query && scope === 'category' && (
              <Button size="sm" onClick={() => void openLibrary()}>{t("라이브러리 열기")}</Button>
            )}
          </div>
        )}
      </div>
      {selected && (
        <section className="pb-dock__fill" aria-label={t("선택한 프롬프트")}>
          <div className="pb-dock__fill-heading">
            <h2 title={selected.title}>{selected.title}</h2>
            <Button
              size="sm"
              aria-label={t("즐겨찾기")}
              aria-pressed={selected.favorite}
              title={selected.favorite ? t("즐겨찾기 해제") : t("즐겨찾기 추가")}
              onClick={() => void actions.toggleFavorite(selected.id)}
            >
              {selected.favorite ? '★' : '☆'}
            </Button>
          </div>
          {selected.variables.length > 0 && (
            <div className="pb-dock__fill-tools">
              <span role="status" aria-label={t("변수 입력 진행")}>{selected.variables.length - missing.length}/{selected.variables.length}{t("개 입력")}</span>
              {missing.length > 0 && <Button size="sm" variant="subtle" onClick={focusMissingVariable}>{t("빈 항목으로")}</Button>}
              <Button className="pb-dock__reset" size="sm" variant="subtle" disabled={!hasValues} onClick={() => actions.resetVariableValues(selected.id)}>{t("입력 모두 지우기")}</Button>
            </div>
          )}
          <div ref={fields} className="pb-dock__fields">
            <VariableForm
              multilineRows={2}
              key={selected.id}
              specs={selected.variables}
              values={values}
              onChange={(n, v) => actions.setVariableValue(selected.id, n, v)}
              readClipboard={readClipboard}
              onClipboardProblem={(p) => actions.showToast({ severity: 'caution', ...p })}
            />
            {preview && (
              <pre ref={previewText} tabIndex={0} aria-label={t("도킹 완성본")}>
                {actions.getFilledText(selected.id)}
              </pre>
            )}
          </div>
          <div className="pb-dock__buttons">
            <Button variant="accent" onClick={() => void actions.copyFilledPrompt(selected.id)}>{t("복사")}</Button>
            <Button aria-pressed={preview} onClick={() => setPreview((v) => !v)}>{t("미리보기")}</Button>
            <button type="button"
              className="pb-dock__drag"
              draggable={!clipboardDragBlocked}
              aria-disabled={clipboardDragBlocked || undefined}
              title={clipboardDragBlocked ? t("클립보드 변수는 복사를 이용하세요") : t("텍스트를 받는 앱으로 끌어 놓으세요")}
              onClick={() => actions.showToast({ severity: 'informational', title: clipboardDragBlocked ? t("클립보드 변수는 복사를 이용하세요") : t("이 영역을 원하는 입력창으로 끌어 놓으세요.") })}
              onDragStart={(e) => {
                if (clipboardDragBlocked) {
                  e.preventDefault();
                  return;
                }
                e.dataTransfer.setData('text/plain', actions.getFilledText(selected.id));
                e.dataTransfer.effectAllowed = 'copy';
                void actions.consumeDraggedPrompt(selected.id);
              }}
            >{t("끌어서 놓기")}</button>
          </div>
        </section>
      )}
      <footer className="pb-dock__footer">
        <span role={toast?.severity === 'critical' ? 'alert' : 'status'} tabIndex={toast ? 0 : undefined} title={footerMessage}>
          {footerMessage}
        </span>
        {toast?.action && <Button size="sm" onClick={toast.action.onClick}>{toast.action.label}</Button>}
        {toast && <Button size="sm" aria-label={t("알림 닫기")} onClick={actions.dismissToast}>×</Button>}
        <Button size="sm" disabled={configuring || status !== 'ready'} onClick={() => void applyPrefs({ left: !left, pinned }, { dockLeft: !left })}>
          {left ? t("오른쪽 고정") : t("왼쪽 고정")}
        </Button>
      </footer>
    </main>
  );
}
