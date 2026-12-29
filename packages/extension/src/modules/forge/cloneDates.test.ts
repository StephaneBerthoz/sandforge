import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CloneDates, type DatedTarget } from './cloneDates';
import { MOVED_DATES_FOLDER, READS_AT_MOST, datesIn } from './movedDates';
import { noteStorageWritten, storageWrittenDirOf } from './storageWritten';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG = '00D000000000001AAA';
const OTHER = '00D000000000002AAA';
const USER = '005000000000001AAA';
const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const BEFORE = '2026-10-22T09:00:00.000+0000';
const AFTER = '2026-10-22T10:00:00.000+0000';

const kept = (): unknown[] => {
  const file = join(
    dirname(storageWrittenDirOf()),
    MOVED_DATES_FOLDER,
    `${ORG.slice(0, 15)}.ndjson`,
  );
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown)
    : [];
};

/** A target whose account any write under it dates anew, and what it was asked. */
function targetOf(over: Partial<DatedTarget> = {}) {
  let at = BEFORE;
  const asked: string[] = [];
  const target: DatedTarget = {
    queryRecords: async (_orgId, soql) => {
      asked.push(soql);
      const ids = [...soql.matchAll(/'(\w{18})'/g)].map(([, id]) => id);
      const row = { CreatedDate: at, LastModifiedDate: at, LastModifiedById: USER };
      return ids.map((Id) => ({ Id, ...row, AccountId: ACCOUNT }));
    },
    describeFields: async (_orgId, objectApiName) => [
      { name: 'Name', isReference: false },
      ...(objectApiName === 'Contact'
        ? [{ name: 'AccountId', isReference: true, referenceTo: ['Account'], nillable: true }]
        : []),
    ],
    runningUser: async () => USER,
    datesOf: (orgId) => datesIn(orgId),
    ...over,
  };
  const answered = <A>(answer: A) =>
    vi.fn(async (..._args: unknown[]): Promise<A> => {
      at = AFTER;
      return answer;
    });
  const made = [{ id: CONTACT, success: true, errors: [] }];
  const deps = {
    insertRecords: answered(made),
    insertFile: answered(made[0]),
    upsertRecords: answered(made),
    bulkWriteRecords: answered({ answers: made }),
    queryRecords: vi.fn(async (..._args: unknown[]) => []),
  };
  return { target, deps, asked };
}

describe('the dates a clone moves on the records of other runs', () => {
  const rows = [{ LastName: 'Doe', AccountId: ACCOUNT }];
  const moved = [{ id: ACCOUNT, was: BEFORE, wasBy: USER, now: AFTER, nowBy: USER }];

  beforeEach(() => {
    noteStorageWritten(ORG, { Account: 1 }, { over: [] });
  });

  it.each([
    ['insertRecords', [rows]],
    ['insertFile', [rows[0]]],
    ['upsertRecords', ['Key__c', rows]],
    ['bulkWriteRecords', ['insert', rows, { externalIdField: 'Key__c' }]],
  ] as const)('are kept as %s writes, and its answer handed on', async (name, args) => {
    const { target, deps } = targetOf();
    const dates = new CloneDates(() => false);
    dates.begin(target, ORG);
    const write = dates.watching(deps)[name] as (...sent: unknown[]) => Promise<unknown>;

    expect(await write(ORG, 'Contact', ...args)).toEqual(await deps[name].mock.results[0].value);
    expect(deps[name]).toHaveBeenCalledWith(ORG, 'Contact', ...args);
    expect(kept()).toEqual(moved);
  });

  it('are neither read nor kept for its source, for a run not begun, nor once the target is gone', async () => {
    const { target, deps, asked } = targetOf();
    let gone = false;
    const dates = new CloneDates(() => gone);
    const { insertRecords, queryRecords } = dates.watching(deps);
    await insertRecords(ORG, 'Contact', rows);

    dates.begin(target, ORG);
    await insertRecords(OTHER, 'Contact', rows);
    await queryRecords(ORG, 'SELECT Id FROM Contact');
    gone = true;
    await insertRecords(ORG, 'Contact', rows);
    dates.begin(undefined, ORG);
    gone = false;
    await insertRecords(ORG, 'Contact', rows);

    expect(deps.insertRecords).toHaveBeenCalledTimes(4);
    expect(asked).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it('are kept by none whose target does not say who the run writes as, the write made all the same', async () => {
    const { target, deps } = targetOf({ runningUser: async () => undefined });
    const dates = new CloneDates(() => false);
    dates.begin(target, ORG);
    await dates.watching(deps).insertRecords(ORG, 'Contact', rows);

    expect(deps.insertRecords).toHaveBeenCalledTimes(1);
    expect(kept()).toEqual([]);
  });

  it('are priced for its gate by the rows it is told of, counted or read, and at nothing in an org of its own', () => {
    const { target } = targetOf();
    const dates = new CloneDates(() => false);
    const objects = [{ rows: [{}, {}] }, { rows: [], counted: { rows: 401 } }, { rows: [] }];
    expect(dates.readsAtMost(objects)).toBe(0);

    dates.begin(target, ORG);
    // A describe an object, then of a call of 200: three levels, before and after, and its rows.
    expect(dates.readsAtMost(objects)).toBe(1 + 7 + 1 + 3 * 7);
    expect(dates.readsAtMost([{ rows: [], counted: { rows: 1_000_000 } }])).toBe(READS_AT_MOST);

    dates.begin(target, OTHER);
    expect(dates.readsAtMost(objects)).toBe(0);
  });
});
