/**
 * How long a call that got no answer may still be running in the org it was
 * sent to.
 *
 * A process killed, or a connection that broke, during a call leaves the org
 * working on it: held on a lock by another transaction, a call was seen to
 * write its records 46 seconds after the process that sent it had ended.
 * Looked for before that, its records are not there, and a run taken up then
 * wrote them a second time. Records not found are records not written only
 * once the org can no longer be running the call.
 */

/** The code of what is refused while the org may still be running a call of the run. */
export const CALL_UNDERWAY = 'CALL_UNDERWAY';

/** How long Salesforce lets one transaction run, at most. */
export const LONGEST_CALL_MS = 10 * 60_000;

/** {@link LONGEST_CALL_MS}, as a sentence that sends someone to look for a call's records says it. */
export const LONGEST_CALL_WORDS = 'the longest a call runs';

/**
 * How long a call sent at `sentAt` may still run at `orgNow`, in
 * milliseconds, both dates by the org's clock; 0 once it has ended whatever
 * became of it. Never more than {@link LONGEST_CALL_MS}: a clock read wrong
 * that dates the call later than now moves its end no further.
 */
export function callLeftMs(sentAt: number, orgNow: number): number {
  const left = sentAt + LONGEST_CALL_MS - orgNow;
  // A date that cannot be read says nothing of the call: it may just have left.
  if (!Number.isFinite(left)) return LONGEST_CALL_MS;
  return Math.min(LONGEST_CALL_MS, Math.max(0, left));
}

/**
 * When what waits for a call may go on, in words: the date it is over at the
 * latest, by this machine's clock, as the reader's own says it, and the
 * minutes left until then, rounded up; the second that date is rounded to
 * makes no minute of its own.
 */
export function callEndsWords(until: string, leftMs: number): string {
  const minutes = Math.max(1, Math.ceil((leftMs - 1_000) / 60_000));
  return `${until}, in about ${String(minutes)} minute(s)`;
}

/**
 * Why a call is not settled while the org may still be running it, and from
 * when it may be: what is not there yet is not what it did not write.
 */
export function mayStillRunWords(until: string, leftMs: number): string {
  return (
    'the org may still be running it, which Salesforce lets last ten minutes at most, and what ' +
    `it writes would come after this read: ask again from ${callEndsWords(until, leftMs)}`
  );
}

/** The date `leftMs` from `now`, by this machine's clock, to the second above: what is said, and read. */
export function endsAt(leftMs: number, now: number = Date.now()): string {
  return new Date(Math.ceil((now + leftMs) / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}
