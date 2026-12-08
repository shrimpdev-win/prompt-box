import { t, useLocale } from '../../lib/i18n';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { newId } from '../../lib/id';
import { samePromptContent } from '../../lib/promptContent';
import { hideMainWindow, onCloseRequested, onQuitRequested, quitApp, setEditorDirty } from '../../lib/api';
import type { Category, Prompt } from '../../lib/types';
import { Button, Dialog, InfoBar } from '../../ui';
import {
  buildPrompt,
  draftFromPrompt,
  emptyDraft,
  isDraftValid,
  resolveCategoryId,
  validateDraft,
  type PromptDraft,
} from './editorModel';
import { PromptEditorForm } from './PromptEditorForm';
import { useEditorRecovery } from './useEditorRecovery';

export interface PromptEditorDialogProps {
  open: boolean;
  /**
   * The prompt to edit, or null to create one. Read once, when the component
   * mounts — mount a fresh instance (new `key`) for every editing session.
   */
  prompt: Prompt | null;
  /** For a new prompt: preferred categories in order (first existing one wins, else the first category). */
  defaultCategoryIds?: readonly (string | null | undefined)[];
  categories: readonly Category[];
  /** Persists the prompt; the dialog stays open while the returned promise is pending. */
  onSave(prompt: Prompt, expected?: Prompt): unknown;
  onClose(): void;
  /** Reports recovery cleanup failures after the saved editor has closed. */
  onRecoveryProblem?(message: string): void;
  /** Id for a new prompt (default: a random UUID from src/lib/id.ts, which also works without crypto.randomUUID). */
  createId?: () => string;
  /** Focus target on close when there is no opener to go back to (Dialog `returnFocus`). */
  returnFocus?: () => HTMLElement | null;
}

const randomId = () => newId();
type CloseTarget = 'editor' | 'window' | 'quit';

