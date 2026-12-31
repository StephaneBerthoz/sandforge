import type {
  ForgeExecutionResult,
  ForgeRelationsGivenBack,
  ForgeRemovalLeftCount,
  ForgeRemovalPlan,
  ForgeSweepMark,
  ForgeUndoMark,
} from '../types/forge.types.js';

/** A Salesforce record id: 15 or 18 letters and digits. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** An object API name, as a query can name it. */
const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The records of one object a Forge run created, by their ids in its target org. */
export interface ForgeRunObjectRecords {
  /** API name of the object. */
  objectApiName: string;
  /** Target record ids, the last one written first. */
  ids: string[];
}

/** A record by its first fifteen characters: the same record, whichever length its id was written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** The record id an entry's remap gives a source id, when it gives one. */
function targetsOf(
  entry: Pick<ForgeExecutionResult, 'idRemapTable'>,
): (sourceId: string) => string | undefined {
  const table = entry.idRemapTable ?? {};
  return (sourceId) => {
    const id = Object.prototype.hasOwnProperty.call(table, sourceId) ? table[sourceId] : undefined;
    return typeof id === 'string' && RECORD_ID.test(id) ? id : undefined;
  };
}

/**
 * A removal's plan with the records a Bulk API job of the run wrote that no
 * row was matched to, each with the rest of its object, after them; an
 * object only such records were written of goes first, with the last
 * written. Left out, a clone of the whole org removed from the command line
 * left them in the target, though its journal named them; and so did the
 * removal the panel offers of a run a closed window stopped during such a job.
 */
export function withUnattributed(
  plan: readonly ForgeRunObjectRecords[],
  unattributed: readonly ForgeRunObjectRecords[] | undefined,
): ForgeRunObjectRecords[] {
  const merged = plan.map((object) => ({ ...object, ids: [...object.ids] }));
  if (!unattributed || unattributed.length === 0) return merged;
  const planned = new Set(plan.flatMap(({ ids }) => ids.map(recordKey)));
  const first: ForgeRunObjectRecords[] = [];
  for (const { objectApiName, ids } of unattributed) {
    const more = ids.filter((id) => !planned.has(recordKey(id)));
    for (const id of more) planned.add(recordKey(id));
    if (more.length === 0) continue;
    const own = merged.find((object) => object.objectApiName === objectApiName);
    if (own) own.ids = own.ids.concat(more);
    else first.push({ objectApiName, ids: more });
  }
  return [...first, ...merged];
}

/** Of an entry's records no row was matched to, those that read as records of an object. */
function unattributedOf(
  entry: Pick<ForgeExecutionResult, 'unattributed'>,
): ForgeRunObjectRecords[] {
  const kept = Array.isArray(entry.unattributed) ? entry.unattributed : [];
  return kept.flatMap(({ objectApiName, ids }) =>
    OBJECT_NAME.test(objectApiName) && Array.isArray(ids)
      ? [{ objectApiName, ids: ids.filter((id) => typeof id === 'string' && RECORD_ID.test(id)) }]
      : [],
  );
}

/**
 * What removing a run's records takes from its target org: per object, the
 * ids of the records the run created, the objects in the order they are to be
 * removed — children before their parents, the reverse of the order the run
 * wrote them — and within an object the last record written first.
 *
 * Created means a row `idRemapCreated` names, less a row `idRemapExisting`
 * names too: the remap's latest word on it is that it was linked to a record,
 * or written over, and that record is not the run's. A record the run created
 * stays the run's when another of its rows is linked to it — the target
 * refused that row as a copy of the record the run had just written: run on
 * a whole org, ten such accounts were left out as records the target held,
 * and a removal said success with them still in the org. A row whose target
 * is not a record id, and an object whose name could not be queried, are
 * left out: the entry comes back from storage. The records a Bulk API job of
 * the run wrote that no row was matched to (`unattributed`) are the run's
 * too, and go with the rest of their object ({@link withUnattributed}).
 *
 * Shared by the panel that asks for a removal and the extension that runs it,
 * so the counts a confirmation names are the ones the removal sets out to
 * delete.
 *
 * @param entry - A run's history entry.
 * @returns Nothing for an entry recorded before runs kept what they created.
 */
