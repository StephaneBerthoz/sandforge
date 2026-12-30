/**
 * A number typed in the digits of another script inside a text: found where
 * the same number typed 0 to 9 is, replaced by the same, and left where that
 * one is left.
 */
import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { OTHER_DIGITS, typedIn } from '../../test/otherDigits.js';
import { redactShortText } from './shortTextRedaction.js';
import {
  isContactPointValue,
  knownValuesLeftIn,
  provenNumbersLeftIn,
  redactText,
  type KnownValue,
} from './textRedaction.js';

const digest = (input: string): string => createHmac('sha256', 'k').update(input).digest('hex');

const FICTION = /\+3363998\d{4}/;

/** The scripts, each with its ten digits. */
const SCRIPTS = Object.entries(OTHER_DIGITS);

/** Texts that hold a number somebody may answer, or one that names an account. */
const HOLDS_ONE = [
  'Call back on 050 123 4567 before noon.',
  'Rappeler au +971 50 123 4567, puis au 06 12 34 56 78.',
  'Mobile: 0612345678',
  'Card 4111 1111 1111 1111 to be refunded.',
  'IBAN FR76 3000 6000 0112 3456 7890 189.',
  'His SSN is 123-45-6789.',
];

/** Texts whose digits are no person's: what tells them apart holds in any script. */
const HOLDS_NONE = [
  'Paid 12 500 000 EUR on 12/05/2026.',
  'Paid 12 500 000 € in 2025-2026.',
  'Meeting of 2026-05-12, room 12, 3 people.',
  'Order 12345678 shipped in 24 boxes.',
  'Commande 7004512345, 12 500 000 €.',
  'Years 2023 2024 2025 2026.',
  'See https://help.example/articles/0612345678 for more.',
  'IMEI 356938035643809 of the lost phone.',
];

/** The record's own phone, typed 0 to 9, and what the run writes over it. */
const OWN: readonly KnownValue[] = [{ original: '+971 50 123 4567', masked: '+33639980001' }];

describe.each(SCRIPTS)('redactText over a text typed in %s digits', (_script, digits) => {
  it('replaces each number as it replaces it typed 0 to 9, by the same', () => {
    for (const text of HOLDS_ONE) {
      const plain = redactText(text, { digest });
      expect(plain, text).not.toBe(text);
      // What replaces a number is written 0 to 9; the rest stays as it was typed.
      expect(redactText(typedIn(digits, text), { digest }), text).toBe(
        plain
          .split(/(\+3363998\d{4}|\[[A-Z ]+\])/)
          .map((part, at) => (at % 2 === 1 ? part : typedIn(digits, part)))
          .join(''),
      );
    }
  });

  it('leaves an amount, a date, a span of years, a code after its word and a link as typed', () => {
    for (const text of HOLDS_NONE) {
      expect(redactText(text, { digest }), text).toBe(text);
      const typed = typedIn(digits, text);
      expect(redactText(typed, { digest }), typed).toBe(typed);
    }
  });

  it('finds the record’s own phone, whichever of the two is typed in them', () => {
    const typed = typedIn(digits, 'Her number, 050/1234567, changed.');
    expect(redactText(typed, { known: OWN, digest })).toBe('Her number, +33639980001, changed.');
    const held = [{ original: typedIn(digits, '+971 50 123 4567'), masked: '+33639980001' }];
    expect(redactText('Her number, 050/1234567, changed.', { known: held, digest })).toBe(
      'Her number, +33639980001, changed.',
    );
    expect(knownValuesLeftIn(typed, OWN)).toEqual([...OWN]);
    expect(knownValuesLeftIn('Nothing of hers.', OWN)).toEqual([]);
  });

  it('reads a whole number as one a field may hold', () => {
    expect(isContactPointValue(typedIn(digits, '050 123 4567'))).toBe(true);
    expect(isContactPointValue(typedIn(digits, '12/05/2026'))).toBe(false);
    expect(isContactPointValue(typedIn(digits, '1234'))).toBe(false);
  });

  it('replaces a number of a one-line text that proves to be a phone, and leaves a code', () => {
    const redact = (text: string, field?: string): string =>
      redactShortText(text, { digest, ...(field ? { field } : {}) });
    for (const text of ['Tel 0612345678 to confirm', '+33 7 12 34 56 78', '06 12 34 56 78']) {
      const plain = redact(text);
      expect(plain, text).toMatch(FICTION);
      expect(redact(typedIn(digits, text)), text).toBe(plain);
    }
    for (const code of ['0123456789', 'REF-2024-000123', 'Order 212-555-0123', '01/02/2026']) {
      const typed = typedIn(digits, code);
      expect(redact(typed), typed).toBe(typed);
    }
    const serial = typedIn(digits, '212-555-0123');
    expect(redact(serial, 'Serial_Number__c')).toBe(serial);
    expect(redact(serial, 'Description')).toMatch(/^\+3363998\d{4}$/);
  });
});

