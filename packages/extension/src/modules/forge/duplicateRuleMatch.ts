/**
 * What a clone says of a row a duplicate rule of the target refused and that
 * is not linked to the record the rule names: which fields it was matched on
 * that the run did not write as read (`ruleMatchedFields.ts`), and the ways
 * out that work, in the clone's own flags (`refusalWaysOut.ts`).
 */

import { holdsNoneOf, type RowWritten } from '../../core/common/ruleMatchedFields.js';
import { namedFields, waysOut } from './refusalWaysOut.js';

/**
 * What a row a duplicate rule matched on a value of the run's own says of
 * it, and the way to have it written.
 *
 * @param drawn - The fields the contact point stage drew on the row.
 * @param mayBeLeftOut - Whether the target lets a row go without a field: see `waysOut`.
 * @param renamed - The fields `--map` renames on the object, by source name.
 * @param row - The row as sent and as read: matched on fields empty in both,
 *   it is told so, and is offered to leave none out.
 */
export function matchedOnTheRunsOwnNote(
  objectApiName: string,
  fields: readonly string[],
  drawn: ReadonlySet<string> = new Set(),
  mayBeLeftOut?: (field: string) => boolean,
  renamed?: Readonly<Record<string, string>>,
  row?: Pick<RowWritten, 'payload' | 'read'>,
): string {
  if (row && holdsNoneOf(fields, row)) {
    return (
      "Not linked to the record the target names: the target's duplicate rule matched the row " +
      `on ${namedFields(fields)}, which it holds no value in, so that record may be any other ` +
      "that holds none. To have it written as a new record, turn the target's duplicate rule " +
      'off while the run writes, or have its matching rule match no blank field.'
    );
  }
  return (
    "Not linked to the record the target names: the target's duplicate rule matched the row " +
    `on ${namedFields(fields)}, which the run wrote itself, a value of its own or none, so ` +
    "that record may be another person's; a row is linked only by fields written as read. " +
    waysOut(objectApiName, fields, { byRule: true, drawn, mayBeLeftOut, renamed })
  );
}

/**
 * What a row a duplicate rule refused without saying the fields it matched
 * says of it, when the run anonymized or cut some of the row's fields.
 *
 * @param mayBeLeftOut - Whether the target lets a row go without a field: see `waysOut`.
 * @param renamed - The fields `--map` renames on the object, by source name.
 */
export function uncheckedRuleMatchNote(
  objectApiName: string,
  fields: readonly string[],
  mayBeLeftOut?: (field: string) => boolean,
  renamed?: Readonly<Record<string, string>>,
): string {
  return (
    "Not linked to the record the target names: the target's duplicate rule did not say which " +
    `fields it matched the row on, and the run anonymized or cut ${namedFields(fields)}, ` +
    'which that record may hold by chance; a row is linked only by fields written as read. ' +
    waysOut(objectApiName, fields, { byRule: true, mayBeLeftOut, renamed })
  );
}

/**
 * Whether the target lets a row go without a field, from its describe of the
 * object: optional, or given a default. Undefined without a describe.
 */
export function mayBeLeftOutOf(
  targetFields:
    | readonly { name: string; nillable?: boolean; defaultedOnCreate?: boolean }[]
    | undefined,
): ((field: string) => boolean) | undefined {
  if (!targetFields) return undefined;
  const optional = new Set(
    targetFields
      .filter((field) => field.nillable === true || field.defaultedOnCreate === true)
      .map((field) => field.name.toLowerCase()),
  );
  return (field) => optional.has(field.toLowerCase());
}
