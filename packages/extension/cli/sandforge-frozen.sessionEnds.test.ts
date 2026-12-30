import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

import { EnvWorld } from './testing/envWorld.js';
import { freezeDataset } from './testing/frozenDataset.js';

/*
 * `sandforge-frozen load` into an org that ends its session at the last call
 * of the load: the command's own `main` and the panel's handler on the memory
 * org. What the load wrote before it is in the org, and the command says it
 * per object, with the line that deletes it.
 */

let dir: string;
let config: string;
let journalBefore: string | undefined;
let world: EnvWorld;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-session-'));
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
  const datasetDir = await freezeDataset(join(dir, 'dataset'), {
    accounts: 3,
    perAccount: 1,
    mark: 'cut',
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
  world = new EnvWorld({ scratch: true });
});

afterEach(() => {
  if (journalBefore === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** The org answers a call that creates contacts by the end of its session. */
function endTheSessionAtTheContacts(): void {
  world.onCreate = (objectApiName) => {
    if (objectApiName !== 'Contact') return;
    throw Object.assign(new Error('Session expired or invalid'), {
      errorCode: 'INVALID_SESSION_ID',
    });
  };
}

const frozen = (step: string, ...flags: string[]) =>
  world.runner(
    'sandforge-frozen',
    [step, '--config', config, '--target', 'TGT', ...flags, '--yes'],
    new AbortController().signal,
  );

describe('load into an org that ends its session at the last call', () => {
  it('says per object what it created before, and the line that deletes it, which does: exit 1, then 0', async () => {
    endTheSessionAtTheContacts();

    const loaded = await frozen('load');

    expect(loaded.code).toBe(1);
    expect(world.records('Account')).toHaveLength(3);
    const said = loaded.stdout + loaded.stderr;
    expect(said).toContain('before the load ended, it had written this:\n  Account: 3 inserted\n');
    expect(said).toMatch(/^To delete what it created: .* remove --config .* --target TGT$/m);

    world.onCreate = undefined;
    const removed = await frozen('remove');
    expect(removed.code, removed.stdout + removed.stderr).toBe(0);
    expect(world.records('Account')).toHaveLength(0);
  });

  it('answers with --json the same counts, how it ended, and the mapping a removal reads', async () => {
    endTheSessionAtTheContacts();

    const loaded = await frozen('load', '--json');

    expect(loaded.code).toBe(1);
    const answer = JSON.parse(loaded.stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({
      status: 'failure',
      objects: [
        { objectApiName: 'Account', inserted: 3 },
        { objectApiName: 'Contact', inserted: 0, notSent: 3 },
      ],
    });
    expect(readFileSync(String(answer['mapping']), 'utf8')).toContain('Account-000001');
    expect(loaded.stderr).toContain('To delete what it created: ');
  });
});
