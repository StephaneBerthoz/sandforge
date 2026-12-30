/**
 * What the row of an update or of a delete is refused with, by SandForge and
 * not by the org, when someone changed its record: while its call waited to go
 * again (`connection/sentAgain.ts`, `connection/deletedAgain.ts`), or, of a
 * delete, after the pass read it (`removal/unlessChanged.ts`).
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

/**
 * What the row of a delete is refused with, unsent, when the org did not say
 * whether someone had changed its record since it was read
 * (`removal/unlessChanged.ts`): it may be sent again, once the org says.
 */
export const NOT_LOOKED_AT = 'NOT_LOOKED_AT';

/** Whether `errors`, a row's of an answer or of a port of ours, name one of `codes`. */
function names(errors: unknown, codes: readonly string[]): boolean {
  return (Array.isArray(errors) ? errors : [errors]).some((error: unknown) => {
    if (typeof error === 'string') return codes.some((code) => error.includes(code));
    // The name jsforce gives the code, the one an answer to one record has, or a port's of ours.
    const { statusCode, errorCode, code } = (error ?? {}) as Partial<Record<string, unknown>>;
    return codes.some((each) => (statusCode ?? errorCode ?? code) === each);
  });
}

/** Whether `errors`, of a row refused, say that its record may hold what was sent all the same. */
export function mayHoldWhatWasSent(errors: unknown): boolean {
  return names(errors, [MAY_BE_WRITTEN_THEN_CHANGED]);
}

/** Whether `errors`, of a row refused, say that its record was left as someone changed it. */
export function leftAsChanged(errors: unknown): boolean {
  return names(errors, [CHANGED_SINCE_SENT, MAY_BE_WRITTEN_THEN_CHANGED]);
}

/**
 * Whether `errors`, of a delete's row, say that its record stays for someone
 * who changed it, or who may have: what it hangs from is to stay too, or its
 * own delete would take the record along.
 */
export function leftWithWhatItHangsFrom(errors: unknown): boolean {
  return leftAsChanged(errors) || names(errors, [NOT_LOOKED_AT]);
}
