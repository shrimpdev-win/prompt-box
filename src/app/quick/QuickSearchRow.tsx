import { t, useLocale } from '../../lib/i18n';
import type { ChangeEvent, RefObject } from 'react';
import type { Category } from '../../lib/types';
import type { View } from '../store';
import { LibraryGlyph, PinGlyph, SearchGlyph } from './icons';
import { cx } from './quickModel';

export interface QuickSearchRowProps {
  inputRef: RefObject<HTMLInputElement | null>;
  /** What the box shows (runs ahead of the store while the IME composes). */
  text: string;
  /** Text typed while composing: shown, not searched. */
  onComposeText(value: string): void;
  /** Committed text: searched. */
  onSearch(value: string): void;
  listboxId: string;
  activeOptionId: string | undefined;
  resultsOpen: boolean;
  categories: readonly Category[];
  view: View;
  onScopeChange(categoryId: string | null): void;
  pinned: boolean;
  onTogglePin(): void;
  onOpenLibrary(): void;
  onClose(): void;
}

const ALL_SCOPE = '';

/** 44px top row: search box (combobox over the results), category scope, pin, open library. The row is the drag region. */
export function QuickSearchRow({
  inputRef,
  text,
  onComposeText,
  onSearch,
  listboxId,
  activeOptionId,
  resultsOpen,
  categories,
  view,
  onScopeChange,
  pinned,
  onTogglePin,
  onOpenLibrary,
  onClose,
}: QuickSearchRowProps) {
  useLocale();
  const scope = view.kind === 'category' && view.categoryId ? view.categoryId : ALL_SCOPE;

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const value = event.currentTarget.value;
    if ((event.nativeEvent as Partial<InputEvent>).isComposing && !/^[ㄱ-ㅎ]+$/.test(value)) onComposeText(value);
    else onSearch(value);
  }

  return (
    <div className="pb-quick__search" data-tauri-drag-region>
      <span className="pb-quick__search-icon" data-tauri-drag-region>
        <SearchGlyph />
      </span>
      <input
        ref={inputRef}
        type="search"
        className="pb-quick__search-input"
        role="combobox"
        aria-label={t("프롬프트 찾기")}
        aria-autocomplete="list"
        aria-expanded={resultsOpen}
        aria-controls={resultsOpen ? listboxId : undefined}
        aria-activedescendant={resultsOpen ? activeOptionId : undefined}
        placeholder={t("프롬프트 찾기 (초성도 돼요)")}
        title={t("스마트 검색: tag:태그, cat:카테고리, fav:true, var:true")}
        value={text}
        onChange={handleChange}
        onCompositionEnd={(event) => onSearch(event.currentTarget.value)}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="go"
        data-quick-tab="0"
      />
      <select
        className="pb-quick__scope"
        aria-label={t("범위")}
        value={scope}
        onChange={(event) => onScopeChange(event.currentTarget.value || null)}
        data-quick-tab="200"
      >
        <option value={ALL_SCOPE}>{t("전체 카테고리")}</option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={cx('pb-quick__icon-button', pinned && 'pb-quick__icon-button--on')}
        aria-label={t("창 고정")}
        title={pinned ? t("창 고정 해제") : t("창 고정 (다른 곳을 눌러도 닫히지 않아요)")}
        aria-pressed={pinned}
        onClick={onTogglePin}
        data-quick-tab="201"
      >
        <PinGlyph filled={pinned} />
      </button>
      <button
        type="button"
        className="pb-quick__icon-button"
        aria-label={t("라이브러리 열기")}
        title={t("라이브러리 열기 (Ctrl+L)")}
        aria-keyshortcuts="Control+L"
        onClick={onOpenLibrary}
        data-quick-tab="202"
      >
        <LibraryGlyph />
      </button>
      <button type="button" className="pb-quick__icon-button" aria-label={t("닫기")} title={t("닫기")} onClick={onClose} data-quick-tab="203">
        ×
      </button>
    </div>
  );
}
