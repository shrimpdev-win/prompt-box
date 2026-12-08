import { useEffect, useState } from 'react';
import { getStartInTray, setStartInTray } from '../../lib/api';
import { t, useLocale } from '../../lib/i18n';
import { Button, InfoBar, ToggleSwitch } from '../../ui';

type StartupSetting =
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'ready' | 'saving'; enabled: boolean }
  | { kind: 'error'; operation: 'read' | 'save'; enabled?: boolean };

export function StartInTraySetting() {
  useLocale();
  const [setting, setSetting] = useState<StartupSetting>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void getStartInTray().then(
      (enabled) => {
        if (active) setSetting(enabled === null ? { kind: 'unavailable' } : { kind: 'ready', enabled });
      },
      () => {
        if (active) setSetting({ kind: 'error', operation: 'read' });
      },
    );
    return () => { active = false; };
  }, [attempt]);

  const enabled = 'enabled' in setting ? setting.enabled : undefined;

  async function change(next: boolean) {
    if (enabled === undefined || setting.kind === 'saving') return;
    setSetting({ kind: 'saving', enabled });
    try {
      setSetting({ kind: 'ready', enabled: await setStartInTray(next) });
    } catch {
      const actual = await getStartInTray().catch(() => null);
      setSetting({ kind: 'error', operation: 'save', enabled: actual ?? undefined });
    }
  }

  return (
    <>
      {enabled !== undefined && (
        <div aria-busy={setting.kind === 'saving' || undefined}>
          <ToggleSwitch
            label={t("Windows 로그인 시 트레이에서 시작")}
            description={`${t("Windows에 로그인하면 라이브러리 창을 열지 않고 PromptBox를 시작해요.")} ${t("다시 열려면 작업 표시줄의 PromptBox 트레이 아이콘을 클릭하세요. 아이콘이 보이지 않으면 숨겨진 아이콘 표시(∧)를 여세요.")}`}
            checked={enabled}
            disabled={setting.kind === 'saving'}
            onChange={(next) => void change(next)}
          />
        </div>
      )}
      {setting.kind === 'error' && (
        <InfoBar
          severity="critical"
          title={setting.operation === 'read'
            ? t("Windows 시작 설정을 확인하지 못했어요.")
            : t("Windows 시작 설정을 바꾸지 못했어요.")}
          action={enabled === undefined && (
            <Button onClick={() => {
              setSetting({ kind: 'loading' });
              setAttempt((count) => count + 1);
            }}>{t("다시 시도")}</Button>
          )}
        />
      )}
    </>
  );
}
