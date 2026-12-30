/**
 * The records of a plan that leave empty a field the target takes no record
 * without, where the source has the field too: a plan took it for written, and
 * the target refused each of those records, `REQUIRED_FIELD_MISSING`, which
 * the plan had counted among those it copies.
 *
 * Two fields may be empty. One only the target requires. And one of the user's
 * own that both orgs require, on the records made before the source required
 * it: Salesforce asks a value of a record at its next save, never of those
 * already there. A standard field the source requires always holds one, and so
 * does a master-detail lookup: neither is read.
 *
 * A table is asked one `COUNT()` a field, and the ids of the records counted
 * where there are any: what hangs from them stays out with them
 * (`requiredInTarget.ts`). The records a plan reads by id are read with these
 * fields alone, as many a request.
 */

import type { AutopilotRequiredField } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { inFlight } from '../forge/TargetAutomationReader.js';
import type { PlanRows } from './planRows.js';
import type { FieldDescribeResult, SchemaScanResult } from './SchemaScanner.js';

const ACCOUNT = 'Account';
const CONTACT = 'Contact';
const PERSON_FLAG = 'IsPersonAccount';
const CHECKBOX = 'boolean';

/** Objects read at a time. */
const OBJECTS_IN_FLIGHT = 5;

/** A field the target requires that the run writes where the source holds a value in it. */
export type FieldToCount = Pick<AutopilotRequiredField, 'field' | 'type' | 'personAccountsOnly'>;

/** The records of an object the target refuses for a field they leave empty. */
export interface EmptyInSource {
  readonly fields: readonly AutopilotRequiredField[];
  /** The ids of those records, on fifteen characters. */
  readonly ids: ReadonlySet<string>;
  /**
   * Set where which records leave one empty could not be read: why, and how
   * many do whichever they are. `ids` then holds some of them at most.
   */
  readonly unread?: { readonly why: string; readonly atLeast: number };
}

/** Whether a record of the source may hold no value in a field its org describes so. */
export function mayBeEmpty(field: FieldDescribeResult & { cascadeDelete?: boolean }): boolean {
  if (field.type === CHECKBOX) return false;
  return field.nillable || (/__p?c$/i.test(field.name) && field.cascadeDelete !== true);
}

const isEmpty = (value: unknown): boolean => value === null || value === undefined || value === '';

/**
 * Of which accounts, or contacts, a field is asked: a person account's field
 * of those alone, and a contact's of no person account's, which the run writes
 * no contact for. Undefined, of every record.
 */
function askedOf(
  objectApiName: string,
  field: FieldToCount,
  { personAccounts }: Pick<SchemaScanResult, 'personAccounts'>,
): boolean | undefined {
  if (objectApiName === ACCOUNT) return field.personAccountsOnly === true ? true : undefined;
  if (objectApiName !== CONTACT) return undefined;
  return (personAccounts.get(CONTACT) ?? 0) > 0 ? false : undefined;
}

/** The records of one object that leave one of `fields` empty: see {@link readEmptyInSource}. */
async function emptyOf(
  rows: PlanRows,
  scan: Pick<SchemaScanResult, 'recordCounts' | 'parentIds' | 'personAccounts' | 'scope'>,
  objectApiName: string,
  fields: readonly FieldToCount[],
): Promise<EmptyInSource | undefined> {
  const copied = scan.recordCounts.get(objectApiName) ?? 0;
  const cut = (scan.scope.cutShort ?? []).some((entry) => entry.objectApiName === objectApiName);
  const ids = new Set<string>();
  const counted: AutopilotRequiredField[] = [];
  const count = (
    field: FieldToCount,
    records: number,
    reason: 'emptyInSource' | 'emptyNotRead' = 'emptyInSource',
  ): void => {
    counted.push({ objectApiName, ...field, reason, records });
  };
  const keep = (field: FieldToCount, found: readonly string[]): void => {
    if (found.length === 0) return;
    count(field, found.length);
    for (const id of found) ids.add(id.slice(0, 15));
  };

  /** Those told by the records themselves, each with how many leave it empty at least and at most. */
  const byRow: Array<{ field: FieldToCount; atLeast: number; atMost: number }> = [];
  for (const field of fields) {
    const persons = askedOf(objectApiName, field, scan);
    const untold = {
      field,
      atLeast: 0,
      atMost: persons === true ? (scan.personAccounts.get(ACCOUNT) ?? copied) : copied,
    };
    if (scan.parentIds.has(objectApiName)) {
      byRow.push(untold);
      continue;
    }
    const empty =
      `${assertSoqlIdentifier(field.field)} = null` +
      (persons === undefined ? '' : ` AND ${PERSON_FLAG} = ${String(persons)}`);
    let records: number | undefined;
    try {
      records = await rows.countWhere(objectApiName, empty);
      if (records === 0) continue;
      // Of a table cut to its first records by Id, the count is the whole table's.
      if (cut) byRow.push({ ...untold, atMost: Math.min(records, untold.atMost) });
      else keep(field, await rows.idsWhere(objectApiName, empty));
    } catch {
      // A field no condition may name, an encrypted one, is told by the records too.
      byRow.push({
        ...untold,
        ...(records !== undefined ? { atLeast: records, atMost: records } : {}),
      });
    }
  }
  if (byRow.length === 0) return counted.length > 0 ? { fields: counted, ids } : undefined;

  const flagged = byRow.some(({ field }) => askedOf(objectApiName, field, scan) !== undefined);
  try {
    const read = await rows.rowsOf(objectApiName, [
      ...byRow.map(({ field }) => field.field),
      ...(flagged ? [PERSON_FLAG] : []),
    ]);
    for (const { field } of byRow) {
      const persons = askedOf(objectApiName, field, scan);
      const found = read.filter(
        (row) =>
          isEmpty(row[field.field]) &&
          (persons === undefined || (row[PERSON_FLAG] === true) === persons),
      );
      keep(
        field,
        found.map((row) => String(row['Id'])),
      );
    }
    return counted.length > 0 ? { fields: counted, ids } : undefined;
  } catch (err: unknown) {
    // Not counted either, that a record leaves it empty is not known.
    for (const { field, atLeast, atMost } of byRow) {
      count(field, atMost, atLeast > 0 ? 'emptyInSource' : 'emptyNotRead');
    }
    return {
      fields: counted,
      ids,
      unread: {
        why: extractErrorMessage(err),
        atLeast: Math.max(ids.size, ...byRow.map(({ atLeast }) => atLeast)),
      },
    };
  }
}

/**
 * Read which records of a plan leave empty a field the target requires.
 *
 * @param of - Per object, the fields to look at: see {@link mayBeEmpty}.
 * @returns The objects that hold such a record, or that the source would not
 *   say it of. A read it refuses never stops a plan.
 */
export async function readEmptyInSource(
  rows: PlanRows,
  scan: Pick<SchemaScanResult, 'recordCounts' | 'parentIds' | 'personAccounts' | 'scope'>,
  of: ReadonlyMap<string, readonly FieldToCount[]>,
): Promise<Map<string, EmptyInSource>> {
  const found = new Map<string, EmptyInSource>();
  await inFlight(
    [...of].map(([objectApiName, fields]) => async () => {
      const empty = await emptyOf(rows, scan, objectApiName, fields);
      if (empty) found.set(objectApiName, empty);
    }),
    OBJECTS_IN_FLIGHT,
  );
  return found;
}
