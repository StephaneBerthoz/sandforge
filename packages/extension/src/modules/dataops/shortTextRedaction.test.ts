import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { isFirstNameField, isOtherFirstNameField, saysFirstName } from './firstNameFields.js';
import { RunNames } from './runNames.js';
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

  it('leaves the codes a text of several words holds, which the shapes of a long text took for a person', () => {
    // A SIRET passes Luhn as every one does, a barcode of thirteen digits has
    // the shape of a French social security number without its key, and an
    // order, an invoice or a build number has ten digits or more.
    const codes = [
      'EAN 3017620422003',
      'Commande 0123456789',
      'Invoice 2024-000123-4567',
      'Build 10.0.19045.3803',
      '0612345678 mobile',
      'Account no. 12345678901',
    ];
    for (const code of codes) {
      expect(redactShortText(code, { known: KNOWN, digest, length: 80 }), code).toBe(code);
      // What the rule keeps from: redact on its own rewrites each.
      expect(redactText(code, { digest }), code).not.toBe(code);
    }
    // Named, a SIRET and an IMEI stay in a long text too.
    for (const code of ['SIRET 732 829 320 00074', 'IMEI 356938035643809']) {
      expect(redactShortText(code, { known: KNOWN, digest, length: 80 }), code).toBe(code);
      expect(redactText(code, { digest }), code).toBe(code);
    }
  });

  it('replaces among other words what proves to be personal data, each where it stands', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    expect(redact('IBAN:FR7630006000011234567890189')).toBe('IBAN:[IBAN]');
    expect(redact('NIR 1 85 05 78 006 084 91 on file')).toBe('NIR [SSN] on file');
    expect(redact('SSN 123-45-6789')).toBe('SSN [SSN]');
    // A space apart from another number, it is read by itself; joined to one by a sign, it is a code's.
    expect(redact('Lot 4521 123-45-6789')).toBe('Lot 4521 [SSN]');
    expect(redact('123-45-6789 612 345 679')).toBe('[SSN] 612 345 679');
    expect(redact('Lot 20241105-123-45-6789')).toBe('Lot 20241105-123-45-6789');
    expect(redact('Card 4111 1111 1111 1111 expired')).toBe('Card [CARD NUMBER] expired');
    expect(redact('Call +33 7 12 34 56 78 today')).toMatch(/^Call \+3363998\d{4} today$/);
    expect(redact('Write to jeanne.martinez@corp-sample.test')).toMatch(
      /^Write to redacted-[0-9a-f]{8}@example\.invalid$/,
    );
    expect(redact('Spoke with Jeanne Martinez')).toBe('Spoke with Avery Lane');
  });

  it('takes a number with separators for the record’s phone where its digits are that phone’s', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    expect(redact('Mobile 04.98.76.54.32')).toBe('Mobile +33639981234');
    expect(redact('04-98-76-54-32')).toBe('+33639981234');
    // A number the record does not hold, in groups no phone number has, stays as read.
    expect(redact('555-123-4567')).toBe('555-123-4567');
  });

  it('takes the record’s phone whatever signs split its digits: a slash, an en dash, two spaces', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    expect(redact('Tel 04/98/76/54/32')).toBe('Tel +33639981234');
    expect(redact('Tel 04 / 98 76 54 32')).toBe('Tel +33639981234');
    expect(redact('Tel 04\u201398\u201376\u201354\u201332')).toBe('Tel +33639981234');
    expect(redact('Tel 04  98  76  54  32')).toBe('Tel +33639981234');
    expect(redact('Tel +33 (0)4 98 76 54 32')).toBe('Tel +33639981234');
    // Split so, a number the record does not hold stays as read, but after a word that says phone.
    expect(redact('06/12/34/56/78')).toBe('06/12/34/56/78');
    expect(redact('Ref 2024/1105/0001')).toBe('Ref 2024/1105/0001');
  });

  it('replaces a phone number written without its country code, in the groups of a country or after a word that says phone', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    for (const [text, around] of [
      ['Call Odile on 06 12 34 56 78 today', ['Call Odile on ', ' today']],
      ['Callback (212) 555-0123, urgent', ['Callback ', ', urgent']],
      ['212-555-0123 x12', ['', '']],
      ['London 020 7946 0958', ['London ', '']],
      ['Mobile 06.12.34.56.78', ['Mobile ', '']],
      ['Tel 06/12/34/56/78', ['Tel ', '']],
      ['Tel: 0612345678', ['Tel: ', '']],
      ['tel0612345678', ['tel', '']],
      ['Telefon 12345678', ['Telefon ', '']],
      ['Tel 06\u00a012\u00a034\u00a056\u00a078', ['Tel ', '']],
    ] as const) {
      const redacted = redact(text);
      expect(redacted.startsWith(around[0]) && redacted.endsWith(around[1]), redacted).toBe(true);
      expect(redacted.slice(around[0].length, redacted.length - around[1].length)).toMatch(
        /^\+3363998\d{4}$/,
      );
    }
    // The same number, whatever its layout, takes the number a long text gives it.
    expect(redact('Tel 06/12/34/56/78')).toBe(`Tel ${redactText('06 12 34 56 78', { digest })}`);
    // The record's own phone takes the one the run wrote over it.
    expect(redact('Tel 0498765432 / 0612345678')).toMatch(/^Tel \+33639981234 \/ \+3363998\d{4}$/);
    // A card, and a link, keep what they are.
    expect(redact('Tel 4111 1111 1111 1111')).toBe('Tel [CARD NUMBER]');
    expect(redact('https://shop.example/?tel=0612345678')).toBe(
      'https://shop.example/?tel=0612345678',
    );
  });

  it('replaces the web address the run empties on the record, however it is written, and no other link', () => {
    const addresses: KnownValue[] = [
      { original: 'https://www.acme.example/', masked: null, field: 'Website' },
      { original: 'acme on the network', masked: null, field: 'Network__c' },
    ];
    const redact = (text: string, given = addresses): string =>
      redactShortText(text, { known: KNOWN, addresses: given, digest, length: 120 });

    expect(redact('See https://www.acme.example, or ACME.example/')).toBe(
      'See [REDACTED], or [REDACTED]',
    );
    // Where the target requires the field, what the run writes in it.
    expect(
      redact('http://acme.example', [
        { original: 'www.acme.example', masked: 'https://example.invalid/1f0c9a2b' },
      ]),
    ).toBe('https://example.invalid/1f0c9a2b');
    for (const text of [
      'https://www.acme.example/shop',
      'https://shop.acme.example',
      'https://files.example/42?tel=0612345678',
      'acme on the network',
    ]) {
      expect(redact(text), text).toBe(text);
    }
    // Not said to be emptied, no link of a one-line text is touched.
    expect(redact('https://www.acme.example', [])).toBe('https://www.acme.example');
  });

  it('takes the record’s phone run into a word, or typed with a slash in its own field', () => {
    const redact = (text: string, known: readonly KnownValue[] = KNOWN): string =>
      redactShortText(text, { known, digest, length: 80 });

    expect(redact('tel04/98/76/54/32')).toBe('tel+33639981234');
    expect(redact('tel0498765432')).toBe('tel+33639981234');
    expect(redact('T+33498765432')).toBe('T+33639981234');
    // A code run into a word that is no phone of the record's stays.
    expect(redact('CMD0498765433')).toBe('CMD0498765433');
    const german: KnownValue[] = [
      { original: '0171/1234567', masked: '+33639981234', field: 'Phone' },
    ];
    expect(redact('Tel 0171 1234567', german)).toBe('Tel +33639981234');
    expect(redact('Tel 0171-123 45 67', german)).toBe('Tel +33639981234');
    expect(redact('Tel 0171/1234567', german)).toBe('Tel +33639981234');
  });

  it('takes each number of a phone field that holds two, side by side or alone', () => {
    for (const [original, first, second] of [
      ['0171/1234567 / 0172/7654321', '0171 1234567', '0172 7654321'],
      ['555-010-4477 / 555-010-4478', '555-010-4477', '(555) 010-4478'],
      ['0612345678 / 0798765432', '0612345678', '07 98 76 54 32'],
      ['01 23 45 67 89 / 06 12 34 56 78', '01 23 45 67 89', '+33 6 12 34 56 78'],
      ['01 23 45 67 89, 06 12 34 56 78', '0123456789', '0612345678'],
      ['0123456789 ou 0612345678', '0123456789', '0612345678'],
      ['01 23 45 67 89 06 12 34 56 78', '0123456789', '0612345678'],
      ['01 23 45 67 89/90', '0123456789', '0123456790'],
    ]) {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      for (const text of [original, first, second, `Tel ${first}`, `${second} or ${first}`]) {
        expect(
          redactShortText(text, { known, digest, length: 80 }),
          `${original} in ${text}`,
        ).toMatch(/^(?:Tel )?PHONE(?: or PHONE)?$/);
      }
    }
  });

  it.each([
    ['(212) 555-0123', '2125550123', '212-555-0123'],
    ['+1 212 555 0123', '2125550123', '212-555-0123'],
    ['06 12 34 56 78', '0612345678', '06-12-34-56-78'],
    ['0171/1234567', '01711234567', '0171-1234567'],
  ])(
    'leaves no digit of the record’s phone %s in clear where a dash joins it to other digits, in one line or many',
    (original, runTogether, dashed) => {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      for (const phone of [runTogether, dashed]) {
        for (const text of [
          `${phone}-4567`,
          `4567-${phone}`,
          `1234-${phone}-4567`,
          `Order-88-${phone}`,
          `PO 4567-${phone} due`,
        ]) {
          const short = redactShortText(text, { known, digest, length: 80 });
          expect(short, text).toContain('PHONE');
          for (const redacted of [short, redactText(text, { known, digest })]) {
            expect(redacted.replace(/\D/g, ''), text).not.toContain(runTogether.slice(-7));
          }
        }
      }
      // A code no phone of the record's is in stays as read.
      expect(redactShortText('Order-88-212-555-0199', { known, digest })).toBe(
        'Order-88-212-555-0199',
      );
    },
  );

  it('leaves no digit of the record’s phone in clear where a number after its country code stands a space away', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });

    expect(redact('+49 30 1234567 04/98/76/54/32')).toMatch(/^\+3363998\d{4} \+33639981234$/);
    expect(redact('Lot 12345678 04/98/76/54/32')).toBe('Lot 12345678 +33639981234');
  });

  it('keeps the brackets a text writes around the record’s phone', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });

    expect(redact('Bureau (04 98 76 54 32)')).toBe('Bureau (+33639981234)');
    expect(redact('Bureau (04/98/76/54/32)')).toBe('Bureau (+33639981234)');
    expect(redact('Bureau (+33 4 98 76 54 32)')).toBe('Bureau (+33639981234)');
    // Closed within the number, the bracket is its area code's.
    expect(redact('Bureau +33 (0)4 98 76 54 32')).toBe('Bureau +33639981234');
  });

  it('reads a no-break, a narrow or a thin space as a space, as a page copied from the web writes them', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    const nbsp = (groups: string): string => groups.replace(/ /g, '\u00a0');

    expect(redact(`Card ${nbsp('4111 1111 1111 1111')}`)).toBe('Card [CARD NUMBER]');
    expect(redact('Card 4111\u202f1111\u202f1111\u202f1111')).toBe('Card [CARD NUMBER]');
    expect(redact(`IBAN ${nbsp('FR14 2004 1010 0505 0001 3M02 606')}`)).toBe('IBAN [IBAN]');
    expect(redact(`NIR ${nbsp('1 85 05 78 006 084 91')}`)).toBe('NIR [SSN]');
    expect(redact(`Tel ${nbsp('04 98 76 54 32')}`)).toBe('Tel +33639981234');
    expect(redact('Tel 04\u201198\u201176\u201154\u201132')).toBe('Tel +33639981234');
    expect(redact(`Call ${nbsp('+33 7 12 34 56 78')}`)).toMatch(/^Call \+3363998\d{4}$/);
    // Read so, a number the record does not hold stays as read, as with plain spaces.
    expect(redact(nbsp('SIRET 732 829 320 00074'))).toBe(nbsp('SIRET 732 829 320 00074'));
  });

  it('proves a card by its shape: digits run together, or card groups split by a space, a dot or a dash', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    // Two numbers side by side: the eighteen digits they make pass Luhn, as
    // one run in ten does, and "Lot 20241105 0001234509" became a card.
    expect(redact('Lot 20241105 0001234509')).toBe('Lot 20241105 0001234509');
    expect(redact('20241105-0001234509')).toBe('20241105-0001234509');
    // A card's groups split by signs of more than one kind: typed so, the
    // card was left whole in the text.
    expect(redact('4111 1111-1111 1111')).toBe('[CARD NUMBER]');
    expect(redact('4111.1111 1111.1111')).toBe('[CARD NUMBER]');
    expect(redact('4111-1111 1111.1111')).toBe('[CARD NUMBER]');
    expect(redact('Amex 3782-822463 10005')).toBe('Amex [CARD NUMBER]');
    // The same groups whose digits fail Luhn, and an IMEI in its own groups, stay.
    expect(redact('4111-1111 1111.1112')).toBe('4111-1111 1111.1112');
    expect(redact('49-015420-323751-8')).toBe('49-015420-323751-8');
    // A card's groups split by dots, as 1.89.0 replaced them.
    expect(redact('Card 4111.1111.1111.1111')).toBe('Card [CARD NUMBER]');
    expect(redact('3782.822463.10005')).toBe('[CARD NUMBER]');
    // A card's groups: four by four, an Amex's four, six and five, run together.
    expect(redact('Card 4111-1111-1111-1111')).toBe('Card [CARD NUMBER]');
    expect(redact('Amex 3782 822463 10005')).toBe('Amex [CARD NUMBER]');
    expect(redact('Amex 3782 8224 6310 005')).toBe('Amex [CARD NUMBER]');
    expect(redact('378282246310005')).toBe('[CARD NUMBER]');
  });

  it('replaces a card a date or a word follows, and leaves the date as written', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    // The date's digits, read with the card's as one number, made eighteen
    // digits that fail Luhn: the card was left whole in the text.
    expect(redact('4111 1111 1111 1111 12/27')).toBe('[CARD NUMBER] 12/27');
    expect(redact('Card 4111 1111 1111 1111 12/27')).toBe('Card [CARD NUMBER] 12/27');
    expect(redact('4111-1111 1111.1111 12/27')).toBe('[CARD NUMBER] 12/27');
    expect(redact('4111111111111111 12/27')).toBe('[CARD NUMBER] 12/27');
    expect(redact('4111 1111 1111 1111 12 27')).toBe('[CARD NUMBER] 12 27');
    expect(redact('4111 1111 1111 1111 2027')).toBe('[CARD NUMBER] 2027');
    expect(redact('3782 822463 10005 12/27')).toBe('[CARD NUMBER] 12/27');
    // Or before it.
    expect(redact('Exp 12/27 4111 1111 1111 1111')).toBe('Exp 12/27 [CARD NUMBER]');
    // A year before the card whose digits pass Luhn with the card's first
    // groups stays, as one whose digits do not.
    expect(redact('2028 4111 1111 1111 1111')).toBe('2028 [CARD NUMBER]');
    expect(redact('2027 4111 1111 1111 1111')).toBe('2027 [CARD NUMBER]');
    // A word after the card ends the number: it was replaced already.
    expect(redact('4111 1111 1111 1111, exp 12/27')).toBe('[CARD NUMBER], exp 12/27');
    expect(redact('4111 1111 1111 1111 exp 12/27')).toBe('[CARD NUMBER] exp 12/27');
    // Digits that are no card's, a date beside them, stay as read: groups
    // that fail Luhn, two numbers side by side, a SIRET.
    for (const text of [
      '4111 1111 1111 1112 12/27',
      'Lot 20241105 0001234509 12/27',
      'SIRET 732 829 320 00074 12/27',
    ]) {
      expect(redact(text), text).toBe(text);
    }
  });

  it('takes a card out of a longer number only where what stands beside it is written as a date or a cryptogram', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    // Beside the card, a date, an expiry and a cryptogram, a year before it.
    expect(redact('4111 1111 1111 1111 12 27 123')).toBe('[CARD NUMBER] 12 27 123');
    expect(redact('4111 1111 1111 1111 12 2027')).toBe('[CARD NUMBER] 12 2027');
    expect(redact('4111 1111 1111 1111 1227')).toBe('[CARD NUMBER] 1227');
    expect(redact('12 27 4111 1111 1111 1111')).toBe('12 27 [CARD NUMBER]');
    // Twenty-four digits by four, or a card's groups beside a number of nine
    // digits: sixteen of them passing Luhn, as one run in ten does, became a
    // card and the rest stayed.
    for (const text of [
      '7656 5018 0921 7168 7108 5706',
      '1746 5765 9272 4617 2236 3675',
      '1667 3039 1999 1513 123456789',
      // A French account number by four, its country left out of the IBAN.
      '3422 0949 5438 9252 9650 725',
    ]) {
      expect(redact(text), text).toBe(text);
    }
    // Twenty digits by four, the last four an expiry or a year, are written
    // as a card and its date are: sixteen of them that pass Luhn are taken
    // for a card. So are the first sixteen before any other four, where an
    // issuer gives cards that begin so.
    expect(redact('4111 1111 1111 1111 2027')).toBe('[CARD NUMBER] 2027');
    expect(redact('4111 1111 1111 1111 6855')).toBe('[CARD NUMBER] 6855');
    expect(redact('1000 2000 3000 4000 6855')).toBe('1000 2000 3000 4000 6855');
    // Run into a currency, or into letters alone.
    expect(redact('Paid 4111111111111111EUR')).toBe('Paid [CARD NUMBER]EUR');
    expect(redact('4111111111111111A7B2')).toBe('4111111111111111A7B2');
  });

  it('takes a bare number that passes Luhn for a card where an issuer gives cards that start so, one an order may have too', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    // Nothing in these tells a card from a reference: left, a card typed there
    // would stay readable.
    expect(redact('Order 4539578763621486')).toBe('Order [CARD NUMBER]');
    expect(redact('Ref 5500000000000004')).toBe('Ref [CARD NUMBER]');
    expect(redact('4111 1111-1111 1111')).toBe('[CARD NUMBER]');
    // No issuer gives these, though they pass Luhn.
    for (const text of [
      'Order 1000200030004000',
      '1000 2000 3000 4000',
      'SIM 8933010000000000002',
    ]) {
      expect(redact(text), text).toBe(text);
    }
    // The text says a card, or a bank account: whatever the first digits.
    expect(redact('Card 1000 2000 3000 4000')).toBe('Card [CARD NUMBER]');
    expect(redact('IBAN 4111 1111 1111 1111')).toBe('IBAN [IBAN]');
  });

  it('takes a card beside an Amex cryptogram, beside another card, and beside an expiry and a cryptogram', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    // An Amex's cryptogram has four digits, whatever they read as.
    expect(redact('3782 822463 10005 5678')).toBe('[CARD NUMBER] 5678');
    expect(redact('378282246310005 5678')).toBe('[CARD NUMBER] 5678');
    // Two cards one after the other: each is the other's neighbour.
    expect(redact('4111 1111 1111 1111 5500 0000 0000 0004')).toBe('[CARD NUMBER] [CARD NUMBER]');
    expect(redact('5500 0000 0000 0004 4111 1111 1111 1111 12/27')).toBe(
      '[CARD NUMBER] [CARD NUMBER] 12/27',
    );
    // An expiry, then a cryptogram.
    expect(redact('4111 1111 1111 1111 1227 123')).toBe('[CARD NUMBER] 1227 123');
    expect(redact('4111 1111 1111 1111 12 2027 123')).toBe('[CARD NUMBER] 12 2027 123');
    expect(redact('4111 1111 1111 1111 12-2027 123')).toBe('[CARD NUMBER] 12-2027 123');
    // Two groups of four more are a longer number, and stay as read.
    expect(redact('4111 1111 1111 1111 1330')).toBe('[CARD NUMBER] 1330');
    expect(redact('4111 1111 1111 1111 5678 1227')).toBe('4111 1111 1111 1111 5678 1227');
  });

  it('takes a card and the number after it apart, though the digits of the two pass Luhn as one card', () => {
    const redact = (text: string, known: readonly KnownValue[] = KNOWN): string =>
      redactShortText(text, { known, digest, length: 80 });

    // Read as a card of nineteen digits, it left the end of the other number in clear.
    expect(redact('4000 0000 0000 9995 - 123-45-6789')).toBe('[CARD NUMBER] - [SSN]');
    expect(redact('4000 0000 0000 9995 / 123-45-6789')).toBe('[CARD NUMBER] / [SSN]');
    expect(redact('4111 1111 1111 1111 (078-05-1120)')).toBe('[CARD NUMBER] ([SSN])');
    expect(redact('4111 1111 1111 1111 078-05-1120')).toBe('[CARD NUMBER] [SSN]');
    const phone: KnownValue[] = [{ original: '612 345 678', masked: 'PHONE', field: 'Phone' }];
    expect(redact('6011 1111 1111 1117 / 612 345 678', phone)).toBe('[CARD NUMBER] / PHONE');
    // The end of the card is not the phone's trunk prefix.
    const short: KnownValue[] = [{ original: '5551 2345', masked: 'PHONE', field: 'Phone' }];
    expect(redact('4000 0025 0000 0003 5551 2345', short)).toBe('[CARD NUMBER] PHONE');
    expect(redact('4000 0000 0000 0002 2 91 03 2A 012 345 91')).toBe('[CARD NUMBER] [SSN]');
    expect(redact('BE86 5390 0000 2050 4111 1111 1111 1111')).toBe('[IBAN] [CARD NUMBER]');
  });

  it('takes a card a slash, a tab, two spaces or a bracket splits, run into a word, or beside a phone', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });

    expect(redact('Card 4111/1111/1111/1111')).toBe('Card [CARD NUMBER]');
    expect(redact('Card 4111  1111  1111  1111')).toBe('Card [CARD NUMBER]');
    expect(redact('4111\t1111\t1111\t1111')).toBe('[CARD NUMBER]');
    expect(redact('(4111) 1111 1111 1111')).toBe('[CARD NUMBER]');
    expect(redact('N\u00ba4111 1111 1111 1111')).toBe('N\u00ba[CARD NUMBER]');
    expect(redact('4111 1111 1111 1111 01-01-2032 628')).toBe('[CARD NUMBER] 01-01-2032 628');
    expect(redact('3782 822463 10005 01 2026 0822')).toBe('[CARD NUMBER] 01 2026 0822');
    expect(redact('4111 1111 1111 1111 123 5500 0000 0000 0004 456')).toBe(
      '[CARD NUMBER] 123 [CARD NUMBER] 456',
    );
    expect(redact('4111 1111 1111 1111 3782 822463 10005 5678')).toBe(
      '[CARD NUMBER] [CARD NUMBER] 5678',
    );
    // A phone the record does not hold stays as read beside the card, its own is replaced.
    expect(redact('4111 1111 1111 1111 0612345670')).toBe('[CARD NUMBER] 0612345670');
    expect(redact('4111 1111 1111 1111/04 98 76 54 32')).toBe('[CARD NUMBER]/+33639981234');
    // A row of years, and codes with as many digits, stay.
    for (const text of ['FY 2023 2024 2025 2026', '2024/1105/0001/0009', 'SKU-A4111111111111111']) {
      expect(redact(text), text).toBe(text);
    }
  });

  it('writes the token of what proved the number: a card that passes Luhn is never read again as a social security number', () => {
    const redact = (text: string): string =>
      redactShortText(text, { known: KNOWN, digest, length: 80 });
    // A test Amex has the shape of a French social security number without
    // its key: read again by a long text's shapes, it became "[SSN]".
    expect(redact('378282246310005')).toBe('[CARD NUMBER]');
    expect(redactText('378282246310005', { digest })).toBe('[SSN]');
    // After "IMEI", an American Express is a card still.
    expect(redact('IMEI 378282246310005')).toBe('IMEI [CARD NUMBER]');
    // An IMEI carries a Luhn check digit by construction: no card starts so.
    expect(redact('490154203237518')).toBe('490154203237518');
    expect(redact('IMEI 356938035643809')).toBe('IMEI 356938035643809');
    // A social security number whose key holds stays one.
    expect(redact('185057800608491')).toBe('[SSN]');
  });

  it('looks for no value the run empties, nor one of fewer than three characters', () => {
    // A state, a country and a city the run empties, a last name of two letters.
    const known: KnownValue[] = [
      { original: 'IT', masked: null },
      { original: 'OR', masked: '' },
      { original: 'Nice', masked: null },
      { original: 'Li', masked: 'Avery' },
    ];
    for (const text of ['Head of IT', 'VP of sales or marketing', 'Nice to meet', 'Li Wei']) {
      expect(redactShortText(text, { known, digest, length: 80 }), text).toBe(text);
    }
    // A field of two characters holding the code: written empty, it lost it.
    expect(redactShortText('IT', { known, digest, length: 2 })).toBe('IT');
    // What the rule keeps from: a long text's redaction takes each for the record's.
    expect(redactText('Head of IT', { known, digest })).toBe('Head of [REDACTED]');
  });

  it('looks for no placeholder a record holds for a name, whatever its case: Unknown, N/A, TBD, None', () => {
    // The same placeholder is typed in the name and in the other fields of
    // the record: read as the record's name, "Unknown" in its department
    // became the name the run drew, "Birchridge".
    const known: KnownValue[] = [
      { original: 'Unknown', masked: 'Birchridge' },
      { original: 'N/A', masked: 'Ashwood' },
      { original: 'tbd', masked: 'Hale' },
      { original: 'NONE', masked: 'Lane' },
    ];
    for (const text of ['Unknown', 'unknown department', 'N/A', 'n/a', 'TBD', 'None', 'none yet']) {
      expect(redactShortText(text, { known, digest, length: 80 }), text).toBe(text);
    }
    // Typed with a sign around it, the placeholder is one all the same.
    const signed: KnownValue[] = [
      { original: 'Unknown.', masked: 'Hale' },
      { original: '(unknown)', masked: 'Oak' },
      { original: '[[Unknown]]', masked: 'Lane' },
      { original: ' n/a ', masked: 'Ash' },
    ];
    for (const text of ['Unknown.', '(unknown)', '[[Unknown]]', 'n/a', 'Office (unknown)']) {
      expect(redactShortText(text, { known: signed, digest, length: 80 }), text).toBe(text);
    }
    // A name of the record beside them is still looked for.
    expect(
      redactShortText('Unknown, ask Martinez', {
        known: [...known, ...KNOWN],
        digest,
        length: 80,
      }),
    ).toBe('Unknown, ask Lane');
  });

  it('looks for no placeholder in French nor of the platform: Inconnu, Non renseigné, NC, [not provided], [[Unknown]]', () => {
    // Read as the record's name, "Inconnu" in "Client inconnu" became the
    // name the run drew for the record: "Client Birchridge".
    const known: KnownValue[] = [
      { original: 'Inconnu', masked: 'Birchridge' },
      { original: 'Non renseigné', masked: 'Ashwood' },
      // Typed in capitals, French drops the accent.
      { original: 'NON RENSEIGNE', masked: 'Ash' },
      { original: 'NC.', masked: 'Hale' },
      { original: '(N.C.)', masked: 'Fern' },
      { original: '[not provided]', masked: 'Lane' },
      { original: '[[Unknown]]', masked: 'Oak' },
      // Its feminine, and two more ways French says it was not given.
      { original: 'Inconnue', masked: 'Ashby' },
      { original: 'N/C', masked: 'Rowan' },
      { original: 'Non communiqué', masked: 'Thorne' },
    ];
    for (const text of [
      'Cliente inconnue',
      'N/C',
      'Statut n/c',
      'Non communiqué',
      'NON COMMUNIQUE',
      'Inconnu',
      'Client inconnu',
      'Non renseigné',
      'Service non renseigné',
      'NON RENSEIGNE',
      'NC.',
      'Statut nc.',
      'N.C.',
      '[not provided]',
      'Company not provided',
      '[[Unknown]]',
    ]) {
      expect(redactShortText(text, { known, digest, length: 80 }), text).toBe(text);
    }
    // A name of the record beside them is still looked for.
    expect(
      redactShortText('Client inconnu, voir Martinez', {
        known: [...known, ...KNOWN],
        digest,
        length: 80,
      }),
    ).toBe('Client inconnu, voir Lane');
    // A word that holds one is no placeholder: a name "Inconnue-Fabre" is looked for.
    expect(
      redactShortText('Mme Inconnue-Fabre', {
        known: [{ original: 'Inconnue-Fabre', masked: 'Lane' }],
        digest,
        length: 80,
      }),
    ).toBe('Mme Lane');
  });

  it('looks for a first name that is a common word beside the record’s last name alone: "Dean of Students" stays as read', () => {
    // A first name that is a common word, looked for alone, took "Dean of
    // Students" for the record's and wrote "Jordan of Students".
    const known: KnownValue[] = [
      { original: 'Dean', masked: 'Jordan', field: 'FirstName' },
      { original: 'Martinez', masked: 'Lane', field: 'LastName' },
    ];
    const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
    expect(redact('Dean of Students')).toBe('Dean of Students');
    expect(redact('Dean Martinez')).toBe('Jordan Lane');
    expect(redact('Dean Martinez, Dean of Students')).toBe('Jordan Lane, Dean of Students');
    // Either order, a middle name or initial between them, any case.
    expect(redact('MARTINEZ Dean')).toBe('Lane Jordan');
    expect(redact('Dean J. Martinez')).toBe('Jordan J. Lane');
    expect(redact('Dean James Martinez')).toBe('Jordan James Lane');
    // One sign between them, or a no-break space: an alias, a sorted name.
    expect(redact('Martinez, Dean')).toBe('Lane, Jordan');
    expect(redact('MARTINEZ, Dean')).toBe('Lane, Jordan');
    expect(redact('dean.martinez')).toBe('Jordan.Lane');
    expect(redact('Dean_Martinez')).toBe('Jordan_Lane');
    expect(redact('Dean-Martinez')).toBe('Jordan-Lane');
    expect(redact('Martinez/Dean')).toBe('Lane/Jordan');
    expect(redact('Dean\u00a0Martinez')).toBe('Jordan\u00a0Lane');
    // Two words at most between them, an initial of either case, a particle,
    // or a bracket: an alias, a name of several words.
    expect(redact('dean.j.martinez')).toBe('Jordan.j.Lane');
    expect(redact('Martinez (Dean)')).toBe('Lane (Jordan)');
    expect(redact('Dean (Martinez)')).toBe('Jordan (Lane)');
    expect(redact('Dean de Martinez')).toBe('Jordan de Lane');
    expect(redact('Dean van der Martinez')).toBe('Jordan van der Lane');
    expect(redact('Dean J. de Martinez')).toBe('Jordan J. de Lane');
    // Any other word in lower case between them is none of those.
    expect(redact('Dean and Martinez')).toBe('Dean and Lane');
    expect(redact('Dean of Martinez Hall')).toBe('Dean of Lane Hall');
    expect(redact('Martinez (Dean of Students)')).toBe('Lane (Dean of Students)');
    // After a sign, a word in lower case that follows makes it a title: it stays.
    expect(redact('Martinez, Dean of Students')).toBe('Lane, Dean of Students');
    expect(redact('Martinez - Dean of Students')).toBe('Lane - Dean of Students');
    // A field that holds the first name alone, a nickname: replaced.
    expect(redact('Dean')).toBe('Jordan');
    expect(redact('dean.')).toBe('Jordan.');
    expect(redact('Dear Dean')).toBe('Dear Jordan');
    expect(redact('Dean called about the quote')).toBe('Jordan called about the quote');
    expect(redact('The Dean called')).toBe('The Dean called');
    // The last name is looked for alone, as before.
    expect(redact('Ask Mr Martinez')).toBe('Ask Mr Lane');
    // A last name too short to be looked for still names the person beside a first name.
    const wei: KnownValue[] = [
      { original: 'Wei', masked: 'Avery', field: 'First_Name__c' },
      { original: 'Li', masked: 'Lane', field: 'Last_Name__c' },
    ];
    expect(redactShortText('Wei Li', { known: wei, digest, length: 80 })).toBe('Avery Li');
    // A last name of two words: the first name beside either of them names the person.
    const compound: KnownValue[] = [
      { original: 'Dean', masked: 'Jordan', field: 'FirstName' },
      { original: 'Martinez Garcia', masked: 'Lane', field: 'LastName' },
    ];
    expect(redactShortText('Dean Martinez', { known: compound, digest, length: 80 })).toBe(
      'Jordan Martinez',
    );
  });

  it('looks for a first name alone in a sentence, with its capital, where it says no other thing', () => {
    const known: KnownValue[] = [
      { original: 'Marie', masked: 'Avery', field: 'FirstName' },
      { original: 'Quenneville', masked: 'Lane', field: 'LastName' },
    ];
    const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
    expect(redact('Rappeler Marie demain')).toBe('Rappeler Avery demain');
    expect(redact('Marie a appelé')).toBe('Avery a appelé');
    expect(redact("Avis de MARIE, d'accord")).toBe("Avis de Avery, d'accord");
    expect(redact('Call Marie Monday, Marie Quenneville')).toBe('Call Avery Monday, Avery Lane');
    for (const text of [
      'elle se marie demain',
      'Rappeler Jean-Marie et Marie-Claude',
      'Livraison Sainte-Marie',
      'https://example.com/Marie',
    ]) {
      expect(redact(text), text).toBe(text);
    }
    // A middle name so too; never what a first name field holds for want of
    // one, nor a name of two letters.
    const alone = (field: string, original: string, text: string): string =>
      redactShortText(text, { known: [{ original, masked: 'Avery', field }], digest });
    expect(alone('MiddleName', 'Solène', 'Rappeler Solène')).toBe('Rappeler Avery');
    expect(alone('FirstName', 'Service', 'Le Service a appelé')).toBe('Le Service a appelé');
    expect(alone('FirstName', 'Al', 'Prix Al dente')).toBe('Prix Al dente');
  });

  it('follows the record’s first name through a text that has named them, in lower case too', () => {
    const read = (first: string, text: string): string =>
      redactShortText(text, {
        known: [{ original: first, masked: 'Alex', field: 'FirstName' }],
        digest: () => 'a'.repeat(64),
      });
    expect(read('Rémi', 'Spoke with Rémi. Close the rémi file.')).toBe(
      'Spoke with Alex. Close the Alex file.',
    );
    expect(read('Rémi', 'Close the rémi file.')).toBe('Close the rémi file.');
    expect(read('Mark', 'Call Mark. Please mark as done.')).toBe('Call Alex. Please mark as done.');
  });

  it('takes a compound name under each way of writing it, and neither of its halves', () => {
    const known: KnownValue[] = [
      { original: 'Jean-Pierre', masked: 'Avery', field: 'FirstName' },
      { original: 'Lefèvre-Dupré', masked: 'Lane', field: 'LastName' },
    ];
    const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
    for (const text of [
      'Dossier Jean-Pierre Lefèvre-Dupré',
      'Dossier Jean Pierre Lefèvre Dupré',
      'Dossier JEAN PIERRE LEFEVRE DUPRE',
      'Dossier jean pierre lefevre-dupre',
    ]) {
      expect(redact(text), text).toBe('Dossier Avery Lane');
    }
    expect(redact('LEFEVRE DUPRE, renouvellement')).toBe('Lane, renouvellement');
    expect(redact('Rappeler Jean Pierre demain')).toBe('Rappeler Avery demain');
    // A nickname, whole in its field.
    expect(redact('JEAN PIERRE')).toBe('Avery');
    expect(redact('jean pierre')).toBe('Avery');
    for (const text of ['Rappeler Jean demain', 'Voir Pierre et Paul', 'Résidence Dupré']) {
      expect(redact(text), text).toBe(text);
    }
    // Under a first name field of two words, as an org types it.
    const typed: KnownValue[] = [
      { original: 'Marie Claude', masked: 'Avery', field: 'FirstName' },
      { original: 'Roy', masked: 'Lane', field: 'LastName' },
    ];
    const read = (text: string): string => redactShortText(text, { known: typed, digest });
    expect(read('Rappel MARIE-CLAUDE ROY')).toBe('Rappel Avery Lane');
    expect(read('Rappel Marie-Claude')).toBe('Rappel Avery');
    expect(read('Rappel Claude')).toBe('Rappel Claude');
  });

  it('takes the first name beside a lower-case initial, and that of a couple written before or after their name', () => {
    const known: KnownValue[] = [
      { original: 'Dean', masked: 'Jordan', field: 'FirstName' },
      { original: 'Martinez', masked: 'Lane', field: 'LastName' },
    ];
    const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
    expect(redact('dean j martinez')).toBe('Jordan j Lane');
    expect(redact('martinez j dean')).toBe('Lane j Jordan');
    // A couple: another first name between them, joined by a word or a sign.
    expect(redact('Dean and Jane Martinez')).toBe('Jordan and Jane Lane');
    expect(redact('Dean & Jane Martinez - Mortgage')).toBe('Jordan & Jane Lane - Mortgage');
    expect(redact('Jane et Dean Martinez')).toBe('Jane et Jordan Lane');
    expect(redact('Dean und Anna Martinez')).toBe('Jordan und Anna Lane');
    expect(redact('Martinez, Dean and Jane')).toBe('Lane, Jordan and Jane');
    expect(redact('Martinez, Dean & Jane')).toBe('Lane, Jordan & Jane');
    // A title is none: a word in lower case after the join, or no join at all.
    for (const [text, expected] of [
      ['Martinez, Dean and lecturer', 'Lane, Dean and lecturer'],
      ['Martinez, Dean of Students', 'Lane, Dean of Students'],
      ['Dean of Arts and Jane Martinez', 'Dean of Arts and Jane Lane'],
      ['Dean and Martinez', 'Dean and Lane'],
      ['Dean and faculty, Martinez', 'Dean and faculty, Lane'],
    ]) {
      expect(redact(text), text).toBe(expected);
    }
  });

  it('looks for a middle name as for a first name: beside another of the record’s names, or alone in the field', () => {
    const known: KnownValue[] = [
      { original: 'Dean', masked: 'Jordan', field: 'FirstName' },
      { original: 'Rose', masked: 'Kim', field: 'MiddleName' },
      { original: 'Martinez', masked: 'Lane', field: 'LastName' },
    ];
    const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
    // Looked for alone, a common word took any text that holds it for the record's.
    expect(redact('Rose garden, 12 plants')).toBe('Rose garden, 12 plants');
    expect(redact('Dean of the Rose School')).toBe('Dean of the Rose School');
    expect(redact('Dean Rose Martinez')).toBe('Jordan Kim Lane');
    expect(redact('Martinez, Dean Rose')).toBe('Lane, Jordan Kim');
    expect(redact('Rose Martinez')).toBe('Kim Lane');
    // The first and the middle name side by side name the person without the last one.
    expect(redact('Call Dean Rose')).toBe('Call Jordan Kim');
    expect(redact('Rose')).toBe('Kim');
    // A custom field that holds one, of any role; one whose name says another word is looked for alone.
    const custom = (field: string): string =>
      redactShortText('Rose garden', {
        known: [{ original: 'Rose', masked: 'Kim', field }],
        digest,
        length: 80,
      });
    expect(custom('Contact_Middle_Name__c')).toBe('Rose garden');
    expect(custom('Middle_Name_Alias__c')).toBe('Kim garden');
  });

  it('takes a first or a middle name beside one of the record’s too short to be looked for: an initial, "Jo"', () => {
    const redactFor =
      (first: string, middle: string) =>
      (text: string): string =>
        redactShortText(text, {
          known: [
            { original: first, masked: 'Jordan', field: 'FirstName' },
            { original: middle, masked: 'Kim', field: 'MiddleName' },
            { original: 'Martinez', masked: 'Lane', field: 'LastName' },
          ],
          digest,
          length: 80,
        });
    // The usual middle name is an initial: with no last name beside them, it
    // names the person all the same.
    const initial = redactFor('Dean', 'J');
    expect(initial('Dean J.')).toBe('Jordan J.');
    expect(initial('Spoke with Dean J. today')).toBe('Spoke with Jordan J. today');
    expect(initial('dean.j')).toBe('Jordan.j');
    expect(initial('Dean J Martinez')).toBe('Jordan J Lane');
    expect(initial('Dean of Students')).toBe('Dean of Students');
    // An initial of someone else's.
    expect(initial('Dean K.')).toBe('Dean K.');
    const jo = redactFor('Jo', 'Grace');
    expect(jo('Call Jo Grace back')).toBe('Call Jo Kim back');
    expect(jo('Grace period of 10 days')).toBe('Grace period of 10 days');
    // A capital whose lower case is two characters, looked for as its field writes it.
    expect(redactFor('\u0130pek', 'J')('\u0130pek J.')).toBe('Jordan J.');
    // A placeholder typed for a middle name names no one.
    expect(redactFor('Dean', 'N/A')('Dean N/A')).toBe('Dean N/A');
  });

  it('takes a field for a first name by the words of its name, never one that names a last name too', () => {
    // "First" alone named the last name of a first applicant a first name: it
    // was looked for only beside one, and stayed whole in the text.
    const known: KnownValue[] = [
      { original: 'Dean', masked: 'Jordan', field: 'First_Applicant_First_Name__c' },
      { original: 'Martinez', masked: 'Lane', field: 'First_Applicant_Last_Name__c' },
      { original: 'Roe', masked: 'Hale', field: 'First_Borrower_Surname__c' },
      { original: 'Kowalski', masked: 'Ash', field: 'FirstName_LastName__c' },
    ];
    const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
    expect(redact('Loan of Dean Martinez')).toBe('Loan of Jordan Lane');
    expect(redact('Martinez')).toBe('Lane');
    expect(redact('Borrower Roe')).toBe('Borrower Hale');
    // Among other words: a text that is the value whole is replaced by another rule.
    expect(redact('File of Kowalski')).toBe('File of Ash');
    // A whole name in a field whose name says "first" and no first name: looked for alone.
    const contact: KnownValue[] = [
      { original: 'Dean Martinez', masked: 'Avery Lane', field: 'First_Contact_Name__c' },
    ];
    expect(redactShortText('Call Dean Martinez', { known: contact, digest, length: 80 })).toBe(
      'Call Avery Lane',
    );
    // A name of several words is looked for alone whatever its field says:
    // a list of the words of a name is never whole, and "Patronyme",
    // "Achternaam" or "LN" left a whole name to the rule of a first name.
    for (const field of [
      'Prenom_Patronyme__c',
      'Vorname_Achternaam__c',
      'FirstName_LN__c',
      'Prenom__c',
    ]) {
      const whole: KnownValue[] = [{ original: 'Dean Martinez', masked: 'Avery Lane', field }];
      expect(
        redactShortText('Dossier Dean Martinez - sinistre 2024', {
          known: whole,
          digest,
          length: 80,
        }),
        field,
      ).toBe('Dossier Avery Lane - sinistre 2024');
    }
    // A field is a first name only where what its name says besides the
    // first name is known to say no name: a word no list knows, "Patronyme",
    // "LN", "Alias", left a last name of one word to the rule of a first name.
    for (const field of [
      'Prenom_Patronyme__c',
      'FirstName_LN__c',
      'Vorname_Achternaam__c',
      'Patronyme_Prenom__c',
      'Prenom_NJF__c',
      'Vorname_Familie__c',
      'FirstName_Alias__c',
      // A letter alone, N for nom or Nachname, S for surname: no plural.
      'Prenom_N__c',
      'N_Prenom__c',
      'PrenomN__c',
      'Prenom_N__pc',
      'Vorname_N__c',
      'VornameN__c',
      'FirstName_S__c',
      'First_Name_S__c',
      'S_FirstName__c',
      'FirstName_N__c',
      'prenomsnom__c',
      'Voornaam_Achternaam__c',
      'Achternaam__c',
    ]) {
      expect(isFirstNameField(field), field).toBe(false);
      for (const [text, value] of [
        ['Dossier Martinez - 2024', 'Martinez'],
        ['Dossier Martinez-Dean - 2024', 'Martinez-Dean'],
        ["File of O'Brien - 2024", "O'Brien"],
        ['档案 王小明 - 2024', '王小明'],
      ]) {
        const one: KnownValue[] = [{ original: value, masked: 'Lane', field }];
        expect(redactShortText(text, { known: one, digest, length: 80 }), `${field} ${value}`).toBe(
          text.replace(value, 'Lane'),
        );
      }
    }
    // The cost: a first name of such a field is looked for alone, as in 1.90.0.
    expect(
      redactShortText('Dean of Students', {
        known: [{ original: 'Dean', masked: 'Jordan', field: 'FirstName_Alias__c' }],
        digest,
        length: 80,
      }),
    ).toBe('Jordan of Students');
    // A role, an ordinal, a number, a namespace or a plural beside the first
    // name says no name: the field is one, and "Dean of Students" stays.
    for (const field of [
      'FirstName',
      'First_Name__c',
      'Prenom__c',
      'Customer_First_Name__c',
      'CustomerFirstName__c',
      'Kunde_Vorname__c',
      'Prenom_Conjoint__c',
      'First_Applicant_First_Name__c',
      'Contact2_First_Name__c',
      'acme__First_Name__c',
      'Vornamen__c',
      'Prenoms__c',
      'FirstNames__c',
      'PRENOMS__c',
      'Voornaam__c',
      'Klant_Voornaam__c',
      'Voornamen__c',
    ]) {
      expect(isFirstNameField(field), field).toBe(true);
      const named: KnownValue[] = [
        { original: 'Dean', masked: 'Jordan', field },
        { original: 'Martinez', masked: 'Lane', field: 'LastName' },
      ];
      expect(redactShortText('Dean of Students', { known: named, digest, length: 80 }), field).toBe(
        'Dean of Students',
      );
    }
    // A field whose name runs a Vorname into a Name is no first name: the
    // plural of "Vornamen" took the N of "Name".
    for (const field of ['VornameName__c', 'Kunde_VornameName__c']) {
      expect(isFirstNameField(field), field).toBe(false);
      const one: KnownValue[] = [{ original: 'Martinez', masked: 'Lane', field }];
      expect(redactShortText('Ask Martinez', { known: one, digest, length: 80 }), field).toBe(
        'Ask Lane',
      );
    }
    expect(isFirstNameField('Vornamen__c')).toBe(true);
    expect(isFirstNameField('Prenoms__c')).toBe(true);
    // Said all the same, whoever's it is: what a made-up value is drawn as.
    for (const field of ['FirstName', 'Patient_First_Name__c', 'Vorname__c', 'Prénom__c']) {
      expect(saysFirstName(field), field).toBe(true);
    }
    for (const field of ['LastName', 'First_Contact_Name__c', 'Name']) {
      expect(saysFirstName(field), field).toBe(false);
    }
    // A whole name in a field whose name says a prénom or a Vorname and a name
    // besides: read as a first name, it stayed whole in the text.
    for (const field of [
      'Nom_Prenom__c',
      'Prenom_Nom__c',
      'NomPrenom__c',
      'Nom_et_Prenom__c',
      'Prenom_Nom_De_Famille__c',
      'Prenom_Sobrenome__c',
      'Vorname_Name__c',
      'First_Name_Family_Name__c',
      'GivenName_FamilyName__c',
      'Full_Name_First__c',
    ]) {
      const whole: KnownValue[] = [{ original: 'Martinez Dean', masked: 'Avery Lane', field }];
      expect(
        redactShortText('Dossier Martinez Dean - sinistre 2024', {
          known: whole,
          digest,
          length: 80,
        }),
        field,
      ).toBe('Dossier Avery Lane - sinistre 2024');
      expect(isFirstNameField(field), field).toBe(false);
    }
    // Its first name, a given name, a prénom or a Vorname is one.
    for (const field of [
      'FirstName',
      'CustomerFirstName__c',
      'Given_Name__c',
      'Prenom__c',
      'Vorname__c',
    ]) {
      const named: KnownValue[] = [
        { original: 'Dean', masked: 'Jordan', field },
        { original: 'Martinez', masked: 'Lane', field: 'LastName' },
      ];
      expect(redactShortText('Dean of Students', { known: named, digest, length: 80 }), field).toBe(
        'Dean of Students',
      );
      expect(isFirstNameField(field), field).toBe(true);
    }
  });

  it('leaves in a one-line text the word that differs from the last name by its accents', () => {
    const known: KnownValue[] = [{ original: 'Côté', masked: 'Birch', field: 'LastName' }];
    const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
    for (const text of ["Voyage en Côte d'Ivoire", "Livraison Côte d'Azur", 'Côte-des-Neiges']) {
      expect(redact(text), text).toBe(text);
    }
    expect(redact('Dossier COTE')).toBe('Dossier Birch');
  });

  it('reads the first name a person prefers, uses or bears by law as a first name of theirs', () => {
    for (const field of [
      'Preferred_First_Name__c',
      'PreferredFirstName__c',
      'Legal_First_Name__c',
      'Usual_First_Name__c',
      'Given_First_Name__c',
      'Prenom_usuel__c',
      'Prenom_d_usage__c',
      'PrenomUsage__c',
      'FirstNameLocal',
      'Contact_Preferred_First_Name__c',
    ]) {
      expect(isFirstNameField(field), field).toBe(true);
      expect(isOtherFirstNameField(field), field).toBe(true);
      const known: KnownValue[] = [
        { original: 'Dean', masked: 'Jordan', field },
        { original: 'Martinez', masked: 'Lane', field: 'LastName' },
      ];
      const redact = (text: string): string => redactShortText(text, { known, digest, length: 80 });
      expect(redact('Dean of Students'), field).toBe('Dean of Students');
      expect(redact('Dean Martinez'), field).toBe('Jordan Lane');
    }
    // Their plain first name, someone else's, and a last name: none of them.
    for (const field of [
      'FirstName',
      'Given_Name__c',
      'Prenom__c',
      'Customer_First_Name__c',
      'Prenom_Conjoint__c',
      'Spouse_First_Name__c',
      'Preferred_Last_Name__c',
      'Legal_Name__c',
      'Prenom_Nom_d_usage__c',
      'Prenom_usage_Patronyme__c',
    ]) {
      expect(isOtherFirstNameField(field), field).toBe(false);
    }
  });

  it("takes out a preferred, legal, informal, local or spouse's first name standing alone", () => {
    // Read as the record's plain first name, it stayed in the text wherever
    // no other name of the record stood beside it.
    for (const field of [
      'FirstNameLocal',
      'Preferred_First_Name__c',
      'Legal_First_Name__c',
      'Informal_First_Name__c',
      'Spouse_First_Name__c',
    ]) {
      expect(
        redactShortText('Call Maggie before noon', {
          known: [
            { original: 'Maggie', masked: 'Jordan', field },
            { original: 'Martinez', masked: 'Lane', field: 'LastName' },
          ],
          digest,
          length: 80,
        }),
        field,
      ).toBe('Call Jordan before noon');
    }
  });

  it('still takes a value alone where it does not say which field it came from', () => {
    // A value given without its field is looked for as before 1.91.0.
    const known: KnownValue[] = [
      { original: 'Dean', masked: 'Jordan' },
      { original: 'Art', masked: 'Frankie' },
    ];
    expect(redactShortText('Dean of Students', { known, digest, length: 80 })).toBe(
      'Jordan of Students',
    );
    expect(redactShortText('Art Director', { known, digest, length: 80 })).toBe('Frankie Director');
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

describe('redactShortText, over the tags of a line', () => {
  const names = new RunNames();
  for (const [n, [first, last, madeFirst, madeLast]] of [
    ['Astrid', 'Lindqvist', 'Nora', 'Keller'],
    ['Dean', 'Rand', 'Ines', 'Ashbury'],
  ].entries()) {
    names.addPerson({ id: `00300000000000${n}AAA`, first, last }, () => ({
      first: madeFirst,
      last: madeLast,
    }));
  }
  const known: KnownValue[] = [
    { original: 'Dean', masked: 'Jordan', field: 'FirstName' },
    { original: '06 12 34 56 78', masked: '+33639981234', field: 'Phone' },
  ];
  const redacted = (text: string): string =>
    redactShortText(text, { known, names: names.around({}), digest });

  it.each([
    ['Vu <b>Astrid</b> Lindqvist hier', 'Vu <b>Nora</b> Keller hier'],
    ['Astrid Lind<i>qvist</i>', 'Nora Keller<i></i>'],
    ['Mme <b>Lindqvist</b> et Astrid <i>Lindqvist</i>', 'Mme <b>Keller</b> et Nora <i>Keller</i>'],
    ["'<b>Dr</b> Lindqvist' a dit", "'<b>Dr</b> Keller' a dit"],
    ['Lindqvist,.Astrid<br>', 'Keller,.Nora<br>'],
    ['<p><b>Dean</b></p>', '<p><b>Jordan</b></p>'],
    ['06 12 <b>34 56 78</b>', '+33639981234<b></b>'],
    ['<p>Tel</p><p>Astrid Lindqvist</p>', '<p>Tel</p><p>Nora Keller</p>'],
    // Beside a label a tag alone parts from it, and one a tag cuts there.
    ['<b>Contact</b>Astrid <i>Lindqvist</i>', '<b>Contact</b>Nora <i>Keller</i>'],
    ['<b>Contact</b>As<i>trid</i> Lind<i>qvist</i>', '<b>Contact</b>Nora<i></i> Keller<i></i>'],
    [
      '<b>Contact</b>Astrid Lind<i>qvist</i><b>Tel</b>',
      '<b>Contact</b>Nora Keller<i></i><b>Tel</b>',
    ],
    // Over a comment, and in the tags a mail program adds.
    ['Astrid<!-- a --> Lindqvist', 'Nora<!-- a --> Keller'],
    ['<label>Astrid</label> <o:p>Lindqvist</o:p>', '<label>Nora</label> <o:p>Keller</o:p>'],
    ['<!-- Astrid Lindqvist -->Tel', '<!-- Nora Keller -->Tel'],
    // What an entity writes between brackets, or a mail program without it, is no tag.
    ['Fwd &lt;Lindqvist Astrid&gt;', 'Fwd &lt;Keller Nora&gt;'],
    ['Fwd <Astrid Lindqvist> hier', 'Fwd <Nora Keller> hier'],
    ['Fwd <a Lindqvist Astrid>', 'Fwd <a Keller Nora>'],
  ])('replaces the name of someone in %s', (text, expected) => {
    expect(redacted(text)).toBe(expected);
  });

  it('replaces a value of the record that a tag cuts right beside a label', () => {
    const own: KnownValue[] = [{ original: 'Quorvath', masked: 'Ashfield', field: 'LastName' }];
    const text = '<b>Contact</b>Quor<i>vath</i><b>Tel</b>';
    const written = '<b>Contact</b>Ashfield<i></i><b>Tel</b>';
    expect(redactShortText(text, { known: own, digest })).toBe(written);
    expect(redactShortText(text, { known: own, names: names.around({}), digest })).toBe(written);
  });

  it.each([
    '<b>Dean</b> of Students',
    '<p>Astrid</p><p>Lindqvist</p>',
    'Lot 7004 <b>5123</b> 4509 1122',
    '<b>12</b> 99 56 71',
    'x < y > z <br/> <3',
  ])('leaves as it is %s', (text) => {
    expect(redacted(text)).toBe(text);
  });
});
