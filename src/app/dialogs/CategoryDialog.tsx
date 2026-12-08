import { t, useLocale } from '../../lib/i18n';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { newId } from '../../lib/id';
import { CATEGORY_ICONS, type Category, type CategoryIcon } from '../../lib/types';
import { Dialog, Icon, TextBox } from '../../ui';
import { selectCategories, useActions, useAppState } from '../store';

export const CATEGORY_NAME_MAX = 40;

/** Korean names of the category icons (aria-label / tooltip of the picker buttons). */
const ICON_LABELS: Record<CategoryIcon, string> = {
  get pen() { return t("펜"); },
  get code() { return t("코드"); },
  get translate() { return t("번역"); },
  get list() { return t("목록"); },
  get mail() { return t("메일"); },
  get book() { return t("책"); },
  get megaphone() { return t("확성기"); },
  get image() { return t("이미지"); },
  get folder() { return t("폴더"); },
  get chat() { return t("대화"); },
  get sparkle() { return t("반짝임"); },
  get lightbulb() { return t("전구"); },
  get briefcase() { return t("서류 가방"); },
  get chart() { return t("차트"); },
  get search() { return t("돋보기"); },
  get tag() { return t("태그"); },
};

/** Icon picker grid width in buttons (arrow ↑/↓ jump a row). */
const PICKER_COLUMNS = 8;

/** Length in code points, like the backend's `chars().count()`. */
function charCount(text: string): number {
  return Array.from(text).length;
}

export function validateCategoryName(name: string, categories: readonly Category[], selfId: string | null): string | null {
  const trimmed = name.trim();
  if (!trimmed) return t("이름을 입력하세요.");
  if (charCount(trimmed) > CATEGORY_NAME_MAX) return t("이름은 {0}자 이하로 입력하세요.", CATEGORY_NAME_MAX);
  const key = trimmed.normalize('NFC').toLowerCase();
  if (categories.some((c) => c.id !== selfId && c.name.trim().normalize('NFC').toLowerCase() === key)) {
    return t("같은 이름의 카테고리가 이미 있어요.");
  }
  return null;
}

interface IconPickerProps {
  value: CategoryIcon;
  onChange(icon: CategoryIcon): void;
}

/** 16 toggle buttons (36px); one tab stop, arrow keys move between them. */
function IconPicker({ value, onChange }: IconPickerProps) {
  useLocale();
  const [focusIndex, setFocusIndex] = useState(() => Math.max(0, CATEGORY_ICONS.indexOf(value)));
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = CATEGORY_ICONS.length - 1;
    let next = focusIndex;
    switch (event.key) {
      case 'ArrowRight':
        next = Math.min(last, focusIndex + 1);
        break;
      case 'ArrowLeft':
        next = Math.max(0, focusIndex - 1);
        break;
      case 'ArrowDown':
        next = Math.min(last, focusIndex + PICKER_COLUMNS);
        break;
      case 'ArrowUp':
        next = Math.max(0, focusIndex - PICKER_COLUMNS);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    setFocusIndex(next);
    buttons.current[next]?.focus();
  }

  return (
    <div className="pb-icon-picker" role="group" aria-labelledby="pb-icon-picker-label" onKeyDown={handleKeyDown}>
      {CATEGORY_ICONS.map((icon, index) => (
        <button
          key={icon}
          ref={(element) => {
            buttons.current[index] = element;
          }}
          type="button"
          className="pb-icon-picker__item"
          aria-pressed={icon === value}
          aria-label={ICON_LABELS[icon]}
          title={ICON_LABELS[icon]}
          tabIndex={index === focusIndex ? 0 : -1}
          onFocus={() => setFocusIndex(index)}
          onClick={() => onChange(icon)}
        >
          <Icon name={icon} size={16} />
        </button>
      ))}
    </div>
  );
}

interface CategoryDialogProps {
  mode: 'create' | 'edit';
  /** The category being edited (edit mode). */
  categoryId: string | null;
  onClose(): void;
}

/** Create or edit a category: name (≤ 40, unique) + icon. */
export function CategoryDialog({ mode, categoryId, onClose }: CategoryDialogProps) {
  useLocale();
  const categories = useAppState(selectCategories);
  const actions = useActions();
  const existing = mode === 'edit' ? (categories.find((c) => c.id === categoryId) ?? null) : null;

  const [name, setName] = useState(existing?.name ?? '');
  const [icon, setIcon] = useState<CategoryIcon>(existing?.icon ?? 'folder');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const error = validateCategoryName(name, categories, existing?.id ?? null);
  // "Empty" is only worth saying once the user has been in the field.
  const visibleError = error && (touched || name.trim() !== '') ? error : undefined;
  const missing = mode === 'edit' && existing === null;

  // The category being edited vanished (e.g. replaced by an import).
  useEffect(() => {
    if (missing && !busy) onClose();
  }, [missing, busy, onClose]);

  async function submit() {
    setTouched(true);
    if (busyRef.current || missing) return;
    if (error) {
      nameRef.current?.focus();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const order = existing?.order ?? categories.reduce((max, c) => Math.max(max, c.order), -1) + 1;
      const saved = await actions.saveCategory({ id: existing?.id ?? newId(), name: name.trim(), icon, order });
      // A store change may have replaced this dialog while the save was pending.
      if (!mounted.current || !saved) return;
      onClose();
      if (mode === 'create') actions.setView({ kind: 'category', categoryId: saved.id });
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function handleNameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void submit();
  }

  return (
    <Dialog
      open
      title={mode === 'create' ? t("새 카테고리") : t("카테고리 편집")}
      onClose={() => { if (!busyRef.current) onClose(); }}
      primary={{
        label: busy ? t("저장 중…") : mode === 'create' ? t("만들기") : t("저장"),
        onClick: () => void submit(),
        disabled: busy || missing || Boolean(name.trim() && error),
      }}
    >
      <fieldset className="pb-category-form pb-category-fields" disabled={busy} aria-busy={busy}>
        <TextBox
          ref={nameRef}
          label={t("이름")}
          value={name}
          onChange={setName}
          onKeyDown={handleNameKeyDown}
          onBlur={() => setTouched(true)}
          placeholder={t("예: 글쓰기")}
          autoComplete="off"
          hint={`${charCount(name.trim())}/${CATEGORY_NAME_MAX}`}
          error={visibleError}
        />
        <div className="pb-category-form__icons">
          <span id="pb-icon-picker-label" className="pb-category-form__label">{t("아이콘")}</span>
          <IconPicker value={icon} onChange={setIcon} />
        </div>
      </fieldset>
    </Dialog>
  );
}
