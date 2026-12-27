/**
 * The relations of contacts that go along with their account, to other
 * accounts (`AccountContactRelation`, in an org with Contacts to Multiple
 * Accounts). Salesforce refuses the delete of an account while one of its own
 * contacts holds one: "You can't delete this account because one or more of
 * its direct contacts are related to other accounts. Remove the indirect
 * relationships, then try deleting the account again."
 *
 * A removal that sends a run's contacts before their accounts never met it:
 * a contact's delete takes all its relations along. One that takes along
 * contacts it does not send — added since under an account of the run and
 * taken with it as asked, or come back with an account a rewind brought
 * back — did, and left the account. Those relations go with their contact
 * either way: they are deleted first.
 */

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import type { LimitSplitting } from '../common/governorLimit.js';
import { ACCOUNT_CONTACT_RELATION } from '../common/platformRecords.js';
import { idLists } from '../../modules/dataops/RecordRemoval.js';
import { sendDeletes, type DeletionOrg } from './deleteRecords.js';

/** What deleting those relations came to. */
export interface RelationsDeleted {
  /** Deleted, or found gone. */
  deleted: number;
  /** Why some could not be read or deleted, in the org's words, each said once. */
  reasons: string[];
  /** Stopped before it was through. */
  stopped: boolean;
}

/**
 * Delete the relations of `contacts` to accounts that are not their own, but
 * those `kept` takes, by the account each names. What could not be read or
 * deleted is said: the org then refuses the account, in its own words.
 */
export async function deleteRelationsToOthers(
  org: Pick<DeletionOrg, 'destroy' | 'query' | 'bulkDestroy' | 'bulkHardDestroy'>,
  contacts: readonly string[],
  hooks: {
    stopped: () => boolean;
    splitting: LimitSplitting;
    /** Whether a relation to the account `accountId` is left to go with that account. */
    kept?: (accountId: string) => boolean;
  },
): Promise<RelationsDeleted> {
  const outcome: RelationsDeleted = { deleted: 0, reasons: [], stopped: false };
  const said = (reason: string): void => {
    if (!outcome.reasons.includes(reason)) outcome.reasons.push(reason);
  };
  const relations: string[] = [];
  for (const list of idLists(contacts)) {
    if (hooks.stopped()) return { ...outcome, stopped: true };
    try {
      const { records } = await org.query(
        `SELECT Id, AccountId FROM ${ACCOUNT_CONTACT_RELATION} ` +
          `WHERE IsDirect = false AND ContactId IN (${list})`,
      );
      for (const row of records) {
        const { Id: id, AccountId: account } = row as { Id?: unknown; AccountId?: unknown };
        if (typeof id !== 'string') continue;
        if (typeof account === 'string' && hooks.kept?.(account) === true) continue;
        relations.push(id);
      }
    } catch (err: unknown) {
      said(extractErrorMessage(err));
    }
  }
  if (relations.length === 0) return outcome;
  const { stopped } = await sendDeletes(org, ACCOUNT_CONTACT_RELATION, relations, {
    stopped: hooks.stopped,
    splitting: hooks.splitting,
    settle: (sent, outcomes) => {
      sent.forEach((_, at) => {
        const answer = outcomes[at];
        if (answer.kind === 'refused') said(answer.reason);
        else outcome.deleted++;
      });
    },
  });
  return { ...outcome, stopped };
}
