/**
 * The session the headless tools share.
 *
 * Both CLIs authenticate the same way, and the way is not obvious: `sf org
 * display` answers with the org's CURRENT instance URL but dumps the STORED
 * access token, which Salesforce can refuse on an org the CLI happily lists
 * as "Connected". Only `sf org auth show-access-token` refreshes through the
 * stored OAuth session. The extension learnt that on a live org in 2026-08 and
 * says so at length in `core/connection/ConnectionHelper.ts`; the clone CLI
 * had to learn it a second time, in 2026-09, when every run of it ended in
 * `INVALID_AUTH_HEADER` before reading a single object.
 *
 * One copy, so the third tool does not have to learn it a third time: the
 * token comes from the extension's own CLI read.
 */

import { z } from 'zod';
import jsforce from 'jsforce';
import { HttpProxyTransport } from 'jsforce/lib/transport';
import { expiredScratchDate } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { isAuthError } from '../src/core/common/isAuthError.js';
import { isNetworkError } from '../src/core/common/isNetworkError.js';
import {
  isUsableAccessToken,
  NoSfTokenError,
  refreshTokenViaCli,
  type CliCredentials,
} from '../src/core/connection/ConnectionHelper.js';
import { cliLoginEnded } from '../src/core/connection/cliLoginEnded.js';
import { sessionNotRenewed, sfDocumentOf } from '../src/core/connection/sfDocument.js';
import { SfNoAnswerError } from '../src/core/connection/SfNoAnswerError.js';
import { askSf, quoted, type SfAnswer } from '../src/core/connection/sfRun.js';
import { SF_ALIAS_RE } from './commandLine.js';
import {
  mayBeTheNetwork,
  notReachedRefusal,
  sessionRefusal,
  sessionRenewedWords,
  sfDisplayFailure,
  SfSessionError,
} from './sfFailure.js';
import {
  asItsAgentTakes,
  namedProxyFor,
  proxyFor,
  sfEnvironment,
  sfGoesAnotherWay,
} from '../src/core/connection/proxyFor.js';
import { hearRefusedSession, noteRefusedSession } from '../src/core/connection/refusedSession.js';
import { kindShown, signInLine } from '../src/core/connection/signInLine.js';
import { withTokenFreeIdentity } from '../src/core/connection/tokenFreeIdentity.js';
import { sayingWhoAnswered } from '../src/core/connection/whoAnswered.js';
import { whyNotReached } from '../src/core/connection/whyNotReached.js';
import { alsoSaying, orgNotReachedOf } from '../src/core/common/orgNotReached.js';
import { startFirstCountAt } from '../src/core/precheck/orgKindLive.js';
import { tallyInForce } from '../src/core/connection/requestTally.js';

/** The version of the API every connection of the command lines speaks. */
const API_VERSION = '66.0';

/** An authenticated org, as the `sf` CLI knows it. */
export interface SfOrg {
  alias: string;
  username: string;
  instanceUrl: string;
  accessToken: string;
  /**
   * The CLI shows a scratch org: `sf org display` names its Dev Hub. Absent
   * otherwise. A scratch org says `IsSandbox` true, as a sandbox does, and
   * nothing the org itself says tells the two apart.
   */
  scratch?: true;
  /**
   * The org's own id, as `sf org display` shows it: what a gate notes what it
   * says of its storage under, and finds what runs wrote to it by. Absent
   * when the display shows none.
   */
  orgId?: string;
}

/**
 * Reads a live token for an org through the `sf` CLI, told the instance URL
 * `sf org display` has just shown, which it does not ask for again.
 */
export type SfTokenReader = (
  alias: string,
  shown?: { instanceUrl: string },
) => Promise<CliCredentials>;

/**
 * What each run of `sf org display` sends the org: asked live, it asks the
 * org for its API versions once, which the org counts against its day. A scratch org's
 * display reads its Dev Hub too, on the Dev Hub's day, not the org's.
 */
const DISPLAY_REQUESTS = 1;

/**
 * The requests loading each org sent it through `sf`, until its first
 * connection ({@link makeConn}) takes them for its count: the org counted
 * them, and a run's count did not, one for each `sf` command that loaded it.
 */
const sentLoading = new WeakMap<SfOrg, number>();

/**
 * The requests loading `org` sent it through `sf`, for the one count that
 * takes them: nothing for whoever asks next. A command line that reads an org
 * through connections it does not make itself, as the panel's handlers do,
 * takes them here for its own count.
 */
export function takeLoadingRequests(org: SfOrg): number {
  const loading = sentLoading.get(org) ?? 0;
  sentLoading.delete(org);
  return loading;
}

