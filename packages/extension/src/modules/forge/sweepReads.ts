/**
 * What a sweep says of the reads that failed, and which of them leave it
 * unfinished.
 *
 * An object the org never lets be read by creator and date is a fact of the
 * org: its records go with those they belong to, and the sweep did all it
 * could. A read the network cut, or one the org could not answer when it was
 * asked, is none: what the object holds is not known, and another sweep may
 * tell. Said alike, a sweep that a dropped connection had kept from looking at
 * emails and notes ended a success, and a script read 0.
 */

import type {
  ForgeSweepAutomationGaps,
  ForgeSweepResult,
  ForgeSweepUnread,
  ForgeSweepUnreadCode,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { networkFailureOf } from '../../core/common/isNetworkError.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';

/** Why a read failed: what was said, and whether the next one may be answered. */
export interface FailedRead {
  reason: string;
  mayPass?: true;
}

/** Why the read that threw `err` failed. */
export function failedRead(err: unknown): FailedRead {
  return {
    reason: extractErrorMessage(err),
    ...(mayPassByTheNextRun(err) ? { mayPass: true } : {}),
  };
}

/**
 * What a sweep says of an object whose read failed: the org's own words where
 * it refused it, and where no answer came, that none did, for a page to say in
 * its language.
 */
export function objectNotRead({
  reason,
  mayPass,
}: FailedRead): Omit<ForgeSweepUnread, 'objectApiName'> {
  return mayPass ? { reason, code: 'notAnswered', said: saidOf(reason), mayPass } : { reason };
}

/** What was said of a read that failed: the network's word where it was cut, for its message names the org's host. */
function saidOf(reason: string): string {
  return networkFailureOf(reason) ?? reason;
}

/** What each read that is of no one object's records left out, in the sweep's words. */
const LEFT_OUT = {
  childrenUnread: (said: string) =>
    `Which objects hang from its records could not be read (${said}): they are not looked at.`,
  automatedUserUnread: (said: string) =>
    `The org's Automated Process user could not be read (${said}): what it created is not ` +
    'looked at.',
} satisfies Partial<Record<ForgeSweepUnreadCode, (said: string) => string>>;

/** The entry of such a read, under the object it is of. */
export function leftOut(
  objectApiName: string,
  code: keyof typeof LEFT_OUT,
  { reason, mayPass }: FailedRead,
): ForgeSweepUnread {
  return {
    objectApiName,
    reason: LEFT_OUT[code](reason),
    code,
    said: saidOf(reason),
    ...(mayPass ? { mayPass } : {}),
  };
}

/** Whether a sweep left something unread that another may read: it is not finished then. */
export function readsUnfinished(listing: {
  readonly unread: readonly Pick<ForgeSweepUnread, 'mayPass'>[];
  readonly automationGaps?: Pick<ForgeSweepAutomationGaps, 'mayPass'>;
}): boolean {
  return (
    listing.automationGaps?.mayPass === true || listing.unread.some((one) => one.mayPass === true)
  );
}

/** What a sweep's end names as left unread that another may read. */
const AUTOMATION = "the target's automation";

/** The objects a sweep left unread that another may read, each once, and the target's automation. */
export function notReadYet(listing: {
  readonly unread: readonly Pick<ForgeSweepUnread, 'objectApiName' | 'mayPass'>[];
  readonly automationGaps?: Pick<ForgeSweepAutomationGaps, 'mayPass'>;
}): string[] {
  return [
    ...new Set([
      ...listing.unread.filter((one) => one.mayPass === true).map((one) => one.objectApiName),
      ...(listing.automationGaps?.mayPass === true ? [AUTOMATION] : []),
    ]),
  ];
}

/**
 * What to do of a sweep, or of its list, that is not finished, in words:
 * nothing of one refused, which says why itself.
 */
export function unfinishedWords(
  result: Pick<ForgeSweepResult, 'refusal' | 'unread' | 'automationGaps'>,
): string | undefined {
  if (result.refusal !== undefined || !readsUnfinished(result)) return undefined;
  return (
    'what was not looked at may hold records the target made for the run: run the same command ' +
    'again once the org answers, and the sweep looks at it again'
  );
}
