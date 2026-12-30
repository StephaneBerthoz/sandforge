import { describe, expect, it } from 'vitest';
import { isAWordBeforeALogin } from './wordsLikeALogin.js';

describe('isAWordBeforeALogin', () => {
  it.each([
    'brand',
    'cross',
    'martini',
    'vegan',
    'salon',
    'canon',
    'grand',
    'ecole',
    'trans',
    'solar',
  ])('is one a sentence says, though a last name with a letter reads so: %s', (word) => {
    expect(isAWordBeforeALogin(word)).toBe(true);
  });

  it('is a word no last name is told from, and a first name', () => {
    expect(isAWordBeforeALogin('price')).toBe(true);
    expect(isAWordBeforeALogin('martina')).toBe(true);
  });

  it.each(['zquorvath', 'jmartin', 'omoreau', 'lindqvista', 'orand'])(
    'is no login made of two names: %s',
    (word) => {
      expect(isAWordBeforeALogin(word)).toBe(false);
    },
  );
});
