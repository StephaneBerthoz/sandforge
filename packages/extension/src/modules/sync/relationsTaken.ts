/**
 * The relations of contacts to other accounts that go with the accounts and
 * the contacts a run deletes (`AccountContactRelation`, in an org with
 * Contacts to Multiple Accounts).
 *
 * A person relates a contact to a second account by hand: no deletion of the
 * source names that relation, and the platform deletes it with the contact as
 * with either account. The recycle bin gives it back with the one it went
 * with, and with no other: never once both its ends are deleted, nor deleted
 * on its own, as Salesforce asks before it deletes the account of a contact
 * related to another (`contactRelations.ts`). The run that took one so said
 * nothing of it, and its removal ended on a success without it.
 *
 * So they are read before the first delete, with what they hold: a relation
 * is a contact, an account, a role and dates, which the removal of the run
 * can make again (`relationsMadeAgain.ts`), under a new id.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ACCOUNT, ACCOUNT_CONTACT_RELATION, CONTACT } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { RecordTies } from './deletionTies.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** A relation of a contact to an account that is not its own, before it goes. */
export interface RelationTaken {
  ties: RecordTies;
  /** What it holds: its id, its contact, its account, and every other field a user may give it. */
  record: Record<string, unknown>;
}

/** What the relations are read with. */
export interface RelationReads {
  describe?: (objectApiName: string) => Promise<Pick<TargetWriteFields, 'deletedWith' | 'fields'>>;
  query?: (soql: string) => Promise<readonly unknown[]>;
  signal?: AbortSignal;
}

/** What {@link relationsTaken} read: with `unread`, why some could not be. */
export interface RelationsRead {
  relations: RelationTaken[];
  unread?: string;
}

const keyOf = (id: string): string => id.slice(0, 15);

/**
 * The relations to other accounts that go with `going`, the records a run is
 * to delete: those of its contacts, those of the contacts that go with an
 * account it deletes something else under, and those at its accounts. None in
 * an org whose accounts hold none.
 *
 * One of a contact that goes with its own account may keep the org from
 * deleting that account (`mayRefuse`): the run then deletes it first.
 */
export async function relationsTaken(
  going: readonly RecordTies[],
  { describe, query, signal }: RelationReads,
): Promise<RelationsRead> {
  const of = (objectApiName: string): string[] =>
    going.filter((record) => record.objectApiName === objectApiName).map(({ id }) => id);
  const accounts = of(ACCOUNT);
  const contacts = of(CONTACT);
  if (!query || accounts.length + contacts.length === 0) return { relations: [] };
  const relations = new Map<string, RelationTaken>();
  try {
    const { deletedWith } = (await describe?.(ACCOUNT)) ?? {};
    if (!deletedWith?.has(`${ACCOUNT_CONTACT_RELATION}.AccountId`)) return { relations: [] };
    const holds = new Set(going.flatMap((record) => [...record.goesWith]));
    const holding = accounts.filter((id) => holds.has(keyOf(id)));
    /** The account of each contact that goes with it. */
    const own = new Map<string, string>();
    const leaving = new Map(contacts.map((id) => [keyOf(id), id]));
    for (const list of idLists(holding)) {
      if (signal?.aborted) return { relations: [] };
      const rows = await query(`SELECT Id, AccountId FROM ${CONTACT} WHERE AccountId IN (${list})`);
      for (const { Id: id, AccountId: account } of rows as Array<Record<string, unknown>>) {
        if (typeof id !== 'string' || typeof account !== 'string') continue;
        own.set(keyOf(id), account);
        leaving.set(keyOf(id), id);
      }
    }
    const { fields = [] } = (await describe?.(ACCOUNT_CONTACT_RELATION)) ?? {};
    const columns = new Set([
      'Id',
      'ContactId',
      'AccountId',
      ...fields
        .filter(({ queryable, createable, type }) => queryable && createable && type !== 'base64')
        .map(({ name }) => name),
    ]);
    const select =
      `SELECT ${[...columns].map((column) => assertSoqlIdentifier(column)).join(', ')} ` +
      `FROM ${ACCOUNT_CONTACT_RELATION} WHERE IsDirect = false AND`;
    const asked = [
      ...idLists([...leaving.values()]).map((list) => `ContactId IN (${list})`),
      ...idLists(accounts).map((list) => `AccountId IN (${list})`),
    ];
    for (const where of asked) {
      if (signal?.aborted) break;
      for (const row of (await query(`${select} ${where}`)) as Array<Record<string, unknown>>) {
        const { Id: id, ContactId: contact, AccountId: account } = row;
        if (typeof id !== 'string' || typeof contact !== 'string' || typeof account !== 'string') {
          continue;
        }
        const theirs = own.get(keyOf(contact));
        relations.set(keyOf(id), {
          ties: {
            id,
            objectApiName: ACCOUNT_CONTACT_RELATION,
            goesWith: new Set(
              [contact, account, ...(theirs === undefined ? [] : [theirs])].map(keyOf),
            ),
            keeps: new Set(),
            mayRefuse: theirs !== undefined,
            onlyWithAnother: true,
            unnamed: true,
          },
          record: Object.fromEntries([...columns].map((column) => [column, row[column] ?? null])),
        });
      }
    }
    return { relations: [...relations.values()] };
  } catch (err: unknown) {
    return { relations: [...relations.values()], unread: extractErrorMessage(err) };
  }
}
