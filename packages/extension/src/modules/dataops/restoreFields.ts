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
 *
 * Nor does a field the user may not write. A restore was refused whole for
 * one, so as not to drop a business field in silence, and Salesforce describes
 * some of the fields it writes itself the same way: no backup of cases, of
 * opportunities or of campaigns could be restored, by an administrator either.
 * The rest of the record goes back, and once it has, the org is read for these
 * fields: a record that holds another value than its backup is named
 * (`leftAsHeld.ts`), whichever of the two the field is.
 */

import { sanitizeSoqlObjectName } from '@sandforge/shared';

import {
  closedToUser,
  type CrudFlsDenial,
  type CrudFlsGuard,
  type FieldAccess,
} from '../../core/metadata/CrudFlsGuard.js';
import {
  ACCOUNT,
  accountKindOf,
  leftOutForAccountKind,
} from '../../core/common/platformRecords.js';
import { fileContentFields, type DescribedField } from './backupFields.js';

type Row = Record<string, unknown>;

/** What a restore makes of the fields a backup kept of an object. */
export interface FieldsToRestore {
  /** The fields a row goes back without, in lower case. */
  leftOut: ReadonlySet<string>;
  /** Of them, those the restore names in its log alone: neither `closed` nor `gone`. */
  unsaid: ReadonlySet<string>;
  /** Of them, those the org is not read again for: neither written, nor there, to compare. */
  uncompared: ReadonlySet<string>;
  /** The fields the connected user may not write, whether Salesforce sets them itself or not. */
  closed: string[];
  /** The fields the org no longer has, or hides from that user. */
  gone: string[];
  /** The fields that go back. */
  sent: string[];
  /** One line for each reason fields are left out, naming them. */
  said: string[];
}

/** `names` as a line lists them. */
function listed(names: readonly string[]): string {
  return [...names].sort().join(', ');
}

/** The fields of a backup's row, its Id aside: the key it is matched by, not a field being written. */
function fieldsOf(row: Row): string[] {
  return Object.keys(row).filter((field) => field !== 'attributes' && field.toLowerCase() !== 'id');
}

/**
 * The fields of `row` a restore sends, and those it leaves out.
 *
 * @param row - The first row the backup kept of the object: its keys are the
 *   fields the backup read.
 * @param described - The object's fields, as its describe lists them.
 */
export async function fieldsToRestore(
  guard: Pick<CrudFlsGuard, 'partitionWritableFields'>,
  objectApiName: string,
  row: Row,
  described: readonly DescribedField[],
): Promise<FieldsToRestore> {
  const contents = new Set(fileContentFields(described).map((field) => field.toLowerCase()));
  const has = new Set(described.map((field) => field.name.toLowerCase()));
  const kept = fieldsOf(row);
  const addresses = kept.filter((field) => contents.has(field.toLowerCase()));
  // A query or an update that names one is refused whole.
  const gone = has.size === 0 ? [] : kept.filter((field) => !has.has(field.toLowerCase()));
  const { writable, skipped, createOnly, denied } = await guard.partitionWritableFields(
    objectApiName,
    'update',
    kept.filter((field) => !addresses.includes(field) && !gone.includes(field)),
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
  if (denied.length > 0) {
    said.push(
      `${denied.length} field(s) left as the org holds them, which this user may not write, and ` +
        `compared with the backup once the restore has written the rest — ${listed(denied)}`,
    );
  }
  if (gone.length > 0) {
    said.push(
      `${gone.length} field(s) left out, which the org no longer has or hides from this user — ` +
        listed(gone),
    );
  }
  const lower = (fields: readonly string[]): string[] => fields.map((field) => field.toLowerCase());
  const unsaid = lower([...skipped, ...createOnly, ...addresses]);
  return {
    leftOut: new Set([...unsaid, ...lower([...denied, ...gone])]),
    unsaid: new Set(unsaid),
    uncompared: new Set([...unsaid, ...lower(gone)]),
    closed: denied,
    gone,
    sent: writable,
    said,
  };
}

/** The fields of an object a restore sends nothing back of, as the user the backup reads as may not write them. */
export function fieldsNotWritable(
  described: ReadonlyArray<DescribedField & FieldAccess>,
): string[] {
  return described.filter(closedToUser).map((field) => field.name);
}

/** What {@link restoreDenied} asks of the restore. */
export interface RestoreDeniedInput {
  /** The objects the backup holds, or a set's slices of them. */
  parts: ReadonlyArray<{ snapshotId: string; objectApiName: string }>;
  /** The first row a part's backup holds; none for an empty part. */
  firstOf(snapshotId: string, objectApiName: string): Promise<Row | undefined>;
  guard: Pick<CrudFlsGuard, 'checkCrudPermission' | 'partitionWritableFields'>;
  describe(objectApiName: string): Promise<{ fields: readonly DescribedField[] }>;
}

/**
 * What a restore is refused for before anything is asked or written: every
 * object its user may not write, or, when nothing of the backup is a field
 * they may, those fields. Checked as the restore reached each object, a
 * refusal stopped it with the objects before it already restored, and named
 * only that object.
 */
export async function restoreDenied({
  parts,
  firstOf,
  guard,
  describe,
}: RestoreDeniedInput): Promise<CrudFlsDenial[]> {
  const denials: CrudFlsDenial[] = [];
  /** The objects nothing of which may be written, their records as the backup keeps them. */
  const closed: CrudFlsDenial[] = [];
  let sends = false;
  const checked = new Set<string>();
  for (const { snapshotId, objectApiName } of parts) {
    if (checked.has(objectApiName.toLowerCase())) continue;
    const first = await firstOf(snapshotId, objectApiName);
    if (first === undefined) continue;
    checked.add(objectApiName.toLowerCase());
    const object = sanitizeSoqlObjectName(objectApiName);
    const denial = { objectApiName: object, operation: 'upsert' as const };
    if (!(await guard.checkCrudPermission(object, 'upsert')).allowed) {
      denials.push({ ...denial, deniedFields: [] });
      continue;
    }
    const fields = await fieldsToRestore(guard, object, first, (await describe(object)).fields);
    if (fields.sent.length > 0 || fields.closed.length === 0) sends = true;
    else closed.push({ ...denial, deniedFields: fields.closed });
  }
  return denials.length > 0 || sends ? denials : closed;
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
export function rowToRestore(objectApiName: string, row: Row, leftOut: ReadonlySet<string>): Row {
  const kind = objectApiName === ACCOUNT ? accountKindOf(row, false) : undefined;
  const sent: Row = {};
  for (const [field, value] of Object.entries(row)) {
    if (field === 'attributes' || leftOut.has(field.toLowerCase())) continue;
    if (kind !== undefined && leftOutForAccountKind(ACCOUNT, field, kind)) continue;
    sent[field] = value;
  }
  return sent;
}

/** Whether a row holds a field to write, and not its Id alone: sent so, it set off the org's automation for nothing. */
export function writesAField(row: Row): boolean {
  return fieldsOf(row).length > 0;
}
