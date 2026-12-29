/**
 * Property-based tests for the names of a run in a text: whatever the people,
 * the text and how each name is written in it.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { RunNames } from './runNames.js';
import { redactText } from './textRedaction.js';

const digest = (): string => 'b'.repeat(64);

const FIRSTS = ['Marie', 'Paul', 'Rose', 'Anne', 'Jean-Pierre', 'Élodie', 'Sean', 'Zoë'];
const LASTS = ['Martin', 'Dupont', 'Paris', 'de La Tour', "O'Brien", 'Lefèvre', 'Rose', 'Groß'];

/** What stands around the names: words, signs and breaks no name is made of. */
const FILLER = ['called', 'the', '3', '-', 'account,', '(', ')', '\n\n', 'l’avis', 'of', '&amp;'];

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
