/**
 * What makes a verification of a run `partial`, and the words each reason is
 * said in: the verdict reads this list alone, and the help of every command
 * that verifies a run names each entry of it.
 *
 * Kept as a condition of the verdict and as a sentence of the help, the two
 * went apart: run for real, two tasks a flow of the target had made ended a
 * verification on 3, for a reason its help did not list.
 */
import type { ForgeVerificationObject } from '@sandforge/shared';

/** One reason: how a help says it, and whether an object gives it. */
export interface PartialReason {
  readonly said: string;
  readonly holds: (object: ForgeVerificationObject) => boolean;
}

export const PARTIAL_REASONS: readonly PartialReason[] = [
  { said: 'a record not there', holds: (o) => o.deleted > 0 || o.notVisible > 0 },
  { said: 'a lookup that does not hold', holds: (o) => o.linksBroken > 0 },
  {
    // Of the whole run too: see `ForgeRunVerification.linksUnchecked` and `createdUnread`.
    said: 'a part that could not be checked',
    holds: (o) =>
      o.error !== undefined || o.linksUnchecked !== undefined || o.createdUnread !== undefined,
  },
  {
    said: "more records created by the run's user during the run than the run wrote",
    holds: (o) => (o.moreInTheWindow ?? 0) > 0,
  },
];

/**
 * What a verification says of a count of the records created during the run
 * that the org did not answer, begun as the rest of a line.
 *
 * Dropped, the count said nothing: a connection lost for one read left a run
 * `verified` whose call may have been written twice.
 */
export function createdUnreadWords(reason: string): string {
  return (
    `whether more were created during the run than it wrote could not be read (${reason}): ` +
    'verify it again once the org answers'
  );
}

/**
 * The types of an object's records more than the run wrote, in parentheses:
 * ` (1 CallLogPost, 2 TextPost)`; empty when the target said none. What a
 * person posted during the run is told by it from what a flow did.
 */
export function moreByTypeSaid(
  object: Pick<ForgeVerificationObject, 'moreInTheWindowByType'>,
): string {
  const types = Object.entries(object.moreInTheWindowByType ?? {});
  return types.length > 0 ? ` (${types.map(([type, n]) => `${n} ${type}`).join(', ')})` : '';
}

/** The line of an object the target holds more records of than the run wrote. */
export function moreThanTheRunWrote(object: ForgeVerificationObject, target: string): string {
  return (
    `${object.moreInTheWindow} more ${object.objectApiName} record(s)${moreByTypeSaid(object)} ` +
    `were created in ${target} during the run by the run's user than the run wrote` +
    ((object.withTheirRecord ?? 0) > 0 ? ' and the platform wrote with its records' : '') +
    ": the target's automation, another session writing as that user, or a call written twice"
  );
}

/** Whether what was read of an object leaves the run short of verified. */
export function leavesPartial(object: ForgeVerificationObject): boolean {
  return PARTIAL_REASONS.some((reason) => reason.holds(object));
}
