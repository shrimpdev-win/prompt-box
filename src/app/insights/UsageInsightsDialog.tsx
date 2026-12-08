import { formatCount, formatNumber } from '../../lib/format';
import { t, useLocale } from '../../lib/i18n';
import { Dialog } from '../../ui';
import { categoryColor } from '../prompts/commands';
import { selectCategories, selectUsageInsights, useAppState } from '../store';
import './UsageInsightsDialog.css';

interface Props {
  onClose(): void;
  onSelectPrompt(id: string): void;
  onSelectCategory(id: string): void;
  onCleanUnused(): void;
}

export function UsageInsightsDialog({ onClose, onSelectPrompt, onSelectCategory, onCleanUnused }: Props) {
  useLocale();
  const insights = useAppState(selectUsageInsights);
  const categories = useAppState(selectCategories);
  const colorById = new Map(categories.map((category, index) => [category.id, categoryColor(index)]));
  const metrics = [
    [t("전체 프롬프트"), insights.totalPrompts],
    [t("총 사용 횟수"), insights.totalUses],
    [t("최근 30일 활성"), insights.activeLast30Days],
    [t("아직 사용 안 함"), insights.unusedPrompts],
    [t("변수 있는 프롬프트"), insights.promptsWithVariables],
  ] as const;
  const maxUses = insights.topPrompts[0]?.useCount || 1;
  return <Dialog open width={640} title={t("사용 현황")} onClose={onClose} closeLabel={t("닫기")}
    secondary={insights.unusedPrompts > 0 ? { label: t("미사용 프롬프트 정리하기"), onClick: () => {
      onClose();
      onCleanUnused();
    } } : undefined}>
    <div className="pb-insights">
      <p>{t("로컬에 저장된 사용 횟수와 마지막 사용 시각을 기준으로 보여줘요.")}</p>
      <dl className="pb-insights__metrics">{metrics.map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{formatNumber(value)}</dd></div>
      )}</dl>
      <section><h3>{t("자주 쓰는 프롬프트")}</h3>
        {insights.topPrompts.length ? <ol className="pb-insights__ranking">{insights.topPrompts.map(prompt =>
          <li key={prompt.id}><button type="button" onClick={() => { onClose(); onSelectPrompt(prompt.id); }}>
            <span>{prompt.title}</span><span>{formatCount(prompt.useCount)}</span>
            <i aria-hidden="true" style={{ width: (100 * prompt.useCount / maxUses) + '%' }} />
          </button></li>
        )}</ol> : <p>{t("아직 사용 기록이 없어요. 프롬프트를 복사하거나 붙여넣어 보세요.")}</p>}
      </section>
      <section><h3>{t("카테고리별 현황")}</h3>
        <ul className="pb-insights__categories">{[...insights.categories].sort((a, b) => b.totalUses - a.totalUses).map(category =>
          <li key={category.categoryId} style={{ borderInlineStartColor: colorById.get(category.categoryId) }}>
            <button type="button" onClick={() => { onClose(); onSelectCategory(category.categoryId); }}>
              <span>{category.name}</span>
              <span>{t("{0}개 · {1}회", formatNumber(category.promptCount), formatNumber(category.totalUses))}</span>
            </button>
          </li>
        )}</ul>
      </section>
    </div>
  </Dialog>;
}
