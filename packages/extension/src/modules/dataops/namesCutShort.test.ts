import { describe, expect, it } from 'vitest';

import { PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import {
  lengthsOf,
  NamesByTheirLetters,
  NamesByTheirStart,
  nameCutShort,
  withTheNameCut,
} from './namesCutShort.js';
import { RunNames } from './runNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

const digest = (): string => 'a'.repeat(64);
const PEOPLE = [
  ['Robert', 'Kesselring', 'Alex', 'Ashbury'],
  ['Zélie', 'de La Tour-Kerguelen', 'Blair', 'Birchwood'],
  ['Éloïse', 'Vasseur', 'Casey', 'Cranmore'],
  ['Mark', 'Stonehouse', 'Drew', 'Dunmere'],
  ['Pierre', 'Martineau', 'Emery', 'Eastlake'],
  ['Rose', 'Gardener', 'Flynn', 'Fairburn'],
  ['Владимир', 'Зуев', 'Gale', 'Garrick'],
  ['יעל', 'רוזנברג', 'Harper', 'Holloway'],
  ['美咲', '田中', 'Indigo', 'Ingram'],
] as const;
const idOf = (nth: number): string => `003${String(nth).padStart(12, '0')}AAA`;
const about = (nth?: number): Record<string, unknown> => ({
  Id: '500000000000001AAA',
  ContactId: nth === undefined ? '003000000000999AAA' : idOf(nth),
});

const names = new RunNames();
const held = new PeopleOfTheRun(true);
for (const [nth, [first, last, firstWritten, lastWritten]] of PEOPLE.entries()) {
  names.addPerson({ id: idOf(nth), first, last }, () => ({
    first: firstWritten,
    last: lastWritten,
  }));
  held.addPerson(idOf(nth), first, last);
}

/** What a text as long as its field becomes, or one its field had more room for. */
const read = (text: string, nth?: number, length = text.length): string => {
  const options = { names: names.around(about(nth)), digest, length, machines: true };
  const written = redactText(text, options);
  expect(redactShortText(text, options)).toBe(written);
  return written;
};
const left = (text: string, nth?: number, before?: string) =>
  held.cutShortIn(text, about(nth), (before ?? text).length, before);

describe('a name the end of its field cut', () => {
  it.each([
    ['Relance du devis de Robert Kess', 'Relance du devis de Alex Ashbur'],
    ['Appel de Mme Éloïse Vasseu', 'Appel de Mme Casey Cranmor'],
    ['Visite : Zélie de La Tour-Ker', 'Visite : Blair Birchwood'],
    ['Visite : Zélie de La Tour-', 'Visite : Blair Birchwood'],
    ['Dossier KESSELRING Rob', 'Dossier Ashbury Alex'],
    ['Dossier Kesselring, Rob', 'Dossier Ashbury, Alex'],
    ['Spoke with robert kesselr', 'Spoke with Alex Ashbury'],
    ['Spoke with Robert J. Kessel', 'Spoke with Alex Ashbury'],
    ['Письмо от Владимира Зуе', 'Письмо от Gale Garrick'],
    ['שיחה עם יעל רוזנב', 'שיחה עם Harper Ho'],
    ['Merci de rappeler M. Kesse', 'Merci de rappeler M. Ashbu'],
    ['Merci de rappeler Mme de La Tour-Ker', 'Merci de rappeler Mme Birchwood'],
  ])('is replaced at the end of a text as long as its field, and left nowhere: %s', (text, out) => {
    expect(read(text)).toBe(out);
    expect(left(text)).toBe('name');
    expect(left(text, undefined, text)).toBe('name');
    expect(left(out, undefined, text)).toBeUndefined();
    // One its field had room for says someone else.
    expect(left(text, undefined, `${text} et la suite`)).toBeUndefined();
  });

  it.each([
    ['Relance du devis de Robert K', 'Relance du devis de Alex Ash', 0],
    ['Relance du dossier Kesselri', 'Relance du dossier Ashbury', 0],
    ['Pierre Martin', 'Emery Eastlak', 4],
    ['Appel de Rose Garden', 'Appel de Flynn Fairb', 5],
    ['連絡先 田中美', '連絡先 Ing', 8],
  ])('is replaced on the records about its person: %s', (text, out, nth) => {
    expect(read(text, nth)).toBe(out);
    expect(left(text, nth)).toBe('name');
  });

  it.each([
    ['Relance du devis de Robert K', undefined],
    ['Appel de Pierre Martin', undefined],
    ['連絡先 田中美', undefined],
    ['Please find mark sto', undefined],
    ['Directions to the Rose Garden', undefined],
    ['Call back when robert ann', undefined],
    ['Demande urgente de Rob', 0],
  ])('is left to be read again where it may be another: %s', (text, nth) => {
    if (left(text, nth) === undefined) expect(text).toContain('robert ann');
    else expect(left(text, nth)).toBe('words');
    if (nth === undefined) expect(read(text)).toBe(text);
  });

  it.each([
    'Relance du devis de Robert Kess',
    'Appel de Mme Éloïse Vasseu',
    'Merci de rappeler M. Kesse',
  ])('is another word where its field had more room: %s', (text) => {
    expect(read(text, undefined, 255)).toBe(text);
    expect(held.cutShortIn(text, about(), 255)).toBeUndefined();
  });

  it.each([
    'Commande 4512 du site de Kessel',
    'Robert et Kess',
    'Livraison rue de la Tour',
    'Price of the stone',
    'Robert Lindqvist',
    'Mme Lindqvi',
    'Robert. Kess. Vasse',
    'Installation of the marketing sto',
  ])('leaves any other end of a text as it is: %s', (text) => {
    expect(read(text)).toBe(text);
    expect(left(text)).toBeUndefined();
  });

  it('is not read by a run of the recognized fields alone', () => {
    const text = 'Relance du devis de Robert Kess';
    const standard = new RunNames(undefined, false);
    standard.addPerson({ id: idOf(0), first: 'Robert', last: 'Kesselring' }, () => ({
      first: 'Alex',
      last: 'Ashbury',
    }));
    const options = { names: standard.around(about()), digest, length: text.length };
    expect(redactText(text, options)).toBe(text);
    const named = new PeopleOfTheRun(false);
    named.addPerson(idOf(0), 'Robert', 'Kesselring');
    expect(named.cutShortIn(text, about(), text.length)).toBeUndefined();
  });

  it('stays where the end of the text is replaced by something else', () => {
    const text = 'De Robert Kess';
    const cut = nameCutShort(text, text.length, names.around(about()));
    expect(cut).toMatchObject({ start: 3, end: 14, isSure: true });
    const other = [{ start: 10, end: 14, replacement: '[PHONE]' }];
    expect(withTheNameCut(text, other, names.around(about()), text.length)).toEqual(other);
    const first = [{ start: 3, end: 9, replacement: 'Alex' }];
    expect(withTheNameCut(text, first, names.around(about()), text.length)).toHaveLength(1);
  });
});

describe('NamesByTheirStart', () => {
  it('finds the other name of someone by its start, those put there since among them', () => {
    const people = new Map([['robert|kesselring', 1]]);
    const index = new NamesByTheirStart(people);
    expect(index.startingWith('first', 'robert', 'kess')).toEqual(['kesselring']);
    people.set('robert|kessler', 2).set('anna|kessler', 3);
    expect(index.startingWith('first', 'robert', 'kess')).toEqual(['kesselring', 'kessler']);
    expect(index.startingWith('last', 'kessler', 'an')).toEqual(['anna']);
    expect(index.startingWith('first', 'robert', 'kessler')).toEqual([]);
  });

  it('reads two hundred thousand people of one first name at once', () => {
    const people = new Map<string, number>();
    for (let at = 0; at < 200_000; at++) people.set(`marie|k${at}x`, at);
    const index = new NamesByTheirStart(people);
    expect(index.startingWith('first', 'marie', 'k19999')).toHaveLength(11);
  });
});

describe('NamesByTheirLetters', () => {
  it('finds a last name by four letters or more, those put there since among them', () => {
    const lasts = new Map([['kesselring', 1]]);
    const index = new NamesByTheirLetters(lasts);
    expect(index.startingWith('kess')).toEqual(['kesselring']);
    expect(index.startingWith('kes')).toEqual([]);
    lasts.set('kessler', 2);
    expect(index.startingWith('kessl')).toEqual(['kessler']);
  });
});

describe('lengthsOf', () => {
  it('gives the length of each field of a describe, or of its fields', () => {
    const fields = [{ name: 'Subject', length: 255 }, { name: 'Amount', length: 0 }, null, {}];
    expect([...lengthsOf({ fields })]).toEqual([['subject', 255]]);
    expect([...lengthsOf(fields)]).toEqual([['subject', 255]]);
    expect(lengthsOf(undefined).size).toBe(0);
  });
});
