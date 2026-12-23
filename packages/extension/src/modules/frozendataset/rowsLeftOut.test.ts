import { describe, expect, it } from 'vitest';
import {
  heldForAnExcludedParent,
  heldForExcludedParentsOf,
  lookupsAtExcludedObjects,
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