export function forgeRunCreatedRecords(
  entry: Pick<
    ForgeExecutionResult,
    'idRemapTable' | 'idRemapExisting' | 'idRemapCreated' | 'unattributed'
  >,
): ForgeRunObjectRecords[] {
  const targetOf = targetsOf(entry);
  const linked = new Set(Array.isArray(entry.idRemapExisting) ? entry.idRemapExisting : []);

  const created = Array.isArray(entry.idRemapCreated) ? entry.idRemapCreated : [];
  const taken = new Set<string>();
  const objects: ForgeRunObjectRecords[] = [];
  for (const { objectApiName, sourceIds } of [...created].reverse()) {
    if (!OBJECT_NAME.test(objectApiName) || !Array.isArray(sourceIds)) continue;
    const ids: string[] = [];
    for (const sourceId of [...sourceIds].reverse()) {
      if (linked.has(sourceId)) continue;
      const target = targetOf(sourceId);
      if (!target) continue;
      const key = recordKey(target);
      if (taken.has(key)) continue;
      taken.add(key);
      ids.push(target);
    }
    if (ids.length > 0) objects.push({ objectApiName, ids });
  }
  return withUnattributed(objects, unattributedOf(entry));
}

/**
 * The records a run linked to that removing its records leaves where they are,
 * by source id: those `idRemapExisting` names, less those the platform wrote
 * with a record the run created (`idRemapWithTheirRecord`) — a person
 * account's contact, a contact's direct relation to its account, an
 * activity's relation to its who — which it deletes with that record, and
 * less those linked to a record the run created itself
 * (`forgeRunCreatedRecords`), which it deletes too.
 * Counted as kept, a removal's confirmation said they stayed in the org,
 * though they went with it: "13 record(s) the target already held … stay",
 * of which ten were the run's own accounts.
 *
 * @param entry - A run's history entry.
 */
export function forgeRunLinkedKept(
  entry: Pick<
    ForgeExecutionResult,
    | 'idRemapTable'
    | 'idRemapExisting'
    | 'idRemapCreated'
    | 'idRemapWithTheirRecord'
    | 'unattributed'
  >,
): string[] {
  const existing = Array.isArray(entry.idRemapExisting) ? entry.idRemapExisting : [];
  const withTheirRecord = new Set(
    Array.isArray(entry.idRemapWithTheirRecord) ? entry.idRemapWithTheirRecord : [],
  );
  const created = new Set(
    forgeRunCreatedRecords(entry).flatMap(({ ids }) => ids.map((id) => recordKey(id))),
  );
  const targetOf = targetsOf(entry);
  return existing.filter((sourceId) => {
    if (withTheirRecord.has(sourceId)) return false;
    const target = targetOf(sourceId);
    return target === undefined || !created.has(recordKey(target));
  });
}

/**
 * Whether the removals of a run's records — a Forge run's, a Frozen load's —
 * are through: the last one that marked it left none of them in the org.
 * One that kept some, changed since or held by records that stay, had some
 * refused, or was cancelled before it reached them all, leaves them for a
 * removal of what is left.
 *
 * @param mark - What the run keeps of its removals; undefined before one marked it.
 */
export function removalTookAll(mark: ForgeUndoMark | undefined): boolean {
  return (
    mark !== undefined &&
    mark.kept + mark.refused + (mark.notReached ?? 0) + (mark.notVisible ?? 0) === 0
  );
}

/**
 * How many relations of contacts the target held still hold what the run
 * filled of them, as its removals left them: what a removal gives back now,
 * whether or not a record of the run is left to delete.
 *
 * @param run - A run's history entry, or the plan kept of it.
 */
export function forgeRunRelationsLeft(
  run: Pick<ForgeExecutionResult, 'directRelations' | 'undo' | 'journalGone'> &
    Pick<ForgeRemovalPlan, 'relationsFilled'>,
): number {
  const filled = run.relationsFilled ?? run.directRelations?.filled;
  if (!filled || (run.journalGone && filled.relations.length < filled.records)) return 0;
  return run.undo?.relationsLeft ?? filled.records;
}

/** The relations a removal left with what the run filled: what the next one sets out to empty. */
export function relationsLeftOf(said: ForgeRelationsGivenBack): number {
  return said.keptChanged + said.refused + (said.notVisible ?? 0) + (said.notReached ?? 0);
}

