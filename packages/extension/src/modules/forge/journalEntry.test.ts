import { describe, expect, it, vi } from 'vitest';
import {
  forgeRunCountsLeft,
  forgeRunCreatedRecords,
  forgeRunHasLeft,
  forgeRunLinkedKeptCount,
  type ForgeExecutionResult,
  type ForgeGraph,
  type ForgeRemovalPlan,
} from '@sandforge/shared';
import {
  HISTORY_IDS_BOUND,
  type ForgeRunJournal,
  type ForgeRunJournalIds,
  type ForgeRunJournalRead,
} from './ForgeRunJournal.js';
import { journalRefusedNote, ForgeJournalRefusedError } from './forgeAborted.js';
import {
  entryWithRowsFound,
  heardInEntry,
  interruptedRunOf,
  planWithRowsFound,
  toldItsEndAgain,
} from './journalEntry.js';
import { whatTheLineLeft } from './runRetried.js';

const GRAPH = { nodes: [], edges: [] } as unknown as ForgeGraph;
const ACCOUNT = { source: '001000000000001AAA', target: '001000000000901AAA' };
const caseOf = (n: number): string => `500T${String(n).padStart(11, '0')}AAA`;

/** The journal of a run a closed window stopped: one account written, and `alike` cases a job wrote under no row. */
function journalRead(alike: number): ForgeRunJournalRead {
  return {
    journalId: 'forge-run',
    targetOrgId: 'tgt',
    startedAt: '2026-12-27T08:00:00.000Z',
    partStartedAt: '2026-12-27T08:00:00.000Z',
    parts: 1,
    created: [{ objectApiName: 'Account', ids: [ACCOUNT.target] }],
    remap: {
      table: { [ACCOUNT.source]: ACCOUNT.target },
      createdByObject: [{ objectApiName: 'Account', sourceIds: [ACCOUNT.source] }],
      linked: [],
    },
    ...(alike > 0
      ? {
          unattributed: [
            { objectApiName: 'Case', ids: Array.from({ length: alike }, (_, n) => caseOf(n)) },
          ],
        }
      : {}),
  };
}

describe('the rows a run a closed window stopped was still to write', () => {
  const deals = Array.from(
    { length: HISTORY_IDS_BOUND + 1 },
    (_, n) => `006S${String(n).padStart(11, '0')}AAA`,
  );

  it('are on its entry, for a retry of it to look for them', () => {
    const rowsLeft = [{ objectApiName: 'Opportunity', sourceIds: deals.slice(0, 2) }];
    const entry = interruptedRunOf({ ...journalRead(0), rowsLeft }, GRAPH);

    expect(entry.rowsLeft).toEqual(rowsLeft);
    expect(whatTheLineLeft([entry]).rowsLeft).toEqual(rowsLeft);
    expect(interruptedRunOf(journalRead(0), GRAPH)).not.toHaveProperty('rowsLeft');
  });

  it('are named up to the bound of the history, and left to the journal with the ids of what it wrote', () => {
    const rowsLeft = [{ objectApiName: 'Opportunity', sourceIds: deals }];

    const [kept] = interruptedRunOf({ ...journalRead(0), rowsLeft }, GRAPH).rowsLeft ?? [];
    expect(kept?.sourceIds).toHaveLength(HISTORY_IDS_BOUND);
    expect(kept?.more).toBe(1);
    const past = interruptedRunOf({ ...journalRead(HISTORY_IDS_BOUND + 1), rowsLeft }, GRAPH);
    expect(past.remapInJournal).toBe(true);
    expect(past).not.toHaveProperty('rowsLeft');
  });
});

