import { describe, expect, it } from 'vitest';

import { countsOf, platformRowsUnder, type OutsideHeld } from './platformRowsUnder.js';

describe('platformRowsUnder', () => {
  it('tells the posts Salesforce wrote of a record by their type, comments and likes', () => {
    const read = platformRowsUnder('FeedItem', 'ParentId');

    expect(read?.columns).toEqual(['Type', 'CommentCount', 'LikeCount']);
    const post = { Type: 'CreateRecordEvent', CommentCount: 0, LikeCount: 0 };
    expect(read?.isPlatform(post)).toBe(true);
    expect(read?.isPlatform({ ...post, Type: 'TrackedChange' })).toBe(true);
    expect(read?.isPlatform({ ...post, CommentCount: 1 })).toBe(false);
    expect(read?.isPlatform({ ...post, Type: 'TextPost' })).toBe(false);
  });

  it('takes every report of a duplicate rule on a record, and asks for no column more', () => {
    const read = platformRowsUnder('DuplicateRecordItem', 'RecordId');

    expect(read?.columns).toEqual([]);
    expect(read?.isPlatform({})).toBe(true);
  });

  it('tells the copy of an event in the calendar of a user it invites, whichever field names the record', () => {
    for (const field of ['WhatId', 'WhoId']) {
      const read = platformRowsUnder('Event', field);

      expect(read?.columns).toEqual(['IsChild']);
      expect(read?.isPlatform({ IsChild: true })).toBe(true);
      expect(read?.isPlatform({ IsChild: false })).toBe(false);
    }
  });

  it.each([
    ['Task', 'WhoId'],
    ['Case', 'AccountId'],
    ['FeedItem', 'RelatedRecordId'],
    ['FeedComment', 'ParentId'],
    ['DuplicateRecordItem', 'DuplicateRecordSetId'],
  ])('tells nothing of %s.%s', (child, field) => {
    expect(platformRowsUnder(child, field)).toBeUndefined();
  });
});

describe('countsOf', () => {
  it('counts the records and their parents per object, in the order of their names, objects held by none left out', () => {
    const held = new Map<string, OutsideHeld>([
      ['Task', { records: new Set(['t1', 't2']), parents: new Set(['c1']) }],
      ['Event', { records: new Set(), parents: new Set() }],
      ['Asset', { records: new Set(['a1']), parents: new Set(['c1']) }],
    ]);

    expect(countsOf(held)).toEqual([
      { objectApiName: 'Asset', count: 1, parents: 1 },
      { objectApiName: 'Task', count: 2, parents: 1 },
    ]);
  });
});
