import { describe, expect, it } from 'vitest';
import { hintVariantOf } from './error-hints.js';
import { refusalAdviceLines } from './refusal-advice.js';

const PERSON = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account [AccountId]';
const LOST = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';

describe('refusalAdviceLines', () => {
  it('says once what to do about the contacts of person accounts a target refused', () => {
    const lines = refusalAdviceLines([LOST, PERSON, PERSON]);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^what to do: the account it names is a person account there/);
    expect(lines[0]).toContain('point it to a business account');
  });

  it('says nothing of a refusal whose own words are enough', () => {
    expect(refusalAdviceLines([LOST])).toEqual([]);
    expect(refusalAdviceLines([])).toEqual([]);
  });

  it('tells apart the refusals the panel words apart', () => {
    for (const error of [PERSON]) {
      expect(hintVariantOf(error.split(':')[0], error)).toBeDefined();
      expect(refusalAdviceLines([error])).toHaveLength(1);
    }
    expect(hintVariantOf('INVALID_CROSS_REFERENCE_KEY', LOST)).toBeUndefined();
  });
});
