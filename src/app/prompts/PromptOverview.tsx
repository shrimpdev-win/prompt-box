import { t, useLocale } from '../../lib/i18n';
import { getPromptCatalogEntry } from '../../lib/catalogGuide';
import type { Prompt, VariableSpec } from '../../lib/types';
import { CatalogGuide, type CatalogNavigation } from './CatalogGuide';
import { TemplatePreview } from './TemplatePreview';

interface PromptOverviewProps {
  prompt: Prompt;
  specs: readonly VariableSpec[];
  catalogNavigation?: CatalogNavigation;
}

/** Explain the selected prompt before asking the user to supply anything. */
export function PromptOverview({ prompt, specs, catalogNavigation }: PromptOverviewProps) {
  useLocale();
  const guide = getPromptCatalogEntry(prompt);
  return (
    <div className="pb-prompt-overview">
      <section>
        <h3>{t("프롬프트 내용")}</h3>
        <TemplatePreview template={prompt.template} compact />
      </section>
      {prompt.description.trim() && (
        <section>
          <h3>{t("어떤 프롬프트인가요")}</h3>
          <p>{prompt.description.trim()}</p>
        </section>
      )}
      {prompt.usageNote.trim() && (
        <section>
          <h3>{t("언제 쓰나요")}</h3>
          <p>{prompt.usageNote.trim()}</p>
        </section>
      )}
      {guide && <CatalogGuide key={prompt.id} entry={guide} navigation={catalogNavigation} />}
      {!guide && specs.length > 0 && (
        <section>
          <h3>{t("사용할 때 준비할 입력")}</h3>
          <dl className="pb-prompt-overview__inputs">
            {specs.map(spec => (
              <div key={spec.name}>
                <dt>{spec.name}</dt>
                {spec.description && <dd>{spec.description}</dd>}
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
