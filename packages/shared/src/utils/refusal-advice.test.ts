import { describe, expect, it } from 'vitest';
import { hintVariantOf } from './error-hints.js';
import { refusalAdviceLines } from './refusal-advice.js';

const PERSON = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account [AccountId]';
const CURRENCY =
  'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: Account Currency: invalid currency code: GBP [CurrencyIsoCode]';
const LOST = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';

describe('refusalAdviceLines', () => {
  it('says once what to do about the contacts of person accounts a target refused', () => {
    const lines = refusalAdviceLines([LOST, PERSON, PERSON]);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^what to do: the account it names is a person account there/);
    expect(lines[0]).toContain('point it to a business account');
  });

  it('says to activate a currency the org does not hold active, not to add a value to a picklist', () => {
    const [line, ...more] = refusalAdviceLines([CURRENCY, CURRENCY]);

    expect(more).toEqual([]);
    expect(line).toContain('Activate it there: Setup > Company Settings > Manage Currencies');
  });

  it('says nothing of a refusal whose own words are enough', () => {
    expect(refusalAdviceLines([LOST])).toEqual([]);
    const value =
      'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field';
    expect(refusalAdviceLines([value])).toEqual([]);
    expect(refusalAdviceLines([])).toEqual([]);
  });

  it('tells apart the refusals the panel words apart', () => {
    for (const error of [PERSON, CURRENCY]) {
      expect(hintVariantOf(error.split(':')[0], error)).toBeDefined();
      expect(refusalAdviceLines([error])).toHaveLength(1);
    }
    expect(hintVariantOf('INVALID_CROSS_REFERENCE_KEY', LOST)).toBeUndefined();
  });
});
