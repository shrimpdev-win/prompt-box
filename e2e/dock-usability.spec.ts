import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import seed from '../src/lib/seed-data.json' with { type: 'json' };

const prompt = {
  id: 'dock-usability',
  title: '도킹 작업',
  categoryId: seed.categories[0].id,
  template: '{{이름}}에게 {{내용}}을 {{말투}}로 전달해 줘.',
  favorite: false,
  variables: [
    { name: '이름', kind: 'text', options: [], defaultValue: '팀원', description: '' },
    { name: '내용', kind: 'multiline', options: [], defaultValue: '', description: '' },
    { name: '말투', kind: 'select', options: ['정중하게', '간단하게'], defaultValue: '정중하게', description: '' },
  ],
};

async function openDock(page: Page, prompts = [prompt]) {
  await page.addInitScript((data) => {
    if (!localStorage.getItem('promptbox.library.v1')) {
      localStorage.setItem('promptbox.library.v1', JSON.stringify(data));
    }
  }, { ...seed, prompts });
  await page.setViewportSize({ width: 344, height: 520 });
  await page.goto('/?window=dock');
  await expect(page.getByRole('heading', { name: prompts[0].title, exact: true })).toBeVisible();
}

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => { throw error; });
});

test('Dock can manage favorites, recover empty scopes and clear search without leaving the panel', async ({ page }) => {
  await openDock(page);
  const favorite = page.getByRole('button', { name: '즐겨찾기', exact: true });
  await expect(favorite).toHaveAttribute('aria-pressed', 'false');
  await favorite.click();
  await expect(favorite).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(favorite).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('tab', { name: '즐겨찾기', exact: true }).click();
  await favorite.click();
  await expect(page.getByText('즐겨찾기가 비어 있어요.')).toBeVisible();
  await expect(page.getByRole('region', { name: '선택한 프롬프트' })).toHaveCount(0);
  await page.getByRole('button', { name: '카테고리 보기', exact: true }).click();
  await expect(page.getByRole('heading', { name: prompt.title, exact: true })).toBeVisible();
  await expect(favorite).toHaveAttribute('aria-pressed', 'false');

  const search = page.getByRole('textbox', { name: '도킹 검색', exact: true });
  await search.fill('없는 검색 결과');
  await expect(page.getByText('검색 결과가 없어요.')).toBeVisible();
  await page.getByRole('button', { name: '검색 지우기', exact: true }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await search.fill('도킹');
  await page.getByRole('button', { name: '도킹 검색 지우기', exact: true }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');

  await page.getByRole('tab', { name: '최근', exact: true }).click();
  await expect(page.getByText('아직 사용한 프롬프트가 없어요.')).toBeVisible();
  await page.getByRole('button', { name: '카테고리 보기', exact: true }).click();
  await page.getByRole('button', { name: '복사', exact: true }).click();
  await page.getByRole('button', { name: '빈 값 그대로 복사', exact: true }).click();
  await page.getByRole('tab', { name: '최근', exact: true }).click();
  await expect(page.getByRole('heading', { name: prompt.title, exact: true })).toBeVisible();
});

test('Dock reports missing values, focuses the next empty field and clears persisted inputs with undo', async ({ page }) => {
  await openDock(page);
  const progress = page.getByRole('status', { name: '변수 입력 진행' });
  const reset = page.getByRole('button', { name: '입력 모두 지우기', exact: true });
  await expect(progress).toHaveText('2/3개 입력');
  await expect(reset).toBeEnabled();
  await page.getByRole('button', { name: '빈 항목으로', exact: true }).click();
  const content = page.getByRole('textbox', { name: '내용', exact: true });
  await expect(content).toBeFocused();
  await content.fill('이번 주 진행 상황');
  await page.getByRole('textbox', { name: '이름', exact: true }).fill('동료');
  await page.getByRole('combobox', { name: '말투', exact: true }).selectOption('간단하게');
  await expect(progress).toHaveText('3/3개 입력');
  await expect(page.getByRole('button', { name: '빈 항목으로', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '복사', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('동료에게 이번 주 진행 상황을 간단하게로 전달해 줘.');
  await page.reload();
  await expect(content).toHaveValue('이번 주 진행 상황');
  await reset.click();
  await expect(page.getByRole('textbox', { name: '이름', exact: true })).toHaveValue('');
  await expect(content).toHaveValue('');
  await expect(page.getByRole('combobox', { name: '말투', exact: true })).toHaveValue('');
  await expect(progress).toHaveText('0/3개 입력');
  await expect(reset).toBeDisabled();
  await page.getByRole('button', { name: '되돌리기', exact: true }).click();
  await expect(content).toHaveValue('이번 주 진행 상황');
  await expect(progress).toHaveText('3/3개 입력');
  await reset.click();
  await expect(reset).toBeDisabled();
  await page.reload();
  await expect(content).toHaveValue('');
  await expect(page.getByRole('textbox', { name: '이름', exact: true })).toHaveValue('');
});

test('Dock recovery notices can be read with the keyboard while copy controls stay visible', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('promptbox.library.v1', 'broken'));
  await page.setViewportSize({ width: 344, height: 400 });
  await page.goto('/?window=dock');
  const notice = page.getByRole('region', { name: '라이브러리 상태 안내' });
  await expect(notice).toBeVisible();
  await notice.focus();
  await notice.press('End');
  await expect.poll(() => notice.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const copy = page.getByRole('button', { name: '복사', exact: true });
  await expect(copy).toBeInViewport({ ratio: 1 });
  await copy.click();
  await expect(page.locator('.pb-dock__footer [role="status"]')).toContainText('복사');
  await expect(copy).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '왼쪽 고정', exact: true })).toBeInViewport({ ratio: 1 });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

for (const height of [400, 520]) {
  test(`Dock keeps copy and window controls visible with 50 variables and long feedback at 344×${height}`, async ({ page }) => {
    const variables = Array.from({ length: 50 }, (_, index) => ({
      name: `입력 ${index + 1} ${'긴 변수 이름'.repeat(10)}`,
      kind: 'text', options: [], defaultValue: '', description: '',
    }));
    const many = { ...prompt, title: '긴 제목 '.repeat(35).trim(), variables, template: variables.map((v) => `{{${v.name}}}`).join('\n') };
    await openDock(page, [many]);
    await page.setViewportSize({ width: 344, height });
    const copy = page.getByRole('button', { name: '복사', exact: true });
    const side = page.getByRole('button', { name: '왼쪽 고정', exact: true });
    await expect(copy).toBeInViewport({ ratio: 1 });
    await expect(side).toBeInViewport({ ratio: 1 });
    await page.getByRole('textbox', { name: variables[49].name, exact: true }).fill('마지막 항목');
    await expect(copy).toBeInViewport({ ratio: 1 });
    await copy.click();
    await expect(page.locator('.pb-dock__footer [role="status"]')).toContainText('복사');
    await expect(copy).toBeInViewport({ ratio: 1 });
    await expect(side).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: '빈 항목으로', exact: true }).click();
    await expect(page.getByRole('textbox', { name: variables[0].name, exact: true })).toBeFocused();
    await page.getByRole('button', { name: '미리보기', exact: true }).click();
    await expect(page.getByLabel('도킹 완성본')).toBeInViewport();
    await expect(copy).toBeInViewport({ ratio: 1 });
    await expect(side).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}
