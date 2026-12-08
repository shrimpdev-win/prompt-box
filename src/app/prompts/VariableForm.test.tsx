import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chooseOption, optionLabels, selectedLabel, spec } from './testing';
import { VariableForm } from './VariableForm';

afterEach(cleanup);

const specs = [
  spec('언어', { kind: 'select', options: ['TypeScript', 'Python'], defaultValue: 'TypeScript' }),
  spec('중점', { description: '특히 볼 부분' }),
  spec('코드', { kind: 'multiline', description: '리뷰할 코드를 붙여넣으세요' }),
];
const values = { 언어: 'TypeScript', 중점: '비동기 에러 처리', 코드: '' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe('VariableForm', () => {
  it('renders a field for each kind', () => {
    const { container } = render(<VariableForm specs={specs} values={values} onChange={vi.fn()} />);

    const text = screen.getByLabelText('중점') as HTMLInputElement;
    expect(text.tagName).toBe('INPUT');
    expect(text.value).toBe('비동기 에러 처리');
    expect(text.placeholder).toBe('특히 볼 부분');

    const area = screen.getByLabelText('코드') as HTMLTextAreaElement;
    expect(area.tagName).toBe('TEXTAREA');
    expect(area.rows).toBe(4);
    expect(area.placeholder).toBe('리뷰할 코드를 붙여넣으세요');
    expect(area.closest('.pb-variable-form__field--wide')).not.toBeNull();

    const select = screen.getByLabelText('언어');
    expect(selectedLabel(select)).toContain('TypeScript');
    expect(optionLabels(select)).toEqual(['선택하세요', 'TypeScript', 'Python']);

    expect(container.querySelectorAll('.pb-variable-form__field')).toHaveLength(3);
    // No reader → no paste action.
    expect(screen.queryByRole('button', { name: /클립보드에서 붙여넣기/ })).toBeNull();
  });

  it('reports every change with the variable name', () => {
    const onChange = vi.fn();
    render(<VariableForm specs={specs} values={values} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('중점'), { target: { value: '메모리 누수' } });
    expect(onChange).toHaveBeenLastCalledWith('중점', '메모리 누수');
    fireEvent.change(screen.getByLabelText('코드'), { target: { value: 'const a = 1;\nconst b = 2;' } });
    expect(onChange).toHaveBeenLastCalledWith('코드', 'const a = 1;\nconst b = 2;');
    chooseOption(screen.getByLabelText('언어'), 'Python');
    expect(onChange).toHaveBeenLastCalledWith('언어', 'Python');
  });

  it('offers the description as a placeholder entry when a select has no value yet', () => {
    const select = [spec('톤', { kind: 'select', options: ['정중하게', '친근하게'], description: '말투를 고르세요' })];
    render(<VariableForm specs={select} values={{ 톤: '' }} onChange={vi.fn()} />);
    expect(optionLabels(screen.getByLabelText('톤'))).toEqual(['말투를 고르세요', '정중하게', '친근하게']);
  });

  it('identifies removed selections and lets the user clear them', () => {
    const onChange = vi.fn();
    render(<VariableForm specs={specs} values={{ ...values, 언어: 'Ruby' }} onChange={onChange} />);
    const field = screen.getByLabelText('언어');
    expect(selectedLabel(field)).toBe('Ruby (삭제된 선택지)');
    chooseOption(field, '선택하세요');
    expect(onChange).toHaveBeenCalledWith('언어', '');
  });

  it('pastes the clipboard into a multi-line field', async () => {
    const onChange = vi.fn();
    const readClipboard = vi.fn().mockResolvedValue('function f() {}');
    render(<VariableForm specs={specs} values={values} onChange={onChange} readClipboard={readClipboard} />);
    fireEvent.click(screen.getByRole('button', { name: /클립보드에서 붙여넣기/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('코드', 'function f() {}'));
    expect(readClipboard).toHaveBeenCalledTimes(1);
  });

  it('reports an empty or unreadable clipboard instead of clearing the field', async () => {
    const onChange = vi.fn();
    const onClipboardProblem = vi.fn();
    const readClipboard = vi.fn().mockResolvedValueOnce('').mockRejectedValueOnce(new Error('클립보드를 읽을 수 없어요.'));
    render(
      <VariableForm
        specs={specs}
        values={values}
        onChange={onChange}
        readClipboard={readClipboard}
        onClipboardProblem={onClipboardProblem}
      />,
    );
    const paste = screen.getByRole('button', { name: /클립보드에서 붙여넣기/ });
    fireEvent.click(paste);
    await waitFor(() => expect(onClipboardProblem).toHaveBeenCalledWith({ title: '클립보드가 비어 있어요' }));
    await waitFor(() => expect((paste as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(paste);
    await waitFor(() =>
      expect(onClipboardProblem).toHaveBeenLastCalledWith({
        title: '붙여넣지 못했어요',
        message: '클립보드를 읽을 수 없어요.',
      }),
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it('never overwrites text typed while an older clipboard read was pending', async () => {
    const read = deferred<string>();
    const onChange = vi.fn();
    render(<VariableForm specs={specs} values={values} onChange={onChange} readClipboard={() => read.promise} />);
    fireEvent.click(screen.getByRole('button', { name: /클립보드에서 붙여넣기/ }));
    fireEvent.change(screen.getByLabelText('코드'), { target: { value: '직접 입력한 최신 코드' } });
    await act(async () => { read.resolve('이전 클립보드'); });
    expect(onChange).toHaveBeenCalledExactlyOnceWith('코드', '직접 입력한 최신 코드');
  });

  it.each(['success', 'empty', 'failure'] as const)('ignores a late clipboard %s after switching to another prompt', async (outcome) => {
    const read = deferred<string>();
    const onChange = vi.fn();
    const onClipboardProblem = vi.fn();
    const view = render(<VariableForm key="first" specs={specs} values={values} onChange={onChange} onClipboardProblem={onClipboardProblem} readClipboard={() => read.promise} />);
    fireEvent.click(screen.getByRole('button', { name: /클립보드에서 붙여넣기/ }));
    view.rerender(<VariableForm key="second" specs={specs} values={values} onChange={onChange} onClipboardProblem={onClipboardProblem} readClipboard={() => read.promise} />);
    await act(async () => {
      if (outcome === 'failure') read.reject(new Error('늦은 오류'));
      else read.resolve(outcome === 'empty' ? '' : '늦은 결과');
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(onClipboardProblem).not.toHaveBeenCalled();
  });

  it('invalidates a pending paste when another window changes the field value', async () => {
    const read = deferred<string>();
    const onChange = vi.fn();
    const view = render(<VariableForm specs={specs} values={values} onChange={onChange} readClipboard={() => read.promise} />);
    fireEvent.click(screen.getByRole('button', { name: /클립보드에서 붙여넣기/ }));
    view.rerender(<VariableForm specs={specs} values={{ ...values, 코드: '다른 창의 최신 입력' }} onChange={onChange} readClipboard={() => read.promise} />);
    await act(async () => { read.resolve('오래된 클립보드'); });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('tracks pending clipboard reads separately for each field', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const readClipboard = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onChange = vi.fn();
    render(<VariableForm specs={[spec('첫째', { kind: 'multiline' }), spec('둘째', { kind: 'multiline' })]} values={{}} onChange={onChange} readClipboard={readClipboard} />);
    const firstButton = screen.getByRole('button', { name: '첫째 클립보드에서 붙여넣기' }) as HTMLButtonElement;
    const secondButton = screen.getByRole('button', { name: '둘째 클립보드에서 붙여넣기' }) as HTMLButtonElement;
    fireEvent.click(firstButton);
    fireEvent.click(secondButton);
    expect(firstButton.disabled).toBe(true);
    expect(secondButton.disabled).toBe(true);
    await act(async () => { first.resolve('첫 결과'); });
    expect(secondButton.disabled).toBe(true);
    await act(async () => { second.resolve('둘째 결과'); });
    expect(onChange.mock.calls).toEqual([['첫째', '첫 결과'], ['둘째', '둘째 결과']]);
  });
});
