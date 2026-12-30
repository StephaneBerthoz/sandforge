import { describe, expect, it } from 'vitest';

import { classifiedFieldsStatement } from '../core/precheck/classifiedObjects.js';
import { readOrgClassification } from '../core/precheck/readOrgClassification.js';
import { fieldsClassified, noFieldClassified } from './noFieldClassified.js';

const NOTHING = { totalSize: 0, done: true, records: [] };

describe('fieldsClassified', () => {
  it('answers the fields an org classifies among a row for each field of the objects named', async () => {
    const query = async (soql: string) => fieldsClassified(soql, { Lead: ['Email'] }, 'GDPR');

    const { objects, definitions } = await readOrgClassification({ query }, ['Lead', 'Badge__c']);

    expect([...(objects.get('Lead')?.fields.keys() ?? [])]).toEqual(['email']);
    expect(objects.get('Badge__c')).toEqual({ fields: new Map() });
    expect(definitions?.get('Badge__c')?.fields.has('id')).toBe(true);
  });

  it('answers a search of the fields in a group with those alone', () => {
    const searched = (column: 'ComplianceGroup' | 'SecurityClassification') =>
      fieldsClassified(classifiedFieldsStatement(['Lead', 'Badge__c'], column), {
        Badge__c: ['Owner_Name__c'],
      }).records.map((row) => (row as { QualifiedApiName: string }).QualifiedApiName);

    expect(searched('ComplianceGroup')).toEqual(['Owner_Name__c']);
    expect(searched('SecurityClassification')).toEqual([]);
  });
});

describe('noFieldClassified', () => {
  it('answers a row for each field of the objects named, none of them classified', async () => {
    const query = async (soql: string) => noFieldClassified(soql);

    const { objects } = await readOrgClassification({ query }, ['Lead', 'Badge__c']);

    expect([...objects.values()]).toEqual([{ fields: new Map() }, { fields: new Map() }]);
  });

  it('finds no classified field, and nothing of another object', () => {
    expect(noFieldClassified(classifiedFieldsStatement(['Lead'], 'ComplianceGroup'))).toEqual(
      NOTHING,
    );
    expect(noFieldClassified('SELECT Id FROM ApexTrigger')).toEqual(NOTHING);
  });
});
