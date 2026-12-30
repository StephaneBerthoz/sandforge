/**
 * A delta `sandforge-sync` run that deletes two accounts as the source had,
 * a contact of the first being related to the second by hand: the relation is
 * gone for good, Salesforce bringing it back with neither. The run keeps what
 * it held before its first delete, its summary and its file name it, and its
 * removal makes it again.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SyncExecutionResult, SyncSimulationResult } from '@sandforge/shared';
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
// Nothing of the target's automation runs on what the run and its removal write.
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async (_org: string, objects: readonly string[]) => ({
      objectsRead: [...objects],
      objects: objects.map((objectApiName) => ({ objectApiName, flows: [], triggers: [] })),
      bypassGrants: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { DONE_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { main } from './sandforge-sync.js';
import { loadOrg, makeConn } from './sfSession.js';
import { runInProcess } from './testing/envWorld.js';
import { MEMORY_ORG_USER } from '../src/test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../src/test/memoryRestoreOrg.js';
import { fakeId } from '../src/test/sampleSource.js';
import { datesIn } from '../src/modules/forge/movedDates.js';
import { noteStorageWritten } from '../src/modules/forge/storageWritten.js';

const RELATION = 'AccountContactRelation';
const [A1, A2] = [1, 2].map((n) => fakeId('001', n));
const CONTACT = fakeId('003', 1);
const BY_HAND = fakeId('07k', 1);

const field = (name: string, type = 'string', over: Record<string, unknown> = {}) => ({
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
const describedAs = (name: string) => ({
  name,
  createable: true,
  updateable: true,
  deletable: true,
  recordTypeInfos: [],
  childRelationships:
    name === 'Account'
      ? ['Contact', RELATION].map((childSObject) => ({
          childSObject,
          field: 'AccountId',
          cascadeDelete: true,
          restrictedDelete: false,
          deprecatedAndHidden: false,
        }))
      : [],
  fields:
    name === RELATION
      ? [field('Id', 'id'), field('ContactId'), field('AccountId'), field('Roles')]
      : [
          field('Id', 'id'),
          field('Name'),
          field('Ext_Id__c', 'string', { externalId: true, idLookup: true, unique: true }),
        ],
});
const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });

let dir: string;
let target: MemoryRestoreOrg;
/** What the next undelete ends on, for a test that has it fail: those after it go through. */
let undeleteOnce: ((ids: string[]) => Promise<unknown>) | undefined;

