import { useCallback } from 'react';
import {
  rewoundMarkOf,
  type CheckpointRewindsResponse,
  type RewoundMark,
  type RewoundRun,
  type RunNotice,
} from '@sandforge/shared';

import { useBridgeQuery } from './useBridgeQuery';

/** What the rewinds this machine keeps say of the runs a page lists. */
export interface RewoundMarks {
  /** The mark of `run`, or undefined when no rewind of its org took any of it back. */
  markOf: (run: RewoundRun) => RewoundMark | undefined;
  /** What was left out of them: a run one of those undid has no mark. */
  notices: readonly RunNotice[] | undefined;
}

/**
 * The mark a history puts on a run a rewind took back: Seed, Sync and Forge
 * read the rewinds this machine keeps of every registered org once, then
 * mark each run by its dates (`rewoundMarkOf`). Nothing is marked until they
 * are read, nor when they cannot be — a store refused, say: a run without a
 * mark reads as it did before rewinds were kept.
 *
 * @param skip - Read nothing yet: a history with no run to mark.
 */
export function useRewoundMarks(skip = false): RewoundMarks {
  const read = useBridgeQuery<CheckpointRewindsResponse['payload']>(
    'checkpoint:rewinds',
    undefined,
    { skip },
  );
  const rewinds = read.data?.rewinds;
  const markOf = useCallback(
    (run: RewoundRun) =>
      Array.isArray(rewinds) && rewinds.length > 0
        ? rewoundMarkOf(run, rewinds, Date.now())
        : undefined,
    [rewinds],
  );
  return { markOf, notices: read.data?.notices };
}
