import { expect, test } from '@playwright/test';
import catalogs from '../src/lib/catalogs.json' with { type: 'json' };
import previous from '../catalog/previous-ko.json' with { type: 'json' };
import messages from '../src/lib/locales/messages.json' with { type: 'json' };

for (const [language, locale] of [['en', 'en-US'], ['ko', 'ko-KR'], ['zh', 'zh-CN'], ['ja', 'ja-JP']] as const) {
  test(`${language}: first-run examples, guides and copied variables use the system language`, async ({ browser }) => {
    const context = await browser.newContext({ locale, permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      const labels = messages as Record<string, string[]>;
      const ui = (key: string) => language === 'ko' ? key : labels[key][language === 'en' ? 0 : language === 'zh' ? 1 : 2];
      await page.goto('http://127.0.0.1:1432');
      const prompt = catalogs[language].library.prompts[0];
      await page.getByRole('row', { name: prompt.title, exact: true }).click();
      await page.getByRole('tab', { name: ui('안내'), exact: true }).click();
      const guide = page.locator('.pb-catalog-guide');
      await guide.locator('summary').click();
      await expect(guide).toContainText(catalogs[language].guide.entries[0].outputs[0]);
      if (language !== 'ko') expect(await page.locator('body').innerText()).not.toMatch(/[가-힣]/);
      await page.getByRole('tab', { name: ui('채우기'), exact: true }).click();
      for (const variable of prompt.variables) await page.getByRole('textbox', { name: variable.name, exact: true }).fill(`value: ${variable.name}`);
      await page.bringToFront();
      await page.getByRole('button', { name: ui('채워서 복사'), exact: true }).click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toContain(prompt.title);
      expect(copied).not.toContain('{{');
      for (const variable of prompt.variables) expect(copied).toContain(`value: ${variable.name}`);

      const before = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!));
      await page.keyboard.press('Control+,');
      const settings = page.getByRole('dialog', { name: ui('설정'), exact: true });
      await settings.getByRole('combobox', { name: ui('언어'), exact: true }).selectOption(language === 'en' ? 'ja' : 'en');
      await page.reload();
      await expect(page.getByRole('grid')).toBeVisible();
      const after = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!));
      expect(after.prompts).toEqual(before.prompts);
      expect(after.categories).toEqual(before.categories);
      expect(after.prompts).toHaveLength(40);
    } finally { await context.close(); }
  });
}

test('explicit sample changes preserve edited/personal items, deleted samples and usage through all languages', async ({ page }) => {
  const initial = structuredClone(previous);
  initial.prompts.pop();
  initial.prompts[0].title = '내가 수정한 예제';
  initial.prompts[1].useCount = 7;
  initial.prompts[1].favorite = false;
  initial.prompts.push({ ...structuredClone(initial.prompts[0]), id: 'personal', title: '직접 만든 프롬프트' });
  await page.addInitScript(data => {
    if (!localStorage.getItem('promptbox.library.v1')) localStorage.setItem('promptbox.library.v1', JSON.stringify(data));
  }, initial);
  await page.goto('/');
  await expect(page.getByRole('grid')).toBeVisible();
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: '설정', exact: true });
  for (const language of ['en', 'zh', 'ja', 'ko'] as const) {
    await settings.getByRole('combobox', { name: '기본 예제 언어', exact: true }).selectOption(language);
    await settings.getByRole('button', { name: '기본 예제 언어 변경', exact: true }).click();
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts[1].title)).toBe(catalogs[language].library.prompts[1].title);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!));
    expect(stored.prompts).toHaveLength(40);
    expect(stored.prompts[0]).toEqual(initial.prompts[0]);
    expect(stored.prompts[39]).toEqual(initial.prompts[39]);
    expect(stored.prompts[1]).toMatchObject({ useCount: 7, favorite: false });
    expect(stored.prompts.some((p: { id: string }) => p.id === 'pb3-image-04')).toBe(false);
    expect(stored.settings.language).toBe('system');
    await expect(settings.getByRole('button', { name: '기본 예제 언어 변경', exact: true })).toBeDisabled();
  }
  const backups = await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes('.before-sample-language-')));
  expect(backups).toHaveLength(4);
  await page.reload();
  await expect(page.getByRole('grid')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts.length)).toBe(40);
});
