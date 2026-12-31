/**
 * The lookups a run that stops part way leaves to set, named in its reports.
 *
 * A record goes in with the lookups its target cannot take yet left empty, and
 * a second pass sets them. A run stopped before that pass is through leaves
 * them empty in records that read as done: its journal owes them to the run
 * that takes it up, and its reports named those alone whose call the network
 * broke each time it went. Stopped by the person as such a call was about to
 * go again, a clone said "7 succeeded, 0 failed", and nothing of the two
 * contacts it left without their manager.
 */
import { WHOSE_NOT_KNOWN } from '../../../core/common/fillWhereLeft.js';
import type { ExecutionObjectError } from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import { LookupsOwed, lookupsSetSinceIn, recordsOwing } from './lookupsOwed.js';
import type { RecordsNotWritten } from './recordsNotWritten.js';

/** The lookups of a run read from its journal at a time. */
const OWED_PAGE = 2_000;

/** What is said of each lookup named. */
export const STOPPED_BEFORE_THEM =
  'The run stopped before they were filled in: they stay empty until it is taken up, which fills them in.';

/** What a pass a cancel stopped says of the lookups it did not send, nothing taking its run up. */
export const CANCELLED_BEFORE_THEM =
  'The run was cancelled before they were filled in: they stay empty.';

/**
 * What is said in their place of lookups of records the target held before
 * the run, which keep what they named then: "they stay empty" was false of
 * them, and of one the target had not said it of nothing tells it.
 */
export const STOPPED_AS_THEY_WERE =
  'The run stopped before they were set: they stay as they were until it is taken up.';
/** What the pass says of those of its calls a cancel kept from going, one of them of such a record. */
export const CANCELLED_AS_THEY_WERE =
  'The run was cancelled before they were set: they stay as they were.';

/** What the reports of a run taken up later say in place of what its pass said for good. */
const ONCE_TAKEN_UP: ReadonlyMap<string, string> = new Map([
  [CANCELLED_BEFORE_THEM, STOPPED_BEFORE_THEM],
  [CANCELLED_AS_THEY_WERE, STOPPED_AS_THEY_WERE],
]);

/** The run that stops. */
export interface RunStopping {
  /** Its journal; none of a run nothing takes up. */
  readonly store?: Pick<ForgeRunStore, 'owedPages' | 'wasPatched' | 'saidToNameAnother'>;
  /** The lookups it holds in memory for its second pass. */
  readonly pendingFkUpdates: readonly PendingFkUpdate[];
  /** Those of rows an earlier part wrote. */
  readonly owedToRowsWrittenBefore: readonly PendingFkUpdate[];
  readonly remapper: {
    get(sourceId: string): string | undefined;
    /** Whether the target held the record before the run, which wrote over it. */
    wasUpdated?(sourceId: string): boolean;
  };
  readonly errors: ExecutionObjectError[];
}

/** What a run that stops knows of the records its lookups name. */
export interface RecordsOfTheRun {
  readonly remapper: { get(sourceId: string): string | undefined };
  /** Whether it reads its tables as it writes them, and owes its lookups to the end. */
  readonly secondPassInStore: boolean;
  readonly idsRead: { has(id: string): boolean };
  readonly notCreatable: ReadonlySet<string>;
  readonly notInTarget: ReadonlySet<string>;
  readonly notWritten: Pick<RecordsNotWritten, 'leftEmptyAt'>;
}

/**
 * Whether the run that takes `run` up sets a lookup it leaves empty as it
 * stops: its record is in, or is still to be written. One the run left out,
 * or the target refused, is written by neither (`sayLookupsOutsideTheClone`).
 *
 * @param parent - The object of the record named, when the run can tell it.
 */
