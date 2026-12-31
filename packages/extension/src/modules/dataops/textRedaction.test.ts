import { createHmac } from 'node:crypto';

import { describe, it, expect } from 'vitest';

import { cpuTimer } from '../../test/cpuTime.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import {
  REDACTED_DETECTOR_PATTERNS,
  REDACTION_TOKENS,
  REDACTED_VALUE_TOKEN,
  RECORD_ID_TOKEN,
  isContactPointValue,
  joinedOnALine,
  knownValuesLeftIn,
  linesReadIn,
  redactText,
  withinLength,
} from './textRedaction.js';
import type { KnownValue } from './textRedaction.js';

/** A digest keyed as a run keys its own, under a key of the test's. */
function keyed(key: string): (input: string) => string {
  return (input) => createHmac('sha256', key).update(input).digest('hex');
}

const digest = keyed('run-key');

/** A contact's own values, and what the run writes over them in its other fields. */
const CONTACT: readonly KnownValue[] = [
  { original: 'Jean', masked: 'Alex' },
  { original: 'Dupont', masked: 'Ashbury' },
  { original: 'jean.dupont@mail.test', masked: 'alex.ashbury.ab12@example.invalid' },
  { original: '+33 6 12 34 56 78', masked: '*************5678' },
];

describe('redactText', () => {
  it('replaces the name, the address and the phone of the record, and leaves the rest of the text', () => {
    const text =
      'Call Jean Dupont at jean.dupont@mail.test or 06 12 34 56 78 before Friday. ' +
      'He prefers mornings.';

    const redacted = redactText(text, { known: CONTACT, digest });

    expect(redacted).toBe(
      'Call Alex Ashbury at alex.ashbury.ab12@example.invalid or *************5678 before Friday. ' +
        'He prefers mornings.',
    );
  });

  it('gives an address the record does not hold one under example.invalid, the same under the same key', () => {
    const text = 'Copy sent to claire.martin@mail.test and CLAIRE.MARTIN@mail.test.';

    const once = redactText(text, { digest });
    const again = redactText(text, { digest });
    const otherKey = redactText(text, { digest: keyed('another-run') });

    expect(once).toMatch(
      /^Copy sent to redacted-[0-9a-f]{8}@example\.invalid and redacted-[0-9a-f]{8}@example\.invalid\.$/,
    );
    const [first, second] = once.match(/redacted-[0-9a-f]{8}@example\.invalid/g) ?? [];
    // One person is one address, whatever the case it was written in.
    expect(second).toBe(first);
    expect(again).toBe(once);
    expect(otherKey).not.toBe(once);
    expect(once).not.toContain('claire');
  });

  it('gives a phone number the record does not hold one of the range kept for fiction', () => {
    const redacted = redactText(
      'Mobile: +44 7700 900123, office (555) 010-4477, home 0698765432.',
      {
        digest,
      },
    );

    expect(redacted).toMatch(
      /^Mobile: \+3363998\d{4}, office \+3363998\d{4}, home \+3363998\d{4}\.$/,
    );
  });

  it('turns an IBAN, a card number, a social security number and an account number into fixed tokens', () => {
    const text = [
      'IBAN FR76 3000 6000 0112 3456 7890 189, or DE89370400440532013000.',
      'Card 4111 1111 1111 1111 expired.',
      'SSN 123-45-6789; NIR 1 84 12 76 451 089 46 and 2 91 03 2A 012 345 67.',
      'Account number: 00012345 at the branch.',
    ].join('\n');

    const redacted = redactText(text, { digest });

    expect(redacted).toBe(
      [
        `IBAN ${REDACTION_TOKENS.iban}, or ${REDACTION_TOKENS.iban}.`,
        `Card ${REDACTION_TOKENS.card} expired.`,
        `SSN ${REDACTION_TOKENS.ssn}; NIR ${REDACTION_TOKENS.ssn} and ${REDACTION_TOKENS.ssn}.`,
        `Account number: ${REDACTION_TOKENS.account} at the branch.`,
      ].join('\n'),
    );
  });

  it('never leaves a card whose groups mix signs, or that a date or a word follows', () => {
    // Read with the date's digits as eighteen that fail Luhn, the card became
    // an account number, and took the date's month with it.
    expect(redactText('4111-1111 1111.1111', { digest })).toBe(REDACTION_TOKENS.card);
    expect(redactText('Card 4111 1111 1111 1111, exp 12/27', { digest })).toBe(
      `Card ${REDACTION_TOKENS.card}, exp 12/27`,
    );
    for (const [text, expected] of [
      ['Card 4111 1111 1111 1111 12/27', 'Card [CARD NUMBER] 12/27'],
      ['Card 4111 1111 1111 1111 12/2027 on file', 'Card [CARD NUMBER] 12/2027 on file'],
      ['Card 4111 1111 1111 1111 2027', 'Card [CARD NUMBER] 2027'],
      ['Exp 12/27 4111 1111 1111 1111', 'Exp 12/27 [CARD NUMBER]'],
      ['Amex 3782 822463 10005 12/27', 'Amex [CARD NUMBER] 12/27'],
      // A cryptogram, or a few digits that are no date, go with the card.
      ['Card 4111 1111 1111 1111 1227 123, thanks', 'Card [CARD NUMBER], thanks'],
      ['Card 4111 1111 1111 1111 12 2027 123', 'Card [CARD NUMBER]'],
      ['Amex 3782 822463 10005 01 2026 0822', 'Amex [CARD NUMBER]'],
      ['Card 4111 1111 1111 1111 12345', 'Card [CARD NUMBER]'],
      ['Ref 12345 4111 1111 1111 1111', 'Ref [CARD NUMBER]'],
      ['Paid 4111111111111111EUR today', 'Paid [CARD NUMBER]EUR today'],
      ['Paid 4111 1111 1111 1111EUR today', 'Paid [CARD NUMBER]EUR today'],
      ['Card 4111111111111111expires 12/27', 'Card [CARD NUMBER]expires 12/27'],
      ['Serial 4111111111111111A7B2', 'Serial 4111111111111111A7B2'],
      // Named an account's, it takes the account's token.
      ['Account number: 4111 1111 1111 1111', 'Account number: [ACCOUNT NUMBER]'],
    ]) {
      expect(redactText(text, { digest }), text).toBe(expected);
    }
  });

  it('writes a card for one in uneven groups, an Amex’s or one the text says a card, never a made-up phone', () => {
    for (const [text, expected] of [
      ['Amex 378282 246310005', 'Amex [CARD NUMBER]'],
      ['378-282-246-310-005', '[CARD NUMBER]'],
      ['Paid 378282 246310005 today', 'Paid [CARD NUMBER] today'],
      ['Card 411111 1111111111, exp 12/27', 'Card [CARD NUMBER], exp 12/27'],
      ['Visa: 41111111 11111111', 'Visa: [CARD NUMBER]'],
    ]) {
      expect(redactText(text, { digest }), text).toBe(expected);
    }
    // Two numbers side by side, digits that fail Luhn, and those no Amex starts
    // with keep what they were read as: a phone, a longer number, a device's.
    for (const text of [
      'Card: 20241105 0001234509',
      'Paid 411111 1111111111 today',
      'Amex 378282 246310006',
      'Seen 35 693803 564380 9 twice',
      'IMEI 35 693803 564380 9',
    ]) {
      expect(redactText(text, { digest }), text).not.toContain('[CARD NUMBER]');
    }
  });

  it('never leaves a card whose groups a slash, a tab, two spaces or a bracket split, or that is run into a word', () => {
    for (const card of [
      '4111/1111/1111/1111',
      '4111  1111  1111  1111',
      '4111\t1111\t1111\t1111',
      '4111\u20131111\u20131111\u20131111',
      '(4111) 1111 1111 1111',
    ]) {
      expect(redactText(`Card ${card} on file`, { digest }), card).toBe(
        'Card [CARD NUMBER] on file',
      );
    }
    expect(redactText('N\u00ba4111 1111 1111 1111', { digest })).toBe('N\u00ba[CARD NUMBER]');
    expect(
      redactText('<p>CB4111&nbsp;&nbsp;1111&nbsp;&nbsp;1111&nbsp;&nbsp;1111</p>', { digest }),
    ).toBe('<p>CB[CARD NUMBER]</p>');
    // In a link, the digits are the link's.
    const link = 'See https://pay.example.org/r/4111/1111/1111/1111 for it';
    expect(redactText(link, { digest })).toBe(link);
  });

  it('takes the phone written beside a card for a phone, the record’s own or another', () => {
    expect(redactText('Card 4111 1111 1111 1111 06 12 34 56 78', { known: CONTACT, digest })).toBe(
      'Card [CARD NUMBER] *************5678',
    );
    expect(redactText('Card 4111 1111 1111 1111 0698765432', { digest })).toMatch(
      /^Card \[CARD NUMBER\] \+3363998\d{4}$/,
    );
    expect(redactText('Card 4111  1111  1111  1111 0698765432', { digest })).toMatch(
      /^Card \[CARD NUMBER\] \+3363998\d{4}$/,
    );
    expect(redactText('Card 4111/1111/1111/1111/06/12/34/56/78', { known: CONTACT, digest })).toBe(
      'Card [CARD NUMBER]/*************5678',
    );
  });

  it('reads the phone or the card written after an IBAN apart from its last group', () => {
    // Read as one number from the IBAN's last group on, "606 06 98 76 54 32"
    // went with the IBAN, and the phone stayed in clear.
    const iban = 'FR14 2004 1010 0505 0001 3M02 606';

    expect(redactText(`IBAN ${iban} 06 98 76 54 32`, { digest })).toMatch(
      /^IBAN \[IBAN\] \+3363998\d{4}$/,
    );
    expect(redactText(`${iban} 06 12 34 56 78`, { known: CONTACT, digest })).toBe(
      '[IBAN] *************5678',
    );
    expect(redactText(`${iban} 4111 1111 1111 1111`, { digest })).toBe('[IBAN] [CARD NUMBER]');
    expect(redactText('123-45-6789 4111 1111 1111 1111', { digest })).toBe('[SSN] [CARD NUMBER]');
  });

  it('reads a US social security number apart from the number a space before or after it', () => {
    // Read as one, "2027 123-45-6789" became a phone made up, and
    // "123-45-6789 0612345678", nineteen digits, an account's.
    expect(redactText('SSN 2027 123-45-6789 on file', { digest })).toBe('SSN 2027 [SSN] on file');
    expect(redactText('123-45-6789 (0612345678)', { known: CONTACT, digest })).toBe(
      '[SSN] (*************5678)',
    );
    expect(redactText('123-45-6789 0612345678', { known: CONTACT, digest })).toBe(
      '[SSN] *************5678',
    );
    // Joined by a hyphen or a dot to other digits, it is a part of their reference.
    for (const text of ['Lot 1-123-45-6789-20241105123', 'Ref 2.123-45-6789.20241105123']) {
      expect(redactText(text, { digest }), text).not.toContain('[SSN]');
    }
  });

  it('leaves a row of years, which pass Luhn as a card does or count as many digits as a phone', () => {
    for (const text of ['Budgets 2023 2024 2025 2026 validés', 'Seasons 2024-2025-2026 played']) {
      expect(redactText(text, { digest }), text).toBe(text);
    }
    // Two groups of four alone may be a phone of eight digits.
    expect(redactText('Ring 2012 2034', { digest })).toMatch(/^Ring \+3363998\d{4}$/);
  });

  it('leaves a part number shaped like an IBAN whose check fails, as a sample case’s subject holds one', () => {
    const text = 'Generator GC5060KW2B77810X4 overheating, see GC5060 manual.';

    expect(redactText(text, { digest })).toBe(text);
  });

  it('takes out an IBAN where its country says it ends, and leaves the word written after it', () => {
    expect(redactText('Pay BE68 5390 0754 7034 THEN call back.', { digest })).toBe(
      `Pay ${REDACTION_TOKENS.iban} THEN call back.`,
    );
  });

  it('leaves dates, years, amounts, short numbers and record ids as they are', () => {
    const text =
      'Renewed on 2024-01-15 (15.01.2024) for 2023-2024: 3 seats, order 4521, ' +
      '1 250 000 EUR, case 00001234, record 0035g00000AbCdEFGHI.';

    expect(redactText(text, { digest })).toBe(text);
  });

  it('leaves digits run together after a word that names a code: an order, a ticket, a tracking number', () => {
    for (const text of [
      'La commande 7004512345 est partie hier.',
      'Order no. 7004512345 was shipped.',
      'Ticket #5551234567: no answer since Monday.',
      'Kundennummer: 7004512345, bitte prüfen.',
      'Colis 123456789012 remis au voisin.',
      'Commande&nbsp;7004512345',
      'Your reference is 7004512345.',
    ]) {
      expect(redactText(text, { known: CONTACT, digest })).toBe(text);
    }
  });

  it('still takes for a phone the digits run together no such word stands right before', () => {
    for (const text of [
      'Tel 7004512345',
      '7004512345',
      'Rappeler au 7004512345 demain.',
      // The word says something else stands before the number.
      'Commande : tel 7004512345',
      'La commande est prête, rappeler 7004512345',
      // Written as a phone is, by its country code, its groups or its one zero.
      'Commande +33 7 00 45 12 34',
      'Commande 700 451 2345',
      'Pour toute commande : 0698765432',
      'Auftrag 01711234567',
    ]) {
      const redacted = redactText(text, { known: CONTACT, digest });
      expect(redacted).toMatch(/\+3363998\d{4}/);
      expect(redacted).not.toMatch(/7004512345|700 451 2345|0698765432|01711234567/);
    }
  });

  it('takes the record’s own phone after such a word, and a card or an account there for what it is', () => {
    const known = [{ original: '700 451 2345', masked: '+33639980199' }];
    expect(redactText('commande 7004512345', { known, digest })).toBe('commande +33639980199');
    expect(redactText('Order 4111111111111111', { digest })).toBe('Order [CARD NUMBER]');
    expect(redactText('Account no. 7004512345', { digest })).toBe('Account no. [ACCOUNT NUMBER]');
  });

  it('leaves an IMEI and a SIRET their words name, and takes any other number that long for what it may be', () => {
    for (const text of [
      'Phone lost, IMEI 356938035643809, SIM blocked.',
      'IMEI: 490154203237518',
      'Vendor SIRET 73282932000074 checked',
      'SIRET n° 732 829 320 00074.',
    ]) {
      expect(redactText(text, { digest }), text).toBe(text);
    }
    // After the same words, a number that is none of theirs is masked still.
    expect(redactText('IMEI 4111 1111 1111 1111', { digest })).toBe('IMEI [CARD NUMBER]');
    expect(redactText('SIRET 4111111111111111', { digest })).toBe('SIRET [CARD NUMBER]');
    expect(redactText('IBAN: 4111111111111111', { digest })).toBe('IBAN: [IBAN]');
    // Passes Luhn, and no card starts so: a long number, as any other.
    expect(redactText('Paid with 1000200030004000', { digest })).toBe('Paid with [ACCOUNT NUMBER]');
    // Two numbers, a slash between them, though their digits pass Luhn as one card.
    expect(redactText('5500 0012 / 3400 0000', { digest })).toMatch(
      /^\+3363998\d{4} \/ \+3363998\d{4}$/,
    );
  });

  it('leaves the numbers of a link, which are not a phone', () => {
    const text = 'See https://docs.example.org/kb/12345678?rev=20240115 for the steps.';

    expect(redactText(text, { digest })).toBe(text);
  });

  it('replaces the web address the run empties on the record, however it is written', () => {
    const site = { original: 'https://www.acme.example', masked: null };
    const text =
      '<p>See <a href="http://acme.example/">acme.example</a>, https://shop.acme.example.</p>';

    expect(redactText(text, { known: [site], addresses: [site], digest })).toBe(
      '<p>See <a href="[REDACTED]">[REDACTED]</a>, https://shop.acme.example.</p>',
    );
    // A masking that names no address the run empties looks for the value as written.
    expect(redactText(text, { known: [site], digest })).toBe(text);
  });

  it('finds a name of several words with a space or a hyphen, without its accents and in any case, never by one of them', () => {
    const known: KnownValue[] = [
      { original: 'Jean-Pierre', masked: 'Alex', field: 'FirstName' },
      { original: 'Lefèvre Dupré', masked: 'Ashbury', field: 'LastName' },
    ];
    const redact = (text: string): string => redactText(text, { known, digest });
    for (const text of [
      'Call Jean-Pierre Lefèvre Dupré today',
      'Call Jean Pierre Lefèvre-Dupré today',
      'Call JEAN PIERRE LEFEVRE-DUPRE today',
      'Call jean pierre lefevre dupre today',
      'Call Jean\u00a0Pierre Lefevre\u2011Dupre today',
    ]) {
      expect(redact(text), text).toBe('Call Alex Ashbury today');
    }
    expect(redact('<p>Call JEAN PIERRE</p>')).toBe('<p>Call Alex</p>');
    for (const text of ['Jean called Pierre', 'Mme Dupré, not Lefèvre', 'Jean, Pierre et Paul']) {
      expect(redact(text), text).toBe(text);
    }
    expect(knownValuesLeftIn('JEAN PIERRE called', known)).toEqual([known[0]]);
    expect(knownValuesLeftIn('Pierre called', known)).toEqual([]);
  });

  it('finds a name of one word without its accents under a capital, and leaves the word of the language', () => {
    const known: KnownValue[] = [{ original: 'Côté', masked: 'Ashbury', field: 'LastName' }];
    expect(redactText('Dossier COTE, Mme Cote, m. côté', { known, digest })).toBe(
      'Dossier Ashbury, Mme Ashbury, m. Ashbury',
    );
    expect(redactText('La cote du titre', { known, digest })).toBe('La cote du titre');
  });

  it('matches the record’s values as whole words, whatever their case', () => {
    const redacted = redactText('JEAN called; Jeanne did not. dupont-free is not Dupont.', {
      known: CONTACT,
      digest,
    });

    expect(redacted).toBe('Alex called; Jeanne did not. Ashbury-free is not Ashbury.');
  });

  it('finds the record’s phone in another layout by its digits', () => {
    const redacted = redactText('Reached him on 0612345678 and on +33 (0)6 12 34 56 78.', {
      known: CONTACT,
      digest,
    });

    expect(redacted).toBe('Reached him on *************5678 and on *************5678.');
  });

  it('reads a no-break, a narrow or a thin space as a space and a no-break hyphen as a hyphen, as a page copied from the web writes them', () => {
    const nbsp = (groups: string): string => groups.replace(/ /g, '\u00a0');
    const narrow = (groups: string): string => groups.replace(/ /g, '\u202f');

    expect(
      redactText(`Appeler le ${nbsp('06 12 34 56 78')} demain`, { known: CONTACT, digest }),
    ).toBe('Appeler le *************5678 demain');
    expect(redactText(`Mobile ${narrow('06 12 34 56 78')}`, { known: CONTACT, digest })).toBe(
      'Mobile *************5678',
    );
    expect(redactText('Fixe 06\u201112\u201134\u201156\u201178', { known: CONTACT, digest })).toBe(
      'Fixe *************5678',
    );
    expect(redactText(`Portable ${nbsp('+33 7 98 76 54 32')}`, { digest })).toMatch(
      /^Portable \+3363998\d{4}$/,
    );
    expect(
      redactText(
        `IBAN ${nbsp('FR14 2004 1010 0505 0001 3M02 606')}, NIR ${nbsp('1 84 12 76 451 089 46')}, ` +
          `carte ${narrow('4111 1111 1111 1111')}, Tel.\u2009${'01\u200923\u200945\u200967\u200989'}.`,
        { digest },
      ),
    ).toMatch(
      new RegExp(
        `^IBAN \\${REDACTION_TOKENS.iban}, NIR \\${REDACTION_TOKENS.ssn}, ` +
          `carte \\${REDACTION_TOKENS.card}, Tel\\.\u2009\\+3363998\\d{4}\\.$`,
      ),
    );
    // What stands around what it replaces keeps its no-break spaces.
    expect(
      redactText('Rappel\u00a0: 06\u00a012\u00a034\u00a056\u00a078\u00a0!', {
        known: CONTACT,
        digest,
      }),
    ).toBe('Rappel\u00a0: *************5678\u00a0!');
  });

  it('leaves an amount whose thousands a no-break or a thin space splits, as French typography writes one', () => {
    for (const text of [
      'Budget de 12\u00a0500\u00a0000\u00a0€ validé',
      'Budget de 12\u202f500\u202f000\u202f€ validé',
      'Budget of 125\u2009000\u2009000 EUR',
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toBe(text);
    }
  });

  it('leaves an amount of eight digits or more beside its currency, whatever splits its thousands', () => {
    // Read as a phone number, the amount of a deal became one of the range
    // kept for fiction: "+33639982823 EUR".
    for (const text of [
      'Budget 12 500 000 EUR validé',
      'Budget de 12 500 000 € validé',
      'Marge 12 500 000,00 € HT',
      'Umsatz 12.500.000 EUR',
      'Umsatz 12.500.000,00 € netto',
      'Revenue $12 500 000, up from $10 000 000',
      'Revenue US$12 500 000, C$ 12 500 000',
      'EUR 12 500 000 signed',
      'Valued at 1 250 000 000 dollars',
      'Valued at 12 500 000.00 USD.',
      'Perte de -12 500 000 euros',
      'Investi 12 500 000 k€',
      'Omsetning 12 500 000 kr',
      '<p>Budget <b>12 500 000&nbsp;&euro;</b></p>',
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toBe(text);
    }
  });

  it('takes digits in groups of three for a phone where no currency is theirs, the record’s own beside one too', () => {
    const phone = String.raw`\+3363998\d{4}`;
    for (const [text, expected] of [
      // A Spanish and a German number, by groups of three, one behind no-break spaces.
      ['Llamar al 612 345 679 mañana', `^Llamar al ${phone} mañana$`],
      ['Tel 030 123 456', `^Tel ${phone}$`],
      ['Tel 030\u00a0123\u00a0456', `^Tel ${phone}$`],
      ['Tel 030\u202f123\u202f456\u202f7', `^Tel ${phone}$`],
      // A number no amount starts with, a currency beside it or not.
      ['Tel 030 123 456 EUR', `^Tel ${phone} EUR$`],
      // The currency is the next number's, or the one before's.
      ['Call 612 345 679 EUR 50 due', `^Call ${phone} EUR 50 due$`],
      ['Paid 50 EUR 612 345 679', `^Paid 50 EUR ${phone}$`],
      // A word that starts as a currency does is none.
      ['Call 612 345 679 Europe', `^Call ${phone} Europe$`],
      ['Call 612 345 678 EUR', String.raw`^Call \*{13}5678 EUR$`],
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toMatch(new RegExp(expected));
    }
  });

  it('finds the record’s phone by its digits whatever signs split them: a slash, an en dash, two spaces', () => {
    const german: KnownValue[] = [
      { original: '+49 171 1234567', masked: '**********4567', field: 'Phone' },
    ];
    for (const written of ['0171/1234567', '0171 / 1234567', '+49 (0)171 / 123 45 67']) {
      expect(redactText(`Rufen Sie ${written} an`, { known: german, digest }), written).toBe(
        'Rufen Sie **********4567 an',
      );
    }
    for (const written of [
      '06/12/34/56/78',
      '06\u201312\u201334\u201356\u201378',
      '06  12  34  56  78',
    ]) {
      expect(redactText(`Appeler le ${written} demain`, { known: CONTACT, digest }), written).toBe(
        'Appeler le *************5678 demain',
      );
    }
    // A card written before it, a slash between them, stays a card.
    expect(
      redactText('Card 4111 1111 1111 1111 / 06/12/34/56/78', { known: CONTACT, digest }),
    ).toBe(`Card ${REDACTION_TOKENS.card} / *************5678`);
  });

  it('keeps the brackets a text writes around the record’s phone, and takes those of its area code', () => {
    const german: KnownValue[] = [
      { original: '+49 171 1234567', masked: '**********4567', field: 'Phone' },
    ];
    const redact = (text: string, known: readonly KnownValue[] = CONTACT): string =>
      redactText(text, { known, digest });

    expect(redact('Jean Dupont (06 12 34 56 78) a appelé')).toBe(
      'Alex Ashbury (*************5678) a appelé',
    );
    expect(redact('Rappel (06.12.34.56.78)')).toBe('Rappel (*************5678)');
    expect(redact('Anruf (0171/1234567) morgen', german)).toBe('Anruf (**********4567) morgen');
    expect(redact('Anruf (+49 171 1234567) morgen', german)).toBe('Anruf (**********4567) morgen');
    expect(redact('Anruf (+49 (0)171 1234567) morgen', german)).toBe(
      'Anruf (**********4567) morgen',
    );
    // Closed within the number, the bracket is its area code's, replaced with it.
    expect(redact('Anruf (0171) 1234567 morgen', german)).toBe('Anruf **********4567 morgen');
    expect(redact('Anruf +49 (0)171 1234567 morgen', german)).toBe('Anruf **********4567 morgen');
  });

  it('finds the record’s phone in any layout where its own field writes it with a slash, an en dash or a no-break hyphen', () => {
    // Read as no phone, it was looked for as it is typed alone, and the text
    // written otherwise kept it or took a number of nobody's.
    for (const original of [
      '0171/1234567',
      '0171 / 123 45 67',
      '0171\u20131234567',
      '0171\u20111234567',
    ]) {
      const known: KnownValue[] = [{ original, masked: '**********4567', field: 'Phone' }];
      for (const written of [original, '0171 1234567', '+49 171 1234567', '01711234567']) {
        expect(
          redactText(`Rufen Sie ${written} an`, { known, digest }),
          `${original} as ${written}`,
        ).toBe('Rufen Sie **********4567 an');
      }
      expect(knownValuesLeftIn('Rufen Sie 0171 1234567 an', known), original).toEqual(known);
    }
    // A birth date and a span of years, typed with slashes, are no phone.
    const dated: KnownValue[] = [
      { original: '09/03/1984', masked: null, field: 'Birthdate__c' },
      { original: '2023/2024', masked: null, field: 'Season__c' },
    ];
    expect(isContactPointValue('09/03/1984')).toBe(false);
    expect(isContactPointValue('2023/2024')).toBe(false);
    expect(isContactPointValue('0171/1234567')).toBe(true);
    expect(redactText('Born 09/03/1984, not 9031984 or 20232024', { known: dated, digest })).toBe(
      `Born ${REDACTED_VALUE_TOKEN}, not 9031984 or 20232024`,
    );
  });

  it('finds the record’s phone where its own field writes an extension after it, and takes the extension a text writes', () => {
    for (const original of ['(555) 010-4477 x12', '555-010-4477 ext. 12', '555.010.4477x12']) {
      const known: KnownValue[] = [{ original, masked: '(555) 555-0199', field: 'Phone' }];
      for (const written of [
        original,
        '555 010 4477',
        '+1 555 010 4477 x12',
        '5550104477 ext 12',
      ]) {
        expect(
          redactText(`Call ${written} today`, { known, digest }),
          `${original} as ${written}`,
        ).toBe('Call (555) 555-0199 today');
      }
    }
    expect(redactText('Call 06 12 34 56 78, extra 12 34', { known: CONTACT, digest })).toBe(
      'Call *************5678, extra 12 34',
    );
    // The start of another number is no extension, nor is a count after an "x".
    for (const [text, expected] of [
      ['06 12 34 56 78 poste 4111 1111 1111 1111', '*************5678 poste [CARD NUMBER]'],
      ['06 12 34 56 78 x 3 boxes', '*************5678 x 3 boxes'],
      ['06 12 34 56 78x 3 boxes', '*************5678x 3 boxes'],
      ['06 12 34 56 78 ext 12, 4111 1111 1111 1111', '*************5678, [CARD NUMBER]'],
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toBe(expected);
    }
  });

  it('finds each number of a field that holds two, side by side or alone, in any layout', () => {
    // Read as one phone, it was known by the end of the second number alone,
    // and the first stayed in clear.
    for (const [original, first, second] of [
      ['0171/1234567 / 0172/7654321', '0171 1234567', '+49 172 7654321'],
      ['555-010-4477 / 555-010-4478', '(555) 010-4477', '555.010.4478'],
      ['0612345678 / 0798765432', '06 12 34 56 78', '+33 7 98 76 54 32'],
      ['01 23 45 67 89/06 12 34 56 78', '0123456789', '+33 (0)6 12 34 56 78'],
      ['06/12/34/56/78 / 07/98/76/54/32', '06 12 34 56 78', '07 98 76 54 32'],
      ['0171/1234567/0172/7654321', '0171 1234567', '0172 7654321'],
      ['0612345678 - 0798765432', '06/12/34/56/78', '0798765432'],
      ['555-010-4477 x12 / 555-010-4478 x7', '555-010-4477', '(555) 010-4478'],
      ['555-010-4477 0172 - 7654321', '555-010-4477 0172', '0172 - 7654321'],
      ['0612345678 0798765432', '06 12 34 56 78', '07/98/76/54/32'],
      ['01 23 45 67 89  06 12 34 56 78', '0123456789', '0612345678'],
      ['01 23 45 67 89\n06 12 34 56 78', '0123456789', '0612345678'],
      ['+33 6 12 34 56 78 +33 7 98 76 54 32', '0612345678', '07 98 76 54 32'],
      ['12345678 / 87654321', '1234 5678', '87654321'],
    ]) {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      for (const text of [
        `Tel ${original} today`,
        `Tel ${first} today`,
        `Tel ${second} today`,
        `Tel ${first}, then ${second}`,
        `Tel ${second} / ${first}`,
      ]) {
        const redacted = redactText(text, { known, digest });
        expect(redacted, `${original} in ${text}`).toMatch(/^Tel PHONE\D*$/);
        expect(knownValuesLeftIn(text, known), text).toEqual(known);
        expect(knownValuesLeftIn(redacted, known), text).toEqual([]);
      }
    }
    // One number, however its parts are split, stays one.
    for (const original of ['0049 1577/1234567', '+49 / 171 / 1234567', '0171 - 123 - 4567']) {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      expect(redactText(`Tel ${original}.`, { known, digest }), original).toBe('Tel PHONE.');
      const together = original.replace(/\D/g, '');
      expect(redactText(`Tel ${together}.`, { known, digest }), original).toBe('Tel PHONE.');
    }
  });

  it('finds each number of a field that lists two, by a comma, a word or a space, side by side or alone', () => {
    const numbers = [
      ['01 23 45 67 89', '0123456789', '+33 1 23 45 67 89'],
      ['0612345678', '06 12 34 56 78', '+33 (0)6 12 34 56 78'],
      ['+33 7 98 76 54 32', '07.98.76.54.32', '0798765432'],
      ['+49 171 1234567', '0171/1234567', '01711234567'],
      ['(212) 555-0123', '212-555-0123', '+1 212 555 0123'],
      ['0049 1577 1234560', '+49 1577 1234560', '015771234560'],
      ['5550 1234', '55501234', '5550-1234'],
    ];
    const between = [', ', ',', ' ; ', ';', ' & ', ' ou ', ' or ', ' oder ', ' o ', ' et '];
    between.push(' and ', ' und ', ' e ', ' y ', ' OU ', ' / ', '  ');
    const left: string[] = [];
    for (const [first, ...firstAs] of numbers) {
      for (const [second, ...secondAs] of numbers) {
        if (first === second) continue;
        for (const sign of between) {
          const original = `${first}${sign}${second}`;
          const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
          for (const written of [original, first, ...firstAs, second, ...secondAs]) {
            const redacted = redactText(`Tel ${written}.`, { known, digest });
            if (!/^Tel PHONE\D*$/.test(redacted)) left.push(`${original} in ${written}`);
          }
        }
      }
    }
    expect(left).toEqual([]);
  });

  it('cuts where a number ends the groups of two typed one after the other, and keeps one number whole', () => {
    for (const [original, first, second] of [
      ['01 23 45 67 89 06 12 34 56 78', '0123456789', '0612345678'],
      ['01 23 45 67 08 06 12 34 56 78', '01.23.45.67.08', '06 12 34 56 78'],
      ['+33 6 12 34 56 78 07 98 76 54 32', '0612345678', '0798765432'],
      ['0171 1234567 0172 7654321', '0171 1234567', '0172/7654321'],
      ['212 555 0123 646 555 0199', '(212) 555-0123', '6465550199'],
      ['612 345 678 912 345 679', '612345678', '+34 912 345 679'],
      ['01 23 45 67 89 06 12 34 56 78 07 98 76 54 32', '0123456789', '0612345678'],
    ]) {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      for (const text of [original, first, second, `${second} ou ${first}`]) {
        expect(redactText(`Tel ${text}.`, { known, digest }), `${original} in ${text}`).toMatch(
          /^Tel PHONE\D*$/,
        );
      }
    }
    // Fourteen digits and an extension run on are one number, found whole.
    for (const [original, written] of [
      ['0049 1577 1234567', '+49 1577 1234567'],
      ['0049 1577 1234567 890', '+49 1577 1234567 890'],
      ['+49 (0)171 1234 5678 12', '0171 1234 5678 12'],
    ]) {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      for (const text of [original, written]) {
        expect(redactText(`Tel ${text}.`, { known, digest }), text).toBe('Tel PHONE.');
      }
    }
  });

  it('finds the two numbers a field writes by their ends, and takes both ends out of a text', () => {
    for (const original of [
      '01 23 45 67 89/90',
      '01 23 45 67 89 / 90',
      '01 23 45 67 89, 90',
      '01 23 45 67 89 ou 90',
      '0123456789/90',
    ]) {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      for (const text of [
        original,
        '01 23 45 67 89',
        '0123456790',
        '+33 1 23 45 67 90',
        '01.23.45.67.89/90',
        '01 23 45 67 89 et 90',
      ]) {
        expect(redactText(`Tel ${text}.`, { known, digest }), `${original} in ${text}`).toBe(
          'Tel PHONE.',
        );
      }
      // Another end is no number of the record's.
      expect(redactText('01 23 45 67 89/91', { known, digest }), original).toBe('PHONE/91');
      expect(redactText('01 23 45 67 89 et 3 colis', { known, digest })).toBe('PHONE et 3 colis');
    }
    const german: KnownValue[] = [{ original: '0171/1234567/68', masked: 'PHONE', field: 'Phone' }];
    expect(redactText('Tel 0171 1234568', { known: german, digest })).toBe('Tel PHONE');
    // Slashes that split one number make no second.
    for (const original of ['06/12/34/56/78', '0171/1234/567', '0171/123 45/67']) {
      const known: KnownValue[] = [{ original, masked: 'PHONE', field: 'Phone' }];
      expect(redactText(`Tel ${original}.`, { known, digest }), original).toBe('Tel PHONE.');
    }
  });

  it('reads no phone in a list of anything else', () => {
    for (const value of [
      '48.8566140, 2.35222190',
      '1,234,567,890',
      '12,500,000',
      '01/02/2024, 03/04/2024',
      '2023, 2024',
      'Paris, 0123456789',
      '0123456789 ou accueil',
      '12, 0123456789',
    ]) {
      expect(isContactPointValue(value), value).toBe(false);
    }
  });

  it('still looks as its field writes it for a value it reads as a phone by more than its usual signs', () => {
    // More signs between two groups than a text is read with.
    const known: KnownValue[] = [
      { original: '0171 / (0) 1234567', masked: 'PHONE', field: 'Phone' },
    ];
    expect(redactText('Tel 0171 / (0) 1234567', { known, digest })).toBe('Tel PHONE');
    expect(knownValuesLeftIn('Tel 0171 / (0) 1234567', known)).toEqual(known);
  });

  it('takes the whole of the record’s phone run into a word, and leaves any other digits so written', () => {
    for (const text of [
      'tel06/12/34/56/78',
      'tel06 12 34 56 78',
      'tel0612345678',
      'tel+33612345678',
      'tel+33 (0)6 12 34 56 78',
    ]) {
      expect(redactText(`${text} !`, { known: CONTACT, digest }), text).toBe(
        'tel*************5678 !',
      );
      expect(knownValuesLeftIn(text, CONTACT), text).toEqual([CONTACT[3]]);
    }
    for (const text of [
      'REF0612345679 and tel06/98/76/54/32',
      // Digits a letter follows are a code's or a record id's.
      'a0612345678b, 0036123456785kLmQAE',
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toBe(text);
    }
  });

  it('leaves no digit of the record’s phone in clear where another number stands a space away from it', () => {
    // Read as one number up to the slash, the number before took the phone's
    // first group with it, and "/1234567" stayed in the text.
    const german: KnownValue[] = [
      { original: '+49 171 1234567', masked: '**********4567', field: 'Phone' },
    ];
    const redact = (text: string, known: readonly KnownValue[] = german): string =>
      redactText(text, { known, digest });

    expect(redact('Dossier 12345678 0171/1234567')).toBe('Dossier 12345678 **********4567');
    expect(redact('Client 1234567890123456 0171/1234567')).toBe(
      `Client ${REDACTION_TOKENS.account} **********4567`,
    );
    expect(redact('Dossier 87654321 06/12/34/56/78', CONTACT)).toBe(
      'Dossier 87654321 *************5678',
    );
    // Another phone beside it, before or after, is one of its own.
    expect(redact('Tel 555 123 4567 0171/1234567')).toMatch(/^Tel \+3363998\d{4} \*{10}4567$/);
    expect(redact('Tel 0171/1234567 0698765432')).toMatch(/^Tel \*{10}4567 \+3363998\d{4}$/);
    // The number beside it stays what it is alone: a case number, a date.
    expect(redact('0171/1234567 12345678')).toBe('**********4567 12345678');
    expect(redact('2024-01-15 0171/1234567')).toBe('2024-01-15 **********4567');
  });

  it('leaves a number the record does not hold that a slash splits, a reference or a date', () => {
    const text = 'Ref 2024/1105/0001, Tel. 0171/7654321, on 06/12/2024 at 14 30.';

    expect(redactText(text, { known: CONTACT, digest })).toBe(text);
  });

  it('looks for no placeholder a record holds for a name, nor does the check of a redacted text', () => {
    // A contact whose last name was typed "Unknown" had "Reason unknown" in
    // its description become "Reason Birchridge".
    const known: KnownValue[] = [
      { original: 'Unknown', masked: 'Birchridge', field: 'LastName' },
      { original: 'N/A', masked: 'Ashwood', field: 'MiddleName' },
      { original: 'Non renseigné', masked: null, field: 'Suffix' },
      { original: '[not provided]', masked: 'Lane', field: 'Company' },
      { original: 'Dean', masked: 'Jordan', field: 'FirstName' },
    ];
    const text =
      'Reason unknown, phone n/a, téléphone non renseigné, company [not provided]. Dean called.';

    const redacted = redactText(text, { known, digest });

    expect(redacted).toBe(
      'Reason unknown, phone n/a, téléphone non renseigné, company [not provided]. Jordan called.',
    );
    expect(knownValuesLeftIn(redacted, known)).toEqual([]);
    expect(knownValuesLeftIn(text, known)).toEqual([known[4]]);
  });

  it('leaves a first name in lower case that what stands beside it says is the word it also is', () => {
    const rose: KnownValue[] = [
      { original: 'Rose', masked: 'Jordan', field: 'FirstName' },
      { original: 'Dupont', masked: 'Birch', field: 'LastName' },
    ];
    const text = 'Rose Dupont has the key of the rose garden. Rose garden closed; the rose is red.';
    const redacted = redactText(text, { known: rose, digest });
    expect(redacted).toBe(
      'Jordan Birch has the key of the rose garden. Jordan garden closed; the rose is red.',
    );
    expect(knownValuesLeftIn(redacted, rose)).toEqual([]);

    const will: KnownValue[] = [{ original: 'Will', masked: 'Jordan', field: 'FirstName' }];
    expect(redactText('He will pay. It will be late. Told Will.', { known: will, digest })).toBe(
      'He will pay. It will be late. Told Jordan.',
    );
    // Beside another of the record's own names, the name whatever it says.
    const garden = [rose[0], { original: 'Garden', masked: 'Birch', field: 'LastName' }];
    expect(redactText('rose garden came by', { known: garden, digest })).toBe(
      'Jordan Birch came by',
    );
  });

  it('leaves a verb after its subject, a thing with its colour and a last name after its article', () => {
    const read = (first: string, last: string, text: string): string => {
      const known: KnownValue[] = [
        { original: first, masked: 'Jordan', field: 'FirstName' },
        { original: last, masked: 'Birch', field: 'LastName' },
      ];
      const redacted = redactText(text, { known, digest });
      expect(knownValuesLeftIn(redacted, known)).toEqual([]);
      return redacted;
    };
    expect(read('Hope', 'de la Tour', 'We hope to see Hope. Le guide de la tour Eiffel.')).toBe(
      'We hope to see Jordan. Le guide de la tour Eiffel.',
    );
    expect(
      read('Rose', 'Marchand', 'rose marchand aime la rose rouge. Le marchand de fleurs, Marchand'),
    ).toBe('Jordan Birch aime la rose rouge. Le marchand de fleurs, Birch');
  });

  it.each([
    // Left as read, each would keep someone's first name in the copy: nothing
    // beside it says the word and not the person.
    ['Saw rose yesterday about the lease', 'Rose', 'Saw Jordan yesterday about the lease'],
    ['Lunch in Paris with Dupont and rose', 'Rose', 'Lunch in Paris with Dupont and Jordan'],
    ['Asked for by Dean. Dean of Students', 'Dean', 'Asked for by Jordan. Jordan of Students'],
    ['Vu pierre hier', 'Pierre', 'Vu Jordan hier'],
    ['Falei com a rosa ontem', 'Rosa', 'Falei com a Jordan ontem'],
    ['Mary Ann called', 'Mary Ann', 'Jordan called'],
    ['Bitte kümmern Sie sich um rosa', 'Rosa', 'Bitte kümmern Sie sich um Jordan'],
    ['um rosa zu erreichen, abends anrufen', 'Rosa', 'um Jordan zu erreichen, abends anrufen'],
    ['Hoy no está rosa en la oficina', 'Rosa', 'Hoy no está Jordan en la oficina'],
    ['¿está rosa? llamar', 'Rosa', '¿está Jordan? llamar'],
    ['está rosa de vacaciones', 'Rosa', 'está Jordan de vacaciones'],
    ['como está rosa hoje?', 'Rosa', 'como está Jordan hoje?'],
    ['esta rosa enferma', 'Rosa', 'esta Jordan enferma'],
    ['está victoria en casa', 'Victoria', 'está Jordan en casa'],
    ['hoy está victoria', 'Victoria', 'hoy está Jordan'],
    ['is this mark?', 'Mark', 'is this Jordan?'],
    ['can this max call me', 'Max', 'can this Jordan call me'],
    ['close the rose file', 'Rose', 'close the Jordan file'],
    ['ein max hat angerufen', 'Max', 'ein Jordan hat angerufen'],
  ])('takes for the person of the record what may name them: %s', (text, original, expected) => {
    const known: KnownValue[] = [{ original, masked: 'Jordan', field: 'FirstName' }];
    expect(redactText(text, { known, digest })).toBe(expected);
    expect(knownValuesLeftIn(text, known)).toEqual(known);
  });

  it.each([
    // A word as well, but no first name: the city, the last name or the company of the record.
    ['the paris office moved', 'Paris', 'MailingCity', 'the Jordan office moved'],
    ['the london flat', 'London', 'MailingCity', 'the Jordan flat'],
    ['the london of 1900', 'London', 'MailingCity', 'the Jordan of 1900'],
    ['summer sale in the summer.', 'Summer', 'LastName', 'Jordan sale in the Jordan.'],
    ['the rose garden', 'Rose', 'Company', 'the Jordan garden'],
    ['the rose garden', 'Rose', 'MiddleName', 'the Jordan garden'],
    ['the rose garden', 'Rose', undefined, 'the Jordan garden'],
  ])(
    'takes out %s the value %s of %s, which is no first name',
    (text, original, field, expected) => {
      const known: KnownValue[] = [{ original, masked: 'Jordan', ...(field ? { field } : {}) }];
      expect(redactText(text, { known, digest })).toBe(expected);
      expect(knownValuesLeftIn(text, known)).toEqual(known);
    },
  );

  it('leaves a word that differs from a name of the record by its accents: a country, a wine', () => {
    const redact = (text: string, original: string, field: string): string =>
      redactText(text, { known: [{ original, masked: 'Birch', field }], digest });
    for (const [text, original, field] of [
      ["Voyage en Côte d'Ivoire", 'Côté', 'LastName'],
      ["Livraison Côte d'Azur", 'Côté', 'LastName'],
      ['Côte-des-Neiges', 'Côté', 'LastName'],
      ['Rosé 2019, 12 bottles', 'Rose', 'FirstName'],
      ['Pâté en croûte', 'Pate', 'LastName'],
    ]) {
      expect(redact(text, original, field), text).toBe(text);
    }
    expect(redact('Rappeler M. COTE, Cote ou Côté', 'Côté', 'LastName')).toBe(
      'Rappeler M. Birch, Birch ou Birch',
    );
  });

  it('writes a fixed token where the run empties the field a value came from', () => {
    const redacted = redactText('Born 1984-03-09, assistant Marie Curry.', {
      known: [
        { original: '1984-03-09', masked: null },
        { original: 'Marie Curry', masked: '' },
      ],
      digest,
    });

    expect(redacted).toBe(`Born ${REDACTED_VALUE_TOKEN}, assistant ${REDACTED_VALUE_TOKEN}.`);
  });

  it('reads a space a rich text writes as an entity as a space, and keeps the entities around what it replaces', () => {
    expect(
      redactText('<p>Appeler le 06&nbsp;12&nbsp;34&nbsp;56&nbsp;78&nbsp;!</p>', {
        known: CONTACT,
        digest,
      }),
    ).toBe('<p>Appeler le *************5678&nbsp;!</p>');
    expect(redactText('<p>Portable 07&#160;98&#160;76&#160;54&#160;32</p>', { digest })).toMatch(
      /^<p>Portable \+3363998\d{4}<\/p>$/,
    );
    expect(
      redactText('<p>IBAN FR14&nbsp;2004&nbsp;1010&nbsp;0505&nbsp;0001&nbsp;3M02&nbsp;606</p>', {
        digest,
      }),
    ).toBe(`<p>IBAN ${REDACTION_TOKENS.iban}</p>`);
    expect(redactText('<p>Card 4111&#xA0;1111&#xa0;1111&#x202F;1111.</p>', { digest })).toBe(
      `<p>Card ${REDACTION_TOKENS.card}.</p>`,
    );
    expect(
      redactText('<img alt="06&nbsp;12&nbsp;34&nbsp;56&nbsp;78">', { known: CONTACT, digest }),
    ).toBe('<img alt="*************5678">');
    // An amount so written stays, and so does any other entity.
    for (const text of [
      '<p>Budget 12&nbsp;500&nbsp;000&nbsp;€</p>',
      '<p>R&amp;D 2024&amp;2025, &#9999999; &#x41;</p>',
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toBe(text);
    }
  });

  it('keeps the markup of a rich text, and redacts the values of its attributes', () => {
    const text =
      '<p style="color: rgb(255, 0, 0);">Call <b>Jean</b> at ' +
      '<a href="mailto:jean.dupont@mail.test" target="_blank">jean.dupont@mail.test</a>' +
      '<br><img src="https://files.example.org/rtaImage?refid=0EM5g000000AbCd" alt="Jean Dupont"></p>';

    const redacted = redactText(text, { known: CONTACT, digest });

    expect(redacted).toBe(
      '<p style="color: rgb(255, 0, 0);">Call <b>Alex</b> at ' +
        '<a href="mailto:alex.ashbury.ab12@example.invalid" target="_blank">' +
        'alex.ashbury.ab12@example.invalid</a>' +
        '<br><img src="https://files.example.org/rtaImage?refid=0EM5g000000AbCd" alt="Alex Ashbury"></p>',
    );
  });

  it('reads what stands between angle brackets and is no tag: the address of a forwarded mail, a link', () => {
    const redact = (text: string): string => redactText(text, { known: CONTACT, digest });
    const own = 'alex.ashbury.ab12@example.invalid';

    expect(redact('From: Jean Dupont <jean.dupont@mail.test>\nTo: <Jean.Dupont@mail.test>')).toBe(
      `From: Alex Ashbury <${own}>\nTo: <${own}>`,
    );
    expect(
      redact('Write <mailto:jean.dupont@mail.test> or <jean.dupont@mail.test?subject=Hi>'),
    ).toBe(`Write <mailto:${own}> or <${own}?subject=Hi>`);
    // Someone the record does not hold, and a mail quoted inside a rich text.
    expect(redact('Cc: <claire-anne.martin@mail.test>, <o:martin@mail.test>')).toMatch(
      /^Cc: <redacted-[0-9a-f]{8}@example\.invalid>, <o:redacted-[0-9a-f]{8}@example\.invalid>$/,
    );
    expect(redact('<p>De : <jean.dupont@mail.test><br></p>')).toBe(`<p>De : <${own}><br></p>`);
    for (const number of ['+33698765432', '+33-6-98-76-54-32', '06-98-76-54-32']) {
      expect(redact(`Call <tel:${number}> now`), number).toMatch(/^Call <tel:\+3363998\d{4}> now$/);
    }
    // A link keeps its digits, as it does outside the brackets.
    const link = 'See <https://files.example.org/case/0698765432>.';
    expect(redact(link)).toBe(link);
  });

  it('leaves real markup whole: a custom element, a namespace, a comment, a doctype, a tag cut at the end', () => {
    for (const text of [
      '<br/><br /><hr>\n</p\n><h1>Title</h1>',
      '<my-card data-x="1">a</my-card><x-foo.bar_1></x-foo.bar_1>',
      '<o:p>&nbsp;</o:p><v:shape id="_x0000_i1025"/><st1:PersonName w:st="on">a</st1:PersonName>',
      '<!-- StartFragment --><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN">',
      '<!--[if gte mso 9]><xml></xml><![endif]--><?xml:namespace prefix = o />',
      'a < b and c > d, 3<4, <3',
      '<p>Text</p><a href="https://files.example.org/a',
      '<table width=100%><tr><td colspan=2 nowrap>a</td></tr></table>',
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toBe(text);
    }
    // No name of an element is taken for a value of the record.
    const known = ['Card', 'PersonName', 'Title'].map((original) => ({ original, masked: 'Alex' }));
    const markup = '<card title="x"/><st1:PersonName></st1:PersonName><title></title>';
    expect(redactText(markup, { known, digest })).toBe(markup);
  });

  it('redacts an attribute of any element as it does a text, and a tag the end of the field cut', () => {
    const own = 'alex.ashbury.ab12@example.invalid';
    for (const [text, redacted] of [
      ['<o:p title="jean.dupont@mail.test">a</o:p>', `<o:p title="${own}">a</o:p>`],
      ["<my-card to='jean.dupont@mail.test'/>", `<my-card to='${own}'/>`],
      ['<a\nhref="mailto:jean.dupont@mail.test">a</a>', `<a\nhref="mailto:${own}">a</a>`],
      ['<!-- jean.dupont@mail.test -->', `<!-- ${own} -->`],
      ['<a href="mailto:jean.dupont@mail.test', `<a href="mailto:${own}`],
      ['Sent by <jean.dupont@mail.test', `Sent by <${own}`],
    ]) {
      expect(redactText(text, { known: CONTACT, digest }), text).toBe(redacted);
    }
    expect(redactText('<a href="tel:+33698765432">a</a>', { digest })).toMatch(
      /^<a href="tel:\+3363998\d{4}">a<\/a>$/,
    );
  });

  it('does not take a tag’s name or an attribute’s name for a value of the record', () => {
    const redacted = redactText('<p style="x">Style</p>', {
      known: [{ original: 'Style', masked: 'Morgan' }],
      digest,
    });

    expect(redacted).toBe('<p style="x">Morgan</p>');
  });

  it('gives back the text as it was when it holds nothing to redact', () => {
    const text = 'Prefers a call in the morning. Renewal discussed.';

    expect(redactText(text, { known: CONTACT, digest })).toBe(text);
  });
});

describe('redactText, held to a length', () => {
  it('cuts the redacted text at a word, the address that would be cut in two left out whole', () => {
    // 40 characters as held, longer once its short address becomes one under example.invalid.
    const text = `Call back ${'x'.repeat(20)} jo@ab.fr`;

    expect(redactText(text, { digest }).length).toBeGreaterThan(40);
    expect(redactText(text, { digest, length: 40 })).toBe(`Call back ${'x'.repeat(20)}`);
  });

  it('never cuts within a token, though it holds a space', () => {
    // The cut falls on the space of "[ACCOUNT NUMBER]": the word rule alone kept "[ACCOUNT".
    const text = 'See acct 12345678 then';
    const length = 'See acct [ACCOUNT'.length;

    expect(redactText(text, { digest })).toBe('See acct [ACCOUNT NUMBER] then');
    expect(redactText(text, { digest, length })).toBe('See acct');
    expect(redactText(text, { digest, length: length + ' NUMBER]'.length })).toBe(
      'See acct [ACCOUNT NUMBER]',
    );
  });

  it('never cuts within a tag of a rich text, and ends a word at a tag', () => {
    const text = '<p>Write</p><a href="mailto:jo@ab.fr">jo@ab.fr</a>';
    const redacted = redactText(text, { digest });
    const opening = redacted.slice(0, redacted.indexOf('>redacted-') + 1);

    expect(opening).toMatch(
      /^<p>Write<\/p><a href="mailto:redacted-[0-9a-f]{8}@example\.invalid">$/,
    );
    expect(redactText(text, { digest, length: '<p>Write</p><a hr'.length })).toBe('<p>Write</p>');
    expect(redactText(text, { digest, length: opening.length + 5 })).toBe(opening);
  });

  it('leaves a text within the length, and any text where no length is given or none is known', () => {
    const text = 'Call back jo@ab.fr';
    const redacted = redactText(text, { digest });

    expect(redactText(text, { digest, length: redacted.length })).toBe(redacted);
    expect(redactText(text, { digest, length: 0 })).toBe(redacted);
    expect(redactText(text, { digest, length: undefined })).toBe(redacted);
  });

  it('holds a text it found nothing in to the length all the same: the field may be shorter than the one it was read from', () => {
    expect(redactText('Prefers a call in the morning.', { digest, length: 20 })).toBe(
      'Prefers a call in',
    );
  });
});

describe('redactText, on a long text', () => {
  it('reads 100,000 characters in one pass, whatever they are', () => {
    for (const unit of [
      'x12',
      '4',
      '+',
      'a.',
      'a@',
      '4 - ',
      '06/12/34/56/78 ',
      '12 500 000 EUR ',
      '4111 1111 1111 1111 ',
      '4111 ',
      '&nbsp;',
      '<',
      '<a',
      '<a ',
      '<a-',
      '<a:',
      '<a@',
      '<!--',
      '<jo@mail.test> ',
      ' ',
    ]) {
      const text = `${unit.repeat(Math.ceil(100_000 / unit.length))}!`;
      const worked = cpuTimer();
      redactText(text, { known: CONTACT, digest });
      expect(worked(), unit).toBeLessThan(2_500);
    }
    // An address is found whole after a run of the characters one is written in.
    expect(redactText(`${'x12'.repeat(20)}.jo@mail.test`, { digest })).toMatch(
      /^redacted-[0-9a-f]{8}@example\.invalid$/,
    );
  });
});

describe('linesReadIn', () => {
  /** The lines of each reading that hold words, without the signs that part them. */
  const lines = (text: string): string[][] =>
    linesReadIn(text).map((read) =>
      read
        .split(/[\r\n|]+/)
        .map((line) => line.trim())
        .filter((line) => line !== ''),
    );

  it('gives a text with no markup as it is', () => {
    for (const text of ['the waters rose\nby 3 cm', 'a < b', '']) {
      expect(linesReadIn(text)[0]).toBe(text);
    }
  });

  it('cuts a rich text where a line of it ends, and nowhere else', () => {
    expect(lines('<p>Mme <b>Petit</b> called</p><ul><li>the waters rose</li></ul>')).toEqual([
      ['Mme Petit called', 'the waters rose'],
    ]);
    expect(lines('the waters rose&nbsp;by 3 cm<br/>we left')).toEqual([
      ['the waters rose by 3 cm', 'we left'],
    ]);
  });

  it('gives the values of its attributes and its comments lines of their own', () => {
    const [read] = lines('<p>Vu <img src="x.png" alt="Rose Waters"> hier<!-- Paul Marks --></p>');
    expect(read.slice(0, 2)).toEqual(['Vu', 'hier']);
    expect(read).toContain('Rose Waters');
    expect(read).toContain('Paul Marks');
  });

  it('reads both ways two words a tag alone stands between', () => {
    expect(lines('<p><b>Dupont</b>06 00</p>')).toEqual([['Dupont06 00'], ['Dupont', '06 00']]);
    expect(joinedOnALine('Dupont', ' called')).toBe('Dupont called');
    expect(joinedOnALine('Dupont', 'called')).not.toContain('Dupontcalled');
  });
});

describe('withinLength', () => {
  it('cuts at a word, and a cut between two words keeps the first whole', () => {
    expect(withinLength('one two three', 7)).toBe('one two');
    expect(withinLength('one two three', 6)).toBe('one');
    expect(withinLength('one two three', 4)).toBe('one');
    // A cut that would leave nothing of a text that held something falls at a character.
    expect(withinLength('one two three', 2)).toBe('on');
  });

  it('leaves out whole every token a redacted text holds, the record id’s among them', () => {
    expect(withinLength(`dup of ${RECORD_ID_TOKEN} here`, 'dup of [RECORD'.length)).toBe('dup of');
    // The word the cut falls in starts within the token: both go.
    expect(withinLength('card [CARD NUMBER]xy more', 'card [CARD NUMBER]x'.length)).toBe('card');
  });

  it('leaves no space at the end of what it keeps', () => {
    expect(withinLength('foo  bar', 4)).toBe('foo');
    expect(withinLength('foo \nbar baz', 4)).toBe('foo');
  });
});

describe('withinLength, a text with no space near its bound', () => {
  /** An address as redact writes one, 33 characters. */
  const address = (i: number): string => `redacted-${String(i).padStart(8, '0')}@example.invalid`;

  it('cuts addresses run together by a semicolon between two of them, never emptying the field', () => {
    const list = Array.from({ length: 12 }, (_, i) => address(i)).join(';');

    // Seven whole addresses fit 255; the eighth stands across the bound.
    expect(withinLength(list, 255)).toBe(
      `${Array.from({ length: 7 }, (_, i) => address(i)).join(';')};`,
    );
  });

  it('cuts a sentence written with no space at a character, and never between the halves of one', () => {
    const japanese = '予約の確認をお願いします。'.repeat(30);
    expect(withinLength(japanese, 255)).toBe(japanese.slice(0, 255));

    // An emoji is two code units, as the org counts a field's length: both go.
    expect(withinLength(`${'あ'.repeat(254)}😀い`, 255)).toBe('あ'.repeat(254));
  });

  it('keeps all it can of a text whose last space is far from the bound', () => {
    const text = `Résumé. ${'x'.repeat(300)}`;

    expect(withinLength(text, 255)).toBe(text.slice(0, 255));
  });

  it('still leaves out whole a token, an address or a tag the character cut falls within', () => {
    expect(withinLength(`${'x'.repeat(250)}[ACCOUNT NUMBER]${'y'.repeat(20)}`, 255)).toBe(
      'x'.repeat(250),
    );
    expect(withinLength(`${'x'.repeat(240)};${address(1)}`, 255)).toBe(`${'x'.repeat(240)};`);
    expect(withinLength(`${'x'.repeat(250)}<a href="#">y</a>`, 255)).toBe('x'.repeat(250));
  });
});

describe('a text that outgrows its field, where every form is read', () => {
  /** What a text of that length is cut to, and whether it is said to have lost its end. */
  const cut = (text: string, length: number): { held: string; lost: number } => {
    let lost = 0;
    const held = withinLength(text, length, { everyForm: true, lostItsEnd: () => lost++ });
    expect(held.length).toBeLessThanOrEqual(length);
    return { held, lost };
  };

  it('ends on no half entity', () => {
    const text = `${'&eacute;'.repeat(20)}`;
    for (let length = 41; length < text.length; length++) {
      expect(cut(text, length).held).toMatch(/^(?:&eacute;)+$/);
    }
    // As 1.95.0 wrote it, where a run did not ask for everything.
    expect(withinLength(text, 43)).toBe(`${'&eacute;'.repeat(5)}&ea`);
  });

  it('ends on no half tag, one with a bracket in an attribute and those Word writes among them', () => {
    const tags = [
      '<img alt="a > b" src="x.png">',
      '<![if !supportLists]>',
      '<?xml:namespace prefix="o"/>',
    ];
    for (const tag of tags) {
      const text = `${'x'.repeat(60)}${tag}${'y'.repeat(60)}`;
      for (let length = 61; length < 60 + tag.length; length++) {
        expect(cut(text, length).held).toBe('x'.repeat(60));
      }
    }
  });

  it('closes again what the cut left open, within the length', () => {
    const text = `<table><tr><td><p>${'word '.repeat(30)}</p></td></tr></table>`;
    for (let length = 60; length < text.length; length++) {
      const { held, lost } = cut(text, length);
      expect(held).toMatch(/^<table><tr><td><p>(?:word )*word<\/p><\/td><\/tr><\/table>$/);
      // The space before the last tag is all that went from the longest.
      expect(lost).toBe(held.match(/word/g)?.length === 30 ? 0 : 1);
    }
    // No room for what closes it: the text is kept.
    expect(cut(text, 22).held).toBe('<table><tr><td><p>word');
  });

  it('keeps part of a word no space ends rather than the tags before it alone', () => {
    const text = `<p>${'&eacute;'.repeat(8)}</p>`;
    expect(cut(text, 24).held).toBe('<p>&eacute;&eacute;</p>');
  });

  it('is told of the text that lost its end, and of none that fits', () => {
    const contacts = Array.from({ length: 12 }, (_, i) => `u${i}@a.example`).join('; ');
    const text = `Contacts: ${contacts}. Total due 45 EUR, call back on Monday`;
    let lost = 0;
    const lostItsEnd = (): void => void lost++;

    const held = redactText(text, { digest, machines: true, length: 200, lostItsEnd });
    expect(held.length).toBeLessThanOrEqual(200);
    expect(held).not.toContain('Monday');
    expect(lost).toBe(1);

    redactText(text, { digest, machines: true, length: 2_000, lostItsEnd });
    redactText('Call back on Monday', { digest, machines: true, length: 19, lostItsEnd });
    expect(lost).toBe(1);
    // One cut where a run did not ask for everything is told as well.
    redactText(text, { digest, length: 200, lostItsEnd });
    expect(lost).toBe(2);
  });

  it('is cut in no more time than it takes to read', () => {
    const text = `<p>${'<b>x</b>&eacute;'.repeat(9_000)}</p>`;
    const spent = cpuTimer();
    expect(cut(text, 131_072).held.length).toBeGreaterThan(131_000);
    expect(cut(`${'<p '.repeat(50_000)}`, 131_072).held.length).toBeGreaterThan(0);
    expect(spent()).toBeLessThan(2_000);
  });
});

describe('a long text of numbers', () => {
  it('is read in a time in proportion to its length, everything asked for', () => {
    // An address of a server, the phones of a call, an hour beside a link: each is read apart.
    for (const unit of ['1.1.1.1 ', '{"from":33612345678,', '14:30 http://a/ ']) {
      const text = unit.repeat(Math.ceil(262_144 / unit.length));
      const spent = cpuTimer();
      redactText(text, { digest, machines: true, encoded: true });
      expect(spent(), unit).toBeLessThan(2_500);
    }
  });
});

describe('knownValuesLeftIn', () => {
  const text =
    'Jean DUPONT wrote from Jean.Dupont@mail.test, call 06 12 34 56 78, ' +
    'see https://example.invalid/c/33612345678.';

  it('names each value of the record a text still holds, as redact finds it, and none of a text redact went through', () => {
    expect(knownValuesLeftIn(text, CONTACT)).toEqual(CONTACT);
    expect(knownValuesLeftIn(redactText(text, { known: CONTACT, digest }), CONTACT)).toEqual([]);
  });

  it('finds the record’s phone split by no-break spaces, as redact replaces it', () => {
    const pasted = 'Rappeler au 06\u00a012\u00a034\u00a056\u00a078.';

    expect(knownValuesLeftIn(pasted, CONTACT)).toEqual([CONTACT[3]]);
    expect(knownValuesLeftIn(redactText(pasted, { known: CONTACT, digest }), CONTACT)).toEqual([]);
  });

  it('finds the record’s phone a rich text splits by &nbsp;, as redact replaces it', () => {
    const rich = '<p>Rappeler au 06&nbsp;12&nbsp;34&nbsp;56&nbsp;78</p>';

    expect(knownValuesLeftIn(rich, CONTACT)).toEqual([CONTACT[3]]);
    expect(knownValuesLeftIn(redactText(rich, { known: CONTACT, digest }), CONTACT)).toEqual([]);
  });

  it('finds the record’s phone a slash splits, as redact replaces it', () => {
    const german: KnownValue[] = [{ original: '+49 171 1234567', masked: '**********4567' }];
    const written = 'Rufen Sie 0171 / 1234567 an';

    expect(knownValuesLeftIn(written, german)).toEqual(german);
    expect(knownValuesLeftIn(redactText(written, { known: german, digest }), german)).toEqual([]);
  });

  it('takes no word within another word, nor a phone within a link, for the value', () => {
    expect(
      knownValuesLeftIn('Jeanne Dupontel, https://example.invalid/c/33612345678', CONTACT),
    ).toEqual([]);
  });

  it('sets aside what the values became: a name made up for one may hold a word of another', () => {
    const values: KnownValue[] = [
      { original: 'Paul', masked: 'Jean-Pierre' },
      { original: 'Pierre', masked: null },
    ];

    expect(knownValuesLeftIn('Jean-Pierre [REDACTED] called', values)).toEqual([]);
    expect(knownValuesLeftIn('Jean-Pierre Pierre called', values)).toEqual([values[1]]);
  });
});

describe('a part of a rich text written twice', () => {
  it('is read each time with what names it: a cell after a word, the element, the attribute', () => {
    const number = '219456789';
    const redacted = (text: string): string => redactText(text, { digest, encoded: true });

    for (const [text, first] of [
      [`<td>Room</td><td>${number}</td><td>SSN</td><td>${number}</td>`, number],
      [`<td>SSN</td><td>${number}</td><td>Room</td><td>${number}</td>`, '[SSN]'],
      [`<room>${number}</room><ssn>${number}</ssn>`, number],
      [`<a room="${number}">x</a><a ssn="${number}">y</a>`, number],
    ]) {
      const second = first === number ? '[SSN]' : number;
      let at = 0;
      expect(redacted(text)).toBe(text.replaceAll(number, () => (at++ === 0 ? first : second)));
    }
  });
});

describe('what the detector’s content patterns find', () => {
  /** A value each content pattern of the detector names, as a text may hold it. */
  const SAMPLES: Record<string, string> = {
    email_content: 'Write to sam.reed@mail.test today',
    ssn_content: 'SSN 123-45-6789 on file',
    credit_card_content: 'Card 5500 0000 0000 0004 on file',
    iban_content: 'Pay to GB29NWBK60161331926819 now',
    phone_content: 'Phone +1 202 555 0143 anytime',
  };

  it('is a kind redact replaces, for every pattern the detector has', () => {
    const labels = Object.keys(new PIIDetector().getPatterns()).sort();

    expect(Object.keys(REDACTED_DETECTOR_PATTERNS).sort()).toEqual(labels);
    expect(Object.keys(SAMPLES).sort()).toEqual(labels);
  });

  it.each(Object.entries(SAMPLES))('is redacted out of a text: %s', (label, sample) => {
    const pattern = new PIIDetector().getPatterns()[label];
    const [found] = pattern.exec(sample) ?? [''];
    expect(found).not.toBe('');

    const redacted = redactText(sample, { digest });

    expect(redacted).not.toContain(found.trim());
  });
});
