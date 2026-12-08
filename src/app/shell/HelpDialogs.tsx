import { t, useLocale } from '../../lib/i18n';
import { useState } from 'react';
import { isTauri } from '../../lib/api';
import { formatShortcut } from '../../lib/format';
import { getSystemVariables } from '../../lib/template';
import { Button, Dialog, InfoBar, Kbd } from '../../ui';
import { useActions, useAppState, type AppState } from '../store';
import { readStorage, writeStorage } from '../store/persistence';
import { openHelpDialog, useHelpDialog } from './shellEvents';
import { version } from '../../../package.json';
import appIcon from '../../../src-tauri/icons/app-icon.svg';

const SHORTCUT_GUIDE_KEY = 'promptbox.quick-shortcut-guide.dismissed';
const selectShortcut = (s: AppState) => s.library?.settings.globalShortcut ?? null;
const selectShortcutStatus = (s: AppState) => s.storeStatus?.shortcutError ?? null;
const selectAutoPaste = (s: AppState) => s.library?.settings.autoPaste;

function useQuickShortcutGuidance() {
  const saved = useAppState(selectShortcut);
  const error = useAppState(selectShortcutStatus);
  if (saved === '') return { working: false, text: t("전역 단축키가 꺼져 있어요.") };
  if (saved === null || error === null) return { working: false, text: t("전역 단축키 상태를 확인할 수 없어요.") };
  const shortcut = formatShortcut(saved);
  if (error) return { working: false, text: t("{0} 키를 전역 단축키로 등록하지 못했어요.", shortcut) };
  return { working: true, text: t("다른 앱에서 {0} 키를 눌러 빠른 호출을 열고 프롬프트를 검색하세요.", shortcut) };
}

function useQuickActionGuidance() {
  const autoPaste = useAppState(selectAutoPaste);
  const missing = t("빠른 호출 검색창에서 Enter를 누르면 첫 번째 빈 변수로 이동해요.");
  const override = t("검색창에서 Ctrl+Enter를 누르면 빈 값 그대로 실행할 수 있어요.");
  if (autoPaste === undefined) return `${missing} ${override}`;
  const filled = autoPaste
    ? t("변수를 모두 채웠다면 대상 창에 붙여넣어요. 대상 창이 없으면 복사하고 빠른 호출을 닫아요.")
    : t("변수를 모두 채웠다면 클립보드에 복사하고 빠른 호출을 닫아요.");
  const copyOnly = t("변수를 모두 채운 뒤 ‘복사만’을 누르거나, 선택한 텍스트가 없을 때 Ctrl+C를 눌러 복사할 수 있어요.");
  return `${missing} ${filled} ${override} ${copyOnly}`;
}

interface GuideProps {
  onStartExample?: () => void;
}

export function FirstUseShortcutGuide({ onStartExample }: GuideProps) {
  useLocale();
  const guide = useQuickShortcutGuidance();
  const actions = useActions();
  const [dismissed, setDismissed] = useState(() => readStorage(SHORTCUT_GUIDE_KEY) === '1');
  if (dismissed || !isTauri()) return null;
  return (
    <InfoBar
      severity="informational"
      title={t("빠른 호출 시작하기")}
      message={guide.working ? guide.text : t("알림 영역의 PromptBox 메뉴에서 빠른 호출을 열 수 있어요.")}
      action={<div className="pb-settings__buttons">
        <Button disabled={!onStartExample} onClick={onStartExample}>{t("예제로 시작하기")}</Button>
        {!guide.working && <Button onClick={() => actions.openDialog('settings')}>{t("설정")}</Button>}
      </div>}
      onClose={() => {
        writeStorage(SHORTCUT_GUIDE_KEY, '1');
        setDismissed(true);
      }}
    />
  );
}

