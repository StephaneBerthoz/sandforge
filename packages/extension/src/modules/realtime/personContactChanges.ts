/**
 * The changes of the contacts of person accounts.
 *
 * In an org with person accounts, the platform writes the contact of one with
 * its account, and names it there (`PersonContactId`). A session may change
 * such a contact, and neither create nor delete it: sent as a record of its
 * own, on a real org, a Sync had each refused, "Cannot select a person
 * account". So a change of one that the plan's key finds no record for goes,
 * by an update, to the contact the target holds with the copy of its account;
 * and the deletion of one is its account's.
 */

import { sanitizeSoqlObjectName } from '@sandforge/shared';
import {
  ACCOUNT,
  CONTACT,
  PERSON_ACCOUNT_FLAG,
  PERSON_CONTACT_FIELD,
  isPersonAccountRow,
} from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import type { OrgReader } from './RealtimeApplier.js';

type Row = Record<string, unknown>;

/** The lookup of a contact at its account. */
const ACCOUNT_FIELD = 'AccountId';

/** The ids one read names, as the other reads of a session. */
const READ_CHUNK = 200;

/** Of such a contact, what its account holds: a change of it is the account's. */
export const HELD_BY_ITS_ACCOUNT: ReadonlySet<string> = new Set([
  ACCOUNT_FIELD,
  'OwnerId',
  'RecordTypeId',
]);

/** Whether the changes of an object may be of such contacts, by what the target describes. */
export function mayBePersonContacts(
  objectApiName: string,
  targetFields: { has(field: string): boolean },
): boolean {
  return objectApiName === CONTACT && targetFields.has(PERSON_ACCOUNT_FLAG);
}

/** How the target's copy of an account is found: by the plan the session writes accounts with. */
export interface AccountKey {
  readonly keyField: string;
  readonly keySource: string;
}

/** The contact the target holds with a person account's copy, or why it holds none. */
export type PersonContactMet = { readonly row: Row } | { readonly error: string };

const LEFT_TO_ITS_ACCOUNT =
  'This is the contact of a person account, which the platform writes with its account and never ' +
  'by itself';

/** Why the target holds no such contact, and what brings it. */
function noAccount(watched: boolean): string {
  return watched
    ? `${LEFT_TO_ITS_ACCOUNT}: the target does not hold that account. The change of the account ` +
        'says why; once it is written, a Sync run brings this one.'
    : `${LEFT_TO_ITS_ACCOUNT}: the target does not hold that account. Tick Auto-Sync for Account ` +
        'too, matched by an external id: the contact comes with it.';
}

/** Why the deletion of such a contact is not sent: the platform deletes it with its account. */
export const DELETED_WITH_ITS_ACCOUNT =
  'This is the contact of a person account, which the platform deletes with its account and never ' +
  'by itself, and the target still holds that account. Have the session apply the deletions of ' +
  'Account too, or delete the account in the target.';

const chunksOf = <T>(all: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(all.length / READ_CHUNK) }, (_, at) =>
    all.slice(at * READ_CHUNK, (at + 1) * READ_CHUNK),
  );
const literal = (value: unknown): string =>
  typeof value === 'number' ? String(value) : `'${sanitizeSoqlValue(String(value))}'`;
const isBlank = (value: unknown): boolean => value === undefined || value === null || value === '';
/** A key as the org compares it: a text whatever its case. */
const keyOf = (value: unknown): string => String(value).toLowerCase();

/** The rows of an object whose `field` holds one of `values`. */
async function rowsBy(
  org: OrgReader,
  objectApiName: string,
  field: string,
  values: readonly unknown[],
  select: readonly string[],
): Promise<Row[]> {
  const columns = [...new Set(['Id', field, ...select])].map(assertSoqlIdentifier).join(', ');
  const rows: Row[] = [];
  for (const some of chunksOf([...new Set(values)])) {
    rows.push(
      ...(await org.query(
        `SELECT ${columns} FROM ${sanitizeSoqlObjectName(objectApiName)} ` +
          `WHERE ${field} IN (${some.map(literal).join(', ')})`,
      )),
    );
  }
  return rows;
}

/**
 * Of the changes of contacts the plan's key finds no record for, those of
 * person accounts, by the source record's id, each with the contact the
 * target holds with the copy of its account.
 *
 * A change says whether it is one, or the source does. A source whose user
 * may not read it says nothing: its contacts go as any, and the target
 * answers.
 *
 * @param input.accountKey - How the session finds the copy of an account;
 *   absent when it writes none, and the account is then looked for by its id.
 * @param input.fields - What to read of each contact of the target.
 */
