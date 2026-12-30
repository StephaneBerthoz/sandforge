/**
 * What `sf` said when it could not show an org, read as what to do about it.
 *
 * Kept apart from the session (`sfSession.ts`), which builds jsforce
 * connections: a command that relays the refusal tells it from any other
 * failure by its class, and the tests that stand a session of their own in
 * for the real one keep this file as it is.
 */

import { SF_CLI_INSTALL_URL, SF_CLI_MISSING_MESSAGE } from '@sandforge/shared';
import { isNetworkError } from '../src/core/common/isNetworkError.js';
import type { OrgNotReachedError, RefusedOnTheWay } from '../src/core/common/orgNotReached.js';
import { tlsNotOpened, tlsRefusalOf } from '../src/core/common/tlsNotOpened.js';
import { withoutWebPage } from '../src/core/common/webPage.js';
import { cliLoginEnded } from '../src/core/connection/cliLoginEnded.js';
import { sfDocumentOf, type SfDocument } from '../src/core/connection/sfDocument.js';
import { SfNoAnswerError, sfIsMissing } from '../src/core/connection/SfNoAnswerError.js';
import { SANDBOX_HOST_WORDS, signInLine } from '../src/core/connection/signInLine.js';
import { doctorCommand } from './invocation.js';
import {
  noteRefusal,
  ORG_TEMPORARILY_UNREACHABLE,
  ORG_UNKNOWN,
  SESSION_REFUSED,
  SF_MISSING,
  SF_SILENT,
  SF_TIMEOUT,
  type NotedCode,
} from './jsonFailure.js';

export { sfIsMissing };

/** What `sf` could not do for an alias, as `--json` codes it. */
export type SfSessionCode = Extract<
  NotedCode,
  | 'SF_MISSING'
  | 'SF_SILENT'
  | 'SF_TIMEOUT'
  | 'ORG_UNKNOWN'
  | 'SESSION_REFUSED'
  | RefusedOnTheWay
  | 'ORG_TEMPORARILY_UNREACHABLE'
>;

/**
 * Why `sf` could not show an org, said as what to do about it: the CLI is
 * missing, gave no answer, does not know the alias, or said why itself.
 * `reason` leaves out what was not done, which a command that relays it says
 * in its own words; the message says it of the org alone, which a
 * verification reads after the target it has already read.
 *
 * Its code is noted as it is made: a command run with `--json` that ends on
 * it answers it on stdout (`jsonFailure.ts`), and one that relays it under a
 * code of its own answers that one.
 */
export class SfSessionError extends Error {
  constructor(
    readonly alias: string,
    readonly reason: string,
    readonly code: SfSessionCode = SESSION_REFUSED,
    options?: ErrorOptions,
  ) {
    super(`${reason} Nothing was read from ${alias}.`, options);
    this.name = 'SfSessionError';
    // A refusal, not a fault: the clone and the cleanup print a fault's stack
    // after FATAL, and the frames of this one would bury what to do.
    this.stack = this.message;
    noteRefusal(code, this.message, reason);
  }
}

/**
 * The sentence a refusal of sf ends on: each says one thing that is wrong,
 * and the command it names reads at once what else the machine lacks.
 */
export function doctorSentence(): string {
  return `"${doctorCommand()}" checks the Salesforce CLI and lists the orgs it holds.`;
}

/** `text` without {@link doctorSentence}, where it is said already, or read in that report. */
export function withoutDoctor(text: string): string {
  return text.replace(` ${doctorSentence()}`, '');
}

/** `reason`, closed as a sentence, then {@link doctorSentence}. */
function withDoctor(reason: string): string {
  return `${reason}${/[.!?]$/.test(reason) ? '' : '.'} ${doctorSentence()}`;
}

/**
 * What signs in to an org again, where a browser opens and in a CI job.
 *
 * @param kind - What the org is, when `sf` showed enough of it to say.
 */
function signInAgain(alias: string, kind?: string): string {
  return (
    `Sign in to it again with "${signInLine(alias, kind)}"` +
    `${kind === undefined ? `, ${SANDBOX_HOST_WORDS}` : ''} (in a CI job, "sf org login jwt" or ` +
    '"sf org login sfdx-url"), then run again.'
  );
}

/**
 * What renews a session an org stopped taking part way through a command,
 * which `sf` gave it as it started: the next command asks `sf` again, and it
 * renews what it can.
 *
 * @param kind - What the org is, when it is known.
 */
export function sessionRenewedWords(alias: string, kind?: string): string {
  return (
    `The next command has the Salesforce CLI renew it; if ${alias} refuses that one too, sign in ` +
    `to it again with "${signInLine(alias, kind)}"` +
    `${kind === undefined ? `, ${SANDBOX_HOST_WORDS}` : ''} (in a CI job, "sf org login jwt" or ` +
    '"sf org login sfdx-url").'
  );
}

/**
 * The refusal of an org `sf` knows and gives no session for, or one the org
 * takes no longer: what was said of it, then what signs in to it again. A
 * network that failed is run again instead: a sign-in goes through it too, and
 * through what presents a certificate `sf` does not take.
 *
 * @param why - The reason, which names the org.
 * @param kind - What the org is, when it is known.
 */
export function sessionRefusal(alias: string, why: string, kind?: string): SfSessionError {
  const refused = tlsRefusalOf(why);
  if (refused !== undefined) return notReachedRefusal(alias, tlsNotOpened(refused, alias));
  const said = why.replace(/[.\s]+$/, '');
  return isNetworkError(why)
    ? new SfSessionError(
        alias,
        `${said}. Run again once the network answers.`,
        ORG_TEMPORARILY_UNREACHABLE,
      )
    : new SfSessionError(alias, `${said}. ${signInAgain(alias, kind)}`);
}

