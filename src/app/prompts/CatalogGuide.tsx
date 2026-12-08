import { t, useLocale } from '../../lib/i18n';
import { useId } from 'react';
import { getCatalogEntries, getCatalogEntry, type CatalogEntry } from '../../lib/catalogGuide';
import { Button } from '../../ui';

export interface CatalogNavigation {
  titlesById: ReadonlyMap<string, string>;
  onNavigate(id: string): void;
}

export function CatalogGuide({ entry, navigation }: { entry: CatalogEntry; navigation?: CatalogNavigation }) {
  useLocale();
  const selectId = useId();
  const siblings = getCatalogEntries(entry.locale).filter(item => item.group === entry.group);
  const previous = entry.previousId ? getCatalogEntry(entry.previousId, entry.locale) : undefined;
  const next = entry.nextId ? getCatalogEntry(entry.nextId, entry.locale) : undefined;
  const previousTitle = previous && navigation?.titlesById.get(previous.id);
  const nextTitle = next && navigation?.titlesById.get(next.id);
  return (
    <details className="pb-catalog-guide">
      <summary>{t("활용 가이드 보기")}</summary>
      <p className="pb-catalog-guide__phase">{entry.phase} · {entry.order + 1} / {siblings.length}</p>
      <h3>{t("만들 산출물")}</h3>
      <ul>{entry.outputs.map(item => <li key={item}>{item}</li>)}</ul>
      <h3>{t("준비 자료")}</h3>
      <ul>{entry.inputs.map(item => <li key={item}>{item}</li>)}</ul>
      <h3>{t("완료 기준")}</h3>
      <ul>{entry.checks.map(item => <li key={item}>{item}</li>)}</ul>
      <h3>{t("다음 단계 인계")}</h3>
      <p>{entry.handoff}</p>
      {navigation && (
        <div className="pb-catalog-guide__navigation">
          <h3>{t("관련 작업")}</h3>
          <p>{t("필요한 작업을 바로 골라 사용하세요. 이어서 작업할 때는 결과물과 남은 확인 사항을 다음 프롬프트의 자료 입력란에 넣으세요.")}</p>
          <label htmlFor={selectId}>{t("단계 바로 가기")}</label>
          <select id={selectId} value={entry.id} onChange={event => navigation.onNavigate(event.target.value)}>
            {siblings.map(item => {
              const title = navigation.titlesById.get(item.id);
              return (
                <option key={item.id} value={item.id} disabled={title === undefined}>
                  {title ?? `${item.title}${t(" (라이브러리에 없음)")}`}
                </option>
              );
            })}
          </select>
          <div className="pb-catalog-guide__buttons">
            <Button size="sm" disabled={previousTitle === undefined}
              title={previousTitle} onClick={() => previous && navigation.onNavigate(previous.id)}>{t("이전 단계")}</Button>
            <Button size="sm" disabled={nextTitle === undefined}
              title={nextTitle} onClick={() => next && navigation.onNavigate(next.id)}>{t("다음 단계")}</Button>
          </div>
        </div>
      )}
    </details>
  );
}
