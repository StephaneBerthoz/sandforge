/**
 * A run that made records, then a delta that deleted some of them as the
 * source had, taken back from the last to the first. The records deleted come
 * back, some of them with the one they hang from, which their undelete dates
 * anew: that is no change since the first run, and what a person changed of
 * them, before the delta or after its removal, still is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import { MEMORY_ORG_USER, type MemoryChild } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { fakeId } from '../../test/sampleSource';
import { SeedRunCreations } from '../seed/SeedRunCreations';
import { DeletionsCarried } from './deletionsCarried';
import { earlierRunsOfTarget } from './earlierRunsOfTarget';
import { keepingRelations } from './relationsTaken';
import { stampsBeforeDelete } from './syncOverwrites';
import {
  SYNC_RUNS_DIR,
  SyncRunCreations,
  type SyncRunCreationsDeps,
  type SyncRunKept,
} from './SyncRunCreations';
import { removeSyncRun } from './SyncRunRemoval';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const COLLEAGUE = fakeId('005', 77);

const CHILDREN: Readonly<Record<string, MemoryChild[]>> = {
  Account: [
    { childSObject: 'Account', field: 'ParentId' },
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Entitlement', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Order', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
  ],
  Contact: [
    { childSObject: 'Contact', field: 'ReportsToId' },
    { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
    { childSObject: 'Case', field: 'ContactId', restrictedDelete: true },
  ],
  Opportunity: [
    { childSObject: 'OpportunityContactRole', field: 'OpportunityId', cascadeDelete: true },
  ],
};

/** A record, by its object and its number, and what it holds. */
type Row = readonly [objectApiName: string, n: number, fields?: Record<string, unknown>];

const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Opportunity: '006',
  OpportunityContactRole: '00K',
  AccountContactRelation: '07k',
  Case: '500',
  Entitlement: '550',
  Order: '801',
  Task: '00T',
};
const idOf = (objectApiName: string, n: number): string => fakeId(PREFIXES[objectApiName], n);
const account = (n: number): string => idOf('Account', n);
const contact = (n: number): string => idOf('Contact', n);

interface Dataset {
  /** What the first run made, in the order it wrote it. */
  made: readonly Row[];
  /** What is in the target beside it: a record the platform made, or a person. */
  beside?: readonly Row[];
  /** What the delta deletes, its objects in the order it writes them. */
  deletes: ReadonlyArray<readonly [objectApiName: string, ns: readonly number[]]>;
  /** Of those, how many Salesforce brings back no more. */
  lost?: number;
  /** The relations it brings back no more, which the removal makes again. */
  madeAgain?: number;
}

const WON = { IsWon: true, IsClosed: true, StageName: 'Closed Won' };

