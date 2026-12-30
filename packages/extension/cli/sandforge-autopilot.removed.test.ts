import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
import { noteRunBegun } from '../src/modules/audit/auditTrail.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { describeContacts } from '../src/test/describedContacts.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { auditCliRun } from './auditTrail.js';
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
  let stderr: string;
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
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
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
    await keeper.insert('Account', [{ Name: 'One' }], created('Account', fakeId('001', 1)));
    await keeper.insert('Contact', [{ LastName: 'One' }], created('Contact', fakeId('003', 1)));
    await keeper.update('Account', [{ Id: fakeId('001', 1), Phone: '1' }], async () => [
      { id: fakeId('001', 1), success: true, errors: [] },
    ]);
    expect(await keeper.end({ status: 'success' })).toBeUndefined();

    await main(['node', 'sandforge-sync.ts', '--remove', keeper.file, '--target', 'TGT', '--json']);

    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 2 } });
    // It has neither saved configuration, store nor delta: told of them, whoever
    // read it looked for a --store no Autopilot run was made with.
    expect(stderr).not.toMatch(/configuration|--store|delta/);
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
    ).toEqual({});
    expect(count).not.toHaveBeenCalled();
  });

  describe('when no answer came for a call of its', () => {
    const NAMES = ['Copied One', 'Copied Two', 'Copied Three'];
    const RUN = { action: 'autopilot_execute', orgId: ORG_ID, operationId: RUN_ID } as const;
    /** When the run wrote: an hour ago, past any answer its call may still have. */
    let ranAt: number;
    let keeper: AutopilotRunKeeper;

    beforeEach(() => {
      ranAt = Date.now() - 3_600_000;
      vi.useFakeTimers({ toFake: ['Date'], now: ranAt });
      vi.stubEnv('SANDFORGE_JOURNAL_DIR', mkdtempSync(join(tmpdir(), 'autopilot-cut-')));
      vi.mocked(process.exit).mockImplementation((() => undefined) as never);
      // A sweep reads and counts through the connection, as the removal does.
      vi.mocked(makeConn).mockReturnValue({
        version: org.version,
        query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? { records: [{ Id: ORG_ID, IsSandbox: true }] }
            : org.query(soql, options),
        ),
        queryMore: (url: string) => org.queryMore(url),
        request: (request: Parameters<MemoryRemovalOrg['request']>[0]) => org.request(request),
      } as unknown as Connection);
      keeper = new AutopilotRunKeeper(
        autopilotRuns(mkdtempSync(join(tmpdir(), 'autopilot-removed-'))),
        {
          runId: RUN_ID,
          sourceOrgId: 'SRC',
          targetOrgId: ORG_ID,
          targetAlias: 'TGT',
          targetOrganizationId: ORG_ID,
        },
      );
      keeper.runUser(MEMORY_ORG_USER);
      describeContacts(org, ['LastName']);
      noteRunBegun(RUN, 0, new Date(ranAt - 1_000));
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    /** What the org wrote of the call forty seconds on, and a contact a person typed then. */
    const wroteLate = (): void => {
      const after = new Date(ranAt + 40_000).toISOString();
      [...NAMES, 'Typed'].forEach((LastName, n) =>
        org.add(
          'Contact',
          { Id: fakeId('003', n + 1), LastName, CreatedById: MEMORY_ORG_USER },
          after,
        ),
      );
    };
    const rows = NAMES.map((LastName) => ({ LastName }));
    const left = () => org.all('Contact').map((row) => row.LastName);

    it('deletes the records of the call it was killed during, its first, by the values it sent', async () => {
      void keeper.insert('Contact', rows, () => new Promise(() => undefined));
      await vi.waitFor(() => expect(readFileSync(keeper.file, 'utf8')).toContain('"sending"'));
      // Killed there: its file names a process that runs no more.
      const lines = readFileSync(keeper.file, 'utf8');
      writeFileSync(keeper.file, lines.replace(/"writer":\{"pid":\d+/, '"writer":{"pid":4194305'));
      wroteLate();
      vi.useRealTimers();

      await main([
        ...['node', 'sandforge-sync.ts', '--remove', keeper.file],
        ...['--target', 'TGT', '--sweep', '--json'],
      ]);

      expect(left()).toEqual(['Typed']);
      expect(JSON.parse(stdout).inFlightCall).toMatchObject({ settled: true, by: 'sweep' });
      expect(process.exit).not.toHaveBeenCalled();
      expect(existsSync(keeper.file.replace(/\.ndjson$/, '.prints.json'))).toBe(false);
    });

    it('deletes those of a call the network cut, its own entry in the audit trail no other run', async () => {
      const lost = Object.assign(new Error('read ECONNRESET'), {
        name: 'FetchError',
        type: 'system',
        code: 'ECONNRESET',
      });
      await expect(keeper.insert('Contact', rows, () => Promise.reject(lost))).rejects.toBe(lost);
      vi.setSystemTime(ranAt + 60_000);
      await keeper.end({ status: 'failure' });
      auditCliRun(
        { ...RUN, module: 'autopilot', outcome: 'failure', objects: [] },
        { target: { alias: 'TGT', username: '', orgId: ORG_ID } as never },
      );
      wroteLate();
      vi.useRealTimers();

      await main([
        ...['node', 'sandforge-sync.ts', '--remove', keeper.file],
        ...['--target', 'TGT', '--sweep', '--json'],
      ]);

      expect(left()).toEqual(['Typed']);
      expect(process.exit).not.toHaveBeenCalled();
    });
  });
});
