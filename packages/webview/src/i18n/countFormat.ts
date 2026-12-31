import type { FormatterModule } from 'i18next';

import { formatNumber } from '../utils/formatters';
import { withoutItsStatement } from '../utils/quotedStatement';

/** A named format is refused: the strings name none, and this formatter has none to apply. */
function refuseNamedFormat(name: string): never {
  throw new Error(
    `No named format "${name}": SandForge groups {{count}} and every other number itself.`,
  );
}

/**
 * The numbers a sentence gives that count nothing, by the names the texts give
 * them: a line, a process, the seed of a draw. Grouped, "process 41,207" is no
 * process, and "seed 482,910" draws another sample once copied.
 */
const COUNTS_NOTHING: ReadonlySet<string> = new Set([
  'code',
  'column',
  'dataFormat',
  'fileFormat',
  'id',
  'index',
  'line',
  'pid',
  'port',
  'row',
  'rule',
  'run',
  'seed',
  'status',
  'version',
]);

/**
 * The i18next formatter of SandForge: it writes the numbers of a sentence as
 * {@link formatNumber} writes one, but for those that count nothing, and an
 * org's refusal without the statement it quotes ({@link withoutItsStatement}).
 *
 * i18next writes a number bare: the Seed gallery card read "7,600 records" in
 * its description and "7600 records" on the badge under it, and a discovery
 * "31718 objets" above a review that said "31 919". The plural is unchanged by
 * this: i18next picks `_one` or `_other` from the number before the text is
 * interpolated.
 *
 * The refusal here, and not where each page gives its reason: some two hundred
 * sentences say in passing why an org would not answer, and of those that
 * passed it on as it came, each showed SQL and a caret in the middle of a
 * line.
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
  format: (value, format, _lng, options) => {
    if (typeof value === 'string') return withoutItsStatement(value);
    return format === undefined &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      !COUNTS_NOTHING.has(String(options?.interpolationkey))
      ? formatNumber(value)
      : value;
  },
};
