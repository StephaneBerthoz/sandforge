import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { MEMORY_ORG_USER } from '../src/test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../src/test/memoryRestoreOrg.js';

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
    read: async () =>
      ({ objectsRead: [], objects: [], unread: [] }) as unknown as ForgeTargetAutomation,
  })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { BackupRecordStore, nodeBackupFiles } from '../src/modules/dataops/BackupRecordStore.js';
import { storeOverwriteBackup } from '../src/modules/sync/syncOverwrites.js';
import { defaultBackupStoreOf, openBackupStore } from './backupStore.js';
import { fileConfigStore } from './fileConfigStore.js';
import { main as seedMain } from './sandforge-seed.js';
import { main as syncMain } from './sandforge-sync.js';

/*
 * `--remove` of a run whose records someone changed while it was still
 * writing, by its command line: a colleague's change is kept, counted, and
 * ends on exit 3, at each removal; what the target's own automation dated
 * anew goes, whoever it writes as named.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const COLLEAGUE = fakeId('005', 77);
const INTEGRATION = fakeId('005', 66);
const ACCOUNTS = [1, 2, 3].map((n) => fakeId('001', n));
const CONTACTS = [1, 2, 3, 4, 5, 6].map((n) => fakeId('003', n));

/** The run wrote for a minute, ten minutes ago: its accounts at 5 s, its contacts at 30. */
const BEGAN = Math.floor(Date.now() / 1000) * 1000 - 10 * 60_000;
const sec = (second: number): string => new Date(BEGAN + second * 1000).toISOString();
const ACCOUNTS_AT = 5;
const CONTACTS_AT = 30;

interface RanObject {
  objectApiName: string;
  ids: string[];
}
const CREATED: RanObject[] = [
  { objectApiName: 'Account', ids: ACCOUNTS },
  { objectApiName: 'Contact', ids: CONTACTS },
];

const syncSummary = (
  created: RanObject[] = CREATED,
  overwritten?: Array<RanObject & { backup: string }>,
): unknown => ({
  tool: 'sandforge-sync',
  source: 'SRC',
  target: 'TGT',
  targetOrgId: ORG_ID,
  dryRun: false,
  startedAt: sec(0),
  finishedAt: sec(61),
  result: { status: 'success', objectResults: [], runUserId: MEMORY_ORG_USER },
  created: {
    runId: 'sandforge-sync-1',
    firstWrittenAt: sec(ACCOUNTS_AT),
    lastWriteAt: sec(60),
    lastWrittenAt: sec(60),
    objects: created,
    ...(overwritten ? { overwritten } : {}),
  },
  elapsedMs: 61_000,
});

const seedSummary = (): unknown => ({
  tool: 'sandforge-seed',
  target: 'TGT',
  targetOrgId: ORG_ID,
  dryRun: false,
  seed: 1234,
  startedAt: sec(0),
  finishedAt: sec(60),
  result: {
    templateId: 'cli-1',
    operationId: 'cli-run-1',
    status: 'success',
    runUserId: MEMORY_ORG_USER,
    objectResults: CREATED.map(({ objectApiName, ids }) => ({
      objectApiName,
      recordsCreated: ids.length,
      recordsFailed: 0,
      createdIds: ids,
      errors: [],
    })),
  },
  elapsedMs: 60_000,
});

