/**
 * Who changed records of an emptying left stopped, since it read the org.
 *
 * An emptying asks about the people at work in the hour before it begins, and
 * was held to that hour as it was taken up too. Taken up a day after it had
 * stopped, it deleted what a colleague had corrected the evening before
 * without a word, for good when it deletes for good. So a run taken up looks
 * back to the read it was confirmed on, or an hour when that is longer, and
 * is refused for the people it finds until their work is accepted to go.
 *
 * What the run's own user changed counts from a minute after its last call:
 * before that, it may be the automation its deletes set off, which writes as
 * that user. An acceptance given as the run began covers none of it: it was
 * given on the work the simulation had read.
 */

import type { DataOpsEmptyRefusal } from '@sandforge/shared';

import {
  ACTIVE_WINDOW_MS,
  NOTHING_DELETED,
  lastChangeOf,
  peopleActiveIn,
  type PeopleActive,
  type PeopleActiveOrg,
  type PeopleActiveVoice,
} from './emptyGuard.js';
import type { EmptyJournal } from './emptyJournal.js';

/** How long after its last call an automation it set off may still date a record. */
const LANDS_WITHIN_MS = 60_000;

/** The people found, since when, and whether the run's own user is one of them. */
export interface ChangedWhileStopped extends PeopleActive {
  since: string;
  own: boolean;
}

/** When the run last sent something or ended, by this machine's clock; NaN when its journal says neither. */
async function lastHeardOf(journal: Pick<EmptyJournal, 'lines'>): Promise<number> {
  let last = Number.NaN;
  for await (const line of journal.lines()) {
    const at =
      line.kind === 'settled'
        ? (line.call?.at ?? line.draftCall?.at)
        : line.kind === 'attempt' || line.kind === 'end'
          ? line.at
          : undefined;
    const heard = Date.parse(at ?? '');
    if (!(heard <= last) && !Number.isNaN(heard)) last = heard;
  }
  return last;
}

/**
 * Read who changed records of the objects of the run of `journal` while it was
 * stopped: a request an object, as the people at work are read.
 *
 * @param clocks - The org's clock (`at`) and this machine's (`now`), read together.
 * @param own - The users it does not count: the one it deletes as, first, and
 *   the org's Automated Process.
 */
export async function changedWhileStopped(
  org: PeopleActiveOrg,
  journal: Pick<EmptyJournal, 'head' | 'lines'>,
  clocks: { at: string; now: Date },
  own: readonly [string, ...string[]],
): Promise<ChangedWhileStopped> {
  const { passes, along = [] } = journal.head;
  const at = Date.parse(clocks.at);
  const since = new Date(
    Math.min(at - ACTIVE_WINDOW_MS, Date.parse(journal.head.readAt)),
  ).toISOString();
  const heard = await lastHeardOf(journal);
  const ownFrom = heard + (at - clocks.now.getTime()) + LANDS_WITHIN_MS;
  const [userId] = own;
  const found = await peopleActiveIn(
    org,
    [...new Set([...passes.map((pass) => pass.objectApiName), ...along])],
    own,
    since,
    Number.isNaN(ownFrom) ? undefined : { userId, from: new Date(ownFrom).toISOString() },
  );
  const key = userId.slice(0, 15);
  return { ...found, since, own: found.people.some((id) => id.slice(0, 15) === key) };
}

/** What the result of a run taken up says of the objects whose changes it could not read. */
export function changesNotRead({ unread }: Pick<ChangedWhileStopped, 'unread'>): string[] {
  if (unread.length === 0) return [];
  return [
    'Who changed records of these objects while the emptying was stopped could not be read, and ' +
      `what they typed went with the rest: ${unread.join('; ')}.`,
  ];
}

/**
 * The refusal of a run taken up over the work of `found`, unless it is
 * accepted to go. Named by how many they are, as every refusal of people at
 * work: the command line's output and the audit trail keep it.
 */
export function changedWhileStoppedRefusal(
  orgName: string,
  found: ChangedWhileStopped,
  options: { hard: boolean; accepted?: boolean; voice?: PeopleActiveVoice },
): DataOpsEmptyRefusal | undefined {
  const count = found.people.length;
  if (options.accepted === true || count === 0) return undefined;
  const people = `${found.atLeast ? 'At least ' : ''}${count} ${count === 1 ? 'person' : 'people'}`;
  const who = found.own
    ? count === 1
      ? `${people}, the user SandForge deletes as,`
      : `${people}, the user SandForge deletes as among them,`
    : `${people} other than the user SandForge deletes as`;
  const last = lastChangeOf(found.who);
  const accept =
    options.voice === 'page'
      ? 'tick the box that lets their work be lost'
      : 'add --accept-people-active';
  return {
    code: 'PEOPLE_ACTIVE',
    message:
      `${who} changed records of these objects in ${orgName} since ${found.since}` +
      `${last !== undefined ? `, the last at ${last}` : ''}: taking the emptying up would delete ` +
      `their work${options.hard ? ' for good' : ''}. Look at what they changed, then ${accept} to ` +
      `take it up all the same${options.hard ? '' : ', or undo the emptying and simulate it again'}. ` +
      NOTHING_DELETED,
  };
}
