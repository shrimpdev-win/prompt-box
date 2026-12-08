import { useActions, useAppState, type AppState } from '../store';
import { CategoryDialog } from './CategoryDialog';
import { DeleteCategoryDialog } from './DeleteCategoryDialog';
import { ReplaceImportDialog } from './ReplaceImportDialog';
import { SettingsDialog } from './SettingsDialog';
import './dialogs.css';

export { requestReplaceImport, useReplaceImportRequested } from './ReplaceImportDialog';

const selectDialog = (s: AppState) => s.dialog;

function StoreDialog() {
  const dialog = useAppState(selectDialog);
  const actions = useActions();
  const close = actions.closeDialog;

  switch (dialog.kind) {
    case 'settings':
      return <SettingsDialog onClose={close} />;
    case 'category-create':
      return <CategoryDialog key="create" mode="create" categoryId={null} onClose={close} />;
    case 'category-edit':
      return <CategoryDialog key={`edit:${dialog.targetId}`} mode="edit" categoryId={dialog.targetId} onClose={close} />;
    case 'category-delete':
      return <DeleteCategoryDialog key={`delete:${dialog.targetId}`} categoryId={dialog.targetId} onClose={close} />;
    default:
      return null;
  }
}

/**
 * The shell's dialogs (settings, category create/edit/delete), driven by
 * `dialog` state, plus the replace-import confirmation. Each opening mounts a
 * fresh dialog, so forms start from the store.
 */
export function ShellDialogs() {
  return (
    <>
      <StoreDialog />
      <ReplaceImportDialog />
    </>
  );
}