/** Thrown in place of `process.exit`, with its code. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

interface RemovedObject {
  objectApiName: string;
  [count: string]: unknown;
}
interface RemovedJson {
  result: {
    status: string;
    objects: RemovedObject[];
    restored?: RemovedObject[];
    userNames?: Record<string, string>;
  };
  preview: {
    planned: number;
    giveBack: { objects: RemovedObject[]; notKept: number };
    userNames: Record<string, string>;
  };
  notes: string[];
}

let dir: string;
let file: string;
let org: MemoryRestoreOrg;
let stdout: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-meanwhile-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  file = join(dir, 'run.json');
  org = new MemoryRestoreOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  });
  for (const [Id, Name] of [
    [MEMORY_ORG_USER, 'Run'],
    [COLLEAGUE, 'A colleague'],
    [INTEGRATION, 'Data integration'],
  ]) {
    org.add('User', { Id, UserType: 'Standard', Name });
  }
  vi.mocked(removalOrg).mockReturnValue(org);
  vi.mocked(makeConn).mockReturnValue({
    query: vi.fn(async (soql: string) => ({
      records: soql.startsWith('SELECT OrganizationType')
        ? [{ OrganizationType: 'Developer Edition' }]
        : [{ Id: ORG_ID, IsSandbox: false }],
      totalSize: 1,
      done: true,
    })),
  } as unknown as Connection);
  stdout = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += chunk;
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitCalled(code);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** What the run wrote of `object`, as it left it. */
function written(object: string, second: number, rows: Array<{ Id: string }>): void {
  const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
  for (const row of rows) org.add(object, { ...by, ...row }, sec(second));
}
/** Someone's change of a record, `second` seconds into the run. */
function changed(object: string, record: string, second: number, by: string): void {
  org.edit(object, record, { Description: 'changed' }, by);
  org.touch(object, record, sec(second));
}
const ids = (object: string): string[] => org.all(object).map((row) => row.Id);

