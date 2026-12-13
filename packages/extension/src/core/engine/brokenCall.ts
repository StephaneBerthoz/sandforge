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
 */
export const MAY_HAVE_BEEN_WRITTEN =
  'The call was sent and its answer never came back: the org may hold this record, and whether ' +
  'it does is unknown. Counted as failed and never sent again, it is not among the records the ' +
  "run names as created, which its removal takes back; a sweep of the run's window shows what " +
  'its user created.';

/** The words of a record of such a call: what the call threw, then {@link MAY_HAVE_BEEN_WRITTEN}. */
export function mayHaveBeenWrittenWords(thrown: string): string {
  return `${thrown} — ${MAY_HAVE_BEEN_WRITTEN}`;
}
