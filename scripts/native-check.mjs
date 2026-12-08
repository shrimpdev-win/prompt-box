import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

if (process.platform !== 'win32') throw new Error('The desktop integration check requires Windows.');
const root = path.resolve(import.meta.dirname, '..');
const artifact = path.join(root, 'qa-artifacts');
await fs.mkdir(artifact, { recursive: true });
const attach = process.argv.includes('--attach');
const release = process.argv.includes('--release');
let port = Number(process.env.PROMPTBOX_NATIVE_PORT || (attach ? 9226 : 0));
if (!attach) {
  port = await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      const available = probe.address().port;
      probe.close((error) => (error ? reject(error) : resolve(available)));
    });
  });
}
const executable =
  process.env.PROMPTBOX_NATIVE_EXE ||
  path.join(root, 'src-tauri', 'target', release ? 'release' : 'debug', 'prompt-box-quality.exe');
const helper = path.join(root, 'e2e', 'native-windows.ps1');
const execute = promisify(execFile);
const checks = [];
const skipped = [];
const started = Date.now();
let app, browser, main, quick, dock, receiver, savedClipboard, createdId;
let verifiedQA = false;
let frontendAsset, frontendStyles;
const conflictIds = new Set();
const pass = (name) => {
  checks.push(name);
  console.log(`PASS ${name}`);
};
async function until(read, timeout = 30_000) {
  const end = Date.now() + timeout;
  let last;
  do {
    try {
      const result = await read();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await delay(150);
  } while (Date.now() < end);
  throw last || new Error('Timed out waiting for native application state.');
}
async function run(command, args, env = process.env) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, windowsHide: true, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`))));
  });
}
async function waitForDebuggerExit() {
  // WebView2 may finish shutting down after the host process has exited.
  // Do not let a new host race the previous runtime for the same debug port.
  await until(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) });
      return false;
    } catch {
      return true;
    }
  }, 15_000);
}
async function invoke(page, name, args = {}) {
  let timer;
  try {
    return await Promise.race([
      page.evaluate(({ name, args }) => window.__TAURI_INTERNALS__.invoke(name, args), { name, args }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Native command timed out: ${name}`)),
          name.startsWith('plugin:dialog|') ? 45_000 : 15_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function windows() {
  const { stdout } = await execute(
    'powershell.exe',
    ['-NoProfile', '-File', helper, '-Action', 'snapshot', '-TargetProcessId', String(app.pid)],
    { windowsHide: true, timeout: 20_000 },
  );
  return JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
}
const findWindow = (entries, title) => entries.find((entry) => entry.Title === title);
async function connect() {
  verifiedQA = false;
  main = quick = dock = undefined;
  await until(
    async () => (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).ok,
    60_000,
  );
  browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5_000 }), 60_000);
  await until(async () => {
    for (const page of browser.contexts().flatMap((context) => context.pages())) {
      const label = await page.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label);
      if (label === 'main') main = page;
      if (label === 'quick') quick = page;
      if (label === 'dock') dock = page;
    }
    return main && quick && dock;
  });
  main.setDefaultTimeout(15_000);
  quick.setDefaultTimeout(15_000);
  dock.setDefaultTimeout(15_000);
  const dir = await invoke(main, 'get_data_dir');
  assert.equal(path.basename(dir), 'com.promptbox.quality', 'Refusing to modify production application data.');
  verifiedQA = true;
  if (attach) {
    await invoke(main, 'show_library_window', { promptId: null });
    await main.reload();
  }
  await expect(main.getByRole('grid')).toBeVisible();
  const frontendHtml = await fs.readFile(path.join(root, 'dist/index.html'), 'utf8');
  const expectedAsset = frontendHtml.match(/assets\/(index-[^"']+\.js)/)?.[1];
  const expectedStyles = frontendHtml.match(/assets\/(index-[^"']+\.css)/)?.[1];
  assert.ok(expectedAsset, 'Build the current frontend before running native checks.');
  assert.ok(expectedStyles, 'Build the current frontend styles before running native checks.');
  const scripts = await main
    .locator('script[src]')
    .evaluateAll((elements) => elements.map((element) => new URL(element.src).pathname.split('/').pop()));
  assert.ok(
    scripts.includes(expectedAsset),
    'The native executable embeds stale frontend assets; rebuild it before release.',
  );
  const styles = await main.locator('link[rel="stylesheet"]').evaluateAll((elements) =>
    elements.map((element) => new URL(element.href).pathname.split('/').pop()),
  );
  assert.ok(styles.includes(expectedStyles), 'The native executable embeds stale styles; rebuild it before release.');
  frontendAsset = expectedAsset;
  frontendStyles = expectedStyles;
  await expect(quick.getByRole('listbox')).toBeAttached();
  return dir;
}
function launch() {
  const child = spawn(executable, [], {
    cwd: root,
    windowsHide: true,
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (data) => fs.appendFile(path.join(artifact, 'native-run.log'), data).catch(() => {}));
  child.on('error', (error) => console.error(error));
  return child;
}
try {
  if (!attach) {
    if (!process.argv.includes('--skip-build')) {
      await run(process.execPath, [process.env.npm_execpath, 'run', 'build']);
      const config = await fs.readFile(path.join(root, 'e2e/tauri.quality.json'), 'utf8');
      await run(
        'cargo',
        [
          'build',
          '--manifest-path',
          'src-tauri/Cargo.toml',
          '--bin',
          'prompt-box-quality',
          '--features',
          'quality-runner,tauri/custom-protocol',
          ...(release ? ['--release'] : []),
        ],
        { ...process.env, TAURI_CONFIG: config },
      );
    }
    app = launch();
  } else {
    const pid = Number(process.env.PROMPTBOX_NATIVE_PID);
    assert.ok(pid, '--attach requires PROMPTBOX_NATIVE_PID for the isolated QA app.');
    app = { pid };
  }
  const dir = await connect();
  pass('three native WebView2 windows load with the isolated Rust store');
  // Establish the language used by the existing native interaction checks.
  await main.keyboard.press('Control+,');
  await main.getByRole('dialog').getByRole('combobox').first().selectOption('ko');
  await expect(main.locator('html')).toHaveAttribute('lang', 'ko');
  await main.keyboard.press('Escape');
  assert.ok(await main.evaluate(() => {
    const menu = document.querySelector('.pb-titlebar__menubar').getBoundingClientRect();
    const title = document.querySelector('.pb-titlebar__title').getBoundingClientRect();
    const buttons = document.querySelector('.pb-caption-buttons').getBoundingClientRect();
    return title.width === 0 || (menu.right <= title.left + 0.5 && title.right <= buttons.left + 0.5);
  }), 'The title must not overlap menus or caption buttons at the native window DPI.');
  pass('native title bar separates menus, title and caption buttons at the current DPI');
  const initial = await windows();
  const popup = findWindow(initial, '프롬프트박스 빠른 호출');
  assert.ok(popup && !popup.Visible && popup.Owner && !popup.AppWindow);
  assert.ok(initial.some((entry) => entry.Handle === popup.Owner && !entry.Visible));
  pass('quick popup starts hidden and has an invisible owner without a taskbar button');
  const library = await invoke(main, 'load_library');
  const systemLocale = await invoke(main, 'get_system_locale');
  assert.ok(['en', 'ko', 'zh', 'ja'].includes(systemLocale));
  const languageTitles = { en: 'Settings', ko: '설정', zh: '设置', ja: '設定' };
  await main.keyboard.press('Control+,');
  for (const language of ['en', 'zh', 'ja', 'ko', 'system']) {
    // Use the UI save path: origin windows intentionally ignore their own change events.
    await main.getByRole('dialog').getByRole('combobox').first().selectOption(language);
    const resolved = language === 'system' ? systemLocale : language;
    for (const page of [main, quick, dock]) {
      await expect(page.locator('html')).toHaveAttribute('lang', resolved === 'zh' ? 'zh-CN' : resolved);
    }
    assert.equal((await invoke(main, 'load_library')).settings.language, language);
    await expect(main.getByRole('dialog', { name: languageTitles[resolved], exact: true })).toBeVisible();
  }
  await main.getByRole('dialog').getByRole('combobox').first().selectOption('ko');
  await expect(main.locator('html')).toHaveAttribute('lang', 'ko');
  await main.keyboard.press('Escape');
  assert.deepEqual((await invoke(main, 'load_library')).prompts, library.prompts);
  pass('native system locale and four UI languages persist and synchronize all WebViews without changing prompts');
  await invoke(main, 'update_settings', {
    settings: {
      ...library.settings,
      globalShortcut: 'Control+Alt+Shift+F9',
      closeToTray: true,
      hideAfterCopy: false,
      autoPaste: true,
    },
  });
  assert.equal((await invoke(main, 'get_store_status')).shortcutError, '');
  savedClipboard = await invoke(main, 'plugin:clipboard-manager|read_text');
  const title = `네이티브 검증 ${Date.now()}`;
  await main.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const editor = main.getByRole('dialog', { name: '새 프롬프트', exact: true });
  await editor.getByRole('textbox', { name: '제목', exact: true }).fill(title);
  await editor.getByRole('textbox', { name: '템플릿', exact: true }).fill('검증 {{이름}} — \\{{문자}}');
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await expect(editor).toBeHidden();
  createdId = (await invoke(main, 'load_library')).prompts.find((p) => p.title === title)?.id;
  assert.ok(createdId);
  await main.getByRole('button', { name: '입력하고 사용하기', exact: true }).click();
  await main.getByRole('textbox', { name: '이름', exact: true }).fill('한글🙂');
  await main.getByRole('button', { name: '채워서 복사', exact: true }).click();
  const expected = '검증 한글🙂 — {{문자}}';
  await expect.poll(() => invoke(main, 'plugin:clipboard-manager|read_text')).toBe(expected);
  await until(async () =>
    JSON.parse(await fs.readFile(path.join(dir, 'library.json'), 'utf8')).prompts.some(
      (p) => p.id === createdId && p.useCount === 1,
    ),
  );
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'library.json'), 'utf8'));
  const prompt = saved.prompts.find((entry) => entry.title === title);
  assert.ok(prompt && prompt.useCount === 1);
  createdId = prompt.id;
  await fs.access(path.join(dir, 'library.json.bak'));
  pass('native editor, Unicode template, Windows clipboard, atomic file and backup');
  await main.getByRole('row', { name: title, exact: true }).press('Delete');
  await main.getByRole('dialog', { name: '프롬프트 삭제', exact: true }).getByRole('button', { name: '삭제', exact: true }).click();
  await expect(main.getByRole('button', { name: '삭제 되돌리기', exact: true })).toBeVisible();
  assert.ok(!(await invoke(main, 'load_library')).prompts.some((entry) => entry.id === createdId));
  await main.getByRole('button', { name: '삭제 되돌리기', exact: true }).click();
  await main.getByRole('button', { name: '입력하고 사용하기', exact: true }).click();
  await expect(main.getByRole('textbox', { name: '이름', exact: true })).toHaveValue('한글🙂');
  assert.deepEqual((await invoke(main, 'load_library')).prompts.find((entry) => entry.id === createdId), prompt);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'library.json'), 'utf8')).prompts.find((entry) => entry.id === createdId), prompt);
  pass('native deletion undo restores exact saved content, usage and filled values');
  const backup = path.join(artifact, 'native-export.json');
  const beforeExport = await fs.readFile(path.join(dir, 'library.json'));
  await assert.rejects(invoke(main, 'export_library', { path: path.join(dir, 'library.json'), ids: [createdId] }));
  assert.deepEqual(await fs.readFile(path.join(dir, 'library.json')), beforeExport);
  await invoke(main, 'export_library', { path: backup });
  await invoke(main, 'delete_prompt', { id: createdId });
  await invoke(main, 'import_library', { path: backup, mode: 'merge' });
  assert.ok((await invoke(main, 'load_library')).prompts.some((entry) => entry.id === createdId));
  pass('native export, deletion and import round trip');
  const dialogFile = path.join(artifact, `native-dialog-${process.pid}.json`);
  async function acceptFileDialog(filePath) {
    await execute(
      'powershell.exe',
      [
        '-NoProfile',
        '-File',
        path.join(root, 'e2e/native-dialogs.ps1'),
        '-TargetProcessId',
        String(app.pid),
        '-FilePath',
        filePath,
      ],
      { windowsHide: true, timeout: 30_000 },
    );
  }
  const savingPath = invoke(main, 'plugin:dialog|save', {
    options: {
      title: 'PromptBox QA export',
      defaultPath: dialogFile,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    },
  });
  savingPath.catch((error) => console.error('Native save dialog:', error));
  await acceptFileDialog(dialogFile);
  assert.equal(await savingPath, dialogFile);
  await invoke(main, 'export_library', { path: dialogFile, ids: [createdId] });
  const openingPath = invoke(main, 'plugin:dialog|open', {
    options: { title: 'PromptBox QA import', multiple: false, filters: [{ name: 'JSON', extensions: ['json'] }] },
  });
  openingPath.catch((error) => console.error('Native open dialog:', error));
  await acceptFileDialog(dialogFile);
  assert.equal(await openingPath, dialogFile);
  await invoke(main, 'import_library', { path: dialogFile, mode: 'merge' });
  pass('real Windows save/open dialogs through UI Automation and selected export/import');
  const { stdout: monitorJson } = await execute(
    'powershell.exe',
    ['-NoProfile', '-File', helper, '-Action', 'monitors'],
    { windowsHide: true, timeout: 20_000 },
  );
  const desktop = JSON.parse(monitorJson);
  const moveCursor = (x, y) =>
    execute('powershell.exe', ['-NoProfile', '-File', helper, '-Action', 'cursor', '-X', String(x), '-Y', String(y)], {
      windowsHide: true,
      timeout: 20_000,
    });
  const geometry = [];
  try {
    for (const monitor of desktop.Monitors) {
      await moveCursor(monitor.X + 30, monitor.Y + 30);
      await invoke(main, 'show_dock_window');
      for (const left of [false, true]) {
        await invoke(dock, 'configure_dock', { left, pinned: true });
        await delay(200);
        const entry = findWindow(await windows(), '프롬프트박스 도킹 패널');
        const width = Math.min(Math.round((360 * entry.Dpi) / 96), monitor.Width);
        const expectedX = monitor.X + (left ? 0 : monitor.Width - width);
        assert.ok(entry.Visible && entry.Owner && !entry.AppWindow && entry.Topmost);
        assert.ok(Math.abs(entry.Bounds.Left - expectedX) <= 1, JSON.stringify({ monitor, left, entry, expectedX }));
        assert.ok(Math.abs(entry.Bounds.Top - monitor.Y) <= 1);
        assert.ok(
          Math.abs(entry.Bounds.Bottom - (monitor.Y + monitor.Height)) <= 1,
          JSON.stringify({ monitor, left, entry }),
        );
        geometry.push({ monitor, left, entry });
      }
    }
    await dock.getByRole('textbox', { name: '도킹 검색' }).fill(title);
    await dock.getByRole('button', { name: new RegExp(title) }).click();
    await dock.getByRole('textbox', { name: '이름', exact: true }).fill('Dock 검증');
    await dock.getByRole('button', { name: '복사', exact: true }).click();
    await expect.poll(() => invoke(dock, 'plugin:clipboard-manager|read_text')).toBe('검증 Dock 검증 — {{문자}}');
    await invoke(main, 'show_library_window', { promptId: createdId });
    assert.ok(findWindow(await windows(), '프롬프트박스 도킹 패널').Visible);
    await dock.screenshot({ path: path.join(artifact, 'native-dock.png') });
    await fs.writeFile(path.join(artifact, 'native-monitors.json'), JSON.stringify(geometry, null, 2));
    pass(
      `Dock copy, persistent visibility and both edges on ${desktop.Monitors.length} real monitors with per-monitor DPI`,
    );
  } finally {
    await moveCursor(desktop.Cursor.X, desktop.Cursor.Y);
    await invoke(main, 'hide_dock_window');
  }
  const ready = path.join(artifact, `receiver-${process.pid}.ready`);
  const output = path.join(artifact, `receiver-${process.pid}.txt`);
  receiver = spawn(
    'powershell.exe',
    ['-NoProfile', '-File', helper, '-Action', 'receiver', '-OutputFile', output, '-ReadyFile', ready],
    { windowsHide: true, stdio: 'ignore' },
  );
  await until(async () => Number(await fs.readFile(ready, 'utf8')) === receiver.pid);
  await invoke(main, 'plugin:window|minimize', { label: 'main' });
  await execute(
    'powershell.exe',
    ['-NoProfile', '-File', helper, '-Action', 'shortcut', '-TargetProcessId', String(receiver.pid)],
    { windowsHide: true, timeout: 20_000 },
  );
  await until(async () => findWindow(await windows(), '프롬프트박스 빠른 호출')?.Visible);
  await expect(quick.getByText('붙여넣을 곳: PromptBox QA paste receiver', { exact: true })).toBeVisible();
  await quick.getByRole('combobox', { name: '프롬프트 찾기', exact: true }).fill(title);
  await expect(quick.getByRole('listbox').getByRole('option', { selected: true })).toContainText(title);
  await quick.getByRole('textbox', { name: '이름', exact: true }).fill('한글🙂');
  await quick.getByRole('button', { name: '붙여넣기', exact: false }).click();
  await until(async () => (await fs.readFile(output, 'utf8')) === expected);
  assert.ok(!findWindow(await windows(), '프롬프트박스 빠른 호출').Visible);
  pass('real global shortcut while main is minimized, previous-app targeting and Ctrl+V paste');
  await invoke(main, 'show_library_window', { promptId: createdId });
  await until(async () => {
    const entry = findWindow(await windows(), '프롬프트박스');
    return entry.Visible && !entry.Minimized;
  });
  await expect(main.getByRole('row', { name: title, exact: true })).toHaveAttribute('aria-selected', 'true');
  await invoke(main, 'plugin:window|close', { label: 'main' });
  await until(async () => !findWindow(await windows(), '프롬프트박스').Visible);
  if (process.env.PROMPTBOX_SKIP_TRAY === '1') skipped.push('real tray icon click');
  else {
    const { stdout } = await execute(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'e2e/native-tray.ps1'), '-QualityProcessId', String(app.pid)],
      { windowsHide: true, timeout: 60_000 },
    );
    if (stdout.trim()) console.log(stdout.trim());
    await until(async () => findWindow(await windows(), '프롬프트박스').Visible);
    pass('clicking the real QA tray icon reopens the hidden library');
  }
  await invoke(main, 'show_library_window', { promptId: createdId });
  pass('show and restore library, cross-window selection, close-to-tray and reopening');
  const conflictId = `native-conflict-${process.pid}`;
  const draftTitle = `복구할 네이티브 초안 ${process.pid}`;
  conflictIds.add(conflictId);
  const source = (await invoke(main, 'load_library')).prompts.find((p) => p.id === createdId);
  const conflictOriginal = await invoke(dock, 'upsert_prompt', {
    prompt: { ...source, id: conflictId, title: '동시 편집 검증' },
  });
  await invoke(main, 'show_library_window', { promptId: conflictId });
  await main.getByRole('row', { name: '동시 편집 검증', exact: true }).press('F2');
  const conflictEditor = main.getByRole('dialog', { name: '프롬프트 편집', exact: true });
  await conflictEditor.getByRole('textbox', { name: '제목', exact: true }).fill(draftTitle);
  await invoke(dock, 'delete_prompt', { id: conflictId });
  await expect(conflictEditor.getByRole('button', { name: '사본으로 저장' })).toBeVisible();
  await expect(conflictEditor.getByRole('textbox', { name: '제목', exact: true })).toHaveValue(draftTitle);
  await assert.rejects(invoke(dock, 'upsert_prompt', { prompt: conflictOriginal, expected: conflictOriginal }));
  await conflictEditor.getByRole('button', { name: '사본으로 저장' }).click();
  await expect(conflictEditor).toBeHidden();
  const recovered = (await invoke(main, 'load_library')).prompts.find((p) => p.title === draftTitle);
  assert.ok(recovered && recovered.id !== conflictId);
  conflictIds.add(recovered.id);
  await invoke(dock, 'delete_prompt', { id: recovered.id });
  conflictIds.clear();
  await invoke(main, 'show_library_window', { promptId: createdId });
  pass('cross-window deletion preserves editor draft, rejects stale saves and recovers a separate copy');
  await main.getByRole('button', { name: '새 프롬프트', exact: true }).click();
  const unsaved = main.getByRole('dialog', { name: '새 프롬프트', exact: true });
  await unsaved.getByRole('textbox', { name: '제목', exact: true }).fill('종료 보호 검증');
  await delay(150);
  await invoke(main, 'quit_app');
  await expect(main.getByRole('dialog', { name: '저장하지 않고 닫을까요?' })).toBeVisible();
  await main.getByRole('button', { name: '계속 편집' }).click();
  await unsaved.getByRole('button', { name: '취소', exact: true }).click();
  await main
    .getByRole('dialog', { name: '저장하지 않고 닫을까요?' })
    .getByRole('button', { name: '닫기', exact: true })
    .click();
  await expect(unsaved).toBeHidden();
  pass('native quit preserves an unsaved editor until explicit discard');
  if (process.env.PROMPTBOX_NVDA_EXE) {
    const existingReader = await execute(
      'powershell.exe',
      ['-NoProfile', '-Command', '@(Get-Process nvda,nvda_noUIAccess -ErrorAction SilentlyContinue).Count'],
      { windowsHide: true, timeout: 10_000 },
    );
    assert.equal(Number(existingReader.stdout.trim()), 0, 'An existing screen reader session must not be replaced.');
    const configDir = path.join(artifact, 'nvda-config');
    const speechLog = path.join(artifact, `nvda-speech-${process.pid}-${Date.now()}.log`);
    const waitForSpoken = (name) => until(async () => (await fs.readFile(speechLog, 'utf8')).split('\n').some((line) => line.includes('Speaking') && line.includes(name)), 30_000);
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'nvda.ini'),
      '[general]\nlanguage = en\nshowWelcomeDialogAtStartup = False\n[speech]\nsynth = oneCore\n[[oneCore]]\nvolume = 0\n[update]\nautoCheck = False\nstartupNotification = False\n',
    );
    const nvda = spawn(
      process.env.PROMPTBOX_NVDA_EXE,
      ['--minimal', '--disable-addons', '--config-path', configDir, '--log-file', speechLog, '--debug-logging'],
      { windowsHide: true, stdio: 'ignore' },
    );
    try {
      await until(async () => (await fs.readFile(speechLog, 'utf8')).includes('NVDA initialized'), 60_000);
      // Test the usual launch order: the assistive technology is already active
      // when WebView2 negotiates its native accessibility provider.
      if (!attach) {
        await invoke(main, 'quit_app').catch(() => {});
        await until(() => app.exitCode !== null);
        await browser.close();
        await waitForDebuggerExit();
        app = launch();
        await connect();
      }
      await invoke(main, 'show_library_window', { promptId: createdId });
      await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-File',
          helper,
          '-Action',
          'focus',
          '-TargetProcessId',
          String(app.pid),
          '-WindowTitle',
          '프롬프트박스',
        ],
        { windowsHide: true, timeout: 20_000 },
      );
      await main.getByRole('button', { name: '새 프롬프트', exact: true }).click();
      await waitForSpoken('제목');
      await main.getByRole('dialog').getByRole('textbox', { name: '템플릿', exact: true }).focus();
      await waitForSpoken('템플릿');
      await main.getByRole('dialog').getByRole('button', { name: '취소', exact: true }).click();
      await invoke(main, 'show_dock_window');
      await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-File',
          helper,
          '-Action',
          'click',
          '-TargetProcessId',
          String(app.pid),
          '-WindowTitle',
          '프롬프트박스 도킹 패널',
          '-X',
          '30',
          '-Y',
          '55',
        ],
        { windowsHide: true, timeout: 20_000 },
      );
      await dock.getByRole('textbox', { name: '도킹 검색' }).focus();
      await until(async () => {
        const log = (await fs.readFile(speechLog, 'utf8'))
          .split('\n')
          .filter((line) => line.includes('Speaking'))
          .join('\n');
        return ['제목', '템플릿', '도킹 검색'].every((name) => log.includes(name));
      }, 20_000);
      const spoken = (await fs.readFile(speechLog, 'utf8')).split('\n').filter((line) =>
        line.includes('Speaking') && ['제목', '템플릿', '도킹 검색'].some((name) => line.includes(name)),
      );
      await fs.writeFile(path.join(artifact, 'screen-reader-summary.json'), JSON.stringify({ reader: 'NVDA 2026.3', spoken }, null, 2));
      pass('NVDA 2026.3 speech log reads editor field labels and Dock search');
    } finally {
      await execute(process.env.PROMPTBOX_NVDA_EXE, ['--quit'], { windowsHide: true, timeout: 15_000 }).catch(() => {
        if (nvda.exitCode === null) nvda.kill();
      });
      await invoke(main, 'hide_dock_window');
    }
  }
  await main.screenshot({ path: path.join(artifact, 'native-library.png') });
  if (!attach) {
    await invoke(main, 'quit_app').catch(() => {});
    await until(() => app.exitCode !== null);
    await browser.close().catch(() => {});
    await waitForDebuggerExit();
    app = launch();
    await connect();
    const reloaded = await invoke(main, 'load_library');
    assert.ok(reloaded.prompts.some((entry) => entry.id === createdId && entry.useCount >= 2));
    pass('full desktop restart reloads the saved prompt and usage statistics');
  }
  await invoke(main, 'delete_prompt', { id: createdId });
  createdId = undefined;
  const report = {
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    checks,
    skipped,
    result: 'passed',
    executable,
    frontendAsset,
    frontendStyles,
  };
  await fs.writeFile(path.join(artifact, 'native-results.json'), JSON.stringify(report, null, 2));
  console.log(`Native checks passed (${checks.length}).`);
} catch (error) {
  await fs.writeFile(
    path.join(artifact, 'native-results.json'),
    JSON.stringify({ result: 'failed', checks, skipped, error: String(error), executable }, null, 2),
  );
  throw error;
} finally {
  if (verifiedQA && main && !main.isClosed()) {
    for (const id of conflictIds) await invoke(main, 'delete_prompt', { id }).catch(() => {});
    if (savedClipboard !== undefined)
      await invoke(main, 'plugin:clipboard-manager|write_text', { text: savedClipboard }).catch(() => {});
    if (createdId) await invoke(main, 'delete_prompt', { id: createdId }).catch(() => {});
    if (!attach) {
      await invoke(main, 'quit_app').catch(() => {});
      await until(() => app.exitCode !== null, 5000).catch(() => {});
    }
  }
  await browser?.close().catch(() => {});
  if (receiver && receiver.exitCode === null) receiver.kill();
  if (!attach && app && app.exitCode === null) app.kill();
}