/**
 * Whether a run of the history has something a removal takes back now:
 * records it created, or fields it filled of relations it did not make.
 */
export function forgeRunHasLeft(
  entry: ForgeRunCounted & Pick<ForgeExecutionResult, 'directRelations'>,
): boolean {
  return forgeRunCountsLeft(entry).length > 0 || forgeRunRelationsLeft(entry) > 0;
}

/** {@link forgeRunHasLeft}, of a run the history dropped, from the plan kept of it. */
export function forgeRemovalPlanHasLeft(plan: ForgeRemovalPlan): boolean {
  return forgeRemovalPlanCountsLeft(plan).length > 0 || forgeRunRelationsLeft(plan) > 0;
}

/**
 * What a removal of a run's records takes now: the records it created, as
 * {@link forgeRunCreatedRecords} reads them, that its removals have not taken
 * — in the same order — and nothing once one of them took all that was left.
 *
 * A removal that ended partial marked the run, and the next one was refused
 * as a removal done already: nothing in the product could take what it left,
 * and a person deleted it by hand. An entry kept before removals recorded
 * what they left names what the run created: the removal finds the rest gone.
 *
 * @param entry - A run's history entry.
 */
export function forgeRunRecordsLeft(
  entry: Pick<
    ForgeExecutionResult,
    'idRemapTable' | 'idRemapExisting' | 'idRemapCreated' | 'unattributed' | 'undo' | 'removalLeft'
  >,
): ForgeRunObjectRecords[] {
  if (removalTookAll(entry.undo)) return [];
  return stillLeft(forgeRunCreatedRecords(entry), entry.removalLeft);
}

/** Of what a run created, what its removals left (`removalLeft`); all of it before any took one. */
function stillLeft(
  created: ForgeRunObjectRecords[],
  removalLeft: unknown,
): ForgeRunObjectRecords[] {
  if (!Array.isArray(removalLeft)) return created;
  const left = new Set(
    removalLeft.filter((id): id is string => typeof id === 'string').map(recordKey),
  );
  return created.flatMap(({ objectApiName, ids }) => {
    const still = ids.filter((id) => left.has(recordKey(id)));
    return still.length > 0 ? [{ objectApiName, ids: still }] : [];
  });
}

/**
 * What removing a run's records needs, read from its history entry and kept
 * apart from it: the history keeps the last runs alone, and a run it dropped
 * could no longer be taken back from the panel. Ids, dates and counts only.
 *
 * @param entry - A run's history entry, with the org it wrote to.
 * @returns Nothing for a run that created no record, recorded before runs
 *   kept what they created, or with no org to remove from.
 */
export function forgeRemovalPlanOf(entry: ForgeExecutionResult): ForgeRemovalPlan | undefined {
  if (!entry.targetOrgId || !Array.isArray(entry.idRemapCreated)) return undefined;
  // A run whose ids are in its journal is kept by its journal and its counts.
  const inJournal =
    entry.remapInJournal && entry.journalId !== undefined && entry.journalPart !== undefined
      ? { journalId: entry.journalId, part: entry.journalPart, left: forgeRunCountsLeft(entry) }
      : undefined;
  const relationsLeft = forgeRunRelationsLeft(entry) > 0;
  if (entry.remapInJournal && (!inJournal || (inJournal.left.length === 0 && !relationsLeft))) {
    return undefined;
  }
  const objects = inJournal ? [] : forgeRunCreatedRecords(entry);
  if (!inJournal && objects.length === 0 && !relationsLeft) return undefined;
  const filled = entry.directRelations?.filled;
  const unreachable = (entry.mayHaveBeenWritten ?? []).reduce(
    (sum, { sourceIds }) => sum + sourceIds.length,
    0,
  );
  return {
    forgeId: entry.forgeId,
    targetOrgId: entry.targetOrgId,
    timestamp: entry.timestamp,
    duration: entry.duration,
    status: entry.status,
    ...(entry.cancelled ? { cancelled: true as const } : {}),
    ...(entry.writtenBetween ? { writtenBetween: { ...entry.writtenBetween } } : {}),
    ...(entry.changedAsItWrote ? { changedAsItWrote: [...entry.changedAsItWrote] } : {}),
    ...(entry.retryOf !== undefined ? { retryOf: entry.retryOf } : {}),
    ...(entry.resumed ? { resumed: true as const } : {}),
    objects,
    ...(inJournal ? { inJournal } : {}),
    linked: forgeRunLinkedKeptCount(entry),
    ...(filled ? { relationsFilled: { ...filled } } : {}),
    ...(unreachable > 0 ? { mayHaveBeenWritten: unreachable } : {}),
    ...(entry.undo ? { undo: { ...entry.undo } } : {}),
    ...(entry.removalStamps ? { removalStamps: { ...entry.removalStamps } } : {}),
    ...(entry.removalSpans ? { removalSpans: [...entry.removalSpans] } : {}),
    ...(Array.isArray(entry.removalLeft) ? { removalLeft: [...entry.removalLeft] } : {}),
    ...(entry.sweep ? { sweep: { ...entry.sweep } } : {}),
  };
}

