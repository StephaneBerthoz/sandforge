import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));
// The removal is Forge's, tested with it: here, what it is handed from a run's file.
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOrg, makeConn } from './sfSession.js';
import { changedAsItWrote } from '../src/core/engine/changedAsItWrote.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
import { readRunFile } from '../src/modules/sync/SyncRunCreations.js';
import { MovedDates } from '../src/modules/forge/movedDates.js';
import {
  noteStorageBegun,
  noteStorageSaid,
  noteStorageWritten,
  uncountedWritesOf,
} from '../src/modules/forge/storageWritten.js';
import { main, readRunSummary, runOfSummary, seedWritePathOf } from './sandforge-seed.js';
import { failureAnswer } from './jsonFailure.js';
import { typedWord } from './invocation.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { ORG_REACTION_MOST } from '../src/modules/audit/orgReaction.js';
import { SeedOrchestrator } from '../src/modules/seed/SeedOrchestrator.js';
import { targetAutomationReader } from './sandforge-clone.js';
import type { BulkJobHandle } from '../src/core/engine/BulkApiExecutor.js';

/** Asset, as the fake org describes it: a name to fill, nothing else required. */
const ASSET = {
  name: 'Asset',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 80 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

/**
 * An org that takes every Asset it is sent, through REST or a Bulk API job,
 * and runs nothing as they are created. `onCreate` is told of each REST call
 * before it is answered. It says it is a sandbox, unless `kind` says otherwise.
 * `others` are the other objects it describes, by name.
 */
function fakeOrg(
  onCreate: () => void | Promise<void> = () => {},
  kind: Record<string, unknown> = { IsSandbox: true },
  refusedFrom = Infinity,
  others: Record<string, typeof ASSET> = {},
) {
  const restCalls: number[] = [];
  const jobs: number[] = [];
  let made = 0;
  const id = (): string => `02i${String(made++).padStart(12, '0')}AAA`;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: (name: string) => ({
      describe: async () => others[name] ?? ASSET,
      create: async (sent: unknown[]) => {
        await onCreate();
        restCalls.push(sent.length);
        // The records of a call from `refusedFrom` on are refused.
        return sent.map((_, i) =>
          i >= refusedFrom
            ? { success: false, errors: [{ statusCode: 'X', message: 'refused' }] }
            : { success: true, id: id() },
        );
      },
    }),
    describe: async () => ASSET,
    describeGlobal: async () => ({
      sobjects: [ASSET, ...Object.values(others)].map(({ name, createable }) => ({
        name,
        createable,
      })),
    }),
    query: async (soql: string) =>
      soql.includes('FROM Organization') ? page([{ Id: '00D000000000002AAA', ...kind }]) : page([]),
    tooling: { query: async () => page([]) },
    request: async () => ({}),
    bulk2: {
      createJob: (): BulkJobHandle => {
        let sent = 0;
        return {
          id: '750000000000001AAA',
          open: async () => {},
          uploadData: async (csv: string) => {
            sent = csv.trim().split('\n').length - 1;
            jobs.push(sent);
          },
          close: async () => {},
          abort: async () => {},
          check: async () => ({ state: 'JobComplete', numberRecordsProcessed: sent }),
          getAllResults: async () =>
            Array.from({ length: sent }, () => ({ success: true, id: id() })),
        };
      },
    },
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return { restCalls, jobs, conn };
}

/** A seed of `count` assets into TGT, with `extra` flags. */
function argv(count: number, ...extra: string[]): string[] {
  return [
    'node',
    'sandforge-seed.ts',
    '--target',
    'TGT',
    '--object',
    `Asset:${count}`,
    '--locale',
    'en_US',
    '--seed',
    '7',
    ...extra,
  ];
}

describe('a seed from the command line', () => {
  let stdout: string[];
  let stderr: string[];

  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("adds its entry to this machine's audit trail, which Reports lists, and a dry run adds none", async () => {
    // A seed from a terminal left no entry anywhere: Reports and Home said
    // nothing of what it wrote.
    fakeOrg();
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;

    await main(argv(3, '--json'));
    await main(argv(3, '--dry-run', '--json'));

    expect(
      trail()
        .slice(before)
        .map((e) => [e.action, e.module, e.outcome, e.surface, e.orgAlias, e.objects]),
    ).toEqual([
      [
        'seed_execute',
        'seed',
        'success',
        'cli',
        'TGT',
        [{ objectApiName: 'Asset', created: 3, updated: 0, deleted: 0, failed: 0 }],
      ],
    ]);
  });

  it('writes an object of more than 200 records as a Bulk API job, as the panel does', async () => {
    const org = fakeOrg();

    await main(argv(250, '--json'));

    expect(org.restCalls).toEqual([]);
    expect(org.jobs).toEqual([250]);
    const summary = JSON.parse(stdout.join('')) as {
      result: { objectResults: Array<{ recordsCreated: number }> };
    };
    expect(summary.result.objectResults[0].recordsCreated).toBe(250);
  });

  /** The file a run named on stderr, as it reads back. */
  const runFile = () => {
    const file = /run file: (\S+)/.exec(stderr.join(''))?.[1];
    return readRunFile(readFileSync(file ?? '', 'utf8'));
  };

  it('keeps in its file the user the org says it writes as, for the sweep of its removal', async () => {
    const org = fakeOrg();
    const user = '005000000000007AAA';
    Object.assign(org.conn, { identity: async () => ({ user_id: user }) });

    await main(argv(2, '--json'));

    expect(runFile()?.runUserId).toBe(user);
  });

  it('says in its summary the user the org says it writes as, as its file keeps it', async () => {
    // The file kept it and the summary did not: a removal from the summary
    // took the run for one whose user was not kept, and read nothing of the
    // duplicate record sets it deletes with the records.
    const org = fakeOrg();
    const user = '005000000000007AAA';
    Object.assign(org.conn, { identity: async () => ({ user_id: user }) });

    await main(argv(2, '--json'));

    const summary = JSON.parse(stdout.join('')) as { result: { runUserId?: string } };
    expect(summary.result.runUserId).toBe(user);
  });

  it('says in its summary, as in its file, the records someone changed as it wrote', async () => {
    const org = fakeOrg(() => changedAsItWrote('Asset', ['02i000000000000AAA']));

    await main(argv(2, '--json'));

    expect(org.restCalls).toEqual([2]);
    expect(JSON.parse(stdout.join(''))).toMatchObject({
      changedAsItWrote: ['02i000000000000AAA'],
    });
    expect(runFile()?.changedAsItWrote).toEqual(['02i000000000000AAA']);
  });

  it('ends without an answer from an org that does not say who the session is', async () => {
    const org = fakeOrg();
    Object.assign(org.conn, { identity: () => new Promise(() => undefined) });

    // Not the 15 seconds the read is given: this test's five would end first.
    await main(argv(2, '--json'));

    expect(runFile()).toMatchObject({ end: { status: 'success' } });
    expect(runFile()?.runUserId).toBeUndefined();
  });

  it('asks a dry run’s org nothing of who the session is: nothing is written to hold it to', async () => {
    const org = fakeOrg();
    const identity = vi.fn(async () => ({ user_id: '005000000000007AAA' }));
    Object.assign(org.conn, { identity });

    await main(argv(2, '--dry-run', '--json'));

    expect(identity).not.toHaveBeenCalled();
  });

  it('writes 200 records or fewer through REST, --batch-size a call', async () => {
    const org = fakeOrg();

    await main(argv(150, '--batch-size', '50', '--json'));

    expect(org.jobs).toEqual([]);
    expect(org.restCalls).toEqual([50, 50, 50]);
  });

  it('says on a dry run how each object would be written, and writes nothing', async () => {
    const org = fakeOrg();

    await main(argv(10_500, '--dry-run'));

    expect(org.jobs).toEqual([]);
    expect(org.restCalls).toEqual([]);
    // Generated and written ten thousand at a time: a job for each slice.
    expect(stdout.join('')).toContain(
      '[dry-run] Asset: 10000 record(s) (a Bulk API job, or REST when an active duplicate rule watches the object)',
    );
    expect(stdout.join('')).toContain(
      '[dry-run] Asset: 500 record(s) (a Bulk API job, or REST when an active duplicate rule watches the object)',
    );
    expect(seedWritePathOf(201, 200)).toBe(
      '(a Bulk API job, or REST when an active duplicate rule watches the object)',
    );
    expect(seedWritePathOf(200, 200)).toBe('(REST)');
  });

  it('prices its API requests by the duplicate rules the read of the automation found, as the insert sends its records', async () => {
    fakeOrg();
    // The rules read with the automation: none watches Asset.
    vi.mocked(targetAutomationReader).mockReturnValueOnce({
      read: async (_target: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
      }),
    } as never);

    await main(argv(12_000, '--dry-run', '--json'));

    const summary = JSON.parse(stdout.join('')) as { apiRequests: { estimate: number } };
    // A job for each slice, of 10,000 and of 2,000, each read as long as it
    // runs at 60 records a second and its results three ways, and the query
    // of the rules; then what the run reads as it writes — the object list,
    // a describe, who it writes as, the limits from its gate on — and the
    // two reads that type the org before a real run writes. Not told of the
    // rules, the REST calls a rule would make of the first. And the read of
    // what the target's automation did, as the run ends.
    expect(summary.apiRequests.estimate).toBe(
      3 + 40 + 3 + (3 + 13 + 3) + 1 + (1 + 1 + 1 + 3 + 2) + ORG_REACTION_MOST,
    );
    // Asked live, a seed of 12,000 records no rule watched took 42 requests
    // more than its dry run, and was counted 29.
    expect(summary.apiRequests.estimate).toBeGreaterThanOrEqual(42);
  });

  it('says on a dry run which way an object past the threshold goes, as the read of the rules found them', async () => {
    const reads = (ruled: boolean) =>
      ({
        read: async (_target: string, objects: readonly string[]) => ({
          objectsRead: [...objects],
          objects: ruled
            ? [
                {
                  objectApiName: 'Asset',
                  flows: [],
                  triggers: [],
                  duplicateRules: [{ name: 'Asset rule', developerName: 'Asset_Rule' }],
                },
              ]
            : [],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
        }),
      }) as never;
    fakeOrg();
    vi.mocked(targetAutomationReader).mockReturnValueOnce(reads(false));
    await main(argv(500, '--dry-run'));
    expect(stdout.join('')).toContain('[dry-run] Asset: 500 record(s) (a Bulk API job)\n');

    stdout.length = 0;
    fakeOrg();
    vi.mocked(targetAutomationReader).mockReturnValueOnce(reads(true));
    await main(argv(500, '--dry-run'));
    expect(stdout.join('')).toContain(
      '[dry-run] Asset: 500 record(s) (REST: an active duplicate rule watches the object, ' +
        'which a Bulk API job cannot waive)\n',
    );
    expect(seedWritePathOf(201, 200, false)).toBe('(a Bulk API job)');
    expect(seedWritePathOf(200, 200, true)).toBe('(REST)');
  });

  it('names on a dry run the rules of the target that read a phone the seed draws, and what a run does if they refuse it', async () => {
    // Run into a client sandbox whose rule wants a +, a ( and a ), a seed's
    // contacts went in without their phone, and its dry run had said nothing.
    const CONTACT = {
      ...ASSET,
      name: 'Contact',
      fields: [
        { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
        { name: 'LastName', type: 'string', createable: true, nillable: false, length: 80 },
        { name: 'Phone', type: 'phone', createable: true, nillable: true, length: 40 },
      ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
    };
    const RULE_ID = '03d000000000001AAA';
    const org = fakeOrg(undefined, { IsSandbox: true }, Infinity, { Contact: CONTACT });
    const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
    Object.assign(org.conn, {
      version: '66.0',
      tooling: {
        query: async (soql: string) =>
          soql.includes('FROM ValidationRule WHERE Active = true')
            ? page([
                {
                  Id: RULE_ID,
                  ValidationName: 'Phone_Format',
                  NamespacePrefix: null,
                  ErrorDisplayField: 'Phone',
                  ErrorMessage: 'Phone format',
                  EntityDefinition: { QualifiedApiName: 'Contact' },
                },
              ])
            : page([]),
      },
      request: async () => ({
        compositeResponse: [
          {
            referenceId: 'r0',
            httpStatusCode: 200,
            body: {
              Id: RULE_ID,
              Metadata: {
                errorConditionFormula:
                  'NOT(AND(BEGINS(Phone, "+"), CONTAINS(Phone, "("), CONTAINS(Phone, ")")))',
              },
            },
          },
        ],
      }),
    });

    await main([
      'node',
      'sandforge-seed.ts',
      '--target',
      'TGT',
      '--object',
      'Contact:2',
      '--locale',
      'en_US',
      '--seed',
      '7',
      '--dry-run',
    ]);

    expect(org.restCalls).toEqual([]);
    expect(stdout.join('')).toContain(
      '[dry-run] Contact: validation rule Phone_Format reads Phone, which the run writes ' +
        'unreachable: refused, a row goes again with another unreachable form — a phone number ' +
        'in up to 3 other layouts of the same fictional number — then without the field, unless the target requires it\n',
    );
  });

  it('skips an --object the user may not create, saying why, and writes the others', async () => {
    // Run as a Standard User, who reads products and may not create one: none
    // of its fields read as one to set, the validator refused the whole run
    // for want of a field to fill, and the accounts were not written either.
    const PRODUCT = {
      ...ASSET,
      name: 'Product2',
      createable: false,
      fields: ASSET.fields.map((field) => ({ ...field, createable: false })),
    };
    const org = fakeOrg(undefined, undefined, undefined, { Product2: PRODUCT });

    await main([...argv(2, '--json'), '--object', 'Product2:2']);

    expect(org.restCalls).toEqual([2]);
    const summary = JSON.parse(stdout.join('')) as {
      result: {
        status: string;
        objectResults: Array<{ objectApiName: string; recordsCreated: number; errors: string[] }>;
      };
    };
    expect(summary.result.status).toBe('partial');
    expect(summary.result.objectResults).toEqual([
      expect.objectContaining({ objectApiName: 'Asset', recordsCreated: 2, errors: [] }),
      expect.objectContaining({
        objectApiName: 'Product2',
        recordsCreated: 0,
        errors: [
          'Skipped: the user this seed runs as may not create Product2 records: give that user ' +
            'Create on Product2 in a permission set.',
        ],
      }),
    ]);
    expect(stderr.join('')).toContain(
      '  Product2: the user this seed runs as may not create its records: skipped (give that ' +
        'user Create on it in a permission set)',
    );
  });

  it('says in plain words that the target does not tell a Standard User its data storage', async () => {
    // Its `/limits` list the daily requests and emails and no DataStorageMB:
    // the line printed the schema's issues as the reason, a JSON dump.
    const { conn } = fakeOrg();
    conn.request = async () => ({
      DailyApiRequests: { Max: 5_000_000, Remaining: 4_998_432 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    });

    await main(argv(2, '--dry-run'));

    expect(stdout.join('')).toMatch(
      /data storage: about [\d.]+ MB to write; what TGT has left could not be read \(the org does not tell this user its data storage\)\n/,
    );
  });

  it('says of a job of any size that an object a duplicate rule watches goes through REST', () => {
    // Past 10 000 records it named one job gathered 2 000 at a time, and not
    // the REST a watched object takes whatever its count: a line no dry run
    // printed, a slice holding 10 000 at most.
    expect(seedWritePathOf(10_001, 200)).toBe(
      '(a Bulk API job, or REST when an active duplicate rule watches the object)',
    );
  });

  it('stops at Ctrl-C before its next call, says what it wrote, and exits 130', async () => {
    const org = fakeOrg(() => {
      if (org.restCalls.length === 0) process.emit('SIGINT');
    });

    await main(argv(150, '--batch-size', '50', '--json'));

    expect(org.restCalls).toEqual([50]);
    const summary = JSON.parse(stdout.join('')) as {
      interrupted?: boolean;
      runFile?: string;
      result: { objectResults: Array<{ createdIds: string[] }> };
      leftToWrite?: unknown;
    };
    expect(summary.interrupted).toBe(true);
    expect(summary.result.objectResults[0].createdIds).toHaveLength(50);
    expect(summary.runFile).toBeDefined();
    // What it still had to write, and what the same seed made again does.
    expect(summary.leftToWrite).toEqual([{ objectApiName: 'Asset', recordCount: 100 }]);
    expect(stderr.join('')).toContain(
      'interrupted: the seed stopped before it was through, with 100 Asset still to write; ' +
        `${summary.runFile} keeps what it wrote, and --remove ${typedWord(summary.runFile ?? '')} ` +
        'deletes it; the same seed made again takes nothing up: it writes every record anew, so ' +
        'delete these first\n',
    );
    expect(process.exitCode).toBe(130);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('says of a seed stopped as its first call broke that the org may hold those records, and its removal finds the call', async () => {
    // It said "it created nothing, and the same seed made again writes all":
    // up to 50 records stayed in the org, a second set of them beside.
    const org = fakeOrg(() => {
      process.emit('SIGINT');
      throw Object.assign(new Error('request to the org failed, reason: ECONNRESET'), {
        code: 'ECONNRESET',
        errno: 'ECONNRESET',
      });
    });
    Object.assign(org.conn, { identity: async () => ({ user_id: '005000000000007AAA' }) });

    await main(argv(150, '--batch-size', '50', '--json'));

    expect(org.restCalls).toEqual([]);
    const { runFile: file = '', leftToWrite } = JSON.parse(stdout.join('')) as {
      runFile?: string;
      leftToWrite?: unknown;
    };
    expect(leftToWrite).toEqual([{ objectApiName: 'Asset', recordCount: 100 }]);
    const typed = typedWord(file);
    expect(stderr.join('')).toContain(
      'interrupted: the seed stopped before it was through, with 100 Asset still to write; no ' +
        'answer came for 50 Asset it sent, and the org may hold them: ' +
        `--remove ${typed} --sweep-list lists them, deleting nothing, and --remove ${typed} ` +
        '--sweep deletes them; the same seed made again takes nothing up: it writes every ' +
        'record anew, so settle that first\n',
    );
    expect(stderr.join('')).not.toContain('created nothing');
    expect(process.exitCode).toBe(130);

    // That line, played once the ten minutes a call may last are over: the
    // org holds none of them, the call is settled, and nothing is deleted.
    const target = new MemoryRemovalOrg();
    target.add('Asset', { Id: '02i000000000901AAA' }, '2026-01-05T09:00:00.000Z');
    const fields = ['Id', 'Name', 'CreatedById', 'CreatedDate'].map((name) => ({
      name,
      label: name,
      type: 'string',
    }));
    target.describe = async (name) => ({ name, label: name, deletable: true, fields });
    // What it counts goes through the connection, as composites.
    Object.assign(org.conn, {
      version: target.version,
      request: async (sent: unknown) => target.request(sent as never),
    });
    vi.mocked(removalOrg).mockReturnValue(target);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    try {
      stdout.length = 0;
      const line = ['--remove', file, '--target', 'TGT', '--sweep-list', '--json'];
      await main(['node', 'sandforge-seed.ts', ...line]);
    } finally {
      vi.useRealTimers();
    }
    expect(JSON.parse(stdout.join(''))).toMatchObject({
      action: 'sweep-list',
      inFlightCall: { objectApiName: 'Asset', rows: 50, broke: true, settled: true },
    });
    expect(target.deletes).toEqual([]);
  });

  it('records a seed stopped before its first write as stopped, under the code of a cancel: it read as cancelled, which says it wrote', async () => {
    const org = fakeOrg();
    const execute = SeedOrchestrator.prototype.execute;
    vi.spyOn(SeedOrchestrator.prototype, 'execute').mockImplementation(function (
      this: SeedOrchestrator,
      ...given: Parameters<SeedOrchestrator['execute']>
    ) {
      process.emit('SIGINT');
      return execute.apply(this, given);
    });
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;

    await main(argv(3, '--json'));

    expect(org.restCalls).toEqual([]);
    const added = trail().slice(before);
    expect(added.map((e) => [e.action, e.outcome, e.details['code']])).toEqual([
      ['seed_execute', 'stopped', 'RUN_CANCELLED'],
    ]);
  });

  it('records a seed stopped once it wrote as cancelled', async () => {
    const org = fakeOrg(() => {
      if (org.restCalls.length === 0) process.emit('SIGINT');
    });
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;

    await main(argv(150, '--batch-size', '50', '--json'));

    const added = trail().slice(before);
    expect(added.map((e) => [e.outcome, e.details['code']])).toEqual([['cancelled', undefined]]);
  });

  it.each([
    ['as its last record goes in', true],
    ['as its summary is printed', false],
  ])('ends as its work did when the stop comes %s: exit 0', async (_, writing) => {
    // It ended on 143 with every record in: a pipeline, or an environment,
    // took it for a seed cut short, and seeded again.
    const org = fakeOrg(() => {
      if (writing && org.restCalls.length === 1) process.emit('SIGTERM');
    });
    const heard: number[] = [];
    vi.mocked(process.stdout.write).mockImplementation((chunk) => {
      heard.push(process.listenerCount('SIGTERM'));
      if (!writing) process.emit('SIGTERM');
      stdout.push(String(chunk));
      return true;
    });

    await main(argv(100, '--batch-size', '50', '--json'));

    expect(org.restCalls).toEqual([50, 50]);
    const summary = JSON.parse(stdout.join('')) as Record<string, unknown>;
    expect(summary).not.toHaveProperty('interrupted');
    expect(summary['result']).toMatchObject({ status: 'success' });
    // Heard until it was over: once let go of, a signal ended it with no summary.
    expect(heard.at(0)).toBeGreaterThan(0);
    expect(stderr.join('')).toContain(
      writing
        ? 'interrupted: the seed stops before its next call to the org, and says what it wrote'
        : 'interrupted: the seed is over, and the command ends once it has said what it wrote',
    );
    expect(stderr.join('')).toContain(
      'the stop cut nothing of the seed short: it ends as it would have without it\n',
    );
    expect(process.exitCode ?? 0).toBe(0);
    expect(process.listenerCount('SIGTERM')).toBe(0);
  });

  it('stops at a SIGTERM, as Jenkins sends on abort or timeout, as at Ctrl-C, and exits 143', async () => {
    const org = fakeOrg(() => {
      if (org.restCalls.length === 0) process.emit('SIGTERM');
    });

    await main(argv(150, '--batch-size', '50', '--json'));

    expect(org.restCalls).toEqual([50]);
    expect(JSON.parse(stdout.join(''))).toMatchObject({
      interrupted: true,
      result: { status: 'partial', cancelled: true },
    });
    expect(process.exitCode).toBe(143);
    expect(process.listenerCount('SIGTERM')).toBe(0);
    expect(process.listenerCount('SIGHUP')).toBe(0);
  });

  it('writes nothing to a production org, refused before anything is read, and exits 1', async () => {
    // The seed went from the session to its writes: its own --remove refuses
    // such an org, so what it wrote there stayed.
    const org = fakeOrg(undefined, { IsSandbox: false, OrganizationType: 'Enterprise Edition' });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(main(argv(10))).rejects.toThrow('exit 1');

    expect(org.restCalls).toEqual([]);
    expect(stderr.join('')).toContain(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge seed writes to sandboxes and Developer Edition orgs ' +
        'only. Nothing was written; --dry-run, which only reads, runs against it.',
    );
  });

  it('says in a dry run’s --json summary what a real run’s mute would do, as its lines say it', async () => {
    const org = fakeOrg();

    await main(argv(2, '--dry-run', '--json', '--mute-automation'));

    const summary = JSON.parse(stdout.join('')) as {
      mutedAutomation?: { state: string; reason?: string };
      mutePlan?: { assign: unknown[] };
    };
    // Nothing the org runs can be muted: said so, and nothing assigned.
    expect(summary.mutedAutomation).toMatchObject({ state: 'nothing' });
    expect(summary.mutePlan).toEqual({ assign: [], silenced: [], stillRuns: [] });
    expect(org.restCalls).toEqual([]);
  });

  it('gives in a dry run’s --json summary, under wouldBeRefused, the mute a real run would be refused', async () => {
    // Said on stderr alone: the summary showed no refusal, exit 0, and the
    // real run with the same flags exited 1.
    const org = fakeOrg(undefined, { IsSandbox: false, OrganizationType: 'Enterprise Edition' });

    await main(argv(2, '--dry-run', '--json', '--mute-automation'));

    const summary = JSON.parse(stdout.join('')) as {
      wouldBeRefused?: string[];
      wouldBeRefusedCodes?: string[];
    };
    // The production org first, which a real run is refused for before its mute.
    expect(summary.wouldBeRefusedCodes).toEqual(['PRODUCTION_TARGET', 'MUTE_PRODUCTION']);
    expect(summary.wouldBeRefused).toEqual([
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge seed writes to sandboxes and Developer Edition orgs ' +
        'only. Nothing was written; --dry-run, which only reads, runs against it.',
      'The target is a production org: its automation is never muted there, whatever the ' +
        'setting says. Nothing was assigned; run without the option.',
    ]);
    expect(process.exitCode).toBe(1);
    expect(org.restCalls).toEqual([]);
  });

  it('dry-runs against a production org all the same, which only reads', async () => {
    const org = fakeOrg(undefined, { IsSandbox: false, OrganizationType: 'Enterprise Edition' });

    await main(argv(10, '--dry-run'));

    expect(org.restCalls).toEqual([]);
    expect(stdout.join('')).toContain('[dry-run] Asset: 10 record(s) (REST)');
  });

  it('exits 1 when the org refused every record, and 3 for a partial run with --fail-on-partial', async () => {
    // Every record refused, the seed exited 0 as one that wrote them all.
    fakeOrg(undefined, undefined, 0);
    await main(argv(4, '--json'));
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    fakeOrg(undefined, undefined, 2);
    await main(argv(4, '--json'));
    expect(process.exitCode).toBeUndefined();
    // Said last on stderr too: its summary alone did, exit 0.
    const said = stderr.join('').trimEnd().split('\n');
    expect(said.at(-1)).toBe(
      'Exit 0: the run did part of its work. --fail-on-partial makes it exit 3.',
    );
    expect(said).toContain('  Asset: 2 created, 2 failed');
    await main(argv(4, '--json', '--fail-on-partial'));
    expect(process.exitCode).toBe(3);
    expect(stderr.join('').trimEnd()).toMatch(/Exit 3: the run did part of its work\.$/);
    await main(argv(4, '--json', '--dry-run'));
    expect(stderr.join('').trimEnd()).not.toMatch(/part of its work\.$/);
  });

  it('refuses --dry-run=true, the way a pipeline writes --dry-run=$DRY_RUN, before any org is reached', async () => {
    // Dropped without a word, it seeded for real.
    const org = fakeOrg();
    vi.mocked(makeConn).mockClear();
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(main(argv(10, '--dry-run=true'))).rejects.toThrow('exit 2');

    expect(makeConn).not.toHaveBeenCalled();
    expect(org.restCalls).toEqual([]);
    expect(stderr.join('')).toContain('"--dry-run=true" is not read');
  });

  it('refuses --target followed by --dry-run, which it took for the alias, before any org is reached', async () => {
    // `--target --dry-run` logged in to an org named "--dry-run", and the run
    // was no dry run.
    const org = fakeOrg();
    vi.mocked(loadOrg).mockClear();
    vi.mocked(makeConn).mockClear();
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(
      main(['node', 'sandforge-seed.ts', '--target', '--dry-run', '--object', 'Asset:10']),
    ).rejects.toThrow('exit 2');

    expect(loadOrg).not.toHaveBeenCalled();
    expect(makeConn).not.toHaveBeenCalled();
    expect(org.restCalls).toEqual([]);
    expect(stderr.join('')).toContain('--target wants a value. Nothing was run.');
  });

  it('keeps what it creates in its file insert by insert, and --remove takes back a run killed before it printed its summary', async () => {
    // The ids were in memory alone until the run printed its summary: a kill
    // by the job's timeout, an OOM, or an error thrown out of the run left
    // its records in the org with nothing --remove could read.
    let file: string | undefined;
    let atKill: string | undefined;
    const org = fakeOrg(async () => {
      if (org.restCalls.length !== 1) return;
      // The second call is under way, the org taking its time: what is on
      // disk once the first call's answer is written is what a kill here
      // would have left. Waited for, not timed: after 50 ms a Windows
      // runner's disk had not taken the line yet.
      const until = Date.now() + 5_000;
      do {
        file = /run file: (\S+)/.exec(stderr.join(''))?.[1];
        atKill = file && existsSync(file) ? readFileSync(file, 'utf8') : undefined;
        // The first call's answer and the second call's line, both: a
        // Windows runner's disk took the answer before the line.
        const kept = readRunFile(atKill ?? '');
        if ((kept?.created.length ?? 0) > 0 && kept?.inFlight !== undefined) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      } while (Date.now() < until);
    });

    await main(argv(100, '--batch-size', '50', '--json'));

    expect(file).toBeDefined();
    expect(readRunFile(atKill ?? '')?.created).toEqual([
      { objectApiName: 'Asset', ids: expect.arrayContaining([expect.any(String)]) },
    ]);
    const firstCall = readRunFile(atKill ?? '')?.created[0]?.ids ?? [];
    expect(firstCall).toHaveLength(50);
    expect(readRunFile(atKill ?? '')?.end).toBeUndefined();

    // Killed there: the file as it stood, its records in the org.
    writeFileSync(file as string, atKill as string);
    const memory = new MemoryRemovalOrg();
    for (const id of firstCall)
      memory.add('Asset', { Id: id }, new Date(Date.now() - 60_000).toISOString());
    vi.mocked(removalOrg).mockReturnValue(memory);
    const runId = readRunFile(atKill ?? '')?.runId ?? '';
    stdout.length = 0;

    // The second call was under way at the kill: until a sweep settles it,
    // the removal takes what the file names and ends 3, partial.
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    await expect(
      main(['node', 'sandforge-seed.ts', '--remove', runId, '--target', 'TGT', '--json']),
    ).rejects.toThrow('exit 3');

    expect(memory.all('Asset')).toEqual([]);
    expect(JSON.parse(stdout.join(''))).toMatchObject({
      result: { status: 'partial', planned: 50 },
    });
  });

  describe('what it writes, for the next storage gate of its org', () => {
    /** The org's own id, as its Organization record and `sf org display` give it. */
    const ORG_ID = '00D000000000002AAA';
    /** 2 KB an Asset, as the gate sizes it. */
    const bytesOf = (_object: string, rows: number): number => rows * 2 * 1024;
    /** An org of `fakeOrg` whose `/limits` say 150 MB left of 200. */
    const orgWithLimits = (onCreate?: () => void | Promise<void>) => {
      const org = fakeOrg(onCreate);
      (org.conn as unknown as Record<string, unknown>).request = async (
        request: string | { url?: string },
      ) =>
        (typeof request === 'string' ? request : request.url) === '/limits'
          ? { DataStorageMB: { Max: 200, Remaining: 150 } }
          : {};
      return org;
    };

    beforeEach(() => {
      vi.mocked(loadOrg).mockResolvedValue({ alias: 'TGT', orgId: ORG_ID } as never);
    });

    it('notes before its first write what its gate let it through to write, and its end closes it', async () => {
      // Two seeds into one org at once did not see each other: the second's
      // gate read the room the first was about to take.
      let whileWriting: ReturnType<typeof uncountedWritesOf>;
      orgWithLimits(() => {
        whileWriting ??= uncountedWritesOf(ORG_ID, 150, bytesOf);
      });

      await main(argv(100, '--json'));

      expect(whileWriting).toMatchObject({ runs: 1, writing: 1 });
      expect(whileWriting?.mb).toBeCloseTo((100 * 2) / 1024, 6);
      // Ended: what it wrote, no longer as still writing.
      expect(uncountedWritesOf(ORG_ID, 150, bytesOf)).toEqual({
        mb: (100 * 2) / 1024,
        runs: 1,
        minutes: 1,
      });
      // Weighed as its gate weighed each record, whatever the gate that asks
      // weighs one at: a seed of person accounts was taken off once ended as
      // one of any accounts.
      expect(uncountedWritesOf(ORG_ID, 150, (_object, rows) => rows * 1024)?.mb).toBeCloseTo(
        (100 * 2) / 1024,
        9,
      );
    });

    it('takes off, at its gate, what a seed from this machine is still writing to the same org', async () => {
      orgWithLimits();
      noteStorageSaid(ORG_ID, 150);
      noteStorageBegun(ORG_ID, 'another-seed', 3);

      await main(argv(100, '--dry-run'));

      expect(stdout.join('')).toContain(
        'TGT has 150 MB left of 200 MB (about 3 MB of it taken by what a run from this machine ' +
          'is still writing to TGT, begun 1 minute(s) ago, which Salesforce has not counted yet)',
      );
    });

    it('notes what a seed that stopped on an error wrote, as its file keeps it', async () => {
      // Its records were in the org and noted nowhere: the next gate of the
      // org read room the seed had taken.
      orgWithLimits();
      const execute = SeedOrchestrator.prototype.execute;
      vi.spyOn(SeedOrchestrator.prototype, 'execute').mockImplementation(async function (
        this: SeedOrchestrator,
        ...args: Parameters<SeedOrchestrator['execute']>
      ) {
        await execute.apply(this, args);
        // It had 20 more to write.
        args[0].objects[0].recordCount += 20;
        throw new Error('ENOSPC: no space left on device');
      });

      await expect(main(argv(100, '--batch-size', '50', '--json'))).rejects.toThrow('ENOSPC');

      const said = stderr.join('');
      expect(said).toMatch(
        /^ {2}Asset: 100 created\nthe seed stopped on an error; .* deletes it$/m,
      );
      // Under --json too, object by object, with the file its removal reads:
      // the answer of the failure gave the error alone.
      const answer = failureAnswer({ tool: 'sandforge-seed', exitCode: 1, stderr: said });
      expect(answer).toMatchObject({
        target: 'TGT',
        targetOrgId: ORG_ID,
        result: {
          status: 'failure',
          objectResults: [{ objectApiName: 'Asset', recordsCreated: 100 }],
          totalRecordsCreated: 100,
        },
      });
      // Saved, it is what --remove reads, as the summary of a run that ended is.
      const read = readRunSummary(JSON.stringify(answer));
      expect('summary' in read && runOfSummary(read.summary).created).toEqual([
        { objectApiName: 'Asset', ids: expect.arrayContaining([expect.any(String)]) },
      ]);
      expect(said).toMatch(/\nnot written, or refused: 20 \w+; the same seed made again/);
      expect(uncountedWritesOf(ORG_ID, 150, bytesOf)).toEqual({
        mb: (100 * 2) / 1024,
        runs: 1,
        minutes: 1,
      });
    });
  });

  /**
   * An org whose connection sends every call it answers through its
   * `request`, as jsforce sends each — a query, a describe, the object list,
   * who the session is, a write of up to 200 records, each call of a Bulk API
   * job, its results read three ways —, and answers `/limits` with room to
   * spare. `requests` lists each call as the org took it: the identity URL,
   * on the login host, is none of its own.
   */
  function routedOrg(others: Record<string, typeof ASSET> = {}) {
    const IDENTITY_URL = 'https://test.salesforce.com/id/00D000000000001AAA/005000000000007AAA';
    const org = fakeOrg(undefined, undefined, undefined, others);
    // Its answers, taken before the connection's methods are routed.
    const fake = { ...org.conn, bulk2: { ...org.conn.bulk2 }, tooling: { ...org.conn.tooling } };
    const requests: string[] = [];
    const conn = org.conn as unknown as Record<string, unknown>;
    conn.request = async (request: string | { url?: string }) => {
      const url = typeof request === 'string' ? request : (request.url ?? '');
      if (url === IDENTITY_URL) return {};
      requests.push(url);
      return url === '/limits'
        ? {
            DataStorageMB: { Max: 200, Remaining: 150 },
            DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
          }
        : {};
    };
    // Looked up at each call, as jsforce's methods call the connection's own:
    // the count the run wraps it in sees them all.
    const send = (url: string): Promise<unknown> =>
      (conn.request as (request: { method: string; url: string }) => Promise<unknown>)({
        method: 'GET',
        url,
      });
    const via =
      <A extends unknown[], R>(url: string, answer: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        await send(url);
        return answer(...args);
      };
    conn.sobject = (name: string) => {
      const object = fake.sobject(name);
      return {
        describe: via(`/sobjects/${name}/describe`, object.describe),
        create: via('/composite/sobjects', object.create),
      };
    };
    conn.describe = via('/sobjects/describe', fake.describe);
    conn.describeGlobal = via('/sobjects', fake.describeGlobal);
    conn.query = via('/query', fake.query);
    conn.tooling = { query: via('/tooling/query', fake.tooling.query) };
    conn.identity = async () => {
      await send('/');
      await send(IDENTITY_URL);
      return { user_id: '005000000000007AAA' };
    };
    conn.bulk2 = {
      createJob: (): BulkJobHandle => {
        const job = fake.bulk2.createJob();
        return {
          ...job,
          open: via('/jobs/ingest', job.open),
          uploadData: via('/jobs/ingest/batches', job.uploadData),
          close: via('/jobs/ingest/state', job.close),
          check: via('/jobs/ingest/check', job.check),
          getAllResults: async () => {
            await send('/jobs/ingest/successfulResults');
            await send('/jobs/ingest/failedResults');
            await send('/jobs/ingest/unprocessedrecords');
            return job.getAllResults();
          },
        };
      },
    };
    return { ...org, requests };
  }

  it('says in its --json every request it sent the target, beside what its gate priced, a run and a dry run alike', async () => {
    const dry = routedOrg();
    await main(argv(600, '--dry-run', '--json'));
    const planned = JSON.parse(stdout.join('')) as {
      apiRequests: { estimate: number; sent: number };
    };
    expect(planned.apiRequests.sent).toBe(dry.requests.length);

    stdout.length = 0;
    const org = routedOrg();
    await main(argv(600, '--json'));
    const summary = JSON.parse(stdout.join('')) as {
      apiRequests: { estimate: number; sent: number };
    };

    // Every call the org took: what typed it and the asset's describe before
    // the gate, the gate's read of the limits, then who the run writes as,
    // the object list, the describe again, the query of the duplicate rules
    // and the seven calls of the job, its state read once.
    expect(org.jobs).toEqual([600]);
    expect(org.requests.indexOf('/limits')).toBe(2);
    expect(summary.apiRequests.sent).toBe(org.requests.length);
    expect(summary.apiRequests.sent).toBe(2 + 1 + 1 + 1 + 1 + 1 + 7);
    // Priced with what it sent before its gate, as sent: the two reads, then
    // the object list, the describe, who it writes as and the limits from
    // the gate on, and the dearer of the job and three REST calls, the rules
    // not read for Asset, with their query; and the read after the run, at
    // most its budget.
    expect(summary.apiRequests.estimate).toBe(2 + (1 + 1 + 1 + 3) + 14 + 1 + ORG_REACTION_MOST);
    expect(summary.apiRequests.estimate).toBeGreaterThanOrEqual(summary.apiRequests.sent);
    // The dry run says what the run would send, the org typed among it.
    expect(planned.apiRequests.estimate).toBeGreaterThanOrEqual(summary.apiRequests.sent);
    expect(planned.apiRequests.sent).toBeLessThan(summary.apiRequests.sent);
  });

  it('keeps the dates it moves on the records of the other runs of its org, and prices the reads that takes', async () => {
    const around = vi.spyOn(MovedDates.prototype, 'around');
    const priced = async (...flags: string[]): Promise<number> => {
      routedOrg();
      stdout.length = 0;
      await main(argv(150, ...flags, '--json'));
      return (JSON.parse(stdout.join('')) as { apiRequests: { estimate: number } }).apiRequests
        .estimate;
    };
    const alone = await priced('--dry-run');
    noteStorageWritten('00D000000000002AAA', { Account: 1 }, { over: [] });

    // A describe, and, of one call of 150 assets, what it goes under, before and
    // after it, three levels up, and its rows.
    expect(await priced('--dry-run')).toBe(alone + 1 + 7);
    expect(around).not.toHaveBeenCalled();
    await priced();
    expect(around.mock.calls.map(([, { objectApiName, does }]) => [objectApiName, does])).toEqual([
      ['Asset', 'write'],
    ]);
  });

  it('prices an object the org requires more fields of in the slices its run cuts it in, read before its gate', async () => {
    // A template file's 48 rules on an object of which the org requires four
    // more fields: the run generates 52 and cuts slices of 9,615 records,
    // two jobs of 44 and 14 calls where the template's rules gave one of 46.
    const rules = Array.from({ length: 48 }, (_, i) => `Attribute_${i}__c`);
    const required = ['Tier_0__c', 'Tier_1__c', 'Tier_2__c', 'Tier_3__c'];
    const widget = {
      ...ASSET,
      name: 'Widget__c',
      fields: [
        ...ASSET.fields.filter((field) => field.name === 'Id'),
        ...rules.map((name) => ({ ...ASSET.fields[1], name, nillable: true })),
        ...required.map((name) => ({
          ...ASSET.fields[1],
          name,
          type: 'picklist',
          picklistValues: [{ value: 'Gold', active: true }],
        })),
      ],
    } as typeof ASSET;
    const org = routedOrg({ Widget__c: widget });
    // The rules read with the automation: none watches the object.
    vi.mocked(targetAutomationReader).mockReturnValueOnce({
      read: async (_target: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
      }),
    } as never);
    const dir = mkdtempSync(join(tmpdir(), 'seed-slices-'));
    const file = join(dir, 'template.json');
    writeFileSync(
      file,
      JSON.stringify({
        name: 'Wide',
        description: '',
        strategy: 'faker',
        objects: [
          {
            objectApiName: 'Widget__c',
            recordCount: 10_000,
            fieldRules: rules.map((fieldApiName) => ({
              fieldApiName,
              fieldType: 'string',
              ruleType: 'static',
              config: { staticValue: 'x' },
            })),
            excludedFields: [],
            insertOrder: 0,
          },
        ],
        tags: [],
      }),
    );

    try {
      await main([
        'node',
        'sandforge-seed.ts',
        '--target',
        'TGT',
        '--template-file',
        file,
        '--seed',
        '7',
        '--locale',
        'en_US',
        '--json',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(org.jobs).toEqual([9_615, 385]);
    const summary = JSON.parse(stdout.join('')) as {
      apiRequests: { estimate: number; sent: number };
    };
    // The object's describe read before the gate, among what it sent then.
    const beforeGate = org.requests.indexOf('/limits');
    expect(org.requests.slice(0, beforeGate)).toContain('/sobjects/Widget__c/describe');
    // What it sent before its gate, the reads the run sends as it writes,
    // and the two jobs with the query of the rules; and the read after the run.
    expect(summary.apiRequests.estimate).toBe(
      beforeGate + (1 + 1 + 1 + 3) + (44 + 14) + 1 + ORG_REACTION_MOST,
    );
    expect(summary.apiRequests.sent).toBe(org.requests.length);
    expect(summary.apiRequests.estimate).toBeGreaterThanOrEqual(summary.apiRequests.sent);
  });

  it('prices on a run what it sent before its gate, as sent: the reads it took then', async () => {
    const org = routedOrg();
    // The template's describe, sent four times where once was enough: four
    // requests the gate must price.
    const conn = org.conn as unknown as { sobject: (name: string) => Record<string, unknown> };
    const sobject = conn.sobject;
    let described = 0;
    conn.sobject = (name: string) => {
      const object = sobject(name);
      return {
        ...object,
        describe: async () => {
          if (described++ === 0) {
            for (let i = 0; i < 3; i++) await (object.describe as () => Promise<unknown>)();
          }
          return (object.describe as () => Promise<unknown>)();
        },
      };
    };

    await main(argv(150, '--json'));

    const summary = JSON.parse(stdout.join('')) as {
      apiRequests: { estimate: number; sent: number };
    };
    expect(org.requests.indexOf('/limits')).toBe(1 + 4);
    expect(summary.apiRequests.sent).toBe(org.requests.length);
    // One REST call of 150 records, the reads the run sends as it writes,
    // and the five reads before its gate; and the read after the run.
    expect(summary.apiRequests.estimate).toBe(1 + (1 + 1 + 1 + 3) + 5 + ORG_REACTION_MOST);
    expect(summary.apiRequests.estimate).toBeGreaterThanOrEqual(summary.apiRequests.sent);
  });
});
