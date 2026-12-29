/**
 * The writes sent over a session of an org -- the removal of what a run
 * wrote, a cleanup, the erasure of a person --, each noted while it is out
 * (`CallsOut`): killed during one, a rewind waits for the org to be done with
 * it, as it does for a call of the run itself.
 */

import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { CallsOut, type CallerKind, type CallGoing, type CallsOutOptions } from './callsOut.js';

/** A session that writes. */
type WritingSession = Pick<RemovalOrg, 'update' | 'destroy' | 'bulkDestroy'>;

/** Send a call, noted while it is out: what a call the session does not send itself goes through. */
export type NotedCall = <Answer>(call: CallGoing, send: () => Promise<Answer>) => Promise<Answer>;

/** What the writes of a session are noted by. */
export interface SessionCaller {
  by: CallerKind;
  runId: string;
  /** The Organization Id of the org, asked once, before the first write: its notes go under it. */
  orgId: () => Promise<string | undefined>;
}

/**
 * `session`, each of its writes noted while it is out, and `noted` for one
 * sent beside it. The writes go on unnoted where the org does not say its id.
 */
export function writesNoted<Session extends WritingSession>(
  session: Session,
  { by, runId, orgId }: SessionCaller,
  options?: CallsOutOptions,
): Session & { noted: NotedCall } {
  let asked: Promise<CallsOut | undefined> | undefined;
  const callsOut = (): Promise<CallsOut | undefined> =>
    (asked ??= orgId().then(
      (id) => (id === undefined ? undefined : new CallsOut({ orgId: id, runId, by }, options)),
      () => undefined,
    ));
  const noted: NotedCall = async (call, send) => {
    const calls = await callsOut();
    return calls ? calls.through(call, send) : send();
  };
  const { bulkDestroy } = session;
  return {
    ...session,
    noted,
    update: (objectApiName, records) =>
      noted({ doing: 'update', objectApiName, rows: records.length }, () =>
        session.update(objectApiName, records),
      ),
    destroy: (objectApiName, ids) =>
      noted({ doing: 'delete', objectApiName, rows: ids.length }, () =>
        session.destroy(objectApiName, ids),
      ),
    ...(bulkDestroy
      ? {
          bulkDestroy: async (objectApiName, ids, signal, opened) => {
            const calls = await callsOut();
            const note = calls?.noted({ doing: 'delete', objectApiName, rows: ids.length });
            // One that throws was closed, or may have been: the org goes on with it, and its note stays.
            const answer = await bulkDestroy(objectApiName, ids, signal, async (jobId) => {
              note?.opened(jobId);
              await opened?.(jobId);
            });
            note?.answered();
            return answer;
          },
        }
      : {}),
  } as Session & { noted: NotedCall };
}
