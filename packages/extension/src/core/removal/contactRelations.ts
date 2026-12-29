/**
 * The relations of an account's own contacts to other accounts
 * (`AccountContactRelation`, in an org with Contacts to Multiple Accounts).
 * Salesforce refuses the delete of an account while one of its contacts holds
 * one: "You can't delete this account because one or more of its direct
 * contacts are related to other accounts. Remove the indirect relationships,
 * then try deleting the account again."
 *
 * A removal that sends a run's contacts before their accounts never met it:
 * a contact's delete takes all its relations along. One that takes along
 * contacts it does not send — added since under an account of the run and
 * taken with it as asked, or come back with an account a rewind brought
 * back — did, and left the account.
 *
 * Such a relation is deleted for good: Salesforce undeletes none on its own,
 * nor with an account deleted after it. So none is until the org refused the
 * account for it ({@link refusedForRelations}): an account it refuses for
 * another record keeps the relations of its contacts.
 */

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import type { LimitSplitting } from '../common/governorLimit.js';
import { ACCOUNT_CONTACT_RELATION, CONTACT } from '../common/platformRecords.js';
import { idLists } from '../../modules/dataops/RecordRemoval.js';
import { sendDeletes, type DeleteMode, type DeletionOrg } from './deleteRecords.js';

/** A relation of a contact to another account than its own. */
export interface HoldingRelation {
  id: string;
  /** The account it holds, the contact's own. */
  own: string;
  contact: string;
  /** The contact's last name, by which Salesforce names it. Absent when the user does not see it. */
  lastName?: string;
  /** The account it leads to. */
  account: string;
}

type RelationsOrg = Pick<DeletionOrg, 'destroy' | 'query' | 'bulkDestroy' | 'bulkHardDestroy'>;

/** The rows asked of the org at a time. */
const ROWS_PER_READ = 2_000;

/** Every row of `select … where`, one read after the other by id; undefined once stopped. */
export async function everyRow(
  org: { query(soql: string): Promise<{ records: unknown[]; totalSize?: number }> },
  select: string,
  where: string,
  stopped: () => boolean,
): Promise<Array<Record<string, unknown>> | undefined> {
  const rows: Array<Record<string, unknown>> = [];
  let after = '';
  for (;;) {
    if (stopped()) return undefined;
    const { records, totalSize } = await org.query(
      `${select} WHERE ${where}${after} ORDER BY Id LIMIT ${ROWS_PER_READ}`,
    );
    for (const row of records) rows.push(row as Record<string, unknown>);
    const last = rows.at(-1)?.Id;
    // The org may answer in a page shorter than it was asked for.
    const more = records.length >= ROWS_PER_READ || records.length < (totalSize ?? 0);
    if (!more || records.length === 0 || typeof last !== 'string') return rows;
    after = ` AND Id > '${last}'`;
  }
}

/**
 * The accounts the contacts `contacts` are related to beside their own, one
 * entry a relation; undefined once stopped.
 *
 * @throws When the org would not give their relations.
 */
export async function relationsToOthers(
  org: Pick<DeletionOrg, 'query'>,
  contacts: readonly string[],
  stopped: () => boolean,
): Promise<Array<{ id: string; contact: string; account: string }> | undefined> {
  const relations: Array<{ id: string; contact: string; account: string }> = [];
  for (const list of idLists(contacts)) {
    const rows = await everyRow(
      org,
      `SELECT Id, ContactId, AccountId FROM ${ACCOUNT_CONTACT_RELATION}`,
      `IsDirect = false AND ContactId IN (${list})`,
      stopped,
    );
    if (rows === undefined) return undefined;
    for (const { Id: id, ContactId: contact, AccountId: account } of rows) {
      if (typeof id === 'string' && typeof contact === 'string' && typeof account === 'string') {
        relations.push({ id, contact, account });
      }
    }
  }
  return relations;
}

/**
 * The relations to other accounts of the contacts of `accounts`, as the org
 * holds them now, every one of them: read in part, an account would lose some
 * of the relations of its contacts and stay all the same. Undefined once
 * stopped.
 *
 * @throws When the org would not give the contacts, or their relations.
 */
async function relationsHolding(
  org: Pick<DeletionOrg, 'query'>,
  accounts: readonly string[],
  stopped: () => boolean,
): Promise<HoldingRelation[] | undefined> {
  const contacts = new Map<string, { own: string; lastName?: string }>();
  for (const list of idLists(accounts)) {
    const rows = await everyRow(
      org,
      `SELECT Id, LastName, AccountId FROM ${CONTACT}`,
      `AccountId IN (${list})`,
      stopped,
    );
    if (rows === undefined) return undefined;
    for (const { Id: id, LastName: lastName, AccountId: own } of rows) {
      if (typeof id !== 'string' || typeof own !== 'string') continue;
      contacts.set(id, { own, ...(typeof lastName === 'string' ? { lastName } : {}) });
    }
  }
  const relations = await relationsToOthers(org, [...contacts.keys()], stopped);
  return relations?.flatMap((relation): HoldingRelation[] => {
    const of = contacts.get(relation.contact);
    return of === undefined ? [] : [{ ...relation, ...of }];
  });
}

