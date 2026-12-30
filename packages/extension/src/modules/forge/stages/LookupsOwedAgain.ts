/**
 * The lookups a retry owes the rows the run it retries wrote: those that run
 * left empty, naming a record it never wrote and that the retry writes.
 */
import type { ForgeGraph } from '@sandforge/shared';
import type { ExecutionObjectError, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import type { ForgeStageConfig } from './ForgeStageConfig.js';
import { ownValueReplaced } from './mappedNames.js';
import { updatableInTarget, type CleanNodeRecordsInput } from './RecordCleaner.js';
import { lookupsStillEmpty, lookupsToFillInNote, sayLookupsOfARunGone } from './RetriedRows.js';

/** What {@link oweLookupsOfRowsWrittenBefore} reads of the run, and where it owes. */
export interface LookupsOwedAgain {
  org: { queryRecords: ForgeExecutorDeps['queryRecords']; targetOrgId: string };
  config: Pick<ForgeStageConfig, 'fieldExclusions' | 'fieldMappings' | 'writtenBefore' | 'dryRun'>;
  graph: ForgeGraph;
  objectApiName: string;
  /** The source rows of the object the run retried wrote. */
  rows: readonly Record<string, unknown>[];
  fieldInfos: CleanNodeRecordsInput['fieldInfos'];
  /** The fields an update can set in the target, when it was described. */
  updatable: ReadonlySet<string> | undefined;
  /** The fields an insert can. */
  creatable: ReadonlySet<string> | null;
  /** Whether a call found since had written the row, and never said what it went in without. */
  owesUntold: (sourceId: string) => boolean;
  /** Whether the clone leaves a lookup empty on purpose: an opportunity's synced quote. */
  filledInByNone: (owed: PendingFkUpdate) => boolean;
  owe: (owed: PendingFkUpdate) => void;
  errors: ExecutionObjectError[];
}

/** Where a run keeps the lookups it owes its second pass. */
export interface OwingToThePass {
  readonly store?: Pick<ForgeRunStore, 'leftOwed' | 'owe'>;
  /** Whether the pass goes through its journal. */
  readonly secondPassInStore: boolean;
  /** Those of rows an earlier part wrote, held in memory. */
  readonly owedToRowsWrittenBefore: PendingFkUpdate[];
}

/**
 * Takes a lookup a row an earlier part wrote holds empty, to be looked at again
 * as the pass begins: someone may set it while the run writes the rest.
 */
export function owedToThePass(run: OwingToThePass): (owed: PendingFkUpdate) => void {
  return (owed) => {
    run.store?.leftOwed(owed.newId, owed.fieldName);
    if (run.secondPassInStore && run.store) run.store.owe(owed, true);
    else run.owedToRowsWrittenBefore.push({ ...owed, leftOwed: true });
  };
}

/** A lookup {@link oweLookupsOfRowsWrittenBefore} may owe the rows of an object. */
export interface LookupLookedAtAgain {
  field: LookupsOwedAgain['fieldInfos'][number];
  /** The objects of the run it can name. */
  names: readonly string[];
  /** Set when only an insert sets it. */
  insertOnly: boolean;
}

/** The lookups of an object, at objects of the run, that its rows written before may be owed. */
export function lookupsLookedAtAgain({
  config,
  graph,
  objectApiName,
  fieldInfos,
  updatable,
  creatable,
}: Pick<LookupsOwedAgain, 'graph' | 'objectApiName' | 'fieldInfos' | 'updatable' | 'creatable'> & {
  config: Pick<LookupsOwedAgain['config'], 'fieldExclusions' | 'fieldMappings'>;
}): LookupLookedAtAgain[] {
  const written = new Set(graph.nodes.filter((n) => n.included).map((n) => n.objectApiName));
  const excluded = new Set(config.fieldExclusions[objectApiName] ?? []);
  const rename = config.fieldMappings[objectApiName] ?? {};
  return fieldInfos.flatMap((field) => {
    if (!field.isReference || field.name === 'RecordTypeId' || excluded.has(field.name)) return [];
    const updated = updatableInTarget(field, updatable, rename[field.name]);
    if (!updated && creatable?.has(rename[field.name] ?? field.name) !== true) return [];
    const names = (field.referenceTo ?? []).filter((object) => written.has(object));
    return names.length > 0 ? [{ field, names, insertOnly: !updated }] : [];
  });
}

/**
 * Owe again the lookups the run retried left empty on the rows it wrote:
 * those naming a record it never wrote, at an object this run writes. Its
 * first write emptied each — the record named had failed, or was skipped with
 * its object — and its second pass reported it. Written now, that record
 * would otherwise stay unlinked from the row that names it: the price book an
 * opportunity went in without, the quote it syncs.
 *
 * A lookup is owed under the name the run writes it by. One only an insert
 * sets is owed as such: no update is sent for it, and the pass says it is
 * left empty, unless another record of the run set it
 * (`InsertOnlyLookups.ts`). One at an object the run does not write can never
 * be filled in. A row the run retried only linked to is owed nothing: it was
 * in the target before, with lookups of its own — or a run gone from the
 * history wrote it, and those empty are said.
 *
 * One between two rows it wrote was filled in by its second pass, unless that
 * pass was refused it or never ran: then the target is asked which are still
 * empty (`lookupsStillEmpty`), and those alone are owed. Skipped as filled in,
 * they stayed empty for good, and the retry ended a success.
 */
export async function oweLookupsOfRowsWrittenBefore({
  org,
  config,
  graph,
  objectApiName,
  rows,
  fieldInfos,
  updatable,
  creatable,
  owesUntold,
  filledInByNone,
  owe,
  errors,
}: LookupsOwedAgain): Promise<void> {
  const lookups = lookupsLookedAtAgain({
    config,
    graph,
    objectApiName,
    fieldInfos,
    updatable,
    creatable,
  }).map(({ field }) => field);
  if (lookups.length === 0) return;
  const excluded = new Set(config.fieldExclusions[objectApiName] ?? []);
  const rename = config.fieldMappings[objectApiName] ?? {};
  // As the row was written: owed too, the name's own lookup went over the one mapped there.
  const replaced = ownValueReplaced(fieldInfos, { excluded, renamed: rename, upserts: false });
  /** The lookups the target is asked about first. */
  const asked: PendingFkUpdate[] = [];
  const ofARunGone: PendingFkUpdate[] = [];
  for (const row of rows) {
    const sourceId = row['Id'];
    if (typeof sourceId !== 'string') continue;
    const newId = config.writtenBefore.get(sourceId);
    const perhapsGone = config.writtenBefore.perhapsOfARunGone(sourceId);
    if (!newId || (config.writtenBefore.linkedOnly(sourceId) && !perhapsGone)) continue;
    const untold = owesUntold(sourceId);
    const ask =
      !untold &&
      config.writtenBefore.lookupsMayBeEmpty &&
      config.writtenBefore.byTheRunRetried(sourceId);
    for (const field of lookups) {
      const value = row[field.name];
      if (typeof value !== 'string' || !value || replaced(field.name, row)) continue;
      // A lookup at a record written before was filled in by the run that
      // wrote both — but on a row a call under way had written when the run
      // stopped, found since, whose call never said what it went in
      // without (a journal of 1.61). One whose call said it owes that
      // alone, kept beside it as it was found (`reconcileInFlight`).
      if (config.writtenBefore.has(value) && !untold && !ask && !perhapsGone) continue;
      const owed: PendingFkUpdate = {
        objectApiName,
        newId,
        sourceId,
        fieldName: rename[field.name] ?? field.name,
        sourceRefId: value,
        ...(updatableInTarget(field, updatable, rename[field.name])
          ? {}
          : { insertOnly: true as const }),
      };
      if (filledInByNone(owed) || (perhapsGone && owed.insertOnly)) continue;
      if (perhapsGone) ofARunGone.push(owed);
      else if (ask) asked.push(owed);
      else owe(owed);
    }
  }
  await sayLookupsOfARunGone(org, objectApiName, ofARunGone, errors);
  const { owed, unread } = await lookupsStillEmpty(
    org,
    objectApiName,
    asked,
    (id) => !config.writtenBefore.has(id),
  );
  owed.forEach(owe);
  if (unread) errors.push(unread);
  if (!config.dryRun) return;
  // Those only an insert sets are said by the simulated second pass, as the
  // retry says them: left empty, unless another record of it sets them.
  const toFillIn = owed.filter(
    ({ sourceRefId, insertOnly }) => !insertOnly && config.writtenBefore.has(sourceRefId),
  ).length;
  if (toFillIn > 0) errors.push(lookupsToFillInNote(objectApiName, toFillIn));
}