/** The 새 프롬프트 / 프롬프트 편집 dialog, with the unsaved-changes confirm. */
export function PromptEditorDialog({
  open,
  prompt,
  defaultCategoryIds = [],
  categories,
  onSave,
  onClose,
  onRecoveryProblem,
  createId = randomId,
  returnFocus,
}: PromptEditorDialogProps) {
  useLocale();
  const [session, setSession] = useState(() => {
    const base = prompt;
    const categoryId = resolveCategoryId(base ? [base.categoryId] : defaultCategoryIds, categories);
    const initial = base ? draftFromPrompt(base, categoryId) : emptyDraft(categoryId);
    return { base, initial, id: base ? base.id : createId() };
  });
  const [draft, setDraft] = useState(session.initial);
  const draftRef = useRef(draft);
  const recovery = useEditorRecovery();
  const awaitingRecovery = recovery.recovery.kind === 'ready' || recovery.recovery.kind === 'invalid';
  const fieldsRef = useRef<HTMLFieldSetElement>(null);
  const wasAwaitingRecovery = useRef(awaitingRecovery);
  const [restored, setRestored] = useState(false);
  const [saving, setSaving] = useState(false);
  const [renamePending, setRenamePending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [closeTarget, setCloseTarget] = useState<CloseTarget>('editor');
  const [submitAttempts, setSubmitAttempts] = useState(0);
  const pendingQuitRef = useRef(false);
  const pendingCloseRef = useRef(false);
  const savingRef = useRef(false);
  const mounted = useRef(true);
  const [saveError, setSaveError] = useState('');
  const [listenerProblem, setListenerProblem] = useState(false);
  const conflict = !!session.base && (!prompt || !samePromptContent(session.base, prompt));

  const categoryIds = useMemo(() => categories.map((category) => category.id), [categories]);
  const errors = validateDraft(draft, categoryIds);
  const valid = isDraftValid(errors);
  // Raw edits (including incomplete tags/options and whitespace) are worth
  // recovering even when the eventual saved Prompt would be unchanged.
  const initialJson = useMemo(() => JSON.stringify(session.initial), [session.initial]);
  const dirty = useMemo(() => renamePending || JSON.stringify(draft) !== initialJson, [draft, initialJson, renamePending]);

  function changeDraft(update: PromptDraft | ((current: PromptDraft) => PromptDraft), restoring = false) {
    const next = typeof update === 'function' ? update(draftRef.current) : update;
    if (next === draftRef.current) return;
    draftRef.current = next;
    setDraft(next);
    recovery.remember(next, restoring || JSON.stringify(next) !== initialJson);
  }

  function restoreDraft() {
    if (recovery.recovery.kind !== 'ready') return;
    const recovered = recovery.recovery.draft;
    const categoryId = resolveCategoryId([recovered.categoryId, ...defaultCategoryIds], categories);
    setSession({ base: null, initial: emptyDraft(categoryId), id: createId() });
    recovery.setRecovery({ kind: 'empty' });
    setRestored(true);
    changeDraft({ ...recovered, categoryId }, true);
  }

  useEffect(() => {
    if (wasAwaitingRecovery.current && !awaitingRecovery) {
      fieldsRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
    wasAwaitingRecovery.current = awaitingRecovery;
  }, [awaitingRecovery]);

  useEffect(() => {
    void setEditorDirty(open && dirty).catch(() => {});
  }, [open, dirty]);
  useEffect(
    () => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        void setEditorDirty(false).catch(() => {});
      };
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const stops: (() => void)[] = [];
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const failed = new Set<'quit' | 'window'>();
    setListenerProblem(false);
    function receive(target: 'quit' | 'window') {
      if (disposed) return;
      if (savingRef.current) {
        if (target === 'quit') pendingQuitRef.current = true;
        else pendingCloseRef.current = true;
        return;
      }
      setCloseTarget((current) => current === 'quit' ? current : target);
      setConfirmOpen(true);
    }
    async function subscribe(target: 'quit' | 'window', delay = 250) {
      try {
        const listen = target === 'quit' ? onQuitRequested : onCloseRequested;
        const unlisten = await listen(() => receive(target));
        if (disposed) unlisten();
        else {
          stops.push(unlisten);
          if (failed.delete(target)) setListenerProblem(failed.size > 0);
        }
      } catch {
        if (disposed) return;
        failed.add(target);
        setListenerProblem(true);
        const timer = setTimeout(() => {
          timers.delete(timer);
          void subscribe(target, Math.min(delay * 2, 10000));
        }, delay);
        timers.add(timer);
      }
    }
    void subscribe('quit');
    void subscribe('window');
    return () => {
      disposed = true;
      timers.forEach(timer => clearTimeout(timer));
      stops.forEach(stop => stop());
    };
  }, [open]);

  useEffect(() => {
    if (!open || !dirty) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [open, dirty]);

  useLayoutEffect(() => {
    if (!submitAttempts) return;
    const first = fieldsRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!first) return;
    const details = first.closest('details');
    if (details) details.open = true;
    first.scrollIntoView?.({ block: 'nearest' });
    first.focus({ preventScroll: true });
  }, [submitAttempts]);

  function finishClose(target: CloseTarget) {
    onClose();
    if (target !== 'editor') {
      void setEditorDirty(false).then(() => target === 'quit' ? quitApp() : hideMainWindow()).catch(() => {});
    }
  }

  async function save() {
    if (!open || savingRef.current || confirmOpen || awaitingRecovery) return;
    if (renamePending) {
      fieldsRef.current?.querySelector<HTMLInputElement>('[data-pending-rename]')?.focus();
      return;
    }
    if (!valid) {
      setSubmitAttempts(n => n + 1);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    let saved = false;
    try {
      const result = await onSave(
        buildPrompt(draft, conflict ? null : session.base, conflict ? createId() : session.id),
        conflict ? undefined : (session.base ?? undefined),
      );
      if (result === null || result === false || result === undefined) {
        if (mounted.current) setSaveError(t("저장하지 못했어요. 작성한 내용은 그대로 있어요. 오류를 확인한 뒤 다시 저장해 주세요."));
      }
      else {
        saved = true;
        if (!recovery.clear({ saved: true })) {
          onRecoveryProblem?.(t("프롬프트는 저장했지만 복구본은 유지했어요. 다른 편집 중인 내용일 수 있으니 다음 편집에서 최신 내용을 확인해 주세요."));
        }
        if (mounted.current) setSession((current) => ({ ...current, initial: draft }));
      }
    } catch (error) {
      if (mounted.current) setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      savingRef.current = false;
      const pending = pendingQuitRef.current ? 'quit' : pendingCloseRef.current ? 'window' : null;
      pendingQuitRef.current = false;
      pendingCloseRef.current = false;
      if (mounted.current) {
        setSaving(false);
        if (pending && saved) finishClose(pending);
        else if (pending) {
          setCloseTarget(pending);
          setConfirmOpen(true);
        }
      }
    }
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!open || confirmOpen || event.defaultPrevented || event.isComposing || event.altKey) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        (event.code === 'KeyS' || event.key.toLowerCase() === 's' || event.key === 'Enter')
      ) {
        event.preventDefault();
        if (!event.repeat) void save();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });

  function requestClose() {
    if (confirmOpen || savingRef.current) return;
    if (dirty) setConfirmOpen(true);
    else onClose();
  }

  return (
    <>
      <Dialog
        open={open}
        title={session.base ? t("프롬프트 편집") : t("새 프롬프트")}
        onClose={requestClose}
        width={720}
        workspace
        primary={{
          label: saving ? t("저장 중…") : conflict ? t("사본으로 저장") : t("저장"),
          onClick: () => void save(),
          disabled: saving || awaitingRecovery || renamePending,
        }}
        closeLabel={t("취소")}
        returnFocus={returnFocus}
      >
        {awaitingRecovery && (
          <InfoBar
            severity="caution"
            title={recovery.recovery.kind === 'ready' ? t("이전에 작성하던 초안이 있어요") : t("이전 초안을 읽을 수 없어요")}
            message={recovery.recovery.kind === 'ready'
              ? t("‘{0}’을 새 프롬프트로 복원할 수 있어요.", recovery.recovery.draft.title.trim().slice(0, 80) || t("제목 없는 초안"))
              : t("복구본의 형식이 올바르지 않아요. 초안을 버린 뒤 새로 작성할 수 있어요.")}
            action={<div className="pb-editor-recovery-actions">
              {recovery.recovery.kind === 'ready' && <Button size="sm" data-autofocus onClick={restoreDraft}>{t("새 프롬프트로 복원")}</Button>}
              <Button size="sm" data-autofocus={recovery.recovery.kind === 'invalid' || undefined} onClick={() => { recovery.clear(); }}>{t("초안 버리기")}</Button>
            </div>}
          />
        )}
        {restored && <InfoBar severity="informational" title={t("초안을 복원했어요")} message={t("저장하면 별도 프롬프트로 추가돼요. 카테고리와 내용을 확인해 주세요.")} />}
        {recovery.error && <InfoBar severity="critical" title={t("초안 복구본 보관 문제")} message={recovery.error} />}
        {conflict && (
          <InfoBar
            severity="caution"
            title={prompt ? t("다른 창에서 원본이 변경됐어요") : t("편집하던 원본이 삭제됐어요")}
            message={t("작성한 내용은 유지했어요. 사본으로 저장하면 별도 프롬프트로 보관할 수 있어요.")}
          />
        )}
        {saveError && <InfoBar severity="critical" title={t("저장 실패")} message={saveError} />}
        {listenerProblem && <InfoBar severity="caution" title={t("창 닫기 요청을 다시 연결하고 있어요.")}
          message={t("편집기에서 저장하거나 취소를 눌러 닫을 수 있어요.")} />}
        <p className="pb-editor-status" role="status">
          {dirty ? t("● 저장 안 됨") : t("변경 사항 없음")}
          {dirty && recovery.status === 'pending' && t(" · 복구본 보관 중…")}
          {dirty && recovery.status === 'stored' && t(" · 이 기기에 복구본 보관됨")}
          {t(" · Ctrl+S 저장 · Esc 닫기")}
        </p>
        <fieldset ref={fieldsRef} className="pb-editor-fields" disabled={saving || awaitingRecovery} aria-busy={saving}>
          <PromptEditorForm
            draft={draft}
            onChange={(update) => { if (open && !savingRef.current && !awaitingRecovery) changeDraft(update); }}
            categories={categories}
            errors={errors}
            submitted={submitAttempts > 0}
            onRenamePending={setRenamePending}
            onSubmit={() => void save()}
          />
        </fieldset>
      </Dialog>
      <Dialog
        open={open && confirmOpen}
        title={closeTarget === 'window' ? t("저장하지 않고 창을 닫을까요?") : t("저장하지 않고 닫을까요?")}
        onClose={() => {
          setConfirmOpen(false);
          setCloseTarget('editor');
        }}
        width={400}
        primary={{
          label: t("닫기"),
          danger: true,
          onClick: () => {
            if (!recovery.clear()) return;
            setSession((current) => ({ ...current, initial: draft }));
            setConfirmOpen(false);
            finishClose(closeTarget);
          },
        }}
        closeLabel={t("계속 편집")}
      >
        {recovery.error && <InfoBar severity="critical" title={t("초안을 버리지 못했어요")} message={recovery.error} />}
        <p className="pb-prompt-editor-confirm">{t("지금까지 입력한 내용과 이 기기의 복구본을 버려요.")}</p>
      </Dialog>
    </>
  );
}
