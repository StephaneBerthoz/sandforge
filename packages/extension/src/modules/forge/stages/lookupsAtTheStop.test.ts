import { describe, expect, it } from 'vitest';

import type { ExecutionObjectError } from '../ForgeExecutor.js';
import { WHOSE_NOT_KNOWN } from '../../../core/common/fillWhereLeft.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import {
  CANCELLED_AS_THEY_WERE,
  CANCELLED_BEFORE_THEM,
  STOPPED_AS_THEY_WERE,
  STOPPED_BEFORE_THEM,
  isToBeSet,
  nameLookupsLeft,
  type RecordsOfTheRun,
} from './lookupsAtTheStop.js';
import { lookupsOwedIn } from './lookupsOwed.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The lookup `fieldName` of the contact `n`, at the contact `at` of the source. */
const reportsTo = (
  n: number,
  at: number,
  more: Partial<PendingFkUpdate> = {},
): PendingFkUpdate => ({
  objectApiName: 'Contact',
  newId: id('003', 900 + n),
  sourceId: id('003', n),
  fieldName: 'ReportsToId',
  sourceRefId: id('003', at),
  ...more,
});

/** A run that stops, its journal owing `owed`; every record of the source is in the target. */
function stopping(owed: readonly PendingFkUpdate[], errors: ExecutionObjectError[] = []) {
  const store = ForgeRunStore.open(memoryRunFile());
  for (const update of owed) store.owe(update);
  return {
    store,
    errors,
    pendingFkUpdates: [] as PendingFkUpdate[],
    owedToRowsWrittenBefore: [] as PendingFkUpdate[],
    remapper: { get: (sourceId: string): string | undefined => `there-${sourceId}` },
  };
}
const every = (): boolean => true;

