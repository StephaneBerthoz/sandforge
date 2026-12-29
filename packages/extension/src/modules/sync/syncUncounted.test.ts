import { describe, expect, it } from 'vitest';
import { heavyReadAdvice } from './syncReadCap.js';
import { uncountedWords } from './syncUncounted.js';

const TIMEOUT = 'QUERY_TIMEOUT: Your query request was running for too long.';

describe('what a run whose records could not be counted says', () => {
  it('gives the reason of the org, and that nothing was written', () => {
    expect(uncountedWords('INVALID_FIELD: no such column')).toBe(
      'The records to write could not be counted (INVALID_FIELD: no such column), so nothing was written.',
    );
  });

  it('gives after it, once, what gets a count Salesforce gave up on through', () => {
    const words =
      `The records to write could not be counted (${TIMEOUT}), so nothing was written.` +
      heavyReadAdvice(TIMEOUT);

    expect(uncountedWords(TIMEOUT)).toBe(words);
    // A simulation says why with the advice already after it.
    expect(uncountedWords(`${TIMEOUT}${heavyReadAdvice(TIMEOUT)}`)).toBe(words);
  });
});
