import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { asTheTableWrites, TEXTS_LEFT, TEXTS_THAT_GO } from '../../test/numbersInTexts.js';
import { redactShortText } from './shortTextRedaction.js';
import { provenNumbersLeftIn, redactText } from './textRedaction.js';

const digest = (input: string): string => createHash('sha256').update(input).digest('hex');
const everything = { digest, machines: true, encoded: true };

describe.each(Object.entries(TEXTS_THAT_GO))('%s', (_what, texts) => {
  it.each(texts)('goes from $says', ({ says, becomes, inALongText = becomes }) => {
    const long = redactText(says, everything);

    expect(asTheTableWrites(long)).toBe(inALongText);
    expect(asTheTableWrites(redactShortText(says, everything))).toBe(becomes);
    // What replaces is what verifies, but for a phone by its shape in a long text alone.
    if (/\[|\{phone\}/.test(becomes)) expect(provenNumbersLeftIn(says)).not.toEqual([]);
    expect(provenNumbersLeftIn(long)).toEqual([]);
  });
});

describe.each(Object.entries(TEXTS_LEFT))('ordinary texts %s', (_what, texts) => {
  it.each(texts)('come out as written: %s', (says) => {
    expect(redactText(says, everything)).toBe(says);
    expect(redactShortText(says, everything)).toBe(says);
    expect(provenNumbersLeftIn(says)).toEqual([]);
  });
});
