import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { Button, IconButton } from './index';

afterEach(cleanup);

describe('Button', () => {
  it('renders its label as a type="button" with the variant classes', () => {
    render(
      <Button variant="accent" icon="copy">
        채워서 복사
      </Button>,
    );
    const button = screen.getByRole('button', { name: '채워서 복사' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.className).toContain('pb-button--accent');
    expect(button.querySelector('svg[data-icon="copy"]')).not.toBeNull();
  });

  it('defaults to standard / md and passes className, aria-label and type through', () => {
    render(
      <Button className="extra" aria-label="코드 클립보드에서 붙여넣기" type="submit">
        붙여넣기
      </Button>,
    );
    const button = screen.getByRole('button', { name: '코드 클립보드에서 붙여넣기' });
    expect(button.className).toContain('pb-button--standard');
    expect(button.className).not.toContain('pb-button--sm');
    expect(button.className).toContain('extra');
    expect(button.getAttribute('type')).toBe('submit');
  });

  it('calls onClick, and not when disabled', () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>저장</Button>);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button onClick={onClick} disabled>
        저장
      </Button>,
    );
    const button = screen.getByRole('button', { name: '저장' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders the small size and a trailing chevron at 12px', () => {
    render(
      <Button variant="subtle" size="sm" iconEnd="chevronDown">
        최근 사용순
      </Button>,
    );
    const button = screen.getByRole('button', { name: '최근 사용순' });
    expect(button.className).toContain('pb-button--sm');
    expect(button.querySelector('svg[data-icon="chevronDown"]')?.getAttribute('width')).toBe('12');
  });

  it('forwards its ref to the <button>', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref}>확인</Button>);
    expect(ref.current).toBe(screen.getByRole('button', { name: '확인' }));
  });
});

describe('IconButton', () => {
  it('uses label as aria-label and title', () => {
    render(<IconButton icon="edit" label="편집" />);
    const button = screen.getByRole('button', { name: '편집' });
    expect(button.getAttribute('aria-label')).toBe('편집');
    expect(button.getAttribute('title')).toBe('편집');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-pressed')).toBeNull();
  });

  it('exposes pressed as aria-pressed and draws filled accent icons', () => {
    render(<IconButton icon="star" label="즐겨찾기" pressed filled tone="accent" />);
    const button = screen.getByRole('button', { name: '즐겨찾기' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.className).toContain('pb-icon-button--accent');
    expect(button.querySelector('svg path')?.getAttribute('fill')).toBe('currentColor');
  });

  it('works as a Menu trigger target: forwards ref and extra aria props', () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn();
    render(
      <IconButton ref={ref} icon="more" label="더 보기" aria-haspopup="menu" aria-expanded={false} onClick={onClick} />,
    );
    const button = screen.getByRole('button', { name: '더 보기' });
    expect(ref.current).toBe(button);
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('supports the small and standard variants', () => {
    render(<IconButton icon="close" label="닫기" size="sm" variant="standard" disabled />);
    const button = screen.getByRole('button', { name: '닫기' }) as HTMLButtonElement;
    expect(button.className).toContain('pb-icon-button--sm');
    expect(button.className).toContain('pb-icon-button--standard');
    expect(button.disabled).toBe(true);
  });
});
