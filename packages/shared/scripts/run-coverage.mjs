import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vitest = resolve(packageRoot, '../../node_modules/vitest/vitest.mjs');
const blobDirectory = resolve(packageRoot, '.vitest/blob');
const shards = 3;

rmSync(blobDirectory, { recursive: true, force: true });

const run = (args) => {
  const result = spawnSync(process.execPath, [vitest, ...args], {
    cwd: packageRoot,
    env: process.env,
    stdio: 'inherit',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const shardCoverageArgs = [
  'run',
  '--coverage',
  '--reporter=blob',
  '--coverage.thresholds.statements=0',
  '--coverage.thresholds.branches=0',
  '--coverage.thresholds.functions=0',
  '--coverage.thresholds.lines=0',
];

for (let index = 1; index <= shards; index += 1) {
  run([...shardCoverageArgs, `--shard=${index}/${shards}`]);
}

run(['run', '--coverage', '--merge-reports=.vitest/blob']);
