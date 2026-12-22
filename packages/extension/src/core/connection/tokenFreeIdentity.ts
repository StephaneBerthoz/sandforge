/**
 * jsforce asks an org who a session signs in as with the access token in the
 * address (`…/id/<org>/<user>?format=json&oauth_token=<token>`), and a call
 * that never reached the org fails on that address whole: "request to <url>
 * failed, reason: …". A script printed it in the log of a CI job, and the
 * panel showed it.
 *
 * Held where a connection is built, so that no reader of the error, its stack
 * among what it prints, has the token to hide.
 */

import type { Connection } from 'jsforce';
import { withoutSecrets } from '../common/withoutSecrets.js';

/** Have `conn` fail its identity call without the session's token, and hand it back. */
export function withTokenFreeIdentity<C extends Pick<Connection, 'identity'>>(conn: C): C {
  const ask = conn.identity;
  conn.identity = async (...args: Parameters<Connection['identity']>) => {
    try {
      return await ask.apply(conn as unknown as Connection, args);
    } catch (err: unknown) {
      if (err instanceof Error) {
        // The stack first: Node may write it from the message as it is read.
        if (err.stack !== undefined) err.stack = withoutSecrets(err.stack);
        err.message = withoutSecrets(err.message);
      }
      throw err;
    }
  };
  return conn;
}
