import { describe, expect, it } from 'vitest';

import { describedFieldsOf, type SeedDescribeField } from './describedFields.js';
import { requiredLeftEmptyIn } from './requiredLeftEmpty.js';

/** What a dry run answers for `records` of an object of these fields. */
const answer = (
  fields: SeedDescribeField[],
  records: Record<string, unknown>[],
  objectApiName = 'Contact',
) => {
  let next = 0;
  return requiredLeftEmptyIn(describedFieldsOf(async () => ({ fields })))(
    objectApiName,
    records,
    () => `dry-${next++}`,
  );
};

const LAST_NAME: SeedDescribeField = {
  name: 'LastName',
  type: 'string',
  createable: true,
  nillable: false,
  defaultedOnCreate: false,
};
const EMPTY = 'REQUIRED_FIELD_MISSING: Required fields would stay empty: [LastName]';

describe('what a dry run answers in place of the org', () => {
  it('refuses each record that leaves a required field empty, and plans the others', async () => {
    const said = await answer(
      [LAST_NAME, { name: 'Title', createable: true, nillable: true }],
      [{ LastName: 'Martin' }, { Title: 'CEO' }, { LastName: '' }, { LastName: null }],
    );
    expect(said).toEqual({
      successIds: ['dry-0'],
      errors: [EMPTY, EMPTY, EMPTY],
      rows: [{ id: 'dry-0' }, { error: EMPTY }, { error: EMPTY }, { error: EMPTY }],
    });
  });

  it('names every field a record lacks, a lookup among them, and none the org fills or takes no value of', async () => {
    const said = await answer(
      [
        LAST_NAME,
        { name: 'Account__c', type: 'reference', createable: true, nillable: false },
        { name: 'Agreed__c', type: 'boolean', createable: true, nillable: false },
        { name: 'OwnerId', createable: true, nillable: false, defaultedOnCreate: true },
        { name: 'Rank__c', createable: true, nillable: false, defaultValue: '1' },
        { name: 'Id', createable: false, nillable: false },
      ],
      [{ Agreed__c: false }],
    );
    expect(said.errors).toEqual([
      'REQUIRED_FIELD_MISSING: Required fields would stay empty: [LastName, Account__c]',
    ]);
  });

  it('asks an account for one of its two names where the org has person accounts', async () => {
    const names = ['Name', 'LastName'].map((name): SeedDescribeField => ({
      name,
      createable: true,
      nillable: true,
    }));
    const said = await answer(
      names,
      [{ Name: 'Acme' }, { LastName: 'Martin' }, { Phone: '1' }],
      'Account',
    );
    expect(said.errors).toEqual([
      'REQUIRED_FIELD_MISSING: Required fields would stay empty: [Name]',
    ]);
  });

  it('says it could not tell when the describe fails, and plans every record', async () => {
    const said = await requiredLeftEmptyIn(
      describedFieldsOf(async () => {
        throw new Error('socket hang up');
      }),
    )('Contact', [{}], () => 'dry-0');
    expect(said).toEqual({
      successIds: ['dry-0'],
      errors: [],
      rows: [{ id: 'dry-0' }],
      notes: [
        'The fields Contact requires could not be read (socket hang up): a record lacking one ' +
          'would be refused, and is counted here all the same.',
      ],
    });
  });
});
