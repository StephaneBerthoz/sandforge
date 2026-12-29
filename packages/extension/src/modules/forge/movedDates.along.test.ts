/**
 * A run, then another that deletes the account its records hang from, as the
 * source had: the records go with the account, though the second run names none
 * of them. Its removal brings them back with the account, and the org dates
 * each anew twice, deleted and brought back: no change since the first run,
 * whose own removal takes them, while what a person changed of one still is.
 * Nor is a roll-up's date on an account another run wrote opportunities under.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_ORG_USER, type MemoryChild } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';
import { fakeId } from '../../test/sampleSource';
import { noteRunBegun, noteRunWritten } from '../audit/auditTrail';
import type { SyncRunKept, SyncRunRemovalState } from '../sync/SyncRunCreations';
import { removeSyncRun } from '../sync/SyncRunRemoval';
import { stampsBeforeDelete } from '../sync/syncOverwrites';
import { removeRunRecords, type RemovalOrg } from './ForgeRunRemoval';
import { ALONG_READS_AT_MOST, MOVED_DATES_FOLDER, READS_AT_MOST, datesIn } from './movedDates';
import { storageWrittenDirOf } from './storageWritten';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = '00D000000000001AAA';
const COLLEAGUE = fakeId('005', 77);
const [ACCOUNT, OTHER] = [1, 2].map((n) => fakeId('001', n));
const CONTACT = fakeId('003', 1);
const OPPORTUNITY = fakeId('006', 1);
const LINE = fakeId('00k', 1);

const CHILDREN: Readonly<Record<string, MemoryChild[]>> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
  ],
  Opportunity: [
    { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
  ],
};

/** What the first run made: an account, all that hangs from it, and an account the second leaves. */
const MADE = [
  ['Account', ACCOUNT, {}],
  ['Account', OTHER, {}],
  ['Contact', CONTACT, { AccountId: ACCOUNT }],
  ['Opportunity', OPPORTUNITY, { AccountId: ACCOUNT }],
  ['OpportunityLineItem', LINE, { OpportunityId: OPPORTUNITY }],
] as const;
const OBJECTS = [...new Set(MADE.map(([name]) => name))];
const PLAN = OBJECTS.map((objectApiName) => ({
  objectApiName,
  ids: MADE.filter(([name]) => name === objectApiName).map(([, id]) => id),
}));

const BEGAN = Date.parse('2026-10-14T08:00:00.000Z');
const minute = (n: number): Date => new Date(BEGAN + n * 60_000);
const at = (n: number): void => void vi.setSystemTime(minute(n));

let org: MemoryRestoreOrg;
let removals: Map<string, SyncRunRemovalState>;
let files: Map<string, SyncRunKept>;

const file = (runId: string, from: number, over: Partial<SyncRunKept>): SyncRunKept => ({
  runId,
  configId: `of ${runId}`,
  configName: runId,
  sourceOrgId: 'src-org',
  targetOrgId: ORG,
  startedAt: minute(from).toISOString(),
  firstWrittenAt: minute(from).toISOString(),
  lastWriteAt: minute(from + 1).toISOString(),
  lastWrittenAt: minute(from + 1).toISOString(),
  end: { at: minute(from + 1).toISOString(), status: 'success' },
  runUserId: MEMORY_ORG_USER,
  created: [],
  ...over,
});

/** Note a run in the org, as every run is on this machine. */
function noted(
  runId: string,
  from: number,
  objects: ReadonlyArray<{ objectApiName: string; created: number; deleted: number }>,
): void {
  const run = { action: 'sync_execute', orgId: ORG, operationId: runId } as const;
  noteRunBegun(run, 0, minute(from));
  noteRunWritten(
    { ...run, objects: objects.map((one) => ({ ...one, updated: 0, failed: 0 })) },
    minute(from + 1),
  );
}

/** The first run: what it made, in the org, noted, and named in its file. */
function made(): void {
  at(0);
  const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
  for (const [name, Id, fields] of MADE) org.add(name, { Id, ...by, ...fields });
  noted(
    'first',
    0,
    PLAN.map(({ objectApiName, ids }) => ({ objectApiName, created: ids.length, deleted: 0 })),
  );
  files.set('first', file('first', 0, { created: PLAN }));
}

