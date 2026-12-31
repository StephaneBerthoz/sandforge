/**
 * What the page is told of the calls a run had under way when it stopped,
 * once a resume or a removal has looked for their rows in the target.
 *
 * The command line says it as it goes (`inFlightLines`); from the page it
 * went to the log alone: that records were found and counted as the run's, or
 * that the target holds some of the same values that were left. What the page
 * says in words of its own is not said again here: the rows the target may
 * hold, the calls and jobs it may still be running, and the other runs that
 * may have written them (`ForgeUndoResult`, the question before a resume).
 */

import { callNote, type RunNotice } from '@sandforge/shared';
import type { InFlightObjectRows, InFlightReconciliation } from './ForgeInFlight.js';

/** The most records of an object a notice names by their ids. */
const IDS_NAMED = 10;

/** `12 Contact, 3 Account`: a page writes it its own way. */
const each = (rows: readonly InFlightObjectRows[]): string =>
  rows.map(({ objectApiName, rows: count }) => `${count} ${objectApiName}`).join(', ');

/** What a resume or a removal found of those calls in `org`, each for the page to word; none when none was under way. */
export function callsLookedForNotices(
  reconciled: InFlightReconciliation,
  org: string,
  before: 'resume' | 'removal',
): RunNotice[] {
  const { calls, found, notFound, unread, keyMissing } = reconciled;
  const { heard = [], keptOutOfJobs = [], alike = [], untold = [], unattributed = [] } = reconciled;
  if (calls === 0 && heard.length === 0) return [];
  const resuming = before === 'resume';
  const alone = alike.filter(({ ids, runs }) => ids.length > 0 && !runs);
  return [
    ...(heard.length > 0
      ? [callNote(resuming ? 'cutResume' : 'cutRemoval', { each: each(heard) })]
      : []),
    ...(calls > 0 ? [callNote('lookedFor', { count: calls, org })] : []),
    ...(found.length > 0
      ? [callNote(resuming ? 'foundResume' : 'foundRemoval', { org, each: each(found) })]
      : []),
    ...(notFound.length > 0
      ? [callNote(resuming ? 'notFoundResume' : 'notFoundRemoval', { org, each: each(notFound) })]
      : []),
    ...(keptOutOfJobs.length > 0 ? [callNote('keptOutOfJobs', { each: each(keptOutOfJobs) })] : []),
    ...alone.map(({ objectApiName, ids }) => {
      const named = ids.slice(0, IDS_NAMED).join(', ');
      const more = ids.length > IDS_NAMED ? `, and ${ids.length - IDS_NAMED} more` : '';
      return callNote('alike', {
        count: ids.length,
        object: objectApiName,
        org,
        ids: `${named}${more}`,
      });
    }),
    ...untold.map(({ objectApiName, rows }) =>
      callNote('untold', { count: rows, object: objectApiName }),
    ),
    ...(unattributed.length > 0
      ? [
          callNote(resuming ? 'unattributedResume' : 'unattributedRemoval', {
            each: each(unattributed),
          }),
        ]
      : []),
    ...unread.map(({ objectApiName, reason }) =>
      callNote('objectUnread', { object: objectApiName, org, why: reason }),
    ),
    ...(keyMissing !== undefined
      ? [callNote(resuming ? 'keyMissingResume' : 'keyMissingRemoval', { path: keyMissing })]
      : []),
  ];
}
