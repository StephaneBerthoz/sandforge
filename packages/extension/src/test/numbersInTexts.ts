/**
 * Texts that hold a number or an address of someone, and texts next door that
 * hold none: one table for the unit tests of the redaction, for what
 * verifies it, and for each engine that writes a copy (`companyTexts.test.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

/** What a text becomes, a phone and an address made up written `{phone}` and `{email}`. */
export interface TextThatGoes {
  says: string;
  /** What it becomes in a field of one line, and in a long text. */
  becomes: string;
  /** What it becomes in a long text, where the two are not one. */
  inALongText?: string;
}

const goes = (says: string, becomes: string, inALongText?: string): TextThatGoes => ({
  says,
  becomes,
  ...(inALongText === undefined ? {} : { inALongText }),
});

/** Numbers and addresses the text names, or that prove what they are. */
export const TEXTS_THAT_GO: Readonly<Record<string, readonly TextThatGoes[]>> = {
  'a social security number a word names': [
    goes('SSN 219456789', 'SSN [SSN]'),
    goes('SSN: 219456789', 'SSN: [SSN]'),
    goes('Social security number: 219456789', 'Social security number: [SSN]'),
    goes('SSN: 219/45/6789', 'SSN: [SSN]'),
    goes('219\u201345\u20136789', '[SSN]'),
    goes('Her SSN (US) is 219 45 6789.', 'Her SSN (US) is [SSN].'),
    goes('{"customerSsn":"219456789","qty":3}', '{"customerSsn":"[SSN]","qty":3}'),
    goes('customer_ssn=219456789', 'customer_ssn=[SSN]'),
    goes('NIR 1850578006084', 'NIR [SSN]'),
    goes(
      'N\u00b0 de s\u00e9curit\u00e9 sociale : 1.85.05.78.006.084',
      'N\u00b0 de s\u00e9curit\u00e9 sociale : [SSN]',
    ),
    goes('Sozialversicherungsnummer: 65 180539 W 007', 'Sozialversicherungsnummer: [SSN]'),
    goes('AHV-Nr. 756.1234.5678.97', 'AHV-Nr. [SSN]'),
    goes('Seguridad social: 28 12345678 40', 'Seguridad social: [SSN]'),
    goes('PIS 120.12345.67-8', 'PIS [SSN]'),
    goes('NINO: QQ123456C', 'NINO: [SSN]'),
    goes('National insurance no. QQ 12 34 56 C', 'National insurance no. [SSN]'),
    goes('SIN 046 454 286', 'SIN [SSN]'),
    goes(
      '\u30de\u30a4\u30ca\u30f3\u30d0\u30fc\uff1a1234 5678 9012',
      '\u30de\u30a4\u30ca\u30f3\u30d0\u30fc\uff1a[SSN]',
    ),
  ],
};

/** Texts next door: each comes out letter for letter, of one line or long. */
export const TEXTS_LEFT: Readonly<Record<string, readonly string[]>> = {
  'beside a social security number': [
    'Order 219456789, serial 219/45/6789',
    'Case 00219456 opened, invoice 219456789',
    'Ticket 219456789: the SSN is missing',
    'SSN not given, build 219456789',
    'SSN 2027',
    'SSN checked on 2026-12-31',
    'Envase sin 123456789 unidades',
    'National insurance certificate, page 12',
    'Part 756-1234, NIR of 12.5 %',
  ],
};

/** A made-up phone and a made-up address of any engine, each as the table writes it. */
export const asTheTableWrites = (text: string): string =>
  text
    .replace(/\+?(?:33|0)?63998\d{4}/g, '{phone}')
    .replace(/[\w.-]+@example\.invalid/g, '{email}');
