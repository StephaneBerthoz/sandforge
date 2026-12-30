/**
 * The records the platform writes itself with those of a run, which the run
 * links to rather than sends: the words of a run's end, of a dry run's and of
 * a rehearsal's verdicts, one for the three.
 */
import type { ExecutionSummary } from '../../src/modules/forge/ForgeExecutor.js';
import { writtenWithWords } from '../../src/core/common/platformRecords.js';

/** How many rows were left to the platform, and a part of a line for each record it writes them with. */
export function writtenByThePlatform(
  objects: ExecutionSummary['writtenByThePlatform'] = [],
  done = true,
): { rows: number; parts: string[] } {
  const byWords = new Map<string, number>();
  for (const { objectApiName, rows } of objects) {
    const words = writtenWithWords(objectApiName);
    byWords.set(words, (byWords.get(words) ?? 0) + rows);
  }
  return {
    rows: [...byWords.values()].reduce((sum, rows) => sum + rows, 0),
    parts: [...byWords].map(
      ([words, rows]) =>
        `${rows} ${done ? 'written' : 'would be written'} by the platform with ${words}`,
    ),
  };
}
