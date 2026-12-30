import { describe, expect, it } from 'vitest';
import {
  isALabel,
  isAGermanWord,
  isAParticle,
  isAWordOfWork,
  isNoOnesName,
  isOfTheCalendar,
  readsAs,
} from './commonLastNames.js';

const each = (words: string): string[] => words.split(' ');

describe('readsAs', () => {
  it('tells the last names a sentence says as well, in each language', () => {
    for (const last of each(
      'rose petit paris young long klein costa rey price hill marchand blanc schwarz stein cruz ' +
        'rocha santos bravo winter page boulanger berger reis lima konig',
    )) {
      expect(readsAs(last), last).toBe('word');
    }
  });

  it('takes any other for a name, a first name among them', () => {
    for (const last of each(
      'lindqvist smith dupont lefevre muller schmidt garcia lopez ferreira oliveira silva martin ' +
        'thomas bernard durand weber fischer nowak tanaka nguyen kowalczyk rossi moreira',
    )) {
      expect(readsAs(last), last).toBe('name');
    }
  });

  it('keeps apart the small words, and the abbreviations of two letters', () => {
    for (const last of each('le do an so vu no la li lu su re id ip tv rh kg qa m')) {
      expect(readsAs(last), last).toBe('small');
    }
  });

  it('takes any other of two letters for a name', () => {
    for (const last of each('wu xu ng hu yu fu gu ye yi ba ly')) {
      expect(readsAs(last), last).toBe('name');
    }
  });
});

describe('what a last name field holds that is no name', () => {
  it('is a service, a contact made for a test, a particle', () => {
    expect(isNoOnesName(['service', 'client'])).toBe(true);
    expect(isNoOnesName(['test'])).toBe(true);
    expect(isNoOnesName(['test', 'lindqvist'])).toBe(false);
    expect(isNoOnesName(['le'])).toBe(false);
    expect(isAWordOfWork('contact')).toBe(true);
    expect(isAWordOfWork('lindqvist')).toBe(false);
    for (const word of each('de la van der dos')) expect(isAParticle(word), word).toBe(true);
    expect(isAParticle('tour')).toBe(false);
  });

  it('knows the words a text says of its subject right after someone, which none is called', () => {
    for (const word of each(
      'tel ref fax dossier facture relance urgent rechnung factura invoice',
    )) {
      expect(isALabel(word), word).toBe(true);
    }
    for (const word of each('dubois lutz martin port klein petit jour')) {
      expect(isALabel(word), word).toBe(false);
    }
  });

  it('knows the months and the nouns of German', () => {
    expect(isOfTheCalendar('may')).toBe(true);
    expect(isOfTheCalendar('petit')).toBe(false);
    expect(isAGermanWord('klein')).toBe(true);
    expect(isAGermanWord('petit')).toBe(false);
  });
});
