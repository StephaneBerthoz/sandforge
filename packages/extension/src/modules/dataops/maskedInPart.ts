/**
 * The records a masking wrote but for some of their fields, where the org took
 * no other value than the one they hold: how many, by object, and which fields.
 *
 * They were counted with the records left whole, and said masked "but for a
 * field" however many the org had refused: eight leads whose name, email and
 * description a validation rule kept read "0 records processed, 8 keep their
 * original values", their first names and phones made up all the same.
 */

import type { MaskedInPart, MaskedValueInstead } from '@sandforge/shared';

/** The fields a sentence names: a result carries the others. */
const FIELDS_SAID = 8;

/** What is read of an object's tally. */
interface TallyInPart {
  readonly objectApiName: string;
  readonly values?: {
    readonly keep: number;
    readonly fields: ReadonlyArray<Pick<MaskedValueInstead, 'field' | 'kept'>>;
  };
}

/** The records masked in part, by object: none of an object that has none. */
export function maskedInPartOf(tallies: readonly TallyInPart[]): MaskedInPart[] {
  return tallies.flatMap(({ objectApiName, values }) => {
    if (!values || values.keep === 0) return [];
    // One field may be refused some records for one reason, others for another.
    const byField = new Map<string, number>();
    for (const { field, kept } of values.fields) {
      if (kept > 0) byField.set(field, (byField.get(field) ?? 0) + kept);
    }
    const fields = [...byField]
      .map(([field, records]) => ({ field, records }))
      .sort((a, b) => b.records - a.records || (a.field < b.field ? -1 : 1));
    return [{ objectApiName, records: values.keep, fields }];
  });
}

/** How many records are, over every object. */
export function recordsInPart(parts: readonly MaskedInPart[]): number {
  return parts.reduce((sum, { records }) => sum + records, 0);
}

/** `Description, Email (3) and LastName kept`: a field some of the records alone keep says how many do. */
export function keptFieldsWords({ records, fields }: MaskedInPart): string {
  const named = fields
    .slice(0, FIELDS_SAID)
    .map((each) => each.field + (each.records < records ? ` (${each.records})` : ''));
  const more = fields.length - named.length;
  if (more > 0) named.push(`${more} more`);
  if (named.length === 0) return 'a value kept';
  const last = named.pop() ?? '';
  return `${named.length > 0 ? `${named.join(', ')} and ` : ''}${last} kept`;
}

/**
 * What a pipeline's step says of the records its masking left: `5 of Contact
 * still hold their values; 8 masked in part (Lead: Email kept)`.
 */
export function leftByTheStep(
  objects: ReadonlyArray<{ objectApiName: string; notMasked: number; keepAValue?: number }>,
  parts: readonly MaskedInPart[],
): string {
  const whole = objects.flatMap(({ objectApiName, notMasked, keepAValue = 0 }) =>
    notMasked > keepAValue ? [`${notMasked - keepAValue} of ${objectApiName}`] : [],
  );
  return [
    ...(whole.length > 0 ? [`${whole.join(', ')} still hold their values`] : []),
    ...(parts.length > 0 ? [inPartWords(parts)] : []),
  ].join('; ');
}

/** `8 masked in part (Lead: Description and Email kept)`; empty when none is. */
export function inPartWords(parts: readonly MaskedInPart[], masked = 'masked in part'): string {
  const records = recordsInPart(parts);
  if (records === 0) return '';
  const kept = parts.map((part) => `${part.objectApiName}: ${keptFieldsWords(part)}`);
  return `${records} ${masked} (${kept.join('; ')})`;
}