describe('toldItsEndAgain', () => {
  const kept = (entry: Partial<ForgeExecutionResult>): ForgeExecutionResult[] => [
    {
      forgeId: 'forge-1',
      status: 'partial',
      graph: GRAPH,
      duration: 0,
      timestamp: '2026-12-27T08:00:00.000Z',
      idRemapCount: 0,
      idRemapTable: {},
      journalId: 'forge-run',
      journalPart: 0,
      ...entry,
    },
  ];
  const refused = journalRefusedNote(new ForgeJournalRefusedError('ENOSPC: no space left'));

  it.each([
    ['its journal stopped it', { errors: [refused] }, 'failure'],
    ['it failed', { status: 'failure' as const }, 'failure'],
    ['a cancel stopped it', { cancelled: true as const }, 'cancelled'],
    ['a closed window stopped it', { interrupted: true as const }, 'interrupted'],
    ['it ended, some of its rows refused', {}, 'success'],
  ])('tells the journal the end the history says of the part: %s', async (_how, entry, end) => {
    const stop = vi.fn().mockResolvedValue(undefined);
    expect(await toldItsEndAgain({ stop }, kept(entry), journalRead(0))).toBe(true);
    expect(stop.mock.calls).toEqual([['forge-run', end, 'forge-1']]);
  });

  it('tells it nothing of another part of the journal, or another run', async () => {
    const stop = vi.fn();
    const later = { ...journalRead(0), parts: 2 };
    expect(await toldItsEndAgain({ stop }, kept({}), later)).toBe(false);
    expect(await toldItsEndAgain({ stop }, kept({ journalId: 'other' }), journalRead(0))).toBe(
      false,
    );
    expect(await toldItsEndAgain({ stop }, [], journalRead(0))).toBe(false);
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('interruptedRunOf', () => {
  it('keeps the records a job wrote that no row was matched to, and says nothing of none', () => {
    const entry = interruptedRunOf(journalRead(2), GRAPH);

    expect(entry.unattributed).toEqual([{ objectApiName: 'Case', ids: [caseOf(0), caseOf(1)] }]);
    expect(entry).toMatchObject({ createdCount: 1, interrupted: true });
    expect(forgeRunCountsLeft(entry)).toEqual([
      { objectApiName: 'Case', count: 2 },
      { objectApiName: 'Account', count: 1 },
    ]);
    expect(interruptedRunOf(journalRead(0), GRAPH)).not.toHaveProperty('unattributed');
  });

  it('counts, by object, the rows of the calls no answer came for, and says nothing of none', () => {
    const [first, second, other] = [caseOf(1), caseOf(2), '003SRC000000001AAA'];
    const entry = interruptedRunOf(journalRead(0), GRAPH, undefined, [
      { objectApiName: 'Case', sourceIds: [first] },
      { objectApiName: 'Contact', sourceIds: [other] },
      { objectApiName: 'Case', sourceIds: [second] },
    ]);

    expect(entry.mayHaveBeenWritten).toEqual([
      { objectApiName: 'Case', sourceIds: [first, second] },
      { objectApiName: 'Contact', sourceIds: [other] },
    ]);
    expect(interruptedRunOf(journalRead(0), GRAPH, undefined, [])).not.toHaveProperty(
      'mayHaveBeenWritten',
    );
  });

  it('names the run it retried, which the removal of either reads the other by', () => {
    const entry = interruptedRunOf({ ...journalRead(0), retryOf: 'forge-before' }, GRAPH);

    expect(entry).toMatchObject({ retryOf: 'forge-before', interrupted: true });
    expect(entry).not.toHaveProperty('resumed');
    // A part that took the retry up goes back to it, not past it.
    const end = { status: 'cancelled' as const, forgeId: 'forge-run' };
    expect(
      interruptedRunOf(
        { ...journalRead(0), retryOf: 'forge-before', parts: 2, endBefore: end },
        GRAPH,
      ),
    ).toMatchObject({ retryOf: 'forge-run', resumed: true });
  });

  it('has the tasks the platform wrote with its emails deleted by its removal, and counts them as linked', () => {
    const [task, person] = ['00TSRC000000001AAA', '003SRC000000001AAA'];
    const [copy, theirs] = ['00TTGT000000001AAA', '003TGT000000001AAA'];
    const withTasks = (alike: number): ForgeRunJournalRead => {
      const read = journalRead(alike);
      const { table, createdByObject } = read.remap;
      return {
        ...read,
        remap: {
          table: { ...table, [task]: copy, [person]: theirs },
          createdByObject: [...createdByObject, { objectApiName: 'Task', sourceIds: [task] }],
          linked: [person],
          withTheirRecord: [task, person],
        },
      };
    };
    const entry = interruptedRunOf(withTasks(0), GRAPH);

    expect(entry).toMatchObject({ createdCount: 1, linkedExistingCount: 2 });
    expect(forgeRunCreatedRecords(entry)).toEqual([
      { objectApiName: 'Task', ids: [copy] },
      { objectApiName: 'Account', ids: [ACCOUNT.target] },
    ]);
    expect(forgeRunLinkedKeptCount(entry)).toBe(0);
    // And of one whose ids stay in the journal.
    const many = interruptedRunOf(withTasks(HISTORY_IDS_BOUND), GRAPH);
    expect(many).toMatchObject({ remapInJournal: true, createdCount: 1, linkedExistingCount: 2 });
    expect(forgeRunCountsLeft(many)).toContainEqual({ objectApiName: 'Task', count: 1 });
    expect(forgeRunLinkedKeptCount(many)).toBe(0);
  });

  it('counts them, and leaves the ids to the journal, once they are more than the history keeps', () => {
    const entry = interruptedRunOf(journalRead(HISTORY_IDS_BOUND), GRAPH);

    expect(entry).toMatchObject({
      remapInJournal: true,
      idRemapTable: {},
      unattributedCount: [{ objectApiName: 'Case', count: HISTORY_IDS_BOUND }],
    });
    expect(entry).not.toHaveProperty('unattributed');
    expect(forgeRunCountsLeft(entry)).toEqual([
      { objectApiName: 'Case', count: HISTORY_IDS_BOUND },
      { objectApiName: 'Account', count: 1 },
    ]);
  });
});

describe('interruptedRunOf, of a run that filled relations of contacts the target held', () => {
  const relationsFilled = [{ id: '07k000000000001AAA', fields: ['Roles'] }];

  it('names them for its removal, though the run created no record', () => {
    const read = {
      ...journalRead(0),
      created: [],
      remap: { table: {}, createdByObject: [], linked: [] },
      relationsFilled,
      relationsFilledAt: '2026-10-14T08:02:00.000Z',
    };

    const entry = interruptedRunOf(read, GRAPH);

    expect(entry.directRelations).toEqual({
      records: 1,
      given: 0,
      filled: {
        records: 1,
        relations: relationsFilled,
        // Killed since, no other date of it says when it stopped writing.
        sentAt: '2026-10-14T08:02:00.000Z',
      },
    });
    expect(forgeRunHasLeft(entry)).toBe(true);
    expect(interruptedRunOf(journalRead(0), GRAPH)).not.toHaveProperty('directRelations');
  });

  it('counts them, and leaves their ids to the journal, once its records are left there', () => {
    const entry = interruptedRunOf({ ...journalRead(HISTORY_IDS_BOUND), relationsFilled }, GRAPH);

    expect(entry.directRelations?.filled).toEqual({ records: 1, relations: [] });
  });

  it('says when it gave relations without a field the target refused, for its retry to give it', () => {
    const relationsGivenShort = {
      first: '2026-10-14T08:02:00.000Z',
      last: '2026-10-14T08:02:05.000Z',
      by: '005000000000001AAA',
    };

    const entry = interruptedRunOf({ ...journalRead(2), relationsGivenShort }, GRAPH);

    expect(entry.directRelations).toEqual({
      records: 0,
      given: 0,
      givenShort: relationsGivenShort,
    });
    expect(whatTheLineLeft([entry]).relationsGivenShort).toEqual([relationsGivenShort]);
  });
});

describe('a run’s entry once its lost calls were looked for', () => {
  const entry = {
    ...interruptedRunOf(journalRead(0), GRAPH),
    idRemapByObject: [{ objectApiName: 'Account', created: 1, linked: 0 }],
  } as ForgeExecutionResult;
  const ids: ForgeRunJournalIds = {
    table: { [ACCOUNT.source]: ACCOUNT.target, '500000000000001AAA': caseOf(9) },
    createdByObject: [
      { objectApiName: 'Account', sourceIds: [ACCOUNT.source] },
      { objectApiName: 'Case', sourceIds: ['500000000000001AAA'] },
    ],
    existing: [],
    unattributed: [{ objectApiName: 'Case', ids: [caseOf(0)] }],
  };
  const journalOf = (idsOf: () => Promise<ForgeRunJournalIds | undefined>) =>
    ({ idsOf: vi.fn(idsOf) }) as unknown as ForgeRunJournal;
  const rows = {
    found: [{ objectApiName: 'Case', rows: 1 }],
    newlyUnattributed: [{ objectApiName: 'Case', rows: 1 }],
  };

  it('holds the ids its journal took in, those of no row with them', async () => {
    const updated = await entryWithRowsFound(
      entry,
      journalOf(async () => ids),
      rows,
    );

    expect(updated).toMatchObject({
      createdCount: 2,
      idRemapCount: 2,
      unattributed: [{ objectApiName: 'Case', ids: [caseOf(0)] }],
    });
    expect(forgeRunCountsLeft(updated)).toEqual([
      { objectApiName: 'Case', count: 2 },
      { objectApiName: 'Account', count: 1 },
    ]);
  });

  it('keeps the ids it alone names, which the disk refused its journal', async () => {
    const refused = { source: '001000000000007AAA', target: '001000000000907AAA' };
    const updated = await entryWithRowsFound(
      {
        ...entry,
        idRemapTable: { ...entry.idRemapTable, [refused.source]: refused.target },
        idRemapCreated: [{ objectApiName: 'Account', sourceIds: [ACCOUNT.source, refused.source] }],
        unattributed: [{ objectApiName: 'Case', ids: [caseOf(0), caseOf(5), caseOf(9)] }],
      },
      journalOf(async () => ids),
      rows,
    );

    expect(updated).toMatchObject({
      createdCount: 3,
      idRemapCount: 3,
      idRemapTable: { ...ids.table, [refused.source]: refused.target },
      idRemapCreated: [
        { objectApiName: 'Account', sourceIds: [ACCOUNT.source, refused.source] },
        { objectApiName: 'Case', sourceIds: ['500000000000001AAA'] },
      ],
      // The last is the case a row was matched to since.
      unattributed: [{ objectApiName: 'Case', ids: [caseOf(0), caseOf(5)] }],
    });
  });

  it('says what it names of the calls the journal names no answer of, and nothing without ids', () => {
    expect(heardInEntry(undefined)).toBeUndefined();
    expect(heardInEntry({ ...entry, idRemapTable: undefined })).toBeUndefined();
    const heard = heardInEntry({
      ...entry,
      idRemapTable: { s1: 't1', s2: 't2', s3: 't3' },
      idRemapCreated: [{ objectApiName: 'Case', sourceIds: ['s1'] }],
      idRemapExisting: ['s2'],
      mayHaveBeenWritten: [{ objectApiName: 'Case', sourceIds: ['s4'] }],
    });
    expect([...(heard?.records ?? [])].map(([id, { kind }]) => [id, kind])).toEqual([
      ['s1', 'created'],
      ['s2', 'existing'],
      ['s3', 'updated'],
    ]);
    expect([...(heard?.lost ?? [])]).toEqual(['s4']);
  });

  it('is raised by them when its ids stay in the journal, and the plan kept of it as well', async () => {
    const past = { ...entry, remapInJournal: true as const };
    const updated = await entryWithRowsFound(
      past,
      journalOf(async () => undefined),
      rows,
    );
    expect(updated).toMatchObject({
      createdCount: 2,
      unattributedCount: [{ objectApiName: 'Case', count: 1 }],
    });
    expect(forgeRunCountsLeft(updated)).toEqual([
      { objectApiName: 'Case', count: 2 },
      { objectApiName: 'Account', count: 1 },
    ]);

    const left = [{ objectApiName: 'Account', count: 1 }];
    const plan = {
      forgeId: 'f',
      objects: [],
      inJournal: { journalId: 'j', part: 0, left },
    } as unknown as ForgeRemovalPlan;
    expect(planWithRowsFound(plan, rows).inJournal?.left).toEqual([
      { objectApiName: 'Case', count: 2 },
      { objectApiName: 'Account', count: 1 },
    ]);
  });

  it('is the entry as it is when its journal is gone or cannot be read, and a plan that holds its ids as well', async () => {
    expect(await entryWithRowsFound(entry, undefined, rows)).toBe(entry);
    const unread = journalOf(async () => {
      throw new Error('EACCES');
    });
    expect(await entryWithRowsFound(entry, unread, rows)).toBe(entry);
    const plan = { forgeId: 'f', objects: [] } as unknown as ForgeRemovalPlan;
    expect(planWithRowsFound(plan, rows)).toBe(plan);
  });
});