/** `--remove` of the run by `main`: its exit code, 0 when it ended by itself, and what it printed. */
async function remove(
  main: (argv: string[]) => Promise<void>,
  ...flags: string[]
): Promise<{ code: number; json: RemovedJson | undefined; said: string }> {
  stdout = '';
  let code = 0;
  try {
    await main(['node', 'sandforge', '--remove', file, '--target', 'TGT', ...flags]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    code = err.code ?? 0;
  }
  const json = flags.includes('--json') ? (JSON.parse(stdout) as RemovedJson) : undefined;
  return { code, json, said: stdout };
}
const lineOf = (objects: RemovedObject[] | undefined, name: string): RemovedObject | undefined =>
  objects?.find(({ objectApiName }) => objectApiName === name);

describe.each([
  { name: 'sync', main: syncMain, summary: () => syncSummary() },
  { name: 'seed', main: seedMain, summary: seedSummary },
])('sandforge $name --remove, of records someone changed as they were written', (command) => {
  const { main, summary } = command;

  beforeEach(() => {
    writeFileSync(file, JSON.stringify(summary()));
    written(
      'Account',
      ACCOUNTS_AT,
      ACCOUNTS.map((Id) => ({ Id })),
    );
    written(
      'Contact',
      CONTACTS_AT,
      CONTACTS.map((Id, n) => ({ Id, AccountId: ACCOUNTS[n % 3] })),
    );
  });
  /** An integration that writes to each record three seconds after the run made it. */
  const integrated = (): void => {
    for (const id of ACCOUNTS) changed('Account', id, ACCOUNTS_AT + 3, INTEGRATION);
    for (const id of CONTACTS) changed('Contact', id, CONTACTS_AT + 3, INTEGRATION);
  };

  it('keeps a colleague’s, says so and exits 3, again at the next, and takes it with --include-changed', async () => {
    changed('Contact', CONTACTS[0], 45, COLLEAGUE);

    const first = await remove(main);
    expect(first.code).toBe(3);
    expect(first.said).toContain('1 kept, changed by someone else while the run was still writing');
    expect(ids('Contact')).toEqual([CONTACTS[0]]);
    expect(ids('Account')).toEqual([ACCOUNTS[0]]);

    const second = await remove(main, '--json');
    expect(second.code).toBe(3);
    expect(lineOf(second.json?.result.objects, 'Contact')).toMatchObject({
      deleted: 0,
      keptChanged: 1,
      keptChangedDuring: 1,
    });
    expect(ids('Contact')).toEqual([CONTACTS[0]]);

    const last = await remove(main, '--include-changed');
    expect(last.code).toBe(0);
    expect([...ids('Contact'), ...ids('Account')]).toEqual([]);
  });

  it('takes what an integration dated anew, exits 0, and names it', async () => {
    integrated();

    const { code, json } = await remove(main, '--json');

    expect(code).toBe(0);
    expect(json?.result.status).toBe('success');
    expect(lineOf(json?.result.objects, 'Contact')).toMatchObject({
      deleted: 6,
      keptChanged: 0,
      redatedByAutomation: { count: 6, users: [INTEGRATION] },
    });
    expect(json?.result.userNames).toEqual({ [INTEGRATION]: 'Data integration' });
    expect([...ids('Contact'), ...ids('Account')]).toEqual([]);
  });

  it('takes the integration’s records of a removal cut part way, run again', async () => {
    integrated();
    org.beforeDelete = () => {
      org.beforeDelete = undefined;
      process.emit('SIGINT');
    };

    const cut = await remove(main);
    expect(cut.code).toBeGreaterThan(0);
    expect(ids('Contact')).toEqual([]);
    expect(ids('Account')).toHaveLength(3);

    // Alone, three accounts of a run of nine: their last change was counted by the first.
    const again = await remove(main);
    expect(again.code).toBe(0);
    expect(ids('Account')).toEqual([]);
  });
});

describe('sandforge sync --remove, of records it wrote over that someone changed meanwhile', () => {
  /** Twenty-four accounts the target held, whose name the run wrote over. */
  const HELD = Array.from({ length: 24 }, (_, n) => fakeId('001', 101 + n));
  const RUN = 'sandforge-sync-1';

  beforeEach(() => {
    const store = defaultBackupStoreOf();
    expect(openBackupStore(store)).toBeUndefined();
    const backup = storeOverwriteBackup({
      runId: RUN,
      orgId: 'TGT',
      organizationId: ORG_ID,
      files: new BackupRecordStore(nodeBackupFiles(store)),
      meta: fileConfigStore(join(store, 'snapshots.json')),
    });
    return backup
      .keep(
        'Account',
        HELD.map((Id) => ({ Id, Name: 'Before' })),
      )
      .then(() => {
        backup.close();
        const overwritten = { objectApiName: 'Account', backup: `sync-before-${RUN}`, ids: HELD };
        writeFileSync(file, JSON.stringify(syncSummary([], [overwritten])));
        const old = { CreatedDate: '2025-01-15T08:00:00.000Z', LastModifiedById: MEMORY_ORG_USER };
        for (const Id of HELD) org.add('Account', { Id, Name: 'After', ...old }, sec(20));
      });
  });
  /** How many accounts go by each name. */
  const names = (): Record<string, number> => {
    const count: Record<string, number> = {};
    for (const { Name } of org.all('Account')) {
      count[String(Name)] = (count[String(Name)] ?? 0) + 1;
    }
    return count;
  };
  const theirs = (record: string, by: string): void => {
    org.edit('Account', record, { Name: 'Theirs' }, by);
    org.touch('Account', record, sec(40));
  };

  it('leaves the value a colleague gave one, exits 3, again at the next, and gives it back with --include-changed', async () => {
    theirs(HELD[0], COLLEAGUE);

    const first = await remove(syncMain, '--json');
    expect(first.code).toBe(3);
    expect(lineOf(first.json?.result.restored, 'Account')).toMatchObject({
      restored: 23,
      keptChanged: 1,
      keptChangedDuring: 1,
    });
    expect(names()).toEqual({ Theirs: 1, Before: 23 });

    expect((await remove(syncMain)).code).toBe(3);
    expect(names()).toEqual({ Theirs: 1, Before: 23 });

    expect((await remove(syncMain, '--include-changed')).code).toBe(0);
    expect(names()).toEqual({ Before: 24 });
  });

  it('gives back what an integration dated anew, exits 0, and names it', async () => {
    for (const id of HELD) theirs(id, INTEGRATION);

    const { code, json } = await remove(syncMain, '--json');

    expect(code).toBe(0);
    expect(json?.result.userNames).toEqual({ [INTEGRATION]: 'Data integration' });
    expect(names()).toEqual({ Before: 24 });
  });

  /** The lines of `said` about the accounts given back, and the ones under them. */
  const accountLines = (said: string): string[] => {
    const lines = said.split('\n');
    const at = lines.findIndex((line) => line.startsWith('  Account: '));
    const next = lines.findIndex((line, n) => n > at && !line.startsWith('      '));
    return lines.slice(at, next);
  };

  it('says beforehand, with --preview, whose accounts stay and who changed them, as the removal then does', async () => {
    theirs(HELD[0], COLLEAGUE);
    org.edit('Account', HELD[1], { Name: 'Since' }, INTEGRATION);
    org.trash('Account', HELD[2]);

    const { code, said } = await remove(syncMain, '--preview');
    expect(code).toBe(0);
    expect(accountLines(said)).toEqual([
      '  Account: 21 of 24 to give back their values from before the run; 1 left as they are, ' +
        'changed since the run, 1 left as they are, changed by someone else while the run was ' +
        'still writing, 1 no longer in the org',
      '      last changed by: A colleague 1 · Data integration 1',
    ]);
    // What it now reads is no longer said unread, and nothing was written.
    expect(said).not.toContain('to give back were changed since');
    expect(org.updates).toEqual([]);

    const { json } = await remove(syncMain, '--preview', '--json');
    expect(json?.preview).toMatchObject({
      planned: 0,
      giveBack: {
        objects: [
          {
            objectApiName: 'Account',
            upTo: 24,
            toGiveBack: 21,
            changedSince: 2,
            keptChanged: 2,
            keptChangedDuring: 1,
            changedBy: { [COLLEAGUE]: 1, [INTEGRATION]: 1 },
            alreadyGone: 1,
            unread: 0,
          },
        ],
        notKept: 0,
      },
      userNames: { [COLLEAGUE]: 'A colleague', [INTEGRATION]: 'Data integration' },
    });

    const removed = await remove(syncMain, '--json');
    expect(lineOf(removed.json?.result.restored, 'Account')).toMatchObject({
      restored: 21,
      keptChanged: 2,
      keptChangedDuring: 1,
      alreadyGone: 1,
    });
  });

  it('names beforehand, with --preview, who it reads as the automation, and says how to keep one of theirs', async () => {
    for (const id of HELD) theirs(id, INTEGRATION);

    const { said } = await remove(syncMain, '--preview');

    expect(accountLines(said)).toEqual([
      '  Account: 24 of 24 to give back their values from before the run',
      expect.stringContaining('24 last changed as the run wrote by Data integration, who changed'),
    ]);
    expect(said).toContain("to keep a record read as the target's automation's, change any field");
  });

  it('counts all of them to give back with --include-changed, and how many someone changed', async () => {
    theirs(HELD[0], COLLEAGUE);

    const { said } = await remove(syncMain, '--preview', '--include-changed');

    expect(accountLines(said)).toEqual([
      '  Account: 24 of 24 to give back their values from before the run, 1 of them changed since',
      '      last changed by: A colleague 1',
    ]);
  });

  it('says of accounts it cannot read that a removal would not give them back', async () => {
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (/ FROM Account WHERE Id IN/.test(soql)) throw new Error('QUERY_TIMEOUT: too long');
      return query(soql);
    };

    const { said } = await remove(syncMain, '--preview');

    expect(accountLines(said)).toEqual([
      '  Account: 0 of 24 to give back their values from before the run; 24 left, not read',
      '      QUERY_TIMEOUT: too long',
    ]);
  });

  it('says its rule of a run that created nothing without what goes from under a record that stays', async () => {
    const { said } = await remove(syncMain);

    expect(said).toContain(
      'stay as they are (--include-changed gives them back their values from before the run)',
    );
    expect(said).toContain(
      "is read as the target's automation, and is deleted, or gets its values back (--preview counts it",
    );
    expect(said).not.toContain('under a record that stays');
    // As the page's confirmation says it.
    expect(said).toContain(
      'a record changed by hand as the run was writing, signed in as the user it writes as, ' +
        'cannot be told from what the run wrote: it gets its values back with the rest',
    );

    const { said: told } = await remove(syncMain, '--include-changed');
    expect(told).not.toContain('go too');
  });
});
