/**
 * A delta `sandforge-sync` run that carries the source's deletions names each
 * record in its file before the call that deletes it, and what the call
 * answered after.
 *
 * Written once every deletion of the object had gone, a disk that filled up
 * stopped none of them, and a run killed meanwhile left no file: its removal
 * had nothing to bring back from the recycle bin.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
// Nothing of the target's automation runs on the accounts.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: ['Account'],
      objects: [{ objectApiName: 'Account', flows: [], triggers: [] }],
      bypassGrants: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { main } from './sandforge-sync.js';
import { loadOrg, makeConn } from './sfSession.js';
import { runInProcess } from './testing/envWorld.js';
import { onTerminal } from './testing/onTerminal.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { fakeId } from '../src/test/sampleSource.js';

const TARGET_ID = '00D000000000002AAA';
/** The accounts the source deleted, and the ones of the target that hold their keys. */
const KEYS = ['K1', 'K2', 'K3', 'K4', 'K5'];
const inTarget = (key: string): string => fakeId('001', 900 + KEYS.indexOf(key));

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});
const DESCRIBED = {
  name: 'Account',
  createable: true,
  updateable: true,
  deletable: true,
  recordTypeInfos: [],
  childRelationships: [],
  fields: [
    field('Id', 'id'),
    field('Name', 'string'),
    field('Ext_Id__c', 'string', { externalId: true, idLookup: true, unique: true }),
  ],
};
const ROOMY = {
  DataStorageMB: { Max: 200, Remaining: 150 },
  FileStorageMB: { Max: 200, Remaining: 150 },
  DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  SingleEmail: { Max: 5_000, Remaining: 5_000 },
};
const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-deletions-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const runsDir = (): string => join(dir, 'sync-runs');
/** The files of the runs kept, none for a folder not made yet. */
function runFiles(): string[] {
  try {
    return readdirSync(runsDir()).filter((name) => name.endsWith('.ndjson'));
  } catch {
    return [];
  }
}

/** What the target answers a record it is asked to delete. */
type DeleteAnswer = { id: string; success: boolean; errors: unknown[] };

/**
 * A source that deleted {@link KEYS} since the run before, and a target that
 * still holds an account of each key. A record deleted goes to its bin, which
 * an undelete takes it out of. `onDelete` is handed the ids of each call
 * before it answers; what it returns is the answer, what it throws the call
 * throws. `counted` is how many accounts the source says a run has to write.
 */
