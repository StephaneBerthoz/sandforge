import { describe, expect, it, vi } from 'vitest';
import type { ForgeTargetAutomation } from '@sandforge/shared';

import { cpuTimer } from '../../test/cpuTime.js';
import { parseSoql, selectFrom } from '../../test/memorySoql';
import type { RemovalOrg } from '../forge/ForgeRunRemoval';
import type { SyncRunKept } from '../sync/SyncRunCreations';
import { orgClock, sweepInputOfRun } from '../sync/inFlightCall';
import {
  duplicateSetsOfRemoval,
  objectsRemovedWithSets,
  seedSweepInput,
  seedWrittenBetween,
  SETS_TAKEN_AFTER,
  setsRefusedLines,
  setsTakenAfterPreviewed,
  statusWithSetsTaken,
  writerOf,
  writesWindow,
  writtenSince,
} from './seedRunSweep';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

describe('duplicateSetsOfRemoval', () => {
  const CONTACT = fakeId('003', 1);
  const SET = fakeId('0GK', 1);

  /** An org answering the items a set holds, and what it refuses of them. */
  function orgHolding(items: () => Array<{ DuplicateRecordSetId: string }>) {
    const asked: string[] = [];
    const destroy = vi.fn(async (_object: string, ids: string[]) =>
      ids.map((id) => ({ id, success: true, errors: [] })),
    );
    return {
      asked,
      destroy,
      org: {
        query: vi.fn(async (soql: string) => {
          asked.push(soql);
          return { records: items() };
        }),
        destroy,
      } as unknown as RemovalOrg,
    };
  }

  it('reads the sets by the items that name the run’s records, and asks nothing more of a run with none', async () => {
    const { org, asked, destroy } = orgHolding(() => []);

    const sets = await duplicateSetsOfRemoval(org, [{ objectApiName: 'Contact', ids: [CONTACT] }]);

    expect(asked).toEqual([
      `SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem WHERE RecordId IN ('${CONTACT}')`,
    ]);
    expect(await sets.take()).toEqual({});
    expect(asked).toHaveLength(1);
    expect(destroy).not.toHaveBeenCalled();
  });

  it('deletes a set once no item names it, and counts it', async () => {
    let held = [{ DuplicateRecordSetId: SET }];
    const { org, destroy } = orgHolding(() => held);

    const sets = await duplicateSetsOfRemoval(org, [{ objectApiName: 'Contact', ids: [CONTACT] }]);
    held = [];
    const { object } = await sets.take();

    expect(destroy).toHaveBeenCalledWith('DuplicateRecordSet', [SET]);
    expect(object).toMatchObject({ planned: 1, deleted: 1, refused: 0 });
  });

  it('leaves a set that still names a record past the first page of the items it is read by', async () => {
    // Read by their first page alone, the set whose items came after it was
    // taken for empty and deleted, the records it reported alike with it.
    const OTHER = fakeId('0GK', 2);
    const items = [
      ...Array.from({ length: 2_000 }, (_, n) => ({
        Id: fakeId('0GL', n + 1),
        DuplicateRecordSetId: SET,
        RecordId: fakeId('003', 10 + n),
      })),
      { Id: fakeId('0GL', 9_000), DuplicateRecordSetId: OTHER, RecordId: fakeId('003', 9_000) },
    ];
    const { org, destroy } = orgHolding(() => []);
    org.query = async (soql) => {
      const told = soql.includes('WHERE RecordId')
        ? [SET, OTHER].map((set, n) => ({ Id: fakeId('0GL', n), DuplicateRecordSetId: set }))
        : selectFrom(items, parseSoql(soql));
      return { totalSize: told.length, records: told.slice(0, 2_000) };
    };

    const sets = await duplicateSetsOfRemoval(org, [{ objectApiName: 'Contact', ids: [CONTACT] }]);

    expect(await sets.emptiedBy(() => 'goes')).toEqual({ empty: 2, may: 0 });
    expect(
      await sets.emptiedBy((record) => (record === fakeId('003', 9_000) ? 'stays' : 'goes')),
    ).toEqual({ empty: 1, may: 0 });
    expect(await sets.take()).toEqual({});
    expect(destroy).not.toHaveBeenCalled();
  });

  it('leaves to the removal the sets it read and took itself, by either length of their ids, asking nothing of them', async () => {
    // Live, a pipeline's Sync step's removal deleted the set of its two leads
    // with them, and this pass, finding it without items, sent it again:
    // "1 deleted of 1" then "1 already gone of 1" for the one set.
    const OTHER = fakeId('0GK', 2);
    let held = [{ DuplicateRecordSetId: SET }, { DuplicateRecordSetId: OTHER }];
    const { org, asked, destroy } = orgHolding(() => held);

    const sets = await duplicateSetsOfRemoval(org, [{ objectApiName: 'Contact', ids: [CONTACT] }]);
    held = [];

    expect(await sets.take([SET.slice(0, 15), OTHER])).toEqual({});
    expect(asked).toHaveLength(1);
    expect(destroy).not.toHaveBeenCalled();

    // One the removal did not read is still taken once its items are gone.
    const { object } = await sets.take([SET]);
    expect(destroy).toHaveBeenCalledWith('DuplicateRecordSet', [OTHER]);
    expect(object).toMatchObject({ planned: 1, deleted: 1, alreadyGone: 0 });
  });

  it('keeps a set that still holds an item, and says nothing of it', async () => {
    const { org, destroy } = orgHolding(() => [{ DuplicateRecordSetId: SET }]);

    const sets = await duplicateSetsOfRemoval(org, [{ objectApiName: 'Contact', ids: [CONTACT] }]);

    expect(await sets.take()).toEqual({});
    expect(destroy).not.toHaveBeenCalled();
  });

  it('says a read the org refused, never throwing it: the removal stands', async () => {
    const org = {
      query: vi.fn(async () => {
        throw new Error("INVALID_TYPE: sObject type 'DuplicateRecordItem' is not supported");
      }),
    } as unknown as RemovalOrg;

    const sets = await duplicateSetsOfRemoval(org, [{ objectApiName: 'Contact', ids: [CONTACT] }]);

    expect(sets.objects).toEqual([]);
    // Said as unread, not as none: a confirmation reads them as some.
    expect(sets.unread).toContain('INVALID_TYPE');
    expect((await sets.take()).note).toContain('INVALID_TYPE');
  });

  it('stops the removal before its first delete when the network cut the read of the sets, never a preview', async () => {
    const org = {
      query: vi.fn(async () => {
        throw new Error('socket hang up');
      }),
    } as unknown as RemovalOrg;
    const created = [{ objectApiName: 'Contact', ids: [CONTACT] }];

    await expect(duplicateSetsOfRemoval(org, created, { toDelete: true })).rejects.toThrow(
      /could not be read \(socket hang up\): nothing was deleted\. Delete them again once the org answers\./,
    );
    expect((await duplicateSetsOfRemoval(org, created)).unread).toBe('socket hang up');
  });

  it('counts as left the sets whose items it could not read once the deletes went, and says what to do of them', async () => {
    const { org, destroy } = orgHolding(() => [{ DuplicateRecordSetId: SET }]);
    const sets = await duplicateSetsOfRemoval(org, [{ objectApiName: 'Contact', ids: [CONTACT] }]);
    vi.mocked(org.query).mockRejectedValue(new Error('socket hang up'));

    const emptied = await sets.take();

    expect(destroy).not.toHaveBeenCalled();
    expect(emptied.object).toMatchObject({
      objectApiName: 'DuplicateRecordSet',
      planned: 1,
      deleted: 0,
      heldUnread: 1,
      reasons: [
        expect.stringMatching(/socket hang up\): delete the empty ones in the org, from the/),
      ],
    });
    expect(statusWithSetsTaken('success', emptied)).toBe('partial');
    expect(setsRefusedLines(emptied, 'TGT')).toEqual([
      expect.stringMatching(/^duplicate record sets: 1 left: Which of them the deletes left empty/),
    ]);
  });

  it('names the sets’ object before the first delete once it read one, and none of a run it read none of', async () => {
    // Named with the rest of what the removal deletes, what the target runs
    // as a set goes is read, asked about and muted with the run's records.
    const read = await duplicateSetsOfRemoval(
      orgHolding(() => [{ DuplicateRecordSetId: SET }]).org,
      [{ objectApiName: 'Contact', ids: [CONTACT] }],
    );
    const none = await duplicateSetsOfRemoval(orgHolding(() => []).org, [
      { objectApiName: 'Contact', ids: [CONTACT] },
    ]);

    expect(read.objects).toEqual(['DuplicateRecordSet']);
    expect(none.objects).toEqual([]);
    expect([read.unread, none.unread]).toEqual([undefined, undefined]);
  });
});

