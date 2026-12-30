/**
 * How far a masking in slices went, in the words the page's messages, the
 * command line and an environment's plan share.
 *
 * A slice is done once every record of it was sent, whatever the org
 * answered: a set whose every record a rule refused was said "3 of 3 slice(s)
 * masked", over 250 records in clear. What the slices are is gone through;
 * what was masked, and what was not, is counted in records.
 */

import type { SliceSummary } from '@sandforge/shared';

/** How a slice stands on a line: `state` in `--json` is as it was. */
const STATE_WORDS: Readonly<Partial<Record<SliceSummary['state'], string>>> = {
  masked: 'gone through',
};

/** The state of a slice, in words. */
export function sliceStateWords(state: SliceSummary['state']): string {
  return STATE_WORDS[state] ?? state;
}

/** How far a set went, and what became of the records of the slices it went through. */
export interface SlicesReached {
  /** The slices gone through, of `total`. */
  done: number;
  total: number;
  recordsMasked?: number;
  /** Of those, the ones masked in part: they keep a value where the org takes no other. */
  recordsKeepingAValue?: number;
  /** Those that hold nothing to mask. */
  recordsWithNothingToMask?: number;
  /** Those the org refused, which hold their values. */
  recordsRefused?: number;
  /** Those put back since a slice masked them, which hold their values again. */
  putBack?: number;
}

/** How far the slices of a set went. One a restore wrote back since is gone through, and holds none masked. */
export function slicesReachedOf(
  slices: ReadonlyArray<
    Pick<SliceSummary, 'state' | 'masked' | 'keepAValue' | 'refused' | 'putBack' | 'nothingToMask'>
  >,
): SlicesReached {
  const held = slices.filter((slice) => slice.state !== 'restored');
  const sum = (of: (slice: (typeof slices)[number]) => number | undefined): number =>
    held.reduce((records, slice) => records + (of(slice) ?? 0), 0);
  const putBack = sum((slice) => slice.putBack);
  const keeping = sum((slice) => slice.keepAValue);
  return {
    done: slices.filter(({ state }) => state === 'masked' || state === 'restored').length,
    total: slices.length,
    recordsMasked: sum((slice) => slice.masked),
    ...(keeping > 0 ? { recordsKeepingAValue: keeping } : {}),
    recordsWithNothingToMask: sum((slice) => slice.nothingToMask),
    recordsRefused: sum((slice) => slice.refused),
    ...(putBack > 0 ? { putBack } : {}),
  };
}

/** How far a set went: `3 of 3 slice(s) gone through: 0 record(s) masked, 250 refused, still holding their values`. */
export function slicesReachedWords(reached: SlicesReached): string {
  const through = `${reached.done} of ${reached.total} slice(s) gone through`;
  if (reached.recordsMasked === undefined) return through;
  const keeping = reached.recordsKeepingAValue ?? 0;
  const nothing = reached.recordsWithNothingToMask ?? 0;
  const refused = reached.recordsRefused ?? 0;
  const putBack = reached.putBack ?? 0;
  return (
    `${through}: ${reached.recordsMasked} record(s) masked` +
    (keeping > 0 ? `, ${keeping} of them in part` : '') +
    (nothing > 0 ? `, ${nothing} with nothing to mask` : '') +
    (refused > 0 ? `, ${refused} refused, still holding their values` : '') +
    (putBack > 0 ? `, ${putBack} put back since, holding their values again` : '')
  );
}
