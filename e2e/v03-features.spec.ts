import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import seed from '../src/lib/seed-data.json' with { type: 'json' };
import type { Prompt } from '../src/lib/types';

test.use({ timezoneId: 'Asia/Seoul' });

const category = { ...seed.categories[0], name: '긴'.repeat(40) };
const exampleTitle = '회의록 입력 예제';
const historyTitle = '편집 기록 예제';
const clipboardTitle = '클립보드 예제';
const unusedTitle = '검토 입력 예제';

function prompt(id: string, title: string, template: string, overrides: Partial<Prompt> = {}): Prompt {
  return { id, title, template, categoryId: category.id, description: '', usageNote: '', tags: [], variables: [],
    createdAt: 1, updatedAt: 1, favorite: false, useCount: 0, lastUsedAt: null, ...overrides };
}

function variable(name: string) {
  return { name, kind: 'text' as const, defaultValue: '', description: '', options: [] };
}

test.beforeEach(async ({ page }) => {
  const prompts = [
    prompt('example', exampleTitle, '{{주제}} / {{독자}}', { favorite: true, useCount: 5, lastUsedAt: Date.now(), variables: [variable('주제'), variable('독자')] }),
    prompt('history', historyTitle, 'A', { useCount: 2, lastUsedAt: 1 }),
    prompt('clipboard', clipboardTitle, '내용 {{@clipboard}}', { favorite: true }),
    prompt('unused', unusedTitle, '{{검토}}', { variables: [variable('검토')] }),
  ];
  const library = { ...seed, categories: [category], prompts, settings: { ...seed.settings, language: 'ko', hideAfterCopy: false } };
  await page.addInitScript(data => {
    if (localStorage.getItem('promptbox.library.v1') === null) {
      localStorage.setItem('promptbox.library.v1', JSON.stringify(data));
    }
  }, library);
});

async function menu(page: Page, name: string, command: string) {
  await page.getByRole('menubar').getByRole('menuitem', { name, exact: true }).click();
  await page.getByRole('menu', { name, exact: true }).getByRole('menuitem', { name: command, exact: true }).click();
}

async function accessible(page: Page) {
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test('the start guide opens an example, tracks fill progress and jumps back from a missing variable chip', async ({ page }) => {
  await page.goto('/');
  await menu(page, '도움말', '시작 안내');
  await page.getByRole('dialog', { name: '시작 안내' }).getByRole('button', { name: '예제로 시작하기' }).click();
  const pane = page.getByLabel('읽기 창', { exact: true });
  await expect(pane.getByRole('heading', { name: exampleTitle })).toBeVisible();
  await expect(pane.getByRole('status')).toHaveText('입력 2/2');
  await pane.getByRole('button', { name: '입력 모두 지우기', exact: true }).click();
  await expect(pane.getByRole('status')).toHaveText('입력 0/2');
  await pane.getByRole('textbox', { name: '주제', exact: true }).fill('일정');
  await expect(pane.getByRole('status')).toHaveText('입력 1/2');
  await pane.getByRole('tab', { name: '완성본' }).click();
  await pane.getByRole('button', { name: '독자', exact: true }).click();
  const reader = pane.getByRole('textbox', { name: '독자', exact: true });
  await expect(reader).toBeFocused();
  await reader.fill('팀원');
  await expect(pane.getByRole('status')).toHaveText('입력 2/2');
  await pane.getByRole('tab', { name: '완성본' }).click();
  await expect(pane.getByText('일정 / 팀원', { exact: true })).toBeVisible();
  await expect(pane.getByText('약 7 토큰 (추정)', { exact: true })).toBeVisible();
  await accessible(page);
});

test('the wide editor previews and copies the same Korean and English system variable expansions', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.clock.setFixedTime(new Date('2026-05-06T12:00:00+09:00'));
  await page.goto('/');
  await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '새 프롬프트', exact: true });
  const title = '날짜 별칭 검증';
  await editor.getByRole('textbox', { name: '제목', exact: true }).fill(title);
  const field = editor.getByRole('textbox', { name: '템플릿', exact: true });
  await field.fill('{{@today}} {{@weekday}} ');
  await field.press('End');
  const insert = editor.getByRole('group', { name: '시스템 변수 삽입' });
  await insert.getByRole('button', { name: '@오늘', exact: true }).click();
  await field.press('Space');
  await insert.getByRole('button', { name: '@요일', exact: true }).click();
  await expect(field).toHaveValue('{{@today}} {{@weekday}} {{@오늘}} {{@요일}}');
  await editor.getByRole('button', { name: '채운 결과 미리보기' }).click();
  const preview = editor.getByRole('region', { name: '채운 결과 미리보기' });
  const expanded = '2026-05-06 수요일 2026-05-06 수요일';
  await expect(preview.locator('pre')).toHaveText(expanded);
  const sourceBox = (await field.boundingBox())!;
  const previewBox = (await preview.boundingBox())!;
  expect(previewBox.x).toBeGreaterThanOrEqual(sourceBox.x + sourceBox.width - 1);
  expect(previewBox.y + previewBox.height).toBeGreaterThan(sourceBox.y);
  await accessible(page);
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  const pane = page.getByLabel('읽기 창', { exact: true });
  await expect(pane.getByRole('heading', { name: title })).toBeVisible();
  await pane.getByRole('tab', { name: '완성본' }).click();
  await pane.getByRole('button', { name: '채워서 복사', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expanded);
});