/** The second run: it deletes the account alone, as a delta of accounts does, through `sends`. */
async function deletedTheAccount(sends: Pick<MemoryRestoreOrg, 'destroy'> = org): Promise<void> {
  at(30);
  const query = async (soql: string) => (await org.query(soql)).records;
  const held = await stampsBeforeDelete(query, 'Account', [ACCOUNT]);
  const writer = datesIn(ORG, 'delta').writing(org, sends, { bringsBack: true });
  await writer.destroy('Account', [ACCOUNT]);
  noted('delta', 30, [{ objectApiName: 'Account', created: 0, deleted: 1 }]);
  files.set(
    'delta',
    file('delta', 30, {
      deleted: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
      heldBefore: Object.fromEntries(
        held.map(({ id, at: when, by }) => [id.slice(0, 15), { at: when, ...(by ? { by } : {}) }]),
      ),
    }),
  );
}

/** Take a run back, `earlier` being the files of the runs before it. */
async function takenBack(runId: string, earlier: readonly string[] = []) {
  const fileOf = (id: string): SyncRunKept => ({
    ...(files.get(id) as SyncRunKept),
    ...(removals.has(id) ? { removal: removals.get(id) } : {}),
  });
  const { result } = await removeSyncRun({
    run: fileOf(runId),
    org: datesIn(ORG, runId).watching<RemovalOrg>(org),
    includeChanged: false,
    runUserId: MEMORY_ORG_USER,
    store: {
      updateRemoval: async (id, change) => {
        removals.set(id, change(removals.get(id) ?? {}));
      },
    },
    undelete: (ids) => org.undelete(ids),
    earlierRuns: earlier.map(fileOf),
  });
  return result;
}

const left = (): string[] =>
  MADE.flatMap(([name, id]) => (org.all(name).some(({ Id }) => Id === id) ? [name] : []));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  org = new MemoryRestoreOrg(CHILDREN);
  removals = new Map();
  files = new Map();
  for (const Id of [MEMORY_ORG_USER, COLLEAGUE]) org.add('User', { Id, UserType: 'Standard' });
  return () => void vi.useRealTimers();
});

