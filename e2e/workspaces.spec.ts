import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import seed from '../src/lib/seed-data.json' with { type: 'json' };

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
});

async function expectGridSelection(page: Page, count: number) {
  const actions = page.getByLabel('대량 정리', { exact: true }).getByRole('status');
  const footer = page.getByLabel('상태 표시줄', { exact: true }).getByRole('status');
  await expect(actions).toBeVisible();
  await expect(footer).toBeVisible();
  await expect(actions).toHaveText(new RegExp(`선택 ${count}개$`));
  await expect(footer).toHaveText(await actions.innerText());
}

for (const change of ['delete', 'edit'] as const)
  test(`Editor preserves a draft after another window ${change}s the original`, async ({ page, context }) => {
    await page.goto('/');
    const first = page.getByRole('row', { selected: true });
    const title = await first.getAttribute('aria-label');
    await first.press('F2');
    const editor = page.getByRole('dialog', { name: '프롬프트 편집', exact: true });
    await editor.getByRole('textbox', { name: '제목', exact: true }).fill('보존된 편집 초안');
    const other = await context.newPage();
    await other.goto('/?window=quick');
    const id = await other.evaluate(
      ({ title, change }) => {
        const library = JSON.parse(localStorage.getItem('promptbox.library.v1')!);
        const prompt = library.prompts.find((p: { title: string }) => p.title === title);
        if (change === 'delete') library.prompts = library.prompts.filter((p: { id: string }) => p.id !== prompt.id);
        else prompt.template = '다른 창에서 수정한 원본';
        localStorage.setItem('promptbox.library.v1', JSON.stringify(library));
        return prompt.id;
      },
      { title, change },
    );
    await expect(editor.getByRole('button', { name: '사본으로 저장' })).toBeVisible();
    await expect(editor.getByRole('textbox', { name: '제목', exact: true })).toHaveValue('보존된 편집 초안');
    await editor.getByRole('button', { name: '사본으로 저장' }).click();
    await expect(editor).toBeHidden();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts);
    expect(saved.find((p: { title: string }) => p.title === '보존된 편집 초안').id).not.toBe(id);
    if (change === 'delete') expect(saved.some((p: { id: string }) => p.id === id)).toBe(false);
    else expect(saved.find((p: { id: string }) => p.id === id).template).toBe('다른 창에서 수정한 원본');
    await other.close();
  });