test('A to B to C saves create restorable revisions that persist across reload', async ({ page }) => {
  await page.goto('/');
  const title = '단계별 기록';
  const body = (version: string) => ['먼 문맥', '본문', '첫 번째 인접 줄', '두 번째 인접 줄', version].join('\n');
  await page.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const create = page.getByRole('dialog', { name: '새 프롬프트', exact: true });
  await create.getByRole('textbox', { name: '제목', exact: true }).fill(title);
  await create.getByRole('textbox', { name: '템플릿', exact: true }).fill(body('A'));
  await create.getByRole('button', { name: '저장', exact: true }).click();
  const pane = page.getByLabel('읽기 창', { exact: true });
  await expect(pane.getByRole('heading', { name: title })).toBeVisible();
  for (const version of ['B', 'C']) {
    await pane.getByRole('button', { name: '편집', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '프롬프트 편집' });
    await editor.getByRole('textbox', { name: '템플릿', exact: true }).fill(body(version));
    await editor.getByRole('button', { name: '저장', exact: true }).click();
    await expect(editor).toBeHidden();
  }
  await pane.getByRole('button', { name: '기록', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '버전 기록' });
  await expect(dialog.getByRole('heading', { name: '저장된 이전 버전 (2)' })).toBeVisible();
  const comparison = dialog.getByRole('region', { name: '버전 비교' });
  await expect(comparison).toContainText('먼 문맥');
  await dialog.getByRole('button', { name: '변경된 줄만 보기' }).click();
  await expect(comparison).not.toContainText('먼 문맥');
  await expect(comparison).toContainText('두 번째 인접 줄');
  await expect(comparison.getByText('- C', { exact: true })).toBeVisible();
  await expect(comparison.getByText('+ B', { exact: true })).toBeVisible();
  await accessible(page);
  await dialog.getByRole('button', { name: '이 버전으로 복원' }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await page.getByRole('row', { name: title, exact: true }).click();
  await pane.getByRole('tab', { name: '완성본' }).click();
  await expect(pane.getByRole('tabpanel', { name: '완성본' }).locator('pre')).toHaveText(body('B'));
});

test('usage insights counts and ranking lead to the same unused count in the grid and status bar', async ({ page }) => {
  await page.goto('/');
  await menu(page, '보기', '사용 현황');
  const dialog = page.getByRole('dialog', { name: '사용 현황' });
  await expect(dialog.getByRole('term')).toHaveText(['전체 프롬프트', '총 사용 횟수', '최근 30일 활성', '아직 사용 안 함', '변수 있는 프롬프트']);
  await expect(dialog.getByRole('definition')).toHaveText(['4', '7', '1', '2', '2']);
  const ranking = dialog.locator('ol');
  await expect(ranking.getByRole('button')).toHaveText([exampleTitle + '5회 사용', historyTitle + '2회 사용']);
  await accessible(page);
  await dialog.getByRole('button', { name: '미사용 프롬프트 정리하기' }).click();
  const grid = page.getByRole('table', { name: '프롬프트 대량 정리' });
  await expect(grid).toHaveAttribute('aria-rowcount', '3');
  await grid.getByRole('checkbox', { name: unusedTitle + ' 선택', exact: true }).check();
  for (const region of ['대량 정리', '상태 표시줄']) {
    await expect(page.getByLabel(region, { exact: true }).getByRole('status')).toHaveText('전체 4개 중 결과 2개 · 선택 1개');
  }
  await accessible(page);
});

test('smart search, diagnostics export and clipboard-safe Dock drag all use the same library', async ({ page }) => {
  await page.goto('/');
  const search = page.getByRole('searchbox');
  const grid = page.getByRole('grid', { name: '프롬프트 목록' });
  for (const [query, titles] of [
    ['fav:true', [exampleTitle, clipboardTitle]],
    ['var:true', [exampleTitle, unusedTitle]],
    ['fav:true var:true', [exampleTitle]],
  ] as const) {
    await search.fill(query);
    await expect(grid).toHaveAttribute('aria-rowcount', String(titles.length + 1));
    for (const title of titles) await expect(grid.getByRole('row', { name: title, exact: true })).toBeVisible();
  }
  await menu(page, '파일', '설정…');
  const settings = page.getByRole('dialog', { name: '설정', exact: true });
  await settings.getByRole('button', { name: '진단 정보 복사' }).click();
  await expect(settings.getByText('진단 정보를 복사했어요')).toBeVisible();
  const summary = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(summary).toMatchObject({ platform: 'browser', promptCount: 4, categoryCount: 1 });
  expect(JSON.stringify(summary)).not.toContain(exampleTitle);
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto('/?window=dock');
  await page.getByRole('textbox', { name: '도킹 검색' }).fill(clipboardTitle);
  await expect(page.getByRole('heading', { name: clipboardTitle, exact: true })).toBeVisible();
  const drag = page.getByTitle('클립보드 변수는 복사를 이용하세요', { exact: true });
  await expect(drag).toHaveAttribute('aria-disabled', 'true');
  await expect(drag).toHaveJSProperty('draggable', false);
  const blocked = await drag.evaluate(element => {
    const transfer = new DataTransfer();
    const allowed = element.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    return { allowed, types: Array.from(transfer.types) };
  });
  expect(blocked).toEqual({ allowed: false, types: [] });
  await accessible(page);
});

test('Quick keeps the title visible beside a forty-character category and a restored-input badge', async ({ page }) => {
  await page.setViewportSize({ width: 660, height: 470 });
  await page.addInitScript(() => localStorage.setItem('promptbox.values.v1', JSON.stringify({ example: { 주제: '지난 회의' } })));
  await page.goto('/?window=quick');
  await page.getByRole('combobox', { name: '프롬프트 찾기' }).fill(exampleTitle);
  const title = page.getByRole('heading', { name: exampleTitle, exact: true });
  await expect(page.getByText('지난 값 불러옴', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '주제', exact: true })).toHaveValue('지난 회의');
  await expect(page.getByTitle(new RegExp(category.name))).toBeVisible();
  await expect(title).toBeInViewport();
  const box = (await title.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(32);
  expect(box.x + box.width).toBeLessThanOrEqual(660);
  expect(await page.locator('.pb-quick__fill').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(660);
  await accessible(page);
});