/** What Salesforce says, in English, of an account it refuses for such a relation. */
const REFUSED_FOR_RELATIONS = /related to other accounts/i;
/** How it begins, in English, when another record holds it: a case, an opportunity closed won. */
const REFUSED_FOR_ANOTHER = /\byour attempt to delete\b/i;

/**
 * Whether an account may have been refused for a relation of one of its
 * contacts: the words say so, or do not say, in English, that another record
 * holds it. In another language only its contacts tell: see
 * {@link refusedForRelations}.
 */
export function mayBeForRelations(refusal: string): boolean {
  return REFUSED_FOR_RELATIONS.test(refusal) || !REFUSED_FOR_ANOTHER.test(refusal);
}

/**
 * Whether the org refused an account for one of `relations`, all of its
 * contacts: it says so, or, to a user of another language, names one of those
 * contacts by its last name. An opportunity may bear that name too, which the
 * refusal for an opportunity lists the same way.
 */
export function refusedForRelations(
  refusal: string,
  relations: readonly Pick<HoldingRelation, 'lastName'>[],
): boolean {
  if (relations.length === 0) return false;
  if (REFUSED_FOR_RELATIONS.test(refusal)) return true;
  if (REFUSED_FOR_ANOTHER.test(refusal)) return false;
  const named = new Set(refusal.split(/[:,\n]/).map((part) => part.trim()));
  return relations.some(({ lastName }) => {
    const name = lastName?.trim();
    return name !== undefined && name !== '' && named.has(name);
  });
}

/** An account by the key both lengths of its Id share. */
const keyOf = (id: string): string => id.slice(0, 15);

/** How {@link freeAccounts} goes. */
export interface FreeHooks {
  stopped: () => boolean;
  splitting: LimitSplitting;
  /** To the recycle bin when absent, or for good. */
  mode?: DeleteMode;
  /** Whether a relation to the account `id` is left, to go with that account. */
  left?: (id: string) => boolean;
  /** Told of the relations of each delete the org took, once it answered. */
  onDeleted: (relations: readonly HoldingRelation[]) => void;
  /** Told why some could not be read or deleted, in the org's words. */
  say: (reason: string) => void;
}

/**
 * Delete the relations that hold the accounts of `refused` — by id, each with
 * the org's words — that it refused for one: all of an account's, but those
 * `left` keeps. None is deleted before every one was read, nor when some
 * could not be.
 *
 * @returns The accounts one of whose relations went, to send again; and
 *   whether it was stopped part way.
 */
export async function freeAccounts(
  org: RelationsOrg,
  refused: ReadonlyMap<string, string>,
  hooks: FreeHooks,
): Promise<{ freed: string[]; stopped: boolean }> {
  let holding: HoldingRelation[] | undefined;
  try {
    holding = await relationsHolding(org, [...refused.keys()], hooks.stopped);
  } catch (err: unknown) {
    hooks.say(
      `Relations of its contacts to other accounts could not be read: ${extractErrorMessage(err)}`,
    );
    return { freed: [], stopped: false };
  }
  if (holding === undefined) return { freed: [], stopped: true };
  const byAccount = new Map<string, HoldingRelation[]>();
  for (const relation of holding) {
    const key = keyOf(relation.own);
    const held = byAccount.get(key);
    if (held) held.push(relation);
    else byAccount.set(key, [relation]);
  }
  const relations = new Map<string, HoldingRelation>();
  for (const [id, refusal] of refused) {
    const held = byAccount.get(keyOf(id)) ?? [];
    if (!refusedForRelations(refusal, held)) continue;
    for (const relation of held) {
      if (hooks.left?.(relation.account) !== true) relations.set(relation.id, relation);
    }
  }
  if (relations.size === 0) return { freed: [], stopped: false };
  const freed = new Set<string>();
  const { stopped } = await sendDeletes(org, ACCOUNT_CONTACT_RELATION, [...relations.keys()], {
    stopped: hooks.stopped,
    splitting: hooks.splitting,
    ...(hooks.mode ? { mode: hooks.mode } : {}),
    settle: (sent, outcomes) => {
      const gone: HoldingRelation[] = [];
      sent.forEach((id, at) => {
        const answer = outcomes[at];
        const relation = relations.get(id);
        if (answer.kind === 'refused') {
          hooks.say(
            `Relations of its contacts to other accounts could not be deleted: ${answer.reason}`,
          );
        } else if (relation) {
          freed.add(keyOf(relation.own));
          if (answer.kind === 'deleted') gone.push(relation);
        }
      });
      if (gone.length > 0) hooks.onDeleted(gone);
    },
  });
  return { freed: [...refused.keys()].filter((id) => freed.has(keyOf(id))), stopped };
}
