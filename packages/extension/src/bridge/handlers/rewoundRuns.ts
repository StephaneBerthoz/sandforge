/**
 * What the rewinds of an org did of the clones that wrote to it, for a retry
 * or a resume of one: read from the ledger this machine keeps of each org's
 * rewinds, as the history marks the runs it lists. The page alone knew of
 * them, and a retry of a run rewound since linked what it wrote to records
 * that were gone.
 */
import {
  forgeRewoundRun,
  rewoundMarkOf,
  rewoundNow,
  type CheckpointRewindListed,
  type ForgeRewoundOf,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { logger } from '../../logger.js';

/** The rewinds kept of the registered orgs named, and their undos, as `checkpoint:rewinds` answers them. */
export type RewindsKept = (orgIds: readonly string[]) => Promise<CheckpointRewindListed[]>;

/**
 * What the rewinds of the registered org `orgId` did of a run. Nothing is
 * said of any when they cannot be read: the run then reads as before rewinds
 * were kept, and one a later run went on from stays that one's to go on from.
 */
export async function rewoundRunsIn(
  orgId: string,
  rewindsKept: RewindsKept | undefined,
): Promise<ForgeRewoundOf> {
  let rewinds: CheckpointRewindListed[] = [];
  try {
    rewinds = (await rewindsKept?.([orgId])) ?? [];
  } catch (err: unknown) {
    logger.warn(`Forge: the rewinds of ${orgId} could not be read: ${extractErrorMessage(err)}`);
  }
  return (run) => {
    const facts = forgeRewoundRun(run);
    return facts && rewoundNow(rewoundMarkOf(facts, rewinds, Date.now()));
  };
}