test('Grid commands cannot act on the hidden list selection, and selection survives usage updates', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page.locator('.pb-table__row').first()).toBeVisible();
  const listTitle = await page.getByRole('row', { selected: true }).getAttribute('aria-label');
  expect(listTitle).toBeTruthy();
  const before = await page.evaluate(() => localStorage.getItem('promptbox.library.v1'));
  await page.getByRole('button', { name: '대량 정리', exact: true }).click();
  const table = page.getByRole('table', { name: '프롬프트 대량 정리' });
  const gridRow = table.getByRole('rowgroup').getByRole('row')
    .filter({ hasNot: page.getByTitle(listTitle!, { exact: true }) }).first();
  const gridTitle = await gridRow.getByRole('button').getAttribute('title');
  expect(gridTitle).toBeTruthy();
  const row = table.getByRole('checkbox', { name: `${gridTitle} 선택`, exact: true });
  await row.click();
  await expect(table.getByRole('checkbox').first()).toHaveJSProperty('indeterminate', true);
  for (const key of ['Control+d', 'Control+b', 'Control+e', 'Control+Enter']) await row.press(key);
  expect(await page.evaluate(() => localStorage.getItem('promptbox.library.v1'))).toBe(before);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await row.press('F2');
  const editor = page.getByRole('dialog', { name: '프롬프트 편집' });
  await expect(editor.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(gridTitle!);
  await editor.getByRole('button', { name: '취소', exact: true }).click();
  await expect(editor).toBeHidden();
  const other = await context.newPage();
  await other.goto('/?window=quick');
  const updatedCount = await other.evaluate((title) => {
    const library = JSON.parse(localStorage.getItem('promptbox.library.v1')!);
    const prompt = library.prompts.find((entry: { title: string }) => entry.title === title);
    prompt.useCount += 1;
    localStorage.setItem('promptbox.library.v1', JSON.stringify(library));
    return prompt.useCount as number;
  }, gridTitle);
  const updatedRow = table.getByRole('row').filter({ has: page.getByTitle(gridTitle!, { exact: true }) });
  await expect(updatedRow.getByRole('cell').nth(5)).toHaveText(String(updatedCount));
  await expectGridSelection(page, 1);
  await expect(row).toBeChecked();
  await row.press('Delete');
  await expect(page.getByRole('dialog', { name: '1개 프롬프트를 삭제할까요?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '취소', exact: true }).click();
  await other.close();
});

test('20,000 items: Grid and Dock keyboard navigation, filtering and invalid preference recovery', async ({ page }) => {
  const library = {
    ...seed,
    prompts: Array.from({ length: 20_000 }, (_, i) => ({
      id: `workspace-${i}`,
      title: `검증 ${i.toString().padStart(5, '0')}`,
      categoryId: seed.categories[0].id,
      template: '내용',
      tags: ['한글'],
    })),
  };
  await page.addInitScript((data) => {
    localStorage.setItem('promptbox.library.v1', JSON.stringify(data));
    localStorage.setItem('promptbox.dock.v1', 'null');
  }, library);
  await page.goto('/');
  await page.getByRole('button', { name: '대량 정리', exact: true }).click();
  const table = page.getByRole('table', { name: '프롬프트 대량 정리' });
  await table.getByRole('checkbox', { name: '검증 00000 선택', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(table.getByRole('checkbox', { name: '검증 19999 선택', exact: true })).toBeFocused();
  expect(await table.getByRole('row').count()).toBeLessThan(100);
  await page.getByRole('button', { name: /필터 펼치기/ }).click();
  await page.getByRole('textbox', { name: '태그 모두 포함' }).fill('한글'.normalize('NFD'));
  await expect(table).toHaveAttribute('aria-rowcount', '20001');
  await page.setViewportSize({ width: 360, height: 520 });
  await page.goto('/?window=dock');
  await expect(page.getByRole('button', { name: '검증 00000', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '도킹 검색' }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-dock-index="0"]')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByRole('button', { name: '검증 19999', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: '검증 19999', exact: true })).toBeInViewport();
  expect(await page.locator('.pb-dock__row').count()).toBeLessThan(100);
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: '도킹 검색' }).fill('검증 12345');
  await expect(page.getByRole('heading', { name: '검증 12345', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const theme of ['light', 'dark'] as const)
  test(`${theme}: Grid and Editor fit the minimum window`, async ({ page }, info) => {
    await page.setViewportSize({ width: 760, height: 520 });
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/');
    await page.getByRole('button', { name: '대량 정리', exact: true }).click();
    await expect(page.getByRole('table', { name: '프롬프트 대량 정리' })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({ path: info.outputPath(`grid-${theme}.png`) });
    await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '새 프롬프트', exact: true });
    await dialog.getByRole('textbox', { name: '제목', exact: true }).fill('전용 편집 화면');
    await dialog.getByRole('textbox', { name: '템플릿', exact: true }).fill('검토할 내용 {{주제}}');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`editor-${theme}.png`) });
    await dialog.getByRole('button', { name: '저장', exact: true }).click();
    await page.reload();
    await expect(page.getByRole('grid')).toBeVisible();
  });

test('Grid filters, range selection, atomic tags, subset export and merge', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '대량 정리', exact: true }).click();
  await page.getByRole('button', { name: /필터 펼치기/ }).click();
  await page.getByRole('combobox', { name: '분류 필터' }).selectOption(seed.categories[0].id);
  const table = page.getByRole('table', { name: '프롬프트 대량 정리' });
  const boxes = table.getByRole('checkbox');
  await boxes.nth(1).click();
  await boxes.nth(3).click({ modifiers: ['Shift'] });
  await expectGridSelection(page, 3);
  await page.getByRole('textbox', { name: '일괄 변경할 태그' }).fill('batch-qa');
  await page.getByRole('button', { name: '태그 추가', exact: true }).click();
  await page.getByRole('textbox', { name: '태그 모두 포함' }).fill('batch-qa');
  await expect(table).toHaveAttribute('aria-rowcount', '4');
  await table.getByRole('checkbox', { name: '검색 결과 전체 선택' }).check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '선택 내보내기' }).click();
  const file = await download;
  const stream = await file.createReadStream();
  let json = '';
  for await (const chunk of stream!) json += chunk;
  expect(JSON.parse(json).prompts).toHaveLength(3);
  await page.getByRole('button', { name: '합치기', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '합치기', exact: true }).click();
  await expect(table).toHaveAttribute('aria-rowcount', '2');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.reload();
  await page.getByRole('searchbox').fill('batch-qa');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '2');
});

