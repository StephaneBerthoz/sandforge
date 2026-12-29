import { describe, expect, it } from 'vitest';
import type { FieldInfo } from '../ForgeExecutor.js';
import { requiredLeftEmpty } from './SimulationGaps.js';
import {
  asTheTargetRequires,
  lookupsOfARequiredCycle,
  requiredInTarget,
  requiredLookupEdges,
} from './targetRequiredLookups.js';

const lookup = (name: string, parent: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: [parent],
  nillable: true,
  ...more,
});
const required = { nillable: false } as const;

describe('asTheTargetRequires', () => {
  const source = [lookup('Main__c', 'Contact'), lookup('ParentId', 'Account')];

  it('says required the lookup the target takes no row without, and leaves the others as the source has them', () => {
    const fields = asTheTargetRequires('Account', source, [
      lookup('Main__c', 'Contact', required),
      lookup('ParentId', 'Account'),
    ]);

    expect(fields.map((f) => [f.name, f.nillable])).toEqual([
      ['Main__c', false],
      ['ParentId', true],
    ]);
  });

  it('reads the target under the name a field map writes the lookup', () => {
    const fields = asTheTargetRequires(
      'Account',
      source,
      [lookup('Main__c', 'Contact', required), lookup('Key__c', 'Account', required)],
      { Main__c: 'Other__c', ParentId: 'Key__c' },
    );

    expect(fields.filter((f) => f.nillable === false).map((f) => f.name)).toEqual(['ParentId']);
  });

  it.each([
    ['the platform fills in at insert', { defaultedOnCreate: true }],
    ['no insert sets', { createable: false }],
  ])('asks nothing of a lookup %s', (_, more) => {
    expect(
      asTheTargetRequires('Account', source, [
        lookup('Main__c', 'Contact', { ...required, ...more }),
      ]),
    ).toBe(source);
  });

  it('keeps the word of the source where the target has no describe', () => {
    expect(asTheTargetRequires('Account', source, undefined)).toBe(source);
  });

  it('says the account of an order required, which its describe calls optional', () => {
    const order = [lookup('AccountId', 'Account'), lookup('ContractId', 'Contract')];

    const fields = asTheTargetRequires('Order', order, order);

    expect(
      requiredLookupEdges(new Set(['Account', 'Contract']), new Map([['Order', fields]])),
    ).toEqual([
      expect.objectContaining({ sourceObject: 'Account', targetObject: 'Order', required: true }),
    ]);
  });
});

describe('requiredLookupEdges', () => {
  it('joins two objects of the run by a lookup a write can set, and no object to itself', () => {
    const edges = requiredLookupEdges(
      new Set(['Account', 'Contact']),
      new Map([
        [
          'Account',
          [
            lookup('Main__c', 'Contact', required),
            lookup('ParentId', 'Account', required),
            lookup('Owner__c', 'User', required),
            lookup('PersonContactId', 'Contact', {
              ...required,
              createable: false,
              updateable: false,
            }),
          ],
        ],
      ]),
    );

    expect(edges.map((e) => [e.sourceObject, e.targetObject, e.relationshipName])).toEqual([
      ['Contact', 'Account', 'Main__c'],
    ]);
  });
});

describe('the account of an order', () => {
  const fields = [lookup('AccountId', 'Account'), lookup('ContractId', 'Contract')];

  it.each([
    ['neither an account nor a contract', {}, ['AccountId']],
    ['an account', { AccountId: '001000000000001AAA' }, []],
    // Not seen refused: counted as an order that goes in.
    ['a contract alone', { ContractId: '800000000000001AAA' }, []],
  ])('is asked of an order that names %s', (_, payload, asked) => {
    expect(requiredLeftEmpty('Order', payload, {}, fields).map((f) => f.name)).toEqual(asked);
  });

  it('is asked of no other object', () => {
    expect(requiredLeftEmpty('Case', {}, {}, fields)).toEqual([]);
  });
});

describe('requiredInTarget', () => {
  it.each<[string, Partial<FieldInfo>, boolean]>([
    ['a field no row may leave empty', required, true],
    ['one it may', { nillable: true }, false],
    ['one the platform fills in', { ...required, defaultedOnCreate: true }, false],
    ['a checkbox', { ...required, type: 'boolean' }, false],
    ['one no insert sets', { ...required, createable: false }, false],
  ])('is said of %s', (_, more, asked) => {
    expect(requiredInTarget(lookup('Field__c', 'Account', more))).toBe(asked);
  });
});

describe('lookupsOfARequiredCycle', () => {
  const described = (name: string, parents: string[], nillable = false) => ({
    name,
    createable: true,
    nillable,
    defaultedOnCreate: false,
    referenceTo: parents,
  });

  it('names each lookup of a cycle the target requires throughout, whatever its length', () => {
    const fields = new Map([
      ['Account', [described('Main__c', ['Contact'])]],
      ['Contact', [described('Firm__c', ['Firm__c'])]],
      ['Firm__c', [described('Account__c', ['Account'])]],
      ['Case', [described('AccountId', ['Account'])]],
    ]);

    expect(lookupsOfARequiredCycle(fields)).toEqual([
      { objectApiName: 'Account', field: 'Main__c', parent: 'Contact' },
      { objectApiName: 'Contact', field: 'Firm__c', parent: 'Firm__c' },
      { objectApiName: 'Firm__c', field: 'Account__c', parent: 'Account' },
    ]);
  });

  it.each([
    ['one of its lookups may be left empty', described('AccountId', ['Account'], true)],
    ['one of them can name another object', described('AccountId', ['Account', 'Lead'])],
    ['one of them names an object outside the run', described('AccountId', ['Firm__c'])],
  ])('names none where %s: an order writes both', (_, ofTheContact) => {
    expect(
      lookupsOfARequiredCycle(
        new Map([
          ['Account', [described('Main__c', ['Contact'])]],
          ['Contact', [ofTheContact]],
        ]),
      ),
    ).toEqual([]);
  });
});