/** The fields of `sf org display --json` a session is made of. */
const shownSchema = z
  .object({
    id: z.unknown(),
    instanceUrl: z.string().nullish(),
    username: z.string().nullish(),
    devHubId: z.unknown(),
    status: z.unknown(),
    expirationDate: z.unknown(),
    connectedStatus: z.unknown(),
  })
  .partial()
  .loose();

/** What `sf org display` showed of an org. */
type ShownSession = z.infer<typeof shownSchema>;

/** Where every org signs in, a Dev Hub `sf` does not name among them. */
const SIGN_IN_HOST = 'https://login.salesforce.com';

/**
 * Refuse `alias` with why nothing at `url` is reached from here, when nothing
 * is: asked where `sf` failed as it does with no network, or behind a proxy
 * that refuses it, whose own words say neither.
 *
 * @throws {SfSessionError} When the call reached no one at `url`.
 */
async function refuseNotReached(
  alias: string,
  url: string,
  env: NodeJS.ProcessEnv = process.env,
  before?: string,
): Promise<void> {
  const nobody = { alias, username: '', instanceUrl: url, accessToken: '' };
  // Not heard: it has no session, and an org that says so has ended none.
  const why = await whyNotReached(connectionOf(nobody, env));
  if (why === undefined) return;
  const alone = env !== process.env && sfGoesAnotherWay(url);
  throw notReachedRefusal(
    alias,
    alone ? alsoSaying(why, 'sf goes through the proxy whatever NO_PROXY names.') : why,
    before,
  );
}

/**
 * {@link refuseNotReached}, by the way `sf` goes: what it could not do says
 * nothing of a way it does not take.
 *
 * @param before - What `sf` did not do, for an org that answered SandForge.
 */
async function refuseSfNotReached(alias: string, url: string, before?: string): Promise<void> {
  await refuseNotReached(alias, url, sfEnvironment(), before);
}

/** The refusal of an org `sf org display` did not show, for the network where it is to blame. */
async function refuseDisplay(alias: string, err: unknown): Promise<never> {
  if (mayBeTheNetwork(err)) await refuseSfNotReached(alias, SIGN_IN_HOST);
  throw sfDisplayFailure(alias, err);
}

/**
 * What `sf org display` shows of `alias`, whether it said that it could not
 * renew the session, and how many times it ran to show it: twice where its
 * first answer came through no pipe ({@link askSf}).
 *
 * @throws {SfSessionError} When `sf` is missing, gives no answer, or answers
 *   with an error or with no JSON.
 */
async function displayOf(
  alias: string,
): Promise<{ shown: ShownSession; notRenewed: boolean; runs: number }> {
  let answer: SfAnswer;
  try {
    answer = await askSf(['org', 'display', '--target-org', alias, '--json']);
  } catch (err: unknown) {
    return refuseDisplay(alias, err);
  }
  const { stdout, stderr, runs, failure } = answer;
  if (failure) {
    return refuseDisplay(alias, Object.assign(new Error(failure.message), { stdout, stderr }));
  }
  const document = sfDocumentOf(stdout);
  if (document === undefined) {
    throw new SfSessionError(
      alias,
      `sf could not show ${alias}: "sf org display" ended without an error and printed ` +
        `${stdout.trim().length} characters that are no JSON answer. Run "sf org display ` +
        `--target-org ${alias} --json" in a terminal to read them.`,
    );
  }
  const shown = shownSchema.safeParse(document.result ?? {});
  return {
    shown: shown.success ? shown.data : {},
    notRenewed: sessionNotRenewed(document),
    runs,
  };
}

/**
 * `readToken` of the org shown; an `sf` that gave it no answer refused as its
 * display is, and one that gave no token as a session to sign in to again.
 */
async function tokenOf(
  alias: string,
  shown: ShownSession,
  instanceUrl: string,
  readToken: SfTokenReader,
): Promise<CliCredentials> {
  try {
    return await readToken(alias, { instanceUrl });
  } catch (err: unknown) {
    if (mayBeTheNetwork(err)) await refuseSfNotReached(alias, instanceUrl);
    if (err instanceof SfNoAnswerError) throw sfDisplayFailure(alias, err);
    const said = err instanceof NoSfTokenError ? err.said : extractErrorMessage(err);
    throw sessionRefusal(
      alias,
      `sf gave no session for ${alias}${said ? `: ${said}` : ''}`,
      kindShown(shown),
    );
  }
}

/** Longest the org may take to say whether it takes a session `sf` could not renew. */
const SESSION_CHECK_TIMEOUT_MS = 20_000;

