import { createHmac } from 'node:crypto';

import { describe, it, expect } from 'vitest';

import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import {
  REDACTED_DETECTOR_PATTERNS,
  REDACTION_TOKENS,
  REDACTED_VALUE_TOKEN,
  knownValuesLeftIn,
  redactText,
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

  it('leaves the numbers of a link, which are not a phone', () => {
    const text = 'See https://docs.example.org/kb/12345678?rev=20240115 for the steps.';

    expect(redactText(text, { digest })).toBe(text);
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

describe('knownValuesLeftIn', () => {
  const text =
    'Jean DUPONT wrote from Jean.Dupont@mail.test, call 06 12 34 56 78, ' +
    'see https://example.invalid/c/33612345678.';

  it('names each value of the record a text still holds, as redact finds it, and none of a text redact went through', () => {
    expect(knownValuesLeftIn(text, CONTACT)).toEqual(CONTACT);
    expect(knownValuesLeftIn(redactText(text, { known: CONTACT, digest }), CONTACT)).toEqual([]);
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
