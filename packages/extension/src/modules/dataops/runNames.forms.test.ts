/**
 * The forms a text writes the name of someone of the run in, each played as
 * the run replaces it, in a long text and in one of a line, and as a
 * verification looks for it: what the one replaces, the other finds, and what
 * is left to a sentence neither touches.
 */
import { describe, expect, it } from 'vitest';
import { PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);

/** The people of a run, `Alex Ashbury` and those after written for them in their order. */
const WRITTEN = [
  ['Alex', 'Ashbury'],
  ['Blair', 'Birchwood'],
  ['Casey', 'Cranmore'],
  ['Drew', 'Dunmere'],
  ['Emery', 'Eastlake'],
  ['Flynn', 'Fairburn'],
  ['Gale', 'Garrick'],
  ['Harper', 'Holloway'],
] as const;

type Person = readonly [first: string | null, last: string, middle?: string];
const idOf = (nth: number): string => `003${String(nth).padStart(12, '0')}AAA`;

/** Whom a text is about: the nth person of the run, or a contact who is none of them. */
const about = (nth?: number): Record<string, unknown> => ({
  Id: '500000000000001AAA',
  ContactId: nth === undefined ? '003000000000999AAA' : idOf(nth),
});

function running(people: readonly Person[]) {
  const names = new RunNames();
  const held = new PeopleOfTheRun(true);
  for (const [nth, [first, last, middle]] of people.entries()) {
    const [firstWritten, lastWritten] = WRITTEN[nth]!;
    names.addPerson({ id: idOf(nth), first, last, middle }, () => ({
      first: first === null ? null : firstWritten,
      last: lastWritten,
    }));
    held.addPerson(idOf(nth), first, last);
  }
  return {
    /** What a text becomes, in a run that anonymizes everything. */
    read: (text: string, nth?: number): string => {
      const options = { names: names.around(about(nth)), digest, machines: true };
      const written = redactText(text, options);
      expect(redactShortText(text, options)).toBe(written);
      return written;
    },
    /** The names a verification finds in a text, and those it gives to read again. */
    found: (text: string, nth?: number): string[] => [...held.foundIn(text, about(nth))],
    doubts: (text: string, nth?: number): string[] => [...held.doubtsIn(text, about(nth))],
  };
}

describe('a whole name typed as a last name, the first name empty', () => {
  const { read, found } = running([
    [null, 'Edgar Quillon'],
    [null, 'Zelmira Quorvath'],
    [null, 'Le Goff'],
    [null, 'Service Client'],
    [null, 'Acme Industries'],
    [null, 'Rose Garden'],
  ]);

  it.each([
    ['Appel de Edgar Quillon ce matin.', 'Appel de Ashbury ce matin.'],
    ['RE: Edgar Quillon', 'RE: Ashbury'],
    ['Quillon Edgar', 'Ashbury'],
    ['seen with zelmira quorvath', 'seen with Birchwood'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is replaced in the texts about them by either of its words, as it was', () => {
    expect(read('Edgar called, then Mr Quillon.', 0)).toBe('Ashbury called, then Mr Ashbury.');
  });

  it.each([
    'Edgar called, and so did Quillon.',
    'Le Goff a rappelé',
    'The Service Client is closed',
    'Order for Acme Industries',
    'Meet at the Rose Garden at noon',
  ])('leaves what is a last name, a service, a company or a place: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(found(text)).toEqual([]);
  });
});

describe('a first name beside a last name shorter or longer than the one held', () => {
  const { read, found, doubts } = running([
    ['Lucía', 'Ferrándiz Oquendo'],
    ['Otis', 'Brannock Jr.'],
    ['Paula', 'Wexforde (left company)'],
    ['Lionel', 'Trevanion - DO NOT CALL'],
    ['Hélène', 'Marchadier née Poulain'],
    ['Johannes', 'van der Hoeven'],
    ['Zélie', 'de La Tour-Kervran'],
    ['Robert', 'Kesselring'],
  ]);

  it.each([
    ['Llamada de Lucía Ferrándiz esta mañana.', 'Llamada de Alex Ashbury esta mañana.'],
    ['OQUENDO Lucía', 'Ashbury Alex'],
    ['Otis Brannock called.', 'Blair Birchwood called.'],
    ['Paula Wexforde called.', 'Casey Cranmore called.'],
    ['Lionel Trevanion called', 'Drew Dunmere called'],
    ['Hélène Marchadier, puis Hélène Poulain', 'Emery Eastlake, puis Emery Eastlake'],
    ['RE: Johannes Hoeven', 'RE: Flynn Fairburn'],
    ['Johannes vd Hoeven called', 'Flynn Fairburn called'],
    ['Johannes v.d. Hoeven called', 'Flynn Fairburn called'],
    ['zélie kervran a rappelé', 'Gale Garrick a rappelé'],
    ['Vu Zélie La Tour', 'Vu Gale Garrick'],
    ['Robert Kesselring-Hahn called', 'Harper Holloway called'],
    ['First name: Lucía\nLast name: Ferrándiz', 'First name: Alex\nLast name: Ashbury'],
    ['https://people.example/in/johannes-hoeven', 'https://people.example/in/Flynn-Fairburn'],
  ])('is replaced in the text of another record, and found there: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
    expect(found(text)).not.toEqual([]);
    expect(found(expected)).toEqual([]);
  });

  it('is left to be read again where its words are those of a sentence', () => {
    expect(read('demander à zélie tour et détour')).toBe('demander à zélie tour et détour');
    expect(doubts('demander à zélie tour et détour')).not.toEqual([]);
  });

  it.each([
    'Paula left company in May',
    'Ferrándiz called, Hoeven too',
    'Order for Lucía, Oquendo street',
    'Robert Kesselmann called',
    'Mrs Poulain called',
  ])('leaves the last name alone, and any other: %s', (text) => {
    expect(read(text)).toBe(text.replace('Mrs Poulain', 'Mrs Eastlake'));
  });

  it('takes whom the text is about, of two people who may be written alike', () => {
    const two = running([
      ['Lucía', 'Ferrándiz Oquendo'],
      ['Lucía', 'Ferrándiz Marín'],
    ]);
    expect(two.read('Lucía Ferrándiz called', 1)).toBe('Blair Birchwood called');
    expect(two.read('Lucía Ferrándiz called')).toBe('Alex Ashbury called');
  });

  it('is read as it always was by the rules someone wrote', () => {
    const names = new RunNames();
    names.addPerson({ id: idOf(0), first: 'Lucía', last: 'Ferrándiz Oquendo' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    const text = 'Lucía Ferrándiz called';
    expect(redactText(text, { names: names.around({}), digest })).toBe(text);
  });
});
