import { describe, expect, it } from 'vitest';
import {
  civilityBefore,
  isHonorificAfter,
  mayBeACivility,
  mayBeAnHonorific,
} from './civilities.js';

describe('civilityBefore', () => {
  it.each([
    ...[
      'M. ',
      'm. ',
      'MM. ',
      'Mr ',
      'mr. ',
      'MRS. ',
      'Mme ',
      'mme ',
      'Mlle ',
      'Monsieur ',
      'Maître ',
    ],
    ...[
      'Dr ',
      'dr. ',
      'Prof. ',
      'Herr ',
      'Herrn ',
      'Frau ',
      'Herr Dr. ',
      'Sra. ',
      'Srta ',
      'Doña ',
    ],
    ...[
      'Dña. ',
      'Señor ',
      'senhora ',
      'Senhor ',
      'vu avec M. J.-P. ',
      'Mr J ',
      'M. et Mme ',
      'Dr.',
    ],
    ...['MM. Weber et ', 'Mmes Weber, Klein et '],
    ...['le 12 Mme ', '12/03 M. ', 'à 14h30 Mr ', 'on 5 Mrs. '],
  ])('is sure of "%s"', (before) => {
    expect(civilityBefore(before)).toBe('sure');
  });

  it.each(['Miss ', 'Ms ', 'Pr ', 'Hr. ', 'Fr. ', 'Sr. ', 'con D. ', 'D.ª ', 'Dª ', 'Don ', 'M '])(
    'asks a capital after "%s", a word or an initial as well',
    (before) => {
      expect(civilityBefore(before)).toBe('written');
    },
  );

  it.each(['Me ', 'miss ', 'ms ', 'don ', 'D. ', 'sr '])('is unsure of "%s"', (before) => {
    expect(civilityBefore(before)).toBe('weak');
  });

  it.each([
    ...[
      '',
      'avec ',
      'team ',
      'Tim. ',
      '5 m. ',
      '24 hr ',
      '3 pr ',
      'taille M. ',
      'Option D. ',
      "I'm ",
    ],
    ...['Madame, ', 'Bonjour Madame\n', 'J. ', 'Weber et '],
  ])('reads none in "%s"', (before) => {
    expect(civilityBefore(before)).toBeUndefined();
  });

  it('is asked only after a word that may end one', () => {
    for (const word of ['mme', 'dr', 'j', 'et', 'don', 'ª'])
      expect(mayBeACivility(word)).toBe(true);
    for (const word of ['avec', 'colis', 'the']) expect(mayBeACivility(word)).toBe(false);
  });
});

describe('isHonorificAfter', () => {
  it('reads what a name of Japan is called by after it', () => {
    for (const after of [
      '様から',
      'さん',
      ' 様',
      '氏',
      '先生',
      '-san',
      ' san called',
      '-sama',
      ' sensei',
    ]) {
      expect(isHonorificAfter(after), after).toBe(true);
    }
    for (const after of ['', ' San Francisco', '-Santos', ' santé', ' called', 'から']) {
      expect(isHonorificAfter(after), after).toBe(false);
    }
  });

  it('is told by a word that may be one', () => {
    for (const word of ['san', 'sensei', '様から']) expect(mayBeAnHonorific(word)).toBe(true);
    for (const word of ['sans', 'colis', '電話']) expect(mayBeAnHonorific(word)).toBe(false);
  });
});