function orgs(onDelete: (ids: string[], call: number) => DeleteAnswer[] | undefined, counted = 0) {
  const held = new Map(KEYS.map((key) => [inTarget(key), key]));
  const bin = new Map<string, string>();
  const calls: string[][] = [];
  const answersOf = (soql: string, rows: Map<string, string>) =>
    [...rows]
      .filter(([id, key]) => {
        const listed = [...soql.matchAll(/'([^']*)'/g)].map((match) => match[1]);
        return listed.length === 0 || listed.includes(id) || listed.includes(key);
      })
      .map(([Id, Ext_Id__c]) => ({ Id, Ext_Id__c, Name: Ext_Id__c }));
  const organization = (Id: string) => page([{ Id, IsSandbox: true }]);
  const shared = {
    version: '66.0',
    queryMore: async () => page([]),
    describe: async () => DESCRIBED,
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ROOMY,
    identity: async () => ({ user_id: fakeId('005', 1) }),
  };
  const source = {
    ...shared,
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) return organization('00D000000000001AAA');
      if (/COUNT\(\)/.test(soql)) return { records: [], totalSize: counted, done: true };
      if (soql.includes('IsDeleted = true')) {
        return page(
          KEYS.map((key, n) => ({
            Id: fakeId('001', n + 1),
            Ext_Id__c: key,
            Name: key,
            SystemModstamp: '2026-10-14T09:00:00.000Z',
          })),
        );
      }
      if (soql.includes('ORDER BY SystemModstamp')) {
        return page([{ SystemModstamp: '2026-10-14T08:00:00.000Z' }]);
      }
      return page([]);
    },
    soap: { getServerTimestamp: async () => ({ timestamp: '2026-10-14T10:00:00.000Z' }) },
    sobject: () => ({ describe: async () => DESCRIBED }),
  };
  const target = {
    ...shared,
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) return organization(TARGET_ID);
      if (/COUNT\(\)/.test(soql)) return { records: [], totalSize: held.size, done: true };
      if (soql.includes('FROM Account')) {
        return page(answersOf(soql, soql.includes('IsDeleted = true') ? bin : held));
      }
      return page([]);
    },
    soap: {
      getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
      undelete: async (ids: string[]) =>
        ids.map((id) => {
          const key = bin.get(id);
          if (key === undefined) return { id, success: false, errors: ['UNDELETE_FAILED'] };
          bin.delete(id);
          held.set(id, key);
          return { id, success: true, errors: [] };
        }),
    },
    sobject: () => ({
      describe: async () => DESCRIBED,
      destroy: async (ids: string[]) => {
        calls.push([...ids]);
        const answers = onDelete(ids, calls.length);
        return (
          answers ??
          ids.map((id) => {
            bin.set(id, held.get(id) ?? '');
            held.delete(id);
            return { id, success: true, errors: [] };
          })
        );
      },
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
  return { held, bin, calls };
}

/** The saved configuration the runs are of: accounts by their key, one a call. */
function savedConfiguration(over: Record<string, unknown> = {}): string {
  const file = join(dir, 'deletions.sandforge-sync.json');
  writeFileSync(
    file,
    JSON.stringify({
      id: 'deletions',
      name: 'Deletions',
      description: '',
      direction: 'source_to_target',
      mode: 'delta',
      propagateDeletes: true,
      objects: [
        {
          objectApiName: 'Account',
          operation: 'upsert',
          externalIdField: 'Ext_Id__c',
          fieldMappings: [],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          batchSize: 1,
          insertOrder: 0,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
      ...over,
    }),
  );
  return file;
}

/** A run of the configuration of `file`, its answer in lines. */
const syncOf = (file: string, ...more: string[]) =>
  runInProcess(() =>
    main([
      'node',
      'sandforge-sync.ts',
      '--config-file',
      file,
      '--store',
      join(dir, 'store'),
      '--source',
      'SRC',
      '--target',
      'TGT',
      ...more,
    ]),
  );

const syncOnce = (...more: string[]) => syncOf(savedConfiguration(), ...more, '--json');

/** The run the deletions are looked for from: it reads nothing, and records its watermark. */
async function earlierRun(): Promise<void> {
  const ran = await syncOnce();
  expect(ran.code, ran.stderr).toBe(DONE_EXIT);
  expect(runFiles()).toEqual([]);
}

/** The run's file, gone, a folder in its place: no line of it is taken after. */
function runFileRefused(): void {
  for (const name of runFiles()) {
    rmSync(join(runsDir(), name));
    mkdirSync(join(runsDir(), name));
  }
}

interface Answer {
  refused?: { code: string; message: string };
  wouldBeRefusedCodes?: string[];
  result: {
    status: string;
    stopped?: { code: string; message: string };
    objectResults: Array<{ delta?: { deleted?: number }; errors: string[] }>;
  };
  created?: { deleted?: Array<{ objectApiName: string; ids: string[] }> };
}

describe('sandforge-sync, the deletions of a delta run in its file', () => {
  it('names each record before the call that deletes it goes', async () => {
    const seen: Array<string | undefined> = [];
    const pair = orgs((ids) => {
      const lines = runFiles().flatMap((name) =>
        readFileSync(join(runsDir(), name), 'utf8').trim().split('\n'),
      );
      seen.push(lines.find((line) => line.includes(ids[0] ?? '-')));
      return undefined;
    });
    await earlierRun();

    const ran = await syncOnce();

    expect(ran.code, ran.stderr).toBe(DONE_EXIT);
    expect(pair.calls).toEqual(KEYS.map((key) => [inTarget(key)]));
    expect(seen).toEqual(KEYS.map(() => expect.stringMatching(/^\{"deleting":/)));
    expect((JSON.parse(ran.stdout) as Answer).result.status).toBe('success');
  });

  it('stops before the call whose line a full disk refused, partial, and says so', async () => {
    const pair = orgs((_ids, call) => {
      if (call === 2) runFileRefused();
      return undefined;
    });
    await earlierRun();

    const ran = await syncOnce();

    // The second's answer found the disk full: the third never went.
    expect(pair.calls).toEqual([[inTarget('K1')], [inTarget('K2')]]);
    expect(ran.code).toBe(DONE_EXIT);
    const answer = JSON.parse(ran.stdout) as Answer;
    expect(answer.result).toMatchObject({
      status: 'partial',
      stopped: { code: 'RUN_FILE_UNWRITTEN' },
    });
    expect(ran.stderr).toContain("refused (RUN_FILE_UNWRITTEN): The run's file could not take");
    // What it deleted is in its summary, which --remove brings back.
    expect(answer.created?.deleted).toEqual([
      { objectApiName: 'Account', ids: [inTarget('K1'), inTarget('K2')] },
    ]);
  });

  it('is refused, nothing deleted, when no file of a run can be begun', async () => {
    const pair = orgs(() => undefined);
    await earlierRun();
    rmSync(runsDir(), { recursive: true, force: true });
    writeFileSync(runsDir(), 'not a folder');

    const ran = await syncOnce();

    expect(pair.calls).toEqual([]);
    expect((JSON.parse(ran.stdout) as Answer).refused?.code).toBe('RUN_FILE_UNWRITTEN');
  });

  it('ends a failure once a delete went that the org refused, its answer finding the disk full: it is no refusal', async () => {
    const pair = orgs((ids) => {
      runFileRefused();
      return ids.map((id) => ({
        id,
        success: false,
        errors: [{ statusCode: 'DELETE_FAILED', message: 'an open case names it', fields: [] }],
      }));
    });
    await earlierRun();

    const ran = await syncOnce();

    expect(pair.calls).toEqual([[inTarget('K1')]]);
    expect(ran.code).toBe(FAILED_EXIT);
    const answer = JSON.parse(ran.stdout) as Answer;
    expect(answer.refused).toBeUndefined();
    expect(answer.result).toMatchObject({
      status: 'failure',
      stopped: { code: 'RUN_FILE_UNWRITTEN' },
    });
  });

  it('killed during its third call, its removal brings back the three records', async () => {
    let killed = '';
    const pair = orgs((ids, call) => {
      if (call !== 3) return undefined;
      // The org deleted the third; the process never read its answer.
      const [name] = runFiles();
      killed = readFileSync(join(runsDir(), name ?? ''), 'utf8');
      pair.bin.set(ids[0] ?? '', 'K3');
      pair.held.delete(ids[0] ?? '');
      throw new Error('the process was killed here');
    });
    await earlierRun();
    await syncOnce();
    const [name] = runFiles();
    // The file as the killed process left it, its writer gone.
    const file = join(runsDir(), name ?? '');
    const [head, ...lines] = killed.trim().split('\n');
    const run = JSON.parse(head ?? '{}') as { run: Record<string, unknown> };
    delete run.run['writer'];
    writeFileSync(file, [JSON.stringify(run), ...lines, ''].join('\n'));
    expect(pair.held.has(inTarget('K1'))).toBe(false);

    const removed = await runInProcess(() =>
      main(['node', 'sandforge-sync.ts', '--remove', file, '--target', 'TGT', '--json']),
    );

    expect(removed.code, removed.stderr).toBe(DONE_EXIT);
    for (const key of ['K1', 'K2', 'K3']) expect(pair.held.get(inTarget(key)), key).toBe(key);
  });
});

describe('sandforge-sync, the deletions of a delta run in a sandbox the editor marks Staging', () => {
  const REFUSED =
    'TGT is a sandbox marked Staging, which may hold real data. SandForge asks before a sync ' +
    'deletes records there, or writes more than 10,000. Sync refused; give --accept-staging to ' +
    'run it all the same. No record was written.';

  /** The pair once the first run is past, the target marked since. */
  const markedAfterTheFirst = async () => {
    const pair = orgs(() => undefined);
    await earlierRun();
    await keepStagingMark(TARGET_ID, true);
    return pair;
  };

  it('is refused with --json, and where no terminal is there to answer: nothing deleted, exit 1', async () => {
    const pair = await markedAfterTheFirst();

    const ran = await syncOnce();

    expect(ran.code).toBe(FAILED_EXIT);
    expect((JSON.parse(ran.stdout) as Answer).refused).toEqual({
      code: 'STAGING_UNCONFIRMED',
      message: REFUSED,
    });
    expect(ran.stderr).toContain(`refused (STAGING_UNCONFIRMED): ${REFUSED}`);
    const inLines = await syncOf(savedConfiguration());
    expect(inLines.code).toBe(FAILED_EXIT);
    expect(inLines.stdout).toContain(`refused (STAGING_UNCONFIRMED): ${REFUSED}`);
    expect(pair.calls).toEqual([]);
    expect(runFiles()).toEqual([]);
  });

  it('says so on a dry run, exit 1, whose line with --accept-staging would go', async () => {
    const pair = await markedAfterTheFirst();

    const dry = await syncOnce('--dry-run');
    expect(dry.code).toBe(FAILED_EXIT);
    expect((JSON.parse(dry.stdout) as Answer).wouldBeRefusedCodes).toEqual(['STAGING_UNCONFIRMED']);
    const inLines = await syncOf(savedConfiguration(), '--dry-run');
    expect(inLines.code).toBe(FAILED_EXIT);
    expect(inLines.stdout).toContain(`would be refused (STAGING_UNCONFIRMED): ${REFUSED}`);

    expect((await syncOnce('--dry-run', '--accept-staging')).code).toBe(DONE_EXIT);
    expect(pair.calls).toEqual([]);
  });

  it('deletes what the source deleted once the line gives --accept-staging', async () => {
    const pair = await markedAfterTheFirst();

    const ran = await syncOnce('--accept-staging');

    expect(ran.code, ran.stderr).toBe(DONE_EXIT);
    expect(pair.calls).toEqual(KEYS.map((key) => [inTarget(key)]));
  });

  it('asks for the alias at a terminal, and deletes only once it is typed', async () => {
    const pair = await markedAfterTheFirst();

    const declined = await onTerminal('no', () => syncOf(savedConfiguration()));
    expect(declined.code).toBe(FAILED_EXIT);
    expect(declined.stderr).toContain(
      'TGT is a sandbox marked Staging, which may hold real data. Type TGT to run the sync:',
    );
    expect(declined.stdout).toContain('refused (DECLINED): Nothing was written.');
    expect(pair.calls).toEqual([]);

    const typed = await onTerminal('TGT', () => syncOf(savedConfiguration()));
    expect(typed.code, typed.stderr).toBe(DONE_EXIT);
    expect(pair.calls).toHaveLength(KEYS.length);
  });

  it('asks nothing of a configuration that carries no deletion, nor of a sandbox not marked', async () => {
    orgs(() => undefined);
    await keepStagingMark(TARGET_ID, true);

    const ran = await syncOf(savedConfiguration({ propagateDeletes: false }), '--json');
    expect(ran.code, ran.stderr).toBe(DONE_EXIT);

    await keepStagingMark(TARGET_ID, false);
    expect((await syncOnce()).code).toBe(DONE_EXIT);
  });

  it('is asked about past 10,000 records written too, and not at 10,000', async () => {
    const writing = () => syncOf(savedConfiguration({ propagateDeletes: false }), '--json');
    await keepStagingMark(TARGET_ID, true);

    orgs(() => undefined, 10_000);
    const upTo = await writing();
    expect(upTo.code, upTo.stderr).toBe(DONE_EXIT);

    orgs(() => undefined, 10_001);
    const past = await writing();
    expect(past.code).toBe(FAILED_EXIT);
    expect((JSON.parse(past.stdout) as Answer).refused?.code).toBe('STAGING_UNCONFIRMED');
    expect(runFiles()).toEqual([]);
  });
});