const DATASETS: Readonly<Record<string, Dataset>> = {
  'two accounts, and a contact the source had deleted before its account': {
    made: [
      ['Account', 1],
      ['Account', 2],
      ['Account', 3],
      ['Contact', 1, { AccountId: account(1) }],
      ['Contact', 2, { AccountId: account(1) }],
      ['Contact', 3, { AccountId: account(2) }],
      ['Contact', 4, { AccountId: account(3) }],
    ],
    deletes: [
      ['Account', [1, 2]],
      ['Contact', [1, 2, 3]],
    ],
  },
  'three accounts held by an opportunity won, an entitlement and a case': {
    made: [
      ['Account', 1],
      ['Account', 2],
      ['Account', 3],
      ['Entitlement', 1, { AccountId: account(2) }],
      ...[1, 2, 3, 4, 5, 6].map((n): Row => [
        'Contact',
        n,
        { AccountId: account(Math.ceil(n / 2)) },
      ]),
      ['Opportunity', 1, { AccountId: account(1), ...WON }],
      ['Case', 1, { AccountId: account(3), ContactId: contact(5) }],
    ],
    deletes: [
      ['Account', [1, 2, 3]],
      ['Entitlement', [1]],
      ['Contact', [1, 2, 3, 4, 5, 6]],
      ['Opportunity', [1]],
      ['Case', [1]],
    ],
    lost: 3,
  },
  'an account whose contact a person tied to another': {
    made: [
      ['Account', 1],
      ['Account', 2],
      ['Account', 3],
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): Row => [
        'Contact',
        n,
        { AccountId: account(n <= 2 ? 1 : n <= 5 ? 2 : 3) },
      ]),
    ],
    beside: [
      [
        'AccountContactRelation',
        1,
        { AccountId: account(3), ContactId: contact(1), IsDirect: false, Roles: 'Influencer' },
      ],
    ],
    deletes: [
      ['Account', [1]],
      ['Contact', [1, 2]],
    ],
    // The relation: both its ends are deleted.
    madeAgain: 1,
  },
  'a parent account and all that hangs from both': {
    made: [
      ['Account', 1],
      ['Account', 2, { ParentId: account(1) }],
      ['Account', 3],
      ...[1, 2, 3, 4, 5, 6].map((n): Row => [
        'Contact',
        n,
        {
          AccountId: account(Math.ceil(n / 2)),
          ...(n === 2 || n === 3 ? { ReportsToId: contact(1) } : {}),
        },
      ]),
      [
        'AccountContactRelation',
        1,
        { AccountId: account(2), ContactId: contact(5), IsDirect: false, Roles: 'Evaluator' },
      ],
      ['Opportunity', 1, { AccountId: account(1), StageName: 'Prospecting' }],
      ['Case', 1, { AccountId: account(2), ContactId: contact(3) }],
      ['Order', 1, { AccountId: account(2), Status: 'Draft' }],
    ],
    beside: [
      ['OpportunityContactRole', 1, { OpportunityId: idOf('Opportunity', 1) }],
      ...[1, 2, 3, 4, 5, 6].map((n): Row => [
        'AccountContactRelation',
        10 + n,
        { AccountId: account(Math.ceil(n / 2)), ContactId: contact(n), IsDirect: true },
      ]),
    ],
    deletes: [
      ['Account', [1, 2, 3]],
      ['Contact', [1, 2, 3, 4, 5, 6]],
      ['AccountContactRelation', [1, 11, 12, 13, 14, 15, 16]],
      ['Opportunity', [1]],
      ['Case', [1]],
      ['Order', [1]],
    ],
    lost: 1,
    // The first run made it: its own removal takes it under its new id.
    madeAgain: 1,
  },
};

/** The files of the runs of a module, in memory. */
function memoryStore(runsDir: string = SYNC_RUNS_DIR): SyncRunCreations {
  const files = new Map<string, string>();
  const read = (filePath: string): string => {
    const text = files.get(filePath);
    if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return text;
  };
  const deps: SyncRunCreationsDeps = {
    storagePath: path.join(path.sep, 'storage'),
    runsDir,
    readFile: async (filePath) => read(filePath),
    writeFile: async (filePath, content) => void files.set(filePath, content),
    appendFile: async (filePath, content) =>
      void files.set(filePath, (files.get(filePath) ?? '') + content),
    rename: async (from, to) => {
      files.set(to, read(from));
      files.delete(from);
    },
    mkdir: async () => undefined,
    rm: async (filePath) => void files.delete(filePath),
    listFiles: async (dirPath) =>
      [...files]
        .filter(([filePath]) => path.dirname(filePath) === dirPath)
        .map(([filePath, text]) => ({ name: path.basename(filePath), size: text.length })),
  };
  return new SyncRunCreations(deps);
}

/** Minutes of the scenario, on the clock of the org and of this machine alike. */
const START = Date.parse('2026-10-14T08:00:00.000Z');
const at = (minute: number): void => void vi.setSystemTime(START + minute * 60_000);

let org: MemoryRestoreOrg;
let store: SyncRunCreations;
let seeds: SeedRunCreations;
/** The values of the records a sync wrote over, as its backup keeps them. */
let before: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(0);
  org = new MemoryRestoreOrg(CHILDREN);
  store = memoryStore();
  seeds = new SeedRunCreations(memoryStore('seed-runs'));
  before = new Map();
  org.add('User', { Id: MEMORY_ORG_USER, UserType: 'Standard', Name: 'Run' });
  org.add('User', { Id: COLLEAGUE, UserType: 'Standard', Name: 'Colleague' });
});
afterEach(() => {
  vi.useRealTimers();
});

const start = (runId: string) => ({
  runId,
  configId: 'cfg-1',
  configName: 'Accounts',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  runUserId: MEMORY_ORG_USER,
});

