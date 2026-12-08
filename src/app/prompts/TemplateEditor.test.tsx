import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TemplateEditor } from './TemplateEditor';
import { applyLanguage } from '../../lib/i18n';

afterEach(cleanup);
function Editor({ names = ['name'] }: { names?: string[] }) {
  const [value, setValue] = useState('');
  return <TemplateEditor value={value} names={names} onChange={setValue} onBlur={() => {}} />;
}

it('reserves four system choices among many ordinary names and accepts either spelling', () => {
  applyLanguage('en');
  try {
    render(<Editor names={Array.from({ length: 12 }, (_, i) => `item${i}`)} />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    const type = (value: string) => fireEvent.change(input, { target: { value, selectionStart: value.length } });
    type('{{');
    expect(screen.getAllByRole('option')).toHaveLength(8);
    expect(screen.getByRole('option', { name: /@weekday/ })).toBeTruthy();
    type('{{@');
    expect(screen.getAllByRole('option').slice(0, 4).map(option => option.textContent?.split(' · ')[0]))
      .toEqual(['{{@clipboard}}', '{{@today}}', '{{@now}}', '{{@weekday}}']);
    type('{{@오');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('{{@오늘}}');
    type('{{@tod');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input.value).toBe('{{@today}}');
  } finally {
    cleanup();
    applyLanguage('ko');
  }
});

it('inserts an editable variable at the caret and selects just its name', () => {
  render(<Editor />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(input, { target: { value: 'AB' } });
  input.focus();
  input.setSelectionRange(1, 1);
  fireEvent.click(screen.getByRole('button', { name: /변수 넣기/ }));
  expect(input.value).toBe('A{{변수이름}}B');
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('변수이름');
});

it('does not reopen or accept completion during IME composition', () => {
  render(<Editor />);
  const input = screen.getByRole('textbox', { name: '템플릿' });
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: '{{na', selectionStart: 4 } });
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect((input as HTMLTextAreaElement).value).toBe('{{na');
  fireEvent.compositionEnd(input);
  expect(screen.getByRole('listbox')).toBeTruthy();
});

it.each(['ko', 'en'] as const)('keeps mail@work out of system completions in %s', locale => {
  applyLanguage(locale);
  try {
    render(<Editor names={['mail@work']} />);
    const input = screen.getByRole<HTMLTextAreaElement>('textbox');
    const text = '{{mail@work}} {{@';
    fireEvent.change(input, { target: { value: text, selectionStart: text.length } });
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect(screen.queryByRole('option', { name: /mail@work/ })).toBeNull();
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input.value).toBe('{{mail@work}} ' + (locale === 'ko' ? '{{@클립보드}}' : '{{@clipboard}}'));
  } finally {
    cleanup();
    applyLanguage('ko');
  }
});

it.each(['before', 'after'] as const)('inserts the chip once when the final IME input arrives %s compositionend', async order => {
  render(<Editor />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  input.focus();
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: 'AㅎB', selectionStart: 2, selectionEnd: 2 } });
  fireEvent.click(screen.getByRole('button', { name: '@오늘' }));
  expect(input.value).toBe('AㅎB');
  if (order === 'after') fireEvent.compositionEnd(input, { data: '한' });
  fireEvent.change(input, { target: { value: 'A한B', selectionStart: 2, selectionEnd: 2 } });
  if (order === 'before') fireEvent.compositionEnd(input, { data: '한' });
  await waitFor(() => expect(input.value).toBe('A한{{@오늘}}B'));
  expect(input.selectionStart).toBe('A한{{@오늘}}'.length);
  expect(input.selectionEnd).toBe(input.selectionStart);
  input.setRangeText('x', input.selectionStart, input.selectionEnd, 'end');
  expect(input.value).toBe('A한{{@오늘}}xB');
});

it('keeps Shift+Tab as backward focus navigation without inserting a variable', () => {
  render(<Editor />);
  const input = screen.getByRole('textbox', { name: '템플릿' });
  fireEvent.change(input, { target: { value: '{{na', selectionStart: 4 } });
  expect(screen.getByRole('listbox')).toBeTruthy();
  expect(fireEvent.keyDown(input, { key: 'Tab', shiftKey: true })).toBe(true);
  expect((input as HTMLTextAreaElement).value).toBe('{{na');
});
