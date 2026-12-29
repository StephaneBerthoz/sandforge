import { describe, expect, it } from 'vitest';
import { contactPointsOfKey, sfdmuKeyOf, type SfdmuKeyedEntry } from './sfdmuKeys.js';

/** An entry of an export, upserted unless it says otherwise. */
function entry(
  object: string,
  externalId?: string,
  sfdmuOperation = 'Upsert',
  renamed: Record<string, string> = {},
): SfdmuKeyedEntry {
  return {
    object,
    externalId,
    sfdmuOperation,
    targetNameOf: (field) => renamed[field] ?? field,
  };
}

/** The key of the last entry given, the others beside it. */
function keyOf(...entries: SfdmuKeyedEntry[]) {
  return sfdmuKeyOf(entries[entries.length - 1], entries);
}

describe('sfdmuKeyOf', () => {
  it('matches on the fields the export names, one to five of them', () => {
    expect(keyOf(entry('Account', 'Name'))).toEqual({ matchKey: ['Name'] });
    expect(keyOf(entry('Account', 'Name; Phone'))).toEqual({ matchKey: ['Name', 'Phone'] });
    expect(keyOf(entry('Case', 'Subject;Origin;Code__c', 'Update'))).toEqual({
      matchKey: ['Subject', 'Origin', 'Code__c'],
    });
    expect(
      keyOf(
        entry('Region__c', 'Name'),
        entry('Site__c', 'Region__r.Name;Name;City__c;Zip__c;Kind__c'),
      ),
    ).toEqual({ matchKey: ['Region__c', 'Name', 'City__c', 'Zip__c', 'Kind__c'] });
    expect(keyOf(entry('Account', 'Name;name;'))).toEqual({ matchKey: ['Name'] });
  });

  it('keeps one custom field as the External ID of an upsert, and matches an update on it', () => {
    expect(keyOf(entry('Account', 'Ext__c'))).toEqual({ externalIdField: 'Ext__c' });
    // Sync's update has no External ID: it would go by the source's Id.
    expect(keyOf(entry('Account', 'Ext__c', 'Update'))).toEqual({ matchKey: ['Ext__c'] });
  });

  it('names a field as its mapping does in the target', () => {
    const renamed = { Old__c: 'New__c', Name: 'Legacy_Name__c', Account__c: 'Customer__c' };
    expect(keyOf(entry('Case', 'Old__c', 'Upsert', renamed))).toEqual({
      externalIdField: 'New__c',
    });
    expect(keyOf(entry('Contact', 'Name', 'Update', renamed))).toEqual({
      matchKey: ['Legacy_Name__c'],
    });
    expect(
      keyOf(entry('Account', 'Name'), entry('Site__c', 'Account__r.Name', 'Upsert', renamed)),
    ).toEqual({ matchKey: ['Customer__c'] });
  });

  it('matches a contact and a lead on the names nobody can write as one', () => {
    for (const object of ['Contact', 'lead']) {
      expect(keyOf(entry(object, 'Name'))).toEqual({
        matchKey: ['LastName', 'FirstName'],
        personName: true,
      });
    }
    expect(keyOf(entry('Account', 'Name'), entry('Contact', 'Account.Name;Name'))).toEqual({
      matchKey: ['AccountId', 'LastName', 'FirstName'],
      personName: true,
    });
  });

  it('matches through a parent on the lookup to it, when the export keys the parent alike', () => {
    expect(
      keyOf(
        entry('Product2', 'Name'),
        entry('Pricebook2', 'Name', 'Update'),
        entry('PricebookEntry', 'Product2.Name;Pricebook2.Name'),
      ),
    ).toEqual({ matchKey: ['Product2Id', 'Pricebook2Id'] });
    // A custom lookup to a standard object, and to a custom one.
    expect(keyOf(entry('Account', 'Name'), entry('Site__c', 'Name;Account__r.Name'))).toEqual({
      matchKey: ['Name', 'Account__c'],
    });
    expect(keyOf(entry('Region__c', 'Code__c'), entry('Site__c', 'Region__r.Code__c'))).toEqual({
      matchKey: ['Region__c'],
    });
    // The standard objects whose lookups drop the 2 of their name.
    expect(keyOf(entry('Product2', 'Name'), entry('Feature__c', 'Product__r.Name;Name'))).toEqual({
      matchKey: ['Product__c', 'Name'],
    });
    // A parent keyed on two fields holds each of them in the target.
    const region = entry('Region__c', 'Name;Code__c');
    for (const key of ['Region__r.Name', 'Region__r.Code__c;Region__r.Name']) {
      expect(keyOf(region, entry('Site__c', key))).toEqual({ matchKey: ['Region__c'] });
    }
    // The parent's own key left to SFDMU is its name.
    expect(keyOf(entry('Region__c'), entry('Site__c', 'Region__r.Name'))).toEqual({
      matchKey: ['Region__c'],
    });
  });

  it('matches on the record type for the API name of one, whatever the export copies', () => {
    expect(keyOf(entry('Account', 'Name;RecordType.DeveloperName'))).toEqual({
      matchKey: ['Name', 'RecordTypeId'],
    });
    expect(
      keyOf(
        entry('RecordType', 'DeveloperName', 'Readonly'),
        entry('Case', 'RecordType.DeveloperName;Code__c', 'Update'),
      ),
    ).toEqual({ matchKey: ['RecordTypeId', 'Code__c'] });
    // Its label is the org's own, and a package's type is told by its namespace too.
    for (const field of ['Name', 'Id', 'DeveloperName;RecordType.Name']) {
      expect(keyOf(entry('Account', `Name;RecordType.${field}`))).toEqual({
        notCarried: 'parent',
      });
    }
  });

  it.each([
    ['Lead_Contact__r.Email', 'Lead_Contact__c'],
    // A standard relationship is no more told from its name.
    ['CustomerSigned.Email', 'CustomerSignedId'],
    ['Lead_Contact__r.Email;Name', 'Lead_Contact__c'],
  ])(
    'says of %s, through a relationship no object of the export is named after, which lookup it is',
    (externalId, lookup) => {
      // Said unmatched on the same field, of an export that upserts its
      // contacts on that very field.
      expect(keyOf(entry('Contact', 'Email'), entry('Contract', externalId))).toEqual({
        notCarried: 'unnamedParent',
        lookup,
      });
    },
  );

  it.each<[string, SfdmuKeyedEntry[]]>([
    ['is matched on another field', [entry('Account', 'AccountNumber')]],
    [
      'is inserted, so no record of the target is its copy yet',
      [entry('Account', 'Name', 'Insert')],
    ],
  ])('carries no key through a parent that %s', (_why, parents) => {
    expect(keyOf(...parents, entry('Site__c', 'Account__r.Name;Name'))).toEqual({
      notCarried: 'parent',
    });
  });

  it('carries no key through an object of its own kind, whose lookup is set after the write', () => {
    expect(keyOf(entry('Region__c', 'Region__r.Name;Name'))).toEqual({ notCarried: 'parent' });
    expect(keyOf(entry('Account', 'Parent.Name;Name'))).toEqual({ notCarried: 'parent' });
    expect(keyOf(entry('Contact', 'ReportsTo.Email'))).toEqual({ notCarried: 'parent' });
  });

  it('carries no key through a user, which no export copies', () => {
    expect(keyOf(entry('Account', 'Owner.Name;Name'))).toEqual({ notCarried: 'parent' });
  });

  it.each([
    'Name;Phone;Fax;Site;Industry;Rating',
    'Region__r.Name;Name;Phone;Fax;Site;Industry',
    'Name;Id',
    '$$Name$Phone',
    'Account__r.Owner.Name',
    'Name, Phone',
  ])('carries no key Sync cannot match on: %s', (externalId) => {
    expect(keyOf(entry('Account', externalId))).toEqual({ notCarried: 'fields' });
  });

  it('matches on the name, as SFDMU does, an object the export gives no key', () => {
    expect(keyOf(entry('Account'))).toEqual({ matchKey: ['Name'], byDefault: true });
    expect(keyOf(entry('Contact', ' ', 'Update'))).toEqual({
      matchKey: ['LastName', 'FirstName'],
      byDefault: true,
      personName: true,
    });
  });

  it('has no key for Id, nor fields to match on for a write that finds no record', () => {
    expect(keyOf(entry('Account', 'Id'))).toEqual({});
    expect(keyOf(entry('Account', undefined, 'Insert'))).toEqual({});
    expect(keyOf(entry('Account', 'Name;Phone', 'Insert'))).toEqual({});
    expect(keyOf(entry('Account', 'Ext__c', 'Insert'))).toEqual({ externalIdField: 'Ext__c' });
  });
});

describe('contactPointsOfKey', () => {
  it('names the fields of a key named for an email or a phone, which a run writes as read', () => {
    expect(contactPointsOfKey({ matchKey: ['LastName', 'Email'] })).toEqual(['Email']);
    expect(contactPointsOfKey({ matchKey: ['Name', 'MobilePhone', 'Fax'] })).toEqual([
      'MobilePhone',
      'Fax',
    ]);
    expect(contactPointsOfKey({ externalIdField: 'Login_Email__c' })).toEqual(['Login_Email__c']);
    expect(contactPointsOfKey({ matchKey: ['Name', 'AccountId'] })).toEqual([]);
    expect(contactPointsOfKey({ notCarried: 'fields' })).toEqual([]);
  });
});
