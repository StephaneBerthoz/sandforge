import { describe, expect, it } from 'vitest';
import { REFUSALS, REFUSED_VALUES, answersInTurn, ordersOf } from './refusesInTurn.js';

describe('answersInTurn', () => {
  it('names one refusal a write, the first whose field the record holds, and then takes it', () => {
    const answer = answersInTurn([REFUSALS.address, REFUSALS.list]);

    expect(answer(REFUSED_VALUES).errorDetails).toEqual([REFUSALS.address]);
    expect(answer({ Tier__c: 'Gold', Price__c: 4 })).toMatchObject({
      success: false,
      errors: [`${REFUSALS.list.statusCode}: ${REFUSALS.list.message}`],
    });
    expect(answer({ Price__c: 4 })).toEqual({
      id: '003000000000901AAA',
      success: true,
      errors: [],
    });
  });
});

describe('ordersOf', () => {
  it('gives every order once, named by what comes in turn', () => {
    const orders = ordersOf(['a', 'b', 'c']);

    expect(orders).toHaveLength(6);
    expect(new Set(orders.map(([name]) => name)).size).toBe(6);
    expect(orders[1]).toEqual(['a, then c, then b', ['a', 'c', 'b']]);
  });
});
