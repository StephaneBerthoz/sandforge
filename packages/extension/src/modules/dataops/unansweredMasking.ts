/**
 * What is said of the records of the call a masking stopped during, once it
 * is given up or listed as one that waits.
 *
 * A masking killed during a call, or cut off from the org, left the org to go
 * on with it, ten minutes at most (`callStillRunning`). Given up meanwhile, it
 * said that the records it left kept their values until a run masked them:
 * the org masked two hundred of them a minute later.
 */

import type { DataOpsAnonymizeResponse, MaskingUnanswered } from '@sandforge/shared';

import { callLeftMs, endsAt } from '../../core/common/callStillRunning.js';
import { idKey } from '../forge/sample/sampleRank.js';

/** A call of a masking no answer came of. */
export interface UnansweredMaskingCall {
  objectApiName: string;
  /** When it went, or when its run stopped, on this machine's clock. */
  at: string;
  /** The records it was sent. */
  ids: readonly string[];
}

/**
 * The records of `calls`, each once, and when the last of them is over;
 * undefined when there are none. This machine's clock dates the calls as they
 * go, and is the one read here: the org is asked nothing.
 */
export function unansweredOf(
  calls: readonly UnansweredMaskingCall[],
  now: number = Date.now(),
): Omit<MaskingUnanswered, 'inBackup'> | undefined {
  const records = new Set(
    calls.flatMap(({ objectApiName, ids }) =>
      ids.map((id) => `${objectApiName.toLowerCase()} ${idKey(id)}`),
    ),
  ).size;
  if (records === 0) return undefined;
  const leftMs = Math.max(...calls.map(({ at }) => callLeftMs(Date.parse(at), now)));
  return { records, ...(leftMs > 0 ? { until: endsAt(leftMs, now) } : {}) };
}

/** How the values of these records come back, a sentence. */
function wayBack({ until, inBackup }: MaskingUnanswered): string {
  if (!inBackup) return 'No backup kept here holds the values they had.';
  const when = until === undefined ? '' : ', asked from then on,';
  return `A restore of its backup${when} puts their values back.`;
}

/**
 * After what a masking left is said to keep its values: which records may not,
 * until when, and how they are given back. A space before it; empty when the
 * org answered each of its calls.
 */
export function unansweredSentence(unanswered: MaskingUnanswered | undefined): string {
  if (!unanswered) return '';
  const { records, until } = unanswered;
  const may =
    until === undefined
      ? `the org may have masked the ${records} record(s) it was sent`
      : `until ${until}, the org may still mask the ${records} record(s) it was sent`;
  return ` But the call it stopped during got no answer: ${may}. ${wayBack(unanswered)}`;
}

/** `replies`, whose result says what of a call without an answer the org may mask, and how it comes back. */
export function endingUnanswered<
  R extends { ended(result: DataOpsAnonymizeResponse['payload']): void },
>(replies: R, unanswered: MaskingUnanswered | undefined): R {
  if (!unanswered) return replies;
  return {
    ...replies,
    ended: (result: DataOpsAnonymizeResponse['payload']) =>
      replies.ended({
        ...result,
        message: `${result.message}${unansweredSentence(unanswered)}`,
        unanswered,
      }),
  };
}

/** The same in a listing, after how many records a masking left. */
export function unansweredAside(unanswered: MaskingUnanswered | undefined): string {
  if (!unanswered) return '';
  const { records, until } = unanswered;
  return until === undefined
    ? `, ${records} of a call without an answer, which the org may have masked`
    : `, ${records} of a call without an answer, which the org may still mask until ${until}`;
}
