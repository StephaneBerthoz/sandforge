/**
 * A fake connection whose session ends as a command goes: from one call on,
 * the org refuses each as Salesforce does, and the refusal is noted as the
 * command's own connection notes it (`sfSession.ts`).
 */

import { noteRefusedSession, noteWrite } from '../../src/core/connection/refusedSession.js';
import { sessionRenewedWords } from '../sfFailure.js';

/** What an org answers a call under a session it stopped taking. */
export const SESSION_ENDED = 'INVALID_SESSION_ID: Session expired or invalid';

type Call = (...args: never[]) => Promise<unknown>;
type Sent = string | { url?: string };

/** The calls of a fake this ends: a query, a request, the deletes of an object. */
interface Calls {
  query?: Call;
  request?: Call;
  sobject?: (name: string) => { destroy?: Call };
}

/**
 * `conn`, refusing every call from the first `at` picks on: a query by its
 * text, a request by its URL, a delete as `DELETE <object>`. A delete it takes
 * is noted written, as an org's is.
 */
export function endingSession<C extends object>(
  conn: C,
  at: (call: string) => boolean,
  alias = 'TGT',
): C {
  const calls = conn as Calls;
  let ended = false;
  const refuseOnceEnded = (call: string): void => {
    ended ||= at(call);
    if (!ended) return;
    noteRefusedSession({ org: alias, alias, renewal: sessionRenewedWords(alias, 'sandbox') });
    throw new Error(SESSION_ENDED);
  };
  const { query, request, sobject } = calls;
  return {
    ...conn,
    query: async (soql: string, ...rest: never[]) => {
      refuseOnceEnded(soql);
      return query?.call(conn, soql as never, ...rest);
    },
    request: async (sent: Sent, ...rest: never[]) => {
      refuseOnceEnded(typeof sent === 'string' ? sent : (sent.url ?? ''));
      return request?.call(conn, sent as never, ...rest);
    },
    sobject: (name: string) => {
      const object = sobject?.call(conn, name) ?? {};
      const { destroy } = object;
      if (destroy === undefined) return object;
      return {
        ...object,
        destroy: async (...args: never[]) => {
          refuseOnceEnded(`DELETE ${name}`);
          const answer = await destroy.apply(object, args);
          noteWrite();
          return answer;
        },
      };
    },
  };
}
