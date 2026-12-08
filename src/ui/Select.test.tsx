import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Select } from './index';

afterEach(cleanup);

const OPTIONS = [
  { value: 'ts', label: 'TypeScript' },
  { value: 'py', label: 'Python' },
  { value: 'rs', label: 'Rust' },
];

describe('Select', () => {
  it('renders a labelled native select with the options', () => {
    render(<Select label="언어" value="ts" onChange={() => {}} options={OPTIONS} />);
    const select = screen.getByLabelText('언어') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect(select.value).toBe('ts');
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['TypeScript', 'Python', 'Rust']);
  });

  it('calls onChange with the chosen value', () => {
    const onChange = vi.fn();
    render(<Select label="언어" value="ts" onChange={onChange} options={OPTIONS} />);
    fireEvent.change(screen.getByLabelText('언어'), { target: { value: 'rs' } });
    expect(onChange).toHaveBeenCalledWith('rs');
  });

  it('supports aria-label, id, className and disabled', () => {
    render(
      <Select
        aria-label="정렬"
        id="sort-select"
        className="toolbar-select"
        disabled
        value="py"
        onChange={() => {}}
        options={OPTIONS}
      />,
    );
    const select = screen.getByRole('combobox', { name: '정렬' }) as HTMLSelectElement;
    expect(select.id).toBe('sort-select');
    expect(select.disabled).toBe(true);
    expect(select.closest('.toolbar-select')).not.toBeNull();
  });
});