describe('redactText over such digits in the other forms a text writes them in', () => {
  /** Read as a run that anonymizes everything reads a text. */
  const redact = (text: string, known: readonly KnownValue[] = []): string =>
    redactText(text, { digest, encoded: true, known });

  it.each(SCRIPTS)('finds one the tags of a rich text cut, in %s digits', (_script, digits) => {
    for (const text of [
      '<p>Tel <b>06 12</b> 34 56 78</p>',
      '<p>Tel 06 1<b>2 34 56 78</b></p>',
      '<p>Card 4111 <i>1111 1111</i> 1111</p>',
      '<p>12 <i>500</i> 000</p>',
      '<p>07 11 22 33 44<sup>2</sup></p>',
    ]) {
      const typed = typedIn(digits, text);
      const expected = redact(text)
        .split(/(\+3363998\d{4}|\[[A-Z ]+\])/)
        .map((part, at) => (at % 2 === 1 ? part : typedIn(digits, part)))
        .join('');
      expect(redact(typed), text).toBe(expected);
    }
    expect(redact('<p>Tel <b>06 12</b> 34 56 78</p>')).toMatch(FICTION);
  });

  it('finds one written as entities, escaped in a link, or in the body of a message', () => {
    const typed = typedIn(OTHER_DIGITS['Arabic-Indic'], '0612345678');
    const asEntities = [...typed].map((digit) => `&#${digit.codePointAt(0)};`).join('');
    expect(redact(`<p>Tel ${asEntities} now</p>`)).toMatch(/^<p>Tel \+3363998\d{4} now<\/p>$/);
    expect(redact(`<p>Tel <b>${asEntities.slice(0, 28)}</b>${asEntities.slice(28)}</p>`)).toMatch(
      /^<p>Tel <b>\+3363998\d{4}<\/b><\/p>$/,
    );

    const own: KnownValue[] = [{ original: '06 12 34 56 78', masked: '+33639980001' }];
    const link = `https://x.example/call?tel=${encodeURIComponent(typed)}&lang=ar`;
    const redacted = redact(`See ${link}`, own);
    expect(redacted).not.toContain(encodeURIComponent(typed));
    expect(redacted).toMatch(/^See https:\/\/x\.example\/call\?tel=\S*39980001&lang=ar$/);

    const body = Buffer.from(`هاتف ${typed} قبل ٣ أيام\n`, 'utf8').toString('base64');
    const message = `Content-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: base64\n\n${body}\n`;
    const [, written] = /\n\n([\s\S]+)$/.exec(redact(message)) ?? [];
    expect(Buffer.from(written ?? '', 'base64').toString('utf8')).toMatch(
      /^هاتف \+3363998\d{4} قبل ٣ أيام/,
    );
  });

  it('finds them where a redacted text is read again', () => {
    const typed = typedIn(OTHER_DIGITS.Persian, '4111 1111 1111 1111');
    expect(provenNumbersLeftIn(`Card ${typed} kept`)).toEqual(['card']);
    expect(provenNumbersLeftIn(redact(`Card ${typed} kept`))).toEqual([]);
    expect(provenNumbersLeftIn(typedIn(OTHER_DIGITS.Persian, 'On 12/05/2026, 3 boxes'))).toEqual(
      [],
    );
  });
});

describe('redactText over a text in another language', () => {
  it('replaces the phone of an Arabic, a Persian, a Hindi and a Japanese text, and nothing else', () => {
    expect(redactText('اتصل بالعميل على ٠٥٠ ١٢٣ ٤٥٦٧ قبل ٣ أيام', { digest })).toMatch(
      /^اتصل بالعميل على \+3363998\d{4} قبل ٣ أيام$/,
    );
    expect(redactText('شماره تماس: ۰۹۱۲ ۳۴۵ ۶۷۸۹ (۲ بار)', { digest })).toMatch(
      /^شماره تماس: \+3363998\d{4} \(۲ بار\)$/,
    );
    expect(redactText('फ़ोन +९१ ९८७६५ ४३२१० पर कॉल करें', { digest })).toMatch(
      /^फ़ोन \+3363998\d{4} पर कॉल करें$/,
    );
    expect(redactText('連絡先:０９０-１２３４-５６７８(２回)', { digest })).toMatch(
      /^連絡先:\+3363998\d{4}\(２回\)$/,
    );
  });

  it('leaves an amount, a date and a count of an Arabic and a Persian text', () => {
    for (const text of [
      'المبلغ ١٢ ٥٠٠ ٠٠٠ € بتاريخ ١٢/٠٥/٢٠٢٦',
      'العقد ٢٠٢٥-٢٠٢٦، ٣ نسخ',
      'قرارداد ۱۴۰۲/۰۵/۱۲، ۲۴ جعبه',
    ]) {
      expect(redactText(text, { digest })).toBe(text);
    }
  });

  it('finds a number whose digits are typed in two scripts, and one between tags', () => {
    expect(redactText('Call 050 ١٢٣ ٤٥٦٧ now', { digest })).toMatch(/^Call \+3363998\d{4} now$/);
    expect(redactText('<p>هاتف&nbsp;٠٥٠&nbsp;١٢٣&nbsp;٤٥٦٧</p>', { digest })).toMatch(
      /^<p>هاتف&nbsp;\+3363998\d{4}<\/p>$/,
    );
  });

  it('finds a company whose name holds such digits, and an address of the record', () => {
    const company: KnownValue = { original: 'مصنع ٣٦٥', masked: 'Birchridge' };
    expect(redactText('زيارة مصنع ٣٦٥ غدا', { known: [company], digest })).toBe(
      'زيارة Birchridge غدا',
    );
    const website: KnownValue = { original: 'https://shop٣.example', masked: null };
    expect(redactText('see shop٣.example today', { addresses: [website], digest })).toBe(
      'see [REDACTED] today',
    );
  });
});