const kept = async (runId: string): Promise<SyncRunKept> => {
  const run = (await store.get(runId)) ?? (await seeds.get(runId));
  if (!run) throw new Error(`The run ${runId} is not kept`);
  return run;
};

/** The first run: its records in the org, and named in its file. */
async function made(runId: string, { made: rows, beside = [] }: Dataset): Promise<void> {
  const recorder = store.recorder(start(runId));
  const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
  const add = ([name, n, fields]: Row): void =>
    void org.add(name, { Id: idOf(name, n), ...by, ...fields });
  rows.forEach(add);
  beside.forEach(add);
  for (const name of new Set(rows.map(([of]) => of))) {
    recorder.note(
      name,
      rows.filter(([of]) => of === name).map(([, n]) => idOf(name, n)),
    );
  }
  await recorder.end({ status: 'success' });
}

/** A seed of the same records. */
async function seeded(runId: string, { made: rows }: Dataset): Promise<void> {
  for (const [name, n, fields] of rows) {
    org.add(name, {
      Id: idOf(name, n),
      CreatedById: MEMORY_ORG_USER,
      LastModifiedById: MEMORY_ORG_USER,
      ...fields,
    });
  }
  await seeds.record({
    runId,
    targetOrgId: 'tgt-org',
    status: 'success',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    runUserId: MEMORY_ORG_USER,
    objectResults: [...new Set(rows.map(([of]) => of))].map((objectApiName) => ({
      objectApiName,
      createdIds: rows
        .filter(([of]) => of === objectApiName)
        .map(([, n]) => idOf(objectApiName, n)),
    })),
  });
}

/** A sync that writes over a field of every record of a dataset. */
async function wroteOver(
  runId: string,
  { made: rows }: Dataset,
  field = 'Description',
): Promise<void> {
  const recorder = store.recorder(start(runId));
  const query = async (soql: string) => (await org.query(soql)).records;
  for (const name of new Set(rows.map(([of]) => of))) {
    const ids = rows.filter(([of]) => of === name).map(([, n]) => idOf(name, n));
    before = new Map(before).set(
      name,
      ids.map((Id) => ({
        Id,
        [field]: org.all(name).find((row) => row.Id === Id)?.[field] ?? null,
      })),
    );
    recorder.overwriting?.(name, 'sync-before', ids, await stampsBeforeDelete(query, name, ids));
    for (const id of ids) org.edit(name, id, { [field]: 'Of the source' }, MEMORY_ORG_USER);
    recorder.overwrote?.(name, []);
  }
  await recorder.end({ status: 'success' });
}

/** What the target's describe of an object says of the lookups at it. */
const describeTarget = async (name: string) => {
  const marked = (as: 'cascadeDelete' | 'restrictedDelete') =>
    new Set(
      (CHILDREN[name] ?? [])
        .filter((child) => child[as])
        .map(({ childSObject, field }) => `${childSObject}.${field}`),
    );
  return {
    deletedWith: marked('cascadeDelete'),
    heldBy: marked('restrictedDelete'),
    ...(name === 'Opportunity'
      ? {
          fields: ['AccountId', 'IsWon'].map((field) => ({
            name: field,
            queryable: true,
            createable: field === 'AccountId',
            isReference: field === 'AccountId',
          })),
        }
      : {}),
    ...(name === 'AccountContactRelation'
      ? {
          fields: ['ContactId', 'AccountId', 'Roles'].map((field) => ({
            name: field,
            queryable: true,
            createable: true,
            isReference: field.endsWith('Id'),
          })),
        }
      : {}),
  };
};

/** The delta: what the source had deleted, deleted in the target as a run does. */
async function deleted(runId: string, { deletes }: Dataset): Promise<void> {
  const recorder = store.recorder(start(runId));
  const query = async (soql: string) => (await org.query(soql)).records;
  const carried = new DeletionsCarried({
    objects: deletes.map(([name]) => name).reverse(),
    describe: describeTarget,
    query,
    stamps: (name, ids) => stampsBeforeDelete(query, name, ids),
    write: async (name, ids) => {
      await recorder.deleting?.(name, ids);
      const answers = (await org.destroy(name, [...ids])) as Array<{
        success: boolean;
        errors?: Array<{ message: string }>;
      }>;
      recorder.deleteAnswered?.(
        name,
        ids.filter((_, place) => !answers[place].success),
      );
      return {
        outcomes: answers.map(({ success, errors = [] }) => ({
          success,
          errors: errors.map(({ message }) => message),
        })),
        notes: [],
      };
    },
    creations: recorder,
    onDeleted: (name, ids, held) => recorder.deleted?.(name, ids, held),
    ...keepingRelations(
      {
        id: `sync-before-${runId}`,
        keep: async (name, records) =>
          void (before = new Map(before).set(name, [...(before.get(name) ?? []), ...records])),
      },
      recorder,
    ),
  });
  for (const [name, ns] of [...deletes].reverse()) {
    await carried.take(
      name,
      ns.map((n) => idOf(name, n)),
    );
  }
  await carried.send();
  await recorder.end({ status: 'success' });
}

