/**
 * `sandforge sync --remove <summary.json>` of two runs that wrote the same
 * records, taken back newest first: the second run's removal gives them back
 * the first run's values, and the first run's removal must not take that for
 * a change someone made since.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';
import { MEMORY_ORG_USER } from '../src/test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../src/test/memoryRestoreOrg.js';
import { SYNC_RUNS_DIR } from '../src/modules/sync/SyncRunCreations.js';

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
// What the target runs as a removal writes, as it reads it: nothing.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));

/** The name each run's engine writes on the account, and the ids the org made for it. */
const engine = vi.hoisted(() => ({ name: '', made: [] as string[] }));
vi.mock('../src/modules/sync/SyncOrchestrator.js', () => ({
  SyncOrchestrator: vi.fn(function (this: unknown, deps: SyncOrchestratorDeps) {
    return {
      execute: async (config: SyncConfig): Promise<SyncExecutionResult> => {
        // The engine's write of the account, through the command's own writer.
        const result = await deps.dataSync.sync(config.objects[0], [
          { Id: '001000000000090AAA', Ext__c: 'K-1', Name: engine.name },
        ]);
        // As the engine notes the records its upsert made.
        deps.creations?.note('Account', engine.made.splice(0));
        return {
          configId: config.id,
          operationId: 'op-1',
          status: 'success',
          objectResults: [result],
          totalProcessed: 1,
          totalSuccess: 1,
          totalFailed: 0,
          totalSkipped: 0,
          duration: 10,
          timestamp: new Date().toISOString(),
        };
      },
    };
  }),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { typedWord } from './invocation.js';
import { main } from './sandforge-sync.js';

const ORG_ID = '00D000000000002AAA';
const COPY = '001000000000007AAA';
const COLLEAGUE = '005000000000009AAA';

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];
const runsDir = (): string => join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', SYNC_RUNS_DIR);

let dir: string;
let stdout: string;
let stderr: string;
let target: MemoryRestoreOrg;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-summary-'));
  rmSync(runsDir(), { recursive: true, force: true });
  target = new MemoryRestoreOrg();
  vi.mocked(removalOrg).mockReturnValue(target);
  vi.mocked(makeConn).mockReturnValue({
    query: vi.fn(async (soql: string) => {
      if (soql.startsWith('SELECT Id, IsSandbox')) {
        return { records: [{ Id: ORG_ID, IsSandbox: false }], totalSize: 1, done: true };
      }
      if (soql.startsWith('SELECT OrganizationType')) {
        return { records: [{ OrganizationType: 'Developer Edition' }], totalSize: 1, done: true };
      }
      if (soql.includes('FROM Account WHERE Ext__c IN')) {
        const records = target.all('Account').map((row) => ({ ...row }));
        return { records, totalSize: records.length, done: true };
      }
      return { records: [{ Id: ORG_ID }], totalSize: 1, done: true };
    }),
    queryMore: vi.fn(),
    identity: async () => ({ user_id: MEMORY_ORG_USER }),
    sobject: vi.fn(() => ({
      describe: async () => ({
        name: 'Account',
        fields: [
          { name: 'Name', type: 'string', createable: true, queryable: true },
          { name: 'Ext__c', type: 'string', createable: true, queryable: true },
        ],
      }),
      upsert: async (batch: Array<Record<string, unknown>>) => {
        const created = target.all('Account').length === 0;
        if (created) {
          const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
          target.add('Account', { Id: COPY, ...by, ...batch[0] });
          engine.made.push(COPY);
        } else target.edit('Account', COPY, batch[0]);
        return batch.map(() => ({ id: COPY, success: true, created }));
      },
    })),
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** Run the upsert, writing `name`, and save the summary it printed. */
async function run(name: string): Promise<string> {
  engine.name = name;
  stdout = '';
  await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account:Ext__c', '--json'));
  const summary = join(dir, `${name}.json`);
  writeFileSync(summary, stdout);
  return summary;
}

/** Remove the run a summary names: how the removal ended, and what it said. */
async function remove(
  summary: string,
  ...more: string[]
): Promise<{ result: Record<string, unknown>; said: string }> {
  stdout = '';
  stderr = '';
  await main(argv('--remove', summary, '--target', 'TGT', ...more, '--json')).catch(
    (err: unknown) => {
      // A removal that leaves records ends 3, its summary printed.
      if (!(err instanceof Error && err.message === 'exit 3')) throw err;
    },
  );
  return { result: JSON.parse(stdout).result, said: stderr };
}

/** What the preview of the removal of the run a summary names prints. */
async function preview(summary: string, ...more: string[]): Promise<string> {
  stdout = '';
  await main(argv('--remove', summary, '--target', 'TGT', ...more, '--preview'));
  return stdout;
}

const minutesOn = (minutes: number): void => {
  vi.setSystemTime(Date.now() + minutes * 60_000);
};

describe('sandforge-sync --remove, two runs taken back from their summaries', () => {
  it("takes what the later run's removal gave back for the earlier run's own, and removes it", async () => {
    const first = await run('First');
    minutesOn(20);
    const second = await run('Second');
    minutesOn(10);

    expect((await remove(second)).result).toMatchObject({
      status: 'success',
      restored: [{ objectApiName: 'Account', restored: 1 }],
    });
    expect(target.all('Account')).toEqual([expect.objectContaining({ Name: 'First' })]);
    minutesOn(10);

    const { result, said } = await remove(first);
    expect(result).toMatchObject({
      status: 'success',
      objects: [{ objectApiName: 'Account', deleted: 1, keptChanged: 0 }],
    });
    expect(target.all('Account')).toEqual([]);
    expect(said).not.toContain('cannot be told here');
  });

  it("keeps a colleague's change made between the two runs, as from the runs' files", async () => {
    const first = await run('First');
    minutesOn(10);
    target.edit('Account', COPY, { Name: 'Changed by hand' }, COLLEAGUE);
    minutesOn(10);
    const second = await run('Second');
    minutesOn(10);

    expect((await remove(second)).result).toMatchObject({ status: 'success' });
    minutesOn(10);

    expect((await remove(first)).result).toMatchObject({
      objects: [{ objectApiName: 'Account', deleted: 0, keptChanged: 1 }],
    });
    expect(target.all('Account')).toEqual([expect.objectContaining({ Name: 'Changed by hand' })]);
  });

  it("says what cannot be told apart when the runs' files are not here, with the line that takes the records, which does", async () => {
    const first = await run('First');
    minutesOn(20);
    const second = await run('Second');
    // As on another machine than the one that ran them.
    rmSync(runsDir(), { recursive: true, force: true });
    minutesOn(10);

    const back = await remove(second);
    expect(back.result).toMatchObject({ status: 'success' });
    expect(back.said).toContain(
      'The 1 record(s) this removal gave back are not noted on the runs of TGT before it: ' +
        "the run's file its summary names, ",
    );
    expect(back.said).toContain(' is not on this machine. If one of those runs wrote them too');
    minutesOn(10);

    // The preview says as much of what it counts as changed, with the line of the removal it is of.
    const line = `sandforge-sync.ts --remove ${typedWord(first)} --target TGT --include-changed`;
    const previewed = await preview(first);
    expect(previewed).toContain('1 kept, changed since the run');
    expect(previewed).toContain('cannot be told here');
    expect(previewed.split('\n').some((said) => said.endsWith(line))).toBe(true);
    expect(await preview(first, '--include-changed')).not.toContain('cannot be told here');

    const kept = await remove(first);
    expect(kept.result).toMatchObject({
      objects: [{ objectApiName: 'Account', deleted: 0, keptChanged: 1 }],
    });
    expect(kept.said).toContain('cannot be told here');
    expect(kept.said).toContain(
      `sandforge-sync.ts --remove ${typedWord(first)} --target TGT --json --include-changed\n`,
    );

    expect((await remove(first, '--include-changed')).result).toMatchObject({ status: 'success' });
    expect(target.all('Account')).toEqual([]);
  });

  it('says on one line why the org would not say what its duplicate rules reported, none a command to a CI job', async () => {
    const summary = await run('First');
    minutesOn(10);
    const reads = target.query.bind(target);
    vi.spyOn(target, 'query').mockImplementation(async (soql) => {
      if (soql.includes('FROM DuplicateRecordItem')) {
        throw new Error(
          'INVALID_TYPE: No such column\n::error::from the org\n\tDuplicateRecordItem',
        );
      }
      return reads(soql);
    });

    const { said } = await remove(summary);

    expect(said).toContain(
      '(INVALID_TYPE: No such column ::error::from the org DuplicateRecordItem): the empty ',
    );
    expect(said.split('\n')).not.toContain('::error::from the org');
  });
});
