/**
 * A command line whose session an org stopped taking part way through.
 *
 * A session checked as a script loads its org, and ended after — its time
 * was up, an administrator ended it —, failed the next call on Salesforce's
 * own "INVALID_SESSION_ID: Session expired or invalid", which every script
 * then ended on, some under a stack: of a clone or a sync, which reads one
 * org and writes another, it said neither which, nor what to do, and its
 * `--json` answered `FAILED`.
 *
 * The refusal is noted where the connection hears it
 * (`core/connection/refusedSession.ts`). Heard here, as the process exits,
 * is a run that did not go through and never said it: it ends on
 * `refused (SESSION_REFUSED): …`, with the org and the line that signs in to
 * it, which its `--json` answers too. That code says, as every refusal's
 * does, that nothing was written: a run that had written by then — a sync
 * whose second object could not be read — keeps the code of a failure, and is
 * told the org and the line without one. So is a run that did part of its
 * work, or ended on another reason, and one that ends on 0, as a dry run does
 * that could not read the rest of the org.
 *
 * Every script loads this file as it starts: it imports nothing that loads
 * more than itself.
 */

import {
  hasWritten,
  refusedSession,
  type RefusedSession,
} from '../src/core/connection/refusedSession.js';
import { FAILED_EXIT } from './exitCodes.js';
import {
  FAILED,
  KeptTail,
  SESSION_REFUSED,
  STDERR_KEPT,
  hear,
  isStopExit,
  noteRefusal,
  reasonOf,
  type ExitingProcess,
} from './jsonFailure.js';

/** The words of a refused session, as jsforce gives them. */
const REFUSED_WORDS =
  /\b(?:INVALID_SESSION_ID|INVALID_AUTH_HEADER|SESSION_EXPIRED|InvalidSessionId)\b|\bSession expired\b/;

/** The code the panel's connections say a session that ended under (`OrgConnectionError.ts`). */
const PANEL_WORDS = /\bORG_AUTH_EXPIRED\b/;

/** How the line that signs in to `alias` starts (`signInLine.ts`, which loads what tells orgs apart). */
const signsInTo = (alias: string): string => `sf org login web --alias ${alias}`;

/** A reason that gives the line which signs in to an org: it says itself whose session ended. */
const SAYS_WHOSE = signsInTo('');

/**
 * How a run that began its run file ends on an error (`sandforge-sync.ts`,
 * `sandforge-seed.ts`): it names what takes back what it created, which no
 * refusal follows.
 */
const NAMES_ITS_FILE = /\bstopped on an error; what it created is kept in /;

/** Why the run could not go on, what is left of one that had written, and what renews the session. */
export function lostSessionWords({ alias, renewal }: RefusedSession, wrote = false): string {
  return (
    `${alias} stopped taking the session this command was using: it expired, or was ended. ` +
    `${wrote ? 'What this command had written by then stays written. ' : ''}${renewal}`
  );
}

/**
 * The refusal of a run `err` ended, when an org refused its session: its code
 * and its words. Of a command that writes nothing itself, as an environment's.
 */
export function lostSessionRefusal(
  err: unknown,
): { code: typeof SESSION_REFUSED; message: string } | undefined {
  const refused = refusedSession();
  const said = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return refused !== undefined && REFUSED_WORDS.test(said)
    ? { code: SESSION_REFUSED, message: lostSessionWords(refused) }
    : undefined;
}

/** A refusal, as its line and its JSON say it. */
interface Refused {
  code: string;
  message: string;
}

/**
 * What refuses a run that wrote nothing, the session an org stopped taking
 * before the rest. A guard asks for its flag when it could not read the org,
 * and one that could not for want of a session named that flag alone: given
 * it, a job was refused again, or told nothing. Left as they are when nothing
 * was refused, once the session was renewed, or when the first says it. A
 * failure that quotes the org's own words of it is said once, by its code.
 *
 * @param stopped - Whether the run stopped on what it could not read or
 *   write, no refusal saying so: the session is then what refused it.
 */
export function lostSessionFirst<R extends Refused>(
  refusals: readonly R[],
  stopped = false,
): Array<R | Refused> {
  const lost = refusedSession();
  if (
    lost === undefined ||
    lost.renewed ||
    hasWritten() ||
    (refusals.length === 0 && !stopped) ||
    refusals[0]?.message.includes(signsInTo(lost.alias))
  ) {
    return [...refusals];
  }
  const others = refusals.filter(
    ({ code, message }) => code !== FAILED || !REFUSED_WORDS.test(message),
  );
  return [{ code: SESSION_REFUSED, message: lostSessionWords(lost) }, ...others];
}

/** The processes already heard: a command that asks twice says it once. */
const heard = new WeakSet<object>();

/**
 * Say, as `host` exits, that an org refused the session in use, unless the
 * run said it, or was stopped. Before `answerFailuresInJson`,
 * whose answer reads the line this one says.
 */
export function sayLostSession(host: ExitingProcess = process): void {
  if (heard.has(host)) return;
  heard.add(host);
  const kept = new KeptTail(STDERR_KEPT);
  hear(host.stderr, (text) => {
    kept.push(text);
  });
  host.once('exit', (exitCode) => {
    if (isStopExit(exitCode)) return;
    const said = kept.text();
    const wrote = hasWritten() || NAMES_ITS_FILE.test(said);
    const ending = reasonOf(said.split('\n')) ?? '';
    if (exitCode !== 0 && PANEL_WORDS.test(ending)) {
      // The panel's connections say the org and the line themselves: the code is left to note.
      if (!wrote) noteRefusal(SESSION_REFUSED, ending);
      return;
    }
    const refused = refusedSession();
    if (refused === undefined || said.includes(signsInTo(refused.alias))) return;
    const endedIt = REFUSED_WORDS.test(ending) && !ending.includes(SAYS_WHOSE);
    // Renewed since: what the run ended on, or did, is of the session it has now.
    if (refused.renewed && !endedIt) return;
    const whole = exitCode === FAILED_EXIT && endedIt && !wrote;
    host.stderr.write(
      `${whole ? `refused (${SESSION_REFUSED}): ` : ''}${lostSessionWords(refused, wrote)}\n`,
    );
  });
}
