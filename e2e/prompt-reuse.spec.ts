import { expect, test } from '@playwright/test';

test('Quick ranks the Korean review template first and copies the text shown in its preview', async ({ page }) => {
  await page.goto('/?window=quick');
  const search = page.getByRole('combobox', { name: '프롬프트 찾기' });
  await search.fill('코드 리뷰');
  await expect(page.getByRole('listbox').getByRole('option', { selected: true })).toContainText('코드 리뷰·테스트');
  await search.fill('회의록');
  const missing = page.getByRole('button', { name: '비어 있는 변수: 원자료', exact: true });
  await missing.click();
  await expect(page.getByRole('textbox', { name: '원자료', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: '빈 값 그대로 복사', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '원자료', exact: true }).fill('금요일 릴리스 점검 회의');
  await page.getByRole('textbox', { name: '독자와 사용 목적', exact: true }).fill('개발팀 공유용');
  await page.getByRole('textbox', { name: '범위와 출력 기준', exact: true }).fill('결정 사항과 담당자 중심');
  const preview = page.getByRole('document', { name: '완성본 미리보기' });
  const expected = await preview.textContent();
  expect(expected).toBeTruthy();
  expect(expected).toContain('금요일 릴리스 점검 회의');
  expect(expected).not.toContain('{{원자료}}');
  await search.focus();
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'))).toBe(expected);
});
