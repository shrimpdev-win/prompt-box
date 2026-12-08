import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category } from '../../lib/types';
import { Dialog } from '../../ui';
import { CategoryDialog } from './CategoryDialog';
import { DeleteCategoryDialog } from './DeleteCategoryDialog';

const mocks = vi.hoisted(() => ({
  saveCategory: vi.fn(), deleteCategory: vi.fn(), setView: vi.fn(),
  categories: [
    { id: 'a', name: '첫 분류', icon: 'folder', order: 0 },
    { id: 'b', name: '다른 분류', icon: 'code', order: 1 },
  ],
}));

vi.mock('../store', () => ({
  useActions: () => mocks,
  useAppState: (selector: () => unknown) => selector(),
  selectCategories: () => mocks.categories,
  selectCounts: () => ({ byCategory: { a: 2, b: 0 } }),
}));

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('pending category operations', () => {
  it('explains a blank name and returns focus to the name field on save', () => {
    render(<CategoryDialog mode="create" categoryId={null} onClose={vi.fn()} />);
    const field = screen.getByLabelText('이름');
    fireEvent.change(field, { target: { value: '   ' } });
    const save = screen.getByRole('button', { name: '만들기' });
    save.focus();
    fireEvent.click(save);
    expect(screen.getByText('이름을 입력하세요.')).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(mocks.saveCategory).not.toHaveBeenCalled();
  });
  it('locks fields, ignores repeated submission and keeps the save dialog open until success', async () => {
    const save = pending<Category | null>();
    mocks.saveCategory.mockReturnValue(save.promise);
    const onClose = vi.fn();
    render(<CategoryDialog mode="edit" categoryId="a" onClose={onClose} />);
    const field = screen.getByLabelText('이름');
    fireEvent.change(field, { target: { value: '수정한 이름' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(field, { key: 'Enter', repeat: true });
    expect(mocks.saveCategory).toHaveBeenCalledOnce();
    expect(field.closest('fieldset')?.disabled).toBe(true);
    expect(screen.getByRole('button', { name: '코드' }).matches(':disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { save.resolve({ id: 'a', name: '수정한 이름', icon: 'folder', order: 0 }); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('unlocks the existing draft when saving fails so the user can retry or cancel', async () => {
    const save = pending<Category | null>();
    mocks.saveCategory.mockReturnValue(save.promise);
    const onClose = vi.fn();
    render(<CategoryDialog mode="create" categoryId={null} onClose={onClose} />);
    const field = screen.getByLabelText('이름') as HTMLInputElement;
    fireEvent.change(field, { target: { value: '유지할 이름' } });
    fireEvent.click(screen.getByRole('button', { name: '만들기' }));
    await act(async () => { save.resolve(null); });
    expect(field.value).toBe('유지할 이름');
    expect(field.closest('fieldset')?.disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the deletion target fixed and ignores cancel/repeated deletion while pending', async () => {
    const remove = pending<boolean>();
    mocks.deleteCategory.mockReturnValue(remove.promise);
    const onClose = vi.fn();
    render(<DeleteCategoryDialog categoryId="a" onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    expect(screen.getByLabelText('옮길 카테고리').matches(':disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '삭제 중…' }));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(mocks.deleteCategory).toHaveBeenCalledOnce();
    expect(mocks.deleteCategory).toHaveBeenCalledWith('a', 'b');
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { remove.resolve(false); });
    expect(screen.getByLabelText('옮길 카테고리').matches(':disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(['create', 'delete'] as const)('a delayed %s completion cannot close a replacement dialog or change its view', async (kind) => {
    const save = pending<Category | null>();
    const remove = pending<boolean>();
    mocks.saveCategory.mockReturnValue(save.promise);
    mocks.deleteCategory.mockReturnValue(remove.promise);
    const onClose = vi.fn();
    const view = render(kind === 'create'
      ? <CategoryDialog mode="create" categoryId={null} onClose={onClose} />
      : <DeleteCategoryDialog categoryId="a" onClose={onClose} />);
    if (kind === 'create') fireEvent.change(screen.getByLabelText('이름'), { target: { value: '새 분류' } });
    fireEvent.click(screen.getByRole('button', { name: kind === 'create' ? '만들기' : '삭제' }));
    view.rerender(<Dialog open title="다른 대화상자" onClose={onClose}><p>작성 중인 다른 내용</p></Dialog>);
    await act(async () => {
      if (kind === 'create') save.resolve({ id: 'created', name: '새 분류', icon: 'folder', order: 2 });
      else remove.resolve(true);
    });
    expect(screen.getByRole('dialog', { name: '다른 대화상자' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.setView).not.toHaveBeenCalled();
  });
});
