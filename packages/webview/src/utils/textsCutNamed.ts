import type { TextsCut } from '@sandforge/shared';
import { formatNumber } from './formatters';

/** The texts a run cut to the length of their field, as a line lists them: `Object.Field (3)`. */
export const textsCutNamed = (cut: TextsCut | undefined): string =>
  Object.entries(cut ?? {})
    .flatMap(([object, fields]) =>
      Object.entries(fields).map(
        ([field, records]) => `${object}.${field} (${formatNumber(records)})`,
      ),
    )
    .join(', ');
