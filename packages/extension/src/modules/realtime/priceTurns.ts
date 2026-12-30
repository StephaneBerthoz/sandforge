/**
 * The prices of a session written in the order their amounts follow each other.
 *
 * A price that uses the standard one (`UseStandardPrice`) goes in at the
 * amount the target holds that one at, asked right before the call
 * (`standardPriceAmounts.ts`). A change of the standard price and one of a
 * price that follows it often come in one batch: sent in one call, the second
 * would go at the amount the first is about to replace, and be refused. So the
 * prices that follow none go in a call of their own, before.
 */

import { isPricebookEntry } from '@sandforge/shared';
import { usesTheStandardPrice } from '../../core/common/standardPriceAmounts.js';
import type { TargetWrite } from './RealtimeApplier.js';

type Answer = Awaited<ReturnType<TargetWrite>>;

/** `write`, the prices that use the standard one sent after the others; any other write as given. */
export function pricesInTurn(write: TargetWrite): TargetWrite {
  return async (config, records, ...rest) => {
    const places = records.map((_, at) => at);
    const follow = isPricebookEntry(config.objectApiName)
      ? places.filter((at) => usesTheStandardPrice(records[at]))
      : [];
    if (config.operation === 'delete' || follow.length === 0 || follow.length === records.length) {
      return write(config, records, ...rest);
    }
    const outcomes: Answer['outcomes'] = [];
    const notes: string[] = [];
    let pricesAtStandard = 0;
    for (const turn of [places.filter((at) => !follow.includes(at)), follow]) {
      const answer = await write(
        config,
        turn.map((at) => records[at]),
        ...rest,
      );
      answer.outcomes.forEach((outcome, k) => {
        outcomes[turn[k]] = outcome;
      });
      notes.push(...answer.notes);
      pricesAtStandard += answer.pricesAtStandard ?? 0;
    }
    return { outcomes, notes, ...(pricesAtStandard > 0 ? { pricesAtStandard } : {}) };
  };
}
