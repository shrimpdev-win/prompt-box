import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { Kbd, TextArea, TextBox } from './index';

afterEach(cleanup);

describe('TextBox', () => {
  it('is labelled by its label and reports the new value as a string', () => {
    const onChange = vi.fn();
    render(<TextBox label="중점" value="" onChange={onChange} placeholder="무엇을 볼까요" />);
    const input = screen.getByLabelText('중점') as HTMLInputElement;
    expect(input.tagName).toBe('INPUT');
    expect(input.placeholder).toBe('무엇을 볼까요');
    fireEvent.change(input, { target: { value: '비동기 에러 처리' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe('비동기 에러 처리');
    expect(typeof onChange.mock.calls[0][0]).toBe('string');
  });

  it('also hands over the change event, so IME composition can be told apart', () => {
    const onChange = vi.fn();
    render(<TextBox label="검색" value="" onChange={onChange} />);
    fireEvent.input(screen.getByLabelText('검색'), { target: { value: '콛' }, isComposing: true });
    expect(onChange).toHaveBeenCalledTimes(1);
    const [value, event] = onChange.mock.calls[0];
    expect(value).toBe('콛');
    expect(event.nativeEvent.isComposing).toBe(true);
  });

  it('links hint and error with aria-describedby and marks the input invalid', () => {
    render(<TextBox label="이름" value="" onChange={() => {}} hint="40자까지" error="이름을 입력하세요" />);
    const input = screen.getByLabelText('이름');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const ids = (input.getAttribute('aria-describedby') ?? '').split(' ');
    const texts = ids.map((id) => document.getElementById(id)?.textContent);
    expect(texts).toContain('이름을 입력하세요');
    expect(texts).toContain('40자까지');
  });

  it('renders leading and trailing slots and puts className on the wrapper', () => {
    render(
      <TextBox
        aria-label="프롬프트 검색"
        type="search"
        value="코드"
        onChange={() => {}}
        className="titlebar-search"
        trailing={<Kbd>Ctrl K</Kbd>}
      />,
    );
    const input = screen.getByRole('searchbox', { name: '프롬프트 검색' }) as HTMLInputElement;
    expect(input.value).toBe('코드');
    expect(input.className).not.toContain('titlebar-search');
    expect(input.closest('.titlebar-search')).not.toBeNull();
    expect(screen.getByText('Ctrl K').tagName).toBe('KBD');
  });

  it('forwards its ref to the <input> and respects disabled', () => {
    const ref = createRef<HTMLInputElement>();
    render(<TextBox ref={ref} label="값" value="x" onChange={() => {}} disabled />);
    expect(ref.current).toBe(screen.getByLabelText('값'));
    expect(ref.current?.disabled).toBe(true);
  });

  it('focuses the input when the box padding is clicked', () => {
    render(<TextBox label="검색어" value="" onChange={() => {}} />);
    const input = screen.getByLabelText('검색어');
    fireEvent.mouseDown(input.parentElement as HTMLElement);
    expect(document.activeElement).toBe(input);
  });
});

describe('TextArea', () => {
  it('reports the new value as a string', () => {
    const onChange = vi.fn();
    render(<TextArea label="코드" value="" onChange={onChange} monospace rows={4} />);
    const textarea = screen.getByLabelText('코드') as HTMLTextAreaElement;
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea.rows).toBe(4);
    expect(textarea.className).toContain('pb-textarea--mono');
    fireEvent.change(textarea, { target: { value: 'const a = 1;\nreturn a;' } });
    expect(onChange).toHaveBeenCalledWith('const a = 1;\nreturn a;');
    expect(typeof onChange.mock.calls[0][0]).toBe('string');
  });

  it('renders the label action next to the label', () => {
    const onPaste = vi.fn();
    render(
      <TextArea
        label="코드"
        value=""
        onChange={() => {}}
        labelAction={
          <button type="button" onClick={onPaste}>
            클립보드에서 붙여넣기
          </button>
        }
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '클립보드에서 붙여넣기' }));
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('코드').tagName).toBe('TEXTAREA');
  });

  it('marks errors', () => {
    render(<TextArea label="템플릿" value="" onChange={() => {}} error="템플릿을 입력하세요" />);
    const textarea = screen.getByLabelText('템플릿');
    expect(textarea.getAttribute('aria-invalid')).toBe('true');
    const describedBy = textarea.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(describedBy)?.textContent).toBe('템플릿을 입력하세요');
  });
});
