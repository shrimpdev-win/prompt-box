import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IconButton, Menu, type MenuItem } from './index';

afterEach(cleanup);

function setup(extra: { checked?: boolean } = {}) {
  const onDuplicate = vi.fn();
  const onPreview = vi.fn();
  const onDisabled = vi.fn();
  const onDelete = vi.fn();
  const items: MenuItem[] = [
    { id: 'duplicate', label: '복제', icon: 'duplicate', onSelect: onDuplicate, shortcut: 'Ctrl+D' },
    { id: 'preview', label: '미리보기', icon: 'eye', onSelect: onPreview, checked: extra.checked },
    { id: 'export', label: '내보내기', icon: 'export', onSelect: onDisabled, disabled: true },
    { type: 'divider' },
    { id: 'delete', label: '삭제', icon: 'trash', danger: true, onSelect: onDelete },
  ];
  render(
    <Menu align="end" trigger={(props) => <IconButton {...props} icon="more" label="더 보기" />} items={items} />,
  );
  const trigger = screen.getByRole('button', { name: '더 보기' });
  return { trigger, onDuplicate, onPreview, onDisabled, onDelete };
}

const item = (name: string) =>
  screen.queryByRole('menuitem', { name }) ?? screen.getByRole('menuitemcheckbox', { name });

describe('Menu', () => {
  it('opens from the trigger and focuses the first item', () => {
    const { trigger } = setup();
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: '더 보기' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(item('복제'));
    expect(menu.querySelectorAll('[role="separator"]').length).toBe(1);
    expect(item('삭제').className).toContain('pb-menu__item--danger');
    expect(item('복제').getAttribute('aria-keyshortcuts')).toBe('Control+D');
  });

  it('moves focus with the arrow keys, skipping disabled items and wrapping', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    const keyDown = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key });

    keyDown('ArrowDown');
    expect(document.activeElement).toBe(item('미리보기'));
    keyDown('ArrowDown');
    expect(document.activeElement).toBe(item('삭제'));
    keyDown('ArrowDown');
    expect(document.activeElement).toBe(item('복제'));
    keyDown('ArrowUp');
    expect(document.activeElement).toBe(item('삭제'));
    keyDown('Home');
    expect(document.activeElement).toBe(item('복제'));
    keyDown('End');
    expect(document.activeElement).toBe(item('삭제'));
  });

  it('selects with Enter: closes, returns focus to the trigger, then calls onSelect', () => {
    const { trigger, onPreview } = setup();
    let focusedDuringSelect: Element | null = null;
    onPreview.mockImplementation(() => {
      focusedDuringSelect = document.activeElement;
    });
    fireEvent.click(trigger);
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement as Element, { key: 'Enter' });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(focusedDuringSelect).toBe(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('selects with a click and with Space', () => {
    const { trigger, onDuplicate, onDelete } = setup();
    fireEvent.click(trigger);
    fireEvent.click(item('삭제'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(document.activeElement as Element, { key: ' ' });
    expect(onDuplicate).toHaveBeenCalledTimes(1);
  });

  it('ignores disabled items', () => {
    const { trigger, onDisabled } = setup();
    fireEvent.click(trigger);
    const disabled = item('내보내기') as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    fireEvent.click(disabled);
    expect(onDisabled).not.toHaveBeenCalled();
  });

  it('closes on Escape and returns focus to the trigger', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Tab and on a click outside', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('stays open on resize and on unrelated scrolling, closes when the page scrolls', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    fireEvent(window, new Event('resize'));
    expect(screen.getByRole('menu')).toBeTruthy();

    const pane = document.createElement('div');
    document.body.appendChild(pane);
    fireEvent.scroll(pane);
    expect(screen.getByRole('menu')).toBeTruthy();
    pane.remove();

    fireEvent.scroll(document);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('toggles closed when the trigger is clicked again', () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens with ArrowDown / ArrowUp on the trigger', () => {
    const { trigger } = setup();
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item('삭제'));
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item('복제'));
  });

  it('follows the page theme on <html> live instead of copying it; nested themes are copied', () => {
    document.documentElement.dataset.theme = 'light';
    try {
      const { trigger } = setup();
      fireEvent.click(trigger);
      expect(screen.getByRole('menu').hasAttribute('data-theme')).toBe(false);
      cleanup();

      render(
        <div data-theme="dark">
          <Menu trigger={(props) => <IconButton {...props} icon="more" label="패널 메뉴" />} items={[]} />
        </div>,
      );
      fireEvent.click(screen.getByRole('button', { name: '패널 메뉴' }));
      expect(screen.getByRole('menu').getAttribute('data-theme')).toBe('dark');
    } finally {
      document.documentElement.removeAttribute('data-theme');
    }
  });

  it('renders checkable items as menuitemcheckbox', () => {
    const { trigger } = setup({ checked: true });
    fireEvent.click(trigger);
    const checkable = screen.getByRole('menuitemcheckbox', { name: '미리보기' });
    expect(checkable.getAttribute('aria-checked')).toBe('true');
    expect(checkable.querySelector('svg[data-icon="check"]')).not.toBeNull();
    expect(screen.getByRole('menuitem', { name: '복제' }).getAttribute('aria-checked')).toBeNull();
  });
});
