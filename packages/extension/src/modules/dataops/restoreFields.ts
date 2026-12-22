/**
 * What of a backup's rows a restore sends back to the org.
 *
 * A backup keeps every field it could read, and a restore writes over records
 * that exist: an update, which Salesforce refuses whole for one field it does
 * not let anyone change. Checked as an upsert, a field taken on a new record
 * alone — a lead's converted flag, the product of an opportunity's line — went
 * with the row, and every lead, opportunity, task, event, line and campaign
 * member changed since its backup was refused.
 *
 * Nor does the content of a file go back: a backup taken before they were left
 * out of it holds the address the org answers for it, which would be written
 * as the file.
 */

import type { CrudFlsGuard } from '../../core/metadata/CrudFlsGuard.js';
import {
  ACCOUNT,
  accountKindOf,
  leftOutForAccountKind,
} from '../../core/common/platformRecords.js';
import { fileContentFields, type DescribedField } from './backupFields.js';

/** What a restore makes of the fields a backup kept of an object. */
export interface FieldsToRestore {
  /** The fields a row goes back without, in lower case. */
  leftOut: ReadonlySet<string>;
  /** The fields the connected user may not write: a restore is refused for them, never short of them. */
  denied: string[];
  /** One line for each reason fields are left out, naming them. */
  said: string[];
}

/** `names` as a line lists them. */
function listed(names: readonly string[]): string {
  return [...names].sort().join(', ');
}

/**
 * The fields of `row` a restore leaves out, and those it is refused for.
 *
 * @param row - The first row the backup kept of the object: its keys are the
 *   fields the backup read.
 * @param described - The object's fields, as its describe lists them.
 */
export async function fieldsToRestore(
  guard: Pick<CrudFlsGuard, 'partitionWritableFields'>,
  objectApiName: string,
  row: Record<string, unknown>,
  described: readonly DescribedField[],
): Promise<FieldsToRestore> {
  const contents = new Set(fileContentFields(described).map((field) => field.toLowerCase()));
  const kept = Object.keys(row).filter((field) => field !== 'attributes');
  const addresses = kept.filter((field) => contents.has(field.toLowerCase()));
  const { skipped, createOnly, denied } = await guard.partitionWritableFields(
    objectApiName,
    'update',
    // `Id` is the key a row is matched by, not a field being written.
    kept.filter((field) => field.toLowerCase() !== 'id' && !addresses.includes(field)),
  );
  const said: string[] = [];
  if (skipped.length > 0) {
    said.push(`${skipped.length} non-writable field(s) left out — ${listed(skipped)}`);
  }
  if (createOnly.length > 0) {
    said.push(
      `${createOnly.length} field(s) left as the org holds them, which Salesforce takes ` +
        `only on a new record — ${listed(createOnly)}`,
    );
  }
  if (addresses.length > 0) {
    said.push(
      `${addresses.length} field(s) left as the org holds them, a file's content the backup ` +
        `holds the address of alone — ${listed(addresses)}`,
    );
  }
  return {
    leftOut: new Set([...skipped, ...createOnly, ...addresses].map((field) => field.toLowerCase())),
    denied,
    said,
  };
}

/**
 * A backup's row as a restore sends it: its Id and the fields the org lets a
 * user change.
 *
 * An account goes back without what its kind cannot hold, told by the flag it
 * was kept with: a business account's empty first and last names, sent back,
 * refuse it whole — "bad field names on insert/update call: FirstName" — and
 * so does a person account's name, the platform's to compute.
 */
export function rowToRestore(
  objectApiName: string,
  row: Record<string, unknown>,
  leftOut: ReadonlySet<string>,
): Record<string, unknown> {
  const kind = objectApiName === ACCOUNT ? accountKindOf(row, false) : undefined;
  const sent: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(row)) {
    if (field === 'attributes' || leftOut.has(field.toLowerCase())) continue;
    if (kind !== undefined && leftOutForAccountKind(ACCOUNT, field, kind)) continue;
    sent[field] = value;
  }
  return sent;
}
