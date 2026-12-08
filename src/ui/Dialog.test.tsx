import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
// @ts-expect-error -- the project has no @types/node; Vitest runs on Node (CSS imports are stubbed in tests)
import { readFileSync } from 'node:fs';
import { Dialog, Menu, TextBox } from './index';

const dialogCss: string = readFileSync('src/ui/Dialog.css', 'utf8');

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});

function Harness({ danger = false, withField = false }: { danger?: boolean; withField?: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        열기
      </button>
      <Dialog
        open={open}
        title="프롬프트 삭제"
        onClose={() => setOpen(false)}
        primary={{ label: '삭제', onClick: () => setOpen(false), danger }}
      >
        {withField ? <TextBox label="이름" value={name} onChange={setName} /> : <p>이 프롬프트를 삭제할까요?</p>}
      </Dialog>
    </>
  );
}

function openHarness() {
  const opener = screen.getByRole('button', { name: '열기' });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

describe('Dialog', () => {
  it('renders nothing while closed', () => {
    render(
      <Dialog open={false} title="제목" onClose={() => {}}>
        내용
      </Dialog>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is a labelled modal dialog in a portal with right-aligned footer buttons', () => {
    render(
      <div data-testid="host">
        <Dialog
          open
          title="카테고리 이름 바꾸기"
          onClose={() => {}}
          primary={{ label: '저장', onClick: () => {} }}
          secondary={{ label: '나중에', onClick: () => {} }}
        >
          내용
        </Dialog>
      </div>,
    );
    const dialog = screen.getByRole('dialog', { name: '카테고리 이름 바꾸기' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByTestId('host').contains(dialog)).toBe(false);
    const footerButtons = Array.from(dialog.querySelectorAll('.pb-dialog__footer button')).map((b) => b.textContent);
    expect(footerButtons).toEqual(['저장', '나중에', '취소']);
  });

  it('moves focus into the dialog: first field of the content', () => {
    render(<Harness withField />);
    openHarness();
    expect(document.activeElement).toBe(screen.getByLabelText('이름'));
  });

  it('focuses the primary button when the content has nothing focusable', () => {
    render(<Harness />);
    openHarness();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제' }));
  });

  it('focuses the close button first for a danger primary, which uses the critical style', () => {
    render(<Harness danger />);
    openHarness();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '취소' }));
    expect(screen.getByRole('button', { name: '삭제' }).className).toContain('pb-button--danger');
  });

  it('calls onClose on Escape and restores focus to the opener', () => {
    render(<Harness withField />);
    const opener = openHarness();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('calls onClose from the close button with a custom label', () => {
    const onClose = vi.fn();
    render(
      <Dialog open title="정보" onClose={onClose} closeLabel="닫기">
        내용
      </Dialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('runs primary.onClick on click and ignores a disabled primary', () => {
    const onPrimary = vi.fn();
    const { rerender } = render(
      <Dialog open title="저장" onClose={() => {}} primary={{ label: '저장', onClick: onPrimary }}>
        내용
      </Dialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onPrimary).toHaveBeenCalledTimes(1);

    rerender(
      <Dialog open title="저장" onClose={() => {}} primary={{ label: '저장', onClick: onPrimary, disabled: true }}>
        내용
      </Dialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it('traps Tab inside the dialog', () => {
    render(<Harness withField />);
    openHarness();
    const headerClose = screen.getByRole('button', { name: '프롬프트 삭제 — 닫기' });
    const cancel = screen.getByRole('button', { name: '취소' });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Tab' });
    expect(document.activeElement).toBe(headerClose);
    fireEvent.keyDown(headerClose, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(cancel);
  });

  it('closes from the header and returns focus to the opener', () => {
    render(<Harness withField />);
    const opener = openHarness();
    fireEvent.click(screen.getByRole('button', { name: '프롬프트 삭제 — 닫기' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('locks body scrolling while open', () => {
    document.body.style.overflow = 'auto';
    const { rerender } = render(
      <Dialog open title="제목" onClose={() => {}}>
        내용
      </Dialog>,
    );
    expect(document.body.style.overflow).toBe('hidden');
    rerender(
      <Dialog open={false} title="제목" onClose={() => {}}>
        내용
      </Dialog>,
    );
    expect(document.body.style.overflow).toBe('auto');
    document.body.style.overflow = '';
  });

  it('brings focus that escaped back to where it was, never to the destructive button', () => {
    render(
      <>
        <Harness danger />
        <button type="button">바깥</button>
      </>,
    );
    openHarness();
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(document.activeElement).toBe(cancel);
    // e.g. Alt+Tab, then the global shortcut focusing the title-bar search box
    screen.getByRole('button', { name: '바깥' }).focus();
    expect(document.activeElement).toBe(cancel);
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: '삭제' }));
  });

  it('returns escaped focus to the element of the dialog that had it last', () => {
    function TwoFields() {
      const [a, setA] = useState('');
      const [b, setB] = useState('');
      return (
        <>
          <button type="button">바깥</button>
          <Dialog open title="두 칸" onClose={() => {}} primary={{ label: '저장', onClick: () => {} }}>
            <TextBox label="첫째" value={a} onChange={setA} />
            <TextBox label="둘째" value={b} onChange={setB} />
          </Dialog>
        </>
      );
    }
    render(<TwoFields />);
    expect(document.activeElement).toBe(screen.getByLabelText('첫째'));
    const second = screen.getByLabelText('둘째');
    second.focus();
    screen.getByRole('button', { name: '바깥' }).focus();
    expect(document.activeElement).toBe(second);
  });

  it('Tab with focus outside the dialog comes back to the last focused element first', () => {
    render(<Harness danger />);
    openHarness();
    const cancel = screen.getByRole('button', { name: '취소' });
    cancel.blur(); // focus on <body>, e.g. after a click on the title bar in a browser
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
  });

  it('keeps presses outside the dialog from moving focus (title bar, a toast’s ✕)', () => {
    render(
      <>
        <Harness danger />
        <button type="button">바깥</button>
      </>,
    );
    openHarness();
    const outside = createEvent.mouseDown(screen.getByRole('button', { name: '바깥' }));
    fireEvent(screen.getByRole('button', { name: '바깥' }), outside);
    expect(outside.defaultPrevented).toBe(true);
    const cancel = screen.getByRole('button', { name: '취소' });
    const inside = createEvent.mouseDown(cancel);
    fireEvent(cancel, inside);
    expect(inside.defaultPrevented).toBe(false);
  });

  it('moves focus to returnFocus() when the opener went away with what the dialog deleted', () => {
    function DeleteItem() {
      const [items, setItems] = useState(['메모']);
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button">목록</button>
          {items.map((item) => (
            <button key={item} type="button" onClick={() => setOpen(true)}>
              {item} 삭제
            </button>
          ))}
          <Dialog
            open={open}
            title="삭제할까요?"
            onClose={() => setOpen(false)}
            primary={{
              label: '삭제',
              danger: true,
              onClick: () => {
                setItems([]);
                setOpen(false);
              },
            }}
            returnFocus={() => screen.getByRole('button', { name: '목록' })}
          >
            되돌릴 수 없어요.
          </Dialog>
        </>
      );
    }
    render(<DeleteItem />);
    const opener = screen.getByRole('button', { name: '메모 삭제' });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '목록' }));
  });

  it('follows the page theme on <html> live instead of copying it; nested themes are copied', () => {
    document.documentElement.dataset.theme = 'light';
    const { unmount } = render(<Harness />);
    openHarness();
    expect(screen.getByRole('dialog').closest('.pb-dialog-layer')?.hasAttribute('data-theme')).toBe(false);
    unmount();

    render(
      <div data-theme="dark">
        <Harness />
      </div>,
    );
    openHarness();
    expect(screen.getByRole('dialog').closest('.pb-dialog-layer')?.getAttribute('data-theme')).toBe('dark');
  });

  it('starts the layer and its smoke below the window title bar (--pb-dialog-inset-top)', () => {
    const layerRule = /\.pb-dialog-layer\s*\{([^}]*)\}/.exec(dialogCss)?.[1] ?? '';
    expect(layerRule).toMatch(/top:\s*var\(--pb-dialog-inset-top,\s*0(px)?\)/);
    const smokeRule = /\.pb-dialog-smoke\s*\{([^}]*)\}/.exec(dialogCss)?.[1] ?? '';
    expect(smokeRule).toMatch(/position:\s*absolute/);
    expect(smokeRule).toMatch(/inset:\s*0/);
  });

  it('lets Escape close a menu opened inside the dialog without closing the dialog', () => {
    const onClose = vi.fn();
    render(
      <Dialog open title="설정" onClose={onClose}>
        <Menu
          trigger={(props) => (
            <button type="button" {...props}>
              테마
            </button>
          )}
          items={[{ id: 'dark', label: '어둡게', onSelect: () => {} }]}
        />
      </Dialog>,
    );
    fireEvent.click(screen.getByRole('button', { name: '테마' }));
    const item = screen.getByRole('menuitem', { name: '어둡게' });
    expect(document.activeElement).toBe(item);
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '테마' }));
  });
});
