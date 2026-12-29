/**
 * An account whose key is empty for the kind of account it is.
 *
 * Salesforce computes the `Name` of a person account and takes none from a
 * write, and a business account holds none of the fields of a person account:
 * the run leaves both out (`leftOutForAccountKind`). Matched on such a field,
 * every account of that kind is refused, and no value put in the source
 * changes it: what does is another key, which these sentences name.
 */

import {
  ACCOUNT,
  isPersonAccountField,
  leftOutForAccountKind,
} from '../../core/common/platformRecords.js';

/** The kind of the accounts a key finds none of. */
export type KeylessKind = 'person' | 'business';

/** Whether a row of an account, as the run writes it, is a person account's: it holds one of its fields. */
function isPersonRow(row: Readonly<Record<string, unknown>>): boolean {
  return Object.entries(row).some(
    ([field, value]) =>
      isPersonAccountField(field) && value !== null && value !== undefined && value !== '',
  );
}

/**
 * The kind of account that leaves a row without `field`, or nothing when the
 * row holds the field, empty or not, or is of another object: an empty value
 * is one the source can be given.
 *
 * @param row - The row as the run writes it, what its kind leaves out gone.
 */
export function kindWithoutField(
  objectApiName: string,
  field: string,
  row: Readonly<Record<string, unknown>>,
): KeylessKind | undefined {
  if (objectApiName !== ACCOUNT || field in row) return undefined;
  const kind = isPersonRow(row) ? 'person' : 'business';
  return leftOutForAccountKind(ACCOUNT, field, kind) ? kind : undefined;
}

/** Why an account of the kind holds no value of the field its key is empty for. */
export function keylessKindReason(kind: KeylessKind): string {
  return kind === 'person'
    ? 'Salesforce computes the Name of a person account'
    : 'Only a person account holds that field, and this one is a business account';
}

/** The key that finds the accounts of the kind, for a run and its simulation alike. */
export function keyForKind(kind: KeylessKind): string {
  const [accounts, filter, key] =
    kind === 'person'
      ? ['person', 'true', 'PersonEmail, or on LastName and FirstName']
      : ['business', 'false', 'Name'];
  return (
    'Match Account on an External ID field, which both kinds of account can hold, or give the ' +
    `${accounts} accounts a configuration of their own, filtered by IsPersonAccount = ${filter} ` +
    `and matched on ${key}.`
  );
}

/** What a simulation says of `count` accounts whose kind holds no value of a field of their key. */
export function keylessKindNote(kind: KeylessKind, count: number, names: string): string {
  const why =
    kind === 'person'
      ? `are person accounts, whose Name Salesforce computes, and hold none in their key (${names})`
      : `are business accounts, and their key (${names}) has a field only a person account holds`;
  return (
    `${count} record(s) ${why}: MATCH_KEY_EMPTY, no record of the target can be found by it. ` +
    keyForKind(kind)
  );
}
