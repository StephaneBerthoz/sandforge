import { describe, expect, it } from 'vitest';
import { targetDescribeOf } from './targetDescribe.js';

/** What jsforce's describe answers of an object, the part read here. */
function described(
  fields: Array<Record<string, unknown>>,
  more: Record<string, unknown> = {},
): Parameters<typeof targetDescribeOf>[0] {
  return {
    name: 'Contact',
    createable: true,
    childRelationships: [],
    fields,
    ...more,
  } as unknown as Parameters<typeof targetDescribeOf>[0];
}

describe('targetDescribeOf', () => {
  it('keeps the length of a field that has one, which a mask is held to, and none of a field that has none', () => {
    const { fields } = targetDescribeOf(
      described([
        { name: 'Email', type: 'email', length: 40, createable: true },
        { name: 'Birthdate', type: 'date', length: 0, createable: true },
      ]),
    );

    expect(fields[0]).toMatchObject({ name: 'Email', type: 'email', length: 40 });
    expect(fields[1]).not.toHaveProperty('length');
  });

  it('says which field is an External ID, which a write may find records by', () => {
    const { fields } = targetDescribeOf(
      described([
        { name: 'Legacy_Id__c', type: 'string', externalId: true },
        { name: 'LastName', type: 'string', externalId: false },
      ]),
    );

    expect(fields[0]).toMatchObject({ externalId: true });
    expect(fields[1]).not.toHaveProperty('externalId');
  });

  it('keeps the digits a field of numbers takes, by which a mobile is told from a count, and none of another', () => {
    const { fields } = targetDescribeOf(
      described([
        { name: 'Mobile__c', type: 'double', precision: 18, scale: 0, digits: 0 },
        { name: 'Phone', type: 'phone', precision: 0, scale: 0, digits: 0 },
      ]),
    );

    expect(fields[0]).toMatchObject({ precision: 18, scale: 0 });
    expect(fields[0]).not.toHaveProperty('digits');
    expect(fields[1]).not.toHaveProperty('precision');
  });

  it('reads what the describe leaves out as the load takes it', () => {
    const { fields } = targetDescribeOf(described([{ name: 'LastName', type: 'string' }]));

    expect(fields).toEqual([
      {
        name: 'LastName',
        type: 'string',
        createable: false,
        nillable: true,
        defaultedOnCreate: false,
        referenceTo: [],
        restrictedPicklist: false,
        picklistValues: [],
        updateable: true,
        unique: false,
        nameField: false,
      },
    ]);
  });

  it('keeps the lookup filter, the compound and the picklist values', () => {
    const { fields } = targetDescribeOf(
      described([
        {
          name: 'AccountId',
          type: 'reference',
          referenceTo: ['Account'],
          filteredLookupInfo: { optionalFilter: true },
        },
        { name: 'MailingCity', type: 'string', compoundFieldName: 'MailingAddress' },
        {
          name: 'LeadSource',
          type: 'picklist',
          restrictedPicklist: true,
          picklistValues: [{ value: 'Web' }, { value: 'Fax', active: false }],
        },
      ]),
    );

    expect(fields[0]).toMatchObject({
      referenceTo: ['Account'],
      lookupFilter: { optional: true },
    });
    expect(fields[1]).toMatchObject({ compoundFieldName: 'MailingAddress' });
    expect(fields[2]).toMatchObject({
      restrictedPicklist: true,
      picklistValues: [
        { value: 'Web', active: true },
        { value: 'Fax', active: false },
      ],
    });
  });

  it('keeps the record types that have a developer name, and what goes with a record deleted', () => {
    const read = targetDescribeOf(
      described([], {
        recordTypeInfos: [
          { name: 'Master', recordTypeId: '012000000000000AAA', available: true, master: true },
          {
            name: 'Partner',
            developerName: 'Partner',
            recordTypeId: '012000000000001AAA',
            available: true,
            master: false,
            active: true,
            defaultRecordTypeMapping: true,
          },
        ],
        childRelationships: [{ childSObject: 'Case', field: 'ContactId', cascadeDelete: true }],
      }),
    );

    expect(read.recordTypeInfos).toEqual([
      {
        developerName: 'Partner',
        recordTypeId: '012000000000001AAA',
        available: true,
        name: 'Partner',
        master: false,
        defaultRecordTypeMapping: true,
        active: true,
      },
    ]);
    expect(read.cascadeChildren).toEqual([{ childSObject: 'Case', field: 'ContactId' }]);
  });
});
