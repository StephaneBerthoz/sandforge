/**
 * The values of a record as a call of the SOAP API carries them: the text of a
 * tag, read as XML writes the type of its field, and beside them the fields
 * the record empties.
 */

import * as z from 'zod';

/** What the describe of an object says of a field, as far as a call asks. */
export interface SoapField {
  /** Its name, as the org writes it. */
  name: string;
  type: string;
  updateable?: boolean;
  nillable?: boolean;
  caseSensitive?: boolean;
}

/** The fields of an object, by their name in lowercase. */
export type SoapFields = ReadonlyMap<string, SoapField>;

const describedSchema = z
  .object({
    fields: z.array(
      z
        .object({
          name: z.string(),
          type: z.string(),
          updateable: z.boolean().optional(),
          nillable: z.boolean().optional(),
          caseSensitive: z.boolean().optional(),
        })
        .loose(),
    ),
  })
  .loose();

/** The fields of an object, from its describe; none where it does not say. */
export function soapFieldsOf(described: unknown): SoapFields {
  const parsed = describedSchema.safeParse(described);
  const fields = parsed.success ? parsed.data.fields : [];
  return new Map(
    fields.map(({ name, type, updateable, nillable, caseSensitive }) => [
      name.toLowerCase(),
      { name, type, updateable, nillable, caseSensitive },
    ]),
  );
}

/** What XML 1.0 does not carry, escaped or not. */
// eslint-disable-next-line no-control-regex
const NOT_IN_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/u;

/** Up to its offset, which REST gives without a colon. */
const MOMENT = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(?:Z|([+-]\d\d):?(\d\d))$/;

/** Whether a value empties its field. */
export function empties(value: unknown): boolean {
  return value === null || value === '';
}

/** Whether a value goes into a tag as it is: a text, a number, a yes or no, or nothing. */
export function carriedInXml(value: unknown): boolean {
  if (typeof value === 'string') return !NOT_IN_XML.test(value);
  return value === null || ['number', 'boolean', 'undefined'].includes(typeof value);
}

/** `value` as the text of a tag; a carriage return, which a reader of XML would drop, by its number. */
export function escapedInXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;');
}

/** `value` as the text of the tag of a field of `type`, the offset of a date and time with its colon. */
export function textInXml(value: unknown, type?: string): string {
  const text = String(value);
  const [, moment, hours, minutes] = (type === 'datetime' && MOMENT.exec(text)) || [];
  return escapedInXml(hours === undefined ? text : `${moment}${hours}:${minutes}`);
}
