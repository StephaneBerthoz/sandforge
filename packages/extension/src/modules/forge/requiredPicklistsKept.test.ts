import { describe, expect, it } from 'vitest';
import { RequiredPicklistsKept } from './requiredPicklistsKept.js';

/** What is left of copies that each hold `[read, now]`, all of one record type. */
const leftOf = (copies: ReadonlyArray<readonly [unknown, unknown]>, idsShown = 5) => {
  const kept = new RequiredPicklistsKept(idsShown);
  copies.forEach(([read, now], n) => kept.take('gender__c', ['012A'], `copy ${n}`, read, now));
  return kept.leftIn('gender__c');
};

const NONE = { records: 0, ids: [] };

describe('RequiredPicklistsKept', () => {
  it('takes one value held by every copy for the run’s, whatever each source held', () => {
    expect(leftOf([])).toEqual(NONE);
    expect(leftOf([['F', 'F']])).toEqual(NONE);
    expect(leftOf(['F', 'M', 'X', null].map((read) => [read, 'F'] as const))).toEqual(NONE);
  });

  it('counts every copy when each keeps its own and they differ', () => {
    const untouched = ['F', 'M', 'F'].map((value) => [value, value] as const);
    expect(leftOf(untouched)).toEqual({ records: 3, ids: ['copy 0', 'copy 2', 'copy 1'] });
    expect(leftOf(untouched, 2)).toEqual({ records: 3, ids: ['copy 0', 'copy 2'] });
  });

  it('is not misled by a copy someone changed or emptied since, however alike the sources were', () => {
    const alike = Array.from({ length: 9 }, () => ['F', 'F'] as const);
    expect(leftOf([...alike, ['F', 'M']])).toEqual(NONE);
    expect(leftOf([...alike, ['F', null]])).toEqual(NONE);
  });

  it('counts the copy that kept its own where another took one, two values being as common', () => {
    expect(
      leftOf([
        ['F', 'F'],
        ['F', 'M'],
      ]),
    ).toEqual({ records: 1, ids: ['copy 0'] });
  });

  it('weighs the copies of each record type apart', () => {
    const kept = new RequiredPicklistsKept(5);
    kept.take('gender__c', ['012A', 'FR'], 'a', 'F', 'F');
    kept.take('gender__c', ['012A', 'BE'], 'b', 'M', 'M');
    kept.take('gender__c', ['012B', undefined], 'c', 'X', 'X');
    expect(kept.leftIn('gender__c')).toEqual(NONE);
    kept.take('gender__c', ['012B', null], 'd', 'M', 'M');
    expect(kept.leftIn('gender__c')).toEqual({ records: 2, ids: ['c', 'd'] });
    expect(kept.leftIn('status__c')).toEqual(NONE);
  });
});
