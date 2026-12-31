import { describe, expect, it } from 'vitest';
import {
  isTitleAfter,
  mayBeATitle,
  mayBeATitleAfter,
  titleBefore,
  titleIn,
} from './titlesOfPeople.js';

const says = (before: string, name = 'Kesselring', after = ''): string | undefined =>
  titleBefore(before, name, after);

describe('titleBefore', () => {
  it.each([
    'Capt. ',
    'seen with Sgt ',
    'Dr. med. ',
    'Prof. Dr. med. dent. ',
    'dr hab. ',
    'Dipl.-Ing. ',
    'la sig.ra ',
    'г-н ',
    'Уважаемый господин ',
    'κ. ',
    'Αγαπητέ κύριε ',
    'Sayın ',
    'JUDr. ',
    'السيدة ',
    'גב׳ ',
    'ד"ר ',
    'מר ',
    'Capt. J. ',
    'Hello.Capt. ',
    'Dr h.c. ',
    'Herrn RA ',
    'Mr Justice ',
    'Madame la Présidente ',
  ])('is sure after one that says nothing else: %s', (before) => {
    expect(says(before)).toBe('sure');
  });

  it.each([
    'le capitaine ',
    'Captain ',
    'Lt. ',
    'Rechtsanwalt ',
    'l’abbé ',
    'el coronel ',
    'Lt Col ',
    'Sgt. Maj. ',
  ])('wants a capital after a rank: %s', (before) => {
    expect(says(before)).toBe('written');
  });

  it.each(['General ', 'the coach ', 'Col. ', 'Lic. ', 'p. ', "l'avocat ", 'Mgr '])(
    'wants a name that is no word after one that is a word: %s',
    (before) => {
      expect(says(before)).toBe('weak');
    },
  );

  it('is none after the Arabic for "passed", which the Hebrew for Mr looks like', () => {
    expect(says('مر ', 'الخطيب')).toBeUndefined();
  });

  it('tells the Mr of Poland and of the Czechs from a pan, by the text or the name', () => {
    expect(says('Rozmowa: Pan ', 'Kowalski')).toBe('written');
    expect(says('dzwonił pan ')).toBe('written');
    expect(says('paní ', 'Nováková')).toBe('written');
    expect(says('non-stick pan ')).toBe('unsure');
    expect(says('Pan ', 'Kesselring', ' 28 cm')).toBeUndefined();
  });

  it('leaves in doubt what a town or a bay is said by as often', () => {
    expect(says('г. ', 'Кузнецов')).toBe('unsure');
    expect(says('Bay ', 'Yıldırım')).toBe('unsure');
  });

  it.each([
    ['', 'Kesselring'],
    ['the column ', 'Kesselring'],
    ['col ', 'Kesselring'],
    ['see 12 p. ', 'Kesselring'],
    ['К. ', 'Зуев'],
    ['P. ', 'Kesselring'],
    ['avenue du Général ', 'Leclerc'],
    ['Place du Colonel ', 'Fabien'],
    ['rue de l’Abbé ', 'Grégoire'],
    ['ul. Kapitana ', 'Nowak'],
    ['Captain ', 'Morgan'],
    ['Veuve ', 'Clicquot'],
    ['Capt.\n', 'Kesselring'],
  ])('is none after anything else, a street and a brand among it: %s%s', (before, name) => {
    expect(says(before, name)).toBeUndefined();
  });
});

describe('the titles by themselves', () => {
  it('are told for those that say someone', () => {
    expect(titleIn('Capt.')).toBe('sure');
    expect(titleIn('Rechtsanwalt')).toBe('written');
    expect(titleIn('General')).toBeUndefined();
    expect(titleIn('Robert')).toBeUndefined();
  });

  it('are asked for after a word that may end one alone', () => {
    for (const word of ['capt', 'med', 'н', 'pania', 'г', 'ing']) {
      expect(mayBeATitle(word)).toBe(true);
    }
    expect(mayBeATitle('column')).toBe(false);
    expect(mayBeATitle('стол')).toBe(false);
  });

  it('call after a name in Turkish', () => {
    expect(isTitleAfter(' Bey aradı')).toBe(true);
    expect(isTitleAfter(" Hanım'a yazıldı")).toBe(true);
    expect(isTitleAfter(' Beyond')).toBe(false);
    expect(isTitleAfter(' bey')).toBe(false);
    expect(mayBeATitleAfter('hanim')).toBe(true);
    expect(mayBeATitleAfter('beyond')).toBe(false);
  });
});
