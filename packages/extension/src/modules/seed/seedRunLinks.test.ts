import { describe, expect, it } from 'vitest';
import type { SeedObjectConfig, SeedTemplate } from '@sandforge/shared';
import { seedRunLinksOf } from './seedRunLinks.js';

/** An object of a template, with the reference rules given. */
function object(
  objectApiName: string,
  references: Array<{ field: string; to: string }> = [],
): SeedObjectConfig {
  return {
    objectApiName,
    recordCount: 2,
    fieldRules: references.map(({ field, to }) => ({
      fieldApiName: field,
      ruleType: 'reference',
      config: { referenceObject: to },
    })),
    excludedFields: [],
    insertOrder: 0,
    batchSize: 200,
  };
}

describe('seedRunLinksOf', () => {
  it('declares each relation by where its parents come from, the ids alone of parents named by id', () => {
    const template: Pick<SeedTemplate, 'objects' | 'relations'> = {
      objects: [object('Account'), object('Contact'), object('Case'), object('Task')],
      relations: [
        {
          childObject: 'Contact',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'generated' },
          distribution: { mode: 'perParent', count: 2 },
        },
        {
          childObject: 'Case',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'existing', where: "Industry = 'Energy'", limit: 10 },
          distribution: { mode: 'ratio', ratio: 1 },
        },
        {
          childObject: 'Task',
          lookupField: 'WhatId',
          parentObject: 'Account',
          parents: { kind: 'records', ids: ['001000000000001AAA'] },
          distribution: { mode: 'perParent', count: 1 },
        },
        // A relation of an object the template does not write fills nothing.
        {
          childObject: 'Lead',
          lookupField: 'OwnerId',
          parentObject: 'User',
          parents: { kind: 'generated' },
          distribution: { mode: 'perParent', count: 1 },
        },
      ],
    };

    expect(seedRunLinksOf(template)).toEqual([
      { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'run' },
      { objectApiName: 'Case', field: 'AccountId', parentObject: 'Account', parents: 'org' },
      {
        objectApiName: 'Task',
        field: 'WhatId',
        parentObject: 'Account',
        parents: 'ids',
        ids: ['001000000000001AAA'],
      },
    ]);
  });

  it('declares a reference rule to an object of the run as the run’s, to any other as the org’s, and a lookup once', () => {
    const template: Pick<SeedTemplate, 'objects' | 'relations'> = {
      objects: [
        object('Account'),
        object('Contact', [{ field: 'AccountId', to: 'Account' }]),
        object('PricebookEntry', [{ field: 'Pricebook2Id', to: 'Pricebook2' }]),
      ],
      relations: [
        {
          childObject: 'Contact',
          lookupField: 'AccountId',
          parentObject: 'Account',
          parents: { kind: 'existing', limit: 5 },
          distribution: { mode: 'perParent', count: 1 },
        },
      ],
    };

    expect(seedRunLinksOf(template)).toEqual([
      { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'org' },
      {
        objectApiName: 'PricebookEntry',
        field: 'Pricebook2Id',
        parentObject: 'Pricebook2',
        parents: 'org',
      },
    ]);
  });

  it('declares nothing for a template with no lookup to fill', () => {
    expect(seedRunLinksOf({ objects: [object('Account')] })).toEqual([]);
  });
});
