import { describe, expect, it } from 'vitest';

import { saysAPerson } from './nameOfAPerson.js';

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
