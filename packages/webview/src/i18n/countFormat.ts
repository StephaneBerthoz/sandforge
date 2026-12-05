import type { FormatterModule } from 'i18next';

import { formatNumber } from '../utils/formatters';

/** A named format is refused: the strings name none, and this formatter has none to apply. */
function refuseNamedFormat(name: string): never {
  throw new Error(
    `No named format "${name}": SandForge groups {{count}} itself and is given other numbers already formatted.`,
  );
}

/**
 * The i18next formatter of SandForge: it writes the `{{count}}` of a sentence
 * as {@link formatNumber} writes a number, and leaves every other variable as
 * it is given.
 *
 * About 600 strings interpolate `{{count}}`, and i18next wrote it bare: the
 * Seed gallery card read "7,600 records" in its description and "7600
 * records" on the badge under it. The plural is unchanged by this: i18next
 * picks `_one` or `_other` from the number before the text is interpolated.
 *
 * Only `count` is formatted: other names carry numbers that are not
 * quantities (a line, a row, a port, a version), and a caller that passes a
 * quantity under another name formats it there, as `formatted`.
 *
 * A formatter module because i18next 26 sets `interpolation.format` to its own
 * formatter during `init()`, over any function given there: with that option
 * alone the count stayed bare. This one takes the built-in's place, and so
 * does not carry its named formats (`{{n, number}}`); none is used, and
 * {@link FormatterModule.add} refuses one rather than drop it in silence.
 */
export const countFormatter: FormatterModule = {
  type: 'formatter',
  init: () => undefined,
  add: refuseNamedFormat,
  addCached: refuseNamedFormat,
  // A count that is not a finite number is left as it came: `formatNumber`
  // writes 0 for NaN, which would hide the defect that made it.
  format: (value, format, _lng, options) =>
    format === undefined &&
    options?.interpolationkey === 'count' &&
    typeof value === 'number' &&
    Number.isFinite(value)
      ? formatNumber(value)
      : value,
};
