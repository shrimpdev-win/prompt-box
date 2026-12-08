import { expect, test } from '@playwright/test';
import seed from '../src/lib/seed-data.json' with { type: 'json' };
import legacy from './fixtures/legacy-library.json' with { type: 'json' };
import v2 from './fixtures/catalog-v2-library.json' with { type: 'json' };

for (const [mode, width, height] of [
  ['main', 760, 520], ['main', 1280, 800], ['dock', 344, 400], ['quick', 660, 470],
] as const) {
  test(`${mode} ${width}x${height}: long input labels stay above controls and inside the panel`, async ({ page }, info) => {
    const prompt = structuredClone(seed.prompts.find(p => p.id === 'pb3-dev-01')!);
    const originalName = prompt.variables[0].name;
    const longName = '프로젝트 맥락과 이해관계자 요구사항 및 기술·일정·예산 제약';
    prompt.variables[0].name = longName;
    prompt.template = prompt.template.replace(`{{${originalName}}}`, `{{${longName}}}`);
    await page.addInitScript(data => localStorage.setItem('promptbox.library.v1', JSON.stringify(data)), { ...seed, prompts: [prompt] });
    await page.setViewportSize({ width, height });
    await page.goto(mode === 'main' ? '/' : `/?window=${mode}`);
    if (mode === 'dock') await page.getByRole('button', { name: prompt.title, exact: true }).click();
    const input = page.getByRole('textbox', { name: longName, exact: true });
    await expect(input).toBeVisible();
    await input.focus();
    const field = mode === 'quick' ? '.pb-quick__field' : '.pb-variable-form__field';
    const geometry = await input.evaluate((element, selector) => {
      const wrapper = element.closest(selector)!;
      const label = wrapper.querySelector('label')!;
      const control = element.getBoundingClientRect();
      const labelBox = label.getBoundingClientRect();
      const parent = wrapper.getBoundingClientRect();
      return {
        overlap: labelBox.bottom > control.top,
        clipped: label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight,
        within: labelBox.left >= parent.left && labelBox.right <= parent.right + 1 && control.right <= parent.right + 1,
      };
    }, field);
    expect(geometry).toEqual({ overlap: false, clipped: false, within: true });
    const label = page.locator(`${field} label`).first();
    await expect(label).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const copy = mode === 'main' ? /^채워서 복사$/ : mode === 'dock' ? /^복사$/ : /^(복사만|빈 값 그대로 복사)/;
    await expect(page.getByRole('button', { name: copy })).toBeInViewport();
    await page.screenshot({ path: info.outputPath(`catalog-form-${mode}-${width}.png`) });
  });
}

