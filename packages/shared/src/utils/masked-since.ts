import type { ISODateString } from '../types/common.types.js';
import type { RewindMaskedSince } from '../types/checkpoint.types.js';

/**
 * When the last masking of one of `fields` ended, `Object.Field` as
 * `maskedSince` names them: what a line that lists them dates them by. The
 * last of all the maskings where none of them has a date of its own, as a
 * preview read by an earlier version says it.
 */
export function lastMaskedAt(
  maskedSince: Pick<RewindMaskedSince, 'at' | 'maskedAt'>,
  fields: readonly string[],
): ISODateString {
  let last: ISODateString | undefined;
  for (const field of fields) {
    const at = maskedSince.maskedAt?.[field];
    if (at !== undefined && (last === undefined || Date.parse(at) > Date.parse(last))) last = at;
  }
  return last ?? maskedSince.at;
}
