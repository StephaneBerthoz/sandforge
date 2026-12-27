import Papa from 'papaparse';
import { describe, expect, it, vi } from 'vitest';
import { CSV_IMPORT_MAX_ROWS } from '@sandforge/shared';
import { decodeCsv, parseCsv } from './csvFile';

// The parser of the product, its calls watched.
vi.mock('papaparse', { spy: true });

/** A text in an encoding of one byte a character, as its bytes. */
const bytesOf = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0));

describe('decodeCsv', () => {
  it('reads UTF-8, with or without its mark, which it leaves out', () => {
    const utf8 = new TextEncoder().encode('Name\nSociété');
    expect(decodeCsv(utf8)).toEqual({ text: 'Name\nSociété' });
    expect(decodeCsv(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]))).toEqual({
      text: 'Name\nSociété',
    });
  });

  it('reads UTF-16 under its mark, as Windows PowerShell writes it', () => {
    const words = Array.from('Né', (character) => character.charCodeAt(0));
    expect(decodeCsv(Uint8Array.from([0xff, 0xfe, ...words.flatMap((c) => [c, 0])]))).toEqual({
      text: 'Né',
    });
    expect(decodeCsv(Uint8Array.from([0xfe, 0xff, ...words.flatMap((c) => [0, c])]))).toEqual({
      text: 'Né',
    });
  });

  it('reads what is not UTF-8 as Windows-1252, and gives one of its words to check', () => {
    expect(decodeCsv(bytesOf('Name;Price\nThe Société Générale;5 \u0080'))).toEqual({
      text: 'Name;Price\nThe Société Générale;5 €',
      windows1252Sample: 'Société',
    });
  });

  it('takes no file of bytes Windows-1252 has no character for', () => {
    // "Name" then a Japanese name in Shift JIS.
    expect(decodeCsv(bytesOf('Name\n\u0083\u0066\u0081\u005b\u0083\u005e'))).toBeUndefined();
  });
});

