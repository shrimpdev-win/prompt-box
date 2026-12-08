import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('the recovery notice remains accessible and does not hide primary controls', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('promptbox.library.v1', '{broken'));
  await page.goto('/');
  const notice = page.getByRole('region', { name: '라이브러리 상태' });
  await expect(notice).toBeVisible();
  await expect(page.getByRole('button', { name: '새 프롬프트', exact: true })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await notice.getByRole('button', { name: '알림 닫기' }).click();
  await expect(notice).toBeHidden();
});
