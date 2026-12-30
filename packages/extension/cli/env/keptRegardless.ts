import type { EnvPersonalDataLeft, EnvStepObject } from '@sandforge/shared';

/*
 * Of the records a removal of an environment's kept, those that `destroy
 * --include-changed` deletes, and those it leaves as well: the org refused
 * them, or what they go with, or what hangs from them could not be read.
 */

/** What an object's step says of the records its removal kept. */
type KeptObject = Pick<EnvStepObject, 'object' | 'kept' | 'refused' | 'keptRegardless'>;

/** The records kept per object: those the option deletes, and those it leaves as well. */
export function keptByOption(objects: readonly KeptObject[]): {
  taken: EnvPersonalDataLeft[];
  regardless: EnvPersonalDataLeft[];
} {
  const taken: EnvPersonalDataLeft[] = [];
  const regardless: EnvPersonalDataLeft[] = [];
  for (const { object, kept, refused, keptRegardless = 0 } of objects) {
    const stay = Math.min(kept, refused + keptRegardless);
    if (stay > 0) regardless.push({ object, records: stay });
    if (kept > stay) taken.push({ object, records: kept - stay });
  }
  return { taken, regardless };
}

/** How many records in all. */
export function recordsOf(objects: readonly EnvPersonalDataLeft[]): number {
  return objects.reduce((sum, { records }) => sum + records, 0);
}

/**
 * Why the option leaves them, and what to settle: the way that then deletes
 * them follows.
 *
 * @param option - The line of `destroy --include-changed`.
 * @param which - `them`, or how many of them where the option deletes the others.
 */
export function keptRegardlessWords(option: string, which = 'them'): string {
  return (
    `The org refused to delete ${which}, or what they go with, or could not say what hangs from ` +
    `them, and ${option} deletes none of those: settle what it said of them`
  );
}
