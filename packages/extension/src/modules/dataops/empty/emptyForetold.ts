/**
 * What an emptying would leave of what it sends, told from its dry run's
 * counts, and how it would end: by the rule the run itself ends by
 * (`emptyStatusOf`). A dry run that counted an account kept by a case said
 * that it stays, and ended as if everything would go: a job that chains the
 * emptying after it went on, and met the partial run.
 */

import type {
  DataOpsEmptyCounted,
  DataOpsEmptyPreview,
  DataOpsEmptyRunResult,
  DataOpsEmptyStatus,
  RunNotice,
} from '@sandforge/shared';
import { everyRecordKept, nothingLeft } from './emptyNotices.js';
import { emptyStatusOf } from './emptyRun.js';

/** Records an emptying sends that the org refuses, as its dry run counted them. */
export interface EmptyStays {
  objectApiName: string;
  /** How many; no number where no count says, or where the org would not count what keeps them. */
  records?: DataOpsEmptyCounted;
  /**
   * What keeps them: records of objects not emptied (`keptBy`), named by the
   * lookup that refuses the delete; an order left activated (`activated`),
   * which refuses its own delete and that of what it hangs from; the contact
   * a direct relation goes with alone (`direct`).
   */
  why: 'keptBy' | 'activated' | 'direct';
  /** Of `keptBy`, the lookups that refuse the delete: `Case.AccountId`. */
  by?: string[];
}

/** Whether a count says some, or could not say. */
const some = (counted: DataOpsEmptyCounted | undefined): boolean =>
  counted !== undefined && counted.records !== 0;

/** What the run of `preview` would leave of what it sends, each kind once. */
export function emptyStaysOf(
  preview: Pick<DataOpsEmptyPreview, 'passes' | 'blockers' | 'refusals'>,
): EmptyStays[] {
  const blockers = preview.blockers.filter((blocker) => some(blocker.records));
  const lookups = (parent: string): string[] => [
    ...new Set(
      blockers
        .filter((blocker) => blocker.parent === parent)
        .map((blocker) => `${blocker.objectApiName}.${blocker.field}`),
    ),
  ];
  const kept = preview.passes.filter((pass) => some(pass.blocked));
  const counted = new Set(kept.map((pass) => pass.objectApiName));
  // Named by the lookup of a record that stays, and counted by no statement of
  // its own object: a contact going along, which keeps its account.
  const uncounted = [...new Set(blockers.map((blocker) => blocker.parent))].filter(
    (parent) => !counted.has(parent),
  );
  return [
    ...kept.map((pass): EmptyStays => {
      const by = lookups(pass.objectApiName);
      return {
        objectApiName: pass.objectApiName,
        records: pass.blocked,
        why: 'keptBy',
        ...(by.length > 0 ? { by } : {}),
      };
    }),
    ...uncounted.map((parent): EmptyStays => ({
      objectApiName: parent,
      why: 'keptBy',
      by: lookups(parent),
    })),
    ...preview.refusals.flatMap((refusal): EmptyStays[] => {
      const { code, objectApiName, records } = refusal;
      if (!some(records)) return [];
      if (code === 'activatedOrderLeft') return [{ objectApiName, records, why: 'activated' }];
      // At most: some go with a contact that goes along, and which, no count says.
      if (code === 'directContactRelation' && records.atMost !== true) {
        return [{ objectApiName, records, why: 'direct' }];
      }
      return [];
    }),
  ];
}

/** How the run of `preview` would end by what it would leave: as {@link emptyStatusOf} ends the run itself. */
export function foretoldEmptyStatus(
  preview: Pick<DataOpsEmptyPreview, 'passes' | 'blockers' | 'refusals' | 'total'>,
): DataOpsEmptyStatus {
  const stays = emptyStaysOf(preview);
  // The direct relations are counted among what goes: they are what stays of it.
  const direct = stays
    .filter((each) => each.why === 'direct')
    .reduce((sum, each) => sum + (each.records?.records ?? 0), 0);
  const { records, uncounted, atLeast } = preview.total;
  const goes = Math.max(0, records - direct);
  return emptyStatusOf(
    [
      {
        objectApiName: '',
        planned: records,
        deleted: goes === 0 && (uncounted.length > 0 || atLeast === true) ? 1 : goes,
        gone: 0,
        refused: stays.length,
        reasons: [],
      },
    ],
    false,
    undefined,
  );
}

/** What keeps the records of a kind that stays, as a run that sent nothing says it. */
function keptWords({ why, by }: EmptyStays): string {
  if (why === 'activated') return 'left activated, which refuses its delete';
  if (why === 'direct') return 'deleted only with their contact';
  return by !== undefined && by.length > 0
    ? `kept by ${by.join(', ')}`
    : 'kept by what blocks them';
}

/** Why such a run sent nothing, each with its code for the page to word it. */
export function sentNothingNotices(
  preview: Pick<DataOpsEmptyPreview, 'passes' | 'blockers' | 'refusals'>,
): RunNotice[] {
  return emptyStaysOf(preview).length === 0 ? [nothingLeft()] : [everyRecordKept()];
}

/**
 * The result of a run that sent nothing, no journal kept of it: the org holds
 * nothing it would delete any more, or the lookups of records it does not
 * empty keep every record it would send. The second said the first, a
 * success, over records that stay.
 */
export function sentNothing(
  preview: Pick<DataOpsEmptyPreview, 'passes' | 'blockers' | 'refusals' | 'total'>,
  now: Date,
): DataOpsEmptyRunResult {
  const at = now.toISOString();
  const stays = emptyStaysOf(preview);
  const passes = stays.map(({ records, ...each }) => ({
    objectApiName: each.objectApiName,
    planned: records?.records ?? 0,
    deleted: 0,
    gone: 0,
    refused: records?.records ?? 0,
    reasons: [keptWords(each)],
  }));
  return {
    runId: '',
    status: foretoldEmptyStatus(preview),
    hard: false,
    passes,
    totals: {
      deleted: 0,
      gone: 0,
      refused: passes.reduce((sum, pass) => sum + pass.refused, 0),
      notReached: 0,
    },
    undo: { offered: false, why: 'nothingDeleted' },
    notes: sentNothingNotices(preview).map(({ message }) => message),
    startedAt: at,
    finishedAt: at,
  };
}