/**
 * The deletions of a run, its objects in the order `deletes` writes them: as
 * the JSON of the command names them, an account before the contacts that went
 * with it, where the run's file names the contacts first.
 */
const asItsJson = (run: SyncRunKept, { deletes }: Dataset): SyncRunKept => {
  const place = (name: string): number => {
    const at = deletes.findIndex(([of]) => of === name);
    return at < 0 ? deletes.length : at;
  };
  const deleted = [...(run.deleted ?? [])].sort(
    (a, b) => place(a.objectApiName) - place(b.objectApiName),
  );
  return { ...run, deleted };
};

/** Take a run back, told of the runs before it, as the panel and the command line do. */
async function takenBack(runId: string, read: (run: SyncRunKept) => SyncRunKept = (run) => run) {
  const run = read(await kept(runId));
  const { earlierRuns, updateRemoval } = await earlierRunsOfTarget(run, store, [seeds]);
  const { result } = await removeSyncRun({
    run,
    org,
    includeChanged: false,
    runUserId: MEMORY_ORG_USER,
    store: (await store.get(runId)) ? { updateRemoval } : seeds,
    backups: {
      batches: async (_operationId, objectApiName) => ({
        async *[Symbol.asyncIterator]() {
          yield [...(before.get(objectApiName) ?? [])];
        },
      }),
    },
    undelete: (ids) => org.undelete(ids),
    create: (name, records) => org.create(name, records),
    earlierRuns,
  });
  return result;
}

/** The records an object's removal left as changed since, by object. */
const keptChanged = ({ objects }: Awaited<ReturnType<typeof takenBack>>): Record<string, number> =>
  Object.fromEntries(
    objects.flatMap(({ objectApiName, keptChanged: left }) =>
      left > 0 ? [[objectApiName, left]] : [],
    ),
  );

/** The records of a dataset's first run still in the org. */
const left = ({ made: rows }: Dataset): string[] =>
  rows.flatMap(([name, n]) =>
    org.all(name).some(({ Id }) => Id === idOf(name, n)) ? [`${name} ${n}`] : [],
  );