test('Editor completion, undo, preview, dirty guard and Ctrl+S', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '새 프롬프트', exact: true });
  await dialog.getByRole('textbox', { name: '제목', exact: true }).fill('자동완성 검증');
  const input = dialog.getByRole('textbox', { name: '템플릿', exact: true });
  await input.fill('Hello {{name}} ');
  await dialog.getByRole('textbox', { name: 'name 기본값', exact: true }).fill('world');
  await input.focus();
  await input.press('End');
  await input.pressSequentially('{{na');
  await expect(page.getByRole('listbox', { name: '변수 자동완성' })).toBeVisible();
  await input.press('Tab');
  await expect(input).toHaveValue('Hello {{name}} {{name}}');
  await input.press('Control+z');
  await expect(input).toHaveValue('Hello {{name}} {{na');
  await input.press('Control+Shift+z');
  await expect(input).toHaveValue('Hello {{name}} {{name}}');
  await dialog.getByRole('button', { name: '채운 결과 미리보기' }).click();
  await expect(dialog.locator('pre')).toHaveText('Hello world world');
  await dialog.getByRole('button', { name: '취소', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '저장하지 않고 닫을까요?' })).toBeVisible();
  await page.getByRole('button', { name: '계속 편집' }).click();
  await input.press('Control+s');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row', { name: '자동완성 검증', exact: true })).toBeVisible();
});

for (const scale of [1, 1.5, 2])
  test(`Dock at ${scale * 100}%: focus, copy, synchronization and accessibility`, async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 360, height: 800 },
      deviceScaleFactor: scale,
      permissions: ['clipboard-read', 'clipboard-write'],
      colorScheme: scale === 1.5 ? 'dark' : 'light',
    });
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:1432/?window=dock');
    await expect(page.getByRole('main', { name: '프롬프트박스 도킹 패널' })).toBeVisible();
    const first = page.locator('.pb-dock__prompt').first();
    await first.click();
    await page.getByRole('button', { name: '미리보기', exact: true }).click();
    await page.getByRole('button', { name: '복사', exact: true }).click();
    await page.getByRole('button', { name: '빈 값 그대로 복사', exact: true }).click();
    await expect
      .poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n')))
      .toBe(await page.getByLabel('도킹 완성본').textContent());
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const other = await context.newPage();
    await other.goto('http://127.0.0.1:1432/');
    await other.evaluate(() => {
      const lib = JSON.parse(localStorage.getItem('promptbox.library.v1')!);
      lib.prompts[0].title = '동기화 검증';
      localStorage.setItem('promptbox.library.v1', JSON.stringify(lib));
    });
    await expect(page.getByRole('button', { name: /동기화 검증/ })).toBeVisible();
    await context.close();
  });
