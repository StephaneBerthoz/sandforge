import { describe, it, expect } from 'vitest';
import type { FieldInfo } from '../ForgeExecutor.js';
import { RecordScopeCache } from '../RecordScopeCache.js';
import {
  bringsItsParentAlone,
  lookupsBroughtById,
  objectsBroughtById,
  scopeOfTheRun,
  type ReadsOfARun,
} from './ParentsBrought.js';

const CATALOG = new Set(['Product2']);

const lookup = (name: string, to: string[], overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: false,
  isReference: true,
  referenceTo: to,
  nillable: false,
  ...overrides,
});

const run = (
  overrides: Partial<ReadsOfARun> = {},
  config: Partial<ReadsOfARun['config']> = {},
): ReadsOfARun => ({
  config: {
    rootObjectApiName: 'Opportunity',
    referenceFallback: 'nullify',
    referenceDataObjects: new Set(['Region__c']),
    ...config,
  },
  readObjects: new Set(['Opportunity', 'Contact', 'Product2', 'Region__c', 'Asset', 'Case']),
  failedObjects: new Set(['Asset']),
  notCreatable: new Set(['Case']),
  ...overrides,
});

describe('objectsBroughtById', () => {
  it('names the objects the run reads, but its root, the catalog, and those it cannot write or maps', () => {
    expect([...objectsBroughtById(run(), CATALOG)]).toEqual(['Contact']);
  });

  it('names none from a product, under every sale it was part of', () => {
    expect(objectsBroughtById(run({}, { rootObjectApiName: 'Product2' }), CATALOG).size).toBe(0);
  });

  it('names none for a run that keeps the ids of the source, nor for one with no root', () => {
    expect(objectsBroughtById(run({}, { referenceFallback: 'keep' }), CATALOG).size).toBe(0);
    expect(objectsBroughtById(run({}, { rootObjectApiName: undefined }), CATALOG).size).toBe(0);
  });
});

describe('lookupsBroughtById', () => {
  const objects = new Set(['Contact', 'Account']);

  it('takes a lookup the row may not leave empty, at one object the run reads by id', () => {
    const fields = [
      lookup('ContactId', ['Contact']),
      lookup('Second__c', ['Contact'], { nillable: true }),
      lookup('WhoId', ['Contact', 'Lead']),
      lookup('LeadId', ['Lead']),
      lookup('Filled__c', ['Contact'], { createable: false, updateable: false }),
    ];
    expect([...lookupsBroughtById('OpportunityContactRole', fields, objects)]).toEqual([
      'ContactId',
    ]);
  });

  it('leaves out a lookup the user left out, and one at the object itself', () => {
    const fields = [lookup('ContactId', ['Contact'])];
    expect(lookupsBroughtById('Role__c', fields, objects, ['ContactId']).size).toBe(0);
    expect(lookupsBroughtById('Contact', fields, objects).size).toBe(0);
  });

  it('never brings the contact of an account’s relation, whose own account stays out', () => {
    const fields = [lookup('AccountId', ['Account']), lookup('ContactId', ['Contact'])];
    expect([...lookupsBroughtById('AccountContactRelation', fields, objects)]).toEqual([
      'AccountId',
    ]);
  });

  it('brings none when no object is read by id', () => {
    const fields = [lookup('ContactId', ['Contact'])];
    expect(lookupsBroughtById('Role__c', fields, undefined).size).toBe(0);
    expect(lookupsBroughtById('Role__c', fields, new Set()).size).toBe(0);
  });
});

describe('bringsItsParentAlone', () => {
  const fields = [lookup('OpportunityId', ['Opportunity']), lookup('ContactId', ['Contact'])];
  const cache = new RecordScopeCache();
  cache.addReached('Opportunity', ['006A']);
  cache.addReached('OpportunityContactRole', ['00K1', '00K2']);

  it('holds for a row found under the root, through its lookup at the other parent', () => {
    const alone = bringsItsParentAlone(
      { ...run(), scopeCache: cache },
      'OpportunityContactRole',
      fields,
      CATALOG,
    );
    expect(alone({ Id: '00K1', OpportunityId: '006A' }, 'ContactId')).toBe(true);
    expect(alone({ Id: '00K1', OpportunityId: '006A' }, 'OpportunityId')).toBe(false);
    // Under another deal, or read by its id because a row names it.
    expect(alone({ Id: '00K2', OpportunityId: '006B' }, 'ContactId')).toBe(false);
    expect(alone({ Id: '00K9', OpportunityId: '006A' }, 'ContactId')).toBe(false);
  });

  it('holds for no row of a run of whole tables', () => {
    const alone = bringsItsParentAlone(
      { ...run(), scopeCache: null },
      'OpportunityContactRole',
      fields,
      CATALOG,
    );
    expect(alone({ Id: '00K1', OpportunityId: '006A' }, 'ContactId')).toBe(false);
  });
});

describe('scopeOfTheRun', () => {
  it('hands a read the graph’s edges, the roots, and the objects of the run', () => {
    const edges = [
      {
        sourceObject: 'Opportunity',
        targetObject: 'Contact',
        relationshipName: 'r',
        type: 'lookup' as const,
      },
    ];
    const scopeCache = new RecordScopeCache();
    const ids = new Set(['006A']);
    const { config, ...reads } = run();
    const scopeOf = (owners: 'same' | 'me') =>
      scopeOfTheRun(
        {
          ...reads,
          config: { ...config, owners },
          graph: { edges },
          scopedBuilder: null,
          scopeCache,
          roots: { ids },
        },
        CATALOG,
      );
    expect(scopeOf('me')).toEqual({
      edges,
      scopedBuilder: null,
      scopeCache,
      rootObjectApiName: 'Opportunity',
      rootRecordId: undefined,
      rootRecordIds: ids,
      readObjects: run().readObjects,
      catalog: CATALOG,
      broughtById: new Set(['Contact']),
      usersToo: false,
    });
    // Found again in the target, the users of a run that keeps the owners.
    expect(scopeOf('same').usersToo).toBe(true);
  });
});
