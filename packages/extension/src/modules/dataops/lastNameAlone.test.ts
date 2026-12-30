import { describe, expect, it } from 'vitest';
import {
  lastNameReadsAs,
  opensASentence,
  saysAfterACivility,
  saysInTheirText,
  saysTheirWord,
  type LastNameThere,
} from './lastNameAlone.js';

/** Where a last name stands in a text, first found. */
const there = (text: string, last: string, ahead?: string): LastNameThere => {
  const start = text.indexOf(last);
  const words = last.toLowerCase().split(/[\s-]+/);
  return { text, start, end: start + last.length, words, ...(ahead ? { ahead } : {}) };
};

describe('lastNameReadsAs', () => {
  it('is a word where each of its words is one', () => {
    expect(lastNameReadsAs(['de', 'la', 'tour'])).toBe('word');
    expect(lastNameReadsAs(['de', 'la', 'fontenelle'])).toBe('name');
    expect(lastNameReadsAs(['le'])).toBe('small');
  });
});

describe('opensASentence', () => {
  it('tells the start of a sentence from the dot of a word shortened', () => {
    for (const before of ['', 'Merci. ', 'ok\n', '- ', 'Objet : ', 'ok ! «', 'SAV - ', 'ok • ']) {
      expect(opensASentence(before), before).toBe(true);
    }
    for (const before of ['avec ', 'tél. ', 'M. ', 'réf. ', 'ok, ', 'Jean-', '(vu ']) {
      expect(opensASentence(before), before).toBe(false);
    }
  });
});

describe('saysInTheirText', () => {
  it.each([
    ['lindqvist a rappelé', 'lindqvist', 'person'],
    ['Petit a rappelé', 'Petit', 'person'],
    ['Contact : Petit', 'Petit', 'person'],
    ['vu Petit hier', 'Petit', 'person'],
    ['Relance - Petit - 12/03', 'Petit', 'person'],
    ["Young's order", 'Young', 'person'],
    ['Petit colis perdu', 'Petit', 'either'],
    ['Price confirmed', 'Price', 'either'],
    ['Rappeler petit colis', 'petit', 'either'],
    ['Un petit colis', 'petit', 'word'],
    ['Page 3', 'Page', 'word'],
    ['Rappeler Petit 06 12 34 56 78', 'Petit', 'person'],
    ['Long +44 20 7946 0958', 'Long', 'person'],
    ['Long, (020) 7946 0958', 'Long', 'person'],
    ['Avec Le 0612345678', 'Le', 'person'],
    ['petit 06 12 34 56 78', 'petit', 'word'],
    ['Page 12-05-2024', 'Page', 'word'],
    ['Rappeler Petit 12/03', 'Petit', 'person'],
    ['Rappeler Petit 12/03/2026', 'Petit', 'person'],
    ['Rappeler Petit 14h30, merci', 'Petit', 'person'],
    ['Call Page 2:30 about it', 'Page', 'person'],
    ['Call Page 12', 'Page', 'word'],
    ['Call May 5/12', 'May', 'word'],
    ['Rappeler petit 14h', 'petit', 'word'],
    ['Price 1200000', 'Price', 'word'],
    ['May 2024-2025', 'May', 'word'],
    ['in May', 'May', 'word'],
    ['12 rue Lindqvist', 'Lindqvist', 'word'],
    ['Le colis', 'Le', 'word'],
    ['avec Le hier', 'Le', 'person'],
    ['Petit-Jean', 'Petit', 'either'],
  ])('reads "%s"', (text, last, says) => {
    expect(saysInTheirText(there(text, last))).toBe(says);
  });
});

describe('saysAfterACivility', () => {
  it('is someone after a civility, and nothing without one', () => {
    expect(saysAfterACivility(there('Mme Petit', 'Petit'), false)).toBe('person');
    expect(saysAfterACivility(there('mme petit', 'petit'), false)).toBe('person');
    expect(saysAfterACivility(there('Petit', 'Petit', 'Mme '), false)).toBe('person');
    expect(saysAfterACivility(there('un Petit', 'Petit'), true)).toBeUndefined();
  });

  it('asks more of a text about someone else', () => {
    for (const [text, last, theirs, others] of [
      ['Me Long', 'Long', 'person', 'either'],
      ['Mme Lindqvist-Berg', 'Lindqvist', 'person', undefined],
      ['M. Martin Dubois', 'Martin', 'person', undefined],
      ['Mme Le Goff', 'Le', undefined, undefined],
    ] as const) {
      expect(saysAfterACivility(there(text, last), true), text).toBe(theirs);
      expect(saysAfterACivility(there(text, last), false), text).toBe(others);
    }
  });
});

describe('a last name that is a first name too, after a civility and before a label', () => {
  it.each(['M. Martin Tel 06', 'M. Martin Tél: 06', 'M. Martin Réf 12', 'M. Martin Dossier 12'])(
    'is no start of another name: %s',
    (text) => {
      expect(saysAfterACivility(there(text, 'Martin'), false)).toBe('person');
    },
  );

  it.each(['M. Martin Lutz', 'M. Martin Dubois Tel'])('is one before a name: %s', (text) => {
    expect(saysAfterACivility(there(text, 'Martin'), false)).toBeUndefined();
  });
});

describe('saysTheirWord', () => {
  const says = (text: string, last: string): boolean => {
    const { start, end } = there(text, last);
    return saysTheirWord(text, start, end);
  };

  it.each([
    ['Le marchand de fleurs', 'marchand'],
    ['Paid for a long call', 'long'],
    ['El rey de la casa', 'rey'],
    ['Le guide de la tour Eiffel', 'de la tour'],
  ])('is the word after its article, or a part of another name: %s', (text, last) => {
    expect(says(text, last)).toBe(true);
  });

  it.each([
    // The person, or no telling: each would be read in the copy.
    ['Le Marchand de fleurs', 'Marchand'],
    ['Vu marchand hier à Paris', 'marchand'],
    ['Rappeler marchand demain, Paris', 'marchand'],
    ['Close the long file, Tor', 'long'],
    ['Le lindqvist', 'lindqvist'],
    ['Vu avec de la tour hier, Paris', 'de la tour'],
    ['sale in the summer', 'summer'],
    ['Le young-durand', 'young-durand'],
  ])('leaves in doubt what may be them: %s', (text, last) => {
    expect(says(text, last)).toBe(false);
  });
});
