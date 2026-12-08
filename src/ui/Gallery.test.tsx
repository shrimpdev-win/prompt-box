import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Gallery } from './Gallery';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function darkPanel(container: HTMLElement): HTMLElement {
  const panel = container.querySelector<HTMLElement>('.pb-gallery__panel[data-theme="dark"]');
  if (!panel) throw new Error('dark panel missing');
  return panel;
}

describe('Gallery', () => {
  it('renders a light and a dark panel without React warnings', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<Gallery />);
    expect(container.querySelectorAll('.pb-gallery__panel[data-theme="light"]')).toHaveLength(1);
    expect(container.querySelectorAll('.pb-gallery__panel[data-theme="dark"]')).toHaveLength(1);
    expect(screen.getAllByRole('switch').length).toBeGreaterThan(0);
    expect(error).not.toHaveBeenCalled();
  });

  it('opens menus and dialogs from the dark panel in the dark theme', () => {
    const { container } = render(<Gallery />);
    const panel = within(darkPanel(container));

    const [more] = panel.getAllByRole('button', { name: '더 보기' });
    fireEvent.click(more);
    expect(screen.getByRole('menu').getAttribute('data-theme')).toBe('dark');
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });

    const open = panel.getByRole('button', { name: '삭제 확인' });
    open.focus();
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog', { name: '프롬프트를 삭제할까요?' });
    expect(dialog.closest('[data-theme]')?.getAttribute('data-theme')).toBe('dark');
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(open);
  });
});
