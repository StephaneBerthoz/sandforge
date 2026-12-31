import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult, SyncSimulationResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { earlierRunOpenOf } from '../src/modules/sync/earlierRunOpen.js';
import { SYNC_RUNS_DIR, readRunFile } from '../src/modules/sync/SyncRunCreations.js';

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

/** What each run handed the engine, and what the engine does with it. */
const engine = vi.hoisted(() => ({
  run: undefined as
    | undefined
    | ((deps: SyncOrchestratorDeps, config: SyncConfig) => Promise<SyncExecutionResult>),
  /** What a dry run found of each object. */
  simulated: [] as SyncSimulationResult['objects'],
}));
vi.mock('../src/modules/sync/SyncOrchestrator.js', () => ({
  SyncOrchestrator: vi.fn(function (this: unknown, deps: SyncOrchestratorDeps) {
    return {
      execute: (config: SyncConfig) => {
        if (!engine.run) throw new Error('no engine run set');
        return engine.run(deps, config);
      },
      simulate: async (config: SyncConfig): Promise<SyncSimulationResult> => ({
        configId: config.id,
        operationId: 'sim-1',
        direction: 'source_to_target',
        conflictStrategy: 'source_wins',
        objects: engine.simulated,
        duration: 10,
        timestamp: new Date().toISOString(),
      }),
    };
  }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import { main, savedConfigStore } from './sandforge-sync.js';
import { cliEarlierRuns } from './syncEarlierRuns.js';
import { typedWord } from './invocation.js';
import { SyncRunFailure } from '../src/modules/sync/SyncRunFailure.js';
import { mayNotComeBackWords } from '../src/modules/sync/deletionTies.js';
import { RUN_NOTES } from '../src/modules/sync/runNotes.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000002AAA';
const A1 = fakeId('001', 1);
const C1 = fakeId('003', 1);
const C2 = fakeId('003', 2);
const JOB = fakeId('750', 1);
const RUN_USER = fakeId('005', 7);

const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];

/** The directory the command keeps its runs' files in, under this file's journal directory. */
const runsDir = (): string => join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', SYNC_RUNS_DIR);

/** The run files the command kept, by name. */
const runFiles = (): string[] =>
  existsSync(runsDir()) ? readdirSync(runsDir()).filter((name) => name.endsWith('.ndjson')) : [];

/** A run's result, as the engine answers it. */
function answered(
  config: SyncConfig,
  extra: Partial<SyncExecutionResult> = {},
): SyncExecutionResult {
  return {
    configId: config.id,
    operationId: 'op-1',
    status: 'success',
    objectResults: [],
    totalProcessed: 1,
    totalSuccess: 1,
    totalFailed: 0,
    totalSkipped: 0,
    duration: 10,
    timestamp: new Date().toISOString(),
    ...extra,
  };
}

describe('the file a run of sandforge-sync keeps', () => {
  let stdout: string;
  let stderr: string;
  let org: MemoryRemovalOrg;
  let bulkJob: { state: string; rows: Array<Record<string, unknown>> };
  let jobsAsked: string[];
  /** What the target says of who the session is. */
  let identity: () => Promise<{ user_id?: unknown }>;

  beforeEach(() => {
    identity = async () => ({ user_id: RUN_USER });
    rmSync(runsDir(), { recursive: true, force: true });
    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    vi.mocked(removalOrg).mockReturnValue(org);
    bulkJob = { state: 'JobComplete', rows: [] };
    jobsAsked = [];
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT Id, IsSandbox')
          ? { records: [{ Id: ORG_ID, IsSandbox: false }], totalSize: 1 }
          : soql.startsWith('SELECT OrganizationType')
            ? { records: [{ OrganizationType: 'Developer Edition' }], totalSize: 1 }
            : { records: [{ Id: ORG_ID }], totalSize: 1 },
      ),
      queryMore: vi.fn(),
      identity: () => identity(),
      // What a removal brings back from the recycle bin, the fake org's own bin.
      soap: { undelete: async (ids: string[]) => org.undelete(ids) },
      bulk2: {
        job: (_type: string, { id }: { id: string }) => {
          jobsAsked.push(id);
          return {
            // Dated by the org when it last changed state: after its records.
            check: async () => ({
              state: bulkJob.state,
              systemModstamp: new Date(Date.now() - 3 * 60_000).toISOString(),
            }),
            getSuccessfulResults: async () => bulkJob.rows,
            abort: async () => undefined,
          };
        },
      },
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
    engine.run = undefined;
  });

  const run = (...more: string[]): Promise<void> =>
    main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--json', ...more));

  it('keeps what the run creates in its file as it writes it, says where as it begins, and ends it', async () => {
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      return answered(config);
    };

    await run();

    const [name] = runFiles();
    const file = join(runsDir(), name);
    const kept = readRunFile(readFileSync(file, 'utf8'));
    // The target by its own id, as the summary names it, the alias it was
    // given beside it.
    expect(kept).toMatchObject({
      sourceOrgId: 'SRC',
      targetOrgId: ORG_ID,
      targetAlias: 'TGT',
      targetOrganizationId: ORG_ID,
      end: { status: 'success' },
      created: [{ objectApiName: 'Account', ids: [A1] }],
    });
    // Said on stderr with --json, the summary alone on stdout.
    expect(stderr).toContain(`run file: ${file}`);
    expect(JSON.parse(stdout).created).toMatchObject({
      runId: kept?.runId,
      runFile: file,
      lastWriteAt: expect.any(String),
    });
  });

  it('keeps in its file a call that broke once out, past the calls after it and its end, and its removal ends 3', async () => {
    // Relayed to the summary's recorder and the file's alike but for this
    // one, the line went nowhere: the run's file never named the call, and
    // its removal ended 0 with up to its rows in the org.
    const base = vi.mocked(makeConn).getMockImplementation()?.({} as never) as unknown as Record<
      string,
      unknown
    >;
    let calls = 0;
    let made = 0;
    vi.mocked(makeConn).mockReturnValue({
      ...base,
      sobject: () => ({
        create: async (rows: Array<Record<string, unknown>>) => {
          calls++;
          if (calls === 1) {
            throw Object.assign(new Error('request to the org failed, reason: ECONNRESET'), {
              name: 'FetchError',
              type: 'system',
              code: 'ECONNRESET',
              errno: 'ECONNRESET',
            });
          }
          return rows.map(() => {
            const id = fakeId('003', ++made);
            org.add('Contact', { Id: id }, new Date().toISOString());
            return { id, success: true, errors: [] };
          });
        },
      }),
    } as unknown as Connection);
    // The run's real writer, as the command hands it to the engine.
    engine.run = async (deps, config) => {
      const { insert } = (
        deps.dataSync as unknown as {
          deps: {
            insert: (
              object: string,
              records: Array<Record<string, unknown>>,
              size: number,
            ) => Promise<unknown>;
          };
        }
      ).deps;
      await insert(
        'Contact',
        Array.from({ length: 5 }, (_, n) => ({ LastName: `Contact ${n}` })),
        2,
      );
      return answered(config, { status: 'partial' });
    };

    await run();

    const [name] = runFiles();
    const file = join(runsDir(), name);
    const kept = readRunFile(readFileSync(file, 'utf8'));
    expect(calls).toBe(3);
    expect(kept?.end).toMatchObject({ status: 'partial' });
    expect(kept?.brokenCalls).toEqual([
      { objectApiName: 'Contact', rows: 2, at: expect.any(String) },
    ]);

    // Its summary names its file, where the removal from the summary reads the call.
    const printed = join(runsDir(), '..', 'broken-summary.json');
    writeFileSync(printed, stdout);
    for (const subject of [printed, file]) {
      stdout = '';
      await expect(main(argv('--remove', subject, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );
      expect(JSON.parse(stdout), subject).toMatchObject({
        inFlightCall: { objectApiName: 'Contact', rows: 2, broke: true },
        result: { status: 'partial' },
      });
    }
  });

  it('keeps in its file the user the target says it writes as, for the sweep of its removal', async () => {
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      return answered(config);
    };

    await run();

    const kept = readRunFile(readFileSync(join(runsDir(), runFiles()[0]), 'utf8'));
    expect(kept?.runUserId).toBe(RUN_USER);
  });

  it('says in its summary the user the target says it writes as, as its file keeps it', async () => {
    // The file kept it and the summary did not: a removal from the summary
    // took the run for one whose user was not kept, and read nothing of the
    // duplicate record sets it deletes with the records.
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      return answered(config);
    };

    await run();

    expect((JSON.parse(stdout) as { result: { runUserId?: string } }).result.runUserId).toBe(
      RUN_USER,
    );
  });

  it('keeps in its file and in its summary the field an object named on the line matched on, which the run writes as read', async () => {
    // `--object Contact:Email_Key__c` upserts on that key, left as read by the
    // run: kept nowhere, its verification counted its addresses as ones the
    // run should have written unreachable, and exited 3.
    engine.run = async (deps, config) => {
      deps.creations?.note('Contact', [C1]);
      return answered(config);
    };

    await main(
      argv(
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--object',
        'Contact:Email_Key__c',
        '--object',
        'Account',
        '--json',
      ),
    );

    const kept = readRunFile(readFileSync(join(runsDir(), runFiles()[0]), 'utf8'));
    expect(kept?.matchFields).toEqual({ Contact: 'Email_Key__c' });
    expect(
      (JSON.parse(stdout) as { created: { matchFields?: unknown } }).created.matchFields,
    ).toEqual({ Contact: 'Email_Key__c' });
  });

  it('keeps in its file and in its summary every field an object matched on fields was found by', async () => {
    // `--match Contact=Email,LastName`: the key's email goes as read, and a
    // file that kept one field per object left it to be counted reachable.
    engine.run = async (deps, config) => {
      deps.creations?.note('Contact', [C1]);
      return answered(config);
    };

    await main(
      argv(
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--object',
        'Contact',
        '--match',
        'Contact=Email,LastName',
        '--json',
      ),
    );

    const kept = readRunFile(readFileSync(join(runsDir(), runFiles()[0]), 'utf8'));
    expect(kept?.matchFields).toEqual({ Contact: ['Email', 'LastName'] });
    expect(
      (JSON.parse(stdout) as { created: { matchFields?: unknown } }).created.matchFields,
    ).toEqual({ Contact: ['Email', 'LastName'] });
  });

  it('says in its file when it was told to keep the emails and phone numbers, and nothing otherwise', async () => {
    // An upsert may still find the copies by them, and by none a run made unreachable.
    engine.run = async (deps, config) => {
      deps.creations?.note('Contact', [C1]);
      return answered(config);
    };
    const line = ['--source', 'SRC', '--target', 'TGT', '--object', 'Contact'];

    await main(argv(...line));
    const [first] = runFiles();
    await main(argv(...line, '--keep-contact-points'));
    const [second] = runFiles().filter((name) => name !== first);

    const kept = (name: string) => readRunFile(readFileSync(join(runsDir(), name), 'utf8'));
    expect(kept(first)).not.toHaveProperty('keepContactPoints');
    expect(kept(second)?.keepContactPoints).toBe(true);
  });

  it('names its source by its Organization Id beside the alias it was given, and reads the runs before it by it', async () => {
    // The same org under another alias copied the same records.
    const SOURCE_ID = '00D000000000009AAA';
    const session = vi.mocked(loadOrg);
    const plain = session.getMockImplementation();
    const read: unknown[] = [];
    engine.run = async (deps, config) => {
      read.push(deps.earlierRuns?.sourceOrganizationId);
      deps.creations?.note('Account', [A1]);
      return answered(config);
    };
    session.mockImplementation(async (alias) => ({
      alias,
      username: '',
      accessToken: '',
      instanceUrl: '',
      ...(alias === 'TGT' ? {} : { orgId: SOURCE_ID }),
    }));
    try {
      await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account'));
    } finally {
      if (plain) session.mockImplementation(plain);
    }

    const kept = readRunFile(readFileSync(join(runsDir(), runFiles()[0]), 'utf8'));
    expect(kept).toMatchObject({ sourceOrgId: 'SRC', sourceOrganizationId: SOURCE_ID });
    expect(read).toEqual([SOURCE_ID]);
  });

  it('keeps it once its target says, past the run’s first line', async () => {
    let say: (who: { user_id: string }) => void = () => undefined;
    identity = () => new Promise((resolve) => (say = resolve));
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      say({ user_id: RUN_USER });
      await Promise.resolve();
      deps.creations?.note('Account', [fakeId('001', 2)]);
      return answered(config);
    };

    await run();

    const kept = readRunFile(readFileSync(join(runsDir(), runFiles()[0]), 'utf8'));
    expect(kept?.runUserId).toBe(RUN_USER);
  });

  it('ends without an answer from a target that does not say who the session is', async () => {
    identity = () => new Promise(() => undefined);
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      return answered(config);
    };

    // Not the 15 seconds the read is given: this test's five would end first.
    await run();

    const kept = readRunFile(readFileSync(join(runsDir(), runFiles()[0]), 'utf8'));
    expect(kept).toMatchObject({ end: { status: 'success' } });
    expect(kept?.runUserId).toBeUndefined();
  });

  it('prints in its summary what a delta run deleted as the source had, and --remove brings it back from the summary alone', async () => {
    // The summary carried a bare count: a removal from it, without the run's
    // file, never brought those records back from the recycle bin.
    engine.run = async (deps, config) => {
      deps.creations?.deleted?.('Contact', [C1, C2]);
      return answered(config);
    };

    await run();

    const printed = JSON.parse(stdout) as { targetOrgId?: string; created: { deleted?: unknown } };
    expect(printed.created.deleted).toEqual([{ objectApiName: 'Contact', ids: [C1, C2] }]);
    // The org's own id, which a run that only deleted gave none of.
    expect(printed.targetOrgId).toBe(ORG_ID);

    const summaryPath = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'delta-run.json');
    writeFileSync(summaryPath, stdout);
    rmSync(runsDir(), { recursive: true, force: true });
    const at = new Date(Date.now() - 60_000).toISOString();
    org.add('Contact', { Id: C1 }, at);
    org.add('Contact', { Id: C2 }, at);
    org.trash('Contact', C1);
    org.trash('Contact', C2);
    stdout = '';

    await main(argv('--remove', summaryPath, '--target', 'TGT', '--json'));

    expect(org.all('Contact').map((row) => row.Id)).toEqual([C1, C2]);
    expect(JSON.parse(stdout)).toMatchObject({
      result: {
        status: 'success',
        undeleted: [{ objectApiName: 'Contact', planned: 2, undeleted: 2 }],
      },
    });
  });

  it('prints which of what it deleted Salesforce brings back no more, which --remove and its preview count apart from the summary alone', async () => {
    engine.run = async (deps, config) => {
      deps.creations?.deleted?.('Contact', [C1, C2]);
      deps.creations?.notComingBack?.('Contact', [C1]);
      return answered(config);
    };

    await run();

    const printed = JSON.parse(stdout) as { created: { notComingBack?: unknown } };
    expect(printed.created.notComingBack).toEqual([{ objectApiName: 'Contact', ids: [C1] }]);
    const kept = readRunFile(readFileSync(join(runsDir(), runFiles()[0]), 'utf8'));
    expect(kept?.notComingBack).toEqual([{ objectApiName: 'Contact', ids: [C1] }]);

    const summaryPath = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'delta-run.json');
    writeFileSync(summaryPath, stdout);
    rmSync(runsDir(), { recursive: true, force: true });
    const at = new Date(Date.now() - 60_000).toISOString();
    org.add('Contact', { Id: C2 }, at);
    org.trash('Contact', C2);
    stdout = '';

    await main(argv('--remove', summaryPath, '--target', 'TGT', '--preview', '--json'));
    expect(JSON.parse(stdout)).toMatchObject({
      preview: { bringBack: [{ objectApiName: 'Contact', upTo: 1, notComingBack: 1 }] },
    });
    expect(process.exitCode).toBe(3);
    process.exitCode = undefined;
    stdout = '';

    // Partial: the org said the one was gone for good.
    await expect(main(argv('--remove', summaryPath, '--target', 'TGT'))).rejects.toThrow('exit 3');
    expect(stdout).toContain(
      '  Contact: 1 the run deleted, as the source had, to bring back from the recycle bin\n' +
        '  Contact: 1 the run deleted that Salesforce brings back no more, deleted before a ' +
        'record they hang from or name\n',
    );
    expect(org.all('Contact').map((row) => row.Id)).toEqual([C2]);
  });

  it('says on stderr under --json, as in its lines, how many of what it deleted, or would, no removal brings back', async () => {
    const delta = {
      read: 'delta' as const,
      changed: 0,
      deletionsChecked: true,
      deleted: 5,
      deleteFailed: 0,
      notComingBack: 2,
    };
    // After the refusals of its own records, past the first three.
    const refused = Array.from({ length: 4 }, () => 'REQUIRED_FIELD_MISSING: LastName');
    const lost = RUN_NOTES.notComingBack(2, 'Contact');
    engine.run = async (deps, config) => {
      deps.creations?.deleted?.('Contact', [C1, C2]);
      return answered(config, {
        objectResults: [
          {
            objectApiName: 'Contact',
            operation: 'upsert',
            processed: 4,
            success: 0,
            failed: 4,
            skipped: 0,
            conflictCount: 0,
            errors: [...refused, lost],
            delta,
          },
        ],
      });
    };
    const mayLose = mayNotComeBackWords(2, 'Contact');
    engine.simulated = [
      {
        objectApiName: 'Contact',
        operation: 'upsert',
        read: 0,
        insert: 0,
        update: 0,
        delete: 5,
        skipped: 0,
        refused: 0,
        conflicts: 0,
        conflictFields: [],
        notes: [mayLose],
        delta,
      },
    ];

    await run();
    expect(stderr).toContain(`${lost}\n`);
    expect(JSON.parse(stdout)).toHaveProperty('result.objectResults.0.delta.notComingBack', 2);
    stdout = stderr = '';

    await run('--dry-run');
    expect(stderr).toContain(`${mayLose}\n`);
    expect(stderr.indexOf(mayLose)).toBeLessThan(stderr.indexOf('Would delete 5'));
  });

  it('prints the run file its --remove lines name as the shell reads it back whole, a folder with a space included', async () => {
    // Printed bare, a run file under a folder with a space in its name was
    // two words for the shell the line was pasted in: --remove read the first.
    const journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
    const spaced = mkdtempSync(join(tmpdir(), 'sandforge sync journal '));
    process.env['SANDFORGE_JOURNAL_DIR'] = spaced;
    try {
      engine.run = async (deps, config) => {
        deps.creations?.note('Account', [A1]);
        return answered(config);
      };
      await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account'));
      const created = join(runsDir(), runFiles()[0]);
      expect(stdout).toContain(`(--remove ${typedWord(created)} undoes what the run writes)`);
      expect(stdout).toContain(`--remove ${typedWord(created)} deletes them`);

      rmSync(runsDir(), { recursive: true, force: true });
      stderr = '';
      engine.run = async (deps) => {
        deps.creations?.note('Account', [A1]);
        throw new Error('INVALID_FIELD: the read of Contact was refused');
      };
      await expect(run()).rejects.toThrow('INVALID_FIELD');
      const stopped = join(runsDir(), runFiles()[0]);
      expect(stderr).toContain(`--remove ${typedWord(stopped)} deletes it`);
    } finally {
      process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
      rmSync(spaced, { recursive: true, force: true });
    }
  });

  it('keeps what a run that stopped on an error created, and --remove takes it back by the run id', async () => {
    // The command kept what it created in memory, printed once the run
    // returned: a run that threw left nothing to take it back from.
    engine.run = async (deps) => {
      deps.creations?.note('Account', [A1]);
      throw new Error('INVALID_FIELD: the read of Contact was refused');
    };

    await expect(run()).rejects.toThrow('INVALID_FIELD');

    const [name] = runFiles();
    const runId = name.replace(/\.ndjson$/, '');
    expect(readRunFile(readFileSync(join(runsDir(), name), 'utf8'))?.end?.status).toBe('failure');
    expect(stderr).toContain(`--remove ${typedWord(join(runsDir(), name))} deletes it`);

    org.add('Account', { Id: A1 }, new Date(Date.now() - 60_000).toISOString());
    stdout = '';
    await main(argv('--remove', runId, '--target', 'TGT', '--json'));

    expect(org.deletes.map((d) => d.objectApiName)).toEqual(['Account']);
    expect(org.all('Account')).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 1 } });
    // What it did is kept beside the file, which the next removal reads.
    expect(existsSync(join(runsDir(), `${runId}.removal.json`))).toBe(true);
    stdout = '';
    await main(argv('--remove', runId, '--target', 'TGT', '--json'));
    expect(JSON.parse(stdout)).toMatchObject({ result: { status: 'success', planned: 0 } });
  });

  it('stops at a Ctrl-C before the next call, ends its file as cancelled, and exits 130', async () => {
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      process.emit('SIGINT');
      // The run's signal, which stops it before its next object, and its
      // writer before its next call.
      expect(deps.signal?.aborted).toBe(true);
      return answered(config, { status: 'partial', cancelled: true });
    };

    await run();
    expect(process.exitCode).toBe(130);
    process.exitCode = undefined;

    const [name] = runFiles();
    expect(readRunFile(readFileSync(join(runsDir(), name), 'utf8'))?.end).toMatchObject({
      status: 'partial',
      cancelled: true,
    });
    expect(stderr).toContain('interrupted: the run stops before its next call');
    expect(stderr).toContain('(Ctrl-C again ends it at once)');
  });

  describe('the way on of a run stopped, said beside what deletes what it created', () => {
    const GOES_ON =
      'stopped before its end: the same run made again writes what is left, and copies nothing twice';
    const TWICE =
      'stopped before its end: the same run made again would copy a second time the 1 record(s) ' +
      'it inserted, unless they are deleted first';
    const left = {
      records: 1,
      fields: ['Primary_Contact__c'],
      reason: 'notReached' as const,
      runAgain: 'sets' as const,
    };
    const account = (config: SyncConfig, over: object = {}) => ({
      objectApiName: 'Account',
      operation: config.objects[0].operation,
      processed: 1,
      success: 1,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
      lookupsLeftOut: [left],
      ...over,
    });
    /** The run's account created, then what ends it. */
    const stopsAt = (end: 'SIGINT' | Error): void => {
      engine.run = async (deps, config) => {
        deps.creations?.note('Account', [A1]);
        const objectResults = [account(config)];
        if (end !== 'SIGINT') {
          throw new SyncRunFailure(end.message, answered(config, { objectResults }), end);
        }
        process.emit('SIGINT');
        return answered(config, { status: 'partial', cancelled: true, objectResults });
      };
    };
    /** The run of a saved configuration that inserts accounts. */
    const saved = (...more: string[]): Promise<void> => {
      const file = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'inserts.json');
      const store = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'inserts-state');
      rmSync(store, { recursive: true, force: true });
      writeFileSync(
        file,
        JSON.stringify({
          id: 'cfg-inserts',
          name: 'Accounts',
          description: '',
          sourceOrgId: 'SRC',
          targetOrgId: 'TGT',
          direction: 'source_to_target',
          mode: 'full',
          objects: [
            {
              objectApiName: 'Account',
              operation: 'insert',
              fieldMappings: [],
              transformRules: [],
              excludedFields: [],
              addOnFields: [],
              insertOrder: 0,
            },
          ],
          conflictStrategy: 'source_wins',
          enableRollback: false,
        }),
      );
      const orgs = ['--source', 'SRC', '--target', 'TGT'];
      return main(argv('--config-file', file, '--store', store, ...orgs, ...more));
    };
    afterEach(() => {
      process.exitCode = undefined;
    });

    it('is the same configuration run again, which keeps what became of each record', async () => {
      stopsAt('SIGINT');

      await saved();

      expect(process.exitCode).toBe(130);
      const lines = stdout.split('\n');
      const deletes = lines.findIndex((line) => line.includes('deletes them'));
      expect(lines[deletes + 1]).toBe(GOES_ON);
      expect(stdout).toContain(
        '1 record(s) written without Primary_Contact__c: the run was stopped before it was set, ' +
          'once the record it names was written. The same run made again sets it.',
      );
    });

    it('says on stderr under --json that a run of the line would insert its records again', async () => {
      stopsAt('SIGINT');

      await run();

      expect(stderr).toContain(TWICE);
      expect(JSON.parse(stdout).result.objectResults[0].lookupsLeftOut).toEqual([left]);
    });

    it('is said of a run an error ended, with the lookups it leaves unset', async () => {
      stopsAt(new Error('INVALID_SESSION_ID: Session expired or invalid'));

      await expect(saved()).rejects.toThrow('INVALID_SESSION_ID');

      expect(stderr).toContain('Account: 1 record(s) written without Primary_Contact__c');
      expect(stderr).toContain('The same run made again sets it.');
      expect(stderr).toContain(GOES_ON);
    });

    describe('once the call that inserts the accounts broke', () => {
      const holds = (rest = ''): string => {
        const file = join(runsDir(), runFiles()[0]);
        return (
          'stopped before its end: no answer came for 2 Account it sent, and TGT may hold them: ' +
          `--remove ${typedWord(file)} --sweep-list lists them, deleting nothing, and --remove ${typedWord(file)} ` +
          `--sweep deletes them${rest}. `
        );
      };
      /** The run's first call of accounts broken once out, `before` it, then what ends the run. */
      const breaksThen = (end: 'SIGINT' | Error, before: readonly string[] = []): void => {
        const base = vi.mocked(makeConn).getMockImplementation()?.({} as never) as object;
        vi.mocked(makeConn).mockReturnValue({
          ...base,
          sobject: () => ({
            create: async () => {
              throw Object.assign(new Error('request to the org failed, reason: ECONNRESET'), {
                name: 'FetchError',
                type: 'system',
                code: 'ECONNRESET',
                errno: 'ECONNRESET',
              });
            },
          }),
        } as unknown as Connection);
        engine.run = async (deps, config) => {
          if (before.length > 0) deps.creations?.note('Account', before);
          const { insert } = (
            deps.dataSync as unknown as {
              deps: { insert: (object: string, rows: object[], size: number) => Promise<unknown> };
            }
          ).deps;
          await insert('Account', [{ Name: 'Account 1' }, { Name: 'Account 2' }], 2);
          if (end !== 'SIGINT') throw new SyncRunFailure(end.message, answered(config), end);
          process.emit('SIGINT');
          return answered(config, { status: 'partial', cancelled: true });
        };
      };

      it('says that the same configuration is refused until that call is settled, and what settles it', async () => {
        breaksThen('SIGINT');

        await saved();

        expect(process.exitCode).toBe(130);
        expect(stdout).toContain(
          `${holds()}The same run is refused until one of the two settles that call, then writes ` +
            'what is left and copies nothing twice',
        );
        expect(stdout).not.toContain(GOES_ON);
      });

      it('says under --json that a run of the line may copy those records a second time', async () => {
        breaksThen('SIGINT', [A1]);

        await run();

        expect(stderr).toContain(
          `${holds(' with the rest')}The same run made again may copy them a second time, and ` +
            'would the 1 record(s) it inserted, unless they are deleted first',
        );
        expect(stderr).not.toContain(GOES_ON);
      });

      it('says it of a run an error ended', async () => {
        breaksThen(new Error('INVALID_SESSION_ID: Session expired or invalid'));

        await expect(saved()).rejects.toThrow('INVALID_SESSION_ID');

        expect(stderr).toContain(`${holds()}The same run is refused until`);
        expect(stderr).not.toContain(GOES_ON);
      });
    });

    it('is not said of a run that went to its end', async () => {
      engine.run = async (deps, config) => {
        deps.creations?.note('Account', [A1]);
        return answered(config, { objectResults: [account(config, { lookupsLeftOut: [] })] });
      };

      await saved();

      expect(stdout).toContain('deletes them');
      expect(stdout).not.toContain('stopped before its end');
    });
  });

  it('stops at a SIGTERM, as Jenkins sends on abort or timeout, as at Ctrl-C, and exits 143', async () => {
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      process.emit('SIGTERM');
      expect(deps.signal?.aborted).toBe(true);
      return answered(config, { status: 'partial', cancelled: true });
    };

    await run();
    expect(process.exitCode).toBe(143);
    process.exitCode = undefined;

    const [name] = runFiles();
    expect(readRunFile(readFileSync(join(runsDir(), name), 'utf8'))?.end).toMatchObject({
      cancelled: true,
    });
    // A CI job cancelled, or a closed terminal: nobody is there to press Ctrl-C.
    expect(stderr).toContain(
      'interrupted: the run stops before its next call, and its file keeps what it created ' +
        '(a second signal ends it at once)\n',
    );
    expect(stderr).not.toContain('Ctrl-C again');
    expect(process.listenerCount('SIGTERM')).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it.each([
    ['as its last write went in', true],
    ['as its summary is printed', false],
  ])('ends as its work did when the stop comes %s: exit 0, its file ended', async (_, writing) => {
    // Every record in, it ended on 143, and a pipeline that ran it again wrote them twice.
    engine.run = async (deps, config) => {
      deps.creations?.note('Account', [A1]);
      if (writing) process.emit('SIGTERM');
      return answered(config);
    };
    const print = vi.mocked(process.stdout.write).getMockImplementation();
    vi.mocked(process.stdout.write).mockImplementation((...given) => {
      if (!writing && process.listenerCount('SIGTERM') > 0) process.emit('SIGTERM');
      return print?.(...given) ?? true;
    });

    await run();

    expect(process.exitCode).toBeUndefined();
    const [name] = runFiles();
    const { end } = readRunFile(readFileSync(join(runsDir(), name), 'utf8')) ?? {};
    expect(end).toMatchObject({ status: 'success' });
    expect(end).not.toHaveProperty('cancelled');
    expect(stderr).toContain(
      writing
        ? 'interrupted: the run stops before its next call'
        : 'interrupted: the run is over, and the command ends once it has said what it wrote',
    );
    expect(stderr).toContain(
      'the stop cut nothing of the run short: it ends as it would have without it',
    );
    expect(process.listenerCount('SIGTERM')).toBe(0);
  });

  it('writes nothing to a production org: refused before its run file is begun, and exits 1', async () => {
    // Typed, and the type handed to a gate whose command-line policy never
    // read it: a production target took the run's inserts and updates.
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT OrganizationType')
          ? { records: [{ OrganizationType: 'Enterprise Edition' }], totalSize: 1 }
          : { records: [{ Id: ORG_ID, IsSandbox: false }], totalSize: 1 },
      ),
    } as unknown as Connection);
    engine.run = async (_deps, config) => answered(config);

    await expect(run()).rejects.toThrow('exit 1');

    expect(runFiles()).toEqual([]);
    expect(stdout).toBe('');
    expect(stderr).toContain(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge sync writes to sandboxes and Developer Edition orgs ' +
        'only. Nothing was written; --dry-run, which only reads, runs against it.',
    );
  });

  it('exits 1 when the target refused every record, and 3 for a partial run with --fail-on-partial', async () => {
    // A run whose records were all refused exited 0, as one that wrote them all.
    engine.run = async (_deps, config) => answered(config, { status: 'failure' });
    await run();
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    engine.run = async (_deps, config) => answered(config, { status: 'partial' });
    await run();
    expect(process.exitCode).toBeUndefined();
    await main(
      argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--fail-on-partial'),
    );
    expect(process.exitCode).toBe(3);
    process.exitCode = undefined;
  });

  it('says last on stderr what a partial run left out, why, and what makes it exit 3, --json or not', async () => {
    // Partial, exit 0, its stderr said nothing of the order product it lost.
    const refusal =
      'FIELD_INTEGRITY_EXCEPTION: An Order Product must have the same List Price as the related ' +
      'Price Book Entry. [ListPrice]';
    const whole = {
      operation: 'insert' as const,
      success: 0,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
    };
    engine.run = async (_deps, config) =>
      answered(config, {
        status: 'partial',
        objectResults: [
          { ...whole, objectApiName: 'Order', processed: 1, success: 1 },
          { ...whole, objectApiName: 'OrderItem', processed: 1, failed: 1, errors: [refusal] },
        ],
      });
    for (const extra of [[], ['--json']]) {
      stderr = '';
      await main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', ...extra));
      expect(stderr.trimEnd().split('\n').slice(-4)).toEqual([
        'Partial run: 1 record in 1 object (OrderItem 1) refused or held back:',
        '  OrderItem: 1 processed, 0 succeeded, 1 failed, 0 skipped',
        `      ${refusal}`,
        'Exit 0: the run did part of its work. --fail-on-partial makes it exit 3.',
      ]);
    }
    engine.run = async (_deps, config) => answered(config);
    stderr = '';
    await run();
    expect(stderr).not.toContain('Partial run');
  });

  it('refuses --dry-run=true, the way a pipeline writes --dry-run=$DRY_RUN, before any org is reached', async () => {
    // Dropped without a word, it ran for real.
    vi.mocked(makeConn).mockClear();
    engine.run = async (_deps, config) => answered(config);

    await expect(
      main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--dry-run=true')),
    ).rejects.toThrow('exit 2');
    await expect(
      main(argv('--source', 'SRC', '--target', 'TGT', '--object', 'Account', '--dryrun')),
    ).rejects.toThrow('exit 2');

    expect(makeConn).not.toHaveBeenCalled();
    expect(runFiles()).toEqual([]);
    expect(stderr).toContain('"--dry-run=true" is not read: --dry-run takes no value');
  });

  describe('a run killed during a Bulk API job', () => {
    const runId = 'sandforge-sync-killed';
    let file: string;

    beforeEach(() => {
      // As a run killed while its job ran leaves its file: the job opened,
      // never answered, no end.
      mkdirSync(runsDir(), { recursive: true });
      file = join(runsDir(), `${runId}.ndjson`);
      const at = new Date(Date.now() - 5 * 60_000).toISOString();
      writeFileSync(
        file,
        [
          JSON.stringify({
            run: {
              runId,
              configId: 'sandforge-sync',
              configName: 'sandforge-sync',
              sourceOrgId: 'SRC',
              targetOrgId: 'TGT',
              targetOrganizationId: ORG_ID,
              startedAt: at,
              answersNameJobs: true,
            },
          }),
          JSON.stringify({ object: 'Account', created: [A1], at }),
          JSON.stringify({ sending: { object: 'Contact', rows: 250, at } }),
          JSON.stringify({ sending: { object: 'Contact', rows: 250, at, job: JOB } }),
          '',
        ].join('\n'),
      );
      const created = new Date(Date.now() - 4 * 60_000).toISOString();
      org.add('Account', { Id: A1 }, created);
      org.add('Contact', { Id: C1, AccountId: A1 }, created);
      org.add('Contact', { Id: C2, AccountId: A1 }, created);
      bulkJob = {
        state: 'JobComplete',
        rows: [
          { sf__Id: C1, sf__Created: 'true' },
          { sf__Id: C2, sf__Created: 'true' },
        ],
      };
    });

    it('reads the job back by its id from the file alone, and removes its records with the rest', async () => {
      await main(argv('--remove', file, '--target', 'TGT'));

      expect(jobsAsked).toEqual([JOB]);
      expect(stdout).toContain(`Bulk API job ${JOB} (Contact)`);
      expect(org.all('Contact')).toEqual([]);
      expect(org.all('Account')).toEqual([]);
      // The job's answer is in the file now: the next removal asks no more.
      expect(readRunFile(readFileSync(file, 'utf8'))?.jobs).toBeUndefined();
    });

    it('leaves a job still running in the org unanswered, and says the next removal reads it again', async () => {
      bulkJob = { state: 'InProgress', rows: [] };

      // The account stays too: the job's contacts, which stay, hang on it.
      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 3');

      expect(stdout).toContain('still running in TGT');
      expect(org.all('Contact').map((row) => row.Id)).toEqual([C1, C2]);
      expect(org.all('Account').map((row) => row.Id)).toEqual([A1]);
      expect(readRunFile(readFileSync(file, 'utf8'))?.jobs?.map((job) => job.job)).toEqual([JOB]);
    });

    it('exits 3 while a job of the run is still unanswered, though nothing of its file is left to remove', async () => {
      // The job alone: no line names the account, which stays the org's.
      writeFileSync(
        file,
        readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => !line.includes('"created"'))
          .join('\n'),
      );
      bulkJob = { state: 'InProgress', rows: [] };

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 3');

      expect(stdout).toContain('still running in TGT');
      expect(readRunFile(readFileSync(file, 'utf8'))?.jobs?.map((job) => job.job)).toEqual([JOB]);

      // Read back once the job ended, the removal takes what it created and ends on 0.
      bulkJob = {
        state: 'JobComplete',
        rows: [
          { sf__Id: C1, sf__Created: 'true' },
          { sf__Id: C2, sf__Created: 'true' },
        ],
      };
      vi.mocked(process.exit).mockClear();
      await main(argv('--remove', file, '--target', 'TGT'));
      expect(process.exit).not.toHaveBeenCalled();
      expect(org.all('Contact')).toEqual([]);
    });

    it('lets the next run of its configuration go once the removal read back the job of a run that ended', async () => {
      writeFileSync(
        file,
        readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => line !== '' && !line.includes('"created"'))
          .map((line) => line.replace('"answersNameJobs"', `"runUserId":"${RUN_USER}",$&`))
          .concat(JSON.stringify({ end: { at: new Date().toISOString(), status: 'failure' } }), '')
          .join('\n'),
      );
      /** Why the next run of the configuration is refused, as the command line says it. */
      const refusal = async () =>
        (
          await earlierRunOpenOf(
            cliEarlierRuns(undefined, { id: ORG_ID }, 'TGT'),
            { id: 'sandforge-sync', sourceOrgId: 'SRC' },
            [{ objectApiName: 'Contact' }],
            new Map(),
          )
        ).refusal;
      const removal = `--remove ${typedWord(file)} --target TGT`;
      const refused = await refusal();
      expect(refused).toContain('holds a Bulk API job of 250 Contact row(s)');
      expect(refused).toContain(`${removal} --sweep-list`);
      expect(refused).toContain(`${removal} --sweep. Nothing was written.`);

      await main(argv('--remove', file, '--target', 'TGT', '--sweep'));

      expect(org.all('Contact')).toEqual([]);
      expect(await refusal()).toBeUndefined();
    });

    it('takes what the job wrote after a removal played while it ran, played again once it has ended', async () => {
      // The account went with nothing under it yet; the run then read as
      // removed whole, and no removal took the contacts the job wrote since.
      for (const id of [C1, C2]) org.hardDelete('Contact', id);
      org.touch('Account', A1, new Date(Date.now() - 5 * 60_000).toISOString());
      bulkJob = { state: 'InProgress', rows: [] };
      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 3');
      expect(org.all('Account')).toEqual([]);

      const created = new Date(Date.now() - 4 * 60_000).toISOString();
      const written = [C1, C2].map((id) => id.replace('AAA', 'AAB'));
      for (const Id of written) org.add('Contact', { Id }, created);
      bulkJob = {
        state: 'JobComplete',
        rows: written.map((id) => ({ sf__Id: id, sf__Created: 'true' })),
      };
      vi.mocked(process.exit).mockClear();
      await main(argv('--remove', file, '--target', 'TGT'));

      expect(process.exit).not.toHaveBeenCalled();
      expect(org.all('Contact')).toEqual([]);
    });

    it('refuses an org that is not the one the run wrote to, reading nothing back', async () => {
      vi.mocked(makeConn).mockReturnValue({
        query: vi.fn(async () => ({ records: [{ Id: '00D000000000009AAA', IsSandbox: true }] })),
      } as unknown as Connection);

      await expect(main(argv('--remove', file, '--target', 'OTHER'))).rejects.toThrow('exit 1');

      expect(stderr).toContain('refused (OTHER_ORG): OTHER is not the org the run wrote to');
      expect(jobsAsked).toEqual([]);
      expect(org.deletes).toEqual([]);
    });

    it('refuses a run another process is still writing under its code, with --json on stdout', async () => {
      // Refused so, it said a sentence with no code on stderr and left stdout empty.
      const [head, ...rest] = readFileSync(file, 'utf8').split('\n');
      const read = JSON.parse(head) as { run: Record<string, unknown> };
      const now = new Date().toISOString();
      read.run.writer = { pid: process.ppid, hostStartedAt: now };
      writeFileSync(file, [JSON.stringify(read), ...rest].join('\n'));

      await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 1',
      );

      expect(stderr).toContain(
        `refused (RUN_WRITING): The run is still writing, in process ${process.ppid}`,
      );
      expect(JSON.parse(stdout)).toMatchObject({
        tool: 'sandforge-sync',
        action: 'remove',
        target: 'TGT',
        refused: { code: 'RUN_WRITING' },
      });
      expect(jobsAsked).toEqual([]);
      expect(org.deletes).toEqual([]);
    });

    it('refuses the file of a run under another name, deleting nothing', async () => {
      const renamed = join(runsDir(), 'copy.ndjson');
      writeFileSync(renamed, readFileSync(file, 'utf8'));

      await expect(main(argv('--remove', renamed, '--target', 'TGT'))).rejects.toThrow('exit 2');

      expect(stderr).toContain(`is the file of the run ${runId} under another name`);
      expect(org.deletes).toEqual([]);
    });
  });

  describe('a run killed during a call no job id names', () => {
    const runId = 'sandforge-sync-killed-rest';
    let file: string;

    beforeEach(() => {
      // As a run killed during a REST call leaves its file: the call under
      // way, the org's ids of what it took never given, no end.
      mkdirSync(runsDir(), { recursive: true });
      file = join(runsDir(), `${runId}.ndjson`);
      const at = new Date(Date.now() - 5 * 60_000).toISOString();
      writeFileSync(
        file,
        [
          JSON.stringify({
            run: {
              runId,
              configId: 'sandforge-sync',
              configName: 'sandforge-sync',
              sourceOrgId: 'SRC',
              targetOrgId: 'TGT',
              targetOrganizationId: ORG_ID,
              startedAt: at,
              answersNameJobs: true,
            },
          }),
          JSON.stringify({ object: 'Account', created: [A1], at }),
          JSON.stringify({ sending: { object: 'Contact', rows: 3, at } }),
          '',
        ].join('\n'),
      );
      org.add('Account', { Id: A1 }, at);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('names the listing that shows what the call left, on its own output', async () => {
      vi.stubEnv(RELAYED_BY_VARIABLE, '');

      // The call stays named: the run is not taken back whole (exit 3).
      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 3');

      expect(stdout).toContain(
        '  the run stopped during a call of 3 Contact row(s): those TGT took are not in its ' +
          "file, and stay; --sweep-list shows what the run's user created in the run's window",
      );
    });

    it('names, relayed by the MCP server, whose run_remove lists no sweep, the listing this script’s own removal gives', async () => {
      // Relayed so, "--sweep-list shows" named a flag no tool of the server
      // takes, as the clone's same line no longer does.
      vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge mcp');

      await expect(main(argv('--remove', file, '--target', 'TGT'))).rejects.toThrow('exit 3');

      expect(stdout).toContain(
        "and stay; this script's own removal with --sweep-list shows what the run's user " +
          "created in the run's window",
      );
      expect(stdout).not.toContain('; --sweep-list shows');
    });
  });

  describe('a run whose REST call broke once out, ended after it', () => {
    // Answered failed, the call read as one that created nothing, and the
    // run's end hid it: the removal named no call and ended 0.
    const runId = 'sandforge-sync-broken-rest';
    let file: string;

    beforeEach(() => {
      mkdirSync(runsDir(), { recursive: true });
      file = join(runsDir(), `${runId}.ndjson`);
      const at = new Date(Date.now() - 5 * 60_000).toISOString();
      const brokeAt = new Date(Date.now() - 4 * 60_000).toISOString();
      writeFileSync(
        file,
        [
          JSON.stringify({
            run: {
              runId,
              configId: 'sandforge-sync',
              configName: 'sandforge-sync',
              sourceOrgId: 'SRC',
              targetOrgId: 'TGT',
              targetOrganizationId: ORG_ID,
              startedAt: at,
              answersNameJobs: true,
            },
          }),
          JSON.stringify({ object: 'Account', created: [A1], at }),
          JSON.stringify({ sending: { object: 'Contact', rows: 3, at } }),
          JSON.stringify({ broken: { object: 'Contact', rows: 3, at, brokeAt } }),
          JSON.stringify({ object: 'Contact', created: [], at: brokeAt }),
          JSON.stringify({ end: { at: brokeAt, status: 'partial' } }),
          '',
        ].join('\n'),
      );
      org.add('Account', { Id: A1 }, at);
    });

    it('names the call, partial, exit 3', async () => {
      await expect(main(argv('--remove', file, '--target', 'TGT', '--json'))).rejects.toThrow(
        'exit 3',
      );

      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { objectApiName: 'Contact', rows: 3, broke: true },
        result: { status: 'partial' },
      });
      expect(org.deletes).toEqual([{ objectApiName: 'Account', ids: [A1] }]);
    });
  });

  it('tells, removed from its file, the store of the configuration it ran what it took, kept under the alias it was given', async () => {
    // The configuration keeps its watermarks between the orgs of the line, by
    // the aliases it was given: the file names the target by its own id, and
    // a removal told the store under it would have left the watermark, and
    // the next delta run would never have read the accounts it took again.
    const config = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'accounts.json');
    const store = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'state');
    rmSync(store, { recursive: true, force: true });
    writeFileSync(
      config,
      JSON.stringify({
        id: 'cfg-accounts',
        name: 'Accounts',
        description: '',
        sourceOrgId: 'SRC',
        targetOrgId: 'TGT',
        direction: 'source_to_target',
        mode: 'delta',
        objects: [
          {
            objectApiName: 'Account',
            operation: 'upsert',
            externalIdField: 'Ext_Id__c',
            fieldMappings: [],
            transformRules: [],
            excludedFields: [],
            addOnFields: [],
            insertOrder: 0,
          },
        ],
        conflictStrategy: 'source_wins',
        enableRollback: false,
      }),
    );
    const watermark = {
      sourceOrgId: 'SRC',
      targetOrgId: 'TGT',
      objectApiName: 'Account',
      watermark: '2026-10-14T08:00:00.000Z',
      fingerprint: 'a'.repeat(64),
      recordedAt: '2026-10-14T08:01:00.000Z',
    };
    engine.run = async (deps, ran) => {
      deps.deltaStore?.record(ran.id, watermark);
      deps.creations?.note('Account', [A1]);
      return answered(ran);
    };
    await main(
      argv(
        '--config-file',
        config,
        '--store',
        store,
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--json',
      ),
    );
    const file = join(runsDir(), runFiles()[0]);
    expect(readRunFile(readFileSync(file, 'utf8'))).toMatchObject({
      configId: 'cfg-accounts',
      targetOrgId: ORG_ID,
      targetAlias: 'TGT',
    });
    org.add('Account', { Id: A1 }, new Date(Date.now() - 60_000).toISOString());
    stdout = '';

    await main(argv('--remove', file, '--target', 'TGT', '--store', store, '--json'));

    expect(org.all('Account')).toEqual([]);
    expect(JSON.parse(stdout)).toMatchObject({
      result: { status: 'success', readWhole: ['Account'] },
    });
    const delta = savedConfigStore(store).loadDelta('cfg-accounts');
    expect(delta.kind === 'stored' ? delta.state.entries : []).toEqual([
      { ...watermark, targetOrganizationId: ORG_ID, removedAt: expect.any(String) },
    ]);
  });
});
