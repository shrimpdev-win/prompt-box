import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { applyLanguage, getLocale } from '../../lib/i18n';
import { makePrompt, TEST_CATEGORIES } from '../prompts/testing';
import * as fake from '../quick/testing';

vi.mock('../store', async () => {
  const fake = await import('../quick/testing');
  const selectors = await import('../store/selectors');
  return { ...fake.storeMock, selectCounts: selectors.selectCounts, selectTags: selectors.selectTags };
});
const { NavTree } = await import('./NavTree');
afterEach(cleanup);

it('uses singular and plural English item labels in both the tree and tag names', () => {
  const previous = getLocale();
  applyLanguage('en');
  try {
    fake.resetState(fake.makeState([
      makePrompt('one', { favorite: true, tags: ['shared', 'unique'] }),
      makePrompt('two', { favorite: false, tags: ['shared'] }),
    ], TEST_CATEGORIES));
    render(<NavTree categoriesOpen tagsOpen onToggleSection={vi.fn()} />);
    expect(screen.getAllByText('1 item').length).toBeGreaterThan(0);
    expect(screen.getAllByText('2 items').length).toBeGreaterThan(0);
    expect(screen.getByRole('treeitem', { name: '#unique 1 item' })).toBeTruthy();
    expect(screen.getByRole('treeitem', { name: '#shared 2 items' })).toBeTruthy();
  } finally {
    cleanup();
    applyLanguage(previous);
  }
});

it('keeps the active Korean tag visible, selected and stable across equivalent Unicode spellings', () => {
  const frequent = Array.from({ length: 13 }, (_, index) => `tag${index}`);
  fake.resetActions();
  fake.resetState(fake.makeState([
    makePrompt('target', { tags: ['한글'.normalize('NFD')] }),
    makePrompt('common-one', { tags: frequent }),
    makePrompt('common-two', { tags: frequent }),
  ], TEST_CATEGORIES, { view: { kind: 'tag', categoryId: null, tag: '한글' } }));
  render(<NavTree categoriesOpen={false} tagsOpen onToggleSection={vi.fn()} />);
  const active = screen.getByRole('treeitem', { selected: true });
  expect(active.textContent?.normalize('NFC')).toBe('#한글');
  expect(active.tabIndex).toBe(0);
  act(() => {
    const library = fake.getState().library!;
    fake.setState({ library: { ...library, prompts: library.prompts.map((p) => p.id === 'target' ? { ...p, tags: ['한글'] } : p) } });
  });
  expect(screen.getByRole('treeitem', { selected: true })).toBe(active);
});
