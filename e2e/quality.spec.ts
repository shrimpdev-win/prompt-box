import { test, expect, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import seed from '../src/lib/seed-data.json' with { type: 'json' };

async function accessibility(page: Page, info: TestInfo, name: string) {
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(name, { body: JSON.stringify(result.violations, null, 2), contentType: 'application/json' });
  expect.soft(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => { throw error; });
});

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: library and quick window accessibility`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    await expect(page.getByRole('grid')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`library-${theme}.png`) });
    await accessibility(page, info, 'library-accessibility');
    await page.setViewportSize({ width: 660, height: 470 });
    await page.goto('/?window=quick');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`quick-${theme}.png`) });
    await accessibility(page, info, 'quick-accessibility');
  });
}

test('minimum window keeps prompt names and primary actions usable', async ({ page }, info) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await page.goto('/');
  const name = page.locator('.pb-table__cell--name').nth(1);
  await expect(name).toBeVisible();
  await page.screenshot({ path: info.outputPath('minimum-window.png') });
  expect((await name.boundingBox())!.width).toBeGreaterThanOrEqual(100);
  await expect(page.locator('.pb-table__header.pb-table__cell--last')).toBeHidden();
  await expect(page.locator('.pb-table__header.pb-table__cell--category')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole('button', { name: '채워서 복사', exact: true })).toBeInViewport();
});

for (const scale of [1, 1.5, 2]) {
  test(`title bar stays between menus and native caption space at ${scale * 100}% DPI`, async ({ browser, baseURL }, info) => {
    const context = await browser.newContext({ baseURL, deviceScaleFactor: scale, viewport: { width: 640, height: 520 } });
    try {
      const page = await context.newPage();
      page.on('pageerror', (error) => { throw error; });
      const categoryName = '긴 제목 카테고리 '.repeat(3).trim();
      await page.addInitScript((data) => localStorage.setItem('promptbox.library.v1', JSON.stringify(data)), {
        ...seed, categories: seed.categories.map((category, index) => index === 0 ? { ...category, name: categoryName } : category),
      });
      await page.goto('/');
      await expect(page.getByRole('grid')).toBeVisible();
      // Browser previews omit Tauri's three 46px caption buttons; reserve their actual layout width.
      await page.addStyleTag({ content: '.pb-titlebar__end { min-width: 138px; }' });
      const title = page.locator('.pb-titlebar__title');
      for (const longTitle of [false, true]) {
        if (longTitle) await page.getByRole('treeitem', { name: new RegExp(categoryName) }).click();
        for (const width of [640, 760, 1280]) {
          await page.setViewportSize({ width, height: 520 });
          const [menuBox, titleBox, captionBox] = await Promise.all([
            page.locator('.pb-titlebar__menubar').boundingBox(), title.boundingBox(), page.locator('.pb-titlebar__end').boundingBox(),
          ]);
          expect(titleBox!.width).toBeGreaterThan(0);
          expect(titleBox!.x).toBeGreaterThanOrEqual(menuBox!.x + menuBox!.width);
          expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(captionBox!.x);
          expect(captionBox!.x + captionBox!.width).toBeLessThanOrEqual(width);
          if (longTitle && width === 640) {
            expect(await title.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
            await expect(title).toHaveAttribute('title', `프롬프트박스 — ${categoryName}`);
          }
        }
      }
      await page.setViewportSize({ width: 640, height: 520 });
      await page.locator('.pb-titlebar').screenshot({ path: info.outputPath(`titlebar-${scale}.png`) });
    } finally {
      await context.close();
    }
  });
}

test('quick scope keeps native select keyboard controls', async ({ page }) => {
  await page.setViewportSize({ width: 660, height: 470 });
  await page.goto('/?window=quick');
  const scope = page.getByRole('combobox', { name: '범위', exact: true });
  await expect(scope.locator('option')).toHaveCount(seed.categories.length + 1);
  await scope.focus();
  await scope.press('ArrowDown');
  await expect(scope).toHaveValue(seed.categories[0].id);
});

test('20,000 prompts: bounded DOM, full keyboard navigation and search', async ({ page }, info) => {
  const library = { ...seed, prompts: Array.from({ length: 20_000 }, (_, i) => ({
    id: `stress-${i}`, title: `테스트 ${i.toString().padStart(5, '0')}`, categoryId: seed.categories[0].id,
    template: '내용 {{주제}}',
  })) };
  await page.addInitScript((data) => localStorage.setItem('promptbox.library.v1', JSON.stringify(data)), library);
  const started = Date.now();
  await page.goto('/');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '20001');
  const startupMs = Date.now() - started;
  expect.soft(await page.locator('.pb-table__row').count()).toBeLessThan(100);
  const first = page.getByRole('row', { name: '테스트 00000', exact: true });
  await first.focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('row', { name: '테스트 19999', exact: true })).toBeFocused();
  await page.keyboard.press('Control+f');
  const startSearch = Date.now();
  await page.getByRole('searchbox').fill('테스트 12345');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '2');
  const searchMs = Date.now() - startSearch;
  await info.attach('timings', { body: JSON.stringify({ startupMs, searchMs }), contentType: 'application/json' });
  expect(startupMs).toBeLessThan(5000);
  expect(searchMs).toBeLessThan(1000);
  await page.setViewportSize({ width: 660, height: 470 });
  await page.goto('/?window=quick');
  await expect(page.getByRole('listbox').getByRole('option').first()).toBeVisible();
  expect(await page.locator('.pb-quick__row').count()).toBeLessThan(100);
  await page.locator('.pb-quick__list').evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(page.getByRole('option').filter({ hasText: '테스트 19999' })).toBeInViewport();
  await page.getByRole('option').filter({ hasText: '테스트 19999' }).click();
  await expect(page.getByRole('combobox', { name: '프롬프트 찾기' })).toHaveAttribute('aria-activedescendant', /option-19999$/);
});

test('create, fill, copy, edit, duplicate, delete and persist', async ({ page }, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '새 프롬프트', exact: true });
  await dialog.getByRole('textbox', { name: '제목', exact: true }).fill('품질검증 프롬프트');
  await dialog.getByRole('textbox', { name: '템플릿', exact: true }).fill('안녕하세요 {{이름}}! \\{{그대로}}');
  await accessibility(page, info, 'editor-accessibility');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('textbox', { name: '이름', exact: true }).fill('테스터');
  await page.getByRole('button', { name: '채워서 복사', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('안녕하세요 테스터! {{그대로}}');
  await page.reload();
  await page.getByRole('searchbox').fill('품질검증 프롬프트');
  await expect(page.getByRole('textbox', { name: '이름', exact: true })).toHaveValue('테스터');
  const row = page.getByRole('row', { name: '품질검증 프롬프트', exact: true });
  await row.focus();
  await row.press('F2');
  await page.getByRole('dialog').getByRole('textbox', { name: '제목', exact: true }).fill('수정된 품질검증');
  await page.getByRole('dialog').getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('row', { name: '수정된 품질검증', exact: true })).toBeVisible();
  await page.keyboard.press('Control+d');
  const copy = page.getByRole('row', { name: '수정된 품질검증 (사본)', exact: true });
  await expect(copy).toBeVisible();
  await copy.focus();
  await copy.press('Delete');
  await accessibility(page, info, 'delete-accessibility');
  await page.getByRole('dialog').getByRole('button', { name: '삭제', exact: true }).click();
  await expect(copy).toHaveCount(0);
  await page.reload();
  await page.getByRole('searchbox').fill('수정된 품질검증');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '2');
});

test('settings, cross-window updates, backup export and import', async ({ page, context }, info) => {
  await page.goto('/');
  const quick = await context.newPage();
  await quick.goto('/?window=quick');
  await page.bringToFront();
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: '설정', exact: true });
  await accessibility(page, info, 'settings-accessibility');
  await settings.getByRole('combobox', { name: '테마', exact: true }).selectOption('dark');
  await expect(quick.locator('html')).toHaveAttribute('data-theme', 'dark');
  const downloadWait = page.waitForEvent('download');
  await settings.getByRole('button', { name: '내보내기', exact: true }).click();
  const download = await downloadWait;
  const backupPath = info.outputPath('backup.json');
  await download.saveAs(backupPath);
  const pick = page.waitForEvent('filechooser');
  await settings.getByRole('button', { name: '가져오기 (합치기)', exact: true }).click();
  await (await pick).setFiles(backupPath);
  await expect(page.getByText('가져왔어요', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', String(seed.prompts.length + 1));
  await page.getByRole('treeitem', { name: '카테고리 추가', exact: true }).click();
  const category = page.getByRole('dialog', { name: '새 카테고리', exact: true });
  await category.getByRole('textbox', { name: '이름', exact: true }).fill('검증 카테고리');
  await accessibility(page, info, 'category-accessibility');
  await category.getByRole('button', { name: '만들기', exact: true }).click();
  await expect(quick.getByRole('combobox', { name: '범위', exact: true }).locator('option')).toHaveCount(10);
});

test('failed storage write keeps editor open and preserves persisted data', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('grid')).toBeVisible();
  const before = await page.evaluate(() => localStorage.getItem('promptbox.library.v1'));
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'promptbox.library.v1') throw new DOMException('저장 공간 부족', 'QuotaExceededError');
      original.call(this, key, value);
    };
  });
  await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox', { name: '제목', exact: true }).fill('실패해도 입력 보존');
  await editor.getByRole('textbox', { name: '템플릿', exact: true }).fill('보존할 본문');
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor.getByRole('textbox', { name: '제목', exact: true })).toHaveValue('실패해도 입력 보존');
  await expect(page.getByText('프롬프트를 저장하지 못했어요', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('promptbox.library.v1'))).toBe(before);
});

test('Unicode character limits allow 200 emoji and reject 201 characters', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const editor = page.getByRole('dialog');
  const title = editor.getByRole('textbox', { name: '제목', exact: true });
  await editor.getByRole('textbox', { name: '템플릿', exact: true }).fill('내용');
  await title.fill('😀'.repeat(200));
  await expect(title).toHaveValue('😀'.repeat(200));
  await expect(editor.getByRole('button', { name: '저장', exact: true })).toBeEnabled();
  await title.fill('a'.repeat(201));
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(editor.getByText('제목은 200자까지 쓸 수 있어요.')).toBeVisible();
  await expect(title).toBeFocused();
});
