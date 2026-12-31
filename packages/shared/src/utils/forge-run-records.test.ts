import { describe, expect, it } from 'vitest';

import type { ForgeExecutionResult } from '../types/forge.types.js';
import {
  forgeRemovalPlanCountsLeft,
  forgeRemovalPlanHasLeft,
  forgeRemovalPlanLeft,
  forgeRemovalPlanOf,
  forgeRunCountsCreated,
  forgeRunCountsLeft,
  forgeRunCreatedRecords,
  forgeRunCreatedSome,
  forgeRunHasLeft,
  forgeRunLinkedKept,
  forgeRunLinkedKeptCount,
  forgeRunRecordsLeft,
  forgeRunRelationsLeft,
  forgeRunRowsUnanswered,
  relationsLeftOf,
  removalTookAll,
  sweepLookedEverywhere,
} from './forge-run-records.js';

/** A source id and the target id the run gave it: `<prefix>` then a counter. */
const src = (prefix: string, n: number): string => `${prefix}00000000000${n}AAA`;
const tgt = (prefix: string, n: number): string => `${prefix}99999999999${n}AAA`;

type Entry = Pick<ForgeExecutionResult, 'idRemapTable' | 'idRemapExisting' | 'idRemapCreated'>;

/** A run that wrote two accounts, then three contacts under them. */
function accountsThenContacts(): Entry {
  return {
    idRemapTable: {
      [src('001', 1)]: tgt('001', 1),
      [src('001', 2)]: tgt('001', 2),
      [src('003', 1)]: tgt('003', 1),
      [src('003', 2)]: tgt('003', 2),
      [src('003', 3)]: tgt('003', 3),
    },
    idRemapExisting: [],
    idRemapCreated: [
      { objectApiName: 'Account', sourceIds: [src('001', 1), src('001', 2)] },
      { objectApiName: 'Contact', sourceIds: [src('003', 1), src('003', 2), src('003', 3)] },
    ],
  };
}

describe('the records a Bulk API job wrote that no row was matched to', () => {
  const alike = [tgt('003', 7), tgt('003', 8)];

  it('go with the rest of their object, each once, and an object of none but them goes first', () => {
    const entry = {
      ...accountsThenContacts(),
      unattributed: [
        // The first contact again, which a row was matched to since.
        { objectApiName: 'Contact', ids: [tgt('003', 1), ...alike, 'not an id'] },
        { objectApiName: 'Case', ids: [tgt('500', 1)] },
        { objectApiName: 'no object', ids: [tgt('001', 7)] },
      ],
    };

    expect(forgeRunCreatedRecords(entry)).toEqual([
      { objectApiName: 'Case', ids: [tgt('500', 1)] },
      {
        objectApiName: 'Contact',
        ids: [tgt('003', 3), tgt('003', 2), tgt('003', 1), ...alike],
      },
      { objectApiName: 'Account', ids: [tgt('001', 2), tgt('001', 1)] },
    ]);
    // What a removal left of them is all the next one takes.
    expect(forgeRunRecordsLeft({ ...entry, removalLeft: [alike[1]] })).toEqual([
      { objectApiName: 'Contact', ids: [alike[1]] },
    ]);
    // A row the target refused as a copy of one is linked to the run's own.
    expect(
      forgeRunLinkedKept({
        ...entry,
        idRemapTable: { ...entry.idRemapTable, [src('003', 9)]: alike[0] },
        idRemapExisting: [src('003', 9)],
      }),
    ).toEqual([]);
  });

  it('are counted beside what a run whose ids are in its journal created', () => {
    const entry = {
      remapInJournal: true as const,
      idRemapByObject: [
        { objectApiName: 'Account', created: 2, linked: 0 },
        { objectApiName: 'Contact', created: 3, linked: 0 },
      ],
      unattributedCount: [
        { objectApiName: 'Contact', count: 2 },
        { objectApiName: 'Case', count: 1 },
      ],
    };
    const counted = [
      { objectApiName: 'Case', count: 1 },
      { objectApiName: 'Contact', count: 5 },
      { objectApiName: 'Account', count: 2 },
    ];

    expect(forgeRunCountsLeft(entry)).toEqual(counted);
    expect(forgeRunCountsCreated(entry)).toEqual(counted);
    expect(forgeRunCreatedSome({ ...entry, createdCount: 0 })).toBe(true);
  });
});

