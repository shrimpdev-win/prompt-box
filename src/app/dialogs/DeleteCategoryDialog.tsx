import { t, useLocale } from '../../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import { Dialog, Select } from '../../ui';
import { selectCategories, selectCounts, useActions, useAppState } from '../store';

interface DeleteCategoryDialogProps {
  categoryId: string | null;
  onClose(): void;
}

/**
 * The tree item (or its menu) that opened the dialog went away with the
 * category: keyboard focus goes to the nav tree instead (the current view's item, else the first).
 */
function navFocusFallback(): HTMLElement | null {
  const nav = document.querySelector('.pb-nav');
  return (
    nav?.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]') ??
    nav?.querySelector<HTMLElement>('[role="treeitem"]') ??
    null
  );
}

/** Confirms deleting a category and picks where its prompts move. */
export function DeleteCategoryDialog({ categoryId, onClose }: DeleteCategoryDialogProps) {
  useLocale();
  const categories = useAppState(selectCategories);
  const counts = useAppState(selectCounts);
  const actions = useActions();

  const category = categories.find((c) => c.id === categoryId) ?? null;
  const others = categories.filter((c) => c.id !== categoryId);
  const [moveTo, setMoveTo] = useState(others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const promptCount = category ? (counts.byCategory[category.id] ?? 0) : 0;
  const isLast = others.length === 0;
  const target = others.find((c) => c.id === moveTo) ?? others[0] ?? null;

  // The category vanished (e.g. replaced by an import): nothing left to confirm.
  useEffect(() => {
    if (!category && !busy) onClose();
  }, [category, busy, onClose]);
  if (!category) return null;

  async function confirm() {
    if (!category || !target || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const ok = await actions.deleteCategory(category.id, target.id);
      if (mounted.current && ok) onClose();
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const name = category?.name ?? '';
  const quoted = `‘${name}’`;

  return (
    <Dialog
      open
      title={t("카테고리 삭제")}
      onClose={() => { if (!busyRef.current) onClose(); }}
      returnFocus={navFocusFallback}
      primary={{
        label: busy ? t("삭제 중…") : t("삭제"),
        danger: true,
        onClick: () => void confirm(),
        disabled: !category || isLast || !target || busy,
      }}
    >
      <fieldset className="pb-delete-category pb-category-fields" disabled={busy} aria-busy={busy}>
        {isLast ? (
          <p className="pb-dialog-text">
            {t("{0} 카테고리는 마지막 카테고리라서 삭제할 수 없어요. 새 카테고리를 먼저 만든 다음 삭제해 주세요.", quoted)}</p>
        ) : promptCount > 0 ? (
          <>
            <p className="pb-dialog-text">
              {t("{0} 카테고리를 삭제하면 안에 있는 프롬프트 {1}개를 다른 카테고리로 옮겨요. 프롬프트는 삭제되지 않아요.", quoted, promptCount)}</p>
            <Select
              label={t("옮길 카테고리")}
              value={target?.id ?? ''}
              onChange={setMoveTo}
              options={others.map((c) => ({ value: c.id, label: c.name }))}
            />
          </>
        ) : (
          <p className="pb-dialog-text">
            {quoted}{' '}{t("카테고리를 삭제할까요? 이 카테고리에는 프롬프트가 없어요.")}</p>
        )}
      </fieldset>
    </Dialog>
  );
}
