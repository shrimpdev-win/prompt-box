import { t, useLocale } from '../../lib/i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../../ui';
import { parseVariables } from '../../lib/template';
import { selectCategories, selectVisiblePrompts, useActions, useAppState, type AppState } from '../store';
import { promptMenuItems } from './commands';
import { PromptTableView } from './PromptTableView';

const selectStatus = (s: AppState) => s.status;
const selectSelectedId = (s: AppState) => s.selectedPromptId;
const selectSort = (s: AppState) => s.sort;
const selectSortDirection = (s: AppState) => s.sortDirection;
const selectQuery = (s: AppState) => s.query.trim();
const selectView = (s: AppState) => s.view;
const selectOnlyWithVariables = (s: AppState) => s.onlyWithVariables;

/** Re-renders once a minute so `N분 전` stays current. */
function useMinuteTick(): number {
  useLocale();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  useLocale();
  return (
    <>
      <p className="pb-table__empty-title">{title}</p>
      {hint && <p className="pb-table__empty-hint">{hint}</p>}
      {action && <div className="pb-table__empty-action">{action}</div>}
    </>
  );
}

/** The details table of the current view or search (store-connected). */
export function PromptTable({ focusRowId, onFocusHandled, onStartFill }: {
  focusRowId?: string | null; onFocusHandled?(): void; onStartFill(id: string): void;
}) {
  useLocale();
  const status = useAppState(selectStatus);
  const prompts = useAppState(selectVisiblePrompts);
  const categories = useAppState(selectCategories);
  const selectedId = useAppState(selectSelectedId);
  const sort = useAppState(selectSort);
  const sortDirection = useAppState(selectSortDirection);
  const query = useAppState(selectQuery);
  const view = useAppState(selectView);
  const onlyWithVariables = useAppState(selectOnlyWithVariables);
  const fixedRecentOrder = view.kind === 'recent' && !query;
  const actions = useActions();
  const now = useMinuteTick();

  if (status !== 'ready') return null;

  const create = (
    <Button icon="plus" onClick={() => actions.openCreatePrompt(view.kind === 'category' ? view.categoryId : null)}>{t("새 프롬프트")}</Button>
  );
  const showAll = <Button onClick={() => {
    actions.setView({ kind: 'all', categoryId: null });
    actions.setOnlyWithVariables(false);
  }}>{t("전체 프롬프트 보기")}</Button>;
  let empty: ReactNode;
  if (query) {
    empty = (
      <Empty
        title={t("‘{0}’에 맞는 프롬프트가 없어요", query)}
        hint={t("이름, 태그, 본문, 초성으로 찾을 수 있어요.")}
        action={<Button onClick={() => actions.setQuery('')}>{t("검색 지우기")}</Button>}
      />
    );
  } else if (onlyWithVariables) {
    empty = (
      <Empty
        title={t("변수가 있는 프롬프트가 없어요")}
        hint={t("‘변수 있는 것만’을 끄면 모든 프롬프트가 보여요.")}
        action={<>
          <Button onClick={() => actions.setOnlyWithVariables(false)}>{t("필터 해제")}</Button>
          {(view.kind === 'favorites' || view.kind === 'recent') && showAll}
        </>}
      />
    );
  } else {
    switch (view.kind) {
      case 'category':
        empty = <Empty title={t("이 카테고리에 아직 프롬프트가 없어요")} action={create} />;
        break;
      case 'favorites':
        empty = <Empty title={t("즐겨찾기한 프롬프트가 없어요")} hint={t("자주 쓰는 프롬프트를 고르고 Ctrl+B를 누르면 여기에 모여요.")} action={showAll} />;
        break;
      case 'recent':
        empty = <Empty title={t("최근에 사용한 프롬프트가 없어요")} hint={t("프롬프트를 채워서 복사하면 여기에 나타나요.")} action={showAll} />;
        break;
      case 'withVariables':
        empty = <Empty title={t("변수가 있는 프롬프트가 없어요")} hint={t("템플릿에 {{이름}}처럼 쓰면 변수가 돼요.")} />;
        break;
      case 'tag':
        empty = <Empty title={t("#{0} 태그가 붙은 프롬프트가 없어요", view.tag ?? '')} />;
        break;
      default:
        empty = <Empty title={t("아직 프롬프트가 없어요")} hint={t("자주 쓰는 프롬프트를 저장해 두고 바로 꺼내 쓰세요.")} action={create} />;
    }
  }

  return (
    <PromptTableView
      prompts={prompts}
      searchQuery={query}
      categories={categories}
      selectedId={selectedId}
      focusRowId={focusRowId}
      onFocusHandled={onFocusHandled}
      sort={fixedRecentOrder ? 'recent' : sort}
      sortDirection={fixedRecentOrder ? 'desc' : sortDirection}
      sortFixed={fixedRecentOrder}
      now={now}
      onSort={(key, direction) => actions.setSort(key, direction)}
      onSelect={(id) => actions.selectPrompt(id)}
      onActivate={(id) => void actions.copyFilledPrompt(id)}
      onUse={prompt => {
        if (parseVariables(prompt.template).length) onStartFill(prompt.id);
        else {
          actions.selectPrompt(prompt.id);
          void actions.copyFilledPrompt(prompt.id);
        }
      }}
      onEdit={(id) => actions.openEditPrompt(id)}
      onDelete={(id) => actions.openDialog('prompt-delete', id)}
      menuItems={(prompt) => promptMenuItems(prompt, categories, actions)}
      empty={empty}
    />
  );
}
