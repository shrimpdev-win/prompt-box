import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TemplatePreview } from './TemplatePreview';

afterEach(cleanup);

function variables(root: Element) {
  return Array.from(root.querySelectorAll('[data-variable]')).map((el) => ({
    name: el.getAttribute('data-variable'),
    empty: el.getAttribute('data-empty') === 'true',
    text: el.textContent,
  }));
}

describe('TemplatePreview', () => {
  it('draws every variable occurrence as a chip', () => {
    const { container } = render(
      <TemplatePreview template="너는 시니어 {{언어}} 개발자야. {{ 언어 }}로 {{코드}}를 봐줘." values={{ 언어: 'TS', 코드: 'x' }} />,
    );
    expect(variables(container)).toEqual([
      { name: '언어', empty: false, text: '언어' },
      { name: '언어', empty: false, text: '언어' },
      { name: '코드', empty: false, text: '코드' },
    ]);
    expect(container.textContent).toBe('너는 시니어 언어 개발자야. 언어로 코드를 봐줘.');
  });

  it('keeps line breaks of the text segments', () => {
    const template = '첫 줄 {{a}}\n둘째 줄\n\n{{b}}\n';
    const { container } = render(<TemplatePreview template={template} values={{ a: '1', b: '2' }} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain('pb-template-preview');
    expect(root.textContent).toBe('첫 줄 a\n둘째 줄\n\nb\n');
    expect(root.querySelectorAll('br')).toHaveLength(0);
  });

  it('marks chips of empty variables', () => {
    const { container } = render(
      <TemplatePreview template="{{a}} {{b}} {{c}}" values={{ a: '값', b: '', c: '   ' }} />,
    );
    expect(variables(container).map((v) => [v.name, v.empty])).toEqual([
      ['a', false],
      ['b', true],
      ['c', true],
    ]);
  });

  it('does not mark chips when no values are given', () => {
    const { container } = render(<TemplatePreview template="{{a}}" />);
    expect(variables(container)).toEqual([{ name: 'a', empty: false, text: 'a' }]);
  });

  it('renders an escaped \\{{ as literal braces, not as a chip', () => {
    const { container } = render(
      <TemplatePreview template={'JSX에서는 \\{{ 값 }} 처럼 쓰고 {{이름}}은 변수'} values={{ 이름: '' }} />,
    );
    expect(variables(container)).toEqual([{ name: '이름', empty: true, text: '이름' }]);
    expect(container.textContent).toBe('JSX에서는 {{ 값 }} 처럼 쓰고 이름은 변수');
  });

  it('preserves half of a slash run and renders a chip only for an even run', () => {
    const template = '\\'.repeat(2) + '{{first}} / ' + '\\'.repeat(3) + '{{second}}';
    const { container } = render(<TemplatePreview template={template} />);
    expect(variables(container).map(variable => variable.name)).toEqual(['first']);
    expect(container.textContent).toBe('\\first / \\{{second}}');
  });
});
