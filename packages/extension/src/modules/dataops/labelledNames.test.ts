import { describe, expect, it } from 'vitest';
import { PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { namedApartIn } from './labelledNames.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

const PEOPLE = [
  ['003000000000001AAA', 'Robert', 'Kesselring', 'Alex', 'Ashbury'],
  ['003000000000002AAA', 'Rose', 'Garden', 'Blair', 'Birchwood'],
  ['003000000000003AAA', 'Paul', 'Martin', 'Casey', 'Cranmore'],
  ['003000000000004AAA', 'Élodie', 'de La Tour', 'Drew', 'Dunmere'],
] as const;

const names = new RunNames();
const held = new PeopleOfTheRun(true);
for (const [id, first, last, firstWritten, lastWritten] of PEOPLE) {
  names.addPerson({ id, first, last }, () => ({ first: firstWritten, last: lastWritten }));
  held.addPerson(id, first, last);
}

/** A text of a record that points at no one, as a run that anonymizes everything writes it, long or of one line. */
function read(text: string, record: Record<string, unknown> = {}): string {
  const around = names.around(record);
  const written = redactText(text, { names: around, digest, machines: true });
  expect(redactShortText(text, { names: around, digest })).toBe(written);
  return written;
}

/** The names a verification finds in a text of such a record, and those it gives to read again. */
const found = (text: string): string[] => [...held.foundIn(text)];
const doubts = (text: string): string[] => [...held.doubtsIn(text)];

describe('the first and the last name of someone each under its label', () => {
  it.each([
    [
      'First Name: Robert\nLast Name: Kesselring\nTopic: refund',
      'First Name: Alex\nLast Name: Ashbury\nTopic: refund',
    ],
    ['Nom : Kesselring\nPrénom : Robert', 'Nom : Ashbury\nPrénom : Alex'],
    ['Vorname: Robert, Nachname: Kesselring', 'Vorname: Alex, Nachname: Ashbury'],
    ['Nombre: Robert\nApellidos: Kesselring', 'Nombre: Alex\nApellidos: Ashbury'],
    ['Nome: Robert\nSobrenome: Kesselring', 'Nome: Alex\nSobrenome: Ashbury'],
    ['Nome: Robert\nCognome: Kesselring', 'Nome: Alex\nCognome: Ashbury'],
    ['名: Robert\n姓: Kesselring', '名: Alex\n姓: Ashbury'],
    [
      'Nom de famille : Kesselring\nPrénom(s) : Robert',
      'Nom de famille : Ashbury\nPrénom(s) : Alex',
    ],
    ['First: Robert Last: Kesselring', 'First: Alex Last: Ashbury'],
    ['First: Kesselring\nLast: Robert', 'First: Ashbury\nLast: Alex'],
    ['First name\nRobert\nLast name\nKesselring', 'First name\nAlex\nLast name\nAshbury'],
    [
      '{"firstName":"Robert","email":null,"lastName":"Kesselring"}',
      '{"firstName":"Alex","email":null,"lastName":"Ashbury"}',
    ],
    ['FirstName=Robert;LastName=Kesselring', 'FirstName=Alex;LastName=Ashbury'],
    [
      'First_Name__c = Robert, Last_Name__c = Kesselring',
      'First_Name__c = Alex, Last_Name__c = Ashbury',
    ],
    ['first=Robert&last=Kesselring', 'first=Alex&last=Ashbury'],
    [
      "WHERE FirstName = 'Robert' AND LastName = 'Kesselring'",
      "WHERE FirstName = 'Alex' AND LastName = 'Ashbury'",
    ],
    [
      'First name: Élodie\nMiddle name:\nLast name: de la Tour',
      'First name: Drew\nMiddle name:\nLast name: Dunmere',
    ],
    ['First: Rose\nLast: Garden', 'First: Blair\nLast: Birchwood'],
    [
      '[{"firstName":"Robert","lastName":"Kesselring"},{"firstName":"Paul","lastName":"Martin"}]',
      '[{"firstName":"Alex","lastName":"Ashbury"},{"firstName":"Casey","lastName":"Cranmore"}]',
    ],
  ])('is replaced, and found by a verification: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    [
      '<p>First name: <b>Robert</b> Last name: <b>Kesselring</b></p>',
      '<p>First name: <b>Alex</b> Last name: <b>Ashbury</b></p>',
    ],
    [
      '<FirstName>Robert</FirstName><LastName>Kesselring</LastName>',
      '<FirstName>Alex</FirstName><LastName>Ashbury</LastName>',
    ],
    [
      '<Contact FirstName="Robert" LastName="Kesselring"/>',
      '<Contact FirstName="Alex" LastName="Ashbury"/>',
    ],
    [
      '<a href="#" data-first="Robert" data-last="Kesselring">x</a>',
      '<a href="#" data-first="Alex" data-last="Ashbury">x</a>',
    ],
    [
      '<input name="first" value="Robert"><input name="last" value="Kesselring">',
      '<input name="first" value="Alex"><input name="last" value="Ashbury">',
    ],
    [
      '<tr><td>First name</td><td><b>Robert</b></td></tr><tr><td>Last name</td><td>Kesselring</td></tr>',
      '<tr><td>First name</td><td><b>Alex</b></td></tr><tr><td>Last name</td><td>Ashbury</td></tr>',
    ],
    [
      'Pr&eacute;nom : <b>Robert</b><br>Nom : <b>Kesselring</b>',
      'Pr&eacute;nom : <b>Alex</b><br>Nom : <b>Ashbury</b>',
    ],
  ])('is read over the tags of a page, and in them: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('names them again in the rest of the text', () => {
    expect(
      read('First name: Robert\nLast name: Kesselring\n\nRobert wants a refund, says Kesselring.'),
    ).toBe('First name: Alex\nLast name: Ashbury\n\nAlex wants a refund, says Ashbury.');
  });

  it.each([
    'Product: Rose; Category: Garden',
    'First name: Robert\nTopic: Kesselring',
    'First Robert came, then the last Kesselring van',
    'Robert called. Name: Kesselring. First time.',
    'First: Robert\nLast: Martin',
    `First name: Robert\n${'A line of the request.\n'.repeat(30)}Last name: Kesselring`,
  ])('leaves two words no label ties to one person: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it('leaves two words of a list to be read again, but in a text about that person', () => {
    const text = 'First: rose\nLast: garden';
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
    expect(doubts(text)).not.toEqual([]);
    expect(read(text, { ContactId: PEOPLE[1][0] })).toBe('First: Blair\nLast: Birchwood');
  });

  it('is read as it always was by the rules someone wrote', () => {
    const text = 'First Name: Robert\nLast Name: Kesselring';
    expect(redactText(text, { names: names.around({}), digest })).toBe(text);
  });
});

