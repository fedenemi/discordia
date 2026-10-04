import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixtureDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '__fixtures__',
  'unread-live-v1',
);

/** Read vendored wire examples without changing the shared TypeScript config. */
export function wireFixture(path: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(resolve(fixtureDirectory, path), 'utf8'),
  ) as Record<string, unknown>;
}
