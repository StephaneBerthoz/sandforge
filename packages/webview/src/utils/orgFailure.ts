import type {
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
};

/** What each group of orgs left out is told, the group most of a login's concern first. */
const LEFT_OUT_KEYS: ReadonlyArray<readonly [OrgLeftOutNext, string]> = [
  ['logIn', 'common.orgLeftOut.logIn'],
  ['createNew', 'common.orgLeftOut.createNew'],
  ['importAgain', 'common.orgLeftOut.importAgain'],
  ['checkNetwork', 'common.orgLeftOut.checkNetwork'],
];

/** The wording of each failure of an import or a sign-in. */
const FAILURE_KEYS: Readonly<Record<OrgFailureCode, string>> = {
  cliMissing: 'common.orgToasts.cliMissing',
  cliTimedOut: 'common.orgToasts.cliTimedOut',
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
    return [t(key, { orgs: named.join('; ') })];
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
  return failure.code === 'signInOrgUnsaid' && reason
    ? `${words} ${t('common.orgFailure.notReadBack', { reason: reasonWords(reason, t) })}`
    : words;
}
