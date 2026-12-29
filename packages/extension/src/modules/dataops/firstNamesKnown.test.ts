import { describe, expect, it } from 'vitest';
import { isAFirstName } from './firstNamesKnown.js';

describe('isAFirstName', () => {
  it('knows first names of many languages, without their accents', () => {
    for (const first of 'tor astrid marie jose jurgen helene hiroshi mohamed piotr giulia wei'.split(
      ' ',
    )) {
      expect(isAFirstName(first), first).toBe(true);
    }
  });

  it('knows no word of a sentence nor of a team', () => {
    for (const word of 'dossier client order the colis paket groupe mme lindqvist sav'.split(' ')) {
      expect(isAFirstName(word), word).toBe(false);
    }
  });
});
