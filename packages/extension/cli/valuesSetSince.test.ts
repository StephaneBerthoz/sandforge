import { describe, expect, it } from 'vitest';
import { valuesSetSinceLines } from './valuesSetSince.js';

describe('what a run says of the values someone set while it went on', () => {
  it('is a line a field, the first records named and the others counted', () => {
    expect(
      valuesSetSinceLines([
        { objectApiName: 'Contact', field: 'ReportsToId', count: 3, recordIds: ['003A', '003B'] },
        { objectApiName: 'Order', field: 'Status', count: 1, recordIds: ['801A'] },
      ]),
    ).toEqual([
      'set to another value since the run wrote the record, and left as it is: ' +
        'Contact.ReportsToId on 3 record(s): 003A, 003B and 1 more',
      'set to another value since the run wrote the record, and left as it is: ' +
        'Order.Status on 1 record(s): 801A',
    ]);
  });

  it('is nothing when nobody set any', () => {
    expect(valuesSetSinceLines()).toEqual([]);
  });
});
