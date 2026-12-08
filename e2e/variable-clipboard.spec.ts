import { test, expect, type Page } from '@playwright/test';
import seed from '../src/lib/seed-data.json' with { type: 'json' };

function readStoredPromptValues(page: Page, promptId: string) {
  return page.evaluate((id) => {
    const library = JSON.parse(localStorage.getItem('promptbox.library.v1') ?? '{}') as { inputGeneration?: string };
    const prefix = `promptbox.value-field.v2:${encodeURIComponent(library.inputGeneration ?? '')}:`;
    const out: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const [storedId, name] = JSON.parse(key.slice(prefix.length)) as [string, string];
      if (storedId === id) out[name] = JSON.parse(localStorage.getItem(key)!) as string;
    }
    return out;
  }, promptId);
}

test('Delayed clipboard reads preserve newer typing and stop when the selected prompt changes', async ({ page }) => {
  page.on('pageerror', (error) => { throw error; });
  const library = {
    ...seed,
    prompts: ['A 입력 보존', 'B 다른 프롬프트'].map((title, index) => ({
      ...seed.prompts[0], id: `clipboard-${index}`, title, template: '{{입력}}',
      variables: [{ name: '입력', kind: 'multiline', options: [], defaultValue: '', description: '' }],
    })),
  };
  await page.addInitScript((data) => {
    localStorage.setItem('promptbox.library.v1', JSON.stringify(data));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: () => new Promise<string>((resolve) => {
          (window as unknown as { resolveClipboard(value: string): void }).resolveClipboard = resolve;
        }),
        writeText: async () => {},
      },
    });
  }, library);
  await page.goto('/');
  await page.getByRole('row', { name: 'A 입력 보존', exact: true }).click();
  const field = page.getByRole('textbox', { name: '입력', exact: true });
  const paste = page.getByRole('button', { name: '입력 클립보드에서 붙여넣기' });
  await paste.click();
  await field.fill('직접 입력한 최신 값');
  await page.evaluate(() => (window as unknown as { resolveClipboard(value: string): void }).resolveClipboard('늦은 클립보드'));
  await expect(field).toHaveValue('직접 입력한 최신 값');

  await paste.click();
  await page.getByRole('row', { name: 'B 다른 프롬프트', exact: true }).click();
  await page.evaluate(() => (window as unknown as { resolveClipboard(value: string): void }).resolveClipboard('전환 후 늦은 클립보드'));
  await expect(field).toHaveValue('');
  expect(await readStoredPromptValues(page, 'clipboard-0')).toEqual({ 입력: '직접 입력한 최신 값' });
});

test('Disabling remembered input keeps open windows usable and clears the value on reload', async ({ page, context }) => {
  const promptId = 'remember-input-test';
  const title = '입력 기억 테스트';
  const library = {
    ...seed,
    prompts: [{
      ...seed.prompts[0], id: promptId, title, template: '{{입력}} {{언어}}',
      variables: ['입력', '언어'].map((name) => ({ name, kind: 'text', options: [], defaultValue: '', description: '' })),
    }],
  };
  await page.addInitScript((data) => {
    if (!localStorage.getItem('promptbox.library.v1')) {
      localStorage.setItem('promptbox.library.v1', JSON.stringify(data));
    }
  }, library);
  await page.goto('/');
  const openInputs = async (tab: typeof page) => {
    await tab.getByRole('row', { name: title, exact: true }).click();
  };
  const field = (tab: typeof page, name: string) => tab.getByRole('textbox', { name, exact: true });
  await openInputs(page);
  await field(page, '입력').fill('이전에 기억한 입력');
  await field(page, '언어').fill('Rust');

  const other = await context.newPage();
  await other.goto('/');
  await openInputs(other);
  await expect(field(other, '입력')).toHaveValue('이전에 기억한 입력');

  await page.getByRole('row', { name: title, exact: true }).press('F2');
  const editor = page.getByRole('dialog', { name: '프롬프트 편집' });
  await editor.getByRole('checkbox', { name: '입력 마지막 입력 기억' }).uncheck();
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect.poll(() => readStoredPromptValues(page, promptId))
    .toEqual({ 언어: 'Rust' });

  await expect(field(other, '입력')).toHaveValue('이전에 기억한 입력');
  await field(other, '입력').fill('이 창의 새 입력');
  await field(other, '언어').fill('Go');
  await expect.poll(() => readStoredPromptValues(page, promptId))
    .toEqual({ 언어: 'Go' });

  await other.reload();
  await openInputs(other);
  await expect(field(other, '입력')).toHaveValue('');
  await expect(field(other, '언어')).toHaveValue('Go');
});