describe('forgeRunCreatedRecords', () => {
  it('takes the children before their parents, the reverse of the order the run wrote them', () => {
    expect(forgeRunCreatedRecords(accountsThenContacts())).toEqual([
      { objectApiName: 'Contact', ids: [tgt('003', 3), tgt('003', 2), tgt('003', 1)] },
      { objectApiName: 'Account', ids: [tgt('001', 2), tgt('001', 1)] },
    ]);
  });

  it('leaves out a row linked to a record the target already held', () => {
    const entry = accountsThenContacts();
    // The second account was refused as a duplicate and linked to the target's own.
    entry.idRemapTable = { ...entry.idRemapTable, [src('001', 2)]: tgt('001', 8) };
    entry.idRemapExisting = [src('001', 2)];

    const accounts = forgeRunCreatedRecords(entry).find((o) => o.objectApiName === 'Account');

    expect(accounts?.ids).toEqual([tgt('001', 1)]);
  });

  // Run for real on a whole org: ten pairs of source accounts held one external
  // id the target keeps unique. The run wrote the first of each pair, and the
  // target refused the second as a duplicate of the record the run had just
  // created, which the second row was linked to. Left out as records the
  // target held, the ten were never verified, and a removal said success with
  // them still in the org.
  it('keeps a record the run created when another of its rows is linked to it', () => {
    const entry = accountsThenContacts();
    entry.idRemapTable = {
      ...entry.idRemapTable,
      // Refused as a copy of the first account, which the run had written.
      [src('001', 3)]: tgt('001', 1),
      // Refused as a copy of an account the target held before the run.
      [src('001', 4)]: tgt('001', 8),
      // Refused as a copy of the first contact, which the run had written.
      [src('003', 4)]: tgt('003', 1),
    };
    entry.idRemapExisting = [src('001', 3), src('001', 4), src('003', 4)];

    const plan = forgeRunCreatedRecords(entry);

    expect(plan).toEqual([
      { objectApiName: 'Contact', ids: [tgt('003', 3), tgt('003', 2), tgt('003', 1)] },
      { objectApiName: 'Account', ids: [tgt('001', 2), tgt('001', 1)] },
    ]);
    expect(plan.flatMap((o) => o.ids)).not.toContain(tgt('001', 8));
    expect(forgeRunCountsLeft(entry)).toEqual([
      { objectApiName: 'Contact', count: 3 },
      { objectApiName: 'Account', count: 2 },
    ]);
  });

  it('never takes the record of a row the remap says was linked, whatever list names it as created', () => {
    const entry = accountsThenContacts();
    // The second account is linked to the target's own; a list that still
    // names it among the created rows does not make that record the run's.
    entry.idRemapTable = { ...entry.idRemapTable, [src('001', 2)]: tgt('001', 8) };
    entry.idRemapExisting = [src('001', 2)];

    const ids = forgeRunCreatedRecords(entry).flatMap((o) => o.ids);

    expect(ids).not.toContain(tgt('001', 8));
    expect(ids).toContain(tgt('001', 1));
  });

  it('leaves out what the table maps without the run having created it', () => {
    // The standard price book and reference data matched by name are in the
    // table so their children point at the right rows; no object names them.
    const entry = accountsThenContacts();
    entry.idRemapTable = {
      ...entry.idRemapTable,
      [src('01s', 1)]: tgt('01s', 1),
      [src('01m', 1)]: tgt('01m', 1),
    };

    const ids = forgeRunCreatedRecords(entry).flatMap((o) => o.ids);

    expect(ids).toHaveLength(5);
    expect(ids).not.toContain(tgt('01s', 1));
    expect(ids).not.toContain(tgt('01m', 1));
  });

  it('names a record once, whichever length its id was written in', () => {
    const entry = accountsThenContacts();
    entry.idRemapTable = { ...entry.idRemapTable, [src('003', 3)]: tgt('003', 2).slice(0, 15) };

    const contacts = forgeRunCreatedRecords(entry).find((o) => o.objectApiName === 'Contact');

    expect(contacts?.ids).toEqual([tgt('003', 2).slice(0, 15), tgt('003', 1)]);
  });

  it('skips a target that is not a record id and an object no query could name', () => {
    const entry: Entry = {
      idRemapTable: { [src('001', 1)]: 'not an id', [src('a00', 1)]: tgt('a00', 1) },
      idRemapExisting: [],
      idRemapCreated: [
        { objectApiName: 'Account', sourceIds: [src('001', 1)] },
        { objectApiName: 'Bad Name; DELETE', sourceIds: [src('a00', 1)] },
      ],
    };

    expect(forgeRunCreatedRecords(entry)).toEqual([]);
  });

  it('has nothing to remove for a run recorded before runs kept what they created', () => {
    const entry = accountsThenContacts();
    delete entry.idRemapCreated;

    expect(forgeRunCreatedRecords(entry)).toEqual([]);
    expect(forgeRunCreatedRecords({})).toEqual([]);
  });
});

