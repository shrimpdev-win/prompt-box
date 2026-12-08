import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import englishReadme from '../../../README.md?raw';
import koreanReadme from '../../../README.ko.md?raw';
import { QuickApp } from '../quick/QuickApp';
import { makeState, resetActions, resetState } from '../quick/testing';
import { makePrompt, TEST_CATEGORIES } from './testing';

vi.mock('../store', async () => (await import('../quick/testing')).storeMock);

function quickSection(readme: string, heading: string) {
  return readme.split(heading)[1]?.split(/^## /m)[0] ?? '';
}

function shortcutRows(section: string) {
  return new Map(Array.from(section.matchAll(/^\| `([^`]+)` \| (.+?) \|$/gm), match => [match[1], match[2]]));
}

const koreanGuide = quickSection(koreanReadme, '### 빠른 호출 창');
const englishGuide = quickSection(englishReadme, '### Quick Access shortcuts');
const koreanRows = shortcutRows(koreanGuide);
const englishRows = shortcutRows(englishGuide);

afterEach(cleanup);

it('opens the selected prompt with the library shortcut printed in the Quick guide', () => {
  const shortcuts = ['Enter', 'Ctrl+Enter', 'Alt+1…9', 'Ctrl+L', 'Ctrl+C', 'Esc'];
  for (const rows of [koreanRows, englishRows]) {
    for (const shortcut of shortcuts) expect(rows.has(shortcut)).toBe(true);
  }
  const libraryKey = [...koreanRows].find(([, action]) => action.includes('라이브러리'))?.[0] ?? '';
  expect(englishRows.get(libraryKey)).toMatch(/selected prompt in the Library/i);
  const [modifier, key] = libraryKey.split('+');
  expect(modifier).toBe('Ctrl');

  const actions = resetActions();
  resetState(makeState([makePrompt('example')], TEST_CATEGORIES, { selectedPromptId: 'example' }));
  render(<QuickApp />);
  fireEvent.keyDown(screen.getByRole('combobox', { name: '프롬프트 찾기' }), { key, ctrlKey: true });
  expect(actions.openLibraryWindow).toHaveBeenCalledWith('example');
});

it('documents the focus and execution branches for Enter and numbered results', () => {
  const enter = koreanRows.get('Enter');
  expect(enter).toMatch(/첫 빈 입력란/);
  expect(enter).toMatch(/여러 줄/);
  expect(koreanRows.get('Ctrl+Enter')).toMatch(/빈 값.*허용/);
  const numbered = koreanRows.get('Alt+1…9');
  expect(numbered).toMatch(/입력 변수가 없으면 즉시 실행/);
  expect(numbered).toMatch(/입력란으로 이동/);
  expect(englishRows.get('Enter')).toMatch(/first empty field.*multiline/i);
  expect(englishRows.get('Ctrl+Enter')).toMatch(/empty fields allowed/i);
  expect(englishRows.get('Alt+1…9')).toMatch(/without variables runs immediately.*focus to an input field/i);
});

it('explains in both windows why an explicit empty copy keeps the window open', () => {
  const koreanCopy = koreanReadme.split(/\r?\n/).find(line => line.startsWith('- **채워서 복사 / 그대로 복사**'));
  const englishCopy = englishReadme.split(/\r?\n/).find(line => line.startsWith('- **Fill and copy / Copy template**'));
  for (const instruction of [koreanCopy, koreanGuide]) {
    expect(instruction).toMatch(/빈 값 그대로 복사[^.]*창을 열어 두고 비어 있는 변수/);
  }
  for (const instruction of [englishCopy, englishGuide]) {
    expect(instruction).toMatch(/Copy with empty fields[^.]*stays open and lists the missing variables/);
  }
});
