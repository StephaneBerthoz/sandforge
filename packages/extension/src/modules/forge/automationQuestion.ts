/**
 * What the panel's questions say of what the target runs: the one a clone
 * puts before it writes, and the one a rehearsal puts before it sends its
 * calls.
 *
 * In a module of its own so that the handler only puts them.
 */

import { removalRisksOf, type ForgeTargetAutomation } from '@sandforge/shared';
import type { AutomationConfirmation } from '../../core/precheck/ProductionGuard.js';
import { askedOfTheRows, type AskedOfTheRun } from './firingAtTheRows.js';
import {
  automationUnreadOf,
  bypassesToAssign,
  firedOnInsertOf,
  firedOnUpdateOf,
  updateStepsOf,
} from './ForgeRunGate.js';

/** What was read of what the target runs, or why nothing could be. */
type AutomationRead = { automation: ForgeTargetAutomation } | { unread: string };

/** What a question names of what the target runs. */
export type FiringAsked = Pick<AutomationConfirmation, 'fired' | 'firedOnUpdate' | 'unread'>;

/**
 * What of `read` a question names: what fires as the records of the objects
 * `inserted` keeps — every one, unless told — are inserted, and as those of
 * `updated` are updated, and what could not be read, which hides what fires.
 */
export function firingAsked(
  read: AutomationRead,
  updated: readonly string[],
  inserted?: (objectApiName: string) => boolean,
): FiringAsked {
  if (!('automation' in read)) {
    return {
      fired: [],
      firedOnUpdate: [],
      unread: [{ part: 'automation', reason: read.unread }],
    };
  }
  const { automation } = read;
  return {
    fired: firedOnInsertOf(automation, inserted),
    firedOnUpdate: firedOnUpdateOf(automation, updated),
    unread: automationUnreadOf(automation),
  };
}

/** The question a clone puts of what the target runs as it writes, and what it names. */
export interface AutomationQuestion {
  firing: FiringAsked;
  /** The question; absent when there is nothing to ask. */
  question?: AutomationConfirmation;
  /** Whether it is asked for what may refuse a removal alone: nothing fires, and nothing sends. */
  removalAlone: boolean;
}

/**
 * The question a clone puts of what the target runs as it writes. None when
 * nothing fires and all of it was read; what could not be read is said and
 * asked about, never passed over. A bypass the user the run writes as does
 * not hold is put with the command that would assign the permission set
 * holding it. Its audit entry is told what runs as the run makes all its
 * writes, whichever of them the question is about.
 *
 * What may refuse a removal of the run's records is said with the rest. A
 * run started with Clone directly never showed Review, whose Automation tab
 * says it whatever fires: when nothing else is asked, it is asked alone,
 * where a run let through said nothing of it, and the command line always
 * prints it.
 *
 * @param read - What the target runs, what a mute keeps quiet held quiet.
 * @param made - The writes the run makes and the objects it updates after
 *   inserting them: the graph's before anything is read, those of the rows
 *   once they are known (`rows`).
 * @param target - The org as the user knows it, its tier, and the user the
 *   run writes as, whom a bypass's command assigns it to.
 * @param reviewSkipped - Whether the run was started with Clone directly.
 * @param emails - What the question says of the emails when the target
 *   delivers them all or would not say: asked whatever else fires, and going
 *   on is the accord to send them. Empty when nothing sends, or the target
 *   sends none of them.
 */
export function automationQuestionOf(
  read: AutomationRead,
  made: AskedOfTheRun,
  target: Pick<AutomationConfirmation, 'org' | 'orgTier'> & { username?: string },
  reviewSkipped: boolean,
  emails: Pick<AutomationConfirmation, 'deliverability'> = {},
): AutomationQuestion {
  const known = 'automation' in read ? read.automation : undefined;
  const all = askedOfTheRows(known ?? { objects: [] }, made.updated, made.writes);
  made.audit.automationRead(read, all.updated, all.inserted);
  const { inserted, updated, bypasses } =
    made.asked && known ? askedOfTheRows(known, made.updated, made.asked) : all;
  const firing = firingAsked(
    read,
    updated.map((object) => object.objectApiName),
    inserted,
  );
  const { fired, firedOnUpdate, unread } = firing;
  const quiet = fired.length === 0 && firedOnUpdate.length === 0 && unread.length === 0;
  const removal = known ? removalRisksOf(known).filter((r) => inserted(r.objectApiName)) : [];
  const sends = emails.deliverability !== undefined;
  const removalAlone = quiet && !sends;
  if (removalAlone && !(reviewSkipped && removal.length > 0)) return { firing, removalAlone };
  // Asked for the removal alone, the question holds its lines alone: no
  // bypass to name, and no command to copy for a flow that does not fire.
  const bypass = quiet ? [] : bypasses;
  return {
    firing,
    removalAlone,
    question: {
      stage: 'automation',
      ...(made.rows ? { rows: made.rows } : {}),
      org: target.org,
      orgTier: target.orgTier,
      ...firing,
      updateSteps: updateStepsOf(
        updated.filter((object) =>
          firedOnUpdate.some((f) => f.objectApiName === object.objectApiName),
        ),
      ),
      bypass,
      assign:
        known && !quiet
          ? bypassesToAssign(
              known,
              bypass,
              target.username ? { alias: target.org, username: target.username } : undefined,
            )
          : [],
      // What may refuse taking the run back, said where the user decides on it.
      ...(removal.length > 0 ? { removal } : {}),
      ...emails,
    },
  };
}
