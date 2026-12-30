/**
 * What keeps the records a cleanup found in the org, read before it deletes
 * them: an account with an entitlement, a contact with cases. The dry run
 * counted them all as records a real run would delete, and the org refused
 * them.
 */
import type { RemovalBlocker } from '@sandforge/shared';

import { describedObjectSchema } from '../src/modules/dataops/DataQualityScanner.js';
import {
  DeletedBefore,
  holdersSaid,
  readHolders,
  type HoldersSaid,
} from '../src/modules/dataops/deleteBlockers.js';
import { workedObjects, type OrgSession } from '../src/modules/dataops/RecordRemoval.js';

/** What holds back some of the records found of one object, as `--json` says it. */
export interface HeldRecords extends HoldersSaid {
  /** Why what holds them back could not be read. */
  blockingUnread?: string;
}

/**
 * What holds back the records found of each object, each read alone: one the
 * target would not describe says so, and leaves the others.
 *
 * @param found - The records found, in the order the cleanup deletes them: what
 *   an object deleted before holds back is no news.
 */
export async function heldRecords(
  org: Pick<OrgSession, 'describe' | 'describeGlobal' | 'query'>,
  found: ReadonlyMap<string, readonly string[]>,
): Promise<Map<string, HeldRecords>> {
  const answer = new Map<string, HeldRecords>();
  const before = new DeletedBefore();
  let worked: Map<string, string> | undefined;
  for (const [objectApiName, ids] of found) {
    try {
      worked ??= await workedObjects(org);
      const described = describedObjectSchema.parse(await org.describe(objectApiName));
      const said = holdersSaid(await readHolders(org, described, ids, worked, before));
      if (Object.keys(said).length > 0) answer.set(objectApiName, said);
    } catch (err: unknown) {
      const why = err instanceof Error ? err.message : String(err);
      answer.set(objectApiName, { blockingUnread: why.slice(0, 200) });
      before.add(objectApiName, ids);
    }
  }
  return answer;
}

const records = (count: number, label: string): string =>
  `${label} (${count} record${count === 1 ? '' : 's'})`;

/** What a dry run says of what holds one object's records back, and what to do about it. */
export function heldLines(objectApiName: string, said: HeldRecords, target: string): string[] {
  const indent = '      ';
  if (said.blockingUnread !== undefined) {
    return [
      `${indent}what may keep some of them from being deleted could not be read: ${said.blockingUnread}`,
    ];
  }
  const blocking = said.blocking ?? [];
  const sure = blocking.filter(({ how }) => how !== 'maybe');
  const maybe = blocking.filter(({ how }) => how === 'maybe');
  const named = (holders: readonly RemovalBlocker[]): string =>
    holders.map((holder) => records(holder.records, holder.objectApiName)).join(', ');
  const has = (how: RemovalBlocker['how']): boolean => blocking.some((each) => each.how === how);
  const deletable = blocking.filter(({ how }) => how === 'refused' || how === 'maybe');
  const refusedToo = deletable.reduce((sum, each) => sum + (each.refusedToo ?? 0), 0);
  return [
    ...(said.activated !== undefined
      ? [
          `${said.activated} of them ${target} refuses to delete: an activated order keeps itself ` +
            'and its products until its status is back to Draft',
        ]
      : []),
    ...(sure.length > 0
      ? [
          `${said.heldBack ?? 0} of them ${target} refuses to delete ` +
            `while other records depend on them: ${named(sure)}`,
        ]
      : []),
    ...(maybe.length > 0
      ? [`these may keep some of them from being deleted, or go along: ${named(maybe)}`]
      : []),
    ...(refusedToo > 0
      ? [
          `${refusedToo} of these ${target} refuses to delete too, among the records found: see ` +
            'above what to do about them first',
        ]
      : []),
    ...(deletable.some((each) => each.records > (each.refusedToo ?? 0))
      ? [
          `delete these first, in Salesforce, or by naming their object before ${objectApiName} ` +
            'in --objects where you created them in the --since window',
        ]
      : []),
    ...(has('activated')
      ? ['an activated order is deleted only once its status is back to Draft']
      : []),
    ...(has('portalUser')
      ? [
          'Salesforce deletes no user: disable the customer or partner user from the page of the ' +
            'contact first',
        ]
      : []),
    ...(said.blockingUncounted !== undefined
      ? [
          'not counted, and may keep some of them from being deleted: ' +
            said.blockingUncounted.join(', '),
        ]
      : []),
  ].map((line) => indent + line);
}

/** A record the target refused to delete, and why, in its words. */
export interface RefusedRecord {
  id: string;
  /** The target's code: `DELETE_FAILED` where other records depend on it, or its automation refused. */
  code?: string;
  reason: string;
}

/** The most records a reason is said with: `--json` names them all. */
const NAMED_RECORDS = 3;

/** How much of a reason is said: enough for why nobody can delete an email. */
const REASON_LENGTH = 320;

/** The code of a delete the target refused for what depends on the record, or by its automation. */
const TARGET_KEPT = 'DELETE_FAILED';

/** What a cleanup says of the records the target refused: each reason once, the records it was given for. */
export function refusedLines(refused: readonly RefusedRecord[], maxReasons: number): string[] {
  const byReason = new Map<string, string[]>();
  for (const { id, reason } of refused) {
    byReason.set(reason, [...(byReason.get(reason) ?? []), id]);
  }
  const lines = [...byReason].slice(0, maxReasons).map(([reason, ids]) => {
    const more = ids.length - NAMED_RECORDS;
    const named = ids.slice(0, NAMED_RECORDS).join(', ');
    return `      ${named}${more > 0 ? ` and ${more} more` : ''}: ${reason.slice(0, REASON_LENGTH)}`;
  });
  return refused.some(({ code }) => code === TARGET_KEPT)
    ? [
        ...lines,
        '      other records still depend on them, or a trigger or a flow refused them: --dry-run ' +
          'names the records that keep them, to delete first',
      ]
    : lines;
}