export function isToBeSet(
  run: RecordsOfTheRun,
  owed: PendingFkUpdate,
  parent: string | undefined,
): boolean {
  const { sourceRefId } = owed;
  if (run.remapper.get(sourceRefId)) return true;
  // A clone of records reads them all before it writes one.
  if (!run.secondPassInStore && !run.idsRead.has(sourceRefId)) return false;
  if (parent !== undefined && (run.notCreatable.has(parent) || run.notInTarget.has(parent)))
    return false;
  return run.notWritten.leftEmptyAt(owed, parent) === undefined;
}

/**
 * Put in the reports of `run` every lookup its journal owes and it did not
 * set, by object and field, in place of those its passes had named: they are
 * owed whatever stopped the run, and whatever became of their call. One a pass
 * came to and found naming another record keeps what the pass said of it, and
 * is said nothing more: called empty as well, it had two notes, one false.
 *
 * @param comes - Whether the record a lookup names is written, or is to be by
 *   the run that takes this one up: a lookup at a record left out of the clone
 *   stays empty for good.
 */
export function nameLookupsLeft(
  run: RunStopping,
  comes: (update: PendingFkUpdate) => boolean,
): void {
  const { store, remapper, errors } = run;
  if (!store) return;
  const seen = new Set<string>();
  for (const { objectApiName, field, recordIds } of lookupsSetSinceIn(errors)) {
    for (const id of recordIds) seen.add(`${objectApiName}.${field}.${id}`);
  }
  /** Those owed, by what is said of them. */
  const owed = new Map<string, LookupsOwed>();
  const saidOf = ({ newId, sourceId, fieldName, found }: PendingFkUpdate): string => {
    if (store.saidToNameAnother(newId, fieldName)) return WHOSE_NOT_KNOWN;
    const ofOld = sourceId !== undefined && remapper.wasUpdated?.(sourceId) === true;
    return ofOld && found !== null ? STOPPED_AS_THEY_WERE : STOPPED_BEFORE_THEM;
  };
  const take = (update: PendingFkUpdate): void => {
    const { objectApiName, newId, fieldName, insertOnly } = update;
    // One only an insert sets is set by no run that takes this one up.
    if (insertOnly || store.wasPatched(newId, fieldName) || !comes(update)) return;
    const key = `${objectApiName}.${fieldName}.${newId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const said = saidOf(update);
    const alike = owed.get(said) ?? new LookupsOwed();
    owed.set(said, alike);
    alike.add(objectApiName, { Id: newId, [fieldName]: null });
  };
  for (const page of store.owedPages(OWED_PAGE)) {
    for (const { update, toRowWrittenBefore } of page) {
      // Of a row the run retried wrote, that run said it, unless its record is in by now.
      if (!toRowWrittenBefore || remapper.get(update.sourceRefId) !== undefined) take(update);
    }
  }
  run.pendingFkUpdates.forEach(take);
  run.owedToRowsWrittenBefore
    .filter(({ sourceRefId }) => remapper.get(sourceRefId) !== undefined)
    .forEach(take);
  if (owed.size === 0) return;
  for (const report of errors) {
    delete report.lookupsOwed;
    // The pass said for good of them what the run that takes this one up undoes.
    report.samples = report.samples.map((sample) => {
      const said = ONCE_TAKEN_UP.get(sample.messages[0]);
      return said ? { ...sample, messages: [said] } : sample;
    });
  }
  const anothers = owed.get(WHOSE_NOT_KNOWN);
  const saying = errors.find(({ samples }) =>
    samples.some(({ messages }) => messages.includes(WHOSE_NOT_KNOWN)),
  );
  if (anothers && saying) {
    saying.lookupsOwed = anothers.list();
    owed.delete(WHOSE_NOT_KNOWN);
  }
  for (const [said, alike] of owed) {
    errors.push(
      ...alike.list().map((lookup): ExecutionObjectError => ({
        objectApiName: lookup.objectApiName,
        stage: 'scope',
        failedCount: 0,
        attemptedCount: 0,
        samples: [{ recordSummary: `${recordsOwing(lookup)}: ${lookup.field}`, messages: [said] }],
        lookupsOwed: [lookup],
      })),
    );
  }
}
