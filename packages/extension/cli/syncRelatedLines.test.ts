import { describe, it, expect } from 'vitest';
import { relatedLines } from './syncRelatedLines.js';

describe('relatedLines', () => {
  it('says how many related records were found, and that a bound left some out', () => {
    expect(
      relatedLines([
        { objectApiName: 'Contact', records: 12 },
        { objectApiName: 'Case', records: 50, cut: true },
      ]),
    ).toEqual([
      'Contact: only the records related to those of the other objects are read, 12 found',
      'Case: only the records related to those of the other objects are read, 50 found, and the ' +
        'bound of a read left others out',
    ]);
  });

  it('says an object no lookup ties to another is read whole', () => {
    expect(relatedLines([{ objectApiName: 'Region__c', records: 0, unrelated: true }])).toEqual([
      'Region__c: no lookup of the run ties it to another object, so every record its filter ' +
        'selects is read',
    ]);
  });

  it('says nothing of a run that reads no object so', () => {
    expect(relatedLines(undefined)).toEqual([]);
  });
});
