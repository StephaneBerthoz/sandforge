import { describe, expect, it } from 'vitest';
import {
  changedSinceTheSample,
  goneSinceTheSample,
  leftAsideUnder,
  NOT_IN_THE_SOURCE,
  notInTheSource,
  OUTSIDE_THE_FILTER,
  outsideTheFilter,
} from './rowsLeftAsideWhy.js';

describe('why a row is left aside', () => {
  it('names the field that may not be left empty, the object it points at, and what became of the record', () => {
    const why = [
      notInTheSource,
      outsideTheFilter,
      changedSinceTheSample,
      goneSinceTheSample,
      leftAsideUnder,
    ].map((say) => say('Invoice__c', 'Invoice__c'));
    const start = 'Invoice__c may not be left empty, and names a Invoice__c record ';
    expect(why).toEqual([
      `${start}the source does not hold`,
      `${start}outside the Invoice__c filter`,
      `${start}outside the sample: changed since the sample`,
      `${start}gone from the source since the sample`,
      `${start}left aside`,
    ]);
  });

  it('tells a record the source does not hold from one it holds outside the filter', () => {
    expect(NOT_IN_THE_SOURCE.reason).toBe('the source does not hold it');
    expect(OUTSIDE_THE_FILTER.reason).toBe("the source holds it outside its object's filter");
  });
});
