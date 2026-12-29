/**
 * The API requests of a clone, as its lines and its summary say them: what
 * its gate priced, what may add to it, what each org was sent, and, past the
 * price, how many more and why.
 *
 * A gate prices each record in one call. What the target refuses goes again —
 * a record without the field a validation rule refused — and which it refuses
 * no one knows before: a clone priced at 131 requests sent 134, and nothing
 * said that it might, nor why it had.
 */

import type { CallsSentAgainFor, SentAgainFor } from '../../src/core/common/callsSentAgain.js';
import { ruledRowsWords } from '../../src/core/common/rowsSentAlone.js';
import { IDENTITY_REQUESTS } from '../../src/core/precheck/orgKindLive.js';
import type { ApiBudgetCheck } from '../../src/modules/forge/ForgeRunGate.js';

/** What may add to the requests a clone was priced at, said beside the figure. */
export function moreIfRefused(target: string): string {
  return ` (more if ${target} refuses records, which then go again)`;
}

/**
 * The daily API requests the run takes of the target, against what it has
 * left, as a sync says them: a clone's and an Autopilot run's, every part
 * together.
 *
 * @param more - What may add to them, said beside the figure: a clone's
 *   {@link moreIfRefused}.
 */
export function apiRequestsLine(api: ApiBudgetCheck, target: string, more = ''): string {
  if (api.verdict === 'unread') {
    return `  API requests: about ${api.estimate}${more}; what ${target} has left today could not be read (${api.unread})`;
  }
  return (
    `  API requests: about ${api.estimate}${more}, of the ${api.remaining} ${target} has left ` +
    `of its ${api.max} a day${ruledRowsWords(api.parts)}` +
    (api.verdict === 'exceeds'
      ? ': more than it has left'
      : api.verdict === 'near'
        ? ': it would leave less than a tenth of them'
        : '')
  );
}

/**
 * The requests a run sends its target before its gate that its dry run does
 * not: who it writes as, which a dry run has no journal to keep in. Counted by
 * the run alone, every dry run said one request fewer than its run. None once
 * the connection knows its user: jsforce asks the org for it once, and keeps
 * it (`userInfo`).
 *
 * @param conn - The connection to the target, as the gate finds it.
 */
export function requestsTheDryRunSpares(dryRun: boolean, conn: { userInfo?: unknown }): number {
  return dryRun && conn.userInfo === undefined ? IDENTITY_REQUESTS : 0;
}

/** What a run sent its target past the price its gate said. */
export interface RequestsPastTheirPrice {
  /** The requests past the price. */
  readonly pastEstimate: number;
  /** The calls that went again and why, those the price counted left out: they may be more than those past it, or fewer. */
  readonly sentAgain: readonly CallsSentAgainFor[];
}

/**
 * What a run sent its target past its price, or nothing when it sent no more.
 *
 * @param sentAgain - The calls it sent again (`ExecutionSummary.callsSentAgain`).
 */
export function requestsPastTheirPrice(
  sent: number,
  priced: ApiBudgetCheck | undefined,
  sentAgain: readonly CallsSentAgainFor[] = [],
): RequestsPastTheirPrice | undefined {
  if (!priced || sent <= priced.estimate) return undefined;
  const counted = priced.parts?.duplicates ?? 0;
  return {
    pastEstimate: sent - priced.estimate,
    sentAgain: sentAgain
      .map(({ why, calls }) => ({
        why,
        calls: why === 'duplicateRule' ? calls - counted : calls,
      }))
      .filter(({ calls }) => calls > 0),
  };
}

/** Why calls went again, in words. */
const AGAIN_WORDS: Readonly<Record<SentAgainFor, (target: string) => string>> = {
  fields: (target) => `without the fields ${target} refused`,
  duplicateRule: () => 'for the records a duplicate rule refused, each on its own',
  lock: (target) => `for the records ${target} could not lock`,
  limit: (target) => `in smaller calls, for a limit of ${target}'s automation`,
  address: (target) =>
    `for the email relations ${target} refused for one its email does not hold the address of`,
  unreached: (target) => `as they never reached ${target}`,
  answerLost: (target) => `as the answer of ${target} was lost`,
};

/**
 * What the end of a run says of the requests it sent its target past the
 * price its gate said, and why; nothing when it sent no more.
 */
export function requestsPastTheirPriceLines(
  sent: number,
  priced: ApiBudgetCheck | undefined,
  sentAgain: readonly CallsSentAgainFor[] | undefined,
  target: string,
): string[] {
  const past = requestsPastTheirPrice(sent, priced, sentAgain);
  if (!past) return [];
  const again = past.sentAgain.reduce((sum, { calls }) => sum + calls, 0);
  const untold = past.pastEstimate - again;
  const why = past.sentAgain.map(({ why, calls }) => `${calls} ${AGAIN_WORDS[why](target)}`);
  return [
    `API requests: ${sent} sent to ${target}, ${past.pastEstimate} more than the ` +
      `${sent - past.pastEstimate} said before the first write.` +
      (why.length > 0 ? ` Calls sent again: ${why.join('; ')}.` : '') +
      (untold > 0
        ? ` ${why.length > 0 ? `The other ${untold}` : 'They'} are requests its price did not foresee.`
        : ''),
  ];
}

/**
 * What a clone's `--json` summary says of its API requests, a dry run's and
 * a run's alike, of each org: what its gate priced the run at against what
 * the org had left (`estimate`, `verdict`, `remaining`, `max`), once priced,
 * and `sent`, every request the command sent it, through each connection to
 * it, counted as it sent them; of a target sent more than its price, how many
 * more (`pastEstimate`) and the calls that went again (`sentAgain`); and, of a
 * clone of the whole org, what its discovery sent each (`discovery`), counted
 * among `sent`. The summary said nothing of them, and the only way to hold
 * the price to what a run took was each org's `/limits`, which count every
 * client of the org.
 *
 * @param sentAgain - The calls a run that wrote sent again; absent for a dry
 *   run or a run refused, which is held to no price.
 */
export function cloneApiRequestsJson(
  sent: { target: number; source: number },
  priced: { target?: ApiBudgetCheck; source?: ApiBudgetCheck },
  discovery?: { source: number; target: number },
  sentAgain?: readonly CallsSentAgainFor[],
): Record<string, unknown> {
  const of = (check: ApiBudgetCheck | undefined, count: number) => {
    if (!check) return { sent: count };
    const { parts, ...said } = check;
    return { ...said, ...(parts ? { parts } : {}), sent: count };
  };
  return {
    target: {
      ...of(priced.target, sent.target),
      ...(sentAgain ? requestsPastTheirPrice(sent.target, priced.target, sentAgain) : {}),
    },
    source: of(priced.source, sent.source),
    ...(discovery ? { discovery } : {}),
  };
}
