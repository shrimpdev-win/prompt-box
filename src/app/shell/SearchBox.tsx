import { t, useLocale } from '../../lib/i18n';
import { parseSearchQuery } from '../../lib/search';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Icon, TextBox } from '../../ui';
import { useActions, useAppState, type AppState } from '../store';
import { isOverlayOpen } from './overlays';

const selectQuery = (s: AppState) => s.query;
const selectSearchFocusTick = (s: AppState) => s.searchFocusTick;

/** A press that must not move the focus (out of an open dialog). */
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}

/**
 * The command bar's 260px search box (Ctrl+F / Ctrl+K). IME-safe: while a
 * Hangul syllable is being composed the box runs ahead of the store, which
 * only gets committed text. Disabled while a dialog or the editor is open.
 */
export function SearchBox({ blocked }: { blocked: boolean }) {
  useLocale();
  const query = useAppState(selectQuery);
  const onlyWithVariables = useAppState(s => s.onlyWithVariables);
  const focusTick = useAppState(selectSearchFocusTick);
  const actions = useActions();
  const inputRef = useRef<HTMLInputElement>(null);
  const handledTick = useRef(focusTick);
  const [focused, setFocused] = useState(false);
  // Pure initial consonants are searchable while the IME is composing. Partial syllables stay local.
  const [text, setText] = useState(query);
  const [lastQuery, setLastQuery] = useState(query);
  if (query !== lastQuery) {
    // The store changed the query itself (a view change, 검색 지우기, Esc): show that.
    setLastQuery(query);
    if (query !== text) setText(query);
  }

  useEffect(() => {
    if (focusTick === handledTick.current) return;
    handledTick.current = focusTick;
    const input = inputRef.current;
    // An open dialog, the editor or a menu keeps the focus: the request is dropped.
    if (!input || input.disabled || isOverlayOpen()) return;
    input.focus();
    input.select();
  }, [focusTick]);

  function search(value: string) {
    setText(value);
    actions.setQuery(value);
  }

  const queryTokens: string[] = query.match(/(?:[^\s"]+|"[^"]*(?:"|$))+/g) ?? [];
  const { favorites } = parseSearchQuery(query);
  const favoritesActive = favorites.length > 0 && favorites.every(Boolean);
  function toggleFavorites() {
    const next = queryTokens.filter(token => !parseSearchQuery(token).favorites.length);
    // Keep the new filter separate even when the last token has an unfinished quote.
    if (!favoritesActive) next.unshift('fav:true');
    search(next.join(' '));
    inputRef.current?.focus();
  }

  function insertFilter(prefix: string) {
    const input = inputRef.current;
    if (!input) return;
    const token = `${prefix}:`;
    search(queryTokens.includes(token) ? queryTokens.filter(value => value !== token).join(' ') : [...queryTokens, token].join(' '));
    input.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (text || query) search('');
      else event.currentTarget.blur();
      return;
    }
    // ↓ / Enter hand the keyboard to the results: the selected row of the table.
    if ((event.key === 'ArrowDown' || event.key === 'Enter') && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const row =
        document.querySelector<HTMLElement>('.pb-table__row[aria-selected="true"]') ??
        document.querySelector<HTMLElement>('.pb-table__row[tabindex="0"]');
      const bulkRow = document.querySelector<HTMLElement>('.pb-bulk__scroll [data-bulk-index][tabindex="0"]');
      if (bulkRow) {
        event.preventDefault();
        bulkRow.focus();
        return;
      }
      if (!row) return;
      event.preventDefault();
      if (!row.getAttribute('aria-selected') || row.getAttribute('aria-selected') === 'false') {
        const id = row.dataset.id;
        if (id) actions.selectPrompt(id);
      }
      row.focus();
    }
  }

  return (
    // Out of reach while a dialog or the editor is open; a press on it must not pull focus out of the dialog.
    <div className="pb-search" onMouseDown={blocked ? keepFocus : undefined}
      onFocus={() => setFocused(true)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      <TextBox
        ref={inputRef}
        type="search"
        value={text}
        disabled={blocked}
        onChange={(value, event) => {
          if ((event.nativeEvent as Partial<InputEvent>).isComposing && !/^[ㄱ-ㅎ]+$/.test(value)) setText(value);
          else search(value);
        }}
        onCompositionEnd={(event) => search(event.currentTarget.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("검색 — 이름, 태그, 본문, 초성")}
        title={t("스마트 검색: tag:태그, cat:카테고리, fav:true, var:true")}
        aria-label={t("프롬프트 검색")}
        aria-keyshortcuts="Control+F Control+K"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        leading={<Icon name="search" size={12} />}
        trailing={onlyWithVariables ? (
          <button type="button" className="pb-search__chip" disabled={blocked}
            onClick={() => { actions.setOnlyWithVariables(false); inputRef.current?.focus(); }}>
            {t("변수 있는 것만")} ×
          </button>
        ) : !blocked && !focused && !text ? <span aria-hidden="true">Ctrl+F</span> : undefined}
      />
      {!blocked && focused && <div className="pb-search__filters" role="group" aria-label={t("검색 필터")}>
        <button type="button" className="pb-search__chip" aria-pressed={favoritesActive}
          onClick={toggleFavorites}>{t("즐겨찾기")}</button>
        <button type="button" className="pb-search__chip" aria-pressed={onlyWithVariables}
          onClick={() => { actions.setOnlyWithVariables(!onlyWithVariables); inputRef.current?.focus(); }}>{t("변수 있음")}</button>
        <button type="button" className="pb-search__chip" aria-pressed={queryTokens.includes('tag:')}
          onClick={() => insertFilter('tag')}>{t("태그")}:</button>
        <button type="button" className="pb-search__chip" aria-pressed={queryTokens.includes('cat:')}
          onClick={() => insertFilter('cat')}>{t("카테고리")}:</button>
      </div>}
    </div>
  );
}
