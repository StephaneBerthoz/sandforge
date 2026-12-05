import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { redactShortText } from './shortTextRedaction.js';
import { redactText, type KnownValue } from './textRedaction.js';

const digest = (input: string): string => createHmac('sha256', 'k').update(input).digest('hex');

/** The record's own name, as the run wrote it on its name fields. */
const KNOWN: KnownValue[] = [
  { original: 'Jeanne', masked: 'Avery' },
  { original: 'Martinez', masked: 'Lane' },
  { original: '+33 4 98 76 54 32', masked: '+33639981234' },
];

describe('redactShortText', () => {
  it('leaves a code written as one word as it was read, which redact alone took for a number of a person', () => {
    // An order number of ten digits, a product's reference, barcodes of
    // thirteen digits — one of them shaped as a French social security number
    // without its key —, a number run together, a number that fails Luhn.
    const codes = [
      '0123456789',
      'REF-2024-000123',
      '3017620422003',
      '4006381333931',
      'SKU-4006381333931',
      '1850578006084',
      '185057800608490',
      '4111111111111112',
      '0612345678',
    ];
    for (const code of codes) {
      expect(redactShortText(code, { known: KNOWN, digest, length: 40 }), code).toBe(code);
    }
    // What the guard keeps from: redact on its own rewrites three of them.
    expect(redactText('0123456789', { digest })).not.toBe('0123456789');
    expect(redactText('REF-2024-000123', { digest })).not.toBe('REF-2024-000123');
    expect(redactText('3017620422003', { digest })).toBe('[SSN]');
  });

  it('replaces a word alone that proves to be personal data', () => {
    const redact = (word: string): string =>
      redactShortText(word, { known: KNOWN, digest, length: 80 });
    expect(redact('FR7630006000011234567890189')).toBe('[IBAN]');
    expect(redact('jeanne.martinez@corp-sample.test')).toMatch(
      /^redacted-[0-9a-f]{8}@example\.invalid$/,
    );
    expect(redact('185057800608491')).toBe('[SSN]');
    expect(redact('123-45-6789')).toBe('[SSN]');
    expect(redact('4111111111111111')).toBe('[CARD NUMBER]');
    expect(redact('+33712345678')).toMatch(/^\+3363998\d{4}$/);
    // A value of the record's, by what the run wrote in its own field.
    expect(redact('Martinez')).toBe('Lane');
    expect(redact('0498765432')).toBe('+33639981234');
  });

  it('redacts a text of several words as a long text, an IBAN and the record’s name in a reference field', () => {
    const reference = 'FR76 3000 6000 0112 3456 7890 189 Jeanne Martinez';
    expect(redactShortText(reference, { known: KNOWN, digest, length: 80 })).toBe(
      '[IBAN] Avery Lane',
    );
    // An order number of eight digits in a sentence is left, as redact leaves one.
    expect(redactShortText('Order 12345678 shipped', { known: KNOWN, digest })).toBe(
      'Order 12345678 shipped',
    );
  });

  it('holds what it writes to the field’s length, never cutting an address', () => {
    const written = redactShortText('Write to jeanne.martinez@corp-sample.test now', {
      known: KNOWN,
      digest,
      length: 30,
    });
    expect(written.length).toBeLessThanOrEqual(30);
    expect(written).toBe('Write to');
  });

  it('leaves an empty text as it is', () => {
    expect(redactShortText('', { digest })).toBe('');
    expect(redactShortText('   ', { digest })).toBe('   ');
  });
});
