import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Button, InfoBar, Kbd, ProgressRing, Tag, VariableChip } from './index';

afterEach(cleanup);

describe('InfoBar', () => {
  it('shows the bold title and the message as a status with a close button', () => {
    const onClose = vi.fn();
    render(
      <InfoBar
        severity="success"
        title="복사했어요"
        message="변수 3개를 채운 프롬프트가 클립보드에 있어요."
        onClose={onClose}
      />,
    );
    const bar = screen.getByRole('status');
    expect(bar.className).toContain('pb-infobar--success');
    expect(bar.querySelector('strong')?.textContent).toBe('복사했어요');
    expect(bar.textContent).toContain('변수 3개를 채운 프롬프트가 클립보드에 있어요.');
    expect(bar.querySelector('svg[data-icon="checkCircle"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('uses role="alert" and the error icon for critical, and renders the action', () => {
    render(<InfoBar severity="critical" title="저장하지 못했어요" action={<Button size="sm">다시 시도</Button>} />);
    const bar = screen.getByRole('alert');
    expect(bar.querySelector('svg[data-icon="error"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '알림 닫기' })).toBeNull();
  });

  it('has an icon for every severity', () => {
    const { container } = render(
      <div>
        <InfoBar severity="informational" title="안내" />
        <InfoBar severity="caution" title="주의" />
      </div>,
    );
    const icons = Array.from(container.querySelectorAll('.pb-infobar svg')).map((svg) => svg.getAttribute('data-icon'));
    expect(icons).toEqual(['info', 'warning']);
  });
});

describe('Tag', () => {
  it('renders a badge and an optional remove button', () => {
    const onRemove = vi.fn();
    render(
      <div>
        <Tag>코딩</Tag>
        <Tag onRemove={onRemove}>리뷰</Tag>
      </div>,
    );
    expect(screen.getByText('코딩').closest('.pb-tag')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '코딩 태그 제거' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '리뷰 태그 제거' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});

describe('VariableChip', () => {
  it('shows the variable name and marks empty chips', () => {
    render(
      <p>
        너는 시니어 <VariableChip name="언어" /> 개발자야. <VariableChip name="코드" empty />
      </p>,
    );
    expect(screen.getByText('언어').className).toBe('pb-variable-chip');
    const empty = screen.getByText('코드');
    expect(empty.className).toContain('pb-variable-chip--empty');
    expect(empty.getAttribute('data-empty')).toBe('true');
  });
});

describe('Kbd, ProgressRing', () => {
  it('renders a <kbd>', () => {
    render(<Kbd>Ctrl K</Kbd>);
    expect(screen.getByText('Ctrl K').tagName).toBe('KBD');
  });

  it('is a labelled progressbar', () => {
    render(
      <div>
        <ProgressRing />
        <ProgressRing size={16} label="불러오는 중" />
      </div>,
    );
    expect(screen.getByRole('progressbar', { name: '진행 중' })).toBeTruthy();
    const small = screen.getByRole('progressbar', { name: '불러오는 중' });
    expect(small.querySelector('svg')?.getAttribute('width')).toBe('16');
  });
});
