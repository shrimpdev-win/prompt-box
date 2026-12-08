// Windows desktop benchmark. Build the quality runner with identifier com.promptbox.paste-benchmark.
// Pass the executable path as argv[2]. The production and regular QA libraries are never used.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium, expect } from '@playwright/test';

const executable = process.argv[2];
if (process.platform !== 'win32' || !executable) throw new Error('Expected a Windows benchmark executable path.');
const root = path.resolve(import.meta.dirname, '..');
const helper = path.join(root, 'e2e/native-windows.ps1');
const seed = JSON.parse(await fs.readFile(path.join(root, 'src/lib/seed-data.json'), 'utf8'));
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptbox-paste-'));
const run = promisify(execFile);
const benchmarkId = 'com.promptbox.paste-benchmark';
const wait = async (check, timeout = 45_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(15);
  }
  throw new Error('Timed out waiting for the native paste benchmark.');
};
const portProbe = net.createServer();
await new Promise((resolve, reject) => portProbe.once('error', reject).listen(0, '127.0.0.1', resolve));
const { port } = portProbe.address();
await new Promise(resolve => portProbe.close(resolve));
const app = spawn(executable, [], { windowsHide: true, stdio: 'ignore', env: {
  ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
} });
const invoke = (page, name, args = {}) => page.evaluate(([command, params]) =>
  window.__TAURI_INTERNALS__.invoke(command, params), [name, args]);
let browser, main, receiver, clipboard, lastMarker;
try {
  await wait(async () => {
    if (app.exitCode !== null) throw new Error(`Benchmark app exited (${app.exitCode}).`);
    return fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.ok, () => false);
  });
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = {};
  await wait(async () => {
    for (const page of browser.contexts()[0].pages()) {
      const label = await page.evaluate(() => window.__TAURI_INTERNALS__?.metadata.currentWindow.label).catch(() => null);
      if (label) pages[label] = page;
    }
    return pages.main && pages.quick && pages.dock;
  });
  main = pages.main;
  const quick = pages.quick;
  const dataDir = await invoke(main, 'get_data_dir');
  assert.equal(path.basename(dataDir), benchmarkId);
  console.log('Frontend', await main.locator('script[type=module][src]').first().getAttribute('src'));
  clipboard = await invoke(main, 'plugin:clipboard-manager|read_text');
  const settings = { ...seed.settings, globalShortcut: 'Control+Alt+Shift+F9', autoPaste: true, language: 'ko' };
  await invoke(main, 'update_settings', { settings });
  assert.equal((await invoke(main, 'get_store_status')).shortcutError, '');
  const ready = path.join(temp, 'ready');
  const output = path.join(temp, 'received.txt');
  receiver = spawn('powershell.exe', ['-NoProfile', '-File', helper, '-Action', 'receiver',
    '-OutputFile', output, '-ReadyFile', ready], { windowsHide: true, stdio: 'ignore' });
  await wait(() => fs.readFile(ready, 'utf8').then(value => Number(value) === receiver.pid, () => false));
  const textOf = () => fs.readFile(output, 'utf8').catch(() => '');
  await invoke(main, 'plugin:window|minimize', { label: 'main' });
  for (const size of [40, 20_000]) {
    const target = { ...seed.prompts[0], id: 'bench-target', title: 'benchmark unique target',
      variables: [{ name: 'Marker', kind: 'text', defaultValue: '', description: '', options: [] }],
      template: '{{Marker}}', tags: [] };
    const prompts = [target, ...seed.prompts.slice(1)];
    while (prompts.length < size) {
      const n = prompts.length;
      prompts.push({ ...target, id: `bench-${n}`, title: `Item ${n}`, variables: [], template: `Please summarize document ${n}.` });
    }
    const file = path.join(temp, 'fixture.json');
    await fs.writeFile(file, JSON.stringify({ ...seed, settings, prompts }));
    await invoke(main, 'import_library', { path: file, mode: 'replace' });
    const samples = [];
    for (let i = 0; i < 6; i++) {
      await run('powershell.exe', ['-NoProfile', '-File', helper, '-Action', 'shortcut',
        '-TargetProcessId', String(receiver.pid)], { windowsHide: true, timeout: 25_000 });
      await expect(quick.getByText('붙여넣을 곳: PromptBox QA paste receiver', { exact: true })).toBeVisible();
      const search = quick.getByRole('combobox', { name: '프롬프트 찾기' });
      await search.fill(target.title);
      await expect(quick.getByRole('listbox').getByRole('option', { selected: true })).toContainText(target.title);
      lastMarker = `PBMARK-${size}-${i};`;
      await quick.getByRole('textbox', { name: 'Marker', exact: true }).fill(lastMarker);
      await search.focus();
      await quick.evaluate(() => {
        document.addEventListener('keydown', () => {
          window.pasteBenchmarkStart = performance.timeOrigin + performance.now();
        }, { capture: true, once: true });
      });
      await search.press('Enter');
      await wait(async () => (await textOf()).includes(lastMarker), 10_000);
      const start = await quick.evaluate(() => window.pasteBenchmarkStart);
      const elapsed = (await fs.stat(output)).mtimeMs - start;
      assert.ok(elapsed >= 0);
      if (i > 0) samples.push(Math.round(elapsed));
    }
    const sorted = [...samples].sort((a, b) => a - b);
    await wait(async () => {
      const library = JSON.parse(await fs.readFile(path.join(dataDir, 'library.json'), 'utf8'));
      return library.prompts.find(prompt => prompt.id === target.id)?.useCount === 6;
    });
    console.log(JSON.stringify({ prompts: size, samplesMs: samples, medianMs: sorted[2] }));
  }
} finally {
  if (main && clipboard !== undefined) {
    const current = await invoke(main, 'plugin:clipboard-manager|read_text').catch(() => null);
    if (current === lastMarker) await invoke(main, 'plugin:clipboard-manager|write_text', { text: clipboard });
  }
  receiver?.kill();
  await browser?.close();
  if (app.exitCode === null) app.kill();
  await fs.rm(temp, { recursive: true, force: true });
}
