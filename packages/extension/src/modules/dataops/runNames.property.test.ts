/**
 * Property-based tests for the names of a run in a text: whatever the people,
 * the text and how each name is written in it.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

const digest = (): string => 'b'.repeat(64);

const FIRSTS = ['Marie', 'Paul', 'Rose', 'Anne', 'Jean-Pierre', 'Élodie', 'Sean', 'Zoë'];
const LASTS = ['Martin', 'Dupont', 'Paris', 'de La Tour', "O'Brien", 'Lefèvre', 'Rose', 'Groß'];

/** What stands around the names: words, signs and breaks no name is made of. */
const FILLER = ['called', 'the', '3', '-', 'account,', '(', ')', '\n\n', 'l’avis', 'of', '&amp;'];

/** First names that are words of a sentence in English, French, German, Spanish and Portuguese. */
const WORDS_TOO = (
  'Will May Mark Grant Bill Rob Sue Drew Chase Hope Rose Grace Summer Frank Dean Art Max ' +
  'Pierre Marine Victoire France Claire Aimé Désiré Prudence Juste Ange Fleur ' +
  'Ernst Rein Wolf Kai Heide Falk Christian Luz Paz Sol Mercedes Dolores Pilar Consuelo Justo ' +
  'Clara Vitória Graça Linda Glória Branca Céu Esperança'
).split(' ');

/** Last names no sentence says after one of them: simple, compound, accented, with their particles. */
const FAMILY = [
  ...['Müller', 'Lefèvre', 'Nowak', 'Dupont', 'Young-Durand', 'Saint-Exupéry', "O'Brien"],
  ...['de la Tour', 'van Dyke', 'de Vries', 'von der Heide', 'dos Santos', 'El Amrani'],
  ...['García Márquez', 'da Conceição', 'bin Rashid', 'du Pré', 'Le Goff', 'den Hartog'],
];

/** How a text typed by anyone writes them. */
const HANDS: ReadonlyArray<(person: Person) => string> = [
  ({ first, last }) => `${first} ${last}`,
  ({ first, last }) => `${first} ${last}`.toLowerCase(),
  ({ first, last }) => `${first} ${last}`.toUpperCase(),
  ({ first, last }) => `${first} ${last.toLowerCase()}`,
  ({ first, last }) => `${first.toLowerCase()} ${last}`,
  ({ first, last }) => `${last} ${first}`,
  ({ first, last }) => `${last} ${first}`.toLowerCase(),
  ({ first, last }) => `${last} ${first}`.toUpperCase(),
  ({ first, last }) => `${last}, ${first}`,
  ({ first, last }) => `${last}, ${first}`.toLowerCase(),
  ({ first, last }) => `${first} ${last}`.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''),
];

/** What a text goes on to say of someone it has named, and nothing of the word a name is. */
const OF_THEM: readonly string[] = [
  ...['Close the * file.', 'parcel of *', '* prefers mail', '* is late', 'waiting on *'],
  ...['colis de *', '* préfère le mail', 'chez *', 'puis * passera', "file for *'s order"],
  ...['llamar a *', '* prefiere el correo', 'Rückruf von *', 'colis pour *, merci'],
];

/** What a text says around someone, in the same languages. */
const AROUND_THEM: ReadonlyArray<readonly [string, string]> = [
  ['', ''],
  ['Vu avec ', ' au comptoir.'],
  ['puis avec ', ' au téléphone'],
  ['Meeting with ', ' tomorrow'],
  ['The order of ', ', by phone'],
  ['Rückruf von ', ' am Montag'],
  ['Reunión con ', ' el lunes'],
  ['Reunião com ', ' na segunda'],
];

interface Person {
  first: string;
  last: string;
}

const peopleArb = fc.uniqueArray(
  fc.record<Person>({ first: fc.constantFrom(...FIRSTS), last: fc.constantFrom(...LASTS) }),
  { selector: ({ first, last }) => `${first} ${last}`, minLength: 1, maxLength: 20 },
);

/** How a text writes a person's name. */
const WRITINGS: ReadonlyArray<(person: Person) => string> = [
  ({ first, last }) => `${first} ${last}`,
  ({ first, last }) => `${last} ${first}`,
  ({ first, last }) => `${last}, ${first}`,
  ({ first, last }) => `${last.toUpperCase()} ${first}`,
  ({ first, last }) => `${first} ${last}`.toLowerCase(),
  ({ first, last }) => `${first} ${last}`.normalize('NFD').replace(/\p{M}/gu, ''),
  ({ first, last }) => `${first} J. ${last}`,
];

