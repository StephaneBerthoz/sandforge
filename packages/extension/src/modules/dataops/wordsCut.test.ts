import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';
import { changed } from './textReading.js';
import { isWithinAWord, joinedRead, withWordsCut } from './wordsCut.js';

const KNOWN: readonly KnownValue[] = [
  { original: 'Zélmirande', masked: 'Grace', field: 'FirstName' },
  { original: 'Quorvath', masked: 'Ashfield', field: 'LastName' },
  { original: 'zq@acme.example', masked: 'grace@example.invalid', field: 'Email' },
];
const digest = (): string => 'a'.repeat(64);

/** A text as a run that anonymizes everything writes it, as a long one and as a field of one line. */
const redacted = (text: string): string => {
  const long = redactText(text, { known: KNOWN, digest, machines: true });
  expect(redactShortText(text, { known: KNOWN, digest })).toBe(long);
  return long;
};

describe('a word a text cuts in two', () => {
  it.each([
    ['a soft hyphen', 'Vu Quor\u00advath hier', 'Vu Ashfield hier'],
    ['a zero-width space', 'Vu Quor\u200bvath hier', 'Vu Ashfield hier'],
    ['a zero-width non-joiner', 'Vu Quor\u200cvath hier', 'Vu Ashfield hier'],
    ['a zero-width joiner', 'Vu Quor\u200dvath hier', 'Vu Ashfield hier'],
    ['a word joiner', 'Vu Quor\u2060vath hier', 'Vu Ashfield hier'],
    ['a byte order mark', 'Vu Quor\ufeffvath hier', 'Vu Ashfield hier'],
    ['a mark of left to right', 'Vu Quor\u200evath hier', 'Vu Ashfield hier'],
    ['a mark of right to left', 'Vu Quor\u200fvath hier', 'Vu Ashfield hier'],
    ['the start of an embedding', 'Vu Quor\u202avath hier', 'Vu Ashfield hier'],
    ['the start of an isolate', 'Vu Quor\u2068vath hier', 'Vu Ashfield hier'],
    ['the hyphen of a line', 'Vu Quor-\nvath hier', 'Vu Ashfield hier'],
    ['one with the line ends of a mail', 'Vu Quor-\r\nvath hier', 'Vu Ashfield hier'],
    ['one in a reply', '> Vu Quor-\n> vath hier', '> Vu Ashfield hier'],
    ['the hyphen of a page', 'Vu Quor\u2010\nvath hier', 'Vu Ashfield hier'],
    ['the end of a line in quoted-printable', 'Vu Quor=\nvath hier', 'Vu Ashfield hier'],
    ['several', 'Z\u00adé\u00adlmi\u00adrande, Q\u200bu\u200borvath', 'Grace, Ashfield'],
    ['one within an address', 'zq@ac\u00adme.exam\u200bple !', 'grace@example.invalid !'],
  ])('is read whole, cut by %s', (_by, text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it('is what stands beside it too: a first name without its accents', () => {
    expect(redacted('vu zelmirande quor-\nvath hier')).toBe('vu Grace Ashfield hier');
  });

  it.each([
    ['M\u200bme Lindqvist a rappelé', 'M\u200bme Keller a rappelé'],
    ['Mme \u00adLindqvist a rappelé', 'Mme \u00adKeller a rappelé'],
    ['Vu M.\u200b Lindqvist', 'Vu M.\u200b Keller'],
    ['Vu M=\r\nme Lindqvist, astrid lind\u00adqvist', 'Vu M=\r\nme Keller, Nora Keller'],
  ])('is the civility of someone else, whose name is whole: %j', (text, expected) => {
    const names = new RunNames();
    names.addPerson({ id: '003000000000001AAA', first: 'Astrid', last: 'Lindqvist' }, () => ({
      first: 'Nora',
      last: 'Keller',
    }));
    const options = { names: names.around({}), digest, machines: true };
    expect(redactText(text, options)).toBe(expected);
    expect(redactShortText(text, options)).toBe(expected);
  });

  it('is replaced alone: what stands around it keeps every byte, its own cuts among it', () => {
    const text = 'Appar\u00adtement\u200b : Quor\u00advath, étage-\nment\ufeff vu';
    expect(redacted(text)).toBe('Appar\u00adtement\u200b : Ashfield, étage-\nment\ufeff vu');
  });

  it('is read so in a rich text, where a tag lets it break', () => {
    const read = (text: string): string =>
      redactText(text, { known: KNOWN, digest, machines: true });
    expect(read('<p>Quor<wbr>vath, Quor&shy;vath et Quor<wbr/>vath</p>')).toBe(
      '<p>Ashfield, Ashfield et Ashfield</p>',
    );
    expect(read('<p>Un appar<wbr>tement <wbr> vide</p>')).toBe(
      '<p>Un appar<wbr>tement <wbr> vide</p>',
    );
  });

  it.each([
    'Un appar-\ntement vide',
    'Un appar\u00adtement vide',
    'Zelmi-\nrette a appelé',
    'Quor-\nvathel a appelé',
    'Quor -\nvath',
    'Quor-\n\nvath',
    '- Quor\n- vath',
    'taux=\n12',
    '\u200b',
    '👩\u200d💻 est venue',
  ])('leaves to the byte what is no name of the record: %j', (text) => {
    expect(redacted(text)).toBe(text);
  });

  it('is no word of rules someone wrote: they write what they wrote', () => {
    const text = 'Vu Quor\u00advath hier';
    expect(redactText(text, { known: KNOWN, digest })).toBe(text);
  });
});

describe('joinedRead', () => {
  it('reads nothing where no word is cut', () => {
    expect(joinedRead('Jean-Pierre\na dit 2 - 3\n- oui')).toBeUndefined();
  });

  it('reads a text without the cuts, and says where each stretch stood', () => {
    const read = joinedRead('ab\u00adcd ef-\ngh');
    expect(read?.text).toBe('abcd efgh');
    expect(read?.back([{ start: 5, end: 9, replacement: 'X' }])).toEqual([
      { start: 6, end: 12, replacement: 'X' },
    ]);
  });
});

describe('withWordsCut', () => {
  it('costs no more a name however many a text of half a million characters cuts', () => {
    const text = 'Quor\u00advath '.repeat(50_000);
    const read = joinedRead(text)!;
    const all = [...read.text.matchAll(/Quorvath/g)].map(({ index }) => ({
      start: index,
      end: index + 8,
      replacement: 'Ashfield',
    }));
    // The text as it is gave each half of them something of its own.
    const halves = [...text.matchAll(/Quor|vath/g)].map(({ index }) => ({
      start: index,
      end: index + 3,
      replacement: '-',
    }));
    const worked = cpuTimer();
    const written = withWordsCut(text, halves, read, all);
    expect(worked()).toBeLessThan(2_000);
    expect(changed(text, written)).toBe('Ashfield '.repeat(50_000));
  });
});

describe('isWithinAWord', () => {
  it.each([
    ['ab<wbr>cd', true],
    ['ab<wbr/>cd', true],
    ['ab <wbr>cd', false],
    ['ab&nbsp;<wbr>cd', false],
    ['z&eacute;<wbr>cd', true],
    ['ab<br>cd', false],
  ])('%s: %s', (text, expected) => {
    expect(isWithinAWord(text, text.indexOf('<'), text.indexOf('>') + 1)).toBe(expected);
  });
});
