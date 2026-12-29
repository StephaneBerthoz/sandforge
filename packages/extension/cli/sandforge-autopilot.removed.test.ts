import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));

import type { SaveOutcome } from '../src/core/common/existingRecordMatch.js';
import {
  AutopilotRunKeeper,
  autopilotRuns,
  earlierAutopilotCopies,
} from '../src/modules/autopilot/autopilotRuns.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000002AAA';
const RUN_ID = 'sandforge-autopilot-1';

/*
 * The way out a second Autopilot run names first: the first one's records
 * deleted from the file it kept, by `sandforge sync --remove`.
 */
describe('the file an Autopilot run keeps, given to sandforge sync --remove', () => {
  let stdout: string;
  let org: MemoryRemovalOrg;

  beforeEach(() => {
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: true }], totalSize: 1 }
          : { records: [{ Id: ORG_ID }], totalSize: 1 },
      ),
      queryMore: vi.fn(),
      identity: async () => ({ user_id: fakeId('005', 7) }),
    } as unknown as Connection);
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deletes what the run created, those its second pass wrote again too, and the next run finds none', async () => {
    const runs = autopilotRuns(mkdtempSync(join(tmpdir(), 'autopilot-removed-')));
    const keeper = new AutopilotRunKeeper(runs, {
      runId: RUN_ID,
      sourceOrgId: 'SRC',
      targetOrgId: ORG_ID,
      targetAlias: 'TGT',
      targetOrganizationId: ORG_ID,
    });
    const created = (objectApiName: string, id: string) => async (): Promise<SaveOutcome[]> => {
      org.add(objectApiName, { Id: id }, new Date().toISOString());
      return [{ id, success: true, errors: [] }];
    };
    await keeper.insert('Account', 1, created('Account', fakeId('001', 1)));
    await keeper.insert('Contact', 1, created('Contact', fakeId('003', 1)));
    await keeper.update('Account', 1, async () => [
      { id: fakeId('001', 1), success: true, errors: [] },
    ]);
    expect(await keeper.end({ status: 'success' })).toBeUndefined();

    await main(['node', 'sandforge-sync.ts', '--remove', keeper.file, '--target', 'TGT', '--json']);

    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 2 } });
    expect(org.all('Account')).toEqual([]);
    expect(org.all('Contact')).toEqual([]);
    const count = vi.fn(async (_object: string, ids: readonly string[]) => ids.length);
    expect(
      await earlierAutopilotCopies(
        runs,
        { source: 'SRC', target: ORG_ID, takeBack: () => '' },
        ['Account', 'Contact'],
        ['Account'],
        count,
      ),
    ).toBeUndefined();
    expect(count).not.toHaveBeenCalled();
  });
});
