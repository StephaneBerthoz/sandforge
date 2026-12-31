import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { TEXTS_LEFT, TEXTS_THAT_GO } from '../../test/numbersInTexts.js';
import { holdsANumberOfSomeone } from './numbersLeftInTexts.js';
import { redactShortText } from './shortTextRedaction.js';
import { redactText } from './textRedaction.js';

const digest = (input: string): string => createHash('sha256').update(input).digest('hex');
const everything = { digest, machines: true, encoded: true };
/** What the engines give a phone, each written in the layout the text has. */
const NUMBERS = ['+33639981234', '+34312345678901'];
const LONG = { name: 'Description', isOneLine: false };
const SHORT = { name: 'Subject', isOneLine: true };
/** One line as well, in a field whose name says that it holds a code. */
const OF_A_CODE = { name: 'Reference__c', isOneLine: true };

/** Whether what stands for the text says a number went from it, an address being none. */
const isOfANumber = (becomes: string): boolean => /\[|\{phone\}|\{digits\}|":0/.test(becomes);

describe.each(Object.entries(TEXTS_THAT_GO))('holdsANumberOfSomeone, of %s', (_what, texts) => {
  it.each(texts)(
    'finds it in $says, and none once it is redacted',
    ({ says, becomes, inALongText = becomes }) => {
      expect(holdsANumberOfSomeone(says, LONG)).toBe(isOfANumber(inALongText));
      expect(holdsANumberOfSomeone(says, SHORT)).toBe(isOfANumber(becomes));
      const inAReference = redactShortText(says, { ...everything, field: OF_A_CODE.name });
      expect(holdsANumberOfSomeone(inAReference, OF_A_CODE)).toBe(false);
      expect(holdsANumberOfSomeone(redactText(says, everything), LONG)).toBe(false);
      expect(holdsANumberOfSomeone(redactShortText(says, everything), SHORT)).toBe(false);
      for (const made of NUMBERS) {
        const engine = { ...everything, numberOf: () => made };
        expect(holdsANumberOfSomeone(redactText(says, engine), LONG)).toBe(false);
        expect(holdsANumberOfSomeone(redactShortText(says, engine), SHORT)).toBe(false);
      }
    },
  );
});

describe.each(Object.entries(TEXTS_LEFT))('holdsANumberOfSomeone, of texts %s', (_what, texts) => {
  it.each(texts)('finds none in %s', (says) => {
    expect(holdsANumberOfSomeone(says, LONG)).toBe(false);
    expect(holdsANumberOfSomeone(says, SHORT)).toBe(false);
  });
});

describe('holdsANumberOfSomeone', () => {
  it('finds a number a JSON body holds bare, and digits in a row in a long text alone', () => {
    expect(holdsANumberOfSomeone('{"ssn":219456789}', LONG)).toBe(true);
    expect(holdsANumberOfSomeone('Rappeler 0612345678', LONG)).toBe(true);
    // An order number as often, in a reference.
    expect(holdsANumberOfSomeone('Rappeler 0612345678', SHORT)).toBe(false);
  });

  it('takes a number the record holds now for the one the run made up for it', () => {
    const text = 'SSN 900-12-3456, passport 12AB34567';
    expect(holdsANumberOfSomeone(text, LONG)).toBe(true);
    const heldNow = ['900-12-3456', null, 'Astrid', '12AB34567'];
    expect(holdsANumberOfSomeone(text, { ...LONG, heldNow })).toBe(false);
    expect(holdsANumberOfSomeone(`${text}, NIR 185057800608491`, { ...LONG, heldNow })).toBe(true);
  });

  it('takes the numbers a run made up for none, however they are written', () => {
    for (const text of [
      'Call +33639981234',
      'Call 06 39 98 12 34',
      'Call +34 312 345 678 901',
      '{"msisdn":34312345678901}',
      '[SSN] and [IBAN]',
      'No digit',
    ]) {
      expect(holdsANumberOfSomeone(text, LONG)).toBe(false);
      expect(holdsANumberOfSomeone(text, SHORT)).toBe(false);
    }
  });
});