/** A source that deleted both accounts since the run before, and the target that holds them. */
function orgs(): void {
  target = new MemoryRestoreOrg({
    Account: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
    ],
    Contact: [{ childSObject: RELATION, field: 'ContactId', cascadeDelete: true }],
  });
  // As the target held them a minute before the run began.
  const before = new Date(Date.now() - 60_000).toISOString();
  const held = (name: string, row: { Id: string } & Record<string, unknown>) =>
    target.add(name, row, before);
  held('User', { Id: MEMORY_ORG_USER, UserType: 'Standard' });
  held('Account', { Id: A1, Name: 'One', Ext_Id__c: 'K1' });
  held('Account', { Id: A2, Name: 'Two', Ext_Id__c: 'K2' });
  held('Contact', { Id: CONTACT, AccountId: A1, LastModifiedById: MEMORY_ORG_USER });
  held(RELATION, {
    Id: BY_HAND,
    ContactId: CONTACT,
    AccountId: A2,
    IsDirect: false,
    Roles: 'Influencer',
  });
  const organization = (Id: string) => page([{ Id, IsSandbox: true }]);
  const shared = {
    version: '66.0',
    describe: async (name: string) => describedAs(name),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      FileStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      SingleEmail: { Max: 5_000, Remaining: 5_000 },
    }),
    identity: async () => ({ user_id: MEMORY_ORG_USER }),
  };
  const source = {
    ...shared,
    queryMore: async () => page([]),
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) return organization('00D000000000001AAA');
      if (/COUNT\(\)/.test(soql)) return { records: [], totalSize: 0, done: true };
      if (soql.includes('IsDeleted = true')) {
        return page(
          ['K2', 'K1'].map((key, n) => ({
            Id: fakeId('001', 800 + n),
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
    sobject: (name: string) => ({ describe: async () => describedAs(name) }),
  };
  const destination = {
    ...shared,
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      if (soql.includes('FROM Organization')) return organization('00D000000000002AAA');
      if (/COUNT\(\)/.test(soql)) return { records: [], totalSize: 2, done: true };
      return target.query(soql, options);
    },
    queryMore: async (url: string) => target.queryMore(url),
    soap: {
      getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
      getUserInfo: async () => ({ userId: MEMORY_ORG_USER }),
      undelete: async (ids: string[]) => {
        const once = undeleteOnce;
        undeleteOnce = undefined;
        return once ? once(ids) : target.undelete(ids);
      },
    },
    sobject: (name: string) => ({
      describe: async () => describedAs(name),
      destroy: async (ids: string[]) => target.destroy(name, ids),
      create: async (records: Array<Record<string, unknown>>) => target.create(name, records),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : destination) as unknown as Connection,
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-relations-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
  undeleteOnce = undefined;
  orgs();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** The delta of a saved configuration of accounts, matched by their key. */
const sync = (...more: string[]) => {
  const file = join(dir, 'accounts.sandforge-sync.json');
  writeFileSync(
    file,
    JSON.stringify({
      id: 'accounts',
      name: 'Accounts',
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
          batchSize: 200,
          insertOrder: 0,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
    }),
  );
  const store = join(dir, 'store');
  const orgsOf = ['--source', 'SRC', '--target', 'TGT'];
  return runInProcess(() =>
    main([
      'node',
      'sandforge-sync.ts',
      '--config-file',
      file,
      '--store',
      store,
      ...orgsOf,
      ...more,
    ]),
  );
};
const remove = (path: string, ...more: string[]) =>
  runInProcess(() =>
    main(['node', 'sandforge-sync.ts', '--remove', path, '--target', 'TGT', ...more]),
  );

interface Summary {
  created: { runId: string; relationsKept?: { backup: string; ids: string[] } };
}

/** The delta run, after the one it looks for deletions from, and its summary beside its file. */
async function deletedBoth(): Promise<{ summary: string; printed: Summary }> {
  const before = await sync('--json');
  expect(before.code, before.stderr).toBe(DONE_EXIT);
  const ran = await sync('--json');
  expect(ran.code, ran.stderr).toBe(DONE_EXIT);
  for (const name of ['Account', 'Contact', RELATION]) expect(target.all(name), name).toEqual([]);
  const summary = join(dir, 'run.json');
  writeFileSync(summary, ran.stdout);
  return { summary, printed: JSON.parse(ran.stdout) as Summary };
}

describe('sandforge-sync, a relation a person made with a contact of an account it deletes', () => {
  it('is named in the summary and the run file, what it held kept in the backup store alone', async () => {
    const { printed } = await deletedBoth();

    expect(printed.created.relationsKept?.ids).toEqual([BY_HAND]);
    const runs = join(dir, 'sync-runs');
    const lines = readdirSync(runs)
      .filter((name) => name.endsWith('.ndjson'))
      .map((name) => readFileSync(join(runs, name), 'utf8'))
      .join('');
    // Before the line of the first delete, and without its role.
    expect(lines).toContain('"relationsKept"');
    expect(lines.indexOf('"relationsKept"')).toBeLessThan(lines.indexOf('"deleted"'));
    expect(lines + JSON.stringify(printed)).not.toContain('Influencer');
  });

  it('is counted by the dry run as the run then counts it, though accounts alone are configured', async () => {
    expect((await sync('--json')).code).toBe(DONE_EXIT);
    const dry = await sync('--dry-run', '--json');

    expect(dry.code, dry.stderr).toBe(DONE_EXIT);
    const { simulation } = JSON.parse(dry.stdout) as { simulation: SyncSimulationResult };
    expect(simulation.objects[0].delta).toMatchObject({ deleted: 2, relationsNotComingBack: 1 });
    expect(simulation.objects[0].notes).toContainEqual(
      expect.stringContaining('Up to 1 relation(s) of contacts to other accounts'),
    );
    expect(target.all(RELATION)).toHaveLength(1);

    const ran = JSON.parse((await sync('--json')).stdout) as { result: SyncExecutionResult };
    expect(ran.result.objectResults[0].delta).toMatchObject({
      deleted: 2,
      relationsNotComingBack: 1,
    });
  });

  it('is made again by the removal from the summary alone, after the preview said so', async () => {
    const { summary } = await deletedBoth();
    rmSync(join(dir, 'sync-runs'), { recursive: true, force: true });

    const preview = await remove(summary, '--preview', '--json');
    expect(JSON.parse(preview.stdout), preview.stderr).toMatchObject({
      preview: {
        bringBack: expect.arrayContaining([{ objectApiName: RELATION, upTo: 0, madeAgain: 1 }]),
      },
    });

    const removed = await remove(summary);

    expect(removed.code, removed.stderr).toBe(DONE_EXIT);
    expect(removed.stdout).toContain(
      `  ${RELATION}: 1 the run deleted that Salesforce brings back no more, to make again under ` +
        'new Ids with what the run kept of them',
    );
    expect(removed.stdout).toContain('1 made again under new Ids');
    expect(target.all('Account')).toHaveLength(2);
    expect(target.all(RELATION)).toEqual([
      expect.objectContaining({ ContactId: CONTACT, AccountId: A2, Roles: 'Influencer' }),
    ]);
  });

  // The contact is in neither list of the run: it went with its account, and only that one is left.
  it.each([
    {
      how: 'refuses the account of its contact, its row locked',
      fails: async (ids: string[]) => {
        const locked = { statusCode: 'UNABLE_TO_LOCK_ROW', message: 'unable to obtain access' };
        return Promise.all(
          ids.map(async (id) =>
            id === A1
              ? { id, success: false, errors: [locked] }
              : ((await target.undelete([id])) as unknown[])[0],
          ),
        );
      },
      back: 1,
    },
    {
      how: 'breaks before it answers',
      fails: async (): Promise<never> => {
        throw new Error('read ECONNRESET');
      },
      back: 0,
    },
  ])('stays to make again when the first undelete $how', async ({ fails, back }) => {
    const { summary } = await deletedBoth();
    undeleteOnce = fails;

    const first = await remove(summary);

    expect(first.code, first.stderr).toBe(PARTIAL_EXIT);
    expect(target.all('Account')).toHaveLength(back);
    expect(first.stdout).toContain('the next removal of the run makes it again');
    expect(first.stdout).not.toContain('cannot be made again');

    const next = await remove(summary);

    expect(next.code, next.stderr).toBe(DONE_EXIT);
    expect(next.stdout).toContain('1 made again under new Ids');
    expect(target.all('Account')).toHaveLength(2);
    expect(target.all(RELATION)).toEqual([
      expect.objectContaining({ ContactId: CONTACT, AccountId: A2, Roles: 'Influencer' }),
    ]);
  });

  it('leaves the contact read, once back, by the date the run that made it left', async () => {
    const dates = () =>
      datesIn('00D000000000002AAA')
        .reading(target)
        .query(`SELECT Id, LastModifiedDate FROM Contact WHERE Id IN ('${CONTACT}')`);
    noteStorageWritten('00D000000000002AAA', { Account: 2, Contact: 1 }, { over: [] });
    target.touch('Contact', CONTACT, '2026-10-13T08:00:00.000Z');
    const { summary } = await deletedBoth();

    expect((await remove(summary)).code).toBe(DONE_EXIT);

    // The run names no contact: it went with its account, and came back with it.
    expect(target.all('Contact')[0].LastModifiedDate).not.toBe('2026-10-13T08:00:00.000Z');
    expect((await dates()).records).toEqual([
      expect.objectContaining({ LastModifiedDate: '2026-10-13T08:00:00.000Z' }),
    ]);
  });

  it('is said gone for good, the removal ending partial, once what it held is kept no more', async () => {
    const { summary } = await deletedBoth();
    rmSync(join(dir, 'backups'), { recursive: true });

    const removed = await remove(summary);

    expect(removed.code, removed.stderr).toBe(PARTIAL_EXIT);
    expect(removed.stdout).toContain(
      `  ${RELATION}: 1 the run deleted that Salesforce brings back no more, deleted before`,
    );
    expect(target.all(RELATION)).toEqual([]);
  });
});
