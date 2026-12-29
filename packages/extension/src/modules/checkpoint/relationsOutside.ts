/**
 * The relations between contacts and other accounts (`AccountContactRelation`)
 * that hold an account a rewind deletes, or that a rewind deletes both ends
 * of, where its checkpoint does not hold those contacts, or those relations:
 * `rewindRelations.ts` tells which are deleted first, as it does of those a
 * checkpoint holds.
 *
 * Read only from a checkpoint's own changes, they were not known: a rewind of
 * accounts alone, told that the contacts made since under them may go too,
 * sent an account one of those contacts held a relation to another account
 * from, Salesforce refused it, its second try too, and the rewind had written
 * nothing. Nobody had been told that such a relation goes for good.
 */

import type { CheckpointObject, RewindDiff } from '@sandforge/shared';

import { ACCOUNT, ACCOUNT_CONTACT_RELATION, CONTACT } from '../../core/common/platformRecords.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { CheckpointDescribe } from './checkpointFields.js';
import type { CompositeReader, OrgRow } from './compositeQueries.js';
import { readStreams, type ObjectRead } from './orgStreams.js';
import type { ActAccess } from './rewindAccess.js';

/** A relation of a contact to another account than its own, as the org holds it now. */
export interface OutsideRelation {
  id: string;
  contact: string;
  account: string;
  /**
   * The contact's own account, of a contact the checkpoint does not hold: it
   * goes to the recycle bin with it. Absent for one the checkpoint holds,
   * whose own changes tell whether it goes.
   */
  own?: string;
}

/** What {@link relationsOutside} reads from. */
export interface RelationsOutsideInput {
  reader: CompositeReader;
  access: Pick<ActAccess, 'unseenOf'>;
  /** The checkpoint's objects: which of a contact and a relation it holds. */
  objects: ReadonlyArray<Pick<CheckpointObject, 'objectApiName'>>;
  /** The org's describe of an account. */
  account: CheckpointDescribe;
  /** The accounts the rewind deletes, a chunk of ids at a time. */
  accounts: AsyncIterable<readonly string[]>;
  /**
   * From when a contact made since goes along with its account, in
   * milliseconds, and until when it may have changed: the deletion keeps the
   * account of any other, and every relation of its contacts with it.
   */
  goesAlong: { createdFrom: number; changedBy: number };
  signal?: AbortSignal;
}

/** Whether a checkpoint of `objects` leaves relations of the org's contacts to be read. */
function toRead(input: RelationsOutsideInput): boolean {
  const held = new Set(input.objects.map(({ objectApiName }) => objectApiName));
  if (held.has(CONTACT) && held.has(ACCOUNT_CONTACT_RELATION)) return false;
  // An org without Contacts to Multiple Accounts has no such object.
  return (input.account.childRelationships ?? []).some(
    ({ childSObject }) => childSObject === ACCOUNT_CONTACT_RELATION,
  );
}

const keyOf = (id: unknown): string | undefined =>
  typeof id === 'string' && id.length >= 15 ? id.slice(0, 15) : undefined;

const msOf = (date: unknown): number => (typeof date === 'string' ? Date.parse(date) : Number.NaN);

/**
 * The relations to other accounts of the contacts under the accounts a rewind
 * deletes, when its checkpoint does not hold the contacts, or the relations;
 * and, of the contacts it holds, those that name such an account from under
 * another, whose contact the rewind may delete on its own.
 * Those of an account whose deletion a contact of it stops are left out: it
 * stays, and they with it.
 *
 * Of an object the user is not proven to see whole, what the org refuses to
 * give is left out too, as what such a deletion takes along is
 * (`outsideOf`): the diff names the object as out of sight.
 *
 * @throws When the org would not give the contacts, or their relations.
 */
