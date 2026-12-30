import { describe, expect, it } from 'vitest';
import type { AccountKind } from '../../core/common/platformRecords.js';
import type { MissingRequiredField } from './loadTypes.js';
import {
  defaultGiven,
  heldTo,
  placeholderKeyOf,
  recordsAsSent,
  type PlaceholderPlan,
} from './requiredFills.js';

const missing = (over: Partial<MissingRequiredField> = {}): MissingRequiredField => ({
  objectApiName: 'Visit__c',
  field: 'Reason__c',
  isLookup: false,
  referenceTo: [],
  ...over,
});
const visit = (rank: number, fields: Record<string, unknown> = {}) => ({
  referenceId: `Visit__c-00000${rank}`,
  fields,
});
const RANKS = new Map([1, 2, 3].map((rank) => [`Visit__c-00000${rank}`, rank]));
const declared = (value: unknown) => ({ 'Visit__c.Reason__c': value });
const shop: PlaceholderPlan = {
  kind: 'placeholder',
  missing: missing({ field: 'Shop__c', isLookup: true, referenceTo: ['Account'] }),
  key: 'Visit__c.Shop__c',
  name: 'Placeholder',
  targetObject: 'Account',
};

describe('defaultGiven', () => {
  it('gives each record the value declared, in the spelling of the list of the target', () => {
    const { value, perRecord, of } = defaultGiven(
      missing({ activeValues: ['Survey'] }),
      declared('survey'),
      RANKS,
    );

    expect([value, perRecord, of('Visit__c-000002')]).toEqual(['Survey', undefined, 'Survey']);
  });

  it('gives each a value of its own where the field is unique, or the value carries a token', () => {
    const unique = defaultGiven(missing({ distinct: 'unique' }), declared('Visit'), RANKS);
    const token = defaultGiven(missing(), declared('{n} of {referenceId}'), RANKS);

    expect([unique.perRecord, unique.of('Visit__c-000002')]).toEqual(['unique', 'Visit 2']);
    expect([token.perRecord, token.of('Visit__c-000003')]).toEqual([
      'token',
      '3 of Visit__c-000003',
    ]);
  });

  it('gives nothing where the configuration declares none', () => {
    expect(defaultGiven(missing(), {}, RANKS).value).toBeUndefined();
    expect(defaultGiven(missing(), undefined, RANKS).of('Visit__c-000001')).toBeUndefined();
  });
});

describe('heldTo', () => {
  it('keeps the accounts of the kind the field is required of, and every record of any other', () => {
    const accounts = [{ referenceId: 'A-1' }, { referenceId: 'A-2' }];
    const kindOf = (id: string) => (id === 'A-1' ? 'person' : 'business') as AccountKind;

    expect(heldTo(missing({ accountKind: 'person' }), accounts, kindOf)).toEqual([accounts[0]]);
    expect(heldTo(missing(), accounts, kindOf)).toEqual(accounts);
  });
});

describe('recordsAsSent', () => {
  const load = (over: Partial<Parameters<typeof recordsAsSent>[0]> = {}) => ({
    alignedByObject: new Map([
      ['Visit__c', [visit(1, { Reason__c: 'Sale' }), visit(2, { Reason__c: '' }), visit(3)]],
      ['Account', [{ referenceId: 'Account-000001', fields: { Name: 'Prospect' } }]],
    ]),
    plans: [{ kind: 'default' as const, missing: missing() }, shop],
    reused: new Set<string>(['Visit__c-000003']),
    ranks: RANKS,
    accountKindOf: () => 'business' as AccountKind,
    ...over,
  });

  it('fills what the records it writes leave empty, and neither those it links nor the ones aligned', () => {
    const given = load();

    const sent = recordsAsSent(given, declared('Survey'));

    const placeholder = placeholderKeyOf(shop);
    expect(sent.get('Visit__c')!.map(({ fields }) => fields)).toEqual([
      { Reason__c: 'Sale', Shop__c: placeholder },
      { Reason__c: 'Survey', Shop__c: placeholder },
      {},
    ]);
    expect(placeholder).toBe('placeholder:Account:Visit__c.Shop__c');
    expect(given.alignedByObject.get('Visit__c')![1].fields).toEqual({ Reason__c: '' });
    expect(sent.get('Account')).toBe(given.alignedByObject.get('Account'));
  });

  it('keeps the records aligned where nothing is to fill', () => {
    const given = load({ plans: [] });

    expect(recordsAsSent(given, undefined).get('Visit__c')).toBe(
      given.alignedByObject.get('Visit__c'),
    );
  });
});
