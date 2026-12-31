/**
 * The history entry of a run, made from its journal once a closed window
 * stopped it, and brought up to date once what its lost calls wrote was
 * looked for in the target. The panel keeps what is made here; nothing is
 * read or kept by this module but the journal it is handed.
 */

import {
  saysRunFileStop,
  type ForgeExecutionResult,
  type ForgeGraph,
  type ForgeRemovalLeftCount,
  type ForgeRemovalPlan,
} from '@sandforge/shared';
import {
  heardAnswersOf,
  type HeardAnswers,
  type InFlightObjectRows,
  type InFlightReconciliation,
} from './ForgeInFlight.js';
import {
  HISTORY_IDS_BOUND,
  type ForgeRunJournal,
  type ForgeRunJournalIds,
  type ForgeRunJournalRead,
  type ForgeRunPartEnd,
} from './ForgeRunJournal.js';
import { createdTogether, unattributedTogether } from './idsTogether.js';
import { writtenByThePlatformOf } from './runResult.js';
import { directRelationsKept } from './stages/DirectRelations.js';
import { rowsLeftKept } from './stages/RowsDue.js';

/** What a search of the target for a run's lost calls put in its journal as the run's. */
type RowsFound = Pick<InFlightReconciliation, 'found' | 'newlyUnattributed'>;

/**
 * Of the rows the last part of a journal linked to a record, those linked to
 * one the run created itself, in that part or an earlier one (`everyPart`,
 * the journal read whole) — refused as a copy of a record the run had just
 * written, or of one a job of it wrote under no row — and not written with
 * their record: what an entry counts so, as a run that ended counts them
 * (`linkedToCreatedCount`, `ForgeRunStore.linkedToCreatedCount`), its results
 * saying them apart from the records the target held. Counted on the last
 * part's creations alone, a part that took the run up said a row linked to
 * the first part's account was a record the target held before the run.
 */
function linkedToCreatedOf(
  read: ForgeRunJournalRead,
  everyPart: ForgeRunJournalRead = read,
): number {
  const own = new Set(
    [...everyPart.created, ...(everyPart.unattributed ?? [])].flatMap(({ ids }) =>
      ids.map((id) => id.slice(0, 15)),
    ),
  );
  const withTheirRecord = new Set(read.remap.withTheirRecord ?? []);
  return read.remap.linked.filter((sourceId) => {
    const target = read.remap.table[sourceId];
    return !withTheirRecord.has(sourceId) && target !== undefined && own.has(target.slice(0, 15));
  }).length;
}

/**
 * The history entry of the last part of a run a closed window stopped, from
 * its journal: what that part created and linked to, interrupted, set up as
 * the journal says — the part it resumed, when it resumed one, named. Of a
 * run of several parts, `everyPart` is its journal read whole. `unanswered`
 * is the rows of the calls that part had out (`rowsUnansweredAt`): left
 * unsaid, a clone of the same records asked nothing about them, and made a
 * second copy of those the target had taken.
 */
