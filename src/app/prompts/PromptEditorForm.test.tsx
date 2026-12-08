import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
// @ts-expect-error -- the project has no @types/node; Vitest runs on Node (CSS imports are stubbed in tests)
import { readFileSync } from 'node:fs';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Prompt } from '../../lib/types';
import { emptyDraft, validateDraft, type PromptDraft } from './editorModel';
import { PromptEditorDialog } from './PromptEditorDialog';
import { PromptEditorForm } from './PromptEditorForm';
import { TEST_CATEGORIES, chooseOption, makePrompt, optionLabels, selectedLabel, spec } from './testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const categoryIds = TEST_CATEGORIES.map((c) => c.id);

it('inserts system chips at the selection and keeps focus and the caret in the template', () => {
  render(<FormHarness initial={emptyDraft('cat-coding')} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '템플릿' });
  fireEvent.change(input, { target: { value: 'A item B' } });
  input.focus();
  input.setSelectionRange(2, 6);
  fireEvent.click(within(screen.getByRole('group', { name: '시스템 변수 삽입' })).getByRole('button', { name: '@오늘' }));
  expect(input.value).toBe('A {{@오늘}} B');
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe('A {{@오늘}}'.length);
  expect(tableVariables()).toEqual([]);
});

function FormHarness({ initial, onSubmit }: { initial: PromptDraft; onSubmit?: () => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <PromptEditorForm
      draft={draft}
      onChange={setDraft}
      categories={TEST_CATEGORIES}
      errors={validateDraft(draft, categoryIds)}
      onSubmit={onSubmit}
    />
  );
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

/** Variable names of the 변수 설정 table rows. */
function tableVariables(): string[] {
  const table = screen.queryByRole('table');
  if (!table) return [];
  return within(table)
    .getAllByRole('rowheader')
    .map((cell) => cell.querySelector('.pb-variable-chip')?.textContent ?? '');
}

describe('PromptEditorForm', () => {
  it('shows a missing category explicitly and starts optional fields collapsed', () => {
    render(<FormHarness initial={emptyDraft('removed')} />);
    const category = screen.getByLabelText('카테고리');
    expect(selectedLabel(category)).toBe('카테고리를 고르세요.');
    expect(optionLabels(category)[0]).toBe('카테고리를 고르세요.');
    expect(screen.getByText('추가 설정').closest('details')?.open).toBe(false);
  });

  it('renames repeated template variables inline without losing their settings', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    type('템플릿', '{{x}} and {{x}}');
    type('x 기본값', 'retained');
    fireEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }));
    type('새 변수 이름', 'replaced');
    fireEvent.keyDown(screen.getByLabelText('새 변수 이름'), { key: 'Enter' });
    expect(screen.getByLabelText<HTMLTextAreaElement>('템플릿').value).toBe('{{replaced}} and {{replaced}}');
    expect(screen.getByLabelText<HTMLInputElement>('replaced 기본값').value).toBe('retained');
  });

  it('previews only a current select default after opening an older draft', () => {
    const draft = { ...emptyDraft('cat-coding'), template: 'A{{v}}B',
      variables: [spec('v', { kind: 'select', options: ['new'], defaultValue: 'deleted' })] };
    render(<FormHarness initial={draft} />);
    fireEvent.click(screen.getByRole('button', { name: '채운 결과 미리보기' }));
    expect(within(screen.getByRole('region', { name: '채운 결과 미리보기' })).getByText('AB')).toBeTruthy();
  });
  it('keeps the preview disclosure linked to its live result in both states', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    expect(screen.getByLabelText('한 줄 설명').getAttribute('placeholder')).toBe('안내 탭과 읽기 창에서 보여요');
    const toggle = screen.getByRole('button', { name: '채운 결과 미리보기' });
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel).toBe(screen.getByRole('region', { name: '채운 결과 미리보기' }));
    type('템플릿', 'Hello {{name}}');
    type('name 기본값', 'world');
    expect(within(panel!).getByText('Hello world')).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel?.hidden).toBe(true);
  });
  it('renders allowed variable names without inheriting object properties as errors or values', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    type('템플릿', '{{__proto__}} {{constructor}}');
    expect(tableVariables()).toEqual(['__proto__', 'constructor']);
    chooseOption(screen.getByLabelText('__proto__ 형식'), '선택');
    expect(screen.getByText('선택지를 하나 이상 입력하세요.')).toBeTruthy();
    type('__proto__ 선택지', '하나, 둘');
    expect(screen.queryByText('선택지를 하나 이상 입력하세요.')).toBeNull();
  });
  it('keeps the 변수 설정 table in sync with the template', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    expect(tableVariables()).toEqual([]);

    type('템플릿', '너는 {{언어}} 개발자야.\n{{코드}}');
    expect(tableVariables()).toEqual(['언어', '코드']);
    const detected = screen.getByLabelText('감지된 변수');
    expect(detected.textContent).toContain('언어');
    expect(detected.textContent).toContain('코드');

    type('템플릿', '{{코드}}를 {{목표}}에 맞게');
    expect(tableVariables()).toEqual(['코드', '목표']);

    type('템플릿', '변수 없음 \\{{이건}} 아님');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByLabelText('감지된 변수')).toBeNull();
  });

  it('saves the remember setting per variable and keeps it when a variable is re-added in the draft', async () => {
    const prompt = makePrompt('p1', {
      template: '{{언어}} {{코드}}',
      variables: [spec('언어', { kind: 'select', options: ['Rust'] }), spec('코드')],
    });
    const onSave = vi.fn().mockResolvedValue(prompt);
    render(<PromptEditorDialog open prompt={prompt} categories={TEST_CATEGORIES} onSave={onSave} onClose={vi.fn()} />);

    const remember = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name: `${name} 마지막 입력 기억` });
    expect(remember('언어').checked).toBe(true);
    expect(remember('코드').checked).toBe(true);
    fireEvent.click(remember('언어'));
    type('템플릿', '{{코드}}');
    type('템플릿', '{{코드}} {{언어}}');
    expect(remember('언어').checked).toBe(false);
    expect(remember('코드').checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].variables).toEqual([
      spec('코드'),
      spec('언어', { kind: 'select', options: ['Rust'], rememberLastInput: false }),
    ]);
  });

  it('a 선택 variable requires options, then offers them as defaults', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    type('템플릿', '{{톤}}으로 써줘');
    expect(screen.queryByLabelText('톤 선택지')).toBeNull();
    expect((screen.getByLabelText('톤 기본값') as HTMLElement).tagName).toBe('INPUT');

    chooseOption(screen.getByLabelText('톤 형식'), '선택');
    expect(screen.getByText('선택지를 하나 이상 입력하세요.')).toBeTruthy();

    type('톤 선택지', '정중하게, 친근하게');
    expect(screen.queryByText('선택지를 하나 이상 입력하세요.')).toBeNull();
    const defaultSelect = screen.getByLabelText('톤 기본값');
    expect(optionLabels(defaultSelect)).toEqual(['없음', '정중하게', '친근하게']);
    chooseOption(defaultSelect, '친근하게');
    expect(selectedLabel(screen.getByLabelText('톤 기본값'))).toContain('친근하게');
    // The raw text stays as typed.
    expect((screen.getByLabelText('톤 선택지') as HTMLInputElement).value).toBe('정중하게, 친근하게');
  });

  it('shows required-field messages once a field was used', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    expect(screen.queryByText('제목을 입력하세요.')).toBeNull();
    fireEvent.blur(screen.getByLabelText('제목'));
    expect(screen.getByText('제목을 입력하세요.')).toBeTruthy();
    type('템플릿', '내용');
    type('템플릿', '  ');
    expect(screen.getByText('템플릿을 입력하세요.')).toBeTruthy();
  });

  it('turns comma-separated tags into removable tags', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    type('태그', '리뷰, TypeScript,');
    const list = screen.getByRole('list', { name: '태그 목록' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['리뷰', 'TypeScript']);
    expect((screen.getByLabelText('태그') as HTMLInputElement).value).toBe('');

    type('태그', '성능');
    fireEvent.keyDown(screen.getByLabelText('태그'), { key: 'Enter' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);

    fireEvent.click(within(within(list).getAllByRole('listitem')[0]).getByRole('button'));
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['TypeScript', '성능']);
  });

  it('caps every field at the backend limit (title 200, template 100,000, the rest 2,000)', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    type('템플릿', '{{톤}} {{문장}}');
    chooseOption(screen.getByLabelText('톤 형식'), '선택');
    const maxLength = (label: string) => (screen.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement).maxLength;
    // HTML counts UTF-16 units, while validation/backend limits count code points.
    expect(maxLength('제목')).toBe(400);
    expect(maxLength('템플릿')).toBe(200_000);
    expect(screen.getByLabelText('톤 선택지').hasAttribute('maxlength')).toBe(false);
    for (const label of ['한 줄 설명', '언제 쓰나요', '태그', '톤 입력 힌트', '문장 기본값', '문장 입력 힌트']) {
      expect([label, maxLength(label)]).toEqual([label, 4_000]);
    }
  });

  it('long chips wrap inside the 112px 변수 column', () => {
    render(<FormHarness initial={emptyDraft('cat-coding')} />);
    type('템플릿', '{{대상 독자의 수준}}에 맞춰 설명해줘');
    const chip = within(screen.getByRole('rowheader')).getByText('대상 독자의 수준');
    expect(chip.className).toContain('pb-variable-chip--wrap');
    // (CSS is not loaded in tests: check the rule itself.)
    const css: string = readFileSync('src/ui/VariableChip.css', 'utf8');
    const rule = /\.pb-variable-chip--wrap\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/white-space:\s*normal/);
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('Ctrl+Enter submits', () => {
    const onSubmit = vi.fn();
    render(<FormHarness initial={emptyDraft('cat-coding')} onSubmit={onSubmit} />);
    fireEvent.keyDown(screen.getByLabelText('템플릿'), { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByLabelText('템플릿'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('PromptEditorDialog', () => {
  it('keeps whole-form save and keyboard save blocked until a pending rename is applied or cancelled', async () => {
    const prompt = makePrompt('p', { template: '{{a}} {{b}}', variables: [spec('a'), spec('b')] });
    const onSave = vi.fn().mockResolvedValue(prompt);
    render(<PromptEditorDialog open prompt={prompt} categories={TEST_CATEGORIES} onSave={onSave} onClose={vi.fn()} />);
    const row = screen.getAllByRole('rowheader')[1];
    fireEvent.click(within(row).getByRole('button', { name: '이름 바꾸기' }));
    type('새 변수 이름', 'a');
    fireEvent.click(within(row).getByRole('button', { name: '적용' }));
    expect(screen.getByText('다른 변수와 겹치지 않는 유효한 이름을 입력하세요.')).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(saveButton());
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText('새 변수 이름'));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole('button', { name: '취소' }));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  });
  function saveButton() {
    return screen.getByRole('button', { name: '저장' }) as HTMLButtonElement;
  }

  it('reveals all required errors on submit and saves a complete new Prompt after correction', async () => {
    const onSave = vi.fn().mockResolvedValue(null);
    render(
      <PromptEditorDialog
        open
        prompt={null}
        defaultCategoryIds={[null, 'cat-translate']}
        categories={TEST_CATEGORIES}
        onSave={onSave}
        onClose={vi.fn()}
        createId={() => 'new-id'}
      />,
    );
    expect(screen.getByText('새 프롬프트')).toBeTruthy();
    expect(selectedLabel(screen.getByLabelText('카테고리'))).toContain('번역');
    expect(saveButton().disabled).toBe(false);

    fireEvent.click(saveButton());
    expect(screen.getByText('제목을 입력하세요.')).toBeTruthy();
    expect(screen.getByText('템플릿을 입력하세요.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('제목'));
    expect(onSave).not.toHaveBeenCalled();
    type('제목', '  영어로 번역  ');
    expect(saveButton().disabled).toBe(false);
    type('템플릿', '{{문장}}을 {{톤}} 영어로');
    expect(saveButton().disabled).toBe(false);

    chooseOption(screen.getByLabelText('톤 형식'), '선택');
    expect(saveButton().disabled).toBe(false);
    type('톤 선택지', '정중하게, 친근하게');
    expect(saveButton().disabled).toBe(false);

    type('한 줄 설명', '자연스러운 영어 문장으로');
    type('태그', '번역, 영어');
    type('언제 쓰나요', '메일을 영어로 보낼 때');
    type('문장 입력 힌트', '번역할 문장');

    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved: Prompt = onSave.mock.calls[0][0];
    expect(saved).toEqual({
      id: 'new-id',
      title: '영어로 번역',
      description: '자연스러운 영어 문장으로',
      usageNote: '메일을 영어로 보낼 때',
      categoryId: 'cat-translate',
      tags: ['번역', '영어'],
      template: '{{문장}}을 {{톤}} 영어로',
      variables: [
        { name: '문장', kind: 'text', options: [], defaultValue: '', description: '번역할 문장' },
        { name: '톤', kind: 'select', options: ['정중하게', '친근하게'], defaultValue: '', description: '' },
      ],
      favorite: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
  });

  it('editing keeps id, favourite, counters and timestamps', async () => {
    const prompt = makePrompt('p-1', {
      title: '코드 리뷰',
      template: '{{언어}} 코드 리뷰',
      variables: [spec('언어', { kind: 'select', options: ['TS', 'Go'], defaultValue: 'Go' })],
      tags: ['리뷰'],
      favorite: true,
      useCount: 7,
      lastUsedAt: 1_700_000_000_000,
    });
    const onSave = vi.fn().mockResolvedValue(prompt);
    render(
      <PromptEditorDialog open prompt={prompt} categories={TEST_CATEGORIES} onSave={onSave} onClose={vi.fn()} />,
    );
    expect(screen.getByText('프롬프트 편집')).toBeTruthy();
    expect((screen.getByLabelText('제목') as HTMLInputElement).value).toBe('코드 리뷰');
    expect(selectedLabel(screen.getByLabelText('언어 기본값'))).toContain('Go');

    type('제목', '코드 리뷰 (엄격)');
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toEqual({ ...prompt, title: '코드 리뷰 (엄격)' });
  });

  it('Ctrl+Enter saves a valid draft', async () => {
    const onSave = vi.fn().mockResolvedValue(null);
    render(
      <PromptEditorDialog open prompt={null} categories={TEST_CATEGORIES} onSave={onSave} onClose={vi.fn()} />,
    );
    fireEvent.keyDown(screen.getByLabelText('제목'), { key: 'Enter', ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled(); // not valid yet
    type('제목', '제목');
    type('템플릿', '본문');
    fireEvent.keyDown(screen.getByLabelText('템플릿'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].categoryId).toBe('cat-coding');
  });

  it('blocks saving with an inline message when the template has more than 50 variables', () => {
    render(<PromptEditorDialog open prompt={null} categories={TEST_CATEGORIES} onSave={vi.fn()} onClose={vi.fn()} />);
    const names = (count: number) => Array.from({ length: count }, (_, i) => `{{v${i}}}`).join(' ');
    type('제목', '변수가 많은 프롬프트');
    type('템플릿', names(51));
    expect(screen.getByText('변수는 50개까지 쓸 수 있어요.')).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(document.activeElement).toBe(screen.getByLabelText('템플릿'));
    type('템플릿', names(50));
    expect(screen.queryByText('변수는 50개까지 쓸 수 있어요.')).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it('shows limit problems of an existing prompt right away and focuses the invalid description on submit', () => {
    const prompt = makePrompt('p-long', { description: '가'.repeat(2_001), usageNote: '짧은 메모' });
    render(<PromptEditorDialog open prompt={prompt} categories={TEST_CATEGORIES} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('한 줄 설명은 2,000자 이하로 입력하세요.')).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    expect(document.activeElement).toBe(screen.getByLabelText('한 줄 설명'));
    type('한 줄 설명', '가'.repeat(2_000));
    expect(screen.queryByText('한 줄 설명은 2,000자 이하로 입력하세요.')).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it('creates ids without crypto.randomUUID (dev server opened over the LAN is not a secure context)', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (array: Uint8Array<ArrayBuffer>) => real.getRandomValues(array) });
    try {
      const onSave = vi.fn().mockResolvedValue(null);
      render(<PromptEditorDialog open prompt={null} categories={TEST_CATEGORIES} onSave={onSave} onClose={vi.fn()} />);
      type('제목', '제목');
      type('템플릿', '본문');
      fireEvent.click(saveButton());
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('closes right away when nothing changed', () => {
    const onClose = vi.fn();
    render(<PromptEditorDialog open prompt={null} categories={TEST_CATEGORIES} onSave={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('releases the reload guard when an edited workspace closes without unmounting', () => {
    const props = { prompt: null, categories: TEST_CATEGORIES, onSave: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<PromptEditorDialog {...props} open />);
    type('제목', '쓰다 만 내용');
    const dirty = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
    rerender(<PromptEditorDialog {...props} open={false} />);
    const closed = new Event('beforeunload', {cancelable: true});
    window.dispatchEvent(closed);
    expect(closed.defaultPrevented).toBe(false);
  });

  it('asks before discarding unsaved changes', () => {
    const onClose = vi.fn();
    render(<PromptEditorDialog open prompt={null} categories={TEST_CATEGORIES} onSave={vi.fn()} onClose={onClose} />);
    type('제목', '쓰다 만 프롬프트');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('저장하지 않고 닫을까요?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
    expect(screen.queryByText('저장하지 않고 닫을까요?')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    const confirm = screen.getByText('저장하지 않고 닫을까요?').closest('[role="dialog"], [role="alertdialog"], dialog');
    expect(confirm).not.toBeNull();
    fireEvent.click(within(confirm as HTMLElement).getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps a deleted original draft open and saves it as a new prompt', async () => {
    const original = makePrompt('deleted');
    const onSave = vi.fn().mockResolvedValue(original);
    const props = { categories: TEST_CATEGORIES, onSave, onClose: vi.fn(), createId: () => 'recovered-copy' };
    const { rerender } = render(<PromptEditorDialog {...props} open prompt={original} />);
    type('제목', '작성 중인 내용');
    rerender(<PromptEditorDialog {...props} open prompt={null} />);
    expect(screen.getByText('편집하던 원본이 삭제됐어요')).toBeTruthy();
    expect((screen.getByLabelText('제목') as HTMLInputElement).value).toBe('작성 중인 내용');
    fireEvent.click(screen.getByRole('button', { name: '사본으로 저장' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ id: 'recovered-copy', title: '작성 중인 내용', useCount: 0 });
    expect(onSave.mock.calls[0][1]).toBeUndefined();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('reports a rejected save in the workspace and allows a retry with the draft intact', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new Error('디스크가 가득 찼어요')).mockResolvedValueOnce(null);
    render(<PromptEditorDialog open prompt={makePrompt('p1')} categories={TEST_CATEGORIES} onSave={onSave} onClose={vi.fn()} />);
    type('제목', '보존할 초안');
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByText('디스크가 가득 찼어요')).toBeTruthy());
    expect((screen.getByLabelText('제목') as HTMLInputElement).value).toBe('보존할 초안');
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  });
});
