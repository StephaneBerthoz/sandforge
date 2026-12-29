import { describe, it, expect } from 'vitest';
import { matchedLines } from './syncMatchedLines.js';

describe('matchedLines', () => {
  const user = {
    objectApiName: 'User',
    matchKey: ['Username'],
    named: 5,
    found: 5,
    notFound: 0,
    ambiguous: 0,
    empty: 0,
  };

  it('says what the lookups name in the target, and why the others keep the source’s ids', () => {
    expect(
      matchedLines([
        user,
        {
          ...user,
          objectApiName: 'Region__c',
          matchKey: ['Name', 'Code__c'],
          found: 1,
          notFound: 2,
          ambiguous: 1,
          empty: 1,
        },
      ]),
    ).toEqual([
      'matched on Username, never written: User, 5 found in the target of 5 the lookups name',
      'matched on Name, Code__c, never written: Region__c, 1 found in the target of 5 the lookups name',
      "  lookups left with the source's ids: 2 the target holds none of, 1 it holds several of, 1 with an empty field there",
    ]);
  });

  it('says nothing of a run that matches none', () => {
    expect(matchedLines(undefined)).toEqual([]);
  });
});
