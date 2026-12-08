import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CATEGORY_ICONS } from '../lib/types';
import { ICON_NAMES } from './Icon';
import { Icon, type IconName } from './index';

afterEach(cleanup);

const CONTRACT_ICONS: IconName[] = [
  'plus', 'grid', 'star', 'clock', 'pen', 'code', 'translate', 'list', 'mail', 'book',
  'megaphone', 'image', 'folder', 'chat', 'sparkle', 'lightbulb', 'briefcase', 'chart', 'search', 'tag',
  'settings', 'sort', 'filter', 'more', 'copy', 'clipboard', 'checkCircle', 'check', 'close',
  'chevronDown', 'chevronRight', 'eye', 'trash', 'duplicate', 'import', 'export', 'info',
  'warning', 'error', 'minimize', 'maximize', 'restore', 'keyboard', 'edit',
  'chevronUp', 'move', 'braces',
];

describe('Icon', () => {
  it('defines every icon of the contract', () => {
    expect([...ICON_NAMES].sort()).toEqual([...CONTRACT_ICONS].sort());
  });

  it('draws every icon (including every CategoryIcon) as a 24×24 currentColor outline', () => {
    // CATEGORY_ICONS is typed CategoryIcon[]: passing it as IconName checks the subtype relation.
    const names: IconName[] = [...ICON_NAMES, ...CATEGORY_ICONS];
    const { container } = render(
      <div>
        {names.map((name, index) => (
          <Icon key={`${name}-${index}`} name={name} />
        ))}
      </div>,
    );
    const svgs = Array.from(container.querySelectorAll('svg'));
    expect(svgs).toHaveLength(names.length);
    for (const svg of svgs) {
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('stroke')).toBe('currentColor');
      expect(svg.getAttribute('stroke-linecap')).toBe('round');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.querySelectorAll('path, circle, rect').length).toBeGreaterThan(0);
    }
  });

  it('uses the mockup stroke weights: 1.6 at 16px, 2 at 12px, 1.8 at 14px', () => {
    const { container } = render(
      <div>
        <Icon name="star" />
        <Icon name="chevronDown" size={12} />
        <Icon name="close" size={14} />
        <Icon name="settings" />
      </div>,
    );
    const widths = Array.from(container.querySelectorAll('svg')).map((svg) => svg.getAttribute('stroke-width'));
    expect(widths).toEqual(['1.6', '2', '1.83', '1.5']);
  });

  it('fills the shape when filled and knocks out inner details', () => {
    const { container } = render(
      <div>
        <Icon name="star" filled size={12} />
        <Icon name="checkCircle" filled />
        <Icon name="star" />
      </div>,
    );
    const [filledStar, filledCheck, star] = Array.from(container.querySelectorAll('svg'));
    expect(filledStar.querySelector('path')?.getAttribute('fill')).toBe('currentColor');
    expect(filledStar.getAttribute('width')).toBe('12');
    expect(filledCheck.querySelector('circle')?.getAttribute('fill')).toBe('currentColor');
    expect((filledCheck.querySelector('path') as SVGPathElement).style.stroke).toContain('--pb-icon-knockout');
    expect(star.querySelector('path')?.getAttribute('fill')).toBeNull();
  });

  it('is a named image when given a title', () => {
    render(<Icon name="warning" title="주의" className="extra" />);
    const img = screen.getByRole('img', { name: '주의' });
    expect(img.getAttribute('aria-hidden')).toBeNull();
    expect(img.querySelector('title')?.textContent).toBe('주의');
    expect(img.getAttribute('class')).toBe('pb-icon extra');
  });
});