describe('parseCsv', () => {
  it('reads the header and the rows, with the quotation marks and line breaks a value may hold', () => {
    expect(parseCsv('Name,Notes\n"Chez ""Paul"", SARL","two\nlines"\nBeta,\n')).toEqual({
      headers: ['Name', 'Notes'],
      rows: [
        { Name: 'Chez "Paul", SARL', Notes: 'two\nlines' },
        { Name: 'Beta', Notes: '' },
      ],
    });
  });

  it('reads no record in the rows of separators alone Excel leaves, and names those among the records', () => {
    // Each went into the org as a record with nothing in it.
    expect(
      parseCsv('Name;City;Phone\r\nAcme;Lyon;1\r\n;;\r\n\r\nBeta;Nice;2\r\n;;\r\n ; ;\r\n;;;\r\n'),
    ).toEqual({
      headers: ['Name', 'City', 'Phone'],
      rows: [
        { Name: 'Acme', City: 'Lyon', Phone: '1' },
        { Name: 'Beta', City: 'Nice', Phone: '2' },
      ],
      blankRows: { count: 2, lines: [3, 4] },
    });
  });

  it('counts the rows left blank in the lines it names, and keeps a row with one cell filled', () => {
    expect(parseCsv(';;\nName;City;Phone\n;;\n;;0\n;;\nAcme;Lyon\n')).toEqual({
      headers: ['Name', 'City', 'Phone'],
      rows: [
        { Name: '', City: '', Phone: '0' },
        { Name: 'Acme', City: 'Lyon' },
      ],
      headerLine: 2,
      shortRows: { count: 1, lines: [6] },
      blankRows: { count: 2, lines: [3, 5] },
    });
    expect(parseCsv('Name;City\n;;;\nAcme;Lyon\nBeta;Nice;3\n')).toEqual({
      refused: 'tooManyCells',
      rows: { count: 1, lines: [4] },
    });
  });

  it.each([
    ['separators', ';;\r\nAcme;Lyon;1\r\nBeta;Nice;2\r\n', 2],
    ['quoted cells with nothing in them', '"";" ";""\nAcme;Lyon;1\nBeta;Nice;2\n', 2],
    ['nothing', '\r\n\r\nAcme;Lyon;1\r\nBeta;Nice;2\r\n', 3],
    ['separators, under the one it names', 'sep=;\n;;\nAcme;Lyon;1\nBeta;Nice;2\n', 3],
    ['a separator of its own', 'sep=^\n^^\nAcme^Lyon^1\nBeta^Nice^2\n', 3],
  ])(
    'tells the line it read the columns from when the rows above it hold %s',
    (_, text, headerLine) => {
      // The first record became the names of the columns, and nothing said so.
      expect(parseCsv(text)).toEqual({
        headers: ['Acme', 'Lyon', '1'],
        rows: [{ Acme: 'Beta', Lyon: 'Nice', '1': '2' }],
        headerLine,
      });
    },
  );

  it.each([
    [';', 'sep=;\r\nName;Notes, if any\r\nAcme;a, b\r\n'],
    [',', 'SEP=,\nName,"Notes, if any"\nAcme,"a, b"\n'],
    ['\t', '"sep=\t"\rName\tNotes, if any\rAcme\ta, b\r'],
    ['^', '\uFEFFsep=^\nName^Notes, if any\nAcme^a, b'],
  ])(
    'takes %j from the first line that names the separator for Excel, and no header',
    (_, text) => {
      // The file was read as one column named "sep=;", or refused.
      expect(parseCsv(text)).toEqual({
        headers: ['Name', 'Notes, if any'],
        rows: [{ Name: 'Acme', 'Notes, if any': 'a, b' }],
      });
    },
  );

  it('counts the line that names the separator in the lines it names', () => {
    expect(parseCsv('sep=;\nName;City\n;\nAcme\n')).toMatchObject({
      shortRows: { count: 1, lines: [4] },
      blankRows: { count: 1, lines: [3] },
    });
    expect(parseCsv('sep=;\nName;City\nAcme;Lyon;1\n')).toMatchObject({
      rows: { count: 1, lines: [3] },
    });
    expect(parseCsv('sep=;\nName;City\nAcme;"Lyon\n')).toEqual({ refused: 'quotes', line: 3 });
  });

  it.each([
    ['sep=x', 'City'],
    ['sep=', 'City'],
    ['sep=;x', 'City'],
  ])('keeps a column named %s beside another', (name, other) => {
    expect(parseCsv(`"${name}",${other}\nAcme,Lyon\n`)).toEqual({
      headers: [name, other],
      rows: [{ [name]: 'Acme', [other]: 'Lyon' }],
    });
  });

  it('keeps one column named as a separator is, when a letter follows', () => {
    expect(parseCsv('sep=x\nAcme\n')).toEqual({ headers: ['sep=x'], rows: [{ 'sep=x': 'Acme' }] });
  });

  it('reads a file of one column, whose separator cannot be told', () => {
    expect(parseCsv('Name\nAcme\nBeta\n')).toEqual({
      headers: ['Name'],
      rows: [{ Name: 'Acme' }, { Name: 'Beta' }],
    });
  });

  it.each([
    ['a row of one cell among the first', ';', 'Name;City\nAcme\nBeta;Nice\n'],
    ['one between quotation marks', ';', '\n"Name";"City"\n"Acme"\n"Beta";"Nice"\n'],
    ['tabs', '\t', 'Name\tCity\nAcme\nBeta\tNice\n'],
  ])(
    'reads two columns as two, whatever its first rows hold: %s, separated by %j',
    (_, __, text) => {
      // Read as one column named "Name;City", which goes to no field.
      expect(parseCsv(text)).toEqual({
        headers: ['Name', 'City'],
        rows: [{ Name: 'Acme' }, { Name: 'Beta', City: 'Nice' }],
        ...(text.startsWith('\n') ? { headerLine: 2 } : {}),
        shortRows: { count: 1, lines: [text.startsWith('\n') ? 3 : 2] },
      });
    },
  );

  it('goes by the separator of the header where the rows hold more of another', () => {
    // Refused, for rows of more cells than its one column.
    expect(parseCsv('Nom;Adresse\nDupont\nPaul;3, rue Y, Lyon\n')).toEqual({
      headers: ['Nom', 'Adresse'],
      rows: [{ Nom: 'Dupont' }, { Nom: 'Paul', Adresse: '3, rue Y, Lyon' }],
      shortRows: { count: 1, lines: [2] },
    });
  });

  it('keeps one column of a header that holds a separator between quotation marks', () => {
    expect(parseCsv('"Name; city"\nAcme\n')).toEqual({
      headers: ['Name; city'],
      rows: [{ 'Name; city': 'Acme' }],
    });
  });

  it.each([
    ['empty', 'nothing', ''],
    ['empty', 'blank lines alone', '\r\n  \r\n'],
    ['empty', 'rows of separators alone', ';;\r\n;;\r\n'],
    ['empty', 'the line that names its separator alone', 'sep=;'],
    ['noRows', 'its header alone', 'Name;City\r\n\r\n'],
    ['noRows', 'its header over rows of separators alone', 'Name;City\r\n;\r\n;\r\n'],
  ])('refuses as %s a file that holds %s', (refused, _, text) => {
    expect(parseCsv(text)).toEqual({ refused });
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

  it('reads a file of more rows than one import takes no further than the first row past them', () => {
    const parse = vi.mocked(Papa.parse).mockClear();
    const text = `Name\n${'"Acme"\n'.repeat(CSV_IMPORT_MAX_ROWS + 5_000)}`;

    expect(parseCsv(text)).toEqual({ refused: 'tooManyRows' });
    expect(parse).toHaveBeenCalledTimes(1);
    const { data } = parse.mock.results[0].value as unknown as Papa.ParseResult<unknown>;
    expect(data).toHaveLength(CSV_IMPORT_MAX_ROWS + 1);
  });

  it('finds the header under as many blank rows as a file can hold', () => {
    const blank = 1_500_000;
    for (const row of [';;;;', '"";""']) {
      expect(parseCsv(`${`${row}\n`.repeat(blank)}Name;City\nAcme;Lyon\n`)).toEqual({
        headers: ['Name', 'City'],
        rows: [{ Name: 'Acme', City: 'Lyon' }],
        headerLine: blank + 1,
      });
    }
  });

  it('keeps every row of a file that blank lines make longer than the rows one import takes', () => {
    const rows = CSV_IMPORT_MAX_ROWS - 10;
    for (const [header, row, blank] of [
      ['Name', 'Acme', ''],
      ['Name;City', 'Acme;Lyon', ';'],
    ]) {
      const read = parseCsv(
        `${header}\n${`${row}\n`.repeat(100)}${`${blank}\n`.repeat(500)}${`${row}\n`.repeat(rows - 100)}`,
      );

      expect('refused' in read ? read : [read.rows.length, read.blankRows]).toEqual([
        rows,
        { count: 500, lines: [102, 103, 104, 105, 106] },
      ]);
    }
  });
});
