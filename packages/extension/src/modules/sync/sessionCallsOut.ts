/**
 * The writes sent over a session of an org -- the removal of what a run
 * wrote, a cleanup, the erasure of a person, the undo of a rewind --, each
 * noted while it is out (`CallsOut`): killed during one, a rewind waits for
 * the org to be done with it, as it does for a call of the run itself.
 */

import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { CallsOut, type CallerKind, type CallGoing, type CallsOutOptions } from './callsOut.js';

/** A session that writes. */
type WritingSession = Pick<RemovalOrg, 'update' | 'destroy' | 'bulkDestroy'> & {
  create?(objectApiName: string, records: Array<Record<string, unknown>>): Promise<unknown>;
};

/** Send a call, noted while it is out: what a call the session does not send itself goes through. */
export type NotedCall = <Answer>(call: CallGoing, send: () => Promise<Answer>) => Promise<Answer>;

/** What the writes of a session are noted by. */
export interface SessionCaller {
  by: CallerKind;
  runId: string;
  /** The Organization Id of the org, asked once, before the first write: its notes go under it. */
  orgId: () => Promise<string | undefined>;
}

/** The notes of a caller, its org asked once; none where the org does not say its id. */
type NotesAsked = () => Promise<CallsOut | undefined>;

function callsOutOf({ by, runId, orgId }: SessionCaller, options?: CallsOutOptions): NotesAsked {
  let asked: Promise<CallsOut | undefined> | undefined;
  return () =>
    (asked ??= orgId().then(
      (id) => (id === undefined ? undefined : new CallsOut({ orgId: id, runId, by }, options)),
      () => undefined,
    ));
}

const sendingWith =
  (callsOut: NotesAsked): NotedCall =>
  async (call, send) => {
    const calls = await callsOut();
    return calls ? calls.through(call, send) : send();
  };

/** What sends the calls of a run that writes through no session, each noted while it is out. */
export function notedCalls(caller: SessionCaller, options?: CallsOutOptions): NotedCall {
  return sendingWith(callsOutOf(caller, options));
}

/**
 * `session`, each of its writes noted while it is out, and `noted` for one
 * sent beside it. The writes go on unnoted where the org does not say its id.
 */
export function writesNoted<Session extends WritingSession>(
  session: Session,
  caller: SessionCaller,
  options?: CallsOutOptions,
): Session & { noted: NotedCall } {
  const callsOut = callsOutOf(caller, options);
  const noted = sendingWith(callsOut);
  const { bulkDestroy, create } = session;
  return {
    ...session,
    noted,
    update: (objectApiName, records, condition) =>
      noted({ doing: 'update', objectApiName, rows: records.length }, () =>
        session.update(objectApiName, records, condition),
      ),
    destroy: (objectApiName, ids) =>
      noted({ doing: 'delete', objectApiName, rows: ids.length }, () =>
        session.destroy(objectApiName, ids),
      ),
    ...(create
      ? {
          create: (objectApiName: string, records: Array<Record<string, unknown>>) =>
            noted({ doing: 'insert', objectApiName, rows: records.length }, () =>
              create(objectApiName, records),
            ),
        }
      : {}),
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
