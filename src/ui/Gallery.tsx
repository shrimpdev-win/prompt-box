// Visual QA page for the UI kit: every control in its variants and states, in a
// light and a dark panel side by side. Dev only: npm run dev, then open
// /src/ui/gallery.html.
import { useState, type ReactNode } from 'react';
import { ICON_NAMES } from './Icon';
import {
  Button,
  Checkbox,
  Dialog,
  Icon,
  IconButton,
  InfoBar,
  Kbd,
  Menu,
  ProgressRing,
  Select,
  SplitButton,
  Splitter,
  TabList,
  Tag,
  TextArea,
  TextBox,
  ToggleSwitch,
  Toolbar,
  ToolbarSeparator,
  VariableChip,
  tabPanelProps,
  type InfoBarSeverity,
  type MenuItem,
} from './index';
import './Gallery.css';

export function Gallery() {
  return (
    <div className="pb-gallery">
      <GalleryPanel theme="light" />
      <GalleryPanel theme="dark" />
    </div>
  );
}

const LANGUAGES = [
  { value: 'ts', label: 'TypeScript' },
  { value: 'py', label: 'Python' },
  { value: 'rs', label: 'Rust' },
];

const SEVERITIES: InfoBarSeverity[] = ['success', 'informational', 'caution', 'critical'];

const SEVERITY_TEXT: Record<InfoBarSeverity, [string, string]> = {
  success: ['복사했어요', '변수 3개를 채운 프롬프트가 클립보드에 있어요.'],
  informational: ['알려 드려요', '가져온 프롬프트 12개가 추가됐어요.'],
  caution: ['비어 있는 변수가 있어요', '코드를 채우지 않으면 빈칸으로 복사돼요.'],
  critical: ['저장하지 못했어요', '디스크 공간이 부족해요.'],
};

const MENU_ITEMS: MenuItem[] = [
  { id: 'copy', label: '채워서 복사', icon: 'copy', shortcut: 'Ctrl+Enter', onSelect: () => {} },
  { id: 'raw', label: '그대로 복사', shortcut: 'Ctrl+Shift+C', onSelect: () => {} },
  { type: 'divider' },
  {
    id: 'move',
    label: '카테고리로 이동',
    icon: 'move',
    submenu: [
      { id: 'c1', label: '코딩', checked: true, disabled: true, onSelect: () => {} },
      { id: 'c2', label: '번역', checked: false, onSelect: () => {} },
    ],
  },
  { id: 'disabled', label: '내보내기', icon: 'export', disabled: true, onSelect: () => {} },
  { type: 'divider' },
  { id: 'delete', label: '삭제', icon: 'trash', danger: true, shortcut: 'Del', onSelect: () => {} },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pb-gallery__section">
      <h2 className="pb-gallery__heading">{title}</h2>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="pb-gallery__row">{children}</div>;
}