/**
 * What a removal of a run takes now, from its kept plan: what
 * {@link forgeRunRecordsLeft} reads from its history entry.
 *
 * @param plan - The run's removal plan.
 */
export function forgeRemovalPlanLeft(
  plan: Pick<ForgeRemovalPlan, 'objects' | 'undo' | 'removalLeft'>,
): ForgeRunObjectRecords[] {
  if (removalTookAll(plan.undo)) return [];
  return stillLeft(
    plan.objects.map(({ objectApiName, ids }) => ({ objectApiName, ids: [...ids] })),
    plan.removalLeft,
  );
}

/** A run as the counts of what a removal takes read it: its ids, or the counts of a run whose ids are in its journal. */
export type ForgeRunCounted = Pick<
  ForgeExecutionResult,
  | 'idRemapTable'
  | 'idRemapExisting'
  | 'idRemapCreated'
  | 'unattributed'
  | 'unattributedCount'
  | 'undo'
  | 'removalLeft'
  | 'remapInJournal'
  | 'removalLeftByObject'
  | 'idRemapByObject'
  | 'journalGone'
>;

/**
 * What a run whose ids are in its journal created, counted per object in the
 * order a removal takes it: children before their parents, the reverse of the
 * order the run wrote them, each with the records of its object a Bulk API
 * job wrote that no row was matched to, as {@link withUnattributed} puts them.
 */
function countsInJournal(
  entry: Pick<ForgeExecutionResult, 'idRemapByObject' | 'unattributedCount'>,
): ForgeRemovalLeftCount[] {
  const counts = [...(entry.idRemapByObject ?? [])]
    .reverse()
    .filter(({ created }) => created > 0)
    .map(({ objectApiName, created }) => ({ objectApiName, count: created }));
  const first: ForgeRemovalLeftCount[] = [];
  for (const { objectApiName, count } of entry.unattributedCount ?? []) {
    const own = counts.find((object) => object.objectApiName === objectApiName);
    if (own) own.count += count;
    else if (count > 0) first.push({ objectApiName, count });
  }
  return [...first, ...counts];
}

/**
 * Per object, the records a removal of a run takes now, counted, in the
 * order it takes them: {@link forgeRunRecordsLeft} counted, or, for a run
 * whose ids are in its journal (`remapInJournal`), the counts it keeps —
 * what its removals left, or else what it created — and nothing once its
 * journal is gone. What a confirmation names and what offers a removal.
 *
 * @param entry - A run's history entry.
 */
export function forgeRunCountsLeft(entry: ForgeRunCounted): ForgeRemovalLeftCount[] {
  if (removalTookAll(entry.undo)) return [];
  if (!entry.remapInJournal) {
    return forgeRunRecordsLeft(entry).map(({ objectApiName, ids }) => ({
      objectApiName,
      count: ids.length,
    }));
  }
  if (entry.journalGone) return [];
  if (Array.isArray(entry.removalLeftByObject)) {
    return entry.removalLeftByObject.filter(({ count }) => count > 0).map((left) => ({ ...left }));
  }
  return countsInJournal(entry);
}

/**
 * Per object, every record a run created, counted, in the order a removal
 * takes them, whatever its removals took: what a removal asked to take every
 * record again (`again`) sets out to take, once an undo of a checkpoint's
 * rewind brought back records a removal had found gone. Nothing once the
 * journal a run kept its ids in is gone.
 *
 * @param entry - A run's history entry.
 */
