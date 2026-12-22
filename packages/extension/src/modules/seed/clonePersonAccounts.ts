/**
 * What a clone from another org does with person accounts: which fields each
 * account goes in with, and which contacts are the platform's to write.
 */

import {
  ACCOUNT,
  CONTACT,
  PERSON_ACCOUNT_FLAG,
  PERSON_CONTACT_FIELD,
  accountKindOf,
  isPersonAccountRow,
  leftOutForAccountKind,
  personContactsOfAccounts,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';

/** A describe, as much as this module reads of it. */
interface Described {
  readonly fields: ReadonlyArray<{ readonly name: string }>;
}

/**
 * The flag that tells a person account's row, when the source holds it for
 * this object. No record is created with it, so the reader does not ask for
 * it with the rest; it is read for the clone alone, never written.
 */
export function personAccountFlagOf(objectApiName: string, source: Described): string[] {
  if (objectApiName !== ACCOUNT && objectApiName !== CONTACT) return [];
  return source.fields.some((field) => field.name === PERSON_ACCOUNT_FLAG)
    ? [PERSON_ACCOUNT_FLAG]
    : [];
}

/**
 * Whether an org has person accounts, from its describe of the account or the
 * contact; false for one that was not read.
 */
export function holdsPersonAccounts(described: Described | undefined): boolean {
  return (described?.fields ?? []).some(
    (field) => field.name === PERSON_ACCOUNT_FLAG || field.name === PERSON_CONTACT_FIELD,
  );
}

/**
 * Take out of an account's payload the fields its kind cannot hold, as Forge,
 * Sync and Autopilot do. Every account of an org with person accounts was
 * sent with the fields of both kinds, and the target refused all of them:
 * "bad field names on insert/update call" for the business ones, "Unable to
 * create/update fields: Name" for the others. A target without person
 * accounts takes a person account as a business one, under its name.
 *
 * @param row - The account as the source holds it, its flag included.
 */
export function leaveOutForAccountKind(
  objectApiName: string,
  row: Readonly<Record<string, unknown>>,
  payload: Record<string, unknown>,
  target: Described | undefined,
): void {
  if (objectApiName !== ACCOUNT) return;
  const kind = accountKindOf({ ...row }, !holdsPersonAccounts(target));
  for (const field of Object.keys(payload)) {
    if (leftOutForAccountKind(objectApiName, field, kind)) delete payload[field];
  }
}

/** What becomes of the contacts of person accounts, by their source id. */
export interface PersonContactsFound {
  /** Those the platform wrote with their account: the contact it wrote, in the target. */
  linked: Map<string, string>;
  /** Those not sent, with why and what to do. */
  heldBack: Map<string, string>;
}

/**
 * Of the contacts read, those of a person account: the platform writes each
 * with its account and takes no other, so they are linked to the one it wrote
 * and never sent. An account the target holds as a business one has none, and
 * its contact goes as any other, as every one does into an org without person
 * accounts.
 *
 * An account the clone does not write is looked for under the id the source
 * gave it: two sandboxes of one org hold it alike. Not found, its contact is
 * held back, and so are all of them when the target cannot be asked: sent,
 * each would stand as a contact of its own.
 *
 * @param copied - The objects of the clone: one that copies Account and did not
 *   write the account had it refused or filtered out, and adding Account would
 *   change nothing.
 * @param writtenAs - The target's id of a source record the clone wrote or linked.
 */
export async function personContactsOfTheClone(input: {
  objectApiName: string;
  rows: readonly Record<string, unknown>[];
  target: Described | undefined;
  copied: ReadonlySet<string>;
  writtenAs: (sourceId: string) => string | undefined;
  query: SoqlQuery;
}): Promise<PersonContactsFound> {
  const found: PersonContactsFound = { linked: new Map(), heldBack: new Map() };
  if (input.objectApiName !== CONTACT || !holdsPersonAccounts(input.target)) return found;
  const persons = input.rows.flatMap((row) => {
    const id = row['Id'];
    if (typeof id !== 'string' || !isPersonAccountRow({ ...row })) return [];
    const account = typeof row['AccountId'] === 'string' ? row['AccountId'] : '';
    const written = input.writtenAs(account);
    return [{ id, account: written ?? account, written: written !== undefined }];
  });
  const asked = [...new Set(persons.map((person) => person.account))].filter((id) => id !== '');
  if (persons.length === 0) return found;

  let contacts: Map<string, string>;
  try {
    contacts = await personContactsOfAccounts(input.query, asked);
  } catch (err: unknown) {
    const why = extractErrorMessage(err);
    for (const { id } of persons) found.heldBack.set(id, contactNotLookedUp(why));
    return found;
  }
  const notWritten = input.copied.has(ACCOUNT)
    ? ACCOUNT_NOT_WRITTEN_BY_THE_CLONE
    : ACCOUNT_NOT_COPIED;
  for (const { id, account, written } of persons) {
    const contact = contacts.get(account);
    if (contact !== undefined) found.linked.set(id, contact);
    else if (!written) found.heldBack.set(id, notWritten);
  }
  return found;
}

/** Why a person account's contact is not sent when the clone does not copy Account. */
const ACCOUNT_NOT_COPIED =
  'PERSON_ACCOUNT_NOT_WRITTEN: this is the contact of a person account that is not in the ' +
  'target. Salesforce creates it with its account and takes no copy of it alone. Add Account to ' +
  'the clone, with a filter that keeps that account, and preview again.';

/** Why it is not sent when the clone copies Account and did not write that account. */
const ACCOUNT_NOT_WRITTEN_BY_THE_CLONE =
  'PERSON_ACCOUNT_NOT_WRITTEN: this is the contact of a person account this clone did not ' +
  'write. Salesforce creates it with its account and takes no copy of it alone. Under Account, ' +
  'these results say why the account was not written; if they do not name it, the filter on ' +
  'Account left it out. Correct that, click Remove what this run created, then run the clone again.';

/** Why no contact of a person account is sent when the target could not be asked. */
const contactNotLookedUp = (why: string): string =>
  'PERSON_CONTACT_NOT_LOOKED_UP: this is the contact of a person account, which Salesforce ' +
  `creates with its account, and the one in the target could not be looked up (${why}). Sent, it ` +
  'would stand beside it as a second contact. Click Remove what this run created, then run the ' +
  'clone again.';
