import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { nodeSeedRunCreations } from '../src/modules/seed/SeedRunCreations.js';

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
// The sweep's listing is Forge's, tested with it: here, what the preview does with it.
vi.mock('../src/modules/forge/ForgeRunSweep.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunSweep.js')>()),
  sweepParts: vi.fn(),
}));
/** What the target runs as the removal writes, as it reads it: nothing, unless a test says what. */
const automationRead = vi.fn(async (..._args: unknown[]): Promise<ForgeTargetAutomation> => ({
  objectsRead: [],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({ read: automationRead })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg, type RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { sweepParts, type SweepParts } from '../src/modules/forge/ForgeRunSweep.js';
import { SETS_TAKEN_AFTER } from '../src/modules/seed/seedRunSweep.js';
import {
  PREVIEW_UNREAD,
  main,
  parseRemoveArgs,
  removalPreviewLines,
  type SeedRemovalPreview,
} from './sandforge-seed.js';

/*
 * `--remove … --preview`: what a removal of a run would do, said and returned
 * with nothing written — to the org, or beside the summary — and nothing
 * asked. An environment's plan reads each applied run this way.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);
const C1 = fakeId('003', 1);
const C2 = fakeId('003', 2);
const COLLEAGUE = fakeId('005', 2);

const argv = (...args: string[]): string[] => ['node', 'sandforge-seed.ts', ...args];

/** A seed ten minutes ago that wrote two accounts, then two contacts under them. */
function summary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tool: 'sandforge-seed',
    target: 'TGT',
    targetOrgId: ORG_ID,
    dryRun: false,
    seed: 1234,
    startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    result: {
      operationId: 'env-demo-accounts-1',
      status: 'success',
      objectResults: [
        { objectApiName: 'Account', recordsCreated: 2, createdIds: [A1, A2], errors: [] },
        { objectApiName: 'Contact', recordsCreated: 2, createdIds: [C1, C2], errors: [] },
      ],
    },
    ...overrides,
  };
}

/** Stop at `process.exit`, with its code and what was written to stderr. */
function stubExit(): { code: () => number | undefined; stderr: () => string } {
  let code: number | undefined;
  let stderr = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error(`exit ${c}`);
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  return { code: () => code, stderr: () => stderr };
}

/** `org` with every write it could be asked for thrown, and counted. */
function readOnly(org: MemoryRemovalOrg) {
  const refused = (): never => {
    throw new Error('a preview wrote to the org');
  };
  const writes = { destroy: vi.fn(refused), bulkDestroy: vi.fn(refused), update: vi.fn(refused) };
  const session: RemovalOrg = {
    query: (soql) => org.query(soql),
    queryDeleted: (soql) => org.queryDeleted(soql),
    describe: (objectApiName) => org.describe(objectApiName),
    describeGlobal: () => org.describeGlobal(),
    serverTime: () => org.serverTime(),
    userId: () => org.userId(),
    ...writes,
  };
  return { session, writes };
}

/** A sweep that finds the tasks `ids`, and would take them. */
function wouldSweep(ids: string[]): void {
  vi.mocked(sweepParts).mockReturnValue({
    ask: async () => {},
    listing: {
      window: { from: '2026-10-01T09:59:59Z', to: '2026-10-01T10:01:05Z' },
      looked: ['Account', 'Contact', 'Task'],
      found: [
        {
          objectApiName: 'Task',
          count: ids.length,
          names: ['Welcome call'],
          classes: { made: ids.length, madeOver: 0, late: 0, untied: 0 },
        },
      ],
      unread: [],
      handWork: [],
    },
    wouldTake: new Set(ids),
    foreseen: () => ({ status: 'success', objects: [], unread: [], handWork: [] }),
  } as unknown as SweepParts);
}

afterEach(() => {
  vi.restoreAllMocks();
  // A removal that would be refused ends its preview on 1: not the next one.
  process.exitCode = undefined;
});

describe('sandforge-seed --remove --preview: the command line', () => {
  it('reads --preview, and leaves it out of a removal’s line that does not give it', () => {
    expect(parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--preview'))).toEqual(
      expect.objectContaining({ preview: true }),
    );
    expect(parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT'))).not.toHaveProperty(
      'preview',
    );
  });

  it('refuses --dry-run on a removal, naming --preview, as a removal that ignored it would delete', () => {
    const exit = stubExit();

    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--dry-run')),
    ).toThrow('exit 2');

    expect(exit.stderr()).toContain('--remove does not take --dry-run');
    expect(exit.stderr()).toContain('--preview says what the removal would do');
  });

  it('refuses --sweep-list with --preview, which reads what --sweep would delete itself', () => {
    const exit = stubExit();

    expect(() =>
      parseRemoveArgs(argv('--remove', 'run.json', '--target', 'TGT', '--preview', '--sweep-list')),
    ).toThrow('exit 2');

    expect(exit.stderr()).toContain('give --preview without it, or with --sweep');
  });

  it('reads --sweep with --preview, and what it would take beside it', () => {
    expect(
      parseRemoveArgs(
        argv('--remove', 'run.json', '--target', 'TGT', '--preview', '--sweep', '--sweep-late'),
      ),
    ).toEqual(expect.objectContaining({ preview: true, sweep: true, sweepLate: true }));
  });
});