const GROUPS: { title: string; rows: [string, string][] }[] = [
  {
    get title() { return t("프롬프트"); },
    rows: [
      ['Enter, Ctrl+Enter', '채워서 복사'],
      ['Ctrl+Shift+C', '그대로 복사'],
      ['Ctrl+N', '새 프롬프트'],
      ['F2, Ctrl+E', '편집'],
      ['Ctrl+D', '복제'],
      ['Ctrl+M', '카테고리로 이동'],
      ['Ctrl+B', '즐겨찾기'],
      ['Del', '삭제'],
    ],
  },
  {
    get title() { return t("대량 정리"); },
    rows: [
      ['Ctrl+A', '검색 결과 전체 선택'],
      ['Shift+클릭, Shift+Space', '범위 선택'],
      ['↑ ↓ Home End', '정리 목록에서 이동'],
      ['Del', '선택 항목 삭제'],
      ['Esc', '다중 선택 해제'],
    ],
  },
  {
    get title() { return t("편집기"); },
    rows: [
      ['Ctrl+S, Ctrl+Enter', '저장하고 닫기'],
      ['↑ ↓ Tab Enter', '변수 자동완성 선택·삽입'],
      ['Esc', '자동완성 또는 편집기 닫기'],
    ],
  },
  {
    get title() { return t("도킹 패널"); },
    rows: [
      ['Ctrl+F', '도킹 검색'],
      ['↑ ↓ Home End PgUp PgDn', '도킹 목록에서 이동'],
      ['← →', '카테고리 접기·펼치기'],
      ['Ctrl+Enter', '선택한 프롬프트 복사'],
      ['Esc', '검색 지우기 또는 패널 숨기기'],
    ],
  },
  {
    get title() { return t("탐색"); },
    rows: [
      ['Ctrl+F, Ctrl+K', '검색'],
      ['Esc', '검색 지우기'],
      ['↑ ↓ Home End PgUp PgDn', '목록에서 이동'],
      ['Shift+F10', '바로 가기 메뉴'],
      ['Alt, F10', '메뉴 모음'],
      ['F5', '새로 고침'],
      ['Ctrl+,', '설정'],
    ],
  },
];

/** 도움말 › 키보드 단축키 (F1) and 도움말 › 정보. */
export function HelpDialogs({ onStartExample }: GuideProps) {
  const locale = useLocale();
  const actions = useActions();
  const kind = useHelpDialog();
  const guide = useQuickShortcutGuidance();
  const howToUse = useQuickActionGuidance();
  const close = () => openHelpDialog(null);
  return (
    <>
      <Dialog open={kind === 'start-guide'} title={t("시작 안내")} onClose={close} closeLabel={t("닫기")} width={460}
        primary={{ label: t("예제로 시작하기"), disabled: !onStartExample, onClick: () => onStartExample?.() }}>
        <div className="pb-start-guide">
          <p>{t("어디서든 단축키로 프롬프트를 찾고, {{변수}}와 시스템 변수({0})를 채워 바로 복사하거나 붙여넣을 수 있어요.",
            getSystemVariables(locale).map(variable => `{{${variable.name}}}`).join(' · '))}</p>
          {isTauri() ? <>
            <p>{guide.text} {!guide.working && t("알림 영역의 PromptBox 메뉴에서 빠른 호출을 열 수 있어요.")}</p>
            <p>{howToUse}</p>
            <Button onClick={() => { close(); actions.openDialog('settings'); }}>{t("자동 실행 설정")}</Button>
          </> : <p>{t("브라우저 모드에서도 기본 예제로 변수 채우기와 복사를 바로 체험할 수 있어요.")}</p>}
          {!onStartExample && <p>{t("변수가 있는 프롬프트가 없어요")}</p>}
        </div>
      </Dialog>
      <Dialog open={kind === 'shortcuts'} title={t("키보드 단축키")} onClose={close} closeLabel={t("닫기")} width={560}>
        <div className="pb-help">
          {isTauri() && (
            <section className="pb-help__group pb-help__group--quick">
              <h3 className="pb-help__title">{t("빠른 호출")}</h3>
              <p className="pb-help__note">{guide.text} {t("알림 영역의 PromptBox 메뉴에서 빠른 호출을 열 수 있어요.")}</p>
              <p className="pb-help__note">{howToUse}</p>
              <p className="pb-help__note">{t("설정의 빠르게 열기에서 단축키를 바꿀 수 있어요.")}</p>
            </section>
          )}
          {GROUPS.map((group) => (
            <section key={group.title} className="pb-help__group">
              <h3 className="pb-help__title">{group.title}</h3>
              <dl className="pb-help__list">
                {group.rows.map(([keys, label]) => (
                  <div key={label} className="pb-help__row">
                    <dt>{t(label)}</dt>
                    <dd>
                      <Kbd>{t(keys)}</Kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </Dialog>
      <Dialog open={kind === 'about'} title={t("프롬프트박스 정보")} onClose={close} closeLabel={t("닫기")} width={360}>
        <img src={appIcon} alt="" width={48} height={48} />
        <p className="pb-help__about">PromptBox {version}</p>
        <p className="pb-help__about">{t("자주 쓰는 프롬프트를 저장해 두고 변수를 채워 바로 붙여넣는 데스크톱 앱이에요.")}</p>
      </Dialog>
    </>
  );
}
