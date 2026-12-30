/**
 * The duplicate record sets the target's duplicate rules made as a run wrote:
 * part of the run, though its id map never held them.
 *
 * A duplicate rule that only alerts reports the records a save finds alike
 * in a set (`DuplicateRecordSet`), one item per record (`DuplicateRecordItem`,
 * which the org deletes with its record). Run for real on a scratch org whose
 * Lead and Contact rules alert, a clone of the whole org had them make two
 * sets of its own records; the removal deleted every record and their items
 * with them, and the two sets stayed, empty (`RecordCount` 0), seen by no
 * removal and no sweep.
 *
 * A set is the run's when it was created while the run wrote — from
 * {@link TIE_LEAD_MS} before its first write to {@link MADE_WITHIN_MS} after
 * its last, the platform writing it a moment after the save — and the items
 * it still holds name records of the run, beside one record the org held at
 * most, which a record of the run was found alike to. Once the run's records
 * go, such a set reports that record alone, beside nothing: replayed for real
 * into an org whose rule on accounts alerts, an account met one the org held,
 * and its removal left their set and the held account's item, named by no
 * removal and no sweep. One that names two records or more that are not the
 * run's still reports them alike once the run's are gone: it is their report
 * too, and stays. Whoever created it: the org's Automated Process user
 * creates the sets, within the second of the
 * save, and the user whose records go in or out of one is only its last
 * modifier. Read by its creator, a removal on a scratch org took neither of
 * the two sets the Lead and Contact rules made of a clone's records, and both
 * stayed, empty. A set that holds no item any more — its records gone — is
 * the run's only when the run's user last modified it, as records left it:
 * nothing else ties it to the run. A set the org already held, into which the
 * run's records were reported, stays whatever it holds.
 *
 * A sweep takes, by the same rule, the sets made with the records it takes
 * (`ForgeRunSweep`): the run's records and its own together, at least one of
 * its own among them. Left, a set reporting a contact the target's
 * automation made with an account of the run stayed once the sweep had taken
 * the contact and the removal the account: neither read it as its own.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isPassingFailure, mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import { everyRowOf } from '../../core/removal/everyRowOf.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { PlatformCopy } from './quoteSyncCopies.js';
import { MADE_WITHIN_MS, TIE_LEAD_MS } from './sweepTies.js';

/** The object of a duplicate rule's report, and of its items. */
export const DUPLICATE_SET_OBJECT = 'DuplicateRecordSet';
const DUPLICATE_ITEM_OBJECT = 'DuplicateRecordItem';

/**
 * Rows one read takes. One that fills it is read on to its end: told from a
 * part of its items, a set that names others would read as the run's alone.
 */
const READ_LIMIT = 2_000;

/** What a date the org writes to the second leaves of that second. */
const REST_OF_THE_SECOND_MS = 999;