describe('the first and the last name of someone each in its cell', () => {
  it.each([
    ["to: ['Robert', 'Kesselring']", "to: ['Alex', 'Ashbury']"],
    ['12;Robert;Kesselring;Lyon', '12;Alex;Ashbury;Lyon'],
    ['12,Kesselring,Robert,Lyon', '12,Ashbury,Alex,Lyon'],
    ['| Robert | Kesselring | Lyon |', '| Alex | Ashbury | Lyon |'],
    ['Seen **Robert** **Kesselring** today', 'Seen **Alex** **Ashbury** today'],
    ['prenom,nom\nPaul,Martin', 'prenom,nom\nCasey,Cranmore'],
    ['first,last\nPaul,Martin', 'first,last\nCasey,Cranmore'],
    [
      '<tr><th>First name</th><th>Last name</th></tr><tr><td>Robert</td><td>Kesselring</td></tr>',
      '<tr><th>First name</th><th>Last name</th></tr><tr><td>Alex</td><td>Ashbury</td></tr>',
    ],
  ])('is replaced, and found by a verification: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each(['Guests: Paul;Martin;Lise', 'Tags: Rose;Garden;Terrace', '"rose","garden","terrace"'])(
    'is left to be read again where the two may be two people or two things: %s',
    (text) => {
      expect(read(text)).toBe(text);
      expect(found(text)).toEqual([]);
      expect(doubts(text)).not.toEqual([]);
    },
  );

  it.each([
    'Guests: Robert, Kesselring',
    'Robert - Kesselring street',
    '12;Robert;Lyon;Kesselring',
    '<table><tr><td>Robert</td><td>Kesselring</td><td>Lyon</td></tr></table>',
  ])('is not read where nothing says the two are one person: %s', (text) => {
    expect(read(text)).toBe(text);
  });
});

it('takes no half of a full name beside a cell for the other half of another', () => {
  expect(read('Garden; Rose Garden; Lyon')).toBe('Garden; Blair Birchwood; Lyon');
});

describe('namedApartIn', () => {
  it('asks for whom a text says a bounded number of times, however many its labels', () => {
    const words: string[] = [];
    const [starts, ends]: [number[], number[]] = [[], []];
    let plain = '';
    for (let at = 0; at < 4_000; at++) {
      for (const [word, after] of [
        ['firstname', ': '],
        ['robert', '\n'],
        ['lastname', ': '],
        ['martin', '\n'],
      ] as const) {
        words.push(word);
        starts.push(plain.length);
        plain += word;
        ends.push(plain.length);
        plain += after;
      }
    }
    let asked = 0;
    const found = namedApartIn(
      { words, plain, starts, ends },
      {
        firstsAt: (at) => (words[at] === 'robert' ? [{ name: 'robert', end: at + 1 }] : []),
        lastsAt: (at) => (words[at] === 'martin' ? [{ name: 'martin', end: at + 1 }] : []),
        whose: () => {
          asked++;
          return undefined;
        },
        isAbout: () => false,
      },
    );
    expect(found).toEqual([]);
    expect(asked).toBeLessThanOrEqual(6 * 4_000);
  });
});
