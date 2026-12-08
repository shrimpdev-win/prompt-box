import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const config = JSON.parse(read('src-tauri/tauri.conf.json'));
const metadata = JSON.parse(execFileSync('cargo', [
  'metadata', '--manifest-path', 'src-tauri/Cargo.toml', '--no-deps', '--format-version', '1', '--locked',
], { cwd: root, encoding: 'utf8' }));
const cargoPackage = metadata.packages.find((entry) => entry.name === pkg.name);
assert.ok(cargoPackage, `Missing Cargo package: ${pkg.name}`);
assert.equal(pkg.license, 'GPL-3.0-only');
assert.equal(cargoPackage.license, 'GPL-3.0-only', 'Incorrect Cargo package license');
assert.ok(existsSync(path.join(root, 'LICENSE')), 'Missing LICENSE');
const cargoLock = read('src-tauri/Cargo.lock').match(/name = "prompt-box"\r?\nversion = "([^"]+)"/)?.[1];
for (const [name, version] of Object.entries({
  npmLock: lock.version,
  rootLock: lock.packages[''].version,
  tauri: config.version,
  cargo: cargoPackage.version,
  cargoLock,
})) {
  assert.equal(version, pkg.version, `${name} version must match package.json`);
}
assert.equal(config.identifier, 'com.promptbox.desktop');
assert.ok(config.bundle.active);
assert.ok(config.bundle.copyright?.length > 5, 'Installer needs copyright metadata');
assert.ok(config.bundle.shortDescription?.length > 10, 'Installer needs an app description');
assert.ok(config.bundle.longDescription?.length > 30, 'Installer needs a detailed description');
assert.equal(config.bundle.windows.nsis.installerIcon, 'icons/icon.ico');
assert.equal(config.bundle.windows.nsis.uninstallerIcon, 'icons/icon.ico');
assert.equal(config.bundle.windows.nsis.sidebarImage, 'icons/nsis-sidebar.bmp');
assert.equal(config.bundle.windows.nsis.headerImage, 'icons/nsis-header.bmp');
assert.equal(config.bundle.windows.nsis.uninstallerHeaderImage, 'icons/nsis-header.bmp');
assert.equal(config.bundle.windows.wix.bannerPath, 'icons/wix-banner.bmp');
assert.equal(config.bundle.windows.wix.dialogImagePath, 'icons/wix-dialog.bmp');
assert.deepEqual(config.bundle.windows.nsis.languages, ['Korean', 'English', 'SimpChinese', 'Japanese']);
assert.deepEqual([...config.bundle.windows.wix.language].sort(), ['en-US', 'ja-JP', 'ko-KR', 'zh-CN']);
assert.equal(config.bundle.windows.nsis.displayLanguageSelector, false);
assert.ok(existsSync(path.join(root, 'src-tauri', config.bundle.windows.nsis.installerHooks)));
for (const asset of [
  ...config.bundle.icon,
  config.bundle.windows.nsis.sidebarImage,
  config.bundle.windows.nsis.headerImage,
  config.bundle.windows.nsis.uninstallerHeaderImage,
  config.bundle.windows.wix.bannerPath,
  config.bundle.windows.wix.dialogImagePath,
])
  assert.ok(existsSync(path.join(root, 'src-tauri', asset)), `Missing bundle asset: ${asset}`);
console.log(`Release metadata consistent: PromptBox ${pkg.version}`);
