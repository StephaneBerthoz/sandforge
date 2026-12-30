/**
 * What a record of a write call that broke once it was out is told: the call
 * threw where it may have written (`whatTheWriteLeft`) — a connection reset or
 * a timeout once the request was out, the edge saying the org failed it (502,
 * 504) — and its answer never came back.
 *
 * Seed's records said it; Sync's said the error alone, and a record a call
 * like it may have written read as one the org refused, which nothing wrote.
 * The words are the same for both, after what the call threw: `socket hang up
 * — The call was sent …`.
 *
 * An update and a delete go again of themselves (`sentAgain.ts`), and doing
 * them twice does no more than once: their records are told so
 * ({@link MAY_HAVE_BEEN_DONE}), and not that they are never sent again.
 */
export const MAY_HAVE_BEEN_WRITTEN =
  'The call was sent and its answer never came back: the org may hold this record, and whether ' +
  'it does is unknown. Counted as failed and never sent again, it is not among the records the ' +
  "run names as created, which its removal deletes; a sweep of the run's window shows what " +
  'its user created.';

/** What a record of an update or a delete is told, no answer to it having come. */
export const MAY_HAVE_BEEN_DONE =
  'The call was sent and its answer never came back: whether the org changed or deleted this ' +
  'record is unknown. Run this again once the org answers: doing it twice does no more than once.';

/**
 * The words of a record of such a call: what the call threw, then what became
 * of it, a call that `changes` records the org holds — an update, a delete —
 * apart from one that may have created some.
 */
export function mayHaveBeenWrittenWords(thrown: string, changes = false): string {
  return `${thrown} — ${changes ? MAY_HAVE_BEEN_DONE : MAY_HAVE_BEEN_WRITTEN}`;
}

/** Whether `error`, a record's, says its call was sent and never answered. */
export function neverAnswered(error: string): boolean {
  return error.includes(MAY_HAVE_BEEN_WRITTEN) || error.includes(MAY_HAVE_BEEN_DONE);
}

/**
 * What a run's result says of a call of it that was never answered, its
 * records counted as failed: the page of a run that counts none written said
 * that nothing was, and the org may hold them.
 */
export function mayHaveWrittenOf(errors: Iterable<readonly string[]>): { mayHaveWritten?: true } {
  for (const ofAnObject of errors) {
    if (ofAnObject.some(neverAnswered)) return { mayHaveWritten: true };
  }
  return {};
}
