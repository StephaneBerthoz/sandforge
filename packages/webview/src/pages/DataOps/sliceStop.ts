import type { RunNotice } from '@sandforge/shared';
import { formatFileSize, formatNumber } from '../../utils/formatters';
import type { Translate } from '../../utils/refusalSentences';
import { objectReasonWords } from './dataOpsRefusal';

/** The words of each stop, by its code; a backup not taken has the code of what refused it. */
const STOP_KEYS: Readonly<Record<string, string>> = {
  SLICES_EXCEEDED: 'dataops.slices.result.stopGrown',
  SLICE_DISK_SHORT: 'dataops.slices.result.stopDisk',
  SLICE_READ_TOO_HEAVY: 'dataops.slices.result.stopTooHeavy',
  SNAPSHOT_NOT_TAKEN: 'dataops.slices.result.stopNotTaken',
};

/** Of a stop before the first slice: no run is left open to give up. */
const FIRST_SLICE_KEYS: Readonly<Record<string, string>> = {
  SLICE_READ_TOO_HEAVY: 'dataops.slices.result.stopTooHeavyFirst',
};

/** Whether Resume would stop at the same place: the set holds as many slices as it may. */
export const resumeStopsAgain = (stop: RunNotice | undefined): boolean =>
  stop?.code === 'SLICES_EXCEEDED';

/**
 * Why a masking in slices stopped between two of them, other than for its
 * requests, in the interface language; in the host's words of a code this page
 * does not know.
 *
 * @param open - Whether the run left its set of slices open, to be resumed or given up.
 */
export function sliceStopWords(
  { code, params, message }: RunNotice,
  t: Translate,
  open = true,
): string {
  const key = (open ? undefined : FIRST_SLICE_KEYS[code]) ?? STOP_KEYS[code];
  if (key === undefined || params === undefined) return message;
  return t(
    key,
    Object.fromEntries(
      Object.entries(params).map(([name, value]) => {
        if (typeof value === 'string')
          return [name, name === 'why' ? objectReasonWords(value, t) : value];
        return [
          name,
          name === 'needed' || name === 'free' ? formatFileSize(value) : formatNumber(value),
        ];
      }),
    ),
  );
}
