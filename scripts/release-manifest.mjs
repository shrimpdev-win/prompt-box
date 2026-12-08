import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

const root = path.resolve(import.meta.dirname, '..');
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const { values } = parseArgs({
  options: {
    'with-msi': { type: 'boolean' },
    'stage-dir': { type: 'string' },
  },
});
const stageDir = values['stage-dir'];
if (stageDir !== undefined) await mkdir(stageDir);
const stem = `PromptBox_${version}`;
const artifacts = [[`nsis/${stem}_x64-setup.exe`, `${stem}-manifest.json`]];
if (values['with-msi']) {
  const config = JSON.parse(await readFile(path.join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  for (const language of config.bundle.windows.wix.language) {
    const name = `${stem}_x64_${language}`;
    artifacts.push([`msi/${name}.msi`, `${name}-manifest.json`]);
  }
}

for (const [installer, manifestName] of artifacts) {
  const artifact = `src-tauri/target/release/bundle/${installer}`;
  const file = path.join(root, artifact);
  const info = await stat(file);
  const data = await readFile(file);
  const filename = path.basename(file);
  const sha256 = createHash('sha256').update(data).digest('hex');
  const manifest = { version, artifact, bytes: data.length, sha256, builtAt: info.mtime.toISOString() };
  const manifestJson = JSON.stringify(manifest, null, 2);
  const checksum = `${sha256}  ${filename}\n`;
  const directories = [path.dirname(file)];
  if (stageDir !== undefined) {
    const staged = path.join(stageDir, path.dirname(installer));
    await mkdir(staged, { recursive: true });
    await writeFile(path.join(staged, filename), data);
    directories.push(staged);
  }
  for (const directory of directories) {
    await writeFile(path.join(directory, manifestName), manifestJson + '\n');
    await writeFile(path.join(directory, filename + '.sha256'), checksum);
  }
  console.log(manifestJson);
}
