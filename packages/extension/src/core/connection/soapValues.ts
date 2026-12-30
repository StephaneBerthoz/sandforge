/**
 * The values of a record as a call of the SOAP API carries them, so that what
 * the record holds in the end is what the same call through REST would leave.
 *
 * REST takes the values as JSON, each read by the type of its field; the SOAP
 * API as the text of a tag, read as XML writes that type. The two part on a
 * date with its time, whose offset goes without a colon in one and with it in
 * the other; on what JSON makes a null of; on a text of spaces alone, which
 * the platform keeps as nothing; and on a value that is not of the type of its
 * field. REST refuses that one for its record alone, where the SOAP API
 * refuses the two hundred records of the call: such a record goes through
 * REST.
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

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const WHOLE_NUMBER = /^[+-]?\d+$/;
/** Up to its offset, which REST gives without a colon. */
const MOMENT = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(?:Z|([+-]\d\d):?(\d\d))$/;

/** How XML writes the types that are not texts. */
const WRITTEN_AS: Readonly<Record<string, RegExp>> = {
  boolean: /^(?:true|false)$/,
  int: WHOLE_NUMBER,
  long: WHOLE_NUMBER,
  double: NUMBER,
  currency: NUMBER,
  percent: NUMBER,
  date: /^\d{4}-\d\d-\d\d$/,
  datetime: MOMENT,
  time: /^\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/,
};

/**
 * A record as JSON writes it, which is what REST is sent: a date by its text,
 * a number that is none as a null, and neither the `attributes` of a record
 * read from an org nor its `type`, which the client keeps for itself.
 */
export function asJsonWrites(row: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const written = Object.entries(row).filter(
    ([field, value]) => field !== 'attributes' && field !== 'type' && value !== undefined,
  );
  return Object.fromEntries(
    written.map(([field, value]) => {
      if (typeof value === 'number') return [field, Number.isFinite(value) ? value : null];
      if (typeof value !== 'object' || value === null) return [field, value];
      return [field, JSON.parse(JSON.stringify(value)) as unknown];
    }),
  );
}

/** Whether a value empties its field: a null, or a text of white space alone, which the platform keeps as nothing. */
export function empties(value: unknown): boolean {
  return value === null || (typeof value === 'string' && /^[\t\n\r ]*$/.test(value));
}

/** Whether a tag carries `value` for a field of `type`; a text where the type is not known. */
export function carriedInXml(value: unknown, type?: string): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string' && NOT_IN_XML.test(value)) return false;
  if (!['string', 'number', 'boolean'].includes(typeof value)) return false;
  const form = type === undefined ? undefined : WRITTEN_AS[type];
  return form === undefined || empties(value) || form.test(String(value));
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
