import { describe, expect, it } from 'vitest';

import { nationalNumberOf, phoneNumberOf } from './phoneNumbers.js';

describe('nationalNumberOf', () => {
  it.each([
    [
      '198765432',
      [
        '01 98 76 54 32',
        '0198765432',
        '+33 1 98 76 54 32',
        '+33(0)1.98.76.54.32',
        '0033 198765432',
      ],
    ],
    ['198765432', ['33198765432', '01/98/76/54/32', '０１９８７６５４３２', '＋33 1 98 76 54 32']],
    ['198765432', ['33 1 98 76 54 32', '33.1.98.76.54.32', '(33) 1 98 76 54 32', '33 1 98765432']],
    ['987654321', ['09 87 65 43 21', '+33 9 87 65 43 21', '33 9 87 65 43 21']],
    ['4158675309', ['(415) 867-5309', '+1 415 867 5309', '1-415-867-5309', '14158675309']],
    ['1713920012', ['0171 3920012', '+49 171 3920012', '+49 (0)171 3920012', '0049 171 3920012']],
    ['612345678', ['612 345 678', '+34 612 345 678']],
    ['9121234567', ['8 (912) 123-45-67', '+7 912 123-45-67', '89121234567']],
    ['11987654321', ['(11) 98765-4321', '+55 11 98765-4321']],
    ['312345678', ['+351 312 345 678', '+352 312345678']],
  ])('reads %s in each writing of it', (national, writings) => {
    expect(writings.map(nationalNumberOf)).toEqual(writings.map(() => national));
  });

  it('keeps two numbers two', () => {
    const numbers = ['0198765432', '0198765433', '0298765432', '19876543', '(31) 98765-4321'];
    expect(new Set(numbers.map(nationalNumberOf)).size).toBe(numbers.length);
    // The mobile of a Brazilian area whose code is that of France, however its ninth digit stands.
    for (const mobile of ['(33) 98765-4321', '(33) 9 8765-4321', '33 9 8765 4321']) {
      expect(nationalNumberOf(mobile)).toBe('33987654321');
    }
    expect(nationalNumberOf('(41) 98765-4321')).not.toBe(nationalNumberOf('(31) 98765-4321'));
  });

  it('gives back the digits of what is no whole number, and nothing for none', () => {
    expect(nationalNumberOf('4012')).toBe('4012');
    expect(nationalNumberOf('000')).toBe('000');
    expect(nationalNumberOf('+33')).toBe('33');
    expect(nationalNumberOf('ask for her')).toBe('');
  });
});

describe('phoneNumberOf', () => {
  it.each([
    ['33', ['+33 1 98 76 54 32', '0033 198765432', '33198765432', '+33 (0)1 98 76 54 32']],
    ['33', ['33 1 98 76 54 32', '33 9 87 65 43 21']],
    ['1', ['+1 415 867 5309', '1-415-867-5309', '14158675309']],
    ['7', ['+7 912 123-45-67', '8 (912) 123-45-67']],
    [undefined, ['01 98 76 54 32', '(415) 867-5309', '4012', 'ask for her', '+33']],
  ])('reads the country code %s in each number that says it', (country, writings) => {
    expect(writings.map((each) => phoneNumberOf(each).country)).toEqual(
      writings.map(() => country),
    );
  });
});
