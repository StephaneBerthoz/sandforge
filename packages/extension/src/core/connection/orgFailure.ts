import type { OrgFailure, OrgFailureFacts, OrgLeftOutNext, OrgReason } from '@sandforge/shared';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isNetworkError } from '../common/isNetworkError.js';
import { NoSfTokenError } from './ConnectionHelper.js';
import { SfNoAnswerError } from './SfNoAnswerError.js';
import { cliLoginEnded } from './cliLoginEnded.js';

/** What the panel says in place of an error's English message. */
export interface PanelWords {
  /** Of the import or the sign-in it ended. */
  failure?: OrgFailure;
  /** Of the one org left out for it; its text is the error's message when it gives none. */
  reason?: Partial<OrgReason>;
}

/**
 * An error whose message is SandForge's own sentence, with the codes the
 * panel words it by. An error that carries what the CLI, Salesforce or the
 * network answered is a plain one: the panel shows it as it came.
 */
export class PanelWordedError extends Error {
  constructor(
    message: string,
    readonly words: PanelWords,
  ) {
    super(message);
    this.name = 'PanelWordedError';
  }
}

/** Why an import leaves an org out for `err`, as the panel says it. */
export function orgReasonOf(err: unknown): OrgReason {
  const text = extractErrorMessage(err);
  if (err instanceof PanelWordedError) return { text, ...err.words.reason };
  if (err instanceof SfNoAnswerError) {
    if (err.why === 'silent') return { text, code: 'cliSilent' };
    if (err.timeoutMs !== undefined) {
      return { text, code: 'cliTimedOut', params: { seconds: err.timeoutMs / 1000 } };
    }
  }
  // What the CLI said as it gave no token tells more than that it gave none.
  if (err instanceof NoSfTokenError) {
    return err.said ? { text: err.said } : { text, code: 'noToken' };
  }
  return { text };
}

/** What the panel words an import's or a sign-in's failure by: nothing for an answer shown as it came. */
export function orgFailureOf(err: unknown): OrgFailureFacts {
  const failure =
    err instanceof PanelWordedError
      ? err.words.failure
      : err instanceof SfNoAnswerError && err.why === 'missing'
        ? ({ code: 'cliMissing' } satisfies OrgFailure)
        : undefined;
  return failure ? { failure } : {};
}

/** Whether the network failed the CLI or the call to the org: no login is asked for, which goes through it too. */
export function networkFailed(reason: string, said: OrgReason | undefined): boolean {
  return said?.code === 'notReached' || isNetworkError(reason);
}

/**
 * What brings in an org an import left out.
 *
 * @param reason - Why it was, in the words of the log.
 * @param said - The same, as the panel says it.
 * @param unreached - Whether the CLI does not reach the org, rather than give no token for it.
 */
export function nextOf(
  reason: string,
  said: OrgReason | undefined,
  unreached: boolean,
): OrgLeftOutNext {
  if (networkFailed(reason, said)) return 'checkNetwork';
  if (
    said?.code === 'scratchExpired' ||
    said?.code === 'scratchExpiredUndated' ||
    said?.code === 'scratchGone' ||
    (said?.code === 'scratchStatus' && said.params?.status === 'Deleted')
  ) {
    return 'createNew';
  }
  return unreached || cliLoginEnded(reason) ? 'logIn' : 'importAgain';
}