export function interruptedRunOf(
  read: ForgeRunJournalRead,
  graph: ForgeGraph,
  everyPart?: ForgeRunJournalRead,
  unanswered: NonNullable<ForgeExecutionResult['mayHaveBeenWritten']> = [],
): ForgeExecutionResult {
  const createdIds = read.remap.createdByObject.flatMap(({ sourceIds }) => sourceIds);
  const mapped = Object.keys(read.remap.table).length;
  const lost = new Map<string, string[]>();
  for (const { objectApiName, sourceIds } of unanswered) {
    lost.set(objectApiName, [...(lost.get(objectApiName) ?? []), ...sourceIds]);
  }
  // What its jobs wrote that no row was matched to: the run's, to remove with the rest.
  const ofNoRow = (read.unattributed ?? []).map(({ objectApiName, ids }) => ({
    objectApiName,
    count: ids.length,
  }));
  const linkedToCreated = linkedToCreatedOf(read, everyPart);
  // What the platform wrote with a record the part created goes with it, as
  // the command line's summary of the journal says it: left out, an entry
  // past the bound said the person accounts' contacts it linked to stayed.
  const withTheirRecord = read.remap.withTheirRecord ?? [];
  // An email's task is of those the run deletes, and counted linked all the
  // same, as a run that ended counts it.
  const markedWith = new Set(withTheirRecord);
  const linkedThough = createdIds.filter((sourceId) => markedWith.has(sourceId)).length;
  // Past the bound, the entry counts what the part created and its journal
  // keeps the ids, as for a run that ended.
  const ids =
    mapped + ofNoRow.reduce((sum, { count }) => sum + count, 0) > HISTORY_IDS_BOUND
      ? {
          idRemapTable: {},
          idRemapExisting: [],
          idRemapCreated: [],
          idRemapByObject: read.remap.createdByObject.map(({ objectApiName, sourceIds }) => ({
            objectApiName,
            created: sourceIds.length,
            linked: 0,
          })),
          remapInJournal: true as const,
          ...(ofNoRow.length > 0 ? { unattributedCount: ofNoRow } : {}),
          ...(withTheirRecord.length > 0 ? { withTheirRecordCount: withTheirRecord.length } : {}),
        }
      : {
          idRemapTable: read.remap.table,
          idRemapExisting: read.remap.linked,
          idRemapCreated: read.remap.createdByObject,
          ...(read.unattributed ? { unattributed: read.unattributed } : {}),
          ...rowsLeftKept(read.rowsLeft, HISTORY_IDS_BOUND),
          ...(withTheirRecord.length > 0 ? { idRemapWithTheirRecord: withTheirRecord } : {}),
        };
  // The relations of contacts the target held whose empty fields the part
  // filled, for its removal to empty again. How many it linked in all, its
  // journal does not say.
  const filled = read.relationsFilled ?? [];
  const givenShort = read.relationsGivenShort;
  const directRelations =
    filled.length > 0 || givenShort
      ? directRelationsKept({
          directRelations: {
            records: filled.length,
            given: 0,
            ...(filled.length > 0
              ? {
                  filled: {
                    records: filled.length,
                    relations: filled,
                    ...(read.relationsFilledAt !== undefined
                      ? { sentAt: read.relationsFilledAt }
                      : {}),
                  },
                }
              : {}),
            // And when those a field was refused of took the others: a retry
            // gives them that field, as the part that wrote them last would.
            ...(givenShort ? { givenShort } : {}),
          },
          ...('remapInJournal' in ids ? { remapInJournal: true as const } : {}),
        })
      : {};
  return {
    forgeId: read.parts > 1 ? `${read.journalId}-${read.parts - 1}` : read.journalId,
    status: 'partial',
    interrupted: true,
    graph,
    duration: 0,
    timestamp: read.partStartedAt,
    idRemapCount: mapped,
    ...ids,
    createdCount: createdIds.length - linkedThough,
    linkedExistingCount: read.remap.linked.length + linkedThough,
    // Said apart from the records the target held, on any entry: see `linkedToCreatedOf`.
    ...(linkedToCreated > 0 ? { linkedToCreatedCount: linkedToCreated } : {}),
    // And what the platform wrote with the part's records, as its journal
    // counted them: Results said them with the records the target held,
    // where the entry of a run that ended has a card of its own for them.
    ...writtenByThePlatformOf(read),
    ...directRelations,
    ...(lost.size > 0
      ? {
          mayHaveBeenWritten: [...lost].map(([objectApiName, sourceIds]) => ({
            objectApiName,
            sourceIds,
          })),
        }
      : {}),
    journalId: read.journalId,
    journalPart: Math.max(0, read.parts - 1),
    ...(read.endBefore
      ? { retryOf: read.endBefore.forgeId, resumed: true as const }
      : read.retryOf !== undefined
        ? { retryOf: read.retryOf }
        : {}),
    // What the journal names beside its records: the user the run wrote as,
    // and the checkpoint it took first, which its resume and its rewind go by.
    ...(read.runUserId ? { runUserId: read.runUserId } : {}),
    ...(read.checkpoint ? { checkpoint: read.checkpoint } : {}),
  };
}

/**
 * What a run's history entry names of the records it wrote, for the calls its
 * journal names no answer of: the disk full as a call was answered, the entry
 * alone names what that call wrote. Nothing of a run without an entry.
 */
export function heardInEntry(entry: ForgeExecutionResult | undefined): HeardAnswers | undefined {
  if (!entry?.idRemapTable) return undefined;
  return heardAnswersOf({
    table: entry.idRemapTable,
    created: entry.idRemapCreated ?? [],
    existing: entry.idRemapExisting ?? [],
    mayHaveBeenWritten: entry.mayHaveBeenWritten,
    unattributed: entry.unattributed,
  });
}

/**
 * The ids of what a run wrote: those its journal names, `ids`, and those its
 * `entry` alone does, which its disk refused. Read again from the journal
 * alone, an entry lost them as another record of the run was found.
 */
export function idsOfBoth(
  entry: ForgeExecutionResult,
  ids: ForgeRunJournalIds,
): Required<Pick<ForgeExecutionResult, 'idRemapTable' | 'idRemapExisting' | 'idRemapCreated'>> &
  Pick<ForgeExecutionResult, 'unattributed'> {
  const unnamed = (sourceId: string): boolean => ids.table[sourceId] === undefined;
  const table = { ...entry.idRemapTable, ...ids.table };
  const unattributed = unattributedTogether(
    ids.unattributed ?? [],
    entry.unattributed ?? [],
    table,
  );
  return {
    idRemapTable: table,
    idRemapExisting: [...ids.existing, ...(entry.idRemapExisting ?? []).filter(unnamed)],
    idRemapCreated: createdTogether(ids.createdByObject, entry.idRemapCreated ?? [], unnamed),
    ...(unattributed.length > 0 ? { unattributed } : {}),
  };
}

