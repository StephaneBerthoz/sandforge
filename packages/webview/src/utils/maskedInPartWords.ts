import type { MaskedInPart } from '@sandforge/shared';
import { formatNumber } from './formatters';
import { listWords } from './listWords';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The fields the sentence names: the page lists each of them under it. */
const FIELDS_SAID = 8;

/**
 * The records a masking wrote but for some of their fields, with the fields
 * that keep what they held, as its notification and its page say them; empty
 * when there are none. A field some of the records alone keep says how many
 * do, and its object is named where several objects have such records.
 */
export function maskedInPartWords(parts: readonly MaskedInPart[], t: Translate): string {
  const records = parts.reduce((sum, part) => sum + part.records, 0);
  if (records === 0) return '';
  const fields = parts.flatMap((part) =>
    part.fields.map(
      (each) =>
        (parts.length > 1 ? `${part.objectApiName}.` : '') +
        each.field +
        (each.records < part.records ? ` (${formatNumber(each.records)})` : ''),
    ),
  );
  const more = fields.length - FIELDS_SAID;
  const named =
    more > 0
      ? [
          ...fields.slice(0, FIELDS_SAID),
          t('common.masking.moreFields', { count: more, formatted: formatNumber(more) }),
        ]
      : fields;
  return t('common.masking.inPart', {
    count: records,
    formatted: formatNumber(records),
    fields: listWords(named, t),
  });
}