export function forgeRunCountsCreated(
  entry: Omit<ForgeRunCounted, 'undo' | 'removalLeft' | 'removalLeftByObject'>,
): ForgeRemovalLeftCount[] {
  if (!entry.remapInJournal) {
    return forgeRunCreatedRecords(entry).map(({ objectApiName, ids }) => ({
      objectApiName,
      count: ids.length,
    }));
  }
  if (entry.journalGone) return [];
  return countsInJournal(entry);
}

/**
 * What a removal takes now of a run the history dropped, counted, from its
 * kept plan: {@link forgeRunCountsLeft} read from the plan.
 *
 * @param plan - The run's removal plan.
 */
export function forgeRemovalPlanCountsLeft(
  plan: Pick<ForgeRemovalPlan, 'objects' | 'undo' | 'removalLeft' | 'inJournal' | 'journalGone'>,
): ForgeRemovalLeftCount[] {
  if (removalTookAll(plan.undo)) return [];
  if (!plan.inJournal) {
    return forgeRemovalPlanLeft(plan).map(({ objectApiName, ids }) => ({
      objectApiName,
      count: ids.length,
    }));
  }
  if (plan.journalGone) return [];
  return plan.inJournal.left.filter(({ count }) => count > 0).map((left) => ({ ...left }));
}

/**
 * The records a run linked to that removing its records leaves, counted:
 * {@link forgeRunLinkedKept}, or what a run whose ids are in its journal
 * counted as linked, less those the platform wrote with a record it created
 * (`withTheirRecordCount`) and those linked to a record it created itself
 * (`linkedToCreatedCount`), which go with that record as their ids say of a
 * run that keeps them.
 */
export function forgeRunLinkedKeptCount(
  entry: Pick<
    ForgeExecutionResult,
    | 'idRemapTable'
    | 'idRemapExisting'
    | 'idRemapCreated'
    | 'idRemapWithTheirRecord'
    | 'unattributed'
    | 'remapInJournal'
    | 'linkedExistingCount'
    | 'withTheirRecordCount'
    | 'linkedToCreatedCount'
  >,
): number {
  return entry.remapInJournal
    ? Math.max(
        0,
        (entry.linkedExistingCount ?? 0) -
          (entry.withTheirRecordCount ?? 0) -
          (entry.linkedToCreatedCount ?? 0),
      )
    : forgeRunLinkedKept(entry).length;
}

/**
 * Whether a run created records it says it created: by their ids, or, for a
 * run whose ids are in its journal, by its count of them.
 */
export function forgeRunCreatedSome(
  entry: Pick<
    ForgeExecutionResult,
    | 'idRemapTable'
    | 'idRemapExisting'
    | 'idRemapCreated'
    | 'unattributed'
    | 'unattributedCount'
    | 'remapInJournal'
    | 'createdCount'
  >,
): boolean {
  return entry.remapInJournal
    ? (entry.createdCount ?? 0) > 0 || (entry.unattributedCount ?? []).length > 0
    : forgeRunCreatedRecords(entry).length > 0;
}

/**
 * How many rows a run sent and got no answer for, which its target may hold
 * under ids no one knows: what a removal looks for, and its sweep lists. None
 * once a removal took records of the run: it looked for them, and said what
 * it left. A run that created nothing else has nothing but these to remove:
 * it was offered no removal, while a clone of the same records told its user
 * to make that one first.
 */
export function forgeRunRowsUnanswered(
  entry: Pick<ForgeExecutionResult, 'mayHaveBeenWritten' | 'undo'>,
): number {
  if (entry.undo !== undefined || !Array.isArray(entry.mayHaveBeenWritten)) return 0;
  return entry.mayHaveBeenWritten.reduce(
    (sum, { sourceIds }) => sum + (Array.isArray(sourceIds) ? sourceIds.length : 0),
    0,
  );
}

/**
 * Whether the last sweep of a run looked everywhere it had to: neither
 * stopped before its end, nor left with an object it could not read and may
 * read another time. What the run's unanswered calls may have written has
 * then been looked for, and listed for its user: a clone of the same records
 * asks nothing about them any more.
 */
export function sweepLookedEverywhere(mark: ForgeSweepMark | undefined): boolean {
  return mark !== undefined && mark.stopped !== true && (mark.notRead ?? 0) === 0;
}
