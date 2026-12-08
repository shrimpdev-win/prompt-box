import { useEffect, useMemo, useState } from 'react';
import { t, useLocale } from '../../lib/i18n';
import { countSampleLanguageChanges, type SampleLanguage } from '../../lib/catalogMetadata';
import { Button, InfoBar, Select } from '../../ui';
import { useAppState } from '../store';
import { changeSampleLanguage } from '../store/actions';

export function SampleLanguageSettings({ languageChanged }: { languageChanged: boolean }) {
  const locale = useLocale();
  const library = useAppState(state => state.library);
  const readOnly = useAppState(state => state.storeStatus?.mode === 'readOnly');
  const [language, setLanguage] = useState<SampleLanguage>(locale);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  useEffect(() => {
    setLanguage(locale);
    setDone(null);
  }, [locale]);
  const affected = useMemo(() => library ? countSampleLanguageChanges(library, language) : 0, [library, language]);
  const showHint = languageChanged && locale === language && affected > 0 && !readOnly;
  async function apply() {
    if (busy || !affected) return;
    setBusy(true);
    setDone(null);
    try {
      const result = await changeSampleLanguage(language);
      if (result.ok) setDone(result.value.changed);
    } finally { setBusy(false); }
  }
  const applyButton = <Button disabled={busy || readOnly || !affected} onClick={() => void apply()}>
    {busy ? t('변경 중…') : t('기본 예제 언어 변경')}
  </Button>;
  return (
    <section className="pb-settings__section" aria-labelledby="pb-settings-samples">
      <h3 id="pb-settings-samples" className="pb-settings__heading">{t('기본 예제')}</h3>
      <p className="pb-settings__text">{t('화면 언어를 바꿔도 저장된 프롬프트는 바뀌지 않아요. 기본 예제는 여기서 별도로 바꿀 수 있어요.')}</p>
      {showHint && <InfoBar severity="informational" title={t('수정하지 않은 기본 예제 {0}개를 새 화면 언어로 바꿀 수 있어요.', affected)}
        action={applyButton} />}
      <Select label={t('기본 예제 언어')} value={language} disabled={busy} options={[
        { value: 'en', label: 'English' }, { value: 'ko', label: '한국어' },
        { value: 'zh', label: '中文（简体）' }, { value: 'ja', label: '日本語' },
      ]} onChange={value => { setLanguage(value as SampleLanguage); setDone(null); }} />
      <p className="pb-settings__text">{t('수정하지 않은 예제 {0}개가 바뀌어요. 직접 작성·수정한 항목은 보존하고, 삭제한 예제는 다시 추가하지 않아요.', affected)}</p>
      <p className="pb-settings__caption">{t('변경 전 라이브러리를 백업하며 즐겨찾기와 사용 기록을 유지해요. 입력값은 번역하지 않아요.')}</p>
      {!showHint && applyButton}
      {done !== null && <InfoBar severity="success" title={t('기본 예제 {0}개의 언어를 바꿨어요.', done)} />}
    </section>
  );
}