/** A Salesforce id, as a query takes one. */
const SF_ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** A record by its first fifteen characters. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** A date as SOQL writes one, to the second. */
function soqlDate(epoch: number): string {
  return new Date(epoch).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function epochOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/**
 * How many of an object's records that a removal or a sweep kept count
 * against how it ended: none of a set's, kept as someone modified it since.
 * It is nobody's record, and nothing is lost by leaving it; it is said kept
 * all the same, and a removal that includes what was changed since takes it.
 */
export function keptAgainstTheEnd(object: {
  readonly objectApiName: string;
  readonly keptChanged: number;
  readonly keptDependents?: number;
}): number {
  return object.objectApiName === DUPLICATE_SET_OBJECT
    ? 0
    : object.keptChanged + (object.keptDependents ?? 0);
}

/** What {@link duplicateSetsOf} tells the run's sets by. */
export interface DuplicateSetsRun {
  /** Whether a record, by key, is one the removal takes. */
  has(key: string): boolean;
  /** The run's span, by the org's clock. */
  start: number;
  end: number;
  /**
   * The user the run wrote as, by id: the last modifier of a set the run's
   * records went in or out of, never its creator. Not told — a rewind, whose
   * records to delete are anyone's —, no set that holds no item any more is
   * the run's.
   */
  user?: string;
  /**
   * The earliest a set of the run may have been made, by the org's clock:
   * {@link TIE_LEAD_MS} before {@link start} unless told. A rewind's is the
   * second after its checkpoint's end: a set made before may have been in the
   * org at the checkpoint, which never holds one.
   */
  madeFrom?: number;
  /**
   * Told what the read of the sets, or of their items, failed with, when the
   * next one may be answered. Not told of an org without duplicate
   * management, nor of a user who may not read them: none is found then, and
   * none ever would. What it throws, the read throws.
   */
  unread?: (err: unknown) => void;
}

/** A set of the run, as read: when it was made and last modified, and by whom. */
export interface DuplicateSetRead {
  id: string;
  created: number;
  modified: number;
  modifiedBy?: string;
  /** The records its items still name, by their first fifteen characters. */
  names: string[];
  /** How many of the records its items name are not the run's: one at most. */
  others: number;
  /**
   * When the latest of its items was made, by the org's clock: the platform
   * restamps a set as it reports a record into it. Absent when it holds none.
   */
  itemsMade?: number;
}

/**
 * Stop a removal that has written nothing yet when the network, or an org
 * that is unavailable for a while, cut its read of the sets: once its records
 * are deleted, the sets they left are told by nothing but who last modified
 * them, and it would end a success with them in the org. Asked again, it
 * reads them. Any other failure tells none: the removal goes without them.
 */
export function stopUnlessSetsRead(err: unknown): void {
  if (!isPassingFailure(err)) return;
  throw new Error(
    'What the duplicate rules of the target reported of these records could not be read ' +
      `(${extractErrorMessage(err)}): nothing was deleted. Delete them again once the org answers.`,
    { cause: err },
  );
}

/**
 * The sets the target's duplicate rules made for the run's records: see the
 * module's comment. A read that fails tells none.
 */
export async function duplicateSetsOf(
  org: { query(soql: string): Promise<{ records: unknown[] }> },
  run: DuplicateSetsRun,
): Promise<PlatformCopy[]> {
  return (await duplicateSetsRead(org, run)).map((set) => ({
    id: set.id,
    modified: modifiedOf(set, run),
  }));
}

/**
 * The same sets, each with what tells it the run's: when it was made and
 * last modified, by whom, and the records its items still name.
 */
export async function duplicateSetsRead(
  org: { query(soql: string): Promise<{ records: unknown[] }> },
  run: DuplicateSetsRun,
): Promise<DuplicateSetRead[]> {
  const madeFrom = run.madeFrom ?? run.start - TIE_LEAD_MS;
  if (
    !Number.isFinite(madeFrom) ||
    !Number.isFinite(run.end) ||
    (run.user !== undefined && !SF_ID_RE.test(run.user))
  ) {
    return [];
  }
  const none = (err: unknown): DuplicateSetRead[] => {
    if (mayPassByTheNextRun(err)) run.unread?.(err);
    return [];
  };
  let sets: Array<Record<string, unknown>>;
  try {
    sets = await everyRowOf(
      (soql) => org.query(soql),
      `SELECT Id, CreatedDate, LastModifiedDate, LastModifiedById FROM ${DUPLICATE_SET_OBJECT} ` +
        `WHERE CreatedDate >= ${soqlDate(madeFrom)} ` +
        `AND CreatedDate <= ${soqlDate(run.end + MADE_WITHIN_MS)} LIMIT ${READ_LIMIT}`,
    );
  } catch (err: unknown) {
    // An org without duplicate management, or a user who may not read them.
    return none(err);
  }
  const ids = sets.flatMap((row) => (typeof row.Id === 'string' ? [row.Id] : []));
  if (ids.length === 0) return [];
  /**
   * By the key of each set, the records its items name that are not the
   * run's, by key — or, for an item that names none, by the item's own.
   */
  const others = new Map<string, Set<string>>();
  /** By the key of each set, the records its items name. */
  const names = new Map<string, string[]>();
  /** By the key of each set, when its latest item was made. */
  const itemsMade = new Map<string, number>();
  try {
    for (const list of idLists(ids)) {
      const items = await everyRowOf(
        (soql) => org.query(soql),
        `SELECT Id, RecordId, DuplicateRecordSetId, CreatedDate FROM ${DUPLICATE_ITEM_OBJECT} ` +
          `WHERE DuplicateRecordSetId IN (${list}) LIMIT ${READ_LIMIT}`,
      );
      for (const row of items) {
        const set = row.DuplicateRecordSetId;
        const named = row.RecordId;
        if (typeof set !== 'string') continue;
        const made = epochOf(row.CreatedDate);
        if (Number.isFinite(made) && !(made <= (itemsMade.get(recordKey(set)) ?? Number.NaN))) {
          itemsMade.set(recordKey(set), made);
        }
        if (typeof named !== 'string' || !run.has(recordKey(named))) {
          const of = others.get(recordKey(set)) ?? new Set<string>();
          of.add(typeof named === 'string' ? recordKey(named) : `item ${String(row.Id)}`);
          others.set(recordKey(set), of);
        } else {
          names.set(recordKey(set), [...(names.get(recordKey(set)) ?? []), recordKey(named)]);
        }
      }
    }
  } catch (err: unknown) {
    return none(err);
  }
  const user = run.user !== undefined ? recordKey(run.user) : undefined;
  /**
   * Whether a set is the run's: it names records of the run and one record
   * the org held at most, or it names none at all any more and the run's
   * user last modified it, as records left it.
   */
  const ofTheRun = (key: string, lastModifiedBy: unknown): boolean => {
    const notTheRuns = others.get(key)?.size ?? 0;
    if (names.has(key)) return notTheRuns <= 1;
    return (
      user !== undefined &&
      notTheRuns === 0 &&
      typeof lastModifiedBy === 'string' &&
      recordKey(lastModifiedBy) === user
    );
  };
  return sets.flatMap((row) =>
    typeof row.Id === 'string' && ofTheRun(recordKey(row.Id), row.LastModifiedById)
      ? [
          {
            id: row.Id,
            created: epochOf(row.CreatedDate),
            modified: epochOf(row.LastModifiedDate),
            ...(typeof row.LastModifiedById === 'string'
              ? { modifiedBy: row.LastModifiedById }
              : {}),
            names: names.get(recordKey(row.Id)) ?? [],
            others: others.get(recordKey(row.Id))?.size ?? 0,
            ...(itemsMade.has(recordKey(row.Id))
              ? { itemsMade: itemsMade.get(recordKey(row.Id)) }
              : {}),
          },
        ]
      : [],
  );
}

/**
 * When a set of the run was last modified, as the removal reads a change
 * since the run: the platform restamps it as the run's user each time it
 * reports a record of the run into it, up to a moment after the run's last
 * write, which is no change since the run. Read by its date alone, a set
 * reported into after the run's last save read as changed since, and stayed.
 *
 * Nor is a set the platform made a moment after the run's last write and no
 * one modified since but to report records into it — made, and last
 * modified, within {@link MADE_WITHIN_MS} of the run's end, its last date its
 * creation or no later than the second its latest item was made — whose
 * items name records of the run, beside one the org held at most: its dates
 * are its making, for the run. Run for real, a clone killed two seconds after it saved its contacts
 * by REST had the Automated Process make their set six seconds after the
 * save, its last modifier; read by its own date, the removal kept it, empty,
 * as changed since the run. Another made its set in the second the run
 * ended and its items the next: kept the same, while only the first was
 * read so.
 *
 * One someone else modified, or the run's user later, holds its own date.
 */
export function modifiedOf(
  set: Pick<DuplicateSetRead, 'created' | 'modified' | 'modifiedBy' | 'names' | 'itemsMade'>,
  run: Pick<DuplicateSetsRun, 'end' | 'user'>,
): number {
  const by = set.modifiedBy !== undefined ? recordKey(set.modifiedBy) : '';
  if (
    run.user !== undefined &&
    by === recordKey(run.user) &&
    set.modified <= run.end + MADE_WITHIN_MS
  ) {
    return Math.min(set.modified, run.end);
  }
  // The sets read name records of the run, and one the org held at most
  // (`duplicateSetsRead`): made for them, whoever it was the run's record
  // was found alike to.
  const within = run.end + MADE_WITHIN_MS;
  const madeForTheRun =
    set.names.length > 0 &&
    set.created <= within &&
    set.modified <= within &&
    (set.modified === set.created ||
      set.modified <= (set.itemsMade ?? Number.NaN) + REST_OF_THE_SECOND_MS);
  return madeForTheRun ? Math.min(set.modified, run.end) : set.modified;
}
