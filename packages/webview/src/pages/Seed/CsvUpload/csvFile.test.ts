import { describe, expect, it } from 'vitest';
import { parseCsv } from './csvFile';

describe('parseCsv', () => {
  it('reads the header and the rows, with the quotation marks and line breaks a value may hold', () => {
    expect(parseCsv('Name,Notes\n"Chez ""Paul"", SARL","two\nlines"\n\nBeta,\n')).toEqual({
      headers: ['Name', 'Notes'],
      rows: [
        { Name: 'Chez "Paul", SARL', Notes: 'two\nlines' },
        { Name: 'Beta', Notes: '' },
      ],
    });
  });

  it('reads a file of one column, whose separator cannot be told', () => {
    expect(parseCsv('Name\nAcme\nBeta\n')).toEqual({
      headers: ['Name'],
      rows: [{ Name: 'Acme' }, { Name: 'Beta' }],
    });
  });

  it.each([
    [
      'a quotation mark with text after it',
      'Name,City\nAcme,Lyon\n"Chez Paul" SARL,Paris\nBeta,Nice\n',
    ],
    ['one never closed', 'Name,City\n"Acme\n1",Lyon\nBeta,"Nice\nDelta,Metz\n'],
  ])('refuses %s, naming its line: the rows after it were read as one value', (_, text) => {
    const line = text.startsWith('Name,City\nAcme') ? 3 : 4;
    expect(parseCsv(text)).toEqual({ refused: 'quotes', line });
  });

  it('refuses rows with more cells than the header, naming the lines they start on', () => {
    // Line breaks in a cell and blank lines count, as a text editor counts them.
    const text =
      'Name,Notes\n"Acme","two\nlines"\n\nDupont, Fils et Cie,Paris\nBeta,\nA,B,C\n' +
      'A,B,C\n'.repeat(9);
    expect(parseCsv(text)).toEqual({
      refused: 'tooManyCells',
      rows: { count: 11, lines: [5, 7, 8, 9, 10] },
    });
  });

  it('keeps rows with fewer cells than the header, and names them', () => {
    expect(parseCsv('Name;City;Phone\r\nAcme\r\nBeta;Nice;555\r\n')).toEqual({
      headers: ['Name', 'City', 'Phone'],
      rows: [{ Name: 'Acme' }, { Name: 'Beta', City: 'Nice', Phone: '555' }],
      shortRows: { count: 1, lines: [2] },
    });
  });
});
