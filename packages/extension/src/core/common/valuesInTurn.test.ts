import { describe, expect, it } from 'vitest';
import { MOST_FOR_A_RULE, MOST_FOR_VALUES, isOfAValue, kindSpent } from './valuesInTurn.js';

const list = { refusedBy: 'restricted-picklist' } as const;
const address = { refusedBy: 'invalid-email' } as const;
const rule = { refusedBy: 'validation-rule' } as const;

const times = <T>(count: number, of: T): T[] => Array.from({ length: count }, () => of);

describe('kindSpent', () => {
  it('lets a record go again for each kind of refusal, whatever it went again for before', () => {
    const before = [[list], [address], ...times(MOST_FOR_A_RULE - 1, [rule])];

    for (const named of [[list], [address], [rule], [list, address, rule]]) {
      expect(kindSpent(named, before)).toBeUndefined();
    }
  });

  it('gives up on a rule that goes on refusing it, and not yet on its lists or its addresses', () => {
    const before = times(MOST_FOR_A_RULE, [rule, list]);

    expect(kindSpent([rule], before)).toEqual({
      refusedBy: 'validation-rule',
      times: MOST_FOR_A_RULE,
    });
    expect(kindSpent([list, rule], before)?.refusedBy).toBe('validation-rule');
    expect(kindSpent([list], before)).toBeUndefined();
    expect(kindSpent([address], before)).toBeUndefined();
  });

  it('gives up on a target that refuses a value without end', () => {
    expect(kindSpent([list], times(MOST_FOR_VALUES - 1, [list]))).toBeUndefined();
    const spent = kindSpent([list], times(MOST_FOR_VALUES, [list]));
    expect(spent).toEqual({ refusedBy: 'restricted-picklist', times: MOST_FOR_VALUES });
    expect(spent && isOfAValue(spent)).toBe(true);
    expect(isOfAValue({ refusedBy: 'validation-rule', times: 3 })).toBe(false);
  });

  it('counts a write once, however many fields of a kind it went without', () => {
    expect(kindSpent([rule], [times(5, rule)])).toBeUndefined();
  });
});
