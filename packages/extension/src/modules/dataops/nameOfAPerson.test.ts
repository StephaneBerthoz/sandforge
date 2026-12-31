import { describe, expect, it } from 'vitest';

import { isSomeoneTypedWhole, saysAPerson } from './nameOfAPerson.js';

const says = (first: string, last: string): string | undefined =>
  saysAPerson(first.split(' '), last.split(' '));

describe('saysAPerson', () => {
  it.each([
    ['jean', 'young durand'],
    ['hope', 'de la tour'],
    ['will', 'muller'],
    ['rose', 'marchand'],
    ['marie claire', 'petit'],
    ['zyra', 'lindqvist'],
    ['zyra', 'young'],
    ['zyra', 'van der berg'],
  ])('is someone by a first name people bear, or that is no word: %s %s', (first, last) => {
    expect(says(first, last)).toBe('both');
  });

  it('is someone in the other order', () => {
    expect(says('lindqvist', 'astrid')).toBe('turned');
  });

  it.each([
    ['long', 'lindqvist'],
    ['j', 'lindqvist'],
    ['j', 'long'],
    ['j p', 'young'],
    ['ed', 'white'],
  ])('is someone by their last name beside an initial or a word: %s %s', (first, last) => {
    expect(says(first, last)).toBe('last');
  });

  it.each([
    ['microsoft', 'teams'],
    ['acme', 'support'],
    ['help', 'desk'],
    ['grace', 'support'],
    ['service', 'commercial'],
    ['green', 'garden'],
    ['jean', 'test'],
    ['j', 'support'],
    ['my', 'order'],
  ])('is no one for a tool, a service or two words: %s %s', (first, last) => {
    expect(says(first, last)).toBeUndefined();
  });
});

describe('isSomeoneTypedWhole', () => {
  const isSomeone = (name: string): boolean => {
    const [first, ...lasts] = name.split(' ');
    return isSomeoneTypedWhole([first!], lasts);
  };

  it.each(['edgar quillon', 'quillon edgar', 'zelmira quorvath', 'jean de la tour', 'martin paul'])(
    'is someone: %s',
    (name) => {
      expect(isSomeone(name)).toBe(true);
    },
  );

  it.each([
    'le goff',
    'van der berg',
    'rose garden',
    'acme industries',
    'service client',
    'paris nord',
    'unknown caller',
    'residence bellevue',
  ])('is a last name, a place or a company: %s', (name) => {
    expect(isSomeone(name)).toBe(false);
  });
});
