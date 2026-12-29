/**
 * The accounts the org refused an emptying for the relation of one of their
 * contacts to another account, made ready to go: the emptying reads neither
 * what hangs from a record nor what it takes along, and met that refusal on
 * every account whose contact worked for another one too. Two accounts whose
 * contacts are related each to the other then stayed for good, each waiting
 * for the other.
 *
 * The relations go first, as Salesforce asks, once it refused the accounts
 * for them and never before ({@link freeAccounts}). None is lost for it: the
 * contact goes with its account, and the relation with them, and Salesforce
 * brings back no relation whose contact and account both went.
 *
 * What the emptying does not delete keeps some accounts — a case under one,
 * an opportunity closed won —, and which of its reasons the org says first of
 * an account it refuses for two is not known: such an account stays, and so
 * do its contacts and every relation of theirs. So the accounts are asked for
 * by what the dry run counted as blocking, before any relation goes, and
 * none goes when that could not be read.
 */

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import type { LimitSplitting } from '../common/governorLimit.js';
import { ACCOUNT, CONTACT } from '../common/platformRecords.js';
import { assertSoqlIdentifier } from '../common/soqlValidator.js';
import { idLists } from '../../modules/dataops/RecordRemoval.js';
import { everyRow, freeAccounts, mayBeForRelations } from './contactRelations.js';
import type { DeleteMode, DeletionOrg } from './deleteRecords.js';

/** Records an emptying leaves whose lookup keeps the account, or the contact, they name. */
export interface AccountHolder {
  objectApiName: string;
  field: string;
  /** What `field` names: an account, or a contact, which keeps its account. */
  parent: string;
  /** Those of its records that keep it, as a condition; every one when absent. */
  rows?: string;
}

/** How {@link readyRelatedAccounts} goes. */
export interface RelatedAccountsHooks {
  heldBy: readonly AccountHolder[];
  mode: DeleteMode;
  stopped: () => boolean;
  splitting: LimitSplitting;
  /** Told how many relations each delete took. */
  onDeleted: (relations: number) => void;
  /** Told why some could not be read or deleted, in the org's words. */
  say: (reason: string) => void;
}

/** The key both lengths of an id share. */
const keyOf = (id: string): string => id.slice(0, 15);

/** Those of `accounts` a record of `heldBy` keeps, by key; undefined once stopped. */
async function keptAccounts(
  org: Pick<DeletionOrg, 'query'>,
  accounts: readonly string[],
  heldBy: readonly AccountHolder[],
  stopped: () => boolean,
): Promise<Set<string> | undefined> {
  const kept = new Set<string>();
  for (const { objectApiName, field, parent, rows } of heldBy) {
    const names =
      `Id IN (SELECT ${assertSoqlIdentifier(field)} FROM ${assertSoqlIdentifier(objectApiName)}` +
      `${rows !== undefined ? ` WHERE ${rows}` : ''})`;
    for (const list of idLists(accounts)) {
      const rowsKept =
        parent === CONTACT
          ? await everyRow(
              org,
              `SELECT Id, AccountId FROM ${CONTACT}`,
              `AccountId IN (${list}) AND ${names}`,
              stopped,
            )
          : await everyRow(
              org,
              `SELECT Id FROM ${ACCOUNT}`,
              `Id IN (${list}) AND ${names}`,
              stopped,
            );
      if (rowsKept === undefined) return undefined;
      for (const { Id: id, AccountId: of } of rowsKept) {
        const account = parent === CONTACT ? of : id;
        if (typeof account === 'string') kept.add(keyOf(account));
      }
    }
  }
  return kept;
}

/**
 * Delete the relations that hold the accounts of `refused` — by id, each with
 * the org's words — which nothing else keeps.
 *
 * @returns The accounts to send again: those freed, and those whose relation
 *   went with the account it led to, deleted by the same pass; and whether it
 *   was stopped part way.
 */
export async function readyRelatedAccounts(
  org: Pick<DeletionOrg, 'destroy' | 'query' | 'bulkDestroy' | 'bulkHardDestroy'>,
  refused: ReadonlyMap<string, string>,
  hooks: RelatedAccountsHooks,
): Promise<{ again: string[]; stopped: boolean }> {
  const forRelations = new Map([...refused].filter(([, words]) => mayBeForRelations(words)));
  if (forRelations.size === 0) return { again: [], stopped: false };
  let kept: Set<string> | undefined;
  try {
    kept = await keptAccounts(org, [...forRelations.keys()], hooks.heldBy, hooks.stopped);
  } catch (err: unknown) {
    hooks.say(
      'Relations of its contacts to other accounts were left: which of the accounts refused are ' +
        `kept by other records could not be read: ${extractErrorMessage(err)}`,
    );
    return { again: [], stopped: false };
  }
  if (kept === undefined) return { again: [], stopped: true };
  for (const id of forRelations.keys()) if (kept.has(keyOf(id))) forRelations.delete(id);
  if (forRelations.size === 0) return { again: [], stopped: false };
  const { stopped } = await freeAccounts(org, forRelations, {
    stopped: hooks.stopped,
    splitting: hooks.splitting,
    mode: hooks.mode,
    onDeleted: (relations) => hooks.onDeleted(relations.length),
    say: hooks.say,
  });
  return { again: stopped ? [] : [...forRelations.keys()], stopped };
}
