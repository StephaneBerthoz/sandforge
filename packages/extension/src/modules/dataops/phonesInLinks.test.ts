import { describe, expect, it } from 'vitest';
import { phonesInLinks } from './phonesInLinks.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';
import { linksOf } from './webAddresses.js';

const KNOWN: readonly KnownValue[] = [
  { original: '+33 6 12 34 56 78', masked: '+33639981234', field: 'Phone' },
];
const digest = (): string => 'a'.repeat(64);

/** A text as a run that anonymizes everything writes it, as a long one and as a field of one line. */
const redacted = (text: string, known = KNOWN): string => {
  // Such a run says which number it gives each: here, none but the record's.
  const run = { known, digest, numberOf: () => null };
  const long = redactText(text, { ...run, machines: true });
  expect(redactShortText(text, run)).toBe(long);
  return long;
};

describe('the phone of a record in a link of its text', () => {
  it.each([
    ['https://wa.me/33612345678', 'https://wa.me/33639981234'],
    ['https://wa.me/+33612345678?text=Bonjour', 'https://wa.me/+33639981234?text=Bonjour'],
    [
      'https://api.example/send?phone=33612345678&n=2',
      'https://api.example/send?phone=33639981234&n=2',
    ],
    ['https://shop.example/?n=2&tel=0612345678', 'https://shop.example/?n=2&tel=0639981234'],
    ['https://shop.example/tel/0612345678', 'https://shop.example/tel/0639981234'],
    [
      'https://shop.example/?tel=%2B33%206%2012%2034%2056%2078',
      'https://shop.example/?tel=%2B33639981234',
    ],
  ])(
    'is replaced where the link says it is one, its country code where the link has it: %s',
    (text, written) => {
      expect(redacted(`Voir ${text} demain`)).toBe(`Voir ${written} demain`);
    },
  );

  it.each([
    'https://files.example/case/0612345678',
    'https://login.example/?nonce=0612345678',
    'https://shop.example/?tel=0698765432',
    'https://shop.example/?tel=4912345678',
    'https://shop.example/?tel=061234567890123456',
    'https://shop.example/?hotel=0612345678',
    'https://swa.me.example/0612345678',
  ])('is left where the digits are the link’s, or another’s: %s', (text) => {
    expect(redacted(text)).toBe(text);
  });

  it('is written as the token where the run empties the field', () => {
    const known: KnownValue[] = [{ original: '0612345678', masked: null, field: 'Phone' }];
    expect(redactText('https://wa.me/33612345678', { known, digest, machines: true })).toBe(
      'https://wa.me/[REDACTED]',
    );
  });

  it('is left by rules someone wrote, which write what they wrote', () => {
    const text = 'https://wa.me/33612345678';
    expect(redactText(text, { known: KNOWN, digest })).toBe(text);
  });
});

describe('phonesInLinks', () => {
  it('says where the digits of each stand', () => {
    const text = 'a https://wa.me/+33612345678 b';
    expect(phonesInLinks(text, linksOf(text))).toEqual([
      { start: 17, end: 28, digits: '33612345678' },
    ]);
  });
});
