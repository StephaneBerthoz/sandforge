import { describe, expect, it } from 'vitest';
import { csvCellValue, csvRowsToSend, misreadCsvCell } from './csvCells.js';

describe('csvCellValue', () => {
  it('writes a number field’s cell as a number, and leaves as text what is none', () => {
    expect(csvCellValue('1500.5', 'currency')).toBe(1500.5);
    expect(csvCellValue(' 42 ', 'int')).toBe(42);
    expect(csvCellValue('12,5', 'double')).toBe('12,5');
    expect(csvCellValue('Infinity', 'double')).toBe('Infinity');
    expect(csvCellValue('  ', 'double')).toBe('  ');
  });

  it('writes a checkbox’s cell as true or false, in the words Data Loader reads, whatever their case', () => {
    // A spreadsheet saves an export's `true` back as `TRUE`.
    expect(['true', 'TRUE', 'Yes', 'y', 'on', '1'].map((c) => csvCellValue(c, 'boolean'))).toEqual(
      Array.from({ length: 6 }, () => true),
    );
    expect(
      ['false', 'FALSE', 'No', 'n', 'off', '0'].map((c) => csvCellValue(c, 'boolean')),
    ).toEqual(Array.from({ length: 6 }, () => false));
    expect(csvCellValue('VRAI', 'boolean')).toBe('VRAI');
  });

  it('empties the field of any type with null, and writes any other cell as the file holds it', () => {
    expect(csvCellValue('null', 'string')).toBeNull();
    expect(csvCellValue('null', 'double')).toBeNull();
    expect(csvCellValue('0612345678', 'phone')).toBe('0612345678');
    expect(csvCellValue('true', 'string')).toBe('true');
    expect(csvCellValue('2026-12-31', 'date')).toBe('2026-12-31');
  });

  it('reads a cell by its look when the mapping names no type', () => {
    expect(csvCellValue('true', '')).toBe(true);
    expect(csvCellValue('42', '')).toBe(42);
    expect(csvCellValue('Acme', '')).toBe('Acme');
  });
});

describe('misreadCsvCell', () => {
  it.each(['12,5', '1 234,56', '1,234.56', '12 rue X', '12 %', '$12', '  ', 'true'])(
    'says %j is no number',
    (cell) => {
      expect(misreadCsvCell(cell, 'currency')).toBe('number');
    },
  );

  it.each(['31/12/2026', 'demain', '2026-02-30', '2026-13-01', '20261231'])(
    'says %j is no date',
    (cell) => {
      expect(misreadCsvCell(cell, 'date')).toBe('date');
      expect(misreadCsvCell(cell, 'datetime')).toBe('datetime');
    },
  );

  it.each(['2026-12-31 10:00:00', '2026-12-31T25:00:00Z', '2026-12-31T10:00:00 CET'])(
    'says %j is no date and time',
    (cell) => {
      expect(misreadCsvCell(cell, 'datetime')).toBe('datetime');
    },
  );

  it.each(['VRAI', 'oui', '2'])('says %j is no checkbox', (cell) => {
    expect(misreadCsvCell(cell, 'boolean')).toBe('checkbox');
  });

  it.each([
    ['1e3', 'double'],
    ['-0.5', 'percent'],
    ['2028-02-29', 'date'],
    ['2026-12-31T00:00:00.000Z', 'date'],
    ['2026-12-31T10:00:00.000+0000', 'datetime'],
    ['2026-12-31T10:00:00+02:00', 'datetime'],
    ['2026-12-31T10:00', 'datetime'],
    ['no', 'boolean'],
    ['12,5', 'string'],
    ['31/12/2026', 'textarea'],
    ['10:30', 'time'],
  ])('takes %j for a %s field', (cell, type) => {
    expect(misreadCsvCell(cell, type)).toBeUndefined();
  });
});

describe('csvRowsToSend', () => {
  it('keeps back a row with a cell its field cannot read, once, and names no value', () => {
    const mapping = (csvHeader: string, sfFieldType: string) => ({
      csvHeader,
      sfFieldApiName: csvHeader === 'Notes' ? '' : `${csvHeader}__c`,
      sfFieldType,
      sfFieldLength: 0,
    });
    const good = { Seats: '4', Due: 'null', Notes: 'x' };

    expect(
      csvRowsToSend(
        [good, { Seats: 'four', Due: '31/12/2026' }, { Due: '' }],
        [mapping('Seats', 'int'), mapping('Due', 'date'), mapping('Notes', 'int')],
      ),
    ).toEqual({
      rows: [good, { Due: '' }],
      refused: [
        {
          success: false,
          errors: [
            'Row 2 was not sent: its column "Seats" takes a number with a dot and no spaces, such as 1234.56.',
          ],
          notSent: { row: 2, column: 'Seats', expected: 'number' },
        },
      ],
    });
  });
});
