import { expect, test } from '@playwright/test';
import seed from '../src/lib/seed-data.json' with { type: 'json' };

const prompts = Array.from({ length: 200 }, (_, index) => ({
  id: `keyboard-${index}`, title: `공통 ${String(index).padStart(3, '0')}`,
  categoryId: seed.categories[0].id, template: '본문', tags: [],
}));
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => { throw error; });
  await page.addInitScript((library) => localStorage.setItem('promptbox.library.v1', JSON.stringify(library)), { ...seed, prompts });
});

test('Quick brings the unchanged first selection back into view after a new search', async ({ page }) => {
  await page.setViewportSize({ width: 660, height: 470 });
  await page.goto('/?window=quick');
  const first = page.getByRole('option', { name: /공통 000/ });
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await page.locator('.pb-quick__list').evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await expect(first).not.toBeInViewport();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeInViewport({ ratio: 1 });
  await page.locator('.pb-quick__list').evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await expect(first).not.toBeInViewport();
  await page.getByRole('combobox', { name: '프롬프트 찾기' }).fill('공통');
  await expect(first).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('combobox', { name: '프롬프트 찾기' })).toBeFocused();
});

test('Library boundary navigation and a new search reveal the unchanged selected row', async ({ page }) => {
  await page.goto('/');
  const first = page.getByRole('row', { name: '공통 000', exact: true });
  await first.click();
  const list = page.locator('.pb-table__body');
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(first).not.toBeInViewport();
  await page.keyboard.press('Home');
  await expect(first).toBeInViewport({ ratio: 1 });
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(first).not.toBeInViewport();
  await page.getByRole('searchbox').fill('공통');
  await expect(first).toBeInViewport({ ratio: 1 });
});

test('Bulk search hands off to the first checkbox and Home keeps it below the sticky header', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await page.goto('/');
  await page.getByRole('button', { name: '대량 정리', exact: true }).click();
  const search = page.getByRole('searchbox');
  const first = page.getByRole('checkbox', { name: '공통 000 선택', exact: true });
  await page.locator('.pb-bulk__scroll').evaluate((list) => { list.scrollTop = list.scrollHeight; });
  await expect(first).not.toBeInViewport();
  await search.focus();
  await search.press('ArrowDown');
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport({ ratio: 1 });
  await search.fill('공통');
  await search.press('Enter');
  await expect(first).toBeFocused();
  await first.press('End');
  const last = page.getByRole('checkbox', { name: '공통 199 선택', exact: true });
  await expect(last).toBeFocused();
  await last.press('Home');
  await expect(first).toBeFocused();
  await expect.poll(() => first.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === element;
  })).toBe(true);
});
