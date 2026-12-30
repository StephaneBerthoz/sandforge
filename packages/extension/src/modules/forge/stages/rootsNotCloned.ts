/**
 * The records a clone was started from that no run writes: the copy of an
 * event in the calendar of a user it invites, which Salesforce makes from the
 * event, and the row of a whole series, whose occurrences are rows of their
 * own (`calendarRows.ts`).
 *
 * Nothing in the id of a copy, or on its page, says it is one. A clone started
 * from one left it out as the copies under an account are, wrote nothing, said
 * that the platform writes it, and ended as a run that succeeds.
 */

import type { ForgeRunRoots } from '@sandforge/shared';
import { calendarRowNotSent, isCopyForAnInvitee } from '../../../core/common/calendarRows.js';
import { asId18 } from '../../../core/common/salesforceId.js';
import type { ForgeGateStop } from '../ForgeRunGate.js';
import { NOTHING_WRITTEN } from '../ownerMapRefusal.js';

/** A root no run writes, and which row of a calendar it is. */
export type RootNotCloned = NonNullable<ForgeRunRoots['notCloned']>[number];

/** Of the roots `asked`, those `rows` holds that no run writes, in the order they were read. */
export function rootsNotCloned(
  objectApiName: string,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  asked: readonly string[],
): RootNotCloned[] {
  const roots = new Set(asked.map(asId18));
  return rows.flatMap((row): RootNotCloned[] => {
    const id = row['Id'];
    if (typeof id !== 'string' || !roots.has(asId18(id))) return [];
    if (!calendarRowNotSent(objectApiName, row)) return [];
    return [{ id, why: isCopyForAnInvitee(objectApiName, row) ? 'copy' : 'series' }];
  });
}

/** `count` rows of a calendar no run writes, in words after `is` or `are`. */
export function rowsInWords(why: RootNotCloned['why'], count: number): string {
  if (why === 'copy') {
    return count === 1 ? "a copy in an invitee's calendar" : "copies in invitees' calendars";
  }
  return count === 1 ? 'the row of a whole series' : 'the rows of whole series';
}

/** What a clone starts from in place of `count` such rows, in words after `start from`. */
export function startInstead(why: RootNotCloned['why'], count: number): string {
  const one = count === 1;
  if (why === 'copy') {
    return one
      ? 'the event itself: the row of the same subject and start with IsChild = false'
      : 'the events themselves: the rows of the same subject and start with IsChild = false';
  }
  return one
    ? 'the occurrences of the series: the rows whose RecurrenceActivityId names it'
    : 'the occurrences of those series: the rows whose RecurrenceActivityId names them';
}

/**
 * The stop of a clone whose every root read is a row no run writes: what they
 * are, and what to start from in their place. No id is said, as no refusal
 * says one.
 *
 * @param unread - The roots the source did not give, besides them.
 */
export function noClonableRootStop(
  objectApiName: string,
  roots: readonly RootNotCloned[],
  unread: number,
): ForgeGateStop {
  const kinds = (['copy', 'series'] as const).flatMap((why) => {
    const count = roots.filter((root) => root.why === why).length;
    return count > 0 ? [{ why, count }] : [];
  });
  const one = roots.length === 1;
  const asked = roots.length + unread;
  const given = `${objectApiName} record${asked === 1 ? '' : 's'} to clone`;
  const they =
    unread > 0
      ? `The source gave ${roots.length} of the ${asked} ${given}, and ${one ? 'it is' : 'they are'}`
      : one
        ? `The ${given} is`
        : `The ${asked} ${given} are`;
  const what = kinds.map(({ why, count }) => rowsInWords(why, count)).join(' and ');
  const instead = kinds.map(({ why, count }) => startInstead(why, count)).join('; and from ');
  return {
    code: 'NO_ROOTS',
    message:
      `${they} ${what}, which no run writes: there is nothing to clone. ` +
      `Start from ${instead}. ${NOTHING_WRITTEN}`,
    roots: { objectApiName, notCloned: kinds.length > 1 ? 'both' : kinds[0].why },
  };
}
