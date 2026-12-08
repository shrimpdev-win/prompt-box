// Shared helpers for the prompt-view tests (not a test file itself).
import { fireEvent, screen } from '@testing-library/react';
import type { Category, Prompt, VariableSpec } from '../../lib/types';

export const TEST_CATEGORIES: Category[] = [
  { id: 'cat-coding', name: '코딩', icon: 'code', order: 0 },
  { id: 'cat-translate', name: '번역', icon: 'translate', order: 1 },
];

export function spec(name: string, overrides: Partial<VariableSpec> = {}): VariableSpec {
  return { name, kind: 'text', options: [], defaultValue: '', description: '', ...overrides };
}

export function makePrompt(id: string, overrides: Partial<Prompt> = {}): Prompt {
  return {
    id,
    title: `프롬프트 ${id}`,
    description: `${id} 설명`,
    usageNote: '',
    categoryId: 'cat-coding',
    tags: [],
    template: '본문',
    variables: [],
    favorite: false,
    useCount: 0,
    lastUsedAt: null,
    createdAt: 1_600_000_000_000,
    updatedAt: 1_600_000_000_000,
    ...overrides,
  };
}

/** Picks an option of a ui-kit Select, whether it is a native <select> or a button with a listbox popup. */
export function chooseOption(control: HTMLElement, label: string): void {
  if (control instanceof HTMLSelectElement) {
    const option = Array.from(control.options).find((o) => o.textContent === label);
    if (!option) throw new Error(`Select has no option “${label}”`);
    fireEvent.change(control, { target: { value: option.value } });
    return;
  }
  fireEvent.click(control);
  fireEvent.click(screen.getByRole('option', { name: label }));
}

/** Text the Select shows for its current value. */
export function selectedLabel(control: HTMLElement): string {
  if (control instanceof HTMLSelectElement) {
    return control.selectedOptions.length > 0 ? (control.selectedOptions[0].textContent ?? '') : '';
  }
  return control.textContent ?? '';
}

/** Labels of all options of a Select. */
export function optionLabels(control: HTMLElement): string[] {
  if (control instanceof HTMLSelectElement) {
    return Array.from(control.options).map((o) => o.textContent ?? '');
  }
  fireEvent.click(control);
  const labels = screen.getAllByRole('option').map((o) => o.textContent ?? '');
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  return labels;
}
