/**
 * What a rewind's gate refuses its first pass for, unaccepted, once the org
 * was read again: the records Undo couldn't bring back, those it makes again
 * with new Ids, and what its deletions take along out of its user's sight.
 */

import type { CheckpointRefusal, RewindDiff } from '@sandforge/shared';
import type { RewindPlan, RewindPlanLeft, RewindPlanLeftReason } from './rewindPlan.js';

/** What a refusal says of the org. */
const NOTHING_WRITTEN = 'No record was written.';

/** The plan's reasons for keeping a record Undo couldn't bring back, as the gate refuses them. */
export const NO_UNDO_LEFT: ReadonlySet<RewindPlanLeftReason> = new Set([
  'noUndoNotAccepted',
  'beforeParentNotAccepted',
]);

/** Why Undo couldn't bring back records a rewind deletes, for each reason the plan keeps them for. */
const NO_UNDO_WHY: Readonly<Partial<Record<RewindPlanLeftReason, string>>> = {
  noUndoNotAccepted: 'Salesforce undeletes them only with their parent, which stays',
  beforeParentNotAccepted:
    'deleted before a record they point at, which the rewind deletes next, Salesforce cannot ' +
    'bring them back after that',
};

/**
 * The refusal of a rewind that would delete records Undo couldn't bring back,
 * not accepted: a sentence for each reason the plan kept them for.
 */
export function noUndoRefusal(left: readonly RewindPlanLeft[]): CheckpointRefusal {
  const said = [...NO_UNDO_LEFT].flatMap((reason) => {
    const entries = left.filter((entry) => entry.reason === reason);
    if (entries.length === 0) return [];
    const count = entries.reduce((sum, entry) => sum + entry.count, 0);
    const objects = [...new Set(entries.map((entry) => entry.objectApiName))].join(', ');
    return [
      `Undo couldn't bring back ${count} ${objects} record(s) this rewind deletes: ` +
        `${NO_UNDO_WHY[reason] ?? ''}.`,
    ];
  });
  return {
    code: 'NO_UNDO',
    message:
      `${said.join(' ')} Rewind refused; accept that Undo couldn't bring them back to rewind ` +
      `all the same. ${NOTHING_WRITTEN}`,
  };
}

/**
 * The refusal of a rewind that would make records again with new Ids, not
 * accepted: how many, of which objects, and what a new Id breaks.
 */
export function recreateRefusal(left: readonly RewindPlanLeft[]): CheckpointRefusal {
  const count = left.reduce((sum, entry) => sum + entry.count, 0);
  const objects = [...new Set(left.map((entry) => entry.objectApiName))].join(', ');
  return {
    code: 'RECREATE',
    message:
      `${count} ${objects} record(s) deleted since are no longer in the recycle bin, or ` +
      'Salesforce keeps them there for good: this rewind makes them again from the ' +
      'checkpoint, with new Ids. Anything outside Salesforce that names their old Ids — an ' +
      'integration, a link, a report filter — no longer finds them. Rewind refused; accept ' +
      `that they get new Ids to rewind all the same. ${NOTHING_WRITTEN}`,
  };
}

/**
 * The refusal of a rewind whose deletions take along records of objects its
 * user is not proven to see whole, not accepted: for each object, how many
 * records it deletes and the objects of what goes with them out of sight.
 */
export function unseenRefusal(
  username: string,
  unseen: ReadonlyArray<{ objectApiName: string; children: readonly string[]; records: number }>,
): CheckpointRefusal {
  const said = unseen.map(
    ({ objectApiName, children, records }) =>
      `Deleting ${records} ${objectApiName} record(s) created since also deletes what ` +
      `${username} can't see under them in ${children.join(', ')}: Rewind can't count those.`,
  );
  return {
    code: 'UNSEEN',
    message:
      `${said.join(' ')} Rewind refused; accept that it deletes what ${username} can't see ` +
      `to rewind all the same. ${NOTHING_WRITTEN}`,
  };
}

/**
 * Of what a pass deletes, per object, its records whose delete takes along
 * records the user is not proven to see (`RewindDiff.unseen`), counted as
 * the plan deletes them: those it hands the removal, and those that go with
 * a parent it deletes.
 */
export function unseenOfPlan(
  diff: Pick<RewindDiff, 'unseen'>,
  plan: Pick<RewindPlan, 'objects'>,
): Array<{ objectApiName: string; children: string[]; records: number }> {
  return (diff.unseen ?? []).flatMap((entry) => {
    const planned = plan.objects.find((object) => object.objectApiName === entry.objectApiName);
    const records = (planned?.deleted ?? 0) + (planned?.withParentDeleted ?? 0);
    return records > 0 ? [{ ...entry, records }] : [];
  });
}
