/**
 * Why a delta run keeps in the target records the source deleted: objects
 * whose records may still hang from them there were not carried whole, and the
 * platform would delete those records with them. Each reason has its own way
 * out, which the sentence names.
 */

import { SYNC_READ_CAP_MAX } from './syncReadCap.js';

/**
 * Why an object of the run is not in the target as the source holds it:
 * records of it refused, a read that stopped at its bound, the object left
 * out of the run, or records written without the lookup that says what they
 * hang from.
 */
export type NotCarriedBecause = 'refused' | 'cut' | 'leftOut' | 'withoutLookup';

/** The objects some records of which may still hang from one the source deleted, by why. */
export type HangingUnder = ReadonlyMap<NotCarriedBecause, readonly string[]>;

/** What each reason says of the objects, and what gets the deletions through. */
const SAID: Readonly<
  Record<NotCarriedBecause, (names: string) => { found: string; wayOut: string }>
> = {
  refused: (names) => ({
    found: `records of ${names} were not all written`,
    wayOut: 'fix what refused those records',
  }),
  // Nothing refused them: told to fix a refusal, one looked for one that was
  // not there.
  cut: (names) => ({
    found: `the read of ${names} stopped at the most records a run reads of an object`,
    wayOut:
      `have the run read ${names} whole: raise that bound ` +
      `(sandforge.sync.maxRecordsPerObject, --max-records-per-object on the command line; ` +
      `${SYNC_READ_CAP_MAX} at most) or narrow the filter of the object`,
  }),
  leftOut: (names) => ({
    found: `${names} was left out of the run`,
    wayOut: `settle what left ${names} out, which its own line says`,
  }),
  withoutLookup: (names) => ({
    found: `records of ${names} went without a lookup the target would not take or was not given`,
    wayOut: `settle what the lines of ${names} say of that lookup`,
  }),
};

/** The order the reasons are said in. */
const ORDER: readonly NotCarriedBecause[] = ['refused', 'cut', 'leftOut', 'withoutLookup'];

/**
 * What a run says of `count` records of `objectApiName` it kept, or nothing
 * when nothing may hang from them.
 */
export function deletionsKeptWords(
  count: number,
  objectApiName: string,
  hanging: HangingUnder,
): string | undefined {
  const said = ORDER.flatMap((why) => {
    const names = hanging.get(why) ?? [];
    return names.length > 0 ? [SAID[why](names.join(', '))] : [];
  });
  if (said.length === 0) return undefined;
  const wayOut = said.map((each) => each.wayOut).join('; ');
  return (
    `${count} record(s) of ${objectApiName} the source deleted were kept in the target: ` +
    `${said.map(({ found }) => found).join('; ')}, and one that still hangs from them there ` +
    `would be deleted with them. ${wayOut.charAt(0).toUpperCase()}${wayOut.slice(1)}. Then run ` +
    'again: the deletions are looked for again.'
  );
}