/** A run's counts per object, the rows found in the target of its calls under way added as created. */
function withFoundCounted(
  byObject: ForgeExecutionResult['idRemapByObject'],
  found: readonly InFlightObjectRows[],
): ForgeExecutionResult['idRemapByObject'] {
  if (!byObject) return undefined;
  const counts = byObject.map((entry) => ({ ...entry }));
  for (const { objectApiName, rows } of found) {
    const known = counts.find((entry) => entry.objectApiName === objectApiName);
    if (known) known.created += rows;
    else counts.push({ objectApiName, created: rows, linked: 0 });
  }
  return counts;
}

/** What is counted of each object, `rows` added to it: an object not counted yet goes first, written last. */
function withRowsCounted(
  counted: readonly ForgeRemovalLeftCount[] | undefined,
  rows: readonly InFlightObjectRows[],
): ForgeRemovalLeftCount[] {
  const counts = (counted ?? []).map((entry) => ({ ...entry }));
  for (const { objectApiName, rows: more } of rows) {
    const known = counts.find((entry) => entry.objectApiName === objectApiName);
    if (known) known.count += more;
    else counts.unshift({ objectApiName, count: more });
  }
  return counts;
}

/**
 * A run's history entry once its journal took in what a search of the target
 * found of the calls it had under way, the records a job of them wrote that
 * no row was matched to with them: its ids read again from the journal, or,
 * for a run whose ids stay there, its counts raised. `entry` itself when the
 * journal is gone or cannot be read.
 */
export async function entryWithRowsFound(
  entry: ForgeExecutionResult,
  journal: ForgeRunJournal | undefined,
  { found, newlyUnattributed }: RowsFound,
): Promise<ForgeExecutionResult> {
  const { journalId, journalPart } = entry;
  if (!journal || !journalId || journalPart === undefined) return entry;
  const byObject = withFoundCounted(entry.idRemapByObject, found);
  if (entry.remapInJournal) {
    const added = found.reduce((sum, { rows }) => sum + rows, 0);
    return {
      ...entry,
      idRemapCount: entry.idRemapCount + added,
      createdCount: (entry.createdCount ?? 0) + added,
      ...(byObject ? { idRemapByObject: byObject } : {}),
      ...(newlyUnattributed
        ? { unattributedCount: withRowsCounted(entry.unattributedCount, newlyUnattributed) }
        : {}),
    };
  }
  const read = await journal.idsOf(journalId, journalPart).catch(() => undefined);
  if (!read) return entry;
  const ids = idsOfBoth(entry, read);
  return {
    ...entry,
    ...ids,
    idRemapCount: Object.keys(ids.idRemapTable).length,
    createdCount: ids.idRemapCreated.reduce((sum, { sourceIds }) => sum + sourceIds.length, 0),
    ...(byObject ? { idRemapByObject: byObject } : {}),
  };
}

/**
 * The plan kept of a run the history dropped, once its journal took in the
 * same: what it counts left raised by it, its records read from the journal.
 * `kept` itself for a plan that holds its ids.
 */
export function planWithRowsFound(
  kept: ForgeRemovalPlan,
  { found, newlyUnattributed }: RowsFound,
): ForgeRemovalPlan {
  const { inJournal } = kept;
  if (!inJournal) return kept;
  const left = withRowsCounted(inJournal.left, [...found, ...(newlyUnattributed ?? [])]);
  return { ...kept, inJournal: { ...inJournal, left } };
}

/**
 * The history's entry of the last part of a journal that says no end of it,
 * and the end the entry says, or undefined when the history holds none. A
 * disk that takes no more of a run's journal takes no end of it either: read
 * as a run a closed window stopped, the run was listed a second time,
 * interrupted, and once more at each listing while the disk stayed full.
 */
function entryOfLastPart(
  history: readonly ForgeExecutionResult[],
  read: Pick<ForgeRunJournalRead, 'journalId' | 'parts'>,
): { forgeId: string; end: ForgeRunPartEnd } | undefined {
  const part = Math.max(0, read.parts - 1);
  const entry = history.find(
    ({ journalId, journalPart }) => journalId === read.journalId && (journalPart ?? 0) === part,
  );
  if (!entry) return undefined;
  const itsJournalStoppedIt = (entry.errors ?? []).some(({ samples }) =>
    samples.some(({ messages }) => messages.some(saysRunFileStop)),
  );
  return {
    forgeId: entry.forgeId,
    end: entry.interrupted
      ? 'interrupted'
      : entry.cancelled
        ? 'cancelled'
        : entry.status === 'failure' || itsJournalStoppedIt
          ? 'failure'
          : 'success',
  };
}

/**
 * Tell a journal the end the history says of its last part, when the history
 * holds that part. A disk that has room again takes it then.
 *
 * @returns Whether the history held it: such a run is not listed once more.
 */
export async function toldItsEndAgain(
  journal: Pick<ForgeRunJournal, 'stop'>,
  history: readonly ForgeExecutionResult[],
  read: Pick<ForgeRunJournalRead, 'journalId' | 'parts'>,
): Promise<boolean> {
  const listed = entryOfLastPart(history, read);
  if (listed) await journal.stop(read.journalId, listed.end, listed.forgeId);
  return listed !== undefined;
}