/**
 * How many times the org is asked it at most: an answer that never came says
 * nothing of the session, and one connection dropped had the command go on.
 */
const SESSION_CHECKS_MOST = 2;

/** Whether the answer to a call never came: its connection was lost, or it was given up on. */
const neverAnswered = (err: unknown): boolean =>
  isNetworkError(err) || (err instanceof Error && err.name === 'AbortError');

/**
 * Ask the org whether it takes the session `sf` holds and could not renew,
 * once, or once more where its answer never came. `sf` says so in a warning,
 * ends on exit 0 and gives the token it had stored: an expired session went on
 * to the command's first read, and a clone ended on the stack of its
 * INVALID_SESSION_ID, with neither the org nor the sign-in named. A login that
 * ended may leave a token that still works, and any failure but a refused
 * session, or an org not reached, is left to the command's own first read.
 *
 * @returns How many requests it sent the org.
 * @throws {SfSessionError} When the org refuses the session, or is not
 *   reached; for the proxy `sf` goes through, where it is what refused `sf`.
 */
async function refuseEndedSession(org: SfOrg, shown: ShownSession, sent = 1): Promise<number> {
  try {
    // Not heard: this check names the org and what to do itself.
    await connectionOf(org).request(`/services/data/v${API_VERSION}`, {
      retry: { maxRetries: 0 },
      timeout: SESSION_CHECK_TIMEOUT_MS,
    });
    return sent;
  } catch (err: unknown) {
    const notReached = orgNotReachedOf(err);
    if (notReached !== undefined) throw notReachedRefusal(org.alias, notReached);
    if (!isAuthError(err)) {
      return sent < SESSION_CHECKS_MOST && neverAnswered(err)
        ? refuseEndedSession(org, shown, sent + 1)
        : sent;
    }
    const status = typeof shown.connectedStatus === 'string' ? shown.connectedStatus : '';
    const refused =
      `${org.alias} refused the session sf holds for it (${extractErrorMessage(err)}), and sf ` +
      'could not renew it';
    // The org answered this call: where sf goes another way, that way may be what failed it.
    if (!cliLoginEnded(status) && sfGoesAnotherWay(org.instanceUrl)) {
      await refuseSfNotReached(org.alias, org.instanceUrl, refused);
    }
    const why = status === '' || status === 'Connected' ? '' : ` (${quoted(status) ?? ''})`;
    throw sessionRefusal(org.alias, `${refused}${why}`, kindShown(shown));
  }
}

/**
 * The org an `sf` alias names, with a token Salesforce takes.
 *
 * @param alias - The `sf` alias of the org.
 * @param readToken - How the token is read; the extension's CLI read unless
 *   a test gives another.
 * @throws {SfSessionError} When the CLI gives no usable token, or one the org
 *   refuses; the message says what to do.
 */
