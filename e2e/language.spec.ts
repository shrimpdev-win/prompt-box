import { test, expect } from '@playwright/test';

test('language changes persist and synchronize all windows without changing prompt data', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('grid')).toBeVisible();
  const quick = await context.newPage();
  const dock = await context.newPage();
  await quick.goto('/?window=quick');
  await dock.goto('/?window=dock');
  await expect(dock.getByRole('textbox', { name: '도킹 검색', exact: true })).toBeVisible();
  const content = await page.evaluate(() => {
    const library = JSON.parse(localStorage.getItem('promptbox.library.v1')!);
    return { prompts: library.prompts, categories: library.categories };
  });
  await page.bringToFront();
  await page.keyboard.press('Control+,');
  for (const [locale, title, label, htmlLang, file, quickTitle, dockTitle] of [
    ['en', 'Settings', 'Language', 'en', 'File', 'PromptBox Quick Access', 'PromptBox Dock'],
    ['zh', '设置', '语言', 'zh-CN', '文件', 'PromptBox 快速调用', 'PromptBox 停靠面板'],
    ['ja', '設定', '言語', 'ja', 'ファイル', 'PromptBox クイックアクセス', 'PromptBox ドック'],
    ['ko', '설정', '언어', 'ko', '파일', '프롬프트박스 빠른 호출', '프롬프트박스 도킹 패널'],
  ]) {
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox').first().selectOption(locale);
    await expect(page.getByRole('dialog', { name: title, exact: true })).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: label, exact: true })).toHaveValue(locale);
    await expect(page.getByRole('menubar').getByRole('menuitem', { name: file, exact: true })).toBeVisible();
    for (const window of [page, quick, dock]) await expect(window.locator('html')).toHaveAttribute('lang', htmlLang);
    await expect(quick.getByRole('main', { name: quickTitle, exact: true })).toBeVisible();
    await expect(dock.getByRole('main', { name: dockTitle, exact: true })).toBeVisible();
    if (locale === 'en') await page.screenshot({ path: 'qa-artifacts/settings-en.png' });
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).settings.language)).toBe(locale);
  }
  await page.getByRole('combobox', { name: '언어', exact: true }).selectOption('ja');
  await expect(page.getByRole('dialog', { name: '設定', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('grid')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('combobox', { name: '言語', exact: true })).toHaveValue('ja');
  await page.getByRole('combobox', { name: '言語', exact: true }).selectOption('system');
  await expect(page.getByRole('dialog', { name: '설정', exact: true })).toBeVisible();
  expect(await page.evaluate(() => {
    const library = JSON.parse(localStorage.getItem('promptbox.library.v1')!);
    return { prompts: library.prompts, categories: library.categories };
  })).toEqual(content);
  await quick.close();
  await dock.close();
});

test('unsupported system languages fall back to English', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'fr-FR' });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:1432/');
  await expect(page.getByRole('grid')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('system');
  await context.close();
});
