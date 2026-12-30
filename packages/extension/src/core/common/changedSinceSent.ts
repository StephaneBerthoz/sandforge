/**
 * What the row of an update or of a delete is refused with, by the connection
 * and not by the org, when someone changed its record while its call waited to
 * go again (`connection/sentAgain.ts`, `connection/deletedAgain.ts`).
 */

/** The record is as whoever changed it left it: nothing of the call reached it. */
export const CHANGED_SINCE_SENT = 'CHANGED_SINCE_SENT';

/**
 * What a row is refused with instead when the org may have taken its update,
 * the answer lost, before someone changed the record: it may hold what was
 * sent, but for what they changed. What keeps an account of the values a run
 * wrote counts it as written ({@link mayHoldWhatWasSent}).
 */
export const MAY_BE_WRITTEN_THEN_CHANGED = 'MAY_BE_WRITTEN_THEN_CHANGED';

/** Whether `errors`, of a row refused, say that its record may hold what was sent all the same. */
export function mayHoldWhatWasSent(errors: unknown): boolean {
  return (Array.isArray(errors) ? errors : [errors]).some((error: unknown) => {
    if (typeof error === 'string') return error.includes(MAY_BE_WRITTEN_THEN_CHANGED);
    // The name jsforce gives the code, the one an answer to one record has, or a port's of ours.
    const { statusCode, errorCode, code } = (error ?? {}) as Partial<Record<string, unknown>>;
    return (statusCode ?? errorCode ?? code) === MAY_BE_WRITTEN_THEN_CHANGED;
  });
}
