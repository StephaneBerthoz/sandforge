import { describe, expect, it } from 'vitest';

import { describeToObjectDescribe } from './describeToObjectDescribe.js';

const rights = { createable: true, updateable: true, deletable: false, queryable: true };

describe('describeToObjectDescribe', () => {
  it('keeps what an object and its fields allow', () => {
    const described = describeToObjectDescribe({
      ...{ name: 'Contact', label: 'Contact', labelPlural: 'Contacts', keyPrefix: '003' },
      ...rights,
      fields: [
        {
          ...{ name: 'AccountId', label: 'Account ID', type: 'reference', length: 18 },
          ...{ nillable: true, createable: true, updateable: false },
          ...{ referenceTo: ['Account'], relationshipName: 'Account' },
        },
      ],
    });

    expect(described).toMatchObject({ name: 'Contact', keyPrefix: '003', ...rights });
    expect(described.fields).toHaveLength(1);
    expect(described.fields[0]).toMatchObject({
      ...{ name: 'AccountId', updateable: false, referenceTo: ['Account'], nillable: true },
    });
  });

  it('gives what an answer leaves out a value that promises nothing', () => {
    const described = describeToObjectDescribe({
      ...{ name: 'Note__c', label: 'Note', ...rights },
      fields: [{ name: 'Text__c', label: 'Text', type: 'string', createable: true }],
    });

    expect(described).toMatchObject({
      ...{ labelPlural: '', keyPrefix: null, custom: false },
      ...{ recordTypeInfos: [], childRelationships: [] },
    });
    expect(described.fields[0]).toMatchObject({
      ...{ length: 0, nillable: false, externalId: false, unique: false, calculated: false },
      ...{ referenceTo: [], picklistValues: [], defaultValue: null, permissionable: true },
    });
  });
});
