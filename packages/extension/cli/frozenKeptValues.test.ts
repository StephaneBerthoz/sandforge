import { describe, expect, it } from 'vitest';

import { contactPointsKeptLines, valuesNotKeptLines } from './frozenKeptValues.js';

describe('contactPointsKeptLines', () => {
  it('names each field with what it holds and how many, and the way out', () => {
    expect(
      contactPointsKeptLines([
        { field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 12 },
        { field: 'Case.Origin', kind: 'phone', values: 1 },
      ]),
    ).toEqual([
      '! the dataset holds, as its source does: 12 email address(es) in ' +
        'EmailMessage.ValidatedFromAddress, 1 phone number(s) in Case.Origin. The version that ' +
        'froze it kept what this one does not. Extract it again, and replace the copies already ' +
        'shared.',
    ]);
  });

  it('says nothing of a dataset that holds none', () => {
    expect(contactPointsKeptLines([])).toEqual([]);
    expect(contactPointsKeptLines(undefined)).toEqual([]);
  });
});

describe('valuesNotKeptLines', () => {
  it('names each field with how many values, and the rule that keeps them', () => {
    const [line, ...others] = valuesNotKeptLines([
      { field: 'Account.Level__c', values: 4 },
      { field: 'Opportunity.StageName', values: 1 },
    ]);

    expect(others).toEqual([]);
    expect(line).toContain('Account.Level__c (4), Opportunity.StageName (1)');
    expect(line).toContain('{"generator": "keep", "approved": true}');
  });

  it('says nothing when no value was emptied', () => {
    expect(valuesNotKeptLines([])).toEqual([]);
    expect(valuesNotKeptLines(undefined)).toEqual([]);
  });
});