describe('setsTakenAfterPreviewed', () => {
  const C1 = fakeId('003', 1);
  const C2 = fakeId('003', 2);
  const A1 = fakeId('001', 1);
  const created = [
    { objectApiName: 'Contact', ids: [C1, C2] },
    { objectApiName: 'Account', ids: [A1] },
  ];
  /** A preview's line of an object, sending `toDelete` of `planned`. */
  const line = (objectApiName: string, planned: number, toDelete: number) => ({
    objectApiName,
    planned,
    toDelete,
    alreadyGone: 0,
    changedSince: planned - toDelete,
    keptChanged: planned - toDelete,
    changedBy: {},
    undeletable: 0,
    notVisible: 0,
    unread: 0,
    reasons: [],
  });
  /** The sets of a run, read by their items, each item naming a record by its 18 characters. */
  const setsHolding = (items: Array<{ DuplicateRecordSetId: string; RecordId: string }>) =>
    duplicateSetsOfRemoval(
      {
        query: vi.fn(async (soql: string) => ({
          records: soql.includes('WHERE RecordId IN')
            ? items.map(({ DuplicateRecordSetId }) => ({ DuplicateRecordSetId }))
            : items,
        })),
      } as unknown as RemovalOrg,
      created,
    );

  it('counts a set every item of which names a record the removal sends, last, as the pass after its deletes takes it', async () => {
    const sets = await setsHolding([
      { DuplicateRecordSetId: fakeId('0GK', 1), RecordId: C1 },
      { DuplicateRecordSetId: fakeId('0GK', 1), RecordId: A1 },
    ]);

    const { object } = await setsTakenAfterPreviewed(sets, created, [
      line('Contact', 2, 2),
      line('Account', 1, 1),
    ]);

    expect(object).toMatchObject({
      objectApiName: 'DuplicateRecordSet',
      planned: 1,
      toDelete: 1,
      reasons: [SETS_TAKEN_AFTER],
    });
  });

  it('counts as one it may take a set naming a record of an object the removal keeps some of, and none naming a record of no run', async () => {
    const sets = await setsHolding([
      { DuplicateRecordSetId: fakeId('0GK', 1), RecordId: C1 },
      { DuplicateRecordSetId: fakeId('0GK', 2), RecordId: A1 },
      { DuplicateRecordSetId: fakeId('0GK', 2), RecordId: fakeId('001', 9) },
    ]);

    const { object } = await setsTakenAfterPreviewed(sets, created, [
      line('Contact', 2, 1),
      line('Account', 1, 1),
    ]);

    expect(object).toMatchObject({ planned: 1, toDelete: 0 });
    expect(object?.reasons[1]).toBe(
      '1 of them name a record of the run the removal may keep: deleted only if it goes',
    );
  });

  it('judges each record a set names as the preview sends or keeps it, when told the records it keeps', async () => {
    // Judged by object, the set of the contact it sends was one it "may"
    // take, beside the contact it keeps, changed since the run.
    const sets = await setsHolding([
      { DuplicateRecordSetId: fakeId('0GK', 1), RecordId: C1 },
      { DuplicateRecordSetId: fakeId('0GK', 2), RecordId: C2 },
    ]);

    const { object } = await setsTakenAfterPreviewed(
      sets,
      created,
      [line('Contact', 2, 1), line('Account', 1, 1)],
      { kept: new Set([C2.slice(0, 15)]) },
    );

    expect(object).toMatchObject({ planned: 1, toDelete: 1, reasons: [SETS_TAKEN_AFTER] });
  });

  it('leaves out the sets the removal takes itself, by either length of their ids, and reads nothing of them', async () => {
    // Of a run that kept its user, the removal takes its own sets with its
    // records; the pass after its deletes takes the rest once empty.
    const items = [
      { DuplicateRecordSetId: fakeId('0GK', 1), RecordId: C1 },
      { DuplicateRecordSetId: fakeId('0GK', 2), RecordId: A1 },
    ];
    const asked: string[] = [];
    const sets = await duplicateSetsOfRemoval(
      {
        query: vi.fn(async (soql: string) => {
          asked.push(soql);
          return {
            records: soql.includes('WHERE RecordId IN')
              ? items.map(({ DuplicateRecordSetId }) => ({ DuplicateRecordSetId }))
              : items.filter((item) => soql.includes(item.DuplicateRecordSetId)),
          };
        }),
      } as unknown as RemovalOrg,
      created,
    );
    const lines = [line('Contact', 2, 2), line('Account', 1, 1)];

    const some = await setsTakenAfterPreviewed(sets, created, lines, {
      kept: new Set(),
      taken: [fakeId('0GK', 1).slice(0, 15)],
    });
    const none = await setsTakenAfterPreviewed(sets, created, lines, {
      kept: new Set(),
      taken: [fakeId('0GK', 1), fakeId('0GK', 2)],
    });

    expect(some.object).toMatchObject({ planned: 1, toDelete: 1 });
    expect(none).toEqual({});
    expect(asked.filter((soql) => soql.includes(fakeId('0GK', 1)))).toEqual([]);
  });

  it('counts nothing when no set would go, and says why when their items could not be read', async () => {
    const none = await setsTakenAfterPreviewed(
      await setsHolding([{ DuplicateRecordSetId: fakeId('0GK', 1), RecordId: C1 }]),
      created,
      [line('Contact', 2, 0), line('Account', 1, 1)],
    );
    let asked = 0;
    const refused = await setsTakenAfterPreviewed(
      await duplicateSetsOfRemoval(
        {
          query: vi.fn(async () => {
            if (asked++ > 0) throw new Error('REQUEST_LIMIT_EXCEEDED');
            return { records: [{ DuplicateRecordSetId: fakeId('0GK', 1) }] };
          }),
        } as unknown as RemovalOrg,
        [{ objectApiName: 'Contact', ids: [C1] }],
      ),
      created,
      [line('Contact', 2, 2)],
    );

    expect(none).toEqual({});
    expect(refused.object).toBeUndefined();
    expect(refused.note).toContain('REQUEST_LIMIT_EXCEEDED');
  });
});

