/**
 * What recognizes, in the org, the rows of a call a run never had the answer
 * of, keeping none of their values.
 *
 * A CSV import of 30 accounts was killed three seconds after its only call
 * went; the org wrote them forty seconds later. The run's file said "30 rows
 * of Account, at this time" and nothing more: nothing told the 30 accounts
 * from 30 a person made, and no removal could take them.
 *
 * So a run keeps, before such a call goes, one print of each of its rows: an
 * HMAC of the object and of every value the row sends, under a key drawn for
 * the run. One print for the whole row, never one by field, which would let
 * whoever holds the file try the values of one field alone. The record read
 * back is printed the same way, over the same fields: the same print is a
 * record holding what the row sent.
 *
 * Both sides are put in one form first, so that what the org changes as it
 * saves a value makes no difference: blanks trimmed and joined, letters
 * without their case, an id by its first fifteen characters, a date and time
 * to the second whatever its zone, the values of a list in one order. What
 * the org may keep otherwise than it was sent is left out of the print, on
 * both sides, rather than guessed at: a number that is not whole, which a
 * field rounds to its decimals; a text of several lines, a rich or a long
 * one; a state or a country, which the org completes from its code; who owns
 * the record, which an assignment rule sets; a blank, which takes the
 * field's default. A value left out makes a print say less: two rows that
 * differ by it alone print the same, and neither is then proven.
 *
 * Two rows may still print the same, and a person may type what a row sent:
 * a print says a record holds a row's values, not who wrote it. What more it
 * takes to say a record is the call's is told where records are read
 * (`forge/callRowsRecognized.ts`).
 */

import { createHmac, randomBytes } from 'node:crypto';

/** A row as a call sends it, or a record as the org reads it back: values by field. */
export type PrintedRow = Readonly<Record<string, unknown>>;

/** The rows of one call that send values in the same fields, and the print of each. */
export interface PrintedShape {
  /** The fields printed, by their place in {@link RowPrints.fields}. */
  of: number[];
  /** One print per row, in the order sent: two rows of the same values have the same one. */
  prints: string[];
}

/** The prints of the rows of one call. */
export interface RowPrints {
  /** The key they are made under, drawn for the run: base64url. */
  key: string;
  /** Every field a print of the call is made over, sorted. */
  fields: string[];
  shapes: PrintedShape[];
}

/** The length of the key a run prints its rows under, in bytes. */
const KEY_BYTES = 32;

/** What is kept of a print, in bytes: past any chance of two rows of a run printing the same. */
const PRINT_BYTES = 12;

/** A text longer than this tells nothing: the org may cut a long one, or clean a rich one. */
const LONGEST_TEXT = 255;

/** An API name of a field. */
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Fields whose value the org sets or completes itself, whatever a row sends:
 * the record's id and stamps, who owns it, a file's body read back as an
 * address, and the state and the country of an address.
 */
const SET_BY_THE_ORG =
  /^(?:Id|OwnerId|attributes|CreatedById|CreatedDate|LastModifiedById|LastModifiedDate|SystemModstamp|LastActivityDate|LastViewedDate|LastReferencedDate|IsDeleted|Body|VersionData|(?:Billing|Shipping|Mailing|Other|Person\w*)?(?:State|Country)(?:Code)?|\w+__(?:State|Country)Code__s)$/i;

/** A record id, fifteen letters and digits with a digit among them, or the eighteen of its longer form. */
const RECORD_ID = /^(?=.*\d)[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** A whole number, as a file writes one: with no zero in front, which a phone number or a code may have. */
const WHOLE_NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.0+)?$/;

/** A number a field rounds to its decimals, or writes in another form. */
const OTHER_NUMBER = /^[+-]?(?:\d+\.\d*|\.\d+|\d+(?:\.\d*)?e[+-]?\d+)$/i;

/** A date and time. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** A date and time that says its zone. */
const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** A time of day, which the org reads back in another form. */
const TIME_OF_DAY = /^\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?$/i;

