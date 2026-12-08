import { expect, test } from '@playwright/test';

for (const [width, height] of [[760, 520], [1280, 800]]) {
  test(`${width}x${height}: settings and editor keep their close controls visible`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.getByRole('grid')).toBeVisible();
    await page.keyboard.press('Control+,');
    const settings = page.getByRole('dialog', { name: '설정', exact: true });
    const closeSettings = settings.getByRole('button', { name: '설정 — 닫기', exact: true });
    await expect(closeSettings).toBeInViewport({ ratio: 1 });
    await settings.locator('.pb-dialog__body').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(closeSettings).toBeInViewport({ ratio: 1 });
    await expect(settings.getByRole('button', { name: '닫기', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`settings-close-${width}.png`) });
    await closeSettings.click();
    await expect(settings).toHaveCount(0);

    await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '새 프롬프트', exact: true });
    const closeEditor = editor.getByRole('button', { name: '새 프롬프트 — 닫기', exact: true });
    await expect(closeEditor).toBeInViewport({ ratio: 1 });
    await closeEditor.click();
    await expect(editor).toHaveCount(0);

    await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
    await editor.getByRole('textbox', { name: '제목', exact: true }).fill('닫기 확인용 초안');
    await editor.locator('.pb-dialog__body').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(closeEditor).toBeInViewport({ ratio: 1 });
    await expect(editor.getByRole('button', { name: '취소', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`editor-close-${width}.png`) });
    await closeEditor.click();
    const confirm = page.getByRole('dialog', { name: '저장하지 않고 닫을까요?', exact: true });
    await expect(confirm).toBeVisible();
    // The confirmation's own close control cancels discarding the draft.
    await confirm.getByRole('button', { name: '저장하지 않고 닫을까요? — 닫기', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(editor.getByRole('textbox', { name: '제목', exact: true })).toHaveValue('닫기 확인용 초안');
    await closeEditor.click();
    await confirm.getByRole('button', { name: '닫기', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.getByRole('grid')).toBeVisible();
  });
}
