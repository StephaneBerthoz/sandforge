/**
 * A session `sf` holds and could not renew: whether its org still takes it.
 *
 * `sf` says so in a warning alone and ends on exit 0 with the token it had
 * stored, of a login that ended as of a network that failed. A sandbox's
 * display says more, in `connectedStatus`; a scratch org's does not, and one
 * whose login had ended was imported as connected, for its first run to find
 * the session expired. One call to the org tells the two apart.
 */

import type { OrgReason } from '@sandforge/shared';
import { SF_LIMITS } from '@sandforge/shared';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isAuthError } from '../common/isAuthError.js';
import { networkFailureOf } from '../common/isNetworkError.js';
import { NoSfTokenError, type CliCredentials } from './ConnectionHelper.js';
import { connectionCheck } from './connectionChecks.js';
import { notOpenedReason, PanelWordedError } from './orgFailure.js';
import { proxiedConnection } from './proxiedConnection.js';
import { sfEnvironment, sfGoesAnotherWay } from './proxyFor.js';
import { whyNotReached } from './whyNotReached.js';

/** A session of one org, as the CLI gave it. */
export interface HeldSession {
  instanceUrl: string;
  accessToken: string;
  apiVersion?: string;
  /** Set for a scratch org, which nothing brings back once it was deleted. */
  scratch?: true;
}

/** Asks an org whether it takes a session; rejects with what it, or the network, answered. */
export type HeldSessionAsk = (session: HeldSession) => Promise<void>;

/** Longest the org may take to say whether it takes the session. */
const ASK_TIMEOUT_MS = 20_000;

/** Ask the org of `session` for what its API holds, which it lists to a session it takes. */
export async function askTheOrg(session: HeldSession): Promise<void> {
  const version = session.apiVersion ?? SF_LIMITS.DEFAULT_API_VERSION;
  const conn = await proxiedConnection({
    instanceUrl: session.instanceUrl,
    accessToken: session.accessToken,
    version,
  });
  await connectionCheck(conn, () =>
    conn.request(`/services/data/v${version}`, {
      retry: { maxRetries: 0 },
      timeout: ASK_TIMEOUT_MS,
    }),
  );
}

/** An org the CLI holds a session of that opens nothing: its login ended, or it was not reached. */
export class HeldSessionError extends PanelWordedError {
  constructor(reason: OrgReason) {
    super(reason.text, { reason });
    this.name = 'HeldSessionError';
  }
}

const loginEnded = (): HeldSessionError =>
  new HeldSessionError({ text: 'its login in the Salesforce CLI has ended', code: 'loginEnded' });

/** What the network said of a call that did not reach the org; nothing when the org answered. */
function unreachedBy(err: unknown): string | undefined {
  // jsforce gives up on a call past its limit in words of its own.
  if (err instanceof Error && err.name === 'AbortError') return 'timed out';
  return networkFailureOf(err);
}

/** The status Salesforce answers with at the address of an org that was deleted: see `webPage.ts`. */
const GONE = /\bHTTP 420\b|\bERROR_HTTP_420\b/;

/** Whether Salesforce answered that no org is at the address asked. */
function saysGone(err: unknown): boolean {
  const { errorCode } = (typeof err === 'object' && err !== null ? err : {}) as {
    errorCode?: unknown;
  };
  return GONE.test(`${String(errorCode)} ${extractErrorMessage(err)}`);
}

const orgGone = (scratch: boolean): HeldSessionError =>
  new HeldSessionError(
    scratch
      ? { text: 'Salesforce says this scratch org was deleted', code: 'scratchGone' }
      : { text: 'Salesforce says no org is at this address any more', code: 'orgGone' },
  );

/** Of a call that did not reach the org, for `why`: its certificate when `err` is of one. */
const notReached = (err: unknown, why: string): HeldSessionError =>
  new HeldSessionError(
    notOpenedReason(err) ?? {
      text: `the CLI could not renew its session, and the org was not reached: ${why}`,
      code: 'notReached',
      params: { why },
    },
  );

/**
 * `held`, or the session the CLI gives on a second read, whichever its org
 * takes. Read again once the org refused the first: a network that failed `sf`
 * and is back by then has it renewed, and a login is said to have ended only
 * when `sf` could not renew it either time.
 *
 * @param held - The session the CLI said it could not renew.
 * @param readAgain - Has the CLI read the session once more.
 * @param ask - Asks the org.
 * @throws {HeldSessionError} When the org takes none, is gone, or was not reached.
 */
export async function sessionTheOrgTakes(
  held: HeldSession,
  readAgain: () => Promise<CliCredentials>,
  ask: HeldSessionAsk,
): Promise<CliCredentials> {
  try {
    await ask(held);
    return { accessToken: held.accessToken, instanceUrl: held.instanceUrl };
  } catch (err: unknown) {
    const why = unreachedBy(err);
    if (why !== undefined) throw notReached(err, why);
    if (saysGone(err)) throw orgGone(held.scratch === true);
    if (!isAuthError(err)) {
      const said = extractErrorMessage(err);
      throw new HeldSessionError({
        text: `the CLI could not renew its session, and the org answered: ${said}`,
        code: 'orgAnswered',
        params: { said },
      });
    }
  }
  const again = await readAgain().catch((err: unknown) => {
    const why = unreachedBy(err);
    if (why !== undefined) throw notReached(err, why);
    if (err instanceof NoSfTokenError) throw loginEnded();
    throw err;
  });
  if (again.notRenewed !== true) return again;
  // The org answered SandForge: where sf goes another way, that way may be what failed it.
  if (sfGoesAnotherWay(held.instanceUrl)) {
    const conn = await proxiedConnection({ instanceUrl: held.instanceUrl }, sfEnvironment());
    const failed = await whyNotReached(conn);
    if (failed !== undefined) throw notReached(failed, unreachedBy(failed) ?? failed.said);
  }
  throw loginEnded();
}