/** The names of a run whose people are written "N0 M0", "N1 M1"… */
function namesOf(people: readonly Person[]): RunNames {
  const names = new RunNames();
  people.forEach(({ first, last }, index) =>
    names.addPerson({ id: `003${String(index).padStart(12, '0')}`, first, last }, () => ({
      first: `N${index}`,
      last: `M${index}`,
    })),
  );
  return names;
}

const redact = (names: RunNames, text: string): string =>
  redactText(text, { names: names.around({}), digest });

describe('RunNames, property-based', () => {
  it('replaces each name of the run however it is written, and nothing beside it', async () => {
    await fc.assert(
      fc.property(
        peopleArb,
        fc.array(
          fc.record({
            who: fc.nat(),
            writing: fc.constantFrom(...WRITINGS),
            after: fc.constantFrom(...FILLER),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        (people, parts) => {
          const text = parts
            .map(({ who, writing, after }) => `${writing(people[who % people.length])} ${after}`)
            .join(' ');
          const written = redact(namesOf(people), text);
          // What is left of the text, the names the run wrote taken out, is what stood around them.
          expect(written.replace(/[NM]\d+,? [NM]\d+/g, '')).toBe(
            parts.map(({ after }) => ` ${after}`).join(' '),
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  it('finds a first name that is a word as well before any last name, in every hand, whoever the text is about', async () => {
    await fc.assert(
      fc.property(
        fc.record<Person>({
          first: fc.constantFrom(...WORDS_TOO),
          last: fc.constantFrom(...FAMILY),
        }),
        fc.constantFrom(...HANDS),
        fc.constantFrom(...AROUND_THEM),
        fc.boolean(),
        (person, hand, [before, after], about) => {
          const names = namesOf([person]).around(about ? { WhoId: '003000000000000' } : {});
          const text = `${before}${hand(person)}${after}`;
          for (const redacted of [redactText, redactShortText]) {
            const written = redacted(text, { names, digest });
            expect(written.replace(/N0 M0|M0,? N0/, '*'), text).toBe(`${before}*${after}`);
          }
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it('leaves nothing unsaid of a first name a text about its person names again, word or not', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...WORDS_TOO, ...FIRSTS, 'Sam', 'Clément', 'Marcel', 'June', 'Paris'),
        fc.constantFrom(...OF_THEM),
        fc.boolean(),
        (first, frame, isCapital) => {
          const names = namesOf([{ first, last: 'Nowak' }]);
          const record = { WhoId: '003000000000000' };
          const again = isCapital ? first : first.toLowerCase();
          const text = `${first} Nowak called. ${frame.replace('*', again)}`;
          const written = redactText(text, { names: names.around(record), digest });
          const [left] = names.doubtsIn(written, record);
          const said = left ? written.slice(left.start, left.end) : 'N0';
          expect(written, text).toBe(`N0 M0 called. ${frame.replace('*', said)}`);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it('leaves a text that holds no full name of the run as it is', async () => {
    await fc.assert(
      fc.property(
        peopleArb,
        fc.array(fc.tuple(fc.constantFrom(...FIRSTS, ...LASTS), fc.constantFrom(...FILLER)), {
          maxLength: 12,
        }),
        (people, parts) => {
          // A word first: a text that is a person's two names and a sign is that person.
          const text = `of ${parts.map(([name, after]) => `${name} ${after} `).join('')}`;
          expect(redact(namesOf(people), text)).toBe(text);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('finds the names in the text given, in order and apart, whatever the text', async () => {
    await fc.assert(
      fc.property(
        peopleArb,
        fc.string({
          unit: fc.constantFrom(..."MarieDupont RoseMartin,.-'&#39;é\n"),
          maxLength: 80,
        }),
        (people, text) => {
          let past = 0;
          for (const { start, end } of namesOf(people).foundIn(text)) {
            expect(start).toBeGreaterThanOrEqual(past);
            expect(end).toBeGreaterThan(start);
            expect(end).toBeLessThanOrEqual(text.length);
            past = end;
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
