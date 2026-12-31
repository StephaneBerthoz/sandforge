/**
 * What a run gives a record in place of a value it cannot send — the default
 * of its record type, the one the user chose, the first its record type takes
 * (`RecordTypePicklists.ts`) — or in a field its source leaves empty
 * (`RunDecisions.applyToRow`), on the records an upsert finds in the target.
 *
 * A record the run creates needs it. One the target holds has a value of its
 * own there, which someone may have typed: sent over it, the first of the
 * list took a deal won in the target back to its first stage. So the target
 * is asked what the records it holds under the keys of those rows hold in
 * those fields, in a dry run as in a run: a value is sent where there is none,
 * and left as it is where there is one.
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { asListed } from '../../../core/common/listedSpelling.js';
import { logger } from '../../../logger.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import { targetFieldSetsOf, type CleanedRecord } from './RecordCleaner.js';
import type { PicklistChange } from './RecordTypePicklists.js';
import type { DecisionTally } from './RunDecisions.js';
import { heldReadsOf, recordsHeld, type HeldRead } from './UpsertedOver.js';

/** The rows of one write, and what their target says of itself. */
export interface GivenToHeld extends Omit<HeldRead, 'key' | 'fields' | 'select'> {
  /** The external id the rows are upserted by; none, they are inserted. */
  readonly key: string | undefined;
  /** The object's fields as the target describes them; none when it would not. */
  readonly fields: HeldRead['fields'] | undefined;
  /** The rows as they are to be sent: a value given is taken out of those that hold one. */
  readonly rows: Record<string, unknown>[];
  /** The record each row was built from, in the order of `rows`: what was changed of it. */
  readonly built: readonly CleanedRecord[];
  /** The fields whose value the run writes itself, anonymized or cut, which it writes over any. */
  readonly writtenByTheRun: ReadonlySet<string>;
  /** Where the defaults the run gave are counted: one a record held keeps out of is not. */
  readonly decisions: Pick<DecisionTally, 'takeBack'>;
}

const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '';

/**
 * Take out of `rows` each value the run gave a record that the target holds
 * with a value of its own there: see the module's header. Changes `rows`,
 * what `built` says of them, and the count of the defaults given, in place.
 *
 * @returns Why the target would not say which records it holds, when it would
 *   not: every row then goes without the values given, as nothing tells which
 *   would be written over, and the target refuses those it creates without one
 *   it requires.
 */
export async function leaveWhatIsHeld(input: GivenToHeld): Promise<{ unread?: string }> {
  const { objectApiName, key, rows, built, fields, writtenByTheRun, decisions } = input;
  if (key === undefined || !fields) return {};
  const givenTo = (index: number): string[] => {
    const { picklistChanges = [], defaultsGiven = [] } = built[index] ?? {};
    const replaced = picklistChanges.flatMap(({ field, replacedBy }) =>
      replacedBy === undefined ? [] : [field],
    );
    const defaulted = defaultsGiven.map(({ field }) => field);
    return [...new Set([...replaced, ...defaulted])].filter(
      (field) => field !== key && !writtenByTheRun.has(field) && rows[index][field] !== undefined,
    );
  };
  const given = rows.map((_, index) => givenTo(index));
  const concerned = rows.filter((_, index) => given[index].length > 0);
  if (concerned.length === 0) return {};

  let heldBy: (row: Record<string, unknown>) => Record<string, unknown> | undefined;
  let unread: string | undefined;
  try {
    const select = [...new Set(given.flat())];
    heldBy = await recordsHeld({ ...input, key, fields, rows: concerned, select });
  } catch (err) {
    unread = extractErrorMessage(err);
    logger.warn(
      `[forge] upsert: which records of ${objectApiName} the target holds could not be read — ` +
        `its rows go without the values given in their place: ${unread}`,
    );
    heldBy = () => undefined;
  }

  rows.forEach((row, index) => {
    if (given[index].length === 0) return;
    const record = heldBy(row);
    const kept = given[index].filter(
      (field) => unread !== undefined || (record !== undefined && !isEmpty(record[field])),
    );
    if (kept.length === 0) return;
    const { cleaned, picklistChanges = [], defaultsGiven = [] } = built[index];
    for (const field of kept) {
      const byDefault = defaultsGiven.find((each) => each.field === field);
      if (byDefault) decisions.takeBack({ kind: 'set_default', objectApiName, ...byDefault });
      delete row[field];
      delete cleaned[field];
    }
    built[index].picklistChanges = picklistChanges.map((change) =>
      kept.includes(change.field) ? asKept(change, unread === undefined) : change,
    );
    if (unread === undefined) built[index].keptInTarget = kept;
  });
  return unread === undefined ? {} : { unread };
}

/** A change whose value was not sent: the target's record keeps its own, when it holds one. */
function asKept(change: PicklistChange, held: boolean): PicklistChange {
  const { field, reason, values, recordType, controllingField } = change;
  return {
    field,
    reason,
    values,
    ...(recordType !== undefined ? { recordType } : {}),
    ...(controllingField !== undefined ? { controllingField } : {}),
    ...(held ? { keptInTarget: true as const } : {}),
  };
}

/**
 * The requests {@link leaveWhatIsHeld} sends the target at most, for a run's
 * gate: a read of the rows that hold a value a list of the target does not, or
 * nothing in a field given a default. None where the object has no external id
 * to upsert by.
 *
 * @param counted - The rows of an object the run counted and did not read:
 *   all, where a list it requires or a default may have one given a value.
 */
export function heldValueReadsOf({
  objectApiName,
  rows,
  counted,
  source,
  target,
  defaultOf,
}: {
  objectApiName: string;
  rows: readonly Readonly<Record<string, unknown>>[];
  counted?: number;
  source: readonly FieldInfo[];
  target: readonly FieldInfo[];
  defaultOf: (field: string) => string | undefined;
}): number {
  const { creatable, picklistFields, picklistValuesByField } = targetFieldSetsOf(
    target,
    objectApiName,
  );
  if (!source.some(({ name, externalId }) => externalId === true && creatable.has(name))) return 0;
  const defaulted = target.map(({ name }) => name).filter((name) => defaultOf(name) !== undefined);
  if (counted !== undefined) {
    const mayGive = [...picklistFields.values()].some(({ listed }) => listed !== undefined);
    return mayGive || defaulted.length > 0 ? heldReadsOf(counted) : 0;
  }
  const isOffItsList = ([field, { multi, anyValue }]: [
    string,
    { multi: boolean; anyValue?: boolean },
  ]): ((row: Readonly<Record<string, unknown>>) => boolean) => {
    const known = picklistValuesByField?.get(field);
    return (row) => {
      const value = row[field];
      if (!known || anyValue || typeof value !== 'string' || value === '') return false;
      return (multi ? value.split(';') : [value]).some(
        (part) => asListed(part, known) === undefined,
      );
    };
  };
  const checks = [...picklistFields].map(isOffItsList);
  return heldReadsOf(
    rows.filter(
      (row) => defaulted.some((field) => isEmpty(row[field])) || checks.some((check) => check(row)),
    ).length,
  );
}