describe('the sets the org refused to delete once the deletes left them empty', () => {
  const refused = {
    object: {
      objectApiName: 'DuplicateRecordSet',
      planned: 2,
      deleted: 1,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 1,
      heldBy: [],
      unchecked: [],
      reasons: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: not without the bypass.'],
    },
  };

  it('leaves a removal that took every record of the run partial, as a record it refused would', () => {
    expect(statusWithSetsTaken('success', refused)).toBe('partial');
    expect(statusWithSetsTaken('success', { object: { ...refused.object, refused: 0 } })).toBe(
      'success',
    );
    expect(statusWithSetsTaken('success', {})).toBe('success');
    expect(statusWithSetsTaken('cancelled', refused)).toBe('cancelled');
    expect(statusWithSetsTaken('failure', refused)).toBe('failure');
  });

  it('names them with the org’s answer, and nothing when it refused none', () => {
    expect(setsRefusedLines(refused, 'TGT')).toEqual([
      "duplicate record sets: TGT refused to delete 1 of the 2 the removal's deletes left empty: " +
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: not without the bypass.',
    ]);
    expect(setsRefusedLines({}, 'TGT')).toEqual([]);
  });
});

describe('objectsRemovedWithSets', () => {
  const read = { objects: ['DuplicateRecordSet'] };
  const none = { objects: [] };

  it('names the sets the pass after the deletes takes, of a run that kept no user', () => {
    // Read on the run's objects alone, a trigger on the sets fired as the
    // pass deleted them, neither read nor asked about.
    expect(objectsRemovedWithSets(['Contact', 'Account'], read, { userKept: false })).toEqual([
      'Contact',
      'Account',
      'DuplicateRecordSet',
    ]);
  });

  it('names them once of a run that kept its user, whose removal takes them too', () => {
    expect(objectsRemovedWithSets(['Contact'], read, { userKept: true })).toEqual([
      'Contact',
      'DuplicateRecordSet',
    ]);
    expect(objectsRemovedWithSets(['Contact'], none, { userKept: true })).toEqual([
      'Contact',
      'DuplicateRecordSet',
    ]);
  });

  it('names no set of a run that kept no user and has none read', () => {
    expect(objectsRemovedWithSets(['Contact'], none, { userKept: false })).toEqual(['Contact']);
  });
});