export async function loadOrg(
  alias: string,
  readToken: SfTokenReader = refreshTokenViaCli,
): Promise<SfOrg> {
  // On Windows sf is sf.cmd, which only a shell starts, and cmd.exe acts on
  // metacharacters (`&`, `|`, `>`, `^`, `"`): an alias that holds one is
  // refused before anything runs.
  if (!SF_ALIAS_RE.test(alias)) {
    throw new Error(
      `Invalid SF org alias: "${alias}" (an alias or a username: letters, digits, _ . @ + and -, ` +
        'not starting with . @ + or -)',
    );
  }
  // The username and the org's current instance, from `sf org display`. Its
  // token is not read: CLI 2.150 prints "[REDACTED] Use 'sf org auth
  // show-access-token' to view" there, and this session used to fall back on
  // it whenever show-access-token did not answer, sending that sentence as the
  // token. The extension's read tries show-access-token first and takes
  // display's token only where it is a real one.
  const { shown, notRenewed, runs } = await displayOf(alias);
  // A scratch org past its expiration date is gone: Salesforce deletes it. Its
  // stored token still reads as one, and the first call came back HTTP 420
  // with an HTML page on an expired one (2026-11-13), the display saying
  // "Deleted". No sign-in brings it back, so the message names what does.
  if (typeof shown.devHubId === 'string' && shown.devHubId !== '') {
    const expiredOn =
      typeof shown.expirationDate === 'string'
        ? expiredScratchDate(
            { orgType: 'Scratch', metadata: { expirationDate: shown.expirationDate } },
            new Date().toISOString().slice(0, 10),
          )
        : undefined;
    if (expiredOn !== undefined || shown.status === 'Deleted') {
      throw new SfSessionError(
        alias,
        `The scratch org '${alias}' ${expiredOn !== undefined ? `expired on ${expiredOn}` : 'is deleted'}: ` +
          'Salesforce deletes a scratch org when it expires, and no sign-in brings it back. ' +
          'Create a new one ("sf org create scratch") and give its alias.',
      );
    }
  }
  if (!shown.instanceUrl) {
    throw sessionRefusal(
      alias,
      `sf org display did not return a usable session for alias '${alias}'`,
    );
  }
  // Asked for the token next, sf would wait for a network that is down as long
  // as it just did.
  if (notRenewed && !cliLoginEnded(String(shown.connectedStatus))) {
    await refuseNotReached(alias, shown.instanceUrl);
  }
  const live = await tokenOf(alias, shown, shown.instanceUrl, readToken);
  if (!isUsableAccessToken(live.accessToken)) {
    // A CI job has no browser for `sf org login web`, which was the one way
    // the message named: it signs in with a JWT or an auth URL.
    throw new SfSessionError(
      alias,
      `The Salesforce CLI showed no usable access token for alias '${alias}'. Sign in again ` +
        `with "${signInLine(alias, kindShown(shown))}" where a browser opens; in a CI job, with ` +
        `"sf org login jwt --alias ${alias}" (a client id, a key file and a username) or ` +
        `"sf org login sfdx-url --alias ${alias} --sfdx-url-file <file>" (see ci-examples/README.md).`,
    );
  }
  const org: SfOrg = {
    alias,
    username: shown.username ?? '',
    // The instance the token was read for, which the CLI reports afresh.
    instanceUrl: live.instanceUrl ?? shown.instanceUrl,
    accessToken: live.accessToken,
    ...(typeof shown.id === 'string' && shown.id !== '' ? { orgId: shown.id } : {}),
    // The extension types a scratch org by the same word of the display
    // (`SfdxBridge.findOrg`).
    ...(typeof shown.devHubId === 'string' && shown.devHubId !== ''
      ? { scratch: true as const }
      : {}),
  };
  let sent = DISPLAY_REQUESTS * runs + Math.max(0, live.sfRequests ?? 0);
  if (live.notRenewed === true) {
    sent += await refuseEndedSession(org, shown);
  }
  // Of a command counted whole, its own count takes them; the first connection's otherwise.
  const command = tallyInForce();
  if (command) command.add(sent);
  else sentLoading.set(org, sent);
  return org;
}

/**
 * The proxy a connection to `url` goes through, or nothing for a direct one:
 * the rule the panel's connections keep too (`core/connection/proxyFor.ts`).
 */
export { proxyFor };

/**
 * A connection to the org, through the proxy the environment names for its
 * instance ({@link proxyFor}), or straight to it. jsforce's own transport
 * would take its proxy from the environment as it loaded, NO_PROXY unread: a
 * direct connection is given a proxy transport with no proxy, which jsforce's
 * request reads as none.
 *
 * The first connection made of a loaded org counts, from its first count,
 * the requests the `sf` commands that loaded it sent the org
 * (`startFirstCountAt`); a second one, as a checkpoint's own, does not count
 * them again.
 */
function connectionOf(org: SfOrg, env: NodeJS.ProcessEnv = process.env): Connection {
  const proxy = proxyFor(org.instanceUrl, env);
  const conn = new jsforce.Connection({
    instanceUrl: org.instanceUrl,
    accessToken: org.accessToken,
    version: API_VERSION,
    ...(proxy !== undefined ? { httpProxy: asItsAgentTakes(proxy) } : {}),
  });
  if (proxy === undefined) conn._transport = new HttpProxyTransport('');
  startFirstCountAt(conn, takeLoadingRequests(org));
  return withTokenFreeIdentity(
    sayingWhoAnswered(conn, (url) => namedProxyFor(url, env), org.alias),
  );
}

/**
 * The connection a command works over ({@link connectionOf}): a session the
 * org stops taking as the command goes is noted with the alias it is of,
 * which the command ends on (`lostSession.ts`).
 */
export function makeConn(org: SfOrg, env: NodeJS.ProcessEnv = process.env): Connection {
  return hearRefusedSession(connectionOf(org, env), () => {
    const kind = org.scratch === true ? 'scratch' : kindShown({ instanceUrl: org.instanceUrl });
    noteRefusedSession({
      org: org.alias,
      alias: org.alias,
      renewal: sessionRenewedWords(org.alias, kind),
    });
  });
}

/**
 * Count each request a connection sends from now on, as the org counts it,
 * SOAP calls included, and those of `sf` that loaded the org for its first
 * connection: the extension's count, which a checkpoint's runs read too.
 */
export { countRequests } from '../src/core/precheck/orgKindLive.js';