function GalleryPanel({ theme }: { theme: 'light' | 'dark' }) {
  const [text, setText] = useState('비동기 에러 처리');
  const [code, setCode] = useState('async function load() {}');
  const [language, setLanguage] = useState('ts');
  const [checked, setChecked] = useState(true);
  const [on, setOn] = useState(true);
  const [tab, setTab] = useState('fill');
  const [width, setWidth] = useState(160);
  const [dialogOpen, setDialogOpen] = useState(false);
  const prefix = `gallery-${theme}`;

  return (
    <div className="pb-gallery__panel" data-theme={theme}>
      <h1 className="pb-gallery__title">UI 키트 — {theme === 'light' ? '밝게' : '어둡게'}</h1>

      <Section title="버튼">
        <Row>
          <Button variant="accent" icon="plus">
            새 프롬프트
          </Button>
          <Button>편집</Button>
          <Button variant="subtle" icon="copy">
            복사
          </Button>
          <Button disabled>사용 안 함</Button>
          <Button size="sm">작게</Button>
          <Button variant="subtle" size="sm">
            붙여넣기
          </Button>
          <IconButton icon="star" label="즐겨찾기" filled tone="star" pressed />
          <IconButton icon="edit" label="편집" variant="standard" />
          <Menu trigger={(props) => <IconButton {...props} icon="more" label="더 보기" />} items={MENU_ITEMS} />
          <SplitButton
            label="채워서 복사"
            onClick={() => {}}
            menuLabel="복사 옵션"
            items={[{ id: 'raw', label: '그대로 복사', onSelect: () => {} }]}
          />
        </Row>
        <Toolbar aria-label="명령" className="pb-gallery__toolbar">
          <Button variant="subtle" icon="copy">
            복사
          </Button>
          <Button variant="subtle" icon="edit">
            편집
          </Button>
          <ToolbarSeparator />
          <Button variant="subtle" icon="trash" disabled>
            삭제
          </Button>
        </Toolbar>
      </Section>

      <Section title="입력">
        <div className="pb-gallery__grid">
          <TextBox label="중점" value={text} onChange={setText} hint="안내 문구" />
          <TextBox label="오류" value="" onChange={() => {}} error="이름을 입력하세요." />
          <TextBox
            type="search"
            aria-label="검색"
            value=""
            onChange={() => {}}
            placeholder="검색 — 이름, 태그, 본문, 초성"
            leading={<Icon name="search" size={12} />}
            trailing="Ctrl+F"
          />
          <Select label="언어" value={language} onChange={setLanguage} options={LANGUAGES} />
        </div>
        <div className="pb-gallery__stack">
          <Select label="언어" labelPosition="start" value={language} onChange={setLanguage} options={LANGUAGES} />
          <TextBox label="중점" labelPosition="start" value={text} onChange={setText} />
          <TextArea
            label="코드"
            labelPosition="start"
            value={code}
            onChange={setCode}
            monospace
            rows={3}
            labelAction={
              <Button variant="subtle" size="sm">
                붙여넣기
              </Button>
            }
          />
        </div>
        <Row>
          <Checkbox label="복사 후 창 숨기기" checked={checked} onChange={setChecked} />
          <Checkbox label="사용 안 함" checked={false} onChange={() => {}} disabled />
        </Row>
        <ToggleSwitch label="닫기 버튼을 누르면 트레이로 숨기기" description="설명 문구" checked={on} onChange={setOn} />
      </Section>

      <Section title="표시">
        <Row>
          <Tag>#리뷰</Tag>
          <Tag onRemove={() => {}}>메일</Tag>
          <span>
            너는 시니어 <VariableChip name="언어" /> 개발자야. <VariableChip name="코드" empty />
          </span>
          <Kbd>Ctrl+K</Kbd>
          <ProgressRing size={16} />
        </Row>
        {SEVERITIES.map((severity) => (
          <InfoBar
            key={severity}
            severity={severity}
            title={SEVERITY_TEXT[severity][0]}
            message={SEVERITY_TEXT[severity][1]}
            onClose={() => {}}
          />
        ))}
        <div className="pb-gallery__icons">
          {ICON_NAMES.map((name) => (
            <span key={name} title={name}>
              <Icon name={name} size={14} />
            </span>
          ))}
        </div>
      </Section>

      <Section title="탭 · 분할">
        <TabList
          aria-label="보기"
          idPrefix={prefix}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'fill', label: '채우기' },
            { id: 'template', label: '템플릿' },
            { id: 'result', label: '완성본' },
          ]}
        />
        <div {...tabPanelProps(prefix, tab)} className="pb-gallery__caption">
          {tab} 패널
        </div>
        <div className="pb-gallery__split">
          <div style={{ width }} className="pb-gallery__pane">
            {width}px
          </div>
          <Splitter label="너비" value={width} min={100} max={260} defaultValue={160} onChange={setWidth} pane="before" />
          <div className="pb-gallery__pane pb-gallery__pane--fill">나머지</div>
        </div>
      </Section>

      <Section title="대화 상자">
        <Row>
          <Button onClick={() => setDialogOpen(true)}>삭제 확인</Button>
        </Row>
        <Dialog
          open={dialogOpen}
          title="프롬프트를 삭제할까요?"
          onClose={() => setDialogOpen(false)}
          primary={{ label: '삭제', danger: true, onClick: () => setDialogOpen(false) }}
        >
          <p style={{ margin: 0 }}>‘코드 리뷰’ 프롬프트를 삭제하면 되돌릴 수 없어요.</p>
        </Dialog>
      </Section>
    </div>
  );
}