/**
 * The refusal of an org nothing on this machine reaches, `why` kept as its
 * cause: `sandforge doctor` says it from there, the org named its own way.
 *
 * @param before - What was not done for it, where the org itself answered.
 */
export function notReachedRefusal(
  alias: string,
  why: OrgNotReachedError,
  before = `${alias} was not reached`,
): SfSessionError {
  return new SfSessionError(
    alias,
    `${before}. ${why.said} ${why.fix}`,
    why.refusedAs ?? ORG_TEMPORARILY_UNREACHABLE,
    { cause: why },
  );
}

/**
 * What `sf` says of a web page it was answered, a proxy's most often, and
 * what Node throws on the address of a proxy whose password holds a bare `%`.
 */
const A_PAGE_OR_AN_ADDRESS = /\bweb page\b|\bURI malformed\b/;

/**
 * Whether what `sf` failed with may come of a network that is down, a proxy
 * that refuses or a certificate: it ran past its limit, it says so, or it found no information
 * about a scratch org, which is all it says when the Dev Hub did not answer.
 *
 * @param err - As {@link sfDisplayFailure} takes it.
 */
export function mayBeTheNetwork(err: unknown): boolean {
  if (err instanceof SfNoAnswerError) return err.why === 'timeout';
  const document = documentSaid(err);
  if (document?.name === 'NoScratchInfo') return true;
  const said = document?.message ?? err;
  if (isNetworkError(said) || tlsRefusalOf(said) !== undefined) return true;
  const stderr = (err as { stderr?: unknown } | null | undefined)?.stderr;
  return A_PAGE_OR_AN_ADDRESS.test(document?.message ?? withoutWebPage(String(stderr ?? '')));
}

/** The document `sf` printed as it failed. */
function documentSaid(err: unknown): SfDocument | undefined {
  const { stdout, stderr } = (typeof err === 'object' && err !== null ? err : {}) as {
    stdout?: unknown;
    stderr?: unknown;
  };
  return sfDocumentOf(stdout) ?? sfDocumentOf(stderr);
}

/**
 * Why `sf org display` gave nothing for `alias`, as a refusal that says what
 * to do. The command used to end on Node's "Command failed: sf org display
 * --target-org … --json" for an alias `sf` does not know, the reason in the
 * JSON document `sf` prints on stdout and nobody read; and on "spawnSync sf
 * ENOENT" where the CLI is not installed.
 *
 * An `sf` that gave no answer at all is said as it is, with what to try: it
 * says nothing of the org.
 *
 * @param err - What the run failed with: `stdout` and `stderr` hold what sf
 *   said; or the {@link SfNoAnswerError} of an sf that said nothing.
 */
export function sfDisplayFailure(
  alias: string,
  err: unknown,
  platform: NodeJS.Platform = process.platform,
): SfSessionError {
  if (err instanceof SfNoAnswerError && err.why === 'silent') {
    return new SfSessionError(alias, withDoctor(err.message), SF_SILENT);
  }
  if (err instanceof SfNoAnswerError && err.why === 'timeout') {
    return new SfSessionError(
      alias,
      `${err.message}. Run "sf org display --target-org ${alias} --json" in a terminal: if it ` +
        'takes as long there, look at the network or proxy it goes through and at what "sf ' +
        'plugins" loads; if it answers there at once, run again.',
      SF_TIMEOUT,
    );
  }
  if (err instanceof SfNoAnswerError || sfIsMissing(err, platform)) {
    return new SfSessionError(
      alias,
      withDoctor(
        `${SF_CLI_MISSING_MESSAGE} SandForge reads each org through the Salesforce CLI: install it ` +
          `with "npm install -g @salesforce/cli" (${SF_CLI_INSTALL_URL}), sign in to the org with ` +
          `"${signInLine(alias)}", ${SANDBOX_HOST_WORDS}, and run again.`,
      ),
      SF_MISSING,
    );
  }
  const failed = (typeof err === 'object' && err !== null ? err : {}) as { stderr?: unknown };
  const document = documentSaid(failed);
  if (
    document?.name === 'NamedOrgNotFoundError' ||
    /^No authorization information found for /.test(document?.message ?? '')
  ) {
    return new SfSessionError(
      alias,
      withDoctor(
        `sf does not know ${alias}: "sf alias list" names the aliases it knows; ` +
          `"${signInLine(alias)}" adds it, ${SANDBOX_HOST_WORDS} (in a CI job, ` +
          '"sf org login jwt" or "sf org login sfdx-url").',
      ),
      ORG_UNKNOWN,
    );
  }
  const stderrLine =
    typeof failed.stderr === 'string'
      ? withoutWebPage(failed.stderr)
          .split(/\r?\n/)
          .find((line) => line.trim() !== '')
      : undefined;
  const said =
    document?.message?.trim() ||
    stderrLine?.trim() ||
    (err instanceof Error ? err.message : String(err));
  if (cliLoginEnded(`${document?.name ?? ''} ${said}`) || tlsRefusalOf(said) !== undefined) {
    return sessionRefusal(alias, `sf could not show ${alias}: ${said}`);
  }
  return new SfSessionError(alias, withDoctor(`sf could not show ${alias}: ${said}`));
}
