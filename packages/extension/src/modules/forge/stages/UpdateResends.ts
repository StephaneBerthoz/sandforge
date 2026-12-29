/**
 * Sends again the updates a target may still take.
 *
 * Two refusals of an update pass on their own: a record it needed was locked
 * by another transaction past the ten seconds the platform waits for one
 * (`UNABLE_TO_LOCK_ROW`), and the call never reached the target at all. The
 * run's inserts were sent again for both, and the updates that follow them —
 * the lookups of the second pass, the statuses given back at the end — failed
 * on the first: a busy minute of the target left them empty, or drafts.
 */

import type { CallsSentAgain } from '../../../core/common/callsSentAgain.js';
import type { RelationAnswer } from '../../../core/common/directRelations.js';
import { refusedForALock as refusedForTheLock } from '../../../core/engine/lockedRows.js';
import { RetryStrategy } from '../../../core/engine/RetryStrategy.js';
import { logger } from '../../../logger.js';

/** Times an update goes at most: once, then three times again, as an insert does. */
export const UPDATE_SENDS = 4;

/** The wait before the second of those sends: doubled before each next one. */
const RESEND_DELAY_MS = 2_000;

/** Wait `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Whether every error an update was refused with is a lock the target could
 * not get: under its own code, or under a trigger's whose update met it
 * (`CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY … first error: UNABLE_TO_LOCK_ROW`),
 * as the writes of the run's rows read it.
 */
export function refusedForALock(result: Pick<RelationAnswer, 'errors' | 'errorDetails'>): boolean {
  const details = result.errorDetails ?? [];
  return refusedForTheLock(
    result.errors,
    details.length === result.errors.length ? details : undefined,
  );
}

/** The sends of a run's updates, and the waits between them. */
export class UpdateResends {
  private readonly backoff = new RetryStrategy({ initialDelay: RESEND_DELAY_MS });

  /**
   * @param wait - Waits out the delay before updates go again.
   * @param targetGone - Whether the target was given up on, no call of the run
   *   reaching it any more: updates go once more at most then, and at once,
   *   where every call left waited out its resends before the run said why it
   *   stopped.
   * @param again - Where the calls that go again are counted.
   */
  constructor(
    private readonly wait: (ms: number) => Promise<void> = sleep,
    private readonly targetGone: () => boolean = () => false,
    private readonly again?: CallsSentAgain,
  ) {}

  /**
   * Send `updates` of `objectApiName` through `sendOnce`, then those it hands
   * back, after a wait that doubles each time.
   *
   * @param sends - Times an update goes at most.
   * @param sendOnce - Sends the updates given, pushes to `again` those to be
   *   sent again, and settles the others. Handed no `again` on the last send:
   *   what is refused then has failed. `sent` counts the sends before it.
   */
  async send<T>(
    objectApiName: string,
    updates: readonly T[],
    sends: number,
    sendOnce: (updates: readonly T[], again: T[] | undefined, sent: number) => Promise<void>,
  ): Promise<void> {
    let left = updates;
    for (let sent = 0; left.length > 0; sent++) {
      if (sent > 0 && !this.targetGone()) {
        const delay = this.backoff.calculateDelay(sent - 1);
        logger.warn(
          `[forge] ${objectApiName}: the target could not take ${left.length} ` +
            `update${left.length === 1 ? '' : 's'} yet — sent again in ${delay} ms.`,
        );
        await this.wait(delay);
      }
      const again: T[] = [];
      const last = sent >= sends - 1 || this.targetGone();
      const send = (): Promise<void> => sendOnce(left, last ? undefined : again, sent);
      // One that never arrived was sent again already, and counted so (`UnreachedCalls`).
      await (sent > 0 && this.again ? this.again.during('lock', send) : send());
      left = again;
    }
  }
}
