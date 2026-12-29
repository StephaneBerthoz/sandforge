import { describe, expect, it, vi } from 'vitest';
import { FieldsReadMasked, type FieldsReadMaskedOf } from './fieldsReadMasked.js';

const DESCRIBES = new Map([
  [
    'Contact',
    {
      fields: [
        { name: 'LastName', type: 'string' },
        { name: 'Badge__c', type: 'encryptedstring' },
        { name: 'Locker__c', type: 'encryptedstring' },
        { name: 'National_Id__c', type: 'encryptedstring' },
      ],
    },
  ],
  ['Account', { fields: [{ name: 'Name', type: 'string' }] }],
]);

/** What a user without View Encrypted Data is answered: masks. */
const rowsRead = (): Record<string, unknown>[] => [
  { Id: '1', LastName: 'Doe', Badge__c: '***-1234', Locker__c: null, National_Id__c: '***-77' },
  { Id: '2', LastName: 'Roe', Badge__c: null, Locker__c: null, National_Id__c: null },
];

function fieldsOf(more: Partial<FieldsReadMaskedOf> = {}) {
  const query = vi.fn(async () => [{ PermissionsViewEncryptedData: false }]);
  return {
    query,
    fields: new FieldsReadMasked({ describes: DESCRIBES, rules: [], query, ...more }),
  };
}

const everyField = async (): Promise<null> => null;

describe('FieldsReadMasked', () => {
  it('takes the masks out of the rows, and names the fields that held one', async () => {
    const { fields } = fieldsOf();
    const rows = rowsRead();

    await fields.takeOutOf('Contact', rows, everyField);

    expect(rows).toEqual([
      { Id: '1', LastName: 'Doe' },
      { Id: '2', LastName: 'Roe' },
    ]);
    expect(fields.report()).toEqual({
      encryptedFieldsLeftOut: [
        { objectApiName: 'Contact', fields: ['Badge__c', 'National_Id__c'] },
      ],
    });
  });

  it('leaves a field the framework anonymizes, written as a value the run makes up', async () => {
    const { fields } = fieldsOf({
      rules: [{ objectApiName: 'Contact', fieldApiName: 'National_Id__c' }],
    });
    const rows = rowsRead();

    await fields.takeOutOf('Contact', rows, everyField);

    expect(rows[0]).toEqual({ Id: '1', LastName: 'Doe', National_Id__c: '***-77' });
    expect(fields.report().encryptedFieldsLeftOut).toEqual([
      { objectApiName: 'Contact', fields: ['Badge__c'] },
    ]);
  });

  it('does not name a field the target does not take, which no record went without', async () => {
    const { fields } = fieldsOf();

    await fields.takeOutOf('Contact', rowsRead(), async () => new Set(['LastName', 'Badge__c']));

    expect(fields.report().encryptedFieldsLeftOut).toEqual([
      { objectApiName: 'Contact', fields: ['Badge__c'] },
    ]);
  });

  it('changes nothing for a user who views encrypted data, asked once', async () => {
    const query = vi.fn(async () => [{ PermissionsViewEncryptedData: true }]);
    const { fields } = fieldsOf({ query });
    const rows = rowsRead();

    await fields.takeOutOf('Contact', rows, everyField);
    await fields.takeOutOf('Contact', rows, everyField);

    expect(rows).toEqual(rowsRead());
    expect(fields.report()).toEqual({});
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks the source nothing for an object that has no encrypted field, or that it read no row of', async () => {
    const { fields, query } = fieldsOf();

    await fields.takeOutOf('Account', [{ Id: '1', Name: 'Acme' }], everyField);
    await fields.takeOutOf('Contact', [], everyField);

    expect(query).not.toHaveBeenCalled();
  });

  it('leaves them out all the same where the org would not say, with why', async () => {
    const { fields } = fieldsOf({
      query: async () => {
        throw new Error('INSUFFICIENT_ACCESS');
      },
    });
    const rows = rowsRead();

    await fields.takeOutOf('Contact', rows, everyField);

    expect(rows[0]).not.toHaveProperty('Badge__c');
    expect(fields.report().encryptedFieldsLeftOut).toEqual([
      {
        objectApiName: 'Contact',
        fields: ['Badge__c', 'National_Id__c'],
        encryptedUnread: 'INSUFFICIENT_ACCESS',
      },
    ]);
  });
});