/**
 * An org answering `SELECT Id, CreatedDate FROM <Object> WHERE Id IN (…)`
 * through its recycle bin too: each record's date by id.
 */
function orgDating(dates: Record<string, string>) {
  const statements: string[] = [];
  const queryDeleted = vi.fn(async (soql: string) => {
    statements.push(soql);
    const list = /WHERE Id IN \((.*)\)$/.exec(soql)?.[1] ?? '';
    const ids = list.split(', ').map((quoted) => quoted.slice(1, -1));
    return {
      records: ids
        .filter((id) => dates[id] !== undefined)
        .map((id) => ({ Id: id, CreatedDate: dates[id] })),
    };
  });
  return { org: { queryDeleted }, statements };
}

describe('seedWrittenBetween', () => {
  it('dates the run from the earliest to the latest insert of its records, in every object', async () => {
    const { org, statements } = orgDating({
      [fakeId('001', 1)]: '2026-10-18T09:00:05.000+0000',
      [fakeId('003', 1)]: '2026-10-18T09:00:09.000+0000',
      [fakeId('003', 2)]: '2026-10-18T09:00:07.000+0000',
    });

    const written = await seedWrittenBetween(org, [
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
      { objectApiName: 'Contact', ids: [fakeId('003', 1), fakeId('003', 2)] },
    ]);

    expect(written).toEqual({
      first: '2026-10-18T09:00:05.000Z',
      last: '2026-10-18T09:00:09.000Z',
    });
    expect(statements[0]).toBe(
      `SELECT Id, CreatedDate FROM Account WHERE Id IN ('${fakeId('001', 1)}')`,
    );
  });

  it('reads two hundred records a statement', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => fakeId('003', i + 1));
    const { org, statements } = orgDating(
      Object.fromEntries(ids.map((id) => [id, '2026-10-18T09:00:00.000+0000'])),
    );

    await seedWrittenBetween(org, [{ objectApiName: 'Contact', ids }]);

    expect(statements).toHaveLength(3);
  });

  it('reads the first and the last statements of each object alone when told how many it may read', async () => {
    const ids = Array.from({ length: 1_000 }, (_, i) => fakeId('003', i + 1));
    const dates = Object.fromEntries(
      ids.map((id, i) => [
        id,
        `2026-10-18T09:${String(Math.floor(i / 20)).padStart(2, '0')}:00.000+0000`,
      ]),
    );
    const { org, statements } = orgDating(dates);

    const written = await seedWrittenBetween(
      org,
      [{ objectApiName: 'Contact', ids }],
      undefined,
      2,
    );

    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain(`'${ids[0]}'`);
    expect(statements[1]).toContain(`'${ids[999]}'`);
    expect(written).toEqual({
      first: '2026-10-18T09:00:00.000Z',
      last: '2026-10-18T09:49:00.000Z',
    });
    // Told nothing, it reads them all.
    statements.length = 0;
    await seedWrittenBetween(org, [{ objectApiName: 'Contact', ids }]);
    expect(statements).toHaveLength(5);
  });

  it('reads a hundred thousand records of an object in linear time', async () => {
    const ids = Array.from({ length: 100_000 }, (_, i) => fakeId('003', i + 1));
    const { org, statements } = orgDating(
      Object.fromEntries(ids.map((id) => [id, '2026-10-18T09:00:00.000+0000'])),
    );

    const worked = cpuTimer();
    const written = await seedWrittenBetween(org, [{ objectApiName: 'Contact', ids }]);
    const took = worked();

    expect(statements).toHaveLength(500);
    expect(written).toEqual({
      first: '2026-10-18T09:00:00.000Z',
      last: '2026-10-18T09:00:00.000Z',
    });
    // Copying the found ids at each record took 58 s at this count, 33 ms
    // before; the bound leaves a slow runner ample room and fails the copy.
    expect(took).toBeLessThan(10_000);
  });

  it('dates nothing when none of the records could be read, and the sweep then sweeps nothing', async () => {
    const { org } = orgDating({});

    expect(
      await seedWrittenBetween(org, [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }]),
    ).toBeUndefined();
  });

  it('says a read a stop cut short is not whole, nor what it did not find gone, as the sweep is told', async () => {
    // Taken for whole, a read stopped after its first statement said the
    // run's records gone, every one of them in the org.
    const ids = Array.from({ length: 450 }, (_, i) => fakeId('003', i + 1));
    const { org, statements } = orgDating(
      Object.fromEntries(ids.map((id) => [id, '2026-10-18T09:00:00.000+0000'])),
    );
    const stop = new AbortController();
    const asked = org.queryDeleted;
    const cut = {
      queryDeleted: vi.fn(async (soql: string) => {
        stop.abort();
        return asked(soql);
      }),
    };
    const created = [{ objectApiName: 'Contact', ids }];

    const input = await seedSweepInput(
      cut,
      created,
      { error: 'not read' },
      stop.signal,
      undefined,
      [],
      { ties: {} },
    );

    expect(statements).toHaveLength(1);
    expect(input.writtenBetween).toBeUndefined();
    expect(input.createdReadWhole).toBe(false);
    // Read to its end, it is whole, though it found nothing.
    const whole = await seedSweepInput(
      orgDating({}).org,
      created,
      { error: 'not read' },
      undefined,
      undefined,
      [],
      { ties: {} },
    );
    expect(whole.writtenBetween).toBeUndefined();
    expect(whole.createdReadWhole).toBe(true);
  });

  it('says a read bounded to its ends that skipped lists is not whole, nor the records it skipped gone', async () => {
    // Bounded to the first statement and the last of an object, a read that
    // found nothing there was said whole: the run's five records in the
    // middle read as none left, and a call it dated was said unchecked.
    const ids = Array.from({ length: 600 }, (_, i) => fakeId('003', i + 1));
    const { org, statements } = orgDating(
      Object.fromEntries(ids.slice(300, 305).map((id) => [id, '2026-10-18T09:00:00.000+0000'])),
    );
    const created = [{ objectApiName: 'Contact', ids }];

    const input = await seedSweepInput(
      org,
      created,
      { error: 'not read' },
      undefined,
      undefined,
      [],
      { ties: {} },
      2,
    );

    expect(statements).toHaveLength(2);
    expect(input.writtenBetween).toBeUndefined();
    expect(input.createdReadWhole).toBe(false);
    // Bounded, but with no list to skip: whole.
    const few = await seedSweepInput(
      orgDating({}).org,
      [{ objectApiName: 'Contact', ids: ids.slice(0, 400) }],
      { error: 'not read' },
      undefined,
      undefined,
      [],
      { ties: {} },
      2,
    );
    expect(few.createdReadWhole).toBe(true);
  });

  it('tells a bounded read of 100,000 records skipped lists, reading two statements', async () => {
    const ids = Array.from({ length: 100_000 }, (_, i) => fakeId('003', i + 1));
    const { org, statements } = orgDating({});

    const input = await seedSweepInput(
      org,
      [{ objectApiName: 'Contact', ids }],
      { error: 'not read' },
      undefined,
      undefined,
      [],
      { ties: {} },
      2,
    );

    expect(statements).toHaveLength(2);
    expect(input.createdReadWhole).toBe(false);
  });

  it('leaves unread, never gone, a call dated by a bounded read that skipped lists, as the sweep is told', async () => {
    // The two joined: told whole, the dating found nothing of the run and
    // never read the middle, and said it gone.
    const ids = Array.from({ length: 600 }, (_, i) => fakeId('003', i + 1));
    const { org } = orgDating(
      Object.fromEntries(ids.slice(300, 305).map((id) => [id, '2026-10-18T09:00:00.000+0000'])),
    );
    const created = [{ objectApiName: 'Contact', ids }];
    const clock = orgClock();
    const run = {
      runId: 'run-1',
      created,
      inFlight: { objectApiName: 'Account', rows: 2, at: '2026-10-18T09:00:01.000Z' },
    } as unknown as SyncRunKept;

    await sweepInputOfRun(
      run,
      clock,
      {
        ...org,
        serverTime: async () => '2026-10-18T09:30:00.000Z',
        query: async () => ({ totalSize: 0, records: [] }),
      },
      () =>
        seedSweepInput(
          org,
          created,
          { error: 'not read' },
          undefined,
          undefined,
          [],
          { ties: {} },
          2,
        ),
    );

    expect(await clock.recordsDated()).toBeUndefined();
  });

  it('refuses an object name that is not one, before anything is read', async () => {
    const { org, statements } = orgDating({});

    await expect(
      seedWrittenBetween(org, [{ objectApiName: 'Contact WHERE', ids: [fakeId('003', 1)] }]),
    ).rejects.toThrow(/Invalid Salesforce API name/);
    expect(statements).toEqual([]);
  });
});

