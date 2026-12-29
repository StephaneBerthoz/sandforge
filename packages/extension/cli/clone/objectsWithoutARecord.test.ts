import { describe, expect, it } from 'vitest';

import { objectsWithoutARecord } from './objectsWithoutARecord.js';

const planOf = (...names: string[]) => ({
  objects: names.map((objectApiName) => ({ objectApiName })),
});

describe('objectsWithoutARecord', () => {
  it('counts the objects that have a record to write, and names those that have none', () => {
    expect(
      objectsWithoutARecord(
        { objectsRead: ['Account', 'Contact', 'Entitlement', 'Lead'] },
        planOf('Contact', 'Account'),
      ),
    ).toEqual([
      '  of the 4 object(s) the run may write, 2 have a record to write and 2 have none: ' +
        'Entitlement, Lead',
    ]);
  });

  it('says one in the singular, and matches names whatever their case', () => {
    expect(objectsWithoutARecord({ objectsRead: ['Account', 'Lead'] }, planOf('account'))).toEqual([
      '  of the 2 object(s) the run may write, 1 has a record to write and 1 has none: Lead',
    ]);
  });

  it('names ten at most, and says how many more', () => {
    const none = Array.from({ length: 12 }, (_, n) => `Empty_${n}__c`);
    expect(objectsWithoutARecord({ objectsRead: ['Account', ...none] }, planOf('Account'))).toEqual(
      [
        `  of the 13 object(s) the run may write, 1 has a record to write and 12 have none: ` +
          `${none.slice(0, 10).join(', ')} and 2 more`,
      ],
    );
  });

  it('has no line when each object has a record', () => {
    expect(objectsWithoutARecord({ objectsRead: ['Account'] }, planOf('Account', 'Task'))).toEqual(
      [],
    );
  });
});