export async function personContactsMet(input: {
  changes: ReadonlyArray<{ readonly recordId: string; readonly values: Readonly<Row> }>;
  source: OrgReader;
  target: OrgReader;
  accountKey?: AccountKey;
  fields: readonly string[];
}): Promise<Map<string, PersonContactMet>> {
  const { changes, source, target, accountKey } = input;
  const met = new Map<string, PersonContactMet>();
  /** The account of each contact that is of a person account. */
  const accountOf = new Map<string, unknown>();
  const unsaid: string[] = [];
  for (const { recordId, values } of changes) {
    const flag = values[PERSON_ACCOUNT_FLAG];
    if (isBlank(flag) || (isPersonAccountRow(values) && isBlank(values[ACCOUNT_FIELD]))) {
      unsaid.push(recordId);
    } else if (isPersonAccountRow(values)) accountOf.set(recordId, values[ACCOUNT_FIELD]);
  }
  if (unsaid.length > 0) {
    const read = await rowsBy(source, CONTACT, 'Id', unsaid, [
      PERSON_ACCOUNT_FLAG,
      ACCOUNT_FIELD,
    ]).catch((): Row[] => []);
    for (const row of read) {
      if (isPersonAccountRow(row)) accountOf.set(String(row['Id']), row[ACCOUNT_FIELD]);
    }
  }
  if (accountOf.size === 0) return met;

  const { keyField, keySource } = accountKey ?? { keyField: 'Id', keySource: 'Id' };
  const accounts = [...accountOf.values()].filter((id) => !isBlank(id));
  /** What the copy of each account is found by, by the account's own id. */
  const keys = new Map<string, unknown>(accounts.map((id) => [String(id), id]));
  if (keySource !== 'Id') {
    keys.clear();
    for (const row of await rowsBy(source, ACCOUNT, 'Id', accounts, [keySource])) {
      if (!isBlank(row[keySource])) keys.set(String(row['Id']), row[keySource]);
    }
  }
  const copies = new Map<string, Row[]>();
  for (const row of await rowsBy(
    target,
    ACCOUNT,
    keyField,
    [...keys.values()],
    [PERSON_CONTACT_FIELD],
  )) {
    const key = keyOf(row[keyField]);
    copies.set(key, [...(copies.get(key) ?? []), row]);
  }
  const contactOf = new Map<string, unknown>();
  for (const [recordId, account] of accountOf) {
    const key = keys.get(String(account));
    const held = key === undefined ? [] : (copies.get(keyOf(key)) ?? []);
    if (held.length > 1) {
      met.set(recordId, {
        error: `${LEFT_TO_ITS_ACCOUNT}: ${held.length} records of Account in the target have ${keyField} = ${String(key)}.`,
      });
    } else if (held.length === 1 && isBlank(held[0][PERSON_CONTACT_FIELD])) {
      // Taken there as a business account: its contact is a contact as any.
      continue;
    } else if (held.length === 1) contactOf.set(recordId, held[0][PERSON_CONTACT_FIELD]);
    else met.set(recordId, { error: noAccount(accountKey !== undefined) });
  }
  const contacts = new Map(
    (await rowsBy(target, CONTACT, 'Id', [...contactOf.values()], input.fields)).map((row) => [
      String(row['Id']),
      row,
    ]),
  );
  for (const [recordId, contact] of contactOf) {
    const row = contacts.get(String(contact));
    met.set(recordId, row ? { row } : { error: noAccount(accountKey !== undefined) });
  }
  return met;
}

/**
 * Of the records a session just wrote, what else the platform changed with
 * them: the contact of a person account with the account, and the account
 * with the contact. Its own write is no edit of the target's.
 *
 * @returns The query that reads their last edits, or nothing for another object.
 */
export function changedBesideSoql(
  objectApiName: string,
  ids: readonly string[],
): string | undefined {
  const list = ids.map(literal).join(', ');
  if (objectApiName === ACCOUNT) {
    return `SELECT Id, LastModifiedDate FROM ${CONTACT} WHERE ${PERSON_ACCOUNT_FLAG} = true AND ${ACCOUNT_FIELD} IN (${list})`;
  }
  if (objectApiName === CONTACT) {
    return `SELECT Id, LastModifiedDate FROM ${ACCOUNT} WHERE ${PERSON_CONTACT_FIELD} IN (${list})`;
  }
  return undefined;
}
