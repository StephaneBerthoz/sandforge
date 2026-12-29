import { describe, expect, it } from 'vitest';
import {
  lastNameReadsAs,
  opensASentence,
  saysAfterACivility,
  saysInTheirText,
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
