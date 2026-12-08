import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { ToggleSwitch } from './index';

afterEach(cleanup);

function Controlled({ onChange }: { onChange?: (v: boolean) => void }) {
  const [checked, setChecked] = useState(false);
  return (
    <ToggleSwitch
      label="창을 닫으면 트레이로"
      description="닫기 버튼을 눌러도 앱이 계속 실행돼요"
      checked={checked}
      onChange={(v) => {
        setChecked(v);
        onChange?.(v);
      }}
    />
  );
}

describe('ToggleSwitch', () => {
  it('is a labelled switch button with its description', () => {
    render(<ToggleSwitch label="트레이로 닫기" description="설명" checked onChange={() => {}} />);
    const toggle = screen.getByRole('switch', { name: '트레이로 닫기' });
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    const describedBy = toggle.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('설명');
    expect(screen.getByText('켬')).toBeTruthy();
  });

  it('toggles on click', () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: '창을 닫으면 트레이로' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('켬')).toBeTruthy();
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('끔')).toBeTruthy();
  });

  it('toggles from the visible label and the state text', () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    fireEvent.click(screen.getByText('창을 닫으면 트레이로'));
    expect(onChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByText('켬'));
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('does nothing when disabled', () => {
    const onChange = vi.fn();
    render(<ToggleSwitch label="자동 실행" checked={false} onChange={onChange} disabled />);
    const toggle = screen.getByRole('switch', { name: '자동 실행' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText('끔'));
    expect(onChange).not.toHaveBeenCalled();
  });
});
