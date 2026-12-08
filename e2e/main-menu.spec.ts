import { test, expect, type Page } from '@playwright/test';

async function choose(page: Page, menu: string, item: string, checked = false) {
  await page.getByRole('menubar').getByRole('menuitem', { name: menu, exact: true }).click();
  await page.getByRole('menu', { name: menu, exact: true })
    .getByRole(checked ? 'menuitemcheckbox' : 'menuitem', { name: item, exact: true }).click();
}

test('menu commands open dialogs, change views and restore the layout', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('grid')).toBeVisible();

  await choose(page, '파일', '새 카테고리…');
  await expect(page.getByRole('dialog', { name: '새 카테고리' })).toBeVisible();
  await page.keyboard.press('Escape');
  await choose(page, '파일', '가져오기 (전체 바꾸기)…');
  await expect(page.getByRole('dialog', { name: '전체 바꾸기로 가져올까요?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '취소' }).click();
  await choose(page, '파일', '설정…');
  await expect(page.getByRole('dialog', { name: '설정', exact: true })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '닫기', exact: true }).click();

  await choose(page, '편집', '찾기');
  await expect(page.getByRole('searchbox')).toBeFocused();
  await choose(page, '보기', '즐겨찾기', true);
  await expect(page.locator('.pb-titlebar__title')).toContainText('즐겨찾기');
  await choose(page, '보기', '전체', true);
  await choose(page, '보기', '탐색 창', true);
  await expect(page.getByRole('tree')).toHaveCount(0);
  await choose(page, '보기', '읽기 창', true);
  await expect(page.getByRole('article')).toHaveCount(0);
  await choose(page, '보기', '레이아웃 초기화');
  await expect(page.getByRole('tree')).toBeVisible();
  await expect(page.getByRole('article')).toBeVisible();

  await choose(page, '프롬프트', '새 프롬프트');
  await expect(page.getByRole('dialog', { name: '새 프롬프트' })).toBeVisible();
  await page.keyboard.press('Escape');
  await choose(page, '도움말', '키보드 단축키');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await choose(page, '도움말', '프롬프트박스 정보');
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('menu sorting, theme and prompt actions update the library', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('grid')).toBeVisible();
  const view = page.getByRole('menu', { name: '보기', exact: true });
  for (const [label, column, direction] of [
    ['이름순', '이름', 'ascending'],
    ['많이 쓴 순', '사용', 'descending'],
    ['최근 사용순', '최근 사용', 'descending'],
  ]) {
    await page.getByRole('menubar').getByRole('menuitem', { name: '보기' }).click();
    await view.getByRole('menuitem', { name: '정렬', exact: true }).click();
    await page.getByRole('menu', { name: '정렬', exact: true }).getByRole('menuitemcheckbox', { name: label }).click();
    await expect(page.getByRole('columnheader', { name: new RegExp(`^${column}`) })).toHaveAttribute('aria-sort', direction);
  }
  await page.getByRole('menubar').getByRole('menuitem', { name: '보기' }).click();
  await view.getByRole('menuitem', { name: '테마', exact: true }).click();
  await page.getByRole('menu', { name: '테마', exact: true }).getByRole('menuitemcheckbox', { name: '어둡게' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await choose(page, '프롬프트', '복제');
  const duplicate = page.getByRole('row', { name: /\(사본\)$/ });
  await expect(duplicate).toHaveCount(1);
  await duplicate.click();
  await choose(page, '프롬프트', '편집');
  await expect(page.getByRole('dialog', { name: '프롬프트 편집' })).toBeVisible();
  await page.keyboard.press('Escape');
  await choose(page, '프롬프트', '삭제');
  await page.getByRole('dialog', { name: '프롬프트 삭제' }).getByRole('button', { name: '삭제', exact: true }).click();
  await expect(duplicate).toHaveCount(0);
});
