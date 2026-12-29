import { describe, expect, it } from 'vitest';
import {
  clearedFlagsNote,
  heldForAnExcludedParent,
  heldForExcludedParentsOf,
  lookupsAtExcludedObjects,
  sentAlone,
  untypedFeedItem,
  untypedFeedItemNote,
} from './rowsLeftOut.js';
import type { TargetFieldDescribe } from './loadTypes.js';

const lookup = (name: string, target: string, over: Partial<TargetFieldDescribe> = {}) => ({
  name,
  type: 'reference',
  createable: true,
  nillable: false,
  defaultedOnCreate: false,
  referenceTo: [target],
  ...over,
});

const described = {
  name: 'Claim__c',
  fields: [
    lookup('Policy__c', 'InsurancePolicy'),
    lookup('Broker__c', 'InsurancePolicy', { nillable: true }),
    lookup('Account__c', 'Account'),
  ],
};

describe('the records a load leaves out for a parent the configuration excludes', () => {
  it('are those that leave empty a lookup the target requires at an excluded object', () => {
    const lookups = lookupsAtExcludedObjects('Claim__c', described, {
      excludedObjects: ['InsurancePolicy'],
    });
    expect(lookups).toEqual([{ field: 'Policy__c', excludedObject: 'InsurancePolicy' }]);

    const held = heldForAnExcludedParent(new Map([['Claim__c', lookups]]));
    const why = held('Claim__c', { Policy__c: '' });
    expect(held('Claim__c', { Policy__c: 'InsurancePolicy-000001' })).toBeUndefined();
    expect(why).toEqual({ field: 'Policy__c', value: '', noun: 'InsurancePolicy' });
    expect(
      heldForExcludedParentsOf([{ objectApiName: 'Claim__c', why: { rows: why! }, count: 2 }]),
    ).toEqual([
      {
        objectApiName: 'Claim__c',
        count: 2,
        note:
          '2 left out: Policy__c names an InsurancePolicy record, which excludedObjects leaves ' +
          'out — declare a placeholder in requiredLookupPlaceholders to load them',
      },
    ]);
  });

  it('are none once a placeholder is declared for the lookup', () => {
    expect(
      lookupsAtExcludedObjects('Claim__c', described, {
        excludedObjects: ['InsurancePolicy'],
        requiredLookupPlaceholders: { 'Claim__c.Policy__c': { name: 'Placeholder' } },
      }),
    ).toEqual([]);
  });
});

describe('the feed items whose type the dataset does not carry', () => {
  it('are left out, and said with the way to have them', () => {
    const why = untypedFeedItem('FeedItem', { Type: '' });

    expect(untypedFeedItem('FeedItem', { Type: 'TextPost' })).toBeUndefined();
    expect(untypedFeedItem('Task', {})).toBeUndefined();
    expect(untypedFeedItemNote(1, { rows: why! })).toBe(
      '1 feed item left out: the dataset does not carry its type, and a tracked change cannot be ' +
        'told from a post — extract the dataset again, with rules that keep FeedItem.Type',
    );
  });
});

describe('the events and tasks of a dataset', () => {
  const datasetOf = (objectApiName: string, rows: Array<Record<string, unknown>>) => ({
    datasetVersion: '1.0.0',
    objects: [
      { objectApiName, records: rows.map((fields, i) => ({ referenceId: `r${i}`, fields })) },
    ],
    recordTypes: {},
    personContactSidecar: [],
  });

  it('are said to hold what the rules left untold, and only then', () => {
    expect(
      clearedFlagsNote('Task', datasetOf('Task', [{ IsRecurrence: '' }, { IsRecurrence: false }])),
    ).toEqual([
      '1 sent, any of which may be a series beside its occurrences: the rules that extracted ' +
        'the dataset cleared IsRecurrence — extract it again to leave those out',
    ]);
    const told = datasetOf('Event', [{ IsChild: false }, {}]);
    expect(clearedFlagsNote('Event', told)).toEqual([]);
    expect(clearedFlagsNote('Task', told)).toEqual([]);
    expect(clearedFlagsNote('Account', datasetOf('Account', [{ IsChild: '' }]))).toEqual([]);
  });

  it('go without the pattern their whole series would be made from', () => {
    const sent = sentAlone(
      datasetOf('Event', [{ Subject: 'Visit', Recurrence2PatternText: 'RRULE:FREQ=DAILY' }]),
    );
    expect(sent.objects[0].records).toEqual([{ referenceId: 'r0', fields: { Subject: 'Visit' } }]);
  });
});