/** What a removal leaves on the entry: when it ended, and how many went each way. */
const mark = (kept: number, refused = 0) => ({
  removedAt: '2026-09-29T15:51:27.295Z',
  deleted: 3,
  alreadyGone: 0,
  kept,
  refused,
});

describe('forgeRunLinkedKept', () => {
  it('leaves out of what a removal keeps the records the platform wrote with one the run created', () => {
    // Deleted by the platform with their record — a person account's contact,
    // a contact's direct relation, an email's task: counted as kept, the
    // confirmation said they stayed in the org.
    expect(
      forgeRunLinkedKept({
        idRemapExisting: [
          src('001', 2),
          src('003', 1),
          src('003', 2),
          src('07k', 1),
          src('00T', 1),
        ],
        idRemapWithTheirRecord: [src('003', 1), src('07k', 1), src('00T', 1)],
      }),
    ).toEqual([src('001', 2), src('003', 2)]);
  });

  it('leaves out of what a removal keeps the rows linked to a record the run created, which it takes', () => {
    // The second of a pair the target refused as a copy of the first, which
    // the run had written: said to stay as a record the target held, it went
    // with the removal.
    const entry = accountsThenContacts();
    entry.idRemapTable = {
      ...entry.idRemapTable,
      [src('001', 3)]: tgt('001', 1),
      [src('001', 4)]: tgt('001', 8),
    };
    entry.idRemapExisting = [src('001', 3), src('001', 4)];

    expect(forgeRunLinkedKept(entry)).toEqual([src('001', 4)]);
    expect(forgeRunLinkedKeptCount(entry)).toBe(1);
  });

  it('keeps every linked record of an entry recorded before it said which go with their record', () => {
    expect(forgeRunLinkedKept({ idRemapExisting: [src('001', 2)] })).toEqual([src('001', 2)]);
    expect(forgeRunLinkedKept({})).toEqual([]);
  });
});

describe('removalTookAll', () => {
  it('says the removals are through once the last one left none of the records in the org', () => {
    expect(removalTookAll(mark(0))).toBe(true);
  });

  it('says there is more to take while the last one kept some, or had some refused', () => {
    expect(removalTookAll(mark(2))).toBe(false);
    expect(removalTookAll(mark(0, 1))).toBe(false);
  });

  it('says there is more to take after a removal cancelled before it reached them all', () => {
    // It deleted three, kept none, had none refused: the rest it never reached.
    expect(removalTookAll({ ...mark(0), notReached: 2 })).toBe(false);
    // Cancelled once it had reached them all, it left none in the org.
    expect(removalTookAll({ ...mark(0), notReached: 0 })).toBe(true);
  });

  it('says nothing was taken before a removal marked the run', () => {
    expect(removalTookAll(undefined)).toBe(false);
  });

  it('says there is more to take while the last one could not see some of the records', () => {
    expect(removalTookAll({ ...mark(0), notVisible: 1 })).toBe(false);
  });
});

