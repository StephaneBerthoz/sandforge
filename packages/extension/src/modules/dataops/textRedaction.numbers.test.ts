import { describe, expect, it } from 'vitest';

import { nationalNumberOf } from '../../core/common/phoneNumbers.js';
import { redactShortText } from './shortTextRedaction.js';
import { provenNumbersLeftIn, redactText, type RedactionOptions } from './textRedaction.js';

/*
 * What a text takes in place of a number where the run says which it gives
 * each: the one of the phone field that holds it, as the text writes it.
 */

/** A run that gives each number one drawn from its last digits, however it is written. */
const inTheRange = (written: string): string => `+3363998${nationalNumberOf(written).slice(-4)}`;
const noOnes = (written: string): string =>
  `+343${nationalNumberOf(written).slice(-9).padStart(11, '0')}`;

const run = (more: Partial<RedactionOptions> = {}): RedactionOptions => ({
  digest: () => 'ab'.repeat(32),
  numberOf: inTheRange,
  ...more,
});

const PHONE = { original: '01 98 76 54 32', masked: '06 39 98 54 32', field: 'Phone' };

describe.each([
  ['a long text', (text: string, more?: Partial<RedactionOptions>) => redactText(text, run(more))],
  [
    'a text of one line',
    (text: string, more?: Partial<RedactionOptions>) => redactShortText(text, run(more)),
  ],
])('the numbers of %s', (_, redact) => {
  it.each([
    ['Tel 01 98 76 54 32.', 'Tel 06 39 98 54 32.'],
    ['Tel 0198765432.', 'Tel 0639985432.'],
    ['Tel 01.98.76.54.32.', 'Tel 06.39.98.54.32.'],
    ['Tel +33 1 98 76 54 32.', 'Tel +33 6 39 98 54 32.'],
    ['Tel (01 98 76 54 32)', 'Tel (06 39 98 54 32)'],
    // A country whose numbers the fiction has no form of: with its country code.
    ['Tel +49 1520 3920012.', 'Tel +33639980012.'],
  ])('are written in the layout of each: %s', (text, written) => {
    // Its record's own, and one it does not hold.
    expect(redact(text)).toBe(written);
    expect(redact(text, { known: [PHONE] })).toBe(written);
  });

  it('take the number of the field that holds two, each its own', () => {
    const known = [
      {
        original: '01 98 76 54 32 / 06 12 34 56 78',
        masked: '06 39 98 54 32; 06 39 98 56 78',
        field: 'Phone',
      },
    ];
    expect(redact('Tel 06.12.34.56.78, or +33 1 98 76 54 32', { known })).toBe(
      'Tel 06.39.98.56.78, or +33 6 39 98 54 32',
    );
  });

  it('take what the run writes in the field, where it is no number', () => {
    const known = [{ ...PHONE, masked: '[REDACTED]' }];
    expect(redact('Tel 01 98 76 54 32', { known })).toBe('Tel [REDACTED]');
  });

  it('are one no country gives, parted as the text parts it', () => {
    const more = { numberOf: noOnes };
    expect(redact('Tel 01 98 76 54 32 or 0612345678', more)).toBe(
      'Tel +34 300 198 765 432 or +34300612345678',
    );
  });

  it('take no more room than those they replace where the field has none left', () => {
    const text = 'Tel 01 98 76 54 32, +33 6 12 34 56 78, before the board of Friday';
    const written = redact(text, { numberOf: noOnes, length: text.length });
    expect(written).toBe('Tel 06 39 98 54 32, +34300612345678, before the board of Friday');
  });

  it('are drawn from their digits where the run gives none, the same however each is written', () => {
    const [first, second] = ['Tel 01 98 76 54 32', 'Tel +33 1 98 76 54 32'].map((text) =>
      redact(text, { numberOf: () => null, digest: (input) => Buffer.from(input).toString('hex') }),
    );
    expect(first).toMatch(/^Tel 06 39 98 \d\d \d\d$/);
    expect(second).toMatch(/^Tel \+33 6 39 98 \d\d \d\d$/);
    expect(second.slice(-5)).toBe(first.slice(-5));
  });

  it('are written as before by a run that does not say which it gives', () => {
    const before = redact('Tel 01 98 76 54 32', { numberOf: undefined, known: [PHONE] });
    expect(before).toBe('Tel 06 39 98 54 32');
    expect(redact('Tel +33 1 98 76 54 32', { numberOf: undefined, known: [PHONE] })).toBe(before);
    expect(redact('Tel 01 98 76 54 32', { numberOf: undefined })).toMatch(/^Tel \+3363998\d{4}$/);
  });

  it('have their country code in a link where the link writes it, and none where it does not', () => {
    const more = { known: [PHONE], machines: true };
    expect(redact('https://wa.me/33198765432', more)).toBe('https://wa.me/33639985432');
    expect(redact('https://shop.example/?tel=0198765432', more)).toBe(
      'https://shop.example/?tel=0639985432',
    );
  });
});

it('reads a number the tags of a page cut as the one of its field', () => {
  const more = { known: [PHONE], machines: true };
  expect(redactText('<p>Tel 01 98 <b>76 54 32</b></p>', run(more))).toContain('06 39 98 54 32');
  expect(redactText('<p>Tel +33 1 98 76 5<b>4 32</b></p>', run(more))).toContain(
    '+33 6 39 98 54 32',
  );
});

it('writes over a number a JSON body holds bare another number, the body still read', () => {
  const body = '{"msisdn":33198765432,"caller":2125550147,"qty":3}';
  for (const [numberOf, first] of [
    [inTheRange, 33_639_985_432],
    [noOnes, 34_300_198_765_432],
  ] as const) {
    const written = redactText(body, run({ numberOf, machines: true }));
    expect(JSON.parse(written)).toEqual({
      msisdn: first,
      caller: expect.any(Number),
      qty: 3,
    });
    expect(written).not.toContain('2125550147');
    // What reads the text again takes neither for someone's.
    expect(provenNumbersLeftIn(written)).toEqual([]);
  }
  expect(provenNumbersLeftIn(body)).toEqual(['phone']);
});