describe('records of a run that went with an account another run deleted, and came back with it', () => {
  it('are taken with the rest by the removal of their run, the other taken back before it', async () => {
    made();
    await deletedTheAccount();
    expect(left()).toEqual(['Account']);
    at(60);
    expect((await takenBack('delta', ['first'])).status).toBe('success');
    expect(left()).toEqual(MADE.map(([name]) => name));
    at(90);

    const first = await takenBack('first');

    expect(first.objects.filter(({ keptChanged }) => keptChanged > 0)).toEqual([]);
    expect(first.status).toBe('success');
    expect(left()).toEqual([]);
  });

  it('are taken by the removal of a clone, whose journal no removal writes in', async () => {
    made();
    await deletedTheAccount();
    at(60);
    await takenBack('delta');
    at(90);

    await removeRunRecords(datesIn(ORG, 'first').watching<RemovalOrg>(org), PLAN, {
      runStartedAt: minute(0),
      runEndedAt: minute(1),
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
    });

    expect(left()).toEqual([]);
  });

  it.each([
    ['between the two runs', 15],
    ['once the second was taken back', 75],
  ])('are kept where a colleague changed one %s', async (_, when) => {
    const change = (): void => {
      at(when);
      org.edit('Contact', CONTACT, { LastName: 'Theirs' }, COLLEAGUE);
    };
    made();
    if (when === 15) change();
    await deletedTheAccount();
    at(60);
    await takenBack('delta', ['first']);
    if (when === 75) change();
    at(90);

    const first = await takenBack('first');

    expect(first.objects.filter(({ keptChanged }) => keptChanged > 0)).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', keptChanged: 1 }),
    ]);
    // The account it hangs from stays with it.
    expect(left()).toEqual(['Account', 'Contact']);
  });

  it('are kept where the user the runs write as changed one by hand before the second', async () => {
    made();
    at(15);
    org.edit('Contact', CONTACT, { LastName: 'Theirs' });
    await deletedTheAccount();
    at(60);
    await takenBack('delta', ['first']);
    at(90);

    await takenBack('first');

    expect(left()).toEqual(['Account', 'Contact']);
  });

  it('are kept where a person brought them back, changed one and deleted the account again', async () => {
    made();
    await deletedTheAccount();
    at(40);
    await org.undelete([ACCOUNT]);
    org.edit('Contact', CONTACT, { LastName: 'Theirs' }, COLLEAGUE);
    at(45);
    await org.destroy('Account', [ACCOUNT]);
    at(60);
    await takenBack('delta', ['first']);
    at(90);

    await takenBack('first');

    expect(left()).toContain('Contact');
  });

  it.each([
    ['are taken where nobody changed one while a job deleted their account', undefined, []],
    [
      'are kept where the user the runs write as changed one by hand while a job deleted their account',
      40,
      ['Account', 'Contact'],
    ],
  ])('%s', async (_, second, stay) => {
    made();
    const lasting: Pick<MemoryRestoreOrg, 'destroy'> = {
      destroy: (objectApiName, ids) =>
        new Promise((answer) => {
          let answered: unknown;
          if (second !== undefined) {
            const edit = () => org.edit('Contact', CONTACT, { LastName: 'Theirs' });
            setTimeout(edit, second * 1_000);
          }
          setTimeout(() => (answered = org.destroy(objectApiName, ids)), 100_000);
          setTimeout(() => answer(answered), 180_000);
        }),
    };
    vi.useFakeTimers({ now: minute(30) });
    const deleting = deletedTheAccount(lasting);
    await vi.advanceTimersByTimeAsync(181_000);
    await deleting;
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'] });
    at(60);
    await takenBack('delta', ['first']);
    expect(left()).toEqual(MADE.map(([name]) => name));
    at(90);

    await takenBack('first');

    expect(left()).toEqual(stay);
  });

  it('takes no read more where no other run is known to have written to the org', async () => {
    at(0);
    for (const [name, Id, fields] of MADE) org.add(name, { Id, ...fields });
    const before = org.requests;

    await datesIn(ORG, 'delta')
      .writing(org, org, { bringsBack: true })
      .destroy('Account', [ACCOUNT]);

    expect(org.requests - before).toBe(1);
  });

  it('are kept as far as its requests go, of a job that deletes many more', async () => {
    noted('first', 0, [{ objectApiName: 'Contact', created: 12_000, deleted: 0 }]);
    let asked = 0;
    /** An org where each account has a contact of its number, gone at the thirtieth minute. */
    const contacts = async (soql: string, at: Date) => {
      asked++;
      const ids = [...soql.matchAll(/'00[13](\w{12,15})'/g)].map(([, rest]) => rest);
      const records = ids.map((rest) => ({
        Id: `003${rest}`,
        AccountId: `001${rest}`,
        LastModifiedDate: at.toISOString(),
        LastModifiedById: MEMORY_ORG_USER,
      }));
      return { totalSize: records.length, records };
    };
    const wide = {
      query: (soql: string) => contacts(soql, minute(0)),
      queryDeleted: (soql: string) => contacts(soql, minute(30)),
      describe: (name: string) => {
        asked++;
        return org.describe(name);
      },
      userId: async () => MEMORY_ORG_USER,
    };
    const accounts = Array.from({ length: 12_000 }, (_, n) => fakeId('001', 1_000 + n));

    await datesIn(ORG, 'delta')
      .writing(wide, { destroy: async (_name: string, _ids: string[]) => [] }, { bringsBack: true })
      .destroy('Account', accounts);

    expect(asked).toBeLessThanOrEqual(ALONG_READS_AT_MOST + 5);
    const kept = readFileSync(
      join(dirname(storageWrittenDirOf()), MOVED_DATES_FOLDER, `${ORG.slice(0, 15)}.ndjson`),
      'utf8',
    )
      .trim()
      .split('\n');
    expect(kept.length).toBeGreaterThan(9_000);
    expect(kept.length).toBeLessThan(12_000);
    expect(JSON.parse(kept[0])).toMatchObject({
      was: minute(0).toISOString(),
      now: minute(30).toISOString(),
      named: accounts[0],
    });
  });

  it('are read for no run whose removal brings no deletion back', async () => {
    made();
    const query = vi.spyOn(org, 'query');

    await datesIn(ORG, 'load').writing(org, org).destroy('Account', [ACCOUNT]);

    expect(query).not.toHaveBeenCalled();
  });

  it(`are read within ${ALONG_READS_AT_MOST} requests, those of what is above the writes aside, and priced so`, async () => {
    made();
    const dates = datesIn(ORG, 'delta');
    let asked = 0;
    const counting = {
      query: async (soql: string) => {
        asked++;
        return org.query(soql);
      },
      queryDeleted: async (soql: string) => {
        asked++;
        return org.queryDeleted(soql);
      },
      describe: async (name: string) => {
        asked++;
        return org.describe(name);
      },
      userId: () => org.userId(),
    };
    const destroy = vi.fn(async (_objectApiName: string, _ids: string[]) => []);
    const writer = dates.writing(counting, { destroy }, { bringsBack: true });
    const ids = (from: number): string[] =>
      Array.from({ length: 200 }, (_, n) => fakeId('001', 1_000 + from * 200 + n));
    for (let from = 0; from < 300; from++) await writer.destroy('Account', ids(from));

    expect(destroy).toHaveBeenCalledTimes(300);
    // And the describe of what is deleted, which tells what is above it too.
    expect(asked).toBeLessThanOrEqual(ALONG_READS_AT_MOST + 1);
    const rows = 60_000;
    expect(dates.readsAtMost([{ rows, operation: 'upsert' }])).toBe(READS_AT_MOST);
    expect(dates.readsAtMost([{ rows, operation: 'delete' }])).toBe(
      READS_AT_MOST + ALONG_READS_AT_MOST,
    );
    expect(dates.readsAtMost([{ rows: 1, operation: 'delete' }])).toBe(
      2 * dates.readsAtMost([{ rows: 1, operation: 'upsert' }]),
    );
  });
});

