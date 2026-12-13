import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeSyncRunCreations, readRunFile } from './SyncRunCreations.js';

/**
 * The folder a run of the command line kept its saved configuration in, as
 * its file's first line keeps it (`SyncRunHead.configStore`): what the line
 * `audit --left` gives to take the run back names as `--store`. The file
 * named none, and that line, run as it was, left the links of the records it
 * deleted in the store.
 */

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ORG = fakeId('00D', 1);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-config-store-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A run of a saved configuration, recorded in `dir` with one account created. */
async function recorded(configStore?: string): Promise<string> {
  const runs = nodeSyncRunCreations(dir);
  const recorder = runs.recorder({
    runId: 'sandforge-sync-1',
    configId: 'cfg-accounts',
    configName: 'Accounts',
    sourceOrgId: 'SRC',
    targetOrgId: ORG,
    targetAlias: 'TGT',
    targetOrganizationId: ORG,
    ...(configStore !== undefined ? { configStore } : {}),
  });
  recorder.note('Account', [fakeId('001', 1)]);
  await recorder.end({ status: 'success' });
  return runs.pathOf('sandforge-sync-1');
}

describe('the folder of a saved configuration, in the file of its run', () => {
  it('keeps the folder the run was given, read back by the file and by the store', async () => {
    const store = join(dir, 'kept elsewhere');
    const file = await recorded(store);

    expect(readRunFile(readFileSync(file, 'utf8'))?.configStore).toBe(store);
    const [run] = await nodeSyncRunCreations(dir).list();
    expect(run?.configStore).toBe(store);
  });

  it('names none for a run given none', async () => {
    const file = await recorded();

    expect(readRunFile(readFileSync(file, 'utf8'))).not.toHaveProperty('configStore');
  });

  it('drops a folder that does not read, and keeps the line, which takes the run back', async () => {
    const file = await recorded(join(dir, 'store'));
    const [head, ...rest] = readFileSync(file, 'utf8').split('\n');
    const line = JSON.parse(head ?? '{}') as { run: Record<string, unknown> };
    line.run['configStore'] = 42;
    writeFileSync(file, [JSON.stringify(line), ...rest].join('\n'));

    const read = readRunFile(readFileSync(file, 'utf8'));
    expect(read?.configStore).toBeUndefined();
    expect(read?.created).toEqual([{ objectApiName: 'Account', ids: [fakeId('001', 1)] }]);
  });
});
