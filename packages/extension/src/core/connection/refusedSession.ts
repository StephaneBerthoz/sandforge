/**
 * The session an org stopped taking while it was being used.
 *
 * A session is checked, and renewed through the CLI, where a connection is
 * asked for. One that ends after that — its time was up, an administrator
 * ended it — failed the next call with Salesforce's own words, "Session
 * expired or invalid", which name neither the org, in a run that reads one
 * and writes another, nor what to do. jsforce's error says no more: heard
 * here where the answer comes in, on the connection it came to, the refusal
 * is noted with the org it is of, for whoever words the error to name
 * ({@link refusedSession}).
 *
 * The panel notes the orgs of its registry (`ConnectionHelper.ts`), a
 * command line the aliases it loads (`cli/sfSession.ts`).
 */

import type { Connection } from 'jsforce';
import { wroteToTheOrg, type SentCall } from './writeTaken.js';

/** An org that refused the session in use, as the refusal is said. */
export interface RefusedSession {
  /** What the panel or the command line knows the org by: its id in the registry, or its alias. */
  org: string;
  /** Its alias, as the words name it. */
  alias: string;
  /** What renews the session, in sentences, where the reader is. */
  renewal: string;
}

/**
 * How long a refusal is taken for the reason of an error that says a session
 * was refused, and not which: a run may catch the refusal, finish what it can
 * and say it at its end, each call to the org refused again meanwhile.
 */
const REFUSED_WITHIN_MS = 10 * 60_000;

/** The refusals noted, by org, the last one last. */
const refused = new Map<string, RefusedSession & { renewed: boolean; at: number }>();

/** Note that `session.org` refused the session in use. */
export function noteRefusedSession(session: RefusedSession, now: number = Date.now()): void {
  refused.delete(session.org);
  refused.set(session.org, { ...session, renewed: false, at: now });
}

/**
 * Note that `org` took a session: the one it refused before was renewed. The
 * refusal is kept, for the operation it stopped to be named by: another may
 * have renewed the session before that one said its error.
 */
export function noteTakenSession(org: string): void {
  const noted = refused.get(org);
  if (noted !== undefined) noted.renewed = true;
}

/** Whether an org took a write of this process: see {@link hasWritten}. */
let written = false;

/** Note that an org took a write of this process. */
export function noteWrite(): void {
  written = true;
}

/**
 * Whether an org took a write of this process, whichever org and whatever
 * it wrote: a command line whose session ended once it had is not one that
 * was refused, and what it wrote is still there.
 */
export function hasWritten(): boolean {
  return written;
}

/** Forget every refusal noted, and the writes. A test's. */
export function forgetRefusedSessions(): void {
  refused.clear();
  written = false;
}

/** The org that refused its session last, a moment ago; nothing when none did. */
export function refusedSession(
  now: number = Date.now(),
): (RefusedSession & { renewed: boolean }) | undefined {
  const last = [...refused.values()].at(-1);
  if (last === undefined || now - last.at > REFUSED_WITHIN_MS) return undefined;
  const { org, alias, renewal, renewed } = last;
  return { org, alias, renewal, renewed };
}

/** Whose session ended, and what renews it, in the panel's words. */
export function sessionEndedWords({ alias, renewal }: RefusedSession): string {
  return `The session with "${alias}" expired while it was used. ${renewal}`;
}

/**
 * What an answer that refuses the session says, beside HTTP 401: SOAP answers
 * a fault under HTTP 500, and the Bulk API 1.0 its own word under 400.
 */
const REFUSED_BODY = /\b(?:INVALID_SESSION_ID|INVALID_AUTH_HEADER|InvalidSessionId)\b/;

/** Whether the org refused the session in `response`, an answer as jsforce's transport gives it. */
function refusesTheSession(response: unknown): boolean {
  if (typeof response !== 'object' || response === null) return false;
  const { statusCode, body } = response as { statusCode?: unknown; body?: unknown };
  if (typeof statusCode !== 'number' || statusCode < 400) return false;
  return statusCode === 401 || (typeof body === 'string' && REFUSED_BODY.test(body));
}

/**
 * Have `heard` told each time the org refuses the session of `conn`, before
 * the call that met it fails, whichever API it went through: every one of
 * jsforce's goes through the connection's transport. The first write the org
 * takes is noted there too ({@link hasWritten}). The answer is given on as
 * it came. A connection with no transport, a test's, is left as it is.
 */
export function hearRefusedSession<C extends object>(conn: C, heard: () => void): C {
  const transport = (conn as Partial<Connection>)._transport;
  if (typeof transport?.httpRequest !== 'function') return conn;
  const carry = transport.httpRequest.bind(transport);
  transport.httpRequest = (...args: Parameters<Connection['_transport']['httpRequest']>) => {
    const answer = carry(...args);
    const hearWrite = (response?: Parameters<typeof wroteToTheOrg>[1]): void => {
      if (!written && wroteToTheOrg(args[0] as SentCall, response)) noteWrite();
    };
    answer.then(
      (response) => {
        if (refusesTheSession(response)) heard();
        else hearWrite(response);
      },
      () => hearWrite(),
    );
    return answer;
  };
  return conn;
}