describe('the relations a run filled of contacts the target held', () => {
  const filled = {
    records: 2,
    relations: [
      { id: '07k999999999991AAA', fields: ['Roles'] },
      { id: '07k999999999992AAA', fields: ['Roles', 'StartDate'] },
    ],
  };
  const directRelations = { records: 3, given: 3, filled };

  it('are left until a removal gave them back, whatever it took of the records', () => {
    expect(forgeRunRelationsLeft({ directRelations })).toBe(2);
    expect(forgeRunRelationsLeft({ relationsFilled: filled })).toBe(2);
    expect(forgeRunRelationsLeft({ directRelations, undo: mark(0) })).toBe(2);
    expect(forgeRunRelationsLeft({ directRelations, undo: { ...mark(0), relationsLeft: 1 } })).toBe(
      1,
    );
    expect(forgeRunRelationsLeft({ directRelations: { records: 3, given: 3 } })).toBe(0);
  });

  it('are given back no more once the journal that alone names them is gone', () => {
    const inJournal = { ...directRelations, filled: { records: 2, relations: [] } };
    expect(forgeRunRelationsLeft({ directRelations: inJournal })).toBe(2);
    expect(forgeRunRelationsLeft({ directRelations: inJournal, journalGone: true })).toBe(0);
    expect(forgeRunRelationsLeft({ directRelations, journalGone: true })).toBe(2);
  });

  it('leave a run something to take back, though it created no record', () => {
    const linked: Entry = { idRemapTable: {}, idRemapExisting: [], idRemapCreated: [] };
    expect(forgeRunHasLeft({ ...linked, directRelations })).toBe(true);
    expect(
      forgeRunHasLeft({ ...linked, directRelations, undo: { ...mark(0), relationsLeft: 0 } }),
    ).toBe(false);
    expect(forgeRunHasLeft({ ...accountsThenContacts() })).toBe(true);
    const plan = forgeRemovalPlanOf({
      ...linked,
      directRelations,
      forgeId: 'forge-7',
      targetOrgId: 'org-target',
      status: 'success',
      graph: {
        nodes: [],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      },
      duration: 1,
      timestamp: '2026-12-29T10:00:00.000Z',
      idRemapCount: 0,
    });
    expect(plan).toMatchObject({ objects: [], relationsFilled: filled });
    expect(plan && forgeRemovalPlanHasLeft(plan)).toBe(true);
    expect(
      plan && forgeRemovalPlanHasLeft({ ...plan, undo: { ...mark(0), relationsLeft: 0 } }),
    ).toBe(false);
  });

  it('are counted among what a removal left when kept, refused or not reached', () => {
    const said = {
      planned: 6,
      givenBack: 1,
      alreadyEmpty: 1,
      keptChanged: 1,
      refused: 1,
      notReached: 2,
      reasons: [],
    };
    expect(relationsLeftOf(said)).toBe(4);
  });
});