describe('a run, then a delta that deleted some of its records, taken back last first', () => {
  describe.each(Object.entries(DATASETS))('%s', (_, dataset) => {
    it.each([
      ['its file', (run: SyncRunKept) => run],
      ['its JSON', (run: SyncRunKept) => asItsJson(run, dataset)],
    ])('takes the first back whole, the delta read from %s', async (_from, read) => {
      await made('first', dataset);
      at(30);
      await deleted('delta', dataset);
      at(60);
      const back = await takenBack('delta', read);
      const count = (of: 'goneForGood' | 'madeAgain'): number =>
        (back.undeleted ?? []).reduce((sum, object) => sum + (object[of] ?? 0), 0);
      expect(count('goneForGood')).toBe(dataset.lost ?? 0);
      expect(count('madeAgain')).toBe(dataset.madeAgain ?? 0);
      expect(back.status).toBe(dataset.lost ? 'partial' : 'success');

      at(90);
      const removal = await takenBack('first');

      expect(keptChanged(removal)).toEqual({});
      expect(removal.status).toBe('success');
      expect(left(dataset)).toEqual([]);
    });
  });

  const DATASET = DATASETS['two accounts, and a contact the source had deleted before its account'];

  it.each([
    ['between the run and the delta', 15],
    ['once the delta was taken back', 75],
  ])('keeps the contact a colleague changed %s', async (_, minute) => {
    const change = (): void =>
      void org.edit('Contact', contact(2), { LastName: 'Theirs' }, COLLEAGUE);
    await made('first', DATASET);
    at(15);
    if (minute === 15) change();
    at(30);
    await deleted('delta', DATASET);
    at(60);
    await takenBack('delta', (run) => asItsJson(run, DATASET));
    at(75);
    if (minute === 75) change();
    at(90);

    expect(keptChanged(await takenBack('first'))).toEqual({ Contact: 1 });
    // The account it hangs from stays with it.
    expect(left(DATASET)).toEqual(['Account 1', 'Contact 2']);
  });

  it('takes a seed back whole, a sync having written over its records and the delta deleted some', async () => {
    await seeded('seed', DATASET);
    at(15);
    await wroteOver('sync', DATASET);
    at(30);
    await deleted('delta', DATASET);
    at(60);
    await takenBack('delta', (run) => asItsJson(run, DATASET));
    at(75);
    const sync = await takenBack('sync');
    expect(sync.restored?.map(({ restored, keptChanged: changed }) => [restored, changed])).toEqual(
      [
        [3, 0],
        [4, 0],
      ],
    );
    at(90);

    const seed = await takenBack('seed');

    expect(keptChanged(seed)).toEqual({});
    expect(seed.status).toBe('success');
    expect(left(DATASET)).toEqual([]);
  });

  it('gives back and deletes the relation runs before the delta wrote, under the id it was made again with', async () => {
    const RELATION: Dataset = {
      made: [
        [
          'AccountContactRelation',
          1,
          { AccountId: account(3), ContactId: contact(1), IsDirect: false, Roles: 'Evaluator' },
        ],
      ],
      beside: [
        ['Account', 1],
        ['Account', 3],
        ['Contact', 1, { AccountId: account(1) }],
      ],
      deletes: [
        ['Account', [1]],
        ['Contact', [1]],
      ],
    };
    const relations = () => org.all('AccountContactRelation');
    await made('first', RELATION);
    at(15);
    await wroteOver('sync', RELATION, 'Roles');
    at(30);
    await deleted('delta', RELATION);
    expect(relations()).toEqual([]);
    at(60);

    const delta = await takenBack('delta');

    expect(delta.status).toBe('success');
    const again = { ContactId: contact(1), AccountId: account(3) };
    expect(relations()).toEqual([expect.objectContaining({ ...again, Roles: 'Of the source' })]);
    expect(relations()[0].Id).not.toBe(idOf('AccountContactRelation', 1));
    at(75);

    const sync = await takenBack('sync');

    expect(sync).toMatchObject({ status: 'success', restored: [{ restored: 1, keptChanged: 0 }] });
    expect(relations()).toEqual([expect.objectContaining({ ...again, Roles: 'Evaluator' })]);
    at(90);

    const first = await takenBack('first');

    expect(first.status).toBe('success');
    expect(relations()).toEqual([]);
    expect(org.all('Contact')).toHaveLength(1);
  });
});

describe('a delta that took along with an account a task a person had made', () => {
  const ONE: Dataset = {
    made: [
      ['Account', 1],
      ['Account', 2],
    ],
    beside: [
      ['Task', 1, { WhatId: account(1) }],
      ['Task', 2, { WhatId: account(2) }],
    ],
    deletes: [['Account', [1]]],
  };

  beforeEach(async () => {
    await made('first', ONE);
    at(30);
    await deleted('delta', ONE);
    at(60);
  });

  it('says of its removal that the task came back with the account', async () => {
    expect(org.all('Task')).toHaveLength(1);
    const run = await kept('delta');
    const read = (): SyncRunKept => ({
      ...run,
      wentAlong: [{ objectApiName: 'Task', rows: [{ id: idOf('Task', 1), under: account(1) }] }],
    });

    const result = await takenBack('delta', read);

    expect(org.all('Task')).toHaveLength(2);
    expect(result.undeleted).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        undeleted: 1,
        cameAlong: [{ objectApiName: 'Task', planned: 1, back: 1 }],
      }),
    ]);
  });

  it('says nothing of it where the file of the run named none', async () => {
    const result = await takenBack('delta');

    expect(result.undeleted).toEqual([expect.objectContaining({ undeleted: 1 })]);
    expect(result.undeleted?.[0]).not.toHaveProperty('cameAlong');
  });
});
