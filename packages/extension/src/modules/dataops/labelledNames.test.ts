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

  // "Name" alone is someone's first one where another label says the last one.
  it.each([
    ['{"name":"Robert","surname":"Kesselring"}', '{"name":"Alex","surname":"Ashbury"}'],
    ['{"name":"Robert","lastName":"Kesselring"}', '{"name":"Alex","lastName":"Ashbury"}'],
    ['name=Robert&surname=Kesselring', 'name=Alex&surname=Ashbury'],
    ['Name: Robert\nSurname: Kesselring', 'Name: Alex\nSurname: Ashbury'],
    [
      'Name: Robert\nLast name: Kesselring\nPhone: none',
      'Name: Alex\nLast name: Ashbury\nPhone: none',
    ],
    ['Surname: Kesselring\nName: Robert', 'Surname: Ashbury\nName: Alex'],
    ['Nom : Robert\nNom de famille : Kesselring', 'Nom : Alex\nNom de famille : Ashbury'],
    ['Nome: Kesselring\nPrimeiro nome: Robert', 'Nome: Ashbury\nPrimeiro nome: Alex'],
    ['Naam: Robert\nAchternaam: Kesselring', 'Naam: Alex\nAchternaam: Ashbury'],
    ['Navn: Robert\nEfternavn: Kesselring', 'Navn: Alex\nEfternavn: Ashbury'],
    ['Adı: Robert\nSoyadı: Kesselring', 'Adı: Alex\nSoyadı: Ashbury'],
    ['Prenume: Robert\nNume: Kesselring', 'Prenume: Alex\nNume: Ashbury'],
    ['Name: Rose\nSurname: Garden', 'Name: Blair\nSurname: Birchwood'],
    [
      '<table><tr><th>Name</th><th>Surname</th></tr><tr><td>Robert</td><td>Kesselring</td></tr></table>',
      '<table><tr><th>Name</th><th>Surname</th></tr><tr><td>Alex</td><td>Ashbury</td></tr></table>',
    ],
    [
      '<tr><td>Name</td><td>Robert</td></tr><tr><td>Surname</td><td>Kesselring</td></tr>',
      '<tr><td>Name</td><td>Alex</td></tr><tr><td>Surname</td><td>Ashbury</td></tr>',
    ],
  ])('is read under a name and a last name: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  // What the form wants, or whose name it is, stands between a label and its sign.
  it.each([
    [
      'First Name (required): Robert\nLast Name (required): Kesselring',
      'First Name (required): Alex\nLast Name (required): Ashbury',
    ],
    [
      'First Name [text]: Robert\nLast Name [text]: Kesselring',
      'First Name [text]: Alex\nLast Name [text]: Ashbury',
    ],
    [
      'First Name (as on the passport) Robert\nLast Name (as on the passport) Kesselring',
      'First Name (as on the passport) Alex\nLast Name (as on the passport) Ashbury',
    ],
    [
      'First (required): Robert\nLast (required): Kesselring',
      'First (required): Alex\nLast (required): Ashbury',
    ],
    [
      'Prénom du client : Robert\nNom du client : Kesselring',
      'Prénom du client : Alex\nNom du client : Ashbury',
    ],
    [
      "Prénom de l'enfant : Robert\nNom de l'enfant : Kesselring",
      "Prénom de l'enfant : Alex\nNom de l'enfant : Ashbury",
    ],
    [
      'Prénom de l’enfant\nRobert\nNom de l’enfant\nKesselring',
      'Prénom de l’enfant\nAlex\nNom de l’enfant\nAshbury',
    ],
    ["Nom d'usage : Kesselring\nPrénoms : Robert", "Nom d'usage : Ashbury\nPrénoms : Alex"],
    ['Nome próprio: Robert\nApelido: Kesselring', 'Nome próprio: Alex\nApelido: Ashbury'],
    [
      'First name of the applicant: Robert\nLast name of the applicant: Kesselring',
      'First name of the applicant: Alex\nLast name of the applicant: Ashbury',
    ],
    [
      'Name des Kunden: Kesselring\nVorname des Kunden: Robert',
      'Name des Kunden: Ashbury\nVorname des Kunden: Alex',
    ],
    [
      'Imię klienta: Robert\nNazwisko klienta: Kesselring',
      'Imię klienta: Alex\nNazwisko klienta: Ashbury',
    ],
    [
      'Prénom du client (obligatoire) : Robert\nNom du client (obligatoire) : Kesselring',
      'Prénom du client (obligatoire) : Alex\nNom du client (obligatoire) : Ashbury',
    ],
    ['Last name de la Tour\nFirst name Élodie', 'Last name Dunmere\nFirst name Drew'],
    [
      '<p>First name (required): <b>Robert</b><br>Last name (required): <b>Kesselring</b></p>',
      '<p>First name (required): <b>Alex</b><br>Last name (required): <b>Ashbury</b></p>',
    ],
  ])('is read past what a label says besides: %s', (text, expected) => {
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
    'First step of the plan: Rose\nLast step of the plan: Garden',
    'Name: Paul\nName: Martin',
    'Name of the product: Rose\nCategory: Garden',
    'Name: Robert\nSurname: Martin',
    'First name of all those who were at the meeting that day: Robert\nLast name of all those who were there with them: Kesselring',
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

  it.each([
    'Client: Robert\nOwner: Kesselring',
    'Keresztnév: Robert\nVezetéknév: Kesselring',
    '{"a":"Robert","b":12,"c":"Kesselring"}',
    'First name: Robert\nTopic: Kesselring',
    '<p>Client: <b>Robert</b><br>Owner: <b>Kesselring</b></p>',
  ])('is left to be read again under any two labels: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
    expect(doubts(text)).not.toEqual([]);
  });

  it.each([
    'Client: Paul\nCity: Martin',
    'Colour: Rose\nPlace: Garden',
    'Client: Robert\nOwner: Martin',
    'Robert said: the Kesselring van',
  ])('but where the two say something else as often: %s', (text) => {
    expect(doubts(text)).toEqual([]);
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

  // The cell of a row that stands under each heading, whatever stands between the two.
  it.each([
    [
      'First name,Middle name,Last name\nRobert,,Kesselring',
      'First name,Middle name,Last name\nAlex,,Ashbury',
    ],
    [
      'LastName,Phone,FirstName\nKesselring,none,Robert',
      'LastName,Phone,FirstName\nAshbury,none,Alex',
    ],
    [
      'Id;Prénom;Ville;Nom\r\n1;Robert;Lyon;Kesselring\r\n2;Paul;Nice;Martin',
      'Id;Prénom;Ville;Nom\r\n1;Alex;Lyon;Ashbury\r\n2;Casey;Nice;Cranmore',
    ],
    [
      '| First name | City | Last name |\n|---|---|---|\n| Robert | Lyon | Kesselring |',
      '| First name | City | Last name |\n|---|---|---|\n| Alex | Lyon | Ashbury |',
    ],
    [
      '"First name","City","Last name"\n"Robert","Lyon, France","Kesselring"',
      '"First name","City","Last name"\n"Alex","Lyon, France","Ashbury"',
    ],
    [
      'First name\tCity\tLast name\nRobert\tLyon\tKesselring',
      'First name\tCity\tLast name\nAlex\tLyon\tAshbury',
    ],
    ['Name;City;Surname\nRobert;Lyon;Kesselring', 'Name;City;Surname\nAlex;Lyon;Ashbury'],
    [
      'Company name;Prénom du client;Ville;Nom du client\nAcme;Robert;Lyon;Kesselring',
      'Company name;Prénom du client;Ville;Nom du client\nAcme;Alex;Lyon;Ashbury',
    ],
    [
      'First name;City;Last name\n1;2;3;4\n\nÉlodie;Lyon;de la Tour',
      'First name;City;Last name\n1;2;3;4\n\nDrew;Lyon;Dunmere',
    ],
    ['First;City;Last\nRose;Lyon;Garden', 'First;City;Last\nBlair;Lyon;Birchwood'],
    [
      '<table><tr><th>First name</th><th>City</th><th>Last name</th></tr><tr><td>Robert</td><td>Lyon</td><td>Kesselring</td></tr></table>',
      '<table><tr><th>First name</th><th>City</th><th>Last name</th></tr><tr><td>Alex</td><td>Lyon</td><td>Ashbury</td></tr></table>',
    ],
    [
      '<table>\n<tr>\n<td>Nom</td>\n<td>Ville</td>\n<td>Prénom</td>\n</tr>\n<tr>\n<td><b>Kesselring</b></td>\n<td></td>\n<td class="name">Robert</td>\n</tr>\n</table>',
      '<table>\n<tr>\n<td>Nom</td>\n<td>Ville</td>\n<td>Prénom</td>\n</tr>\n<tr>\n<td><b>Ashbury</b></td>\n<td></td>\n<td class="name">Alex</td>\n</tr>\n</table>',
    ],
    [
      '<p>First name;City;Last name<br>Robert;Lyon;Kesselring</p>',
      '<p>First name;City;Last name<br>Alex;Lyon;Ashbury</p>',
    ],
  ])('is read under the heading of its column: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it.each([
    'First name;City;Last name\nRobert;Lyon;Martin',
    'First name;City;Last name\nRobert;Lyon;Hahn;Kesselring',
    'Product;City;Category\nRose;Lyon;Garden',
    'First;City;Last\nrose;Lyon;garden',
  ])('leaves what stands under no such heading: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });

  it.each([
    'Robert;Lyon;Kesselring',
    '12;Robert;Lyon;Kesselring',
    '| Kesselring | Lyon | 12 | Robert |',
    'First name;City;Last name\nRobert;Lyon;Hahn;Kesselring',
    "INSERT INTO c (first_name, city, last_name) VALUES ('Robert','Lyon','Kesselring')",
    "('Robert', 'Lyon', 'Kesselring')",
    'First;City;Last\nrose;Lyon;garden',
    '<table><tr><td>Robert</td><td>Lyon</td><td>Kesselring</td></tr></table>',
  ])('is left to be read again in one row that no heading says: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
    expect(doubts(text)).not.toEqual([]);
  });

  it.each([
    'Guests: Paul;Lise;Martin',
    'Tags: Rose;Terrace;Garden',
    'Robert came, then, said Paul, Kesselring left',
    'Robert;Lyon\n12;Kesselring',
  ])('but where the two say something else, or stand in two rows: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(doubts(text)).toEqual([]);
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