describe('forgeRemovalPlanOf', () => {
  /** A finished run of accounts and contacts, as the history keeps it. */
  function historyEntry(overrides: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult {
    return {
      ...accountsThenContacts(),
      forgeId: 'forge-7',
      status: 'success',
      graph: {
        nodes: [],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      },
      duration: 4_000,
      timestamp: '2026-09-20T10:05:00.000Z',
      idRemapCount: 5,
      targetOrgId: 'org-target',
      ...overrides,
    };
  }

  it('keeps the target ids of what the run created, in the order a removal takes them', () => {
    const plan = forgeRemovalPlanOf(historyEntry());

    expect(plan).toEqual({
      forgeId: 'forge-7',
      targetOrgId: 'org-target',
      timestamp: '2026-09-20T10:05:00.000Z',
      duration: 4_000,
      status: 'success',
      objects: forgeRunCreatedRecords(accountsThenContacts()),
      linked: 0,
    });
  });

  it('keeps nothing but ids, dates and counts of the run', () => {
    const plan = forgeRemovalPlanOf(
      historyEntry({
        config: {
          inputMode: 'record',
          recordId: src('001', 1).slice(0, 15),
          depth: 'direct',
          anonymizePII: false,
          skipEmpty: true,
          batchSize: 'auto',
        },
        readByObject: [{ objectApiName: 'Contact', read: 3 }],
      }),
    );

    expect(Object.keys(plan ?? {}).sort()).toEqual(
      ['duration', 'forgeId', 'linked', 'objects', 'status', 'targetOrgId', 'timestamp'].sort(),
    );
  });

  it('carries what the removals of the run left, and the rows out of reach, as counts', () => {
    const plan = forgeRemovalPlanOf(
      historyEntry({
        cancelled: true,
        undo: { ...mark(1), removedAt: '2026-09-21T09:00:00.000Z' },
        removalLeft: [tgt('003', 3)],
        mayHaveBeenWritten: [
          { objectApiName: 'Contact', sourceIds: [src('003', 7), src('003', 8)] },
        ],
      }),
    );

    expect(plan?.cancelled).toBe(true);
    expect(plan?.mayHaveBeenWritten).toBe(2);
    expect(plan && forgeRemovalPlanLeft(plan)).toEqual([
      { objectApiName: 'Contact', ids: [tgt('003', 3)] },
    ]);
  });

  it('names the run a part retried or resumed, which ties the parts of one run once the history drops them', () => {
    expect(forgeRemovalPlanOf(historyEntry({ retryOf: 'forge-6', resumed: true }))).toMatchObject({
      retryOf: 'forge-6',
      resumed: true,
    });
    // A retry went apart from it, hours or days after: the plan does not say it went on with it.
    const retry = forgeRemovalPlanOf(historyEntry({ retryOf: 'forge-6' }));
    expect(retry?.retryOf).toBe('forge-6');
    expect(retry).not.toHaveProperty('resumed');
    expect(forgeRemovalPlanOf(historyEntry())).not.toHaveProperty('retryOf');
  });

  it('keeps no plan of a run that created nothing, or names no org', () => {
    expect(forgeRemovalPlanOf(historyEntry({ idRemapCreated: [] }))).toBeUndefined();
    expect(forgeRemovalPlanOf(historyEntry({ targetOrgId: undefined }))).toBeUndefined();
    expect(forgeRemovalPlanOf(historyEntry({ idRemapCreated: undefined }))).toBeUndefined();
  });
});

describe('forgeRemovalPlanLeft', () => {
  const objects = forgeRunCreatedRecords(accountsThenContacts());

  it('takes what the plan names while no removal took any of it', () => {
    expect(forgeRemovalPlanLeft({ objects })).toEqual(objects);
  });

  it('takes nothing once a removal left none of the records in the org', () => {
    expect(forgeRemovalPlanLeft({ objects, undo: mark(0), removalLeft: [] })).toEqual([]);
  });

  it('takes what a removal could not see, which it left', () => {
    expect(
      forgeRemovalPlanLeft({
        objects,
        undo: { ...mark(0), notVisible: 1 },
        removalLeft: [tgt('001', 2)],
      }),
    ).toEqual([{ objectApiName: 'Account', ids: [tgt('001', 2)] }]);
  });
});

describe('forgeRunRecordsLeft', () => {
  it('takes what the run created while no removal took any of it', () => {
    expect(forgeRunRecordsLeft(accountsThenContacts())).toEqual(
      forgeRunCreatedRecords(accountsThenContacts()),
    );
  });

  it('takes what the removals left, in the order of the whole, once one left some', () => {
    const entry = {
      ...accountsThenContacts(),
      undo: mark(3),
      // A contact kept for a change since, and the account it hangs from: the
      // 18-letter ids as the plan names them, or their first fifteen.
      removalLeft: [tgt('001', 1), tgt('003', 2).slice(0, 15)],
    };

    expect(forgeRunRecordsLeft(entry)).toEqual([
      { objectApiName: 'Contact', ids: [tgt('003', 2)] },
      { objectApiName: 'Account', ids: [tgt('001', 1)] },
    ]);
  });

  it('takes what a cancelled removal did not reach, which it marked', () => {
    const entry = {
      ...accountsThenContacts(),
      undo: { ...mark(0), notReached: 2 },
      removalLeft: [tgt('001', 1), tgt('001', 2)],
    };

    expect(forgeRunRecordsLeft(entry)).toEqual([
      { objectApiName: 'Account', ids: [tgt('001', 2), tgt('001', 1)] },
    ]);
  });

  it('takes nothing once a removal left none of the records in the org', () => {
    expect(forgeRunRecordsLeft({ ...accountsThenContacts(), undo: mark(0) })).toEqual([]);
    // An entry marked before removals kept what they left: its mark says so.
    expect(
      forgeRunRecordsLeft({ ...accountsThenContacts(), undo: mark(0), removalLeft: [] }),
    ).toEqual([]);
  });

  it('takes what the run created from an entry marked before removals kept what they left', () => {
    // The removal finds the records that went gone, and takes the rest.
    expect(forgeRunRecordsLeft({ ...accountsThenContacts(), undo: mark(2) })).toEqual(
      forgeRunCreatedRecords(accountsThenContacts()),
    );
  });

  it('reads past what is not an id in what the removals left: the entry comes back from storage', () => {
    const entry = {
      ...accountsThenContacts(),
      undo: mark(1),
      removalLeft: [tgt('003', 3), 42 as unknown as string],
    };

    expect(forgeRunRecordsLeft(entry)).toEqual([
      { objectApiName: 'Contact', ids: [tgt('003', 3)] },
    ]);
  });
});

describe('a run whose ids are in its journal', () => {
  /** A run past the bound: its counts, and none of its ids. */
  function inTheJournal(overrides: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult {
    return {
      forgeId: 'forge-big',
      status: 'success',
      graph: {
        nodes: [],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      },
      duration: 1_000,
      timestamp: '2026-10-14T10:00:00.000Z',
      idRemapCount: 60_002,
      idRemapTable: {},
      idRemapExisting: [],
      idRemapCreated: [],
      idRemapByObject: [
        { objectApiName: 'Account', created: 10_000, linked: 2 },
        { objectApiName: 'Contact', created: 50_000, linked: 0 },
      ],
      createdCount: 60_000,
      linkedExistingCount: 2,
      remapInJournal: true,
      journalId: 'forge-run-1',
      journalPart: 0,
      targetOrgId: 'org-target',
      ...overrides,
    };
  }

  it('counts what a removal takes from its counts, children first, and what its removals left once one did', () => {
    expect(forgeRunCountsLeft(inTheJournal())).toEqual([
      { objectApiName: 'Contact', count: 50_000 },
      { objectApiName: 'Account', count: 10_000 },
    ]);
    expect(
      forgeRunCountsLeft(
        inTheJournal({
          undo: {
            removedAt: '2026-10-14T11:00:00.000Z',
            deleted: 59_997,
            alreadyGone: 0,
            kept: 0,
            refused: 3,
          },
          removalLeftByObject: [
            { objectApiName: 'Contact', count: 3 },
            { objectApiName: 'Account', count: 0 },
          ],
        }),
      ),
    ).toEqual([{ objectApiName: 'Contact', count: 3 }]);
  });

  it('counts nothing to take once its removals took all, or its journal is gone', () => {
    expect(
      forgeRunCountsLeft(
        inTheJournal({
          undo: {
            removedAt: '2026-10-14T11:00:00.000Z',
            deleted: 60_000,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        }),
      ),
    ).toEqual([]);
    expect(forgeRunCountsLeft(inTheJournal({ journalGone: true }))).toEqual([]);
  });

  it('counts every record a run created whatever its removals took, for a removal of them all again', () => {
    const tookAll = {
      removedAt: '2026-10-14T11:00:00.000Z',
      deleted: 0,
      alreadyGone: 60_000,
      kept: 0,
      refused: 0,
    };
    // Its removal found them all gone: nothing is left to take...
    expect(forgeRunCountsLeft(inTheJournal({ undo: tookAll }))).toEqual([]);
    // ...and every one it created is counted, children first.
    expect(forgeRunCountsCreated(inTheJournal({ undo: tookAll }))).toEqual([
      { objectApiName: 'Contact', count: 50_000 },
      { objectApiName: 'Account', count: 10_000 },
    ]);
    const removedOnce = { ...accountsThenContacts(), undo: mark(0), removalLeft: [] };
    expect(forgeRunCountsCreated(removedOnce)).toEqual([
      { objectApiName: 'Contact', count: 3 },
      { objectApiName: 'Account', count: 2 },
    ]);
    // The journal that held its ids is gone: none can be counted.
    expect(forgeRunCountsCreated(inTheJournal({ journalGone: true }))).toEqual([]);
  });

  it('counts the records an entry holds the ids of as their ids say', () => {
    expect(forgeRunCountsLeft(accountsThenContacts())).toEqual([
      { objectApiName: 'Contact', count: 3 },
      { objectApiName: 'Account', count: 2 },
    ]);
    expect(forgeRunCreatedSome(accountsThenContacts())).toBe(true);
    expect(forgeRunLinkedKeptCount(accountsThenContacts())).toBe(0);
  });

  it('says it created records, and the records it linked to, from its counts', () => {
    expect(forgeRunCreatedSome(inTheJournal())).toBe(true);
    expect(forgeRunCreatedSome(inTheJournal({ createdCount: 0 }))).toBe(false);
    expect(forgeRunLinkedKeptCount(inTheJournal())).toBe(2);
  });

  // A person account's contact, an email's task: linked, never written, and
  // deleted with the record the run created. Counted as kept, a removal's
  // confirmation said they stayed in the org.
  it('leaves out of what it keeps, counted, the records that go with one the run created', () => {
    expect(forgeRunLinkedKeptCount(inTheJournal({ withTheirRecordCount: 2 }))).toBe(0);
    expect(forgeRunLinkedKeptCount(inTheJournal({ withTheirRecordCount: 1 }))).toBe(1);
    expect(forgeRemovalPlanOf(inTheJournal({ withTheirRecordCount: 1 }))?.linked).toBe(1);
  });

  it('leaves out of what it keeps, counted, the rows linked to a record the run created', () => {
    expect(forgeRunLinkedKeptCount(inTheJournal({ linkedToCreatedCount: 2 }))).toBe(0);
    expect(forgeRunLinkedKeptCount(inTheJournal({ linkedToCreatedCount: 1 }))).toBe(1);
    expect(
      forgeRunLinkedKeptCount(inTheJournal({ linkedToCreatedCount: 1, withTheirRecordCount: 1 })),
    ).toBe(0);
    expect(forgeRemovalPlanOf(inTheJournal({ linkedToCreatedCount: 1 }))?.linked).toBe(1);
  });

  it('keeps a plan that names its journal and holds no id, counted as the entry counts it', () => {
    const plan = forgeRemovalPlanOf(inTheJournal());
    expect(plan).toMatchObject({
      forgeId: 'forge-big',
      objects: [],
      linked: 2,
      inJournal: {
        journalId: 'forge-run-1',
        part: 0,
        left: [
          { objectApiName: 'Contact', count: 50_000 },
          { objectApiName: 'Account', count: 10_000 },
        ],
      },
    });
    expect(plan && forgeRemovalPlanCountsLeft(plan)).toEqual(plan?.inJournal?.left);
    expect(plan && forgeRemovalPlanCountsLeft({ ...plan, journalGone: true })).toEqual([]);
    // No journal named, or nothing left to take: no plan.
    expect(forgeRemovalPlanOf(inTheJournal({ journalId: undefined }))).toBeUndefined();
    expect(forgeRemovalPlanOf(inTheJournal({ journalGone: true }))).toBeUndefined();
  });
});

describe('forgeRunRowsUnanswered', () => {
  const lost = [
    { objectApiName: 'Account', sourceIds: [src('001', 1)] },
    { objectApiName: 'Contact', sourceIds: [src('003', 1), src('003', 2)] },
  ];

  it('counts the rows a run got no answer for, over its objects', () => {
    expect(forgeRunRowsUnanswered({ mayHaveBeenWritten: lost })).toBe(3);
  });

  it('counts none of a run every row of which was answered, or settled since', () => {
    expect(forgeRunRowsUnanswered({})).toBe(0);
    expect(forgeRunRowsUnanswered({ mayHaveBeenWritten: [] })).toBe(0);
  });

  it('counts none once a removal went through the run: it looked for them', () => {
    expect(
      forgeRunRowsUnanswered({
        mayHaveBeenWritten: lost,
        undo: {
          removedAt: '2026-10-01T10:00:00.000Z',
          deleted: 1,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
      }),
    ).toBe(0);
  });
});

describe('sweepLookedEverywhere', () => {
  const mark = { sweptAt: '2026-10-01T10:00:00.000Z', deleted: 0, keptChanged: 0, refused: 0 };

  it('holds of a sweep that reached its end, whatever it kept or was refused', () => {
    expect(sweepLookedEverywhere(mark)).toBe(true);
    expect(sweepLookedEverywhere({ ...mark, keptChanged: 2, refused: 1 })).toBe(true);
  });

  it('does not hold of no sweep, of one stopped, nor of one an object could not be read for', () => {
    expect(sweepLookedEverywhere(undefined)).toBe(false);
    expect(sweepLookedEverywhere({ ...mark, stopped: true })).toBe(false);
    expect(sweepLookedEverywhere({ ...mark, notRead: 1 })).toBe(false);
  });
});
