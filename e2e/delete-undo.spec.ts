import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('single deletion restores original content, filled values and keyboard focus', async ({ page }) => {
  await page.goto('/');
  const selected = page.getByRole('row', { selected: true });
  const title = await selected.getAttribute('aria-label');
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts);
  await selected.press('Delete');
  await page.getByRole('dialog', { name: '프롬프트 삭제', exact: true }).getByRole('button', { name: '삭제', exact: true }).click();
  await expect(page.getByRole('row', { name: title!, exact: true })).toHaveCount(0);
  const undo = page.getByRole('button', { name: '삭제 되돌리기', exact: true });
  await expect(undo).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await undo.focus();
  await undo.press('Enter');
  await expect(undo).toHaveCount(0);
  await expect(page.getByRole('row', { name: title!, exact: true })).toBeVisible();
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts);
  expect(after.find((p: { title: string }) => p.title === title)).toEqual(before.find((p: { title: string }) => p.title === title));
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  await page.reload();
  await expect(page.getByRole('row', { name: title!, exact: true })).toBeVisible();
});

test('bulk deletion restores the entire batch and retains later edits', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('row', { selected: true })).toBeVisible();
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts);
  await page.getByRole('button', { name: '대량 정리', exact: true }).click();
  const table = page.getByRole('table', { name: '프롬프트 대량 정리' });
  await table.getByRole('checkbox').nth(1).check();
  await table.getByRole('checkbox').nth(2).check();
  await page.getByRole('button', { name: '선택 삭제', exact: true }).click();
  await page.getByRole('dialog', { name: '2개 프롬프트를 삭제할까요?' }).getByRole('button', { name: '삭제', exact: true }).click();
  await expect(table).toHaveAttribute('aria-rowcount', String(before.length - 1));
  const other = await context.newPage();
  await other.goto('/?window=quick');
  const changedId = await other.evaluate(() => {
    const library = JSON.parse(localStorage.getItem('promptbox.library.v1')!);
    library.prompts[0].description = '삭제 후 다른 창에서 바꾼 설명';
    localStorage.setItem('promptbox.library.v1', JSON.stringify(library));
    return library.prompts[0].id;
  });
  await page.bringToFront();
  await page.getByRole('button', { name: '삭제 되돌리기', exact: true }).click();
  await expect(table).toHaveAttribute('aria-rowcount', String(before.length + 1));
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts);
  expect(after).toHaveLength(before.length);
  expect(after.find((p: { id: string }) => p.id === changedId).description).toBe('삭제 후 다른 창에서 바꾼 설명');
  await other.close();
});
