// The dense desktop controls added for the v2 library window: Splitter, Tabs,
// Checkbox, SplitButton, Toolbar, and Menu's submenus / ContextMenu.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button, Checkbox, ContextMenu, Menu, SplitButton, Splitter, TabList, Toolbar, tabPanelProps } from './index';

afterEach(cleanup);

describe('Splitter', () => {
  function Harness({ pane = 'before' as 'before' | 'after' }) {
    const [value, setValue] = useState(200);
    return <Splitter label="너비" value={value} min={150} max={300} defaultValue={200} pane={pane} onChange={setValue} />;
  }

  it('is a vertical separator moved by arrows, Home/End, and reset by double-click', () => {
    render(<Harness />);
    const handle = screen.getByRole('separator', { name: '너비' });
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    const grown = Number(handle.getAttribute('aria-valuenow'));
    expect(grown).toBeGreaterThan(200);
    fireEvent.keyDown(handle, { key: 'End' });
    expect(handle.getAttribute('aria-valuenow')).toBe('300');
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(handle.getAttribute('aria-valuenow')).toBe('150');
    fireEvent.doubleClick(handle);
    expect(handle.getAttribute('aria-valuenow')).toBe('200');
  });

  it('grows the pane after it with ← (the handle is on its left)', () => {
    render(<Harness pane="after" />);
    const handle = screen.getByRole('separator', { name: '너비' });
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeGreaterThan(200);
  });
});

describe('TabList', () => {
  function Harness() {
    const [tab, setTab] = useState('a');
    return (
      <>
        <TabList
          aria-label="보기"
          idPrefix="t"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'a', label: '채우기' },
            { id: 'b', label: '템플릿' },
            { id: 'c', label: '완성본' },
          ]}
        />
        <div {...tabPanelProps('t', tab)}>{tab}</div>
      </>
    );
  }

  it('has one tab stop, selects with the arrow keys and labels its panel', () => {
    render(<Harness />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '템플릿' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '템플릿' }));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(screen.getByRole('tabpanel', { name: '완성본' }).textContent).toBe('c');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '채우기' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('Checkbox', () => {
  it('is a labelled native checkbox', () => {
    const onChange = vi.fn();
    render(<Checkbox label="복사 후 창 숨기기" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: '복사 후 창 숨기기' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('SplitButton', () => {
  it('runs the main action, and ▾ opens the other choices', () => {
    const main = vi.fn();
    const raw = vi.fn();
    render(<SplitButton label="채워서 복사" onClick={main} menuLabel="복사 옵션" items={[{ id: 'raw', label: '그대로 복사', onSelect: raw }]} />);
    fireEvent.click(screen.getByRole('button', { name: '채워서 복사' }));
    expect(main).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '복사 옵션' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '그대로 복사' }));
    expect(raw).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('Toolbar', () => {
  it('moves between enabled buttons with ←/→, skipping disabled ones', () => {
    render(
      <Toolbar aria-label="명령">
        <Button>복사</Button>
        <Button disabled>편집</Button>
        <Button>삭제</Button>
      </Toolbar>,
    );
    const copy = screen.getByRole('button', { name: '복사' });
    copy.focus();
    fireEvent.keyDown(copy, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(copy);
  });
});

describe('Menu submenus and ContextMenu', () => {
  it('opens a submenu with → and closes it with ← (focus goes back to its item)', () => {
    const pick = vi.fn();
    render(
      <Menu
        trigger={(props) => (
          <button type="button" {...props}>
            더 보기
          </button>
        )}
        items={[
          { id: 'copy', label: '복사', onSelect: () => {} },
          { id: 'move', label: '카테고리로 이동', submenu: [{ id: 'x', label: '코딩', checked: false, onSelect: pick }] },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    const root = screen.getByRole('menu');
    const move = within(root).getByRole('menuitem', { name: '카테고리로 이동' });
    expect(move.getAttribute('aria-haspopup')).toBe('menu');
    move.focus();
    fireEvent.keyDown(move, { key: 'ArrowRight' });
    const sub = screen.getByRole('menu', { name: '카테고리로 이동' });
    expect(document.activeElement).toBe(within(sub).getByRole('menuitemcheckbox', { name: '코딩' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.queryByRole('menu', { name: '카테고리로 이동' })).toBeNull();
    expect(document.activeElement).toBe(move);
    fireEvent.keyDown(move, { key: 'ArrowRight' });
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(pick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens a context menu at a point and closes on Esc', () => {
    const onClose = vi.fn();
    render(<ContextMenu label="프롬프트 메뉴" position={{ x: 10, y: 10 }} items={[{ id: 'a', label: '편집', onSelect: () => {} }]} onClose={onClose} />);
    const menu = screen.getByRole('menu', { name: '프롬프트 메뉴' });
    expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: '편집' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
