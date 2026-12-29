import { describe, expect, it } from 'vitest';

import { outsideAlongOf } from './outsideAlong.js';

/*
 * The objects of what a rewind's deletions take along that no line of its
 * journal names, from the plan of a pass and the read it was made on.
 */

type Diff = Parameters<typeof outsideAlongOf>[0];
type Plan = Parameters<typeof outsideAlongOf>[1];

const object = (objectApiName: string, ...outside: Array<[string, number]>) => ({
  objectApiName,
  outside: outside.map(([child, count]) => ({ objectApiName: child, count, parents: 1 })),
});

const diff = {
  objects: [
    object('Account', ['Contact', 2], ['Asset', 0]),
    object('Opportunity', ['Quote', 1]),
    object('Case', ['CaseComment', 1]),
  ],
  unseen: [
    { objectApiName: 'Account', children: ['Task', 'Event'], records: 1 },
    { objectApiName: 'Case', children: ['EmailMessage'], records: 1 },
  ],
} as unknown as Diff;

/** A plan that deletes accounts, their opportunities going with them, and no case. */
const plan = {
  objects: [
    { objectApiName: 'Account', deleted: 1, withParentDeleted: 0 },
    { objectApiName: 'Case', deleted: 0, withParentDeleted: 0 },
  ],
  along: [{ objectApiName: 'Opportunity', count: 1, file: 'along' }],
} as unknown as Plan;

describe('outsideAlongOf', () => {
  it('names what hangs from what it deletes and from what goes along, and nothing from what it keeps', () => {
    expect(outsideAlongOf(diff, plan, true)).toEqual({
      outside: ['Contact', 'Quote'],
      unseen: ['Event', 'Task'],
    });
  });

  it('names those with a parent deleted alike', () => {
    const withParent = {
      objects: [{ objectApiName: 'Case', deleted: 0, withParentDeleted: 1 }],
      along: [],
    } as unknown as Plan;
    expect(outsideAlongOf(diff, withParent, true)).toEqual({
      outside: ['CaseComment'],
      unseen: ['EmailMessage'],
    });
  });

  it('names nothing outside the checkpoint when none of it was accepted to go, and what is out of sight all the same', () => {
    expect(outsideAlongOf(diff, plan, false)).toEqual({ outside: [], unseen: ['Event', 'Task'] });
  });

  it('names what Salesforce wrote about what it deletes whether or not anything outside was accepted, and nothing of what it keeps', () => {
    const posts = [{ objectApiName: 'FeedItem', count: 1, parents: 1 }];
    const written = {
      objects: [
        { ...object('Account', ['Contact', 2]), platformRows: posts },
        {
          ...object('Case'),
          platformRows: [{ objectApiName: 'DuplicateRecordItem', count: 1, parents: 1 }],
        },
      ],
    } as unknown as Diff;

    expect(outsideAlongOf(written, plan, false).outside).toEqual(['FeedItem']);
    expect(outsideAlongOf(written, plan, true).outside).toEqual(['Contact', 'FeedItem']);
  });
});
