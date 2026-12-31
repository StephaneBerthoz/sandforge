import { describe, expect, it } from 'vitest';

import { amountAt, fractionsIn } from './amountsInText.js';

const ALONE = { isInAPhone: false, previous: '' };

/** What of a text reads as an amount from its first digit past `before`. */
const read = (text: string, before = '', groups = ALONE): string | undefined => {
  const end = amountAt(before + text, before.length, before, groups);
  return end === undefined ? undefined : (before + text).slice(before.length, end);
};

describe('amountAt', () => {
  it.each([
    ['250000.00 EUR', '250000.00'],
    ['0.12345678', '0.12345678'],
    ['12.50 125.00', '12.50'],
    ['12 500 000,50', '12 500 000'],
    ['12.500.000,50', '12.500.000'],
    ['1 234 567.89', '1 234 567'],
    ['10 000 000', '10 000 000'],
    ['250.000.000', '250.000.000'],
    ['10000000000', '10000000000'],
    ['12 345 678 EUR', '12 345 678'],
    ['1234567890 \u20ac', '1234567890'],
    ['12 345 678 F CFA', '12 345 678'],
    ['12 345 678 TRY', '12 345 678'],
    ['1073741824 bytes', '1073741824'],
    ['2147483648 bytes read', '2147483648'],
    ['2147483648 KB', '2147483648'],
    ['2147483648 Ko.', '2147483648'],
    ['2147483648 ms', '2147483648'],
    ['2147483648 requests per day', '2147483648'],
    ['1234567890 rows were imported', '1234567890'],
    ['2147483648 EUR paid', '2147483648'],
    ['2147483648 PHP', '2147483648'],
    ['12 345 678 rows were imported', '12 345 678'],
    ['12 345 678 %', '12 345 678'],
    ['45000-55000 EUR', '45000-55000'],
    ['12 345 678 \u00e0 23 456 789 EUR', '12 345 678'],
  ])('reads the amount at the start of %s', (text, amount) => {
    expect(read(text)).toBe(amount);
  });

  it.each(['EUR ', 'US$ ', 'F CFA ', 'Total (EUR): ', 'Montant en EUR = ', '\u20ac-'])(
    'reads one after %s',
    (before) => {
      expect(read('1234567890', before)).toBe('1234567890');
      expect(read('45000-55000', before)).toBe('45000-55000');
    },
  );

  it.each([
    '612 345 678',
    '612 345 000',
    '612 345 678,12 rue des Lilas',
    '612 345 678 EUR 50',
    '612 345 678 and 50 EUR',
    '612 345 678 TRY AGAIN',
    '612 345 678 line 2',
    '0612345678 EUR',
    '12.34.56.78',
    '1.212 555 0123',
    '33.6 12 34 56 78',
    '45000-55000',
    '31 612.345.678',
    '12 212.555.0147',
    '4111111111111111 EUR',
    '12345678',
  ])('reads none at the start of %s', (text) => {
    expect(read(text)).toBeUndefined();
  });

  it.each([
    'to confirm',
    'To: reception',
    'To 2125550148',
    'Ms Kessler',
    'MS Kessler',
    'go through reception',
    'Go through reception',
    'KO',
    'Mo called',
    'GB office',
    'requests a callback',
    'visits the shop',
    'files a claim',
    'records a message',
    'lines are busy',
    'mio padre',
    'lei risponde',
    'Ft Worth',
    'Fr. Kessler',
    'PHP developer',
    'CAD team',
    'Euro Car Parts',
    'TL',
    'HT',
    'and 50000 EUR',
  ])('reads none in a phone before %s', (after) => {
    for (const phone of ['2125550147', '33612345678', '612 345 678', '33 612 345 678']) {
      expect(read(`${phone} ${after}`), phone).toBeUndefined();
    }
  });

  it('reads none in a phone after what is a name as often as a currency, nor in one that ends on zeros', () => {
    for (const before of ['DHS ', 'CAD: ', 'MAD ', 'dollars ', 'Euro ']) {
      expect(read('2125550147', before), before).toBeUndefined();
    }
    // The first groups of one are no amount, whatever stands before it.
    for (const phone of ['212 555 0147', '212 555-0147']) {
      expect(read(phone, 'DH '), phone).toBeUndefined();
      expect(read(phone, 'EUR '), phone).toBeUndefined();
    }
    for (const phone of ['2125500000', '33145000000', '33 612 345 000']) {
      expect(read(phone), phone).toBeUndefined();
    }
  });

  it('reads none in the groups of a phone', () => {
    const previous = (group: string) => ({ isInAPhone: false, previous: group });
    expect(read('34.56', '06 12 ', { isInAPhone: true, previous: '12' })).toBeUndefined();
    expect(read('250000.00', '06 12 ', { isInAPhone: true, previous: '12' })).toBe('250000.00');
    expect(read('555.0123', '212 ', previous('212'))).toBeUndefined();
    expect(read('78 EUR', '612 34 56 ', previous('56'))).toBeUndefined();
    expect(read('345 678,50 rue', '612 ', previous('612'))).toBeUndefined();
    expect(read('1250.00', '10 ', previous('10'))).toBe('1250.00');
  });
});

describe('fractionsIn', () => {
  it('reads the digits after a comma, but for a phone and a card in the next cell', () => {
    const fractions = (text: string): string[] =>
      fractionsIn(text).map(([start, end]) => text.slice(start, end));

    expect(fractions('0,12345678901 and 3,141592653589793')).toEqual([
      '12345678901',
      '141592653589793',
    ]);
    for (const cells of [
      '0,0612345678',
      '1,2125550123',
      '0,4111111111111111',
      '12,185057800608491',
      '1,234,56789012',
    ]) {
      expect(fractions(cells), cells).toEqual([]);
    }
  });
});