describe('sandforge-seed --remove --preview', () => {
  let dir: string;
  let file: string;
  let org: MemoryRemovalOrg;
  let edition: string;
  let stdout: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-preview-'));
    file = join(dir, 'seed.json');
    writeFileSync(file, JSON.stringify(summary()));
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
    });
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    org.add('Contact', { Id: C1, AccountId: A1 }, at);
    org.add('Contact', { Id: C2, AccountId: A2 }, at);
    org.add('User', { Id: COLLEAGUE, Name: 'A colleague' }, at);
    edition = 'Developer Edition';
    vi.mocked(removalOrg).mockReturnValue(org);
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
          : { records: [{ OrganizationType: edition }] },
      ),
    } as unknown as Connection);
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    automationRead.mockClear();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([['--preview'], ['--include-changed']])(
    'names View Setup and Configuration, %s, for an org whose user may not read its Organization record',
    async (flag) => {
      vi.mocked(makeConn).mockReturnValue({
        query: vi.fn(async () => {
          throw Object.assign(new Error("sObject type 'Organization' is not supported."), {
            errorCode: 'INVALID_TYPE',
          });
        }),
      } as unknown as Connection);

      await expect(
        main(argv('--remove', file, '--target', 'TGT', flag, '--json')),
      ).rejects.toMatchObject({
        code: 'ORG_UNTYPED',
        message: expect.stringMatching(
          /^TGT would not show its Organization record .* View Setup and Configuration permission/,
        ),
      });
      expect(org.deletes).toEqual([]);
    },
  );

  describe('of a run of the page, whose file names its org by its Organization Id alone', () => {
    let runFile: string;

    beforeEach(async () => {
      const store = nodeSeedRunCreations(dir);
      await store.record({
        runId: 'seed-of-the-page',
        targetOrgId: ORG_ID,
        startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
        status: 'success',
        objectResults: [
          { objectApiName: 'Account', createdIds: [A1, A2] },
          { objectApiName: 'Contact', createdIds: [C1, C2] },
        ],
      });
      runFile = store.pathOf('seed-of-the-page');
    });

    it('reads what its removal would take from the org the alias reaches, as its docs say, and takes it', async () => {
      await main(argv('--remove', runFile, '--target', 'TGT', '--preview', '--json'));

      expect(process.exitCode).toBeUndefined();
      expect(JSON.parse(stdout)).toMatchObject({ preview: { planned: 4 } });
      expect(org.deletes).toEqual([]);

      await main(argv('--remove', runFile, '--target', 'TGT', '--json'));

      expect(org.deletes.flatMap(({ ids }) => ids).sort()).toEqual([A1, A2, C1, C2]);
    });

    it('takes it back from a sandbox refreshed since it was registered, and names the page when the file has the registered Id alone', async () => {
      const REGISTERED = '00D000000000008AAA';
      const store = nodeSeedRunCreations(dir);
      const kept = async (runId: string, names: { targetOrganizationId?: string }) => {
        const startedAt = new Date(Date.now() - 11 * 60_000).toISOString();
        const run = { runId, targetOrgId: REGISTERED, startedAt };
        await store.recorder({ ...run, ...names }).end({
          ...run,
          finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
          status: 'success',
          objectResults: [{ objectApiName: 'Contact', createdIds: [C1] }],
        });
        return store.pathOf(runId);
      };
      const now = await kept('seed-now', { targetOrganizationId: ORG_ID });
      await main(argv('--remove', now, '--target', 'TGT', '--json'));
      expect(org.deletes.flatMap(({ ids }) => ids)).toEqual([C1]);

      const before = await kept('seed-before', {});
      const exit = stubExit();
      await expect(
        main(argv('--remove', before, '--target', 'TGT', '--preview', '--json')),
      ).rejects.toThrow('exit 1');
      expect(exit.stderr()).toContain(
        `refused (OTHER_ORG): TGT is not the org the run wrote to (${REGISTERED}): its records ` +
          'are read in that org only. Nothing of the run was read. The panel made this run, and ' +
          'its file names the org by the Id it was registered with: if TGT is that sandbox, ' +
          'refreshed before the run, delete what the run created under History on the Seed page.',
      );
    });

    it('refuses the alias of another org, by the Id the file names, with nothing deleted', async () => {
      vi.mocked(makeConn).mockReturnValue({
        query: vi.fn(async (soql: string) =>
          soql.startsWith('SELECT Id, IsSandbox')
            ? { records: [{ Id: '00D000000000009AAA', IsSandbox: false }] }
            : { records: [{ OrganizationType: edition }] },
        ),
      } as unknown as Connection);
      const exit = stubExit();

      await expect(
        main(argv('--remove', runFile, '--target', 'OTHER', '--preview', '--json')),
      ).rejects.toThrow('exit 1');

      expect(exit.stderr()).toContain(`OTHER is not the org the run wrote to (${ORG_ID})`);
      expect(org.deletes).toEqual([]);
    });
  });

  it('prints what a removal would do, per object, and writes nothing, to the org or beside the summary', async () => {
    const { session, writes } = readOnly(org);
    vi.mocked(removalOrg).mockReturnValue(session);
    // The account's delete clears the contact's lookup and restamps it as the
    // user who deleted it; the colleague's change comes after.
    org.trash('Account', A2);
    org.edit('Contact', C2, { Title: 'Changed since' }, COLLEAGUE);

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    expect(writes.destroy).not.toHaveBeenCalled();
    expect(writes.bulkDestroy).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
    expect(org.deletes).toEqual([]);
    expect(existsSync(join(dir, 'seed.removals.json'))).toBe(false);
    const answer = JSON.parse(stdout) as Record<string, unknown>;
    expect(answer).toEqual({
      tool: 'sandforge-seed',
      action: 'remove-preview',
      summary: file,
      target: 'TGT',
      includeChanged: false,
      preview: {
        planned: 4,
        objects: [
          expect.objectContaining({
            objectApiName: 'Contact',
            planned: 2,
            toDelete: 1,
            changedSince: 1,
            keptChanged: 1,
            changedBy: { [COLLEAGUE]: 1 },
          }),
          expect.objectContaining({
            objectApiName: 'Account',
            planned: 2,
            toDelete: 1,
            alreadyGone: 1,
          }),
        ],
        userNames: { [COLLEAGUE]: 'A colleague' },
      },
      refusals: [],
      refusalCodes: [],
      notes: [PREVIEW_UNREAD],
      apiRequests: { sent: expect.any(Number) },
      elapsedMs: expect.any(Number),
    });
    // Asked what fires as a removal would delete, as the removal asks.
    expect(automationRead).toHaveBeenCalledWith('TGT', ['Contact', 'Account']);
  });

  it('reads what fires on the duplicate record sets a removal takes of a run whose summary keeps the user it wrote as', async () => {
    const kept = summary();
    writeFileSync(
      file,
      JSON.stringify({
        ...kept,
        result: { ...(kept.result as Record<string, unknown>), runUserId: fakeId('005', 1) },
      }),
    );

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    expect(automationRead).toHaveBeenCalledWith('TGT', [
      'Contact',
      'Account',
      'DuplicateRecordSet',
    ]);
  });

  describe('of a run a duplicate rule of the target made a set of', () => {
    const SET = fakeId('0GK', 1);

    beforeEach(() => {
      org = new MemoryRemovalOrg({
        Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
        Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
        DuplicateRecordSet: [
          {
            childSObject: 'DuplicateRecordItem',
            field: 'DuplicateRecordSetId',
            cascadeDelete: true,
          },
        ],
      });
      const at = new Date(Date.now() - 10 * 60_000).toISOString();
      org.add('Account', { Id: A1 }, at);
      org.add('Account', { Id: A2 }, at);
      org.add('Contact', { Id: C1, AccountId: A1 }, at);
      org.add('Contact', { Id: C2, AccountId: A2 }, at);
      org.add('DuplicateRecordSet', { Id: SET, LastModifiedById: MEMORY_ORG_USER }, at);
      org.add(
        'DuplicateRecordItem',
        { Id: fakeId('0GL', 1), RecordId: C1, DuplicateRecordSetId: SET },
        at,
      );
      vi.mocked(removalOrg).mockReturnValue(org);
    });

    /** The run's file, as the run keeps it, with the user it wrote as. */
    async function keptRunFile(runId: string): Promise<string> {
      const runs = nodeSeedRunCreations(join(dir, 'journal'));
      await runs.record({
        runId,
        targetOrgId: 'TGT',
        startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
        status: 'success',
        objectResults: [
          { objectApiName: 'Account', createdIds: [A1, A2] },
          { objectApiName: 'Contact', createdIds: [C1, C2] },
        ],
        runUserId: MEMORY_ORG_USER,
      });
      return runs.pathOf(runId);
    }

    const setOf = (answer: { preview: SeedRemovalPreview }) =>
      answer.preview.objects.find((o) => o.objectApiName === 'DuplicateRecordSet');

    it('counts the set among what it would delete, as the removal then deletes it', async () => {
      // Run for real: "Lead: 2 to delete of 2", and the removal that followed
      // deleted the set too.
      const kept = summary();
      writeFileSync(
        file,
        JSON.stringify({
          ...kept,
          result: { ...(kept.result as Record<string, unknown>), runUserId: MEMORY_ORG_USER },
        }),
      );

      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

      const answer = JSON.parse(stdout) as { preview: SeedRemovalPreview };
      expect(setOf(answer)).toMatchObject({ planned: 1, toDelete: 1 });
      // Its total is the sum of its lines, the set's among them: run for
      // real, it said 2 planned beside lines that counted 3 deletes.
      expect(answer.preview.planned).toBe(5);
    });

    it('reads the user the run wrote as from the run file its summary names, when the summary says none', async () => {
      // Run for real, a summary printed without the user read the run's
      // objects alone: "nothing fires on the 1 object(s)", the set unread.
      writeFileSync(
        file,
        JSON.stringify(summary({ runFile: await keptRunFile('env-demo-accounts-1') })),
      );

      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

      expect(automationRead).toHaveBeenCalledWith('TGT', [
        'Contact',
        'Account',
        'DuplicateRecordSet',
      ]);
      expect(setOf(JSON.parse(stdout) as { preview: SeedRemovalPreview })).toMatchObject({
        toDelete: 1,
      });
    });

    it('takes no user from a run file of another run', async () => {
      writeFileSync(file, JSON.stringify(summary({ runFile: await keptRunFile('another-run') })));

      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

      // Not taken by the removal as a copy of its records, with the user: by
      // the pass after its deletes, as of a run that kept none.
      expect(
        setOf(JSON.parse(stdout) as { preview: SeedRemovalPreview })?.platformCopies,
      ).toBeUndefined();
      expect(automationRead).toHaveBeenCalledWith('TGT', [
        'Contact',
        'Account',
        'DuplicateRecordSet',
      ]);
    });

    it('counts, of a run whose summary names no user, the set the pass after its deletes takes once they leave it empty', async () => {
      // The removal that followed deleted the set, "DuplicateRecordSet 1
      // deleted of 1", where the preview had counted the run's records alone.
      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

      const answer = JSON.parse(stdout) as { preview: SeedRemovalPreview };
      expect(setOf(answer)).toMatchObject({ planned: 1, toDelete: 1 });
      expect(setOf(answer)?.platformCopies).toBeUndefined();
      expect(answer.preview.objects.at(-1)?.objectApiName).toBe('DuplicateRecordSet');
      expect(answer.preview.planned).toBe(5);
    });

    it('counts a set by each record it names, as the preview sends or keeps it, and none that names a record of no run', async () => {
      // Judged by object, the set of the contact the removal sends was one it
      // "may" take, as it keeps the other contact, changed since the run.
      const OTHER_SET = fakeId('0GK', 2);
      const THIRD_SET = fakeId('0GK', 3);
      const at = new Date(Date.now() - 10 * 60_000).toISOString();
      // C2 changed since the run: kept, unless included; its set stays then.
      org.add('DuplicateRecordSet', { Id: OTHER_SET, LastModifiedById: MEMORY_ORG_USER }, at);
      org.add(
        'DuplicateRecordItem',
        { Id: fakeId('0GL', 2), RecordId: C2, DuplicateRecordSetId: OTHER_SET },
        at,
      );
      org.edit('Contact', C2, { Title: 'Changed since' }, COLLEAGUE);
      // This one also names a contact the run did not write: it stays.
      org.add('DuplicateRecordSet', { Id: THIRD_SET, LastModifiedById: MEMORY_ORG_USER }, at);
      org.add('Contact', { Id: fakeId('003', 9) }, at);
      for (const [n, record] of [
        [3, C1],
        [4, fakeId('003', 9)],
      ] as const) {
        org.add(
          'DuplicateRecordItem',
          { Id: fakeId('0GL', n), RecordId: record, DuplicateRecordSetId: THIRD_SET },
          at,
        );
      }

      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

      const set = setOf(JSON.parse(stdout) as { preview: SeedRemovalPreview });
      expect(set).toMatchObject({ planned: 1, toDelete: 1 });
      expect(set?.reasons).toEqual([SETS_TAKEN_AFTER]);
    });

    it('counts, of a run whose summary keeps its user, the sets the pass after its deletes takes beyond those the removal takes itself, on a last line', async () => {
      // A set the target's rules made once the run was over, outside its
      // window: the removal takes it not, and the pass after its deletes
      // took it once they left it empty, which the preview never counted.
      const kept = summary();
      writeFileSync(
        file,
        JSON.stringify({
          ...kept,
          result: { ...(kept.result as Record<string, unknown>), runUserId: MEMORY_ORG_USER },
        }),
      );
      const LATER_SET = fakeId('0GK', 4);
      const now = new Date().toISOString();
      org.add('DuplicateRecordSet', { Id: LATER_SET, LastModifiedById: MEMORY_ORG_USER }, now);
      org.add(
        'DuplicateRecordItem',
        { Id: fakeId('0GL', 5), RecordId: C2, DuplicateRecordSetId: LATER_SET },
        now,
      );

      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

      const answer = JSON.parse(stdout) as { preview: SeedRemovalPreview };
      const sets = answer.preview.objects.filter((o) => o.objectApiName === 'DuplicateRecordSet');
      // The removal's own, as a copy of the run's records, then the pass's.
      expect(sets).toEqual([
        expect.objectContaining({ planned: 1, toDelete: 1, platformCopies: 1 }),
        expect.objectContaining({ planned: 1, toDelete: 1, reasons: [SETS_TAKEN_AFTER] }),
      ]);
      expect(answer.preview.objects.at(-1)).toBe(sets[1]);
      expect(answer.preview.planned).toBe(6);
    });

    it('reads what fires on the set the removal’s pass takes once its deletes leave it empty, of a run whose summary names no user', async () => {
      // Said as the removal says it before its first delete: read on the
      // run's objects alone, the preview said nothing fires, and the removal
      // that followed was refused for the trigger on the sets.
      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

      expect(automationRead).toHaveBeenCalledWith('TGT', [
        'Contact',
        'Account',
        'DuplicateRecordSet',
      ]);
    });
  });

  it('lists with --sweep what the sweep would delete, and reads what fires on its objects with the run’s', async () => {
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    wouldSweep([fakeId('00T', 1), fakeId('00T', 2)]);
    // A trigger on the tasks the sweep deletes, read only when asked for them.
    automationRead.mockImplementation(async (...args: unknown[]) => ({
      objectsRead: [],
      objects: (args[1] as string[]).includes('Task')
        ? [
            {
              objectApiName: 'Task',
              flows: [],
              triggers: [{ name: 'TaskGuard', events: ['beforeDelete'] }],
            },
          ]
        : [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 1,
    }));
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--sweep', '--json'));

    const answer = JSON.parse(stdout) as { refusals: string[]; sweepListing?: unknown };
    expect(answer.sweepListing).toMatchObject({ found: [{ objectApiName: 'Task', count: 2 }] });
    expect(answer.refusals).toEqual([
      expect.stringContaining('TGT runs automation on the records this removal deletes'),
    ]);
    expect(answer.refusals[0]).toContain('TaskGuard');
    expect(automationRead).toHaveBeenLastCalledWith('TGT', ['Contact', 'Account', 'Task']);
    expect(stderr).toContain(
      'it found 2 record(s) and would delete 2 of them, children first; per object, all it found:',
    );
    expect(org.deletes).toEqual([]);
    automationRead.mockReset();
    vi.unstubAllEnvs();
  });

  it('counts a record kept for one the automation made, and to delete once a sweep takes that one', async () => {
    const task = fakeId('00T', 1);
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }],
      Contact: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
    });
    const at = new Date(Date.now() - 10 * 60_000 - 30_000).toISOString();
    for (const Id of [A1, A2]) org.add('Account', { Id }, at);
    for (const [Id, AccountId] of [
      [C1, A1],
      [C2, A2],
    ]) {
      org.add('Contact', { Id, AccountId }, at);
    }
    // Made as the run wrote its contact, then changed: a removal without a sweep leaves it.
    const made = { CreatedById: MEMORY_ORG_USER, CreatedDate: at };
    org.add('Task', { Id: task, WhoId: C1, ...made }, new Date(Date.now() - 60_000).toISOString());
    vi.mocked(removalOrg).mockReturnValue(org);
    const { result } = summary() as { result: Record<string, unknown> };
    writeFileSync(
      file,
      JSON.stringify(summary({ result: { ...result, runUserId: MEMORY_ORG_USER } })),
    );
    const contacts = async (...more: string[]) => {
      stdout = '';
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json', ...more));
      const answer = JSON.parse(stdout) as {
        preview: { objects: Array<{ objectApiName: string }> };
        notes: string[];
      };
      const line = answer.preview.objects.find((o) => o.objectApiName === 'Contact');
      return { line, notes: answer.notes };
    };

    const alone = await contacts();
    expect(alone.line).toMatchObject({ toDelete: 1, keptDependents: 1, heldBy: ['Task'] });
    expect(alone.notes[0]).toContain('--sweep would delete');

    wouldSweep([task]);
    const swept = await contacts('--sweep');
    expect(swept.line).toMatchObject({ toDelete: 2, keptDependents: 0 });
    expect(swept.notes).toEqual([PREVIEW_UNREAD]);
    expect(org.deletes).toEqual([]);
  });

  it('says what a removal would be refused for, asks nothing, and exits 1 as that removal would', async () => {
    automationRead.mockResolvedValueOnce({
      objectsRead: ['Account', 'Contact'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountCleanup', events: ['beforeDelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 3,
    });
    org.undeletable.add('Account');
    edition = 'Enterprise Edition';
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    const exit = vi.spyOn(process, 'exit');

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    // It ended on 0, and the same line without --preview was refused.
    expect(exit).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    const answer = JSON.parse(stdout) as {
      refusals: string[];
      refusalCodes?: string[];
      preview: SeedRemovalPreview;
    };
    expect(answer.refusals).toEqual([
      expect.stringContaining('TGT is a production org'),
      expect.stringContaining('TGT runs automation on the records this removal deletes'),
      expect.stringContaining(
        'may not delete the records of Account (2 records) in TGT: a removal stops before its ' +
          'first delete, unless given --leave-undeletable',
      ),
    ]);
    // Beside the words, in their order, the code a removal is refused with for
    // each: the words alone, a pipeline could not tell them apart.
    expect(answer.refusalCodes).toEqual([
      'PRODUCTION_TARGET',
      'AUTOMATION_NOT_ACCEPTED',
      'UNDELETABLE_NOT_LEFT',
    ]);
    expect(answer.preview.undeletable).toEqual([{ objectApiName: 'Account', records: 2 }]);
    expect(answer.preview.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      undeletable: 2,
      toDelete: 0,
    });
    // The lines a removal says before its first delete, on stderr with --json.
    expect(stderr).toContain('  Account: before delete: Apex trigger AccountCleanup');
    // And each refusal, with what answers it: they were in the JSON alone.
    for (const [index, code] of (answer.refusalCodes ?? []).entries()) {
      expect(stderr).toContain(
        `a removal would be refused (${code}): ${answer.refusals[index].slice(0, 40)}`,
      );
    }
    expect(stderr).toContain('unless given --leave-undeletable');
    expect(org.deletes).toEqual([]);
  });

  it('drops a refusal the line lifts: --accept-automation, --leave-undeletable', async () => {
    automationRead.mockResolvedValueOnce({
      objectsRead: ['Account'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountCleanup', events: ['beforeDelete'] }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 3,
    });
    org.undeletable.add('Account');
    vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);

    await main(
      argv(
        '--remove',
        file,
        '--target',
        'TGT',
        '--preview',
        '--accept-automation',
        '--leave-undeletable',
        '--json',
      ),
    );

    expect(JSON.parse(stdout)).toMatchObject({ refusals: [], refusalCodes: [] });
    // The removal leaves the accounts, and ends partial.
    expect(process.exitCode).toBe(3);
  });

  it('ends as the removal that follows it, a contact changed since kept, its last line saying so', async () => {
    org.edit('Contact', C2, { Title: 'Changed since' }, COLLEAGUE);

    await main(argv('--remove', file, '--target', 'TGT', '--preview'));

    expect(process.exitCode).toBe(3);
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'a removal now would end partial, exit 3: 1 record(s) would stay (Contact: 1 kept, changed ' +
        'since the run)',
    );
    process.exitCode = undefined;

    const exit = stubExit();
    await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 3');

    expect(exit.code()).toBe(3);
    // The one it said, and that one alone: the lookup at the accounts deletes nothing with them.
    expect(org.all('Contact')).toHaveLength(1);
    expect(org.all('Account')).toEqual([]);
  });

  it('ends on 3 when its sweep would leave some of what it is asked to take, and says which', async () => {
    const task = fakeId('00T', 1);
    wouldSweep([task]);
    const parts = vi.mocked(sweepParts).getMockImplementation()?.({} as never, {} as never, {
      includeChanged: false,
      removalSpans: [],
    });
    vi.mocked(sweepParts).mockReturnValue({
      ...parts,
      foreseen: () => ({
        status: 'partial',
        objects: [{ objectApiName: 'Task', keptChanged: 1, refused: 0 }],
        unread: [],
      }),
    } as unknown as SweepParts);

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--sweep'));

    expect(process.exitCode).toBe(3);
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'a removal now would end partial, exit 3: 1 record(s) its sweep finds would stay (Task: 1 ' +
        'kept, changed since the run)',
    );
  });

  it('counts the records changed since to delete with --include-changed', async () => {
    org.edit('Contact', C2, { Title: 'Changed since' }, COLLEAGUE);

    await main(
      argv('--remove', file, '--target', 'TGT', '--preview', '--include-changed', '--json'),
    );

    const answer = JSON.parse(stdout) as { includeChanged: boolean; preview: SeedRemovalPreview };
    expect(answer.includeChanged).toBe(true);
    expect(answer.preview.objects[0]).toMatchObject({
      objectApiName: 'Contact',
      toDelete: 2,
      keptChanged: 0,
      changedSince: 1,
    });
    expect(org.deletes).toEqual([]);
  });

  it('refuses an org that is not the one the run wrote to, exit 1, reading none of the run', async () => {
    writeFileSync(file, JSON.stringify(summary({ targetOrgId: '00D000000000002AAA' })));
    const exit = stubExit();

    await expect(
      main(argv('--remove', file, '--target', 'OTHER', '--preview', '--json')),
    ).rejects.toThrow('exit 1');

    expect(exit.stderr()).toContain('refused (OTHER_ORG): OTHER is not the org the run wrote to');
    // Its code with --json, which a pipeline reads: the sentence alone, and stdout empty.
    expect(JSON.parse(stdout)).toMatchObject({
      tool: 'sandforge-seed',
      action: 'remove-preview',
      refused: { code: 'OTHER_ORG' },
    });
    expect(org.requests).toBe(0);
  });

  it('answers a run already removed without reaching any org', async () => {
    writeFileSync(
      join(dir, 'seed.removals.json'),
      JSON.stringify({
        version: 1,
        runId: 'env-demo-accounts-1',
        undo: {
          removedAt: '2026-10-01T09:00:00.000Z',
          deleted: 4,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
        removalLeft: [],
      }),
    );
    vi.mocked(makeConn).mockClear();

    await main(argv('--remove', file, '--target', 'TGT', '--preview', '--json'));

    expect(makeConn).not.toHaveBeenCalled();
    expect(JSON.parse(stdout)).toMatchObject({
      preview: { planned: 0, objects: [] },
      // Nothing left to delete: no word of what the org does as records go.
      notes: [expect.stringContaining('deleted already')],
    });
  });

  describe('of a run killed during a REST call', () => {
    // Its file names the call and none of the records it may have left: the
    // preview counted what the file holds, and said nothing of the call.
    const runId = 'sandforge-seed-killed-rest';
    let runFile: string;
    let at: string;

    /** Write the run's file under the journal: its head, then `lines`, and no end. */
    const cut = (...lines: unknown[]): void => {
      const runs = join(dir, 'journal', 'seed-runs');
      mkdirSync(runs, { recursive: true });
      runFile = join(runs, `${runId}.ndjson`);
      const head = {
        run: {
          runId,
          configId: 'sandforge-seed',
          configName: 'sandforge-seed',
          sourceOrgId: 'TGT',
          targetOrgId: 'TGT',
          targetOrganizationId: ORG_ID,
          startedAt: at,
          answersNameJobs: true,
        },
      };
      writeFileSync(
        runFile,
        [head, ...lines].map((line) => JSON.stringify(line)).join('\n') + '\n',
      );
    };

    beforeEach(() => {
      vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
      at = new Date(Date.now() - 5 * 60_000).toISOString();
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('notes the call beside what the file holds, and gives it under inFlightCall', async () => {
      cut(
        { object: 'Account', created: [A1], at },
        { sending: { object: 'Contact', rows: 3, at } },
      );

      await main(argv('--remove', runFile, '--target', 'TGT', '--preview', '--json'));

      const answer = JSON.parse(stdout) as { notes: string[]; inFlightCall?: unknown };
      expect(answer.inFlightCall).toEqual({ objectApiName: 'Contact', rows: 3, at });
      expect(answer.notes).toContain(
        'the run stopped during a call of 3 Contact row(s): those TGT took are not in its ' +
          "file, and stay; --sweep-list shows what the run's user created in the run's window",
      );
      expect(org.deletes).toEqual([]);
      // As the removal ends: it leaves the call named, too.
      expect(process.exitCode).toBe(3);
      process.exitCode = undefined;
      stdout = '';
      await expect(main(argv('--remove', runFile, '--target', 'TGT', '--json'))).rejects.toThrow(
        'process.exit unexpectedly called with "3"',
      );
      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { objectApiName: 'Contact' },
        result: { status: 'partial' },
      });
    });

    it('never says that a run killed during its first call created nothing', async () => {
      cut({ sending: { object: 'Account', rows: 3, at } });
      vi.mocked(makeConn).mockClear();

      await main(argv('--remove', runFile, '--target', 'TGT', '--preview'));

      expect(stdout).not.toContain('The run created nothing');
      expect(stdout).toContain(
        "The run's file names nothing it created: there is nothing of it to delete from the file.",
      );
      expect(stdout).toContain('the run stopped during a call of 3 Account row(s)');
      expect(makeConn).not.toHaveBeenCalled();
    });

    it('never says that a run killed during its Bulk API job created nothing: the preview reads no job back', async () => {
      // Run for real, a seed killed as its job of 250 tasks ran: the job
      // ended in the org with them all, and the preview said "The run
      // created nothing" under its note of the job it had not read.
      const job = `750${'0'.repeat(11)}1AAA`;
      cut(
        { sending: { object: 'Task', rows: 250, at } },
        { sending: { object: 'Task', rows: 250, at, job } },
      );
      vi.mocked(makeConn).mockClear();

      await main(argv('--remove', runFile, '--target', 'TGT', '--preview', '--json'));

      const answer = JSON.parse(stdout) as { notes: string[] };
      expect(answer.notes.join('\n')).not.toContain('The run created nothing');
      expect(answer.notes).toContain(
        "The run's file names nothing it created: there is nothing of it to delete from the file.",
      );
      expect(answer.notes[0]).toContain(
        "the run's file names 1 Bulk API job(s) no line of it answers: a removal reads back",
      );
      expect(makeConn).not.toHaveBeenCalled();
    });
  });

  it('says it in lines without --json, who changed what by name, and what it cannot know', async () => {
    org.edit('Contact', C2, { Title: 'Changed since' }, COLLEAGUE);

    await main(argv('--remove', file, '--target', 'TGT', '--preview'));

    expect(stdout).toContain(
      [
        'preview: what a removal would do; nothing was written',
        '  Contact: 1 to delete, 1 kept, changed since the run of 2',
        '      last changed by: A colleague 1',
        '  Account: 2 to delete of 2',
        PREVIEW_UNREAD,
      ].join('\n'),
    );
    expect(org.deletes).toEqual([]);
  });
});

describe('the lines of a preview', () => {
  it('names the records changed since to delete with --include-changed, and every refusal', () => {
    const preview: SeedRemovalPreview = {
      planned: 3,
      objects: [
        {
          objectApiName: 'Contact',
          planned: 3,
          toDelete: 2,
          alreadyGone: 0,
          changedSince: 1,
          keptChanged: 0,
          changedBy: { [COLLEAGUE]: 1 },
          undeletable: 0,
          notVisible: 1,
          unread: 0,
          reasons: ['Not visible: 1 record(s) …'],
        },
      ],
      userNames: {},
    };

    expect(
      removalPreviewLines(
        preview,
        [{ code: 'PRODUCTION_TARGET', message: 'TGT is a production org' }],
        ['a note'],
        true,
      ),
    ).toEqual([
      'preview: what a removal would do; nothing was written',
      '  Contact: 2 to delete, 1 of them changed since the run, 1 not visible of 3',
      `      last changed by: ${COLLEAGUE} 1`,
      '      Not visible: 1 record(s) …',
      'a removal would be refused (PRODUCTION_TARGET): TGT is a production org',
      'a note',
    ]);
  });
});
