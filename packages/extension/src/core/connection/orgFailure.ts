import type {
  OrgFailure,
  OrgFailureFacts,
  OrgLeftOutNext,
  OrgReason,
  OrgReasonCode,
  TlsRefusalCode,
} from '@sandforge/shared';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { isNetworkError, networkFailureOf } from '../common/isNetworkError.js';
import { proxyRefusalOf } from '../common/orgNotReached.js';
import { tlsRefusalOf } from '../common/tlsNotOpened.js';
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

/** Why an encrypted connection to an org was not opened, as an import says it of that org. */
const NOT_OPENED: Readonly<Record<TlsRefusalCode, readonly [OrgReasonCode, string]>> = {
  CERTIFICATE_NOT_TRUSTED: ['certificateNotTrusted', 'the certificate presented is not recognized'],
  CERTIFICATE_EXPIRED: [
    'certificateExpired',
    'the certificate presented is not valid on the date of this machine',
  ],
  CERTIFICATE_WRONG_NAME: [
    'certificateWrongName',
    'the certificate presented is one of another address',
  ],
  TLS_FAILED: ['tlsFailed', 'what answered does not speak TLS'],
};

/** Whether `said` is of a connection a certificate, or no TLS, kept from being opened. */
function isNotOpened(said: OrgReason | undefined): boolean {
  return Object.values(NOT_OPENED).some(([code]) => code === said?.code);
}

/**
 * Why the connection `err` is of, an error or what `sf` said, was not opened:
 * SandForge's words in place of Node's, which advise an option of Node nobody
 * can give the CLI or VS Code. Nothing for any other failure.
 */
export function notOpenedReason(err: unknown): OrgReason | undefined {
  const refused = tlsRefusalOf(err);
  if (refused === undefined) return undefined;
  const [code, words] = NOT_OPENED[refused.code];
  return { text: `${words}, ${refused.system}`, code };
}

/** Why an import leaves an org out for `err`, as the panel says it. */
export function orgReasonOf(err: unknown): OrgReason {
  const text = extractErrorMessage(err);
  if (err instanceof PanelWordedError) return { text, ...err.words.reason };
  const notOpened = notOpenedReason(err);
  if (notOpened !== undefined) return notOpened;
  if (err instanceof SfNoAnswerError) {
    if (err.why === 'silent') return { text, code: 'cliSilent' };
    if (err.timeoutMs !== undefined) {
      return { text, code: 'cliTimedOut', params: { seconds: err.timeoutMs / 1000 } };
    }
  }
  // What the CLI said as it gave no token tells more than that it gave none.
  if (err instanceof NoSfTokenError && !err.said) return { text, code: 'noToken' };
  const said = err instanceof NoSfTokenError ? String(err.said) : text;
  const status = proxyRefusalOf(err);
  if (status !== undefined) return { text: said, code: 'proxyRefused', params: { status } };
  const why = networkFailureOf(err);
  return why === undefined
    ? { text: said }
    : { text: said, code: 'networkFailed', params: { why } };
}

/** What the panel words an import's or a sign-in's failure by: nothing for an answer shown as it came. */
export function orgFailureOf(err: unknown): OrgFailureFacts {
  if (err instanceof PanelWordedError) {
    return err.words.failure === undefined ? {} : { failure: err.words.failure };
  }
  if (err instanceof SfNoAnswerError) {
    return err.why === 'missing' ? { failure: { code: 'cliMissing' } } : {};
  }
  if (proxyRefusalOf(err) === undefined && networkFailureOf(err) === undefined) return {};
  return { failure: { code: 'salesforceNotReached', reason: orgReasonOf(err) } };
}

/** Whether the network failed the CLI or the call to the org: no login is asked for, which goes through it too. */
export function networkFailed(reason: string, said: OrgReason | undefined): boolean {
  return said?.code === 'notReached' || isNotOpened(said) || isNetworkError(reason);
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
  if (said?.code === 'certificateNotTrusted') return 'trustCertificate';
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
