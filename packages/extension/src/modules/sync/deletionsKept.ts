/**
 * Why a delta run keeps in the target records the source deleted: objects
 * whose records may still hang from them there were not carried whole, and the
 * platform would delete those records with them. Each reason has its own way
 * out, which the sentence names.
 */

import { SYNC_READ_CAP_MAX } from './syncReadCap.js';

/**
 * Why an object of the run is not in the target as the source holds it:
 * records of it refused, a read that stopped at a bound to raise (`cut`) or at
 * the most a run reads (`cutAtMost`), the object left out of the run, or
 * records written without the lookup that says what they hang from.
 */
export type NotCarriedBecause = 'refused' | 'cut' | 'cutAtMost' | 'leftOut' | 'withoutLookup';

/** The objects some records of which may still hang from one the source deleted, by why. */
export type HangingUnder = ReadonlyMap<NotCarriedBecause, readonly string[]>;

/**
 * What each reason says of the objects, and what gets the deletions through.
 * No way out where the next run would find the same.
 */
const SAID: Readonly<
  Record<NotCarriedBecause, (names: string) => { found: string; wayOut?: string }>
> = {
  refused: (names) => ({
    found: `records of ${names} were not all written`,
    wayOut: 'fix what refused those records',
  }),
  // Nothing refused them: told to fix a refusal, one looked for one that was
  // not there.
  cut: (names) => ({
    found: `the read of ${names} stopped at the bound of the run`,
    wayOut:
      `raise that bound (sandforge.sync.maxRecordsPerObject, --max-records-per-object on the ` +
      `command line; ${SYNC_READ_CAP_MAX} at most) so that the run reads ${names} whole`,
  }),
  cutAtMost: (names) => ({
    found: `the read of ${names} stopped at the most a run reads of an object`,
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
const ORDER: readonly NotCarriedBecause[] = [
  'refused',
  'cut',
  'cutAtMost',
  'leftOut',
  'withoutLookup',
];

/** The names of the objects a reason keeps the deletions for, as a sentence lists them. */
const namesOf = (hanging: HangingUnder, ...reasons: NotCarriedBecause[]): string =>
  reasons.flatMap((why) => hanging.get(why) ?? []).join(', ');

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
    const names = namesOf(hanging, why);
    return names === '' ? [] : [SAID[why](names)];
  });
  if (said.length === 0) return undefined;
  const wayOut = said.flatMap((each) => each.wayOut ?? []).join('; ');
  const atMost = namesOf(hanging, 'cutAtMost');
  const cut = namesOf(hanging, 'cut', 'cutAtMost');
  return [
    `${count} record(s) of ${objectApiName} the source deleted were kept in the target: ` +
      `${said.map(({ found }) => found).join('; ')}, and one that still hangs from them there ` +
      'would be deleted with them.',
    ...(wayOut === '' ? [] : [`${wayOut.charAt(0).toUpperCase()}${wayOut.slice(1)}.`]),
    atMost === ''
      ? 'Then run again: the deletions are looked for again.'
      : `They stay there until a run can read ${atMost} whole. Delete them there by hand once ` +
        'nothing the source still holds hangs from them.',
    // The notice of a read cut short offers slices of a filter to copy the
    // rest: nothing holds a deletion back for what a filter leaves out.
    ...(cut === ''
      ? []
      : [
          `Do not filter ${cut} to get there: a record the filter leaves out would be deleted ` +
            'with them.',
        ]),
  ].join(' ');
}
