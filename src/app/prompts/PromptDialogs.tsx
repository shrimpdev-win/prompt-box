import { t, useLocale } from '../../lib/i18n';
import { useEffect, useState } from 'react';
import type { Prompt } from '../../lib/types';
import { selectCategories, useActions, useAppState, type AppState } from '../store';
import { DeletePromptDialog } from './PromptActionDialogs';
import { PromptEditorDialog } from './PromptEditorDialog';

const selectEditor = (s: AppState) => s.editor;
const selectViewCategoryId = (s: AppState) => (s.view.kind === 'category' ? s.view.categoryId : null);
const selectEditingPrompt = (s: AppState): Prompt | null => {
  const editor = s.editor;
  if (!editor.open || editor.mode !== 'edit') return null;
  return s.library?.prompts.find((p) => p.id === editor.promptId) ?? null;
};
const selectDialogKind = (s: AppState) => s.dialog.kind;
/** Target of the prompt-delete dialog. */
const selectDialogPrompt = (s: AppState): Prompt | null => {
  const { kind, targetId } = s.dialog;
  if (kind !== 'prompt-delete' || targetId === null) return null;
  return s.library?.prompts.find((p) => p.id === targetId) ?? null;
};

/**
 * Where keyboard focus goes when a prompt dialog closes and the button that
 * opened it is gone (the last prompt of the view was deleted): the table's
 * current row, else the reading pane's heading, else the current nav item.
 */
function promptFocusFallback(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('.pb-table__row[tabindex="0"]') ??
    document.querySelector<HTMLElement>('.pb-pane__title') ??
    document.querySelector<HTMLElement>('.pb-nav [aria-selected="true"]')
  );
}

/** Prompt editor and delete-confirm dialogs, driven by `editor` / `dialog` state. */
export function PromptDialogs() {
  useLocale();
  const kind = useAppState(selectDialogKind);
  const target = useAppState(selectDialogPrompt);
  const actions = useActions();

  // A delete dialog whose prompt no longer exists closes itself. 'preview' has no dialog in v2 (the reading
  // pane's 완성본 tab shows the filled text), so it is closed right away instead of blocking the shortcuts.
  const stale = kind === 'preview' || (kind === 'prompt-delete' && target === null);
  useEffect(() => {
    if (stale) actions.closeDialog();
  }, [stale, actions]);

  return (
    <>
      <EditorDialogContainer />
      <DeleteDialogContainer />
    </>
  );
}

function EditorDialogContainer() {
  useLocale();
  const editor = useAppState(selectEditor);
  const editing = useAppState(selectEditingPrompt);
  const categories = useAppState(selectCategories);
  const viewCategoryId = useAppState(selectViewCategoryId);
  const actions = useActions();

  // Every opening of the editor mounts a fresh dialog (new key), so the draft starts from the store.
  const sessionKey = !editor.open
    ? null
    : editor.mode === 'create'
      ? `create:${editor.categoryId ?? ''}`
      : `edit:${editor.promptId}`;
  const [session, setSession] = useState<{ key: string | null; serial: number }>({ key: null, serial: 0 });
  if (session.key !== sessionKey) {
    setSession({ key: sessionKey, serial: sessionKey === null ? session.serial : session.serial + 1 });
  }

  if (session.serial === 0) return null;
  return (
    <PromptEditorDialog
      key={session.serial}
      open={editor.open}
      prompt={editing}
      defaultCategoryIds={editor.open && editor.mode === 'create' ? [editor.categoryId, viewCategoryId] : []}
      categories={categories}
      onSave={(prompt, expected) => actions.savePrompt(prompt, expected)}
      onClose={() => actions.closeEditor()}
      onRecoveryProblem={(message) => actions.showToast({ severity: 'caution', title: t("이전 초안 복구본을 확인해 주세요"), message })}
      returnFocus={promptFocusFallback}
    />
  );
}

function DeleteDialogContainer() {
  useLocale();
  const kind = useAppState(selectDialogKind);
  const prompt = useAppState(selectDialogPrompt);
  const actions = useActions();
  const [busy, setBusy] = useState(false);

  const open = kind === 'prompt-delete' && prompt !== null;

  async function confirm() {
    if (!prompt || busy) return;
    setBusy(true);
    try {
      if (await actions.deletePrompt(prompt.id)) actions.closeDialog();
    } finally {
      setBusy(false);
    }
  }

  return (
    <DeletePromptDialog
      open={open}
      title={prompt?.title ?? ''}
      busy={busy}
      onConfirm={() => void confirm()}
      onClose={() => { if (!busy) actions.closeDialog(); }}
      returnFocus={promptFocusFallback}
    />
  );
}