export async function relationsOutside(input: RelationsOutsideInput): Promise<OutsideRelation[]> {
  if (!toRead(input)) return [];
  const { createdFrom, changedBy } = input.goesAlong;
  const contactsHeld = input.objects.some(({ objectApiName }) => objectApiName === CONTACT);
  /** By key, the account of each contact read; and, by the account's, the contacts it keeps for. */
  const ownOf = new Map<string, string>();
  const staying = new Set<string>();
  const relations: OutsideRelation[] = [];
  const told = new Set<string>();
  let unseen: ReadonlySet<string> | undefined;
  const read = async (
    objectApiName: string,
    ids: readonly string[],
    soqlOf: (list: string) => string,
    take: (row: OrgRow) => void,
  ): Promise<void> => {
    const reads = idLists(ids).map((list): ObjectRead => ({
      objectApiName,
      soql: soqlOf(list),
      scanAll: false,
    }));
    const outcomes = await readStreams(
      input.reader,
      reads,
      (_, rows) => rows.forEach(take),
      input.signal,
    );
    for (const outcome of outcomes) {
      if (outcome.read) continue;
      unseen ??= new Set(await input.access.unseenOf([CONTACT, ACCOUNT_CONTACT_RELATION]));
      if (unseen.has(objectApiName)) continue;
      throw new Error(
        `The relations of the ${ACCOUNT} records' contacts to other accounts could not be read ` +
          `(${objectApiName}): ${outcome.reason}`,
      );
    }
  };
  for await (const accounts of input.accounts) {
    const contacts: string[] = [];
    await read(
      CONTACT,
      accounts,
      (list) =>
        `SELECT Id, AccountId, CreatedDate, LastModifiedDate FROM ${CONTACT} ` +
        `WHERE AccountId IN (${list})`,
      (row) => {
        const contact = keyOf(row.Id);
        const own = keyOf(row.AccountId);
        if (contact === undefined || own === undefined) return;
        contacts.push(String(row.Id));
        ownOf.set(contact, own);
        const along =
          msOf(row.CreatedDate) >= createdFrom && msOf(row.LastModifiedDate) <= changedBy;
        if (!contactsHeld && !along) staying.add(own);
      },
    );
    await read(
      ACCOUNT_CONTACT_RELATION,
      contacts,
      (list) =>
        `SELECT Id, ContactId, AccountId FROM ${ACCOUNT_CONTACT_RELATION} ` +
        `WHERE ContactId IN (${list}) AND IsDirect = false`,
      (row) => {
        const contact = keyOf(row.ContactId);
        const account = keyOf(row.AccountId);
        const own = contact === undefined ? undefined : ownOf.get(contact);
        if (contact === undefined || account === undefined || own === undefined) return;
        if (account === own) return;
        told.add(String(row.Id));
        relations.push({
          id: String(row.Id),
          contact,
          account,
          ...(contactsHeld ? {} : { own }),
        });
      },
    );
    if (!contactsHeld) continue;
    await read(
      ACCOUNT_CONTACT_RELATION,
      accounts,
      (list) =>
        `SELECT Id, ContactId, AccountId FROM ${ACCOUNT_CONTACT_RELATION} ` +
        `WHERE AccountId IN (${list}) AND IsDirect = false`,
      (row) => {
        const contact = keyOf(row.ContactId);
        const account = keyOf(row.AccountId);
        if (contact === undefined || account === undefined || told.has(String(row.Id))) return;
        told.add(String(row.Id));
        relations.push({ id: String(row.Id), contact, account });
      },
    );
  }
  return relations.filter(({ own }) => own === undefined || !staying.has(own));
}

/**
 * The records of an object outside the checkpoint that a rewind told as
 * `diff` deletes on their own: the relations above, which the diff counts
 * among what Undo couldn't bring back, and nowhere among its objects.
 */
export function deletedOutsideOf(
  diff: Pick<RewindDiff, 'objects'> & Partial<Pick<RewindDiff, 'undoCannot'>>,
): Array<{ objectApiName: string; count: number }> {
  const read = new Set(diff.objects.map(({ objectApiName }) => objectApiName));
  return (diff.undoCannot ?? [])
    .filter(
      ({ objectApiName }) => objectApiName === ACCOUNT_CONTACT_RELATION && !read.has(objectApiName),
    )
    .map(({ objectApiName, count }) => ({ objectApiName, count }));
}

/** The relations {@link relationsOutside} told, as the lines of a preview's folder hold them. */
export async function outsideRelationsIn(lines: AsyncIterable<OrgRow>): Promise<OutsideRelation[]> {
  const relations: OutsideRelation[] = [];
  for await (const { Id: id, contact, account, own } of lines) {
    if (typeof id !== 'string' || typeof contact !== 'string' || typeof account !== 'string') {
      continue;
    }
    relations.push({ id, contact, account, ...(typeof own === 'string' ? { own } : {}) });
  }
  return relations;
}
