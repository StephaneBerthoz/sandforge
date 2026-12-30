import { describe, expect, it } from 'vitest';

import { NO_TIES, relationOf, tiesIn } from './recordTies.js';

const lookup = (name: string, referenceTo: string[], more: Record<string, unknown> = {}) => ({
  name,
  type: 'reference',
  referenceTo,
  ...more,
});

describe('what a describe says ties the records of an object', () => {
  it('lists its lookups to records, the masters among them, and none to a user or a setting of the org', () => {
    const { lookups } = tiesIn({
      fields: [
        { name: 'Name', type: 'string' },
        lookup('OwnerId', ['User', 'Group']),
        lookup('RecordTypeId', ['RecordType']),
        lookup('AccountId', ['Account'], { relationshipName: 'Account' }),
        lookup('Invoice__c', ['Invoice__c'], { relationshipOrder: 0, relationshipName: 'Bill__r' }),
        lookup('Site__c', ['Site__c'], { cascadeDelete: true }),
        lookup('RelatedId', ['Asset'], { polymorphicForeignKey: true }),
      ],
    });
    expect(lookups).toEqual([
      { name: 'AccountId', to: ['Account'], master: false, relation: 'Account' },
      { name: 'Invoice__c', to: ['Invoice__c'], master: true, relation: 'Bill__r' },
      { name: 'Site__c', to: ['Site__c'], master: true },
      { name: 'RelatedId', to: ['Asset'], master: false, several: true },
    ]);
  });

  it('tells the lookups a delete clears from those by which a record goes along, and from those that refuse it', () => {
    const { cleared, along } = tiesIn({
      childRelationships: [
        { childSObject: 'Case', field: 'ContactId' },
        { childSObject: 'Case', field: 'Second__c' },
        { childSObject: 'Badge__c', field: 'Contact__c', cascadeDelete: true },
        { childSObject: 'Order', field: 'BillToContactId', restrictedDelete: true },
        { childSObject: 'Note' },
      ],
    });
    expect([...cleared]).toEqual([['Case', ['ContactId', 'Second__c']]]);
    expect([...along]).toEqual([['Badge__c', ['Contact__c']]]);
  });

  it('says nothing of what is no describe', () => {
    expect(tiesIn({ fields: 'none' })).toBe(NO_TIES);
    expect(tiesIn(undefined)).toBe(NO_TIES);
  });

  it('names the relation a lookup is read through, the one its describe gives first', () => {
    expect(relationOf({ name: 'AccountId' })).toBe('Account');
    expect(relationOf({ name: 'Site__c' })).toBe('Site__r');
    expect(relationOf({ name: 'ns__Site__c' })).toBe('ns__Site__r');
    expect(relationOf({ name: 'Invoice__c', relation: 'Bill__r' })).toBe('Bill__r');
  });
});