test('five essentials connect planning, implementation and release, with usable copy output', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('searchbox').fill('개발 00');
  await page.getByRole('row', { name: '개발 00 · 요구사항·구현 계획', exact: true }).click();
  await expect(page.getByRole('tab', { name: '채우기', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '안내', exact: true }).click();
  await expect(page.getByRole('tab', { name: '안내', exact: true })).toHaveAttribute('aria-selected', 'true');
  const guide = page.locator('.pb-catalog-guide');
  await guide.locator('summary').click();
  await expect(page.getByRole('heading', { name: '만들 산출물' })).toBeVisible();
  await expect(guide).toContainText('PRD');
  await expect(page.getByRole('combobox', { name: '단계 바로 가기' }).getByRole('option')).toHaveCount(5);
  await page.getByRole('combobox', { name: '단계 바로 가기' }).selectOption('pb3-dev-01');
  await expect(page.getByRole('heading', { name: '개발 01 · 설계·기능 구현', exact: true })).toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await guide.locator('summary').click();
  await page.getByRole('button', { name: '다음 단계', exact: true }).click();
  await expect(page.getByRole('heading', { name: '개발 02 · 버그 재현·원인 수정', exact: true })).toBeVisible();
  await guide.locator('summary').click();
  await page.getByRole('button', { name: '이전 단계', exact: true }).click();
  await page.getByRole('tab', { name: '채우기', exact: true }).click();
  await page.getByRole('textbox', { name: '프로젝트 맥락', exact: true }).fill('팀 3명이 만드는 예약 관리 서비스');
  await page.getByRole('textbox', { name: '선행 자료', exact: true }).fill('PRD v1: 예약 생성·취소, 관리자 조회. 운영 인수 포함.');
  await page.getByRole('textbox', { name: '이번 작업 범위', exact: true }).fill('예약 생성 기능의 설계와 구현');
  await page.getByRole('button', { name: '채워서 복사', exact: true }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('팀 3명이 만드는 예약 관리 서비스');
  expect(copied).toContain('설계·기능 구현');
  expect(copied).toContain('완료 기준');
  expect(copied).not.toContain('{{');
  await page.getByRole('tab', { name: '안내', exact: true }).click();
  await guide.locator('summary').click();
  await page.getByRole('combobox', { name: '단계 바로 가기' }).selectOption('pb3-dev-04');
  await guide.locator('summary').click();
  await expect(guide).toContainText('Runbook');
});

for (const [revision, source, editedId] of [['v1', legacy, 'p-blog-outline'], ['v2', v2, 'pb2-dev-01']] as const) {
  test(`${revision} libraries upgrade with a backup and preserve personal edits across restarts`, async ({ page }) => {
    const personal = { ...source.prompts[0], id: 'my-prompt', title: '내가 만든 프롬프트', template: '개인 작업', variables: [] };
    const edited = { ...source.prompts[0], id: editedId, title: '내가 고친 기본 문구', template: '직접 수정한 내용', variables: [] };
    await page.addInitScript(data => {
      if (!localStorage.getItem('promptbox.library.v1')) localStorage.setItem('promptbox.library.v1', JSON.stringify(data));
    }, { ...source, prompts: [...source.prompts, personal, edited] });
    await page.goto('/');
    await expect(page.getByRole('grid')).toBeVisible();
    const first = await page.evaluate(() => ({
      library: JSON.parse(localStorage.getItem('promptbox.library.v1')!),
      backups: Object.keys(localStorage).filter(key => key.includes('.before-catalog-v3-')),
    }));
    expect(first.library.catalogRevision).toBe(3);
    expect(first.library.prompts).toHaveLength(seed.prompts.length + 2);
    expect(first.library.prompts.find((p: { id: string }) => p.id === 'my-prompt')).toMatchObject(personal);
    expect(first.library.prompts.find((p: { id: string }) => p.id === edited.id)).toMatchObject(edited);
    expect(first.library.prompts.some((p: { id: string }) => p.id === source.prompts[0].id)).toBe(false);
    expect(first.backups).toHaveLength(1);
    await page.reload();
    await expect(page.getByRole('grid')).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('promptbox.library.v1')!).prompts.length)).toBe(seed.prompts.length + 2);
  });
}

test('guide handles removed steps and fits the minimum window', async ({ page }) => {
  await page.addInitScript(data => localStorage.setItem('promptbox.library.v1', JSON.stringify(data)), {
    ...seed, prompts: seed.prompts.filter(p => p.id !== 'pb3-dev-01'),
  });
  await page.setViewportSize({ width: 760, height: 520 });
  await page.goto('/');
  await page.getByRole('searchbox').fill('개발 00');
  await page.getByRole('row', { name: '개발 00 · 요구사항·구현 계획', exact: true }).click();
  await expect(page.getByRole('tab', { name: '채우기', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: '채워서 복사', exact: true })).toBeInViewport();
  await page.getByRole('tab', { name: '안내', exact: true }).click();
  const guide = page.locator('.pb-catalog-guide');
  await guide.locator('summary').click();
  await expect(page.getByRole('button', { name: '이전 단계', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '다음 단계', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('combobox', { name: '단계 바로 가기' }).selectOption('pb3-dev-04');
  await guide.locator('summary').click();
  await expect(page.getByRole('button', { name: '다음 단계', exact: true })).toBeDisabled();
});
