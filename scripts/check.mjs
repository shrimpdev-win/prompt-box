import { spawnSync } from 'node:child_process';

// Invoke npm through Node: also works when Windows paths contain spaces or
// the developer uses Bash as npm's script shell.
for (const script of ['catalog:check', 'check:release', 'check:locales', 'test', 'test:rust', 'test:e2e']) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', script], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