describe('seedSweepInput', () => {
  it('never sweeps a record the run created, and looks where the target’s flows create', async () => {
    const { org } = orgDating({ [fakeId('003', 1)]: '2026-10-18T09:00:00.000+0000' });
    const automation = {
      objectsRead: ['Contact'],
      objects: [
        {
          objectApiName: 'Contact',
          flows: [
            {
              apiName: 'Welcome',
              label: 'Welcome',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [],
              creates: ['Task'],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
    } as unknown as ForgeTargetAutomation;

    const input = await seedSweepInput(
      org,
      [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }],
      automation,
      undefined,
      undefined,
      [],
      { ties: {} },
    );

    expect(input.writtenBetween).toEqual({
      first: '2026-10-18T09:00:00.000Z',
      last: '2026-10-18T09:00:00.000Z',
    });
    expect(input.remap.has(fakeId('003', 1).slice(0, 15))).toBe(true);
    expect(input.automation).toEqual({ creates: ['Task'] });
  });

  it('dates the run from as few statements as it is told, every record still the run’s', async () => {
    const ids = Array.from({ length: 1_000 }, (_, i) => fakeId('003', i + 1));
    const { org, statements } = orgDating(
      Object.fromEntries(ids.map((id) => [id, '2026-10-18T09:00:00.000+0000'])),
    );

    const input = await seedSweepInput(
      org,
      [{ objectApiName: 'Contact', ids }],
      { error: 'not read' },
      undefined,
      undefined,
      [],
      { ties: {} },
      2,
    );

    expect(statements).toHaveLength(2);
    expect(input.created).toEqual([{ objectApiName: 'Contact', ids }]);
    expect(ids.every((id) => input.remap.has(id.slice(0, 15)))).toBe(true);
  });
});

describe('writtenSince', () => {
  /** The run's records, as the target dated them: from 10:02 to 10:03. */
  const WRITTEN = { first: '2026-09-20T10:02:00.000Z', last: '2026-09-20T10:03:00.000Z' };
  /** This machine's clock now, five minutes behind the org's. */
  const now = () => new Date('2026-10-01T08:00:00.000Z');
  const orgClock = async () => '2026-10-01T08:05:00.000Z';

  it('begins the window at the run’s first write, moved onto the org’s clock', async () => {
    // An update at 09:55 by this machine's clock is 10:00 by the org's: what
    // the target's automation did on it was left out of a window that began
    // at the first record the run created.
    expect(
      await writtenSince(WRITTEN, { at: '2026-09-20T09:55:00.000Z', serverTime: orgClock, now }),
    ).toEqual({ first: '2026-09-20T10:00:00.000Z', last: WRITTEN.last });
  });

  it('keeps who had modified the run’s records as it ended, the window moved', async () => {
    const lastModified = [{ objectApiName: 'Account', records: 1, by: [] }];
    expect(
      await writtenSince(
        { ...WRITTEN, lastModified },
        { at: '2026-09-20T09:55:00.000Z', serverTime: orgClock, now },
      ),
    ).toEqual({ first: '2026-09-20T10:00:00.000Z', last: WRITTEN.last, lastModified });
  });

  it('ends the window at the run’s last write when it came after its last record, moved onto the org’s clock', async () => {
    // The run updated accounts until 10:09 by this machine's clock, 10:14 by
    // the org's, after the last record it created: the tasks the target's
    // flows opened on them were outside a window that closed at 10:04.
    expect(
      await writtenSince(WRITTEN, {
        at: '2026-09-20T09:58:00.000Z',
        lastAt: '2026-09-20T10:09:00.000Z',
        serverTime: orgClock,
        now,
      }),
    ).toEqual({ first: WRITTEN.first, last: '2026-09-20T10:14:00.000Z' });
    // A last write before the last record the org dated leaves it.
    expect(
      await writtenSince(WRITTEN, {
        at: '2026-09-20T09:58:00.000Z',
        lastAt: '2026-09-20T09:57:30.000Z',
        serverTime: orgClock,
        now,
      }),
    ).toEqual(WRITTEN);
  });

  it('keeps the window of a run whose first write is its first creation', async () => {
    expect(
      await writtenSince(WRITTEN, { at: '2026-09-20T09:58:00.000Z', serverTime: orgClock, now }),
    ).toEqual(WRITTEN);
  });

  it('keeps the window as its records date it when the org’s clock cannot be read', async () => {
    const unread = async (): Promise<string> => {
      throw new Error('INVALID_SESSION_ID');
    };

    expect(
      await writtenSince(WRITTEN, { at: '2026-09-20T09:00:00.000Z', serverTime: unread, now }),
    ).toEqual(WRITTEN);
    expect(
      await writtenSince(WRITTEN, {
        at: '2026-09-20T09:00:00.000Z',
        serverTime: async () => 'not a date',
        now,
      }),
    ).toEqual(WRITTEN);
  });

  it('dates nothing for a run whose records could not be read, nor for a first write that is no date', async () => {
    expect(
      await writtenSince(undefined, { at: '2026-09-20T09:55:00.000Z', serverTime: orgClock, now }),
    ).toBeUndefined();
    expect(await writtenSince(WRITTEN, { at: 'soon', serverTime: orgClock, now })).toEqual(WRITTEN);
    expect(await writtenSince(WRITTEN, undefined)).toEqual(WRITTEN);
  });

  it('dates a run that created nothing by its writes alone, moved onto the org’s clock', async () => {
    // An upsert that matched every row: no record of the run dates a window.
    expect(
      await writesWindow({
        at: '2026-09-20T09:55:00.000Z',
        lastAt: '2026-09-20T09:57:00.000Z',
        serverTime: orgClock,
        now,
      }),
    ).toEqual({ first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:02:00.000Z' });
    // One dated line: the window is that write.
    expect(
      await writesWindow({ at: '2026-09-20T09:55:00.000Z', serverTime: orgClock, now }),
    ).toEqual({ first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:00:00.000Z' });
  });

  it('moves each date by how far the clocks stood as the run wrote, whatever they say at the removal', async () => {
    // The machine stood five minutes behind the org as the run wrote, and has
    // been set right since: moved by the gap of the removal, none, the window
    // was 9:55 to 9:57, and what the target's automation made at 10:00 out of it.
    const right = async () => now().toISOString();
    const clock = [{ at: '2026-09-20T09:55:00.200Z', ahead: 5 * 60_000 }];
    const writes = {
      at: '2026-09-20T09:55:00.000Z',
      lastAt: '2026-09-20T09:57:00.000Z',
      serverTime: right,
      now,
    };
    expect(await writesWindow({ ...writes, clock })).toEqual({
      first: '2026-09-20T10:00:00.000Z',
      last: '2026-09-20T10:02:00.000Z',
    });
    expect(
      await writtenSince(WRITTEN, { ...writes, lastAt: '2026-09-20T10:09:00.000Z', clock }),
    ).toEqual({ first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:14:00.000Z' });

    // A file kept before runs did, which says none: by the gap now, as it was.
    for (const none of [{}, { clock: [] }]) {
      expect(await writesWindow({ ...writes, ...none })).toEqual({
        first: writes.at,
        last: writes.lastAt,
      });
    }
  });

  it('asks the org nothing of its clock once the run’s file says it', async () => {
    const serverTime = vi.fn(orgClock);
    const clock = [{ at: '2026-09-20T09:55:00.200Z', ahead: 5 * 60_000 }];

    await writesWindow({ at: '2026-09-20T09:55:00.000Z', serverTime, now, clock }, true);

    expect(serverTime).not.toHaveBeenCalled();
  });

  it('moves the first write and the last each by the reading nearest to it, a machine’s clock set during the run', async () => {
    // Five minutes behind as the run began, set right before it ended.
    const clock = [
      { at: '2026-09-20T09:55:00.200Z', ahead: 5 * 60_000 },
      { at: '2026-09-20T10:20:00.200Z', ahead: 0 },
    ];
    expect(
      await writesWindow({
        at: '2026-09-20T09:55:00.000Z',
        lastAt: '2026-09-20T10:20:00.000Z',
        serverTime: orgClock,
        now,
        clock,
      }),
    ).toEqual({ first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:20:00.000Z' });
    // Set back by more than the run took: never a window that ends before it begins.
    expect(
      await writesWindow({
        at: '2026-09-20T09:55:00.000Z',
        lastAt: '2026-09-20T09:56:00.000Z',
        serverTime: orgClock,
        now,
        clock: [clock[0], { at: '2026-09-20T09:56:00.200Z', ahead: 0 }],
      }),
    ).toEqual({ first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:00:00.000Z' });
  });

  it('dates no run that created nothing whose writes are not dated, or whose org’s clock cannot be read', async () => {
    const unread = async (): Promise<string> => {
      throw new Error('INVALID_SESSION_ID');
    };

    expect(await writesWindow(undefined)).toBeUndefined();
    expect(await writesWindow({ at: 'soon', serverTime: orgClock, now })).toBeUndefined();
    expect(
      await writesWindow({ at: '2026-09-20T09:55:00.000Z', serverTime: unread, now }),
    ).toBeUndefined();
  });

  it('strict, throws on an org’s clock that answers without a date, as on one that cannot be read', async () => {
    const at = '2026-09-20T09:55:00.000Z';
    const dateless = async (): Promise<string> => '';

    expect(await writesWindow({ at, serverTime: dateless, now })).toBeUndefined();
    await expect(writesWindow({ at, serverTime: dateless, now }, true)).rejects.toThrow(
      "the org's clock answered without a date",
    );
  });

  it('hands the sweep the window from the first write to the last', async () => {
    const { org } = orgDating({ [fakeId('003', 1)]: '2026-09-20T10:02:00.000+0000' });

    const input = await seedSweepInput(
      org,
      [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }],
      { objectsRead: [], objects: [], unread: [] } as unknown as ForgeTargetAutomation,
      undefined,
      {
        at: '2026-09-20T09:55:00.000Z',
        lastAt: '2026-09-20T10:01:00.000Z',
        serverTime: orgClock,
        now,
      },
      [],
      { ties: {} },
    );

    expect(input.writtenBetween).toEqual({
      first: '2026-09-20T10:00:00.000Z',
      last: '2026-09-20T10:06:00.000Z',
    });
  });
});

describe('a Sync run that created nothing and only wrote over records', () => {
  /** Its writes, as the org dated them: 10:00 to 10:02. */
  const WRITTEN = { first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:02:00.000Z' };
  const USER = fakeId('005', 1);
  const COLLEAGUE = fakeId('005', 2);

  /** An org answering who last modified each record, and when. */
  function orgModified(rows: Record<string, { by: string; at: string }>) {
    const statements: string[] = [];
    const query = vi.fn(async (soql: string) => {
      statements.push(soql);
      const list = /WHERE Id IN \((.*)\)$/.exec(soql)?.[1] ?? '';
      const records = list
        .split(', ')
        .map((quoted) => quoted.slice(1, -1))
        .filter((id) => rows[id] !== undefined)
        .map((id) => ({ Id: id, LastModifiedById: rows[id].by, LastModifiedDate: rows[id].at }));
      return { totalSize: records.length, records };
    });
    return { org: { query, queryDeleted: vi.fn(async () => ({ records: [] })) }, statements };
  }

  it('reads the user it wrote as from who last modified, in its window, the records it wrote over', async () => {
    const { org, statements } = orgModified({
      [fakeId('001', 1)]: { by: USER, at: '2026-09-20T10:01:00.000+0000' },
      // Put back by a removal since: out of the window, it tells nothing.
      [fakeId('001', 2)]: { by: COLLEAGUE, at: '2026-10-01T08:00:00.000+0000' },
    });

    const user = await writerOf(
      org,
      [{ objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] }],
      WRITTEN,
    );

    expect(user).toBe(USER);
    expect(statements).toEqual([
      `SELECT Id, LastModifiedById, LastModifiedDate FROM Account WHERE Id IN ('${fakeId('001', 1)}', '${fakeId('001', 2)}')`,
    ]);
  });

  it('tells no user when two wrote in the window, or none did', async () => {
    const two = orgModified({
      [fakeId('001', 1)]: { by: USER, at: '2026-09-20T10:01:00.000+0000' },
      [fakeId('001', 2)]: { by: COLLEAGUE, at: '2026-09-20T10:01:30.000+0000' },
    });
    const none = orgModified({
      [fakeId('001', 1)]: { by: USER, at: '2026-10-01T08:00:00.000+0000' },
    });
    const over = [{ objectApiName: 'Account', ids: [fakeId('001', 1), fakeId('001', 2)] }];

    expect(await writerOf(two.org, over, WRITTEN)).toBeUndefined();
    expect(await writerOf(none.org, over, WRITTEN)).toBeUndefined();
  });

  it('strict, reads past an object without the column and throws on any other failure', async () => {
    const { org } = orgModified({
      [fakeId('001', 1)]: { by: USER, at: '2026-09-20T10:01:00.000+0000' },
    });
    const answer = org.query.getMockImplementation()!;
    const over = [
      { objectApiName: 'FeedItem', ids: [fakeId('0D5', 1)] },
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
    ];
    org.query.mockImplementation(async (soql: string) => {
      if (soql.includes('FROM FeedItem')) {
        throw Object.assign(new Error("No such column 'LastModifiedById' on entity 'FeedItem'."), {
          errorCode: 'INVALID_FIELD',
        });
      }
      return answer(soql);
    });

    expect(await writerOf(org, over, WRITTEN, undefined, true)).toBe(USER);

    org.query.mockImplementation(async (soql: string) => {
      if (soql.includes('FROM FeedItem')) throw new Error('socket hang up');
      return answer(soql);
    });
    await expect(writerOf(org, over, WRITTEN, undefined, true)).rejects.toThrow('socket hang up');
  });

  it('takes the minute after its last write into the window, as the sweep does', async () => {
    const { org } = orgModified({
      [fakeId('001', 1)]: { by: USER, at: '2026-09-20T10:02:50.000+0000' },
    });

    expect(
      await writerOf(org, [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }], WRITTEN),
    ).toBe(USER);
  });

  it('hands the sweep its window from its writes, its user, and the records it wrote over never to sweep', async () => {
    const { org } = orgModified({
      [fakeId('001', 1)]: { by: USER, at: '2026-09-20T10:01:00.000+0000' },
    });

    const input = await seedSweepInput(
      org,
      [],
      { objectsRead: [], objects: [], unread: [] } as unknown as ForgeTargetAutomation,
      undefined,
      {
        at: WRITTEN.first,
        lastAt: WRITTEN.last,
        serverTime: async () => '2026-10-01T08:00:00.000Z',
        now: () => new Date('2026-10-01T08:00:00.000Z'),
      },
      [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }],
      { ties: {} },
    );

    expect(input.writtenBetween).toEqual(WRITTEN);
    expect(input.user).toBe(USER);
    expect(input.remap.has(fakeId('001', 1).slice(0, 15))).toBe(true);
  });

  it('reads no user from the records it wrote over when it created some: those tell it', async () => {
    const { org } = orgModified({
      [fakeId('001', 1)]: { by: USER, at: '2026-09-20T10:01:00.000+0000' },
    });
    const dated = {
      ...org,
      queryDeleted: vi.fn(async () => ({
        records: [{ Id: fakeId('003', 1), CreatedDate: '2026-09-20T10:01:00.000+0000' }],
      })),
    };

    const input = await seedSweepInput(
      dated,
      [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }],
      { objectsRead: [], objects: [], unread: [] } as unknown as ForgeTargetAutomation,
      undefined,
      undefined,
      [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }],
      { ties: {} },
    );

    expect(input.user).toBeUndefined();
    expect(org.query).not.toHaveBeenCalled();
  });

  it('takes the user its file kept first, and reads none from the records it wrote over', async () => {
    // Put back by a removal: the records no longer say who wrote over them.
    const { org, statements } = orgModified({
      [fakeId('001', 1)]: { by: COLLEAGUE, at: '2026-10-01T08:00:00.000+0000' },
    });
    const writes = {
      at: WRITTEN.first,
      lastAt: WRITTEN.last,
      serverTime: async () => '2026-10-01T08:00:00.000Z',
      now: () => new Date('2026-10-01T08:00:00.000Z'),
    };
    const over = [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }];
    const automation = {
      objectsRead: [],
      objects: [],
      unread: [],
    } as unknown as ForgeTargetAutomation;

    const read = await seedSweepInput(org, [], automation, undefined, writes, over, { ties: {} });
    expect(read.user).toBeUndefined();
    expect(read.runUserId).toBeUndefined();
    expect(statements).toHaveLength(1);

    statements.length = 0;
    const kept = await seedSweepInput(org, [], automation, undefined, writes, over, {
      runUserId: USER,
      ties: {},
    });
    expect(kept.runUserId).toBe(USER);
    expect(kept.user).toBeUndefined();
    expect(statements).toEqual([]);
  });

  it('ties what the automation made to the records it created and, as made over, to those it wrote over', async () => {
    const { org } = orgModified({});
    const dated = {
      ...org,
      queryDeleted: vi.fn(async () => ({
        records: [{ Id: fakeId('003', 1), CreatedDate: '2026-09-20T10:01:00.000+0000' }],
      })),
    };
    const automation = {
      objectsRead: [],
      objects: [],
      unread: [],
    } as unknown as ForgeTargetAutomation;
    const created = [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }];
    const over = [
      { objectApiName: 'Account', ids: [fakeId('001', 1)] },
      { objectApiName: 'Case', ids: [] },
    ];

    const asked = await seedSweepInput(dated, created, automation, undefined, undefined, over, {
      runUserId: USER,
      ties: { removalBegan: '2026-10-01T08:00:00.000Z' },
    });
    expect(asked.created).toEqual(created);
    expect(asked.ties).toEqual({
      removalBegan: '2026-10-01T08:00:00.000Z',
      writtenOver: [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }],
    });
  });
});
