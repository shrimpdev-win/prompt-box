import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import seed from '../../lib/seed-data.json';
import { DEFAULT_SETTINGS, type Prompt } from '../../lib/types';
import { commit, createInitialState } from '../store/core';
import { ReadingPane } from './ReadingPane';
import { makePrompt, spec, TEST_CATEGORIES } from './testing';

afterEach(cleanup);

function open(prompts: Prompt[]) {
  commit({ ...createInitialState(), status: 'ready', selectedPromptId: prompts[0].id,
    library: { version: 1, categories: TEST_CATEGORIES, prompts, settings: { ...DEFAULT_SETTINGS, language: 'ko' } } });
  return render(<ReadingPane />);
}

const tab = (name: string) => screen.getByRole('tab', { name });
const selected = () => screen.getByRole('tab', { selected: true }).textContent;
const choose = (id: string) => act(() => commit({ selectedPromptId: id }));

it('opens Fill first, preserves the preferred tab and shows Result for a prompt without inputs', () => {
  const first = makePrompt('input', { template: '{{이름}}', variables: [spec('이름', { defaultValue: '기본값' })] });
  const plain = makePrompt('plain');
  open([first, plain]);
  expect(selected()).toBe('채우기');
  choose(plain.id);
  expect(selected()).toBe('완성본');
  choose(first.id);
  expect(selected()).toBe('채우기');
  fireEvent.click(tab('템플릿'));
  choose(plain.id);
  expect(selected()).toBe('템플릿');
  expect(screen.getByRole('button', { name: '채워서 복사' })).toBeTruthy();
});

it('previews the filled text immediately and clears values including defaults', () => {
  open([makePrompt('input', { template: '{{이름}}', variables: [spec('이름', { defaultValue: '기본값' })] })]);
  expect(screen.getByText('프롬프트 미리보기').closest('details')?.open).toBe(true);
  const clear = screen.getByRole<HTMLButtonElement>('button', { name: '입력 모두 지우기' });
  expect(clear.disabled).toBe(false);
  fireEvent.click(clear);
  expect(clear.disabled).toBe(true);
});

it('puts the original template above a closed catalog guide and keeps the copy action available', () => {
  open([seed.prompts[0] as Prompt]);
  fireEvent.click(tab('안내'));
  const guide = screen.getByText('활용 가이드 보기').closest('details')!;
  const preview = screen.getByRole('document');
  expect(guide.open).toBe(false);
  expect(preview.compareDocumentPosition(guide) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '복사 옵션' }));
  expect(screen.getByRole('menuitem', { name: /^그대로 복사/ })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: /ChatGPT/ })).toBeNull();
});

it('estimates Korean tokens and switches between inert Markdown and the exact raw result', () => {
  const raw = '# 제목\n**강조** `코드`\n- 하나\n1. 둘\n```html\n<img src=x>\n```\n<script>text</script>';
  const { container } = open([makePrompt('plain', { template: raw }), makePrompt('korean', { template: '한글' })]);
  expect(selected()).toBe('완성본');
  fireEvent.click(screen.getByRole('button', { name: '마크다운 보기' }));
  expect(screen.getByRole('heading', { level: 1, name: '제목' })).toBeTruthy();
  expect(container.querySelector('strong')?.textContent).toBe('강조');
  expect(container.querySelector('p code')?.textContent).toBe('코드');
  expect(container.querySelector('pre code')?.textContent).toBe('<img src=x>');
  expect(container.querySelector('ul li')?.textContent).toBe('하나');
  expect(container.querySelector('ol li')?.textContent).toBe('둘');
  expect(container.querySelector('script,img')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '원문 보기' }));
  expect(container.querySelector('pre')?.textContent).toBe(raw);
  choose('korean');
  expect(screen.getByText('약 3 토큰 (추정)')).toBeTruthy();
});

it('keeps shorter fences, fence-like text and unclosed CRLF code blocks literal', () => {
  const raw = ['````md', '```', '# INSIDE', '```` with trailing text', ' `````  ', '# OUTSIDE',
    '````', 'unclosed', '```', '# STILL CODE'].join('\r\n');
  const { container } = open([makePrompt('plain', { template: raw })]);
  fireEvent.click(screen.getByRole('button', { name: '마크다운 보기' }));
  expect(Array.from(container.querySelectorAll('pre code'), el => el.textContent)).toEqual([
    '```\n# INSIDE\n```` with trailing text', 'unclosed\n```\n# STILL CODE',
  ]);
  expect(screen.getAllByRole('heading', { level: 1 }).map(el => el.textContent)).toEqual(['OUTSIDE']);
});
