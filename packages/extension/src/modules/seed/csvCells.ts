/**
 * A CSV import's cells: what each is written as, by the type of the field it
 * goes to, and which are not in the form that field takes. The check before
 * the import and the import itself read them here, so a file said valid is
 * written as it was read.
 */

import type { CsvCellForm, CsvColumnMapping, CsvRowNotSent } from '@sandforge/shared';

/** Each form a field takes its cells in, in words. */
export const CELL_FORM_WORDS: Readonly<Record<CsvCellForm, string>> = {
  number: 'a number with a dot and no spaces, such as 1234.56',
  date: 'a date as year-month-day, such as 2026-12-31',
  datetime: 'a date and time such as 2026-12-31T14:30:00Z',
  checkbox: 'true or false',
  heldRecord: 'the Id of a record the org holds',
};

/** The field types whose cells are sent as numbers. */
const NUMBER_FIELD_TYPES: ReadonlySet<string> = new Set([
  'double',
  'int',
  'integer',
  'long',
  'currency',
  'percent',
]);

/** The words for a ticked and an unticked checkbox, those Data Loader reads. */
const TICKED: ReadonlySet<string> = new Set(['true', 'yes', 'y', 'on', '1']);
const UNTICKED: ReadonlySet<string> = new Set(['false', 'no', 'n', 'off', '0']);

/** A calendar day, with or without a time, as ISO 8601 writes them. */
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** The number a cell holds, or undefined: `Number` alone reads blanks as 0. */
function numberOf(cell: string): number | undefined {
  const num = Number(cell);
  return cell.trim() !== '' && Number.isFinite(num) ? num : undefined;
}

/** Whether a checkbox's cell ticks it, or undefined when it says neither. */
function checkboxOf(cell: string): boolean | undefined {
  const word = cell.trim().toLowerCase();
  if (TICKED.has(word)) return true;
  return UNTICKED.has(word) ? false : undefined;
}

/** Whether a cell is an ISO date of a day the calendar has. */
function isIsoDate(cell: string): boolean {
  const parts = ISO_DATE.exec(cell);
  if (!parts) return false;
  const [year, month, day] = parts.slice(1, 4).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * What a cell is written as: a number for a number field, `true`/`false` for
 * a checkbox, and `null`, which empties the field, for any. Any other field —
 * text, phone, email, picklist — takes the text the file holds.
 *
 * Every cell that read as a number went as one, whatever its field: a phone
 * number written with no space (`+33612345678`, `0612345678`, the usual shape
 * of a Data Loader export) reached the neutralizer as a number, which it
 * leaves alone, and went in as the real one, its `+` or its leading 0 lost; a
 * postal code or an account number lost its leading zeros. A mapping that
 * names no type is read by its look.
 */
export function csvCellValue(cell: string, fieldType: string): unknown {
  if (cell === 'null') return null;
  const type = fieldType.toLowerCase();
  if (type === 'boolean') return checkboxOf(cell) ?? cell;
  if (NUMBER_FIELD_TYPES.has(type)) return numberOf(cell) ?? cell;
  if (type !== '') return cell;
  if (cell === 'true') return true;
  if (cell === 'false') return false;
  return numberOf(cell) ?? cell;
}

/**
 * The form a cell's field takes, when the cell is not in it: the import would
 * send it as text, which the org refuses. Undefined for a cell it takes.
 */
export function misreadCsvCell(cell: string, fieldType: string): CsvCellForm | undefined {
  const type = fieldType.toLowerCase();
  if (NUMBER_FIELD_TYPES.has(type)) return numberOf(cell) === undefined ? 'number' : undefined;
  if (type === 'boolean') return checkboxOf(cell) === undefined ? 'checkbox' : undefined;
  if (type === 'date' || type === 'datetime') return isIsoDate(cell) ? undefined : type;
  return undefined;
}

/** An import's rows as Proceed Anyway leaves them: those to send, and those kept back. */
export interface CsvRowsToSend {
  rows: Record<string, string>[];
  /** An outcome for each row kept back, naming the row and the column: never the value. */
  refused: { success: false; errors: string[]; notSent: Omit<CsvRowNotSent, 'said'> }[];
}

/** The outcome of the row at `index` of a file, not sent for its cell of `column`. */
export function rowNotSent(
  index: number,
  column: string,
  expected: CsvCellForm,
): CsvRowsToSend['refused'][number] {
  return {
    success: false,
    errors: [
      `Row ${index + 1} was not sent: its column "${column}" takes ${CELL_FORM_WORDS[expected]}.`,
    ],
    notSent: { row: index + 1, column, expected },
  };
}

/**
 * Keep back the rows with a cell its field could not read. The org may refuse
 * a whole call for one of them, and the good rows sent beside it with it.
 */
export function csvRowsToSend(
  records: readonly Record<string, string>[],
  mappings: readonly CsvColumnMapping[],
): CsvRowsToSend {
  const rows: CsvRowsToSend['rows'] = [];
  const refused: CsvRowsToSend['refused'] = [];
  records.forEach((record, index) => {
    for (const { csvHeader, sfFieldApiName, sfFieldType } of mappings) {
      const cell = record[csvHeader] ?? '';
      if (!sfFieldApiName || cell === '' || cell === 'null') continue;
      const expected = misreadCsvCell(cell, sfFieldType);
      if (!expected) continue;
      refused.push(rowNotSent(index, csvHeader, expected));
      return;
    }
    rows.push(record);
  });
  return { rows, refused };
}