describe('nameLookupsLeft', () => {
  it('names each lookup the journal owes and the run did not set, once, a note a field', () => {
    const run = stopping([
      reportsTo(1, 9),
      reportsTo(2, 9),
      reportsTo(3, 9),
      reportsTo(3, 9),
      { ...reportsTo(1, 5), fieldName: 'AssistantId' },
    ]);
    run.store.patched(id('003', 902), 'ReportsToId');
    // Held in memory as well, as a clone of records holds them.
    run.pendingFkUpdates.push(reportsTo(1, 9));

    nameLookupsLeft(run, every);

    const lookup = { objectApiName: 'Contact', field: 'ReportsToId' };
    const note = { objectApiName: 'Contact', stage: 'scope', failedCount: 0, attemptedCount: 0 };
    expect(run.errors).toEqual([
      {
        ...note,
        samples: [
          {
            recordSummary: `${id('003', 901)}, ${id('003', 903)}: ReportsToId`,
            messages: [STOPPED_BEFORE_THEM],
          },
        ],
        lookupsOwed: [{ ...lookup, count: 2, recordIds: [id('003', 901), id('003', 903)] }],
      },
      {
        ...note,
        samples: [
          { recordSummary: `${id('003', 901)}: AssistantId`, messages: [STOPPED_BEFORE_THEM] },
        ],
        lookupsOwed: [{ ...lookup, field: 'AssistantId', count: 1, recordIds: [id('003', 901)] }],
      },
    ]);
  });

  it('counts one the network broke with the others, once, its report kept', () => {
    const owed = [
      { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: [id('003', 901)] },
    ];
    const broken: ExecutionObjectError = {
      objectApiName: '__pass2__',
      stage: 'insert',
      failedCount: 1,
      attemptedCount: 1,
      samples: [],
      lookupsOwed: owed,
    };
    const run = stopping([reportsTo(1, 9), reportsTo(2, 9)], [broken]);

    nameLookupsLeft(run, every);

    expect(run.errors[0]).toMatchObject({ objectApiName: '__pass2__', failedCount: 1 });
    expect(lookupsOwedIn(run.errors)).toEqual([
      { ...owed[0], count: 2, recordIds: [id('003', 901), id('003', 902)] },
    ]);
  });

  it('says of those a cancel kept its pass from sending that they are filled in once it is taken up', () => {
    const cancelled = (): ExecutionObjectError => ({
      objectApiName: '__pass2__',
      stage: 'insert',
      failedCount: 3,
      attemptedCount: 3,
      samples: [
        { recordSummary: 'Contact: 2 lookups not sent', messages: [CANCELLED_BEFORE_THEM] },
        { recordSummary: 'Contact 1', messages: ['refused by the target'] },
      ],
    });
    const run = stopping([reportsTo(1, 9), reportsTo(2, 9)], [cancelled()]);

    nameLookupsLeft(run, every);

    expect(run.errors[0]).toEqual({
      ...cancelled(),
      samples: [
        { recordSummary: 'Contact: 2 lookups not sent', messages: [STOPPED_BEFORE_THEM] },
        { recordSummary: 'Contact 1', messages: ['refused by the target'] },
      ],
    });
    // Nothing takes up a run that keeps no journal: they stay empty.
    const unkept = [cancelled()];
    nameLookupsLeft({ ...run, store: undefined, errors: unkept }, every);
    expect(unkept).toEqual([cancelled()]);
  });

  it('calls none empty of a record the target held before, which keeps what it named then', () => {
    const run = {
      ...stopping([
        reportsTo(1, 9),
        reportsTo(2, 9, { found: id('003', 77) }),
        reportsTo(3, 9),
        reportsTo(4, 9, { found: null }),
      ]),
      remapper: {
        get: (sourceId: string): string => `there-${sourceId}`,
        wasUpdated: (sourceId: string): boolean => sourceId !== id('003', 1),
      },
    };
    run.errors.push({
      objectApiName: '__pass2__',
      stage: 'insert',
      failedCount: 4,
      attemptedCount: 4,
      samples: [
        { recordSummary: 'Contact: 4 lookups not sent', messages: [CANCELLED_AS_THEY_WERE] },
      ],
    });

    nameLookupsLeft(run, every);

    expect(run.errors.map(({ samples }) => samples)).toEqual([
      [{ recordSummary: 'Contact: 4 lookups not sent', messages: [STOPPED_AS_THEY_WERE] }],
      [
        {
          recordSummary: `${id('003', 901)}, ${id('003', 904)}: ReportsToId`,
          messages: [STOPPED_BEFORE_THEM],
        },
      ],
      [
        {
          recordSummary: `${id('003', 902)}, ${id('003', 903)}: ReportsToId`,
          messages: [STOPPED_AS_THEY_WERE],
        },
      ],
    ]);
  });

  it('says once, as its pass did, of one that names another record that nothing says whose', () => {
    const said: ExecutionObjectError = {
      objectApiName: '__pass2__',
      stage: 'insert',
      failedCount: 1,
      attemptedCount: 2,
      samples: [{ recordSummary: 'Contact: ReportsToId not set', messages: [WHOSE_NOT_KNOWN] }],
    };
    const run = {
      ...stopping([reportsTo(1, 9), reportsTo(2, 9)], [{ ...said }]),
      remapper: { get: () => 'there', wasUpdated: () => true },
    };
    run.store.namesAnother(id('003', 901), 'ReportsToId');
    const lookup = { objectApiName: 'Contact', field: 'ReportsToId', count: 1 };

    nameLookupsLeft(run, every);

    expect(run.errors).toEqual([
      { ...said, lookupsOwed: [{ ...lookup, recordIds: [id('003', 901)] }] },
      expect.objectContaining({
        samples: [
          { recordSummary: `${id('003', 902)}: ReportsToId`, messages: [STOPPED_AS_THEY_WERE] },
        ],
        lookupsOwed: [{ ...lookup, recordIds: [id('003', 902)] }],
      }),
    ]);

    // Its pass had no room left to say it: said here, in the same words.
    run.errors.length = 0;
    nameLookupsLeft(run, ({ newId }) => newId === id('003', 901));
    expect(run.errors.map(({ samples }) => samples)).toEqual([
      [{ recordSummary: `${id('003', 901)}: ReportsToId`, messages: [WHOSE_NOT_KNOWN] }],
    ]);
  });

  it('leaves out what no run sets: one only an insert sets, one at a record left out, one someone set since', () => {
    const since: ExecutionObjectError = {
      objectApiName: 'Contact',
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [],
      lookupsSetSince: [
        { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: [id('003', 903)] },
      ],
    };
    const run = stopping(
      [reportsTo(1, 9, { insertOnly: true }), reportsTo(2, 8), reportsTo(3, 9)],
      [since],
    );

    nameLookupsLeft(run, ({ sourceRefId }) => sourceRefId !== id('003', 8));

    expect(run.errors).toEqual([since]);
  });

  it('names one of a row an earlier part wrote only once its record is in', () => {
    const run = stopping([]);
    run.store.owe(reportsTo(1, 9), true);
    run.store.owe(reportsTo(2, 8), true);
    run.owedToRowsWrittenBefore.push(reportsTo(3, 9), reportsTo(4, 8));
    run.remapper.get = (sourceId) => (sourceId === id('003', 9) ? 'there' : undefined);

    nameLookupsLeft(run, every);

    expect(lookupsOwedIn(run.errors).flatMap(({ recordIds }) => recordIds)).toEqual([
      id('003', 901),
      id('003', 903),
    ]);
  });

  it('names none of a run that keeps no journal, nor of one that owes nothing', () => {
    const run = stopping([]);
    nameLookupsLeft(run, every);
    nameLookupsLeft({ ...run, store: undefined, pendingFkUpdates: [reportsTo(1, 9)] }, every);
    expect(run.errors).toEqual([]);
  });
});

describe('isToBeSet', () => {
  const run = (more: Partial<RecordsOfTheRun> = {}): RecordsOfTheRun => ({
    remapper: { get: () => undefined },
    secondPassInStore: false,
    idsRead: new Set([id('003', 9)]),
    notCreatable: new Set<string>(),
    notInTarget: new Set<string>(),
    notWritten: { leftEmptyAt: () => undefined },
    ...more,
  });
  const owed = reportsTo(1, 9);

  it('is, of a record that is in, or that the run had read and still had to write', () => {
    expect(isToBeSet(run(), owed, 'Contact')).toBe(true);
    const there = { get: () => 'there' };
    expect(isToBeSet(run({ remapper: there, idsRead: new Set() }), owed, 'Contact')).toBe(true);
    // A clone of whole tables has not read all it is to write.
    expect(isToBeSet(run({ secondPassInStore: true, idsRead: new Set() }), owed, undefined)).toBe(
      true,
    );
  });

  it('is not, of a record out of the clone, of an object the target does not take, or one it refused', () => {
    expect(isToBeSet(run({ idsRead: new Set() }), owed, 'Contact')).toBe(false);
    expect(isToBeSet(run({ notCreatable: new Set(['Contact']) }), owed, 'Contact')).toBe(false);
    expect(isToBeSet(run({ notInTarget: new Set(['Contact']) }), owed, 'Contact')).toBe(false);
    const refused = { leftEmptyAt: () => ['refused by the target'] };
    expect(isToBeSet(run({ notWritten: refused }), owed, 'Contact')).toBe(false);
  });
});
