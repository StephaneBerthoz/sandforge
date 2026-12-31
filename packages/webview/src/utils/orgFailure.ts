import { semicolon } from '../i18n/typography';
import type {
  OrgFailure,
  OrgFailureCode,
  OrgFailureFacts,
  OrgLeftOut,
  OrgLeftOutNext,
  OrgReason,
  OrgReasonCode,
} from '@sandforge/shared';

/** Translates a key in the interface language. */
type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The wording of each reason an org was left out for, which stands in brackets after its name. */
const REASON_KEYS: Readonly<Record<OrgReasonCode, string>> = {
  scratchExpired: 'common.orgReason.scratchExpired',
  scratchExpiredUndated: 'common.orgReason.scratchExpiredUndated',
  scratchStatus: 'common.orgReason.scratchStatus',
  scratchNoStatus: 'common.orgReason.scratchNoStatus',
  cliStatus: 'common.orgReason.cliStatus',
  notSaidConnected: 'common.orgReason.notSaidConnected',
  userGone: 'common.orgReason.userGone',
  cliTimedOut: 'common.orgReason.cliTimedOut',
  cliSilent: 'common.orgReason.cliSilent',
  cliUnreadable: 'common.orgReason.cliUnreadable',
  cliNoReason: 'common.orgReason.cliNoReason',
  noToken: 'common.orgReason.noToken',
  loginEnded: 'common.orgReason.loginEnded',
  notReached: 'common.orgReason.notReached',
  scratchGone: 'common.orgReason.scratchGone',
  orgGone: 'common.orgReason.orgGone',
  orgAnswered: 'common.orgReason.orgAnswered',
  certificateNotTrusted: 'common.orgReason.certificateNotTrusted',
  certificateExpired: 'common.orgReason.certificateExpired',
  certificateWrongName: 'common.orgReason.certificateWrongName',
  tlsFailed: 'common.orgReason.tlsFailed',
  networkFailed: 'common.orgReason.networkFailed',
  proxyRefused: 'common.orgReason.proxyRefused',
};

/** What to do about a reason no sign-in made again gets past, said after a failure that gives it alone. */
const REASON_ACTIONS: Readonly<Partial<Record<OrgReasonCode, string>>> = {
  certificateNotTrusted: 'common.orgFailure.trustCertificate',
  certificateExpired: 'common.orgFailure.checkNetwork',
  certificateWrongName: 'common.orgFailure.checkNetwork',
  tlsFailed: 'common.orgFailure.checkNetwork',
  networkFailed: 'common.orgFailure.checkNetwork',
  proxyRefused: 'common.orgFailure.checkNetwork',
};

/** What each group of orgs left out is told, the group most of a login's concern first. */
const LEFT_OUT_KEYS: ReadonlyArray<readonly [OrgLeftOutNext, string]> = [
  ['logIn', 'common.orgLeftOut.logIn'],
  ['createNew', 'common.orgLeftOut.createNew'],
  ['importAgain', 'common.orgLeftOut.importAgain'],
  ['checkNetwork', 'common.orgLeftOut.checkNetwork'],
  ['trustCertificate', 'common.orgLeftOut.trustCertificate'],
];

/** The wording of each failure of an import or a sign-in. */
const FAILURE_KEYS: Readonly<Record<OrgFailureCode, string>> = {
  cliMissing: 'common.orgToasts.cliMissing',
  cliTimedOut: 'common.orgToasts.cliTimedOut',
  salesforceNotReached: 'common.orgFailure.salesforceNotReached',
  signInTimedOut: 'common.orgFailure.signInTimedOut',
  signInOrgUnsaid: 'common.orgFailure.signInOrgUnsaid',
  signInNoReason: 'common.orgFailure.signInNoReason',
  notAdded: 'common.orgFailure.notAdded',
  recordRefused: 'common.orgFailure.recordRefused',
  notAddedCliHolds: 'common.orgFailure.notAddedCliHolds',
  aliasRefused: 'common.orgFailure.aliasRefused',
  importRunning: 'common.orgFailure.importRunning',
  importTimedOut: 'common.orgFailure.importTimedOut',
  deviceCodeExpired: 'common.orgFailure.deviceCodeExpired',
  deviceNoRefreshToken: 'common.orgFailure.deviceNoRefreshToken',
  deviceRefused: 'common.orgFailure.deviceRefused',
  deviceAnsweredPage: 'common.orgFailure.deviceAnsweredPage',
  deviceAnswerUnusable: 'common.orgFailure.deviceAnswerUnusable',
};

/** `text`, closed as a sentence: a reason ends one with no stop of its own. */
function asSentence(text: string): string {
  return /[.!?。]$/.test(text) ? text : `${text}.`;
}

/** Why an org is not there: worded by its code, else as the CLI, Salesforce or the network said it. */
function reasonWords({ text, code, params }: OrgReason, t: Translate): string {
  const key = code !== undefined ? REASON_KEYS[code] : undefined;
  return key ? t(key, params) : text;
}

/** Which orgs were left out, why, and what brings each in: a sentence for each thing to do. */
function leftOutWords(leftOut: readonly OrgLeftOut[], t: Translate): string {
  return LEFT_OUT_KEYS.flatMap(([next, key]) => {
    const orgs = leftOut.filter((each) => each.next === next);
    if (orgs.length === 0) return [];
    const named = orgs.map(({ org, reason }) =>
      t('common.orgReason.of', { org, reason: reasonWords(reason, t) }),
    );
    return [t(key, { orgs: named.join(semicolon()) })];
  }).join(' ');
}

/**
 * Why an import or a sign-in failed, in the interface language; undefined when
 * the host's message is what the CLI or Salesforce answered, shown as it came.
 */
export function orgFailureWords(
  { failure, leftOut }: OrgFailureFacts,
  t: Translate,
): string | undefined {
  if (leftOut !== undefined && leftOut.length > 0) return leftOutWords(leftOut, t);
  const key = failure !== undefined ? FAILURE_KEYS[failure.code] : undefined;
  if (failure === undefined || key === undefined) return undefined;
  const { params, reason } = failure;
  const words = t(key, {
    ...params,
    ...(reason ? { reason: reasonWords(reason, t) } : {}),
  });
  const said =
    failure.code === 'signInOrgUnsaid' && reason
      ? `${words} ${t('common.orgFailure.notReadBack', { reason: reasonWords(reason, t) })}`
      : words;
  const action = actionOf(failure);
  return action === undefined ? said : `${asSentence(said)} ${t(action)}`;
}

/** The key of what to do about the reason `failure` gives, where it takes more than another try. */
function actionOf(failure: OrgFailure | undefined): string | undefined {
  const code = failure?.reason?.code;
  return code === undefined ? undefined : REASON_ACTIONS[code];
}

/** Whether {@link orgFailureWords} says what to do about what kept Salesforce from being reached. */
export function saysHowToReachSalesforce({ failure }: OrgFailureFacts): boolean {
  return actionOf(failure) !== undefined;
}