/** The characters a rich text is read back with in their written form. */
const WRITTEN_AS: ReadonlyArray<readonly [RegExp, string]> = [
  [/&lt;/gi, '<'],
  [/&gt;/gi, '>'],
  [/&quot;/gi, '"'],
  [/&#39;/g, "'"],
  [/&amp;/gi, '&'],
];

/** The key of a run's prints: drawn anew for each run, so that no two runs' prints compare. */
export function newPrintKey(): string {
  return randomBytes(KEY_BYTES).toString('base64url');
}

/**
 * A value in the form both sides of a comparison print it in, or undefined
 * for one that goes in no print: nothing, or what the org may keep otherwise
 * than it was sent (see the module's comment).
 */
export function printedValue(value: unknown): string | undefined {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? String(value === 0 ? 0 : value) : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text === '' || text.length > LONGEST_TEXT || /[\r\n]/.test(text)) return undefined;
  if (RECORD_ID.test(text)) return text.slice(0, 15);
  if (WHOLE_NUMBER.test(text)) return String(Number(text) === 0 ? 0 : Number(text));
  if (OTHER_NUMBER.test(text) || TIME_OF_DAY.test(text)) return undefined;
  if (DATE_TIME.test(text)) {
    // Read on the machine's own clock, one with no zone says another time in another place.
    const at = ZONED.test(text) ? Date.parse(text) : Number.NaN;
    return Number.isFinite(at) ? `t${Math.floor(at / 1000)}` : undefined;
  }
  let words = text;
  for (const [written, character] of WRITTEN_AS) words = words.replace(written, character);
  if (words.includes('<')) return undefined;
  words = words.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (words === '') return undefined;
  if (!words.includes(';')) return words;
  return words
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .sort()
    .join(';');
}

/** The fields of a row that go into its print, with the form of their values, sorted by field. */
function printedCells(row: PrintedRow): Array<[string, string]> {
  const cells: Array<[string, string]> = [];
  for (const field of Object.keys(row).sort()) {
    if (!FIELD_NAME.test(field) || SET_BY_THE_ORG.test(field)) continue;
    const value = printedValue(row[field]);
    if (value !== undefined) cells.push([field, value]);
  }
  return cells;
}

/** The print of `cells`, of a record of `objectApiName`. */
function printOf(
  key: string,
  objectApiName: string,
  cells: ReadonlyArray<readonly [string, string]>,
): string {
  return createHmac('sha256', Buffer.from(key, 'base64url'))
    .update(JSON.stringify([objectApiName.toLowerCase(), cells]))
    .digest()
    .subarray(0, PRINT_BYTES)
    .toString('base64url');
}

/**
 * The prints of the rows of one call of `objectApiName`, under the run's
 * `key`; undefined when no row sends a value a print is made of.
 */
export function printsOf(
  key: string,
  objectApiName: string,
  rows: readonly PrintedRow[],
): RowPrints | undefined {
  const byFields = new Map<string, { names: string[]; prints: string[] }>();
  for (const row of rows) {
    const cells = printedCells(row);
    if (cells.length === 0) continue;
    const names = cells.map(([field]) => field);
    const held = byFields.get(names.join(',')) ?? { names, prints: [] };
    held.prints.push(printOf(key, objectApiName, cells));
    byFields.set(names.join(','), held);
  }
  if (byFields.size === 0) return undefined;
  const fields = [...new Set([...byFields.values()].flatMap(({ names }) => names))].sort();
  const place = new Map(fields.map((field, at) => [field, at]));
  return {
    key,
    fields,
    shapes: [...byFields.values()].map(({ names, prints }) => ({
      of: names.map((name) => place.get(name) ?? -1),
      prints,
    })),
  };
}

/** The names of the fields a shape of `prints` is printed over. */
export function fieldsOfShape(prints: RowPrints, shape: PrintedShape): string[] {
  return shape.of.flatMap((at) => prints.fields[at] ?? []);
}

/**
 * The print of a record read back, over `fields` alone: undefined when one of
 * them holds nothing that prints, which no row of that shape sent.
 */
export function printOfRecord(
  key: string,
  objectApiName: string,
  record: PrintedRow,
  fields: readonly string[],
): string | undefined {
  const cells: Array<[string, string]> = [];
  for (const field of [...fields].sort()) {
    const value = printedValue(record[field]);
    if (value === undefined) return undefined;
    cells.push([field, value]);
  }
  return cells.length > 0 ? printOf(key, objectApiName, cells) : undefined;
}
