import { describe, expect, it } from 'vitest';
import { leftEmptyByField } from './cloneLeftAtTheStop.js';

describe('what a clone stopped before its end leaves undone', () => {
  it('counts by field the records whose lookup stays empty', () => {
    const owed = [
      { objectApiName: 'Account', fieldName: 'ParentId' },
      { objectApiName: 'Contact', fieldName: 'ReportsToId' },
      { objectApiName: 'Account', fieldName: 'ParentId' },
    ];

    expect(leftEmptyByField(owed)).toEqual({
      leftEmpty: [
        { objectApiName: 'Account', field: 'ParentId', records: 2 },
        { objectApiName: 'Contact', field: 'ReportsToId', records: 1 },
      ],
    });
    expect(leftEmptyByField([])).toEqual({});
  });
});