describe('an account another run wrote opportunities under, which a roll-up of the org sums', () => {
  it('goes with its own run, the other taken back before it: neither changed it', async () => {
    org.datesAbove.set('Opportunity', ['AccountId']);
    org.changeSchema('Opportunity', [
      { name: 'AccountId', label: 'Account', type: 'reference', referenceTo: ['Account'] },
    ]);
    at(0);
    org.add('Account', { Id: ACCOUNT, LastModifiedById: MEMORY_ORG_USER });
    const accounts = [{ objectApiName: 'Account', ids: [ACCOUNT] }];
    noted('first', 0, [{ objectApiName: 'Account', created: 1, deleted: 0 }]);
    files.set('first', file('first', 0, { created: accounts }));
    at(30);
    const rows = Array.from({ length: 10 }, () => ({ AccountId: ACCOUNT }));
    const answers = (await datesIn(ORG, 'second')
      .writing(org, org, { bringsBack: true })
      .create('Opportunity', rows)) as Array<{ id: string }>;
    noted('second', 30, [{ objectApiName: 'Opportunity', created: 10, deleted: 0 }]);
    const ids = answers.map(({ id }) => id);
    files.set('second', file('second', 30, { created: [{ objectApiName: 'Opportunity', ids }] }));
    expect(org.all('Account')[0].LastModifiedDate).not.toBe(minute(0).toISOString());
    at(60);
    expect((await takenBack('second', ['first'])).status).toBe('success');
    expect(org.all('Opportunity')).toEqual([]);
    at(90);

    const first = await takenBack('first');

    expect(first.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Account', deleted: 1, keptChanged: 0 }),
    ]);
    expect(first.status).toBe('success');
  });
});
