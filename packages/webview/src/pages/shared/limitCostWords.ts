import type { TFunction } from 'i18next';
import type { SeedLimitCost } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** What a Salesforce limit cost the calls of an object, in the reader's language. */
export interface LimitCostWords {
  /** Which automation hit which limit, on a call of how many, and the smaller calls sent after. */
  readonly cause: string;
  /** What stayed refused, and why: a sentence for each reason, none when every record went in. */
  readonly refused: readonly string[];
}

/**
 * The cost of a limit an automation of the org hit, worded from its figures:
 * the same sentences under a Seed run, an Autopilot run, a Frozen load and a
 * replay. What to do about it is the page's to say.
 *
 * @param cost - The cost, as the run counted it.
 * @param t - The panel's translator.
 */
export function limitCostWords(cost: SeedLimitCost, t: TFunction): LimitCostWords {
  const { automation, limit, from, size, extraCalls, refusedAlone, notTried, allowed } = cost;
  return {
    cause: [
      t('runResults.smallerCalls.cause', {
        count: from,
        who: automation ?? t('runResults.smallerCalls.someAutomation'),
        limit,
      }),
      ...(size !== undefined
        ? [t('runResults.smallerCalls.smaller', { count: extraCalls, size })]
        : []),
    ].join(' '),
    refused: [
      ...(refusedAlone > 0
        ? [t('runResults.smallerCalls.refusedAlone', { count: refusedAlone })]
        : []),
      ...(notTried > 0
        ? [
            t(
              allowed === 0
                ? 'runResults.smallerCalls.noRequests'
                : 'runResults.smallerCalls.notTried',
              { count: notTried, allowed: formatNumber(allowed) },
            ),
          ]
        : []),
    ],
  };
}
