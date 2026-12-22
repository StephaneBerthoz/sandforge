/**
 * `sandforge-frozen` run from a folder no repository holds, as a terminal
 * opened on the home folder and a container's step are: a load, its
 * verification and its removal, each the command's own `main` through the
 * Load tab's handler into the memory org of `testing/envWorld.ts`, the records
 * counted in the org. Each ended there on "No repository root found above …".
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { main } from './sandforge-frozen.js';
import { EnvWorld } from './testing/envWorld.js';
import { freezeDataset } from './testing/frozenDataset.js';

let dir: string;
let config: string;
let said: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-no-repo-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  const datasetDir = await freezeDataset(join(dir, 'dataset'), {
    accounts: 2,
    perAccount: 1,
    mark: 'desktop',
  });
  config = join(dir, 'frozen.json');
  writeFileSync(
    config,
    JSON.stringify({
      rootObject: 'Account',
      axes: [],
      edgeCases: [],
      sasDir: join(dir, 'sas'),
      datasetDir,
    }),
  );
  mkdirSync(join(dir, 'desktop'));
  vi.spyOn(process, 'cwd').mockReturnValue(join(dir, 'desktop'));
  said = '';
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((chunk: string | Uint8Array) => {
      said += String(chunk);
      return true;
    });
  }
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}: ${said}`);
  }) as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** One step of the command into TGT, as a script runs it; its exit code. */
async function step(...args: string[]): Promise<number> {
  said = '';
  process.exitCode = undefined;
  await main(['node', 'sandforge-frozen.ts', ...args, '--config', config, '--target', 'TGT']);
  return Number(process.exitCode ?? 0);
}

it('loads a dataset, verifies it and takes it back', async () => {
  const world = new EnvWorld();

  expect(await step('load', '--yes'), said).toBe(0);
  expect(world.records('Account')).toHaveLength(2);
  expect(world.records('Contact')).toHaveLength(2);

  expect(await step('verify'), said).toBe(0);

  expect(await step('remove', '--yes'), said).toBe(0);
  expect(world.records('Account')).toEqual([]);
  expect(world.records('Contact')).toEqual([]);
});
