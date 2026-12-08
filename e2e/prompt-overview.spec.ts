import { expect, test } from '@playwright/test';
import seed from '../src/lib/seed-data.json' with { type: 'json' };

for (const [theme, width, height] of [['light', 760, 520], ['dark', 1280, 800]] as const) {
  test(`${theme} ${width}x${height}: fill-first pane with overview guide and preserved values`, async ({ page }, info) => {
    page.on('pageerror', error => { throw error; });
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const prompt = seed.prompts.find(item => item.id === 'pb3-dev-01')!;
    await page.getByRole('searchbox').fill(prompt.title);
    await page.getByRole('row', { name: prompt.title, exact: true }).click();
    const pane = page.getByRole('article');
    await expect(pane.getByRole('tab', { name: '채우기', exact: true })).toHaveAttribute('aria-selected', 'true');
    const input = pane.getByRole('textbox', { name: '프로젝트 맥락', exact: true });
    await expect(input).toBeVisible();
    await expect(pane.getByRole('button', { name: '채워서 복사', exact: true })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator('.pb-app').evaluate(element => ({
      shifted: element.scrollLeft !== 0, overflow: element.scrollWidth > element.clientWidth,
    }))).toEqual({ shifted: false, overflow: false });
    await expect(page.getByRole('button', { name: '대량 정리', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('searchbox')).toBeInViewport({ ratio: 1 });

    await input.fill('예약 서비스의 구조를 설계합니다.');
    await pane.getByRole('tab', { name: '안내', exact: true }).click();
    await expect(pane.getByRole('tab', { name: '안내', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(pane.getByText(prompt.description, { exact: true })).toBeVisible();
    await expect(pane.getByText(prompt.usageNote, { exact: true })).toBeVisible();
    await expect(pane.getByRole('heading', { name: '프롬프트 내용' })).toBeVisible();
    await pane.locator('.pb-catalog-guide summary').click();
    await expect(pane.getByRole('heading', { name: '만들 산출물' })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`overview-${theme}-${width}.png`) });

    await pane.getByRole('tab', { name: '템플릿', exact: true }).click();
    await expect(pane.getByRole('document')).toContainText('역할과 목표');
    await pane.getByRole('tab', { name: '채우기', exact: true }).click();
    await expect(input).toHaveValue('예약 서비스의 구조를 설계합니다.');
  });
}

const draftPrompt = 'A 세션 입력';
const otherPrompt = 'B 다른 프롬프트';
const sessionLibrary = {
  ...seed,
  prompts: [draftPrompt, otherPrompt].map((title, index) => ({
    ...seed.prompts[0], id: `fill-session-${index}`, title, template: '{{주제}}\n{{메모}}',
    variables: [
      { name: '주제', kind: 'text', options: [], defaultValue: '', description: '' },
      { name: '메모', kind: 'multiline', options: [], defaultValue: '', description: '' },
    ],
  })),
};

test.describe('resuming variable input', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((library) => localStorage.setItem('promptbox.library.v1', JSON.stringify(library)), sessionLibrary);
    await page.goto('/');
  });

  for (const navigation of ['pointer', 'keyboard'] as const) {
    test(`keeps Fill tab and restores the last focused field on ${navigation} return`, async ({ page }) => {
      const first = page.getByRole('row', { name: draftPrompt, exact: true });
      const second = page.getByRole('row', { name: otherPrompt, exact: true });
      const pane = page.getByRole('article');
      const fill = pane.getByRole('tab', { name: '채우기', exact: true });
      const subject = pane.getByRole('textbox', { name: '주제', exact: true });
      const notes = pane.getByRole('textbox', { name: '메모', exact: true });

      await first.click();
      await expect(fill).toHaveAttribute('aria-selected', 'true');
      await subject.fill('작성 중인 주제');
      await subject.press('Tab');
      await expect(pane.getByRole('button', { name: '메모 클립보드에서 붙여넣기' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(notes).toBeFocused();

      if (navigation === 'pointer') {
        await second.click();
      } else {
        await page.keyboard.press('Control+f');
        await page.keyboard.press('ArrowDown');
        await expect(first).toBeFocused();
        await page.keyboard.press('ArrowDown');
      }
      await expect(second).toBeFocused();
      await expect(fill).toHaveAttribute('aria-selected', 'true');

      if (navigation === 'pointer') await first.click();
      else await page.keyboard.press('ArrowUp');
      await expect(fill).toHaveAttribute('aria-selected', 'true');
      await expect(subject).toHaveValue('작성 중인 주제');
      await fill.press('Tab');
      await expect(notes).toBeFocused();
    });
  }

  test('keeps search focus and starts a fresh window session on Fill with remembered values', async ({ page }) => {
    const pane = page.getByRole('article');
    const search = page.getByRole('searchbox');
    const fill = pane.getByRole('tab', { name: '채우기', exact: true });
    const subject = pane.getByRole('textbox', { name: '주제', exact: true });
    await page.getByRole('row', { name: draftPrompt, exact: true }).click();
    await expect(fill).toHaveAttribute('aria-selected', 'true');
    await subject.fill('새 창에서도 남는 값');

    await search.fill(otherPrompt);
    await expect(pane.getByRole('heading', { name: otherPrompt })).toBeVisible();
    await search.fill(draftPrompt);
    await expect(fill).toHaveAttribute('aria-selected', 'true');
    await expect(search).toBeFocused();
    await fill.press('Tab');
    await expect(subject).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(pane.getByRole('document')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(pane.locator('.pb-pane__preview summary')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(pane.getByRole('tabpanel')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(fill).toBeFocused();

    await page.reload();
    await page.getByRole('row', { name: draftPrompt, exact: true }).click();
    await expect(fill).toHaveAttribute('aria-selected', 'true');
    await expect(subject).toHaveValue('새 창에서도 남는 값');
  });
});
