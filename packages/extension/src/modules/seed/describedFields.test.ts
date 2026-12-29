import { describe, it, expect, vi } from 'vitest';
import { describedFieldsOf, requiredForAccountKinds, type SeedDescribe } from './describedFields';
import { addressFields } from './addressPicklists.fixtures';

const ACCOUNT: SeedDescribe = {
  fields: [
    { name: 'Name', type: 'string', createable: true },
    { name: 'Id', type: 'id', createable: false },
    {
      name: 'Type',
      type: 'picklist',
      createable: true,
      picklistValues: [
        { value: 'Prospect', active: true },
        { value: 'Retired', active: false },
        { value: 'Customer - Direct', active: true },
      ],
    },
    { name: 'Tags__c', type: 'multipicklist', createable: true, picklistValues: [{ value: 'A' }] },
    { name: 'Rating', type: 'picklist', createable: true, picklistValues: [] },
    { name: 'Subject', type: 'combobox', createable: true, picklistValues: [{ value: 'Call' }] },
  ],
};

describe('describedFieldsOf', () => {
  it('reads the fields a write takes, and the active values of each picklist', async () => {
    const fields = describedFieldsOf(async () => ACCOUNT);
    expect([...(await fields.createable('Account'))]).toEqual([
      'Name',
      'Type',
      'Tags__c',
      'Rating',
      'Subject',
    ]);
    expect(Object.fromEntries(await fields.picklistValues('Account'))).toEqual({
      Type: ['Prospect', 'Customer - Direct'],
      Tags__c: ['A'],
    });
  });

  it('reads the addresses held to state and country picklists off the describe it already read', async () => {
    const describe = vi.fn(async () => ({
      fields: [...ACCOUNT.fields, ...addressFields('Billing')],
    }));
    const fields = describedFieldsOf(describe);
    await fields.createable('Account');
    const [billing] = await fields.addressPicklists('Account');

    expect(billing.stateCodeField).toBe('BillingStateCode');
    expect(billing.states.get('FR')).toEqual([]);
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('reads no address held to picklists on an org without them', async () => {
    const fields = describedFieldsOf(async () => ACCOUNT);
    expect(await fields.addressPicklists('Account')).toEqual([]);
  });

  it('reads every field the describe lists, settable or not', async () => {
    const fields = describedFieldsOf(async () => ACCOUNT);
    expect([...(await fields.visible('Account'))]).toEqual([
      'Name',
      'Id',
      'Type',
      'Tags__c',
      'Rating',
      'Subject',
    ]);
  });

  it('reads the fields the org fills itself, a formula or an auto-number, apart from those a user may be given', async () => {
    const fields = describedFieldsOf(async () => ({
      fields: [
        { name: 'Name', type: 'string', createable: false },
        { name: 'Score__c', type: 'double', createable: false, calculated: true },
        { name: 'Ref__c', type: 'string', createable: false, autoNumber: true },
      ],
    }));
    expect([...(await fields.computed('Account'))]).toEqual(['Score__c', 'Ref__c']);
  });

  it('reads the fields the org refuses a record without, lookups and defaulted fields apart', async () => {
    const fields = describedFieldsOf(async () => ({
      fields: [
        { name: 'Name', type: 'string', createable: true, nillable: false, length: 255 },
        { name: 'Region__c', type: 'string', createable: true, nillable: false, length: 40 },
        {
          name: 'Tier__c',
          type: 'picklist',
          createable: true,
          nillable: false,
          picklistValues: [{ value: 'Gold' }],
        },
        {
          name: 'Score__c',
          type: 'double',
          createable: true,
          nillable: false,
          precision: 4,
          scale: 2,
        },
        {
          name: 'IsActive__c',
          type: 'boolean',
          createable: true,
          nillable: false,
          defaultedOnCreate: true,
        },
        {
          name: 'OwnerId',
          type: 'reference',
          createable: true,
          nillable: false,
          referenceTo: ['User'],
        },
        { name: 'Site', type: 'string', createable: true, nillable: true },
        { name: 'Id', type: 'id', createable: false, nillable: false },
      ],
    }));
    expect(await fields.required('Account')).toEqual([
      expect.objectContaining({
        fieldApiName: 'Name',
        type: 'string',
        length: 255,
        required: true,
      }),
      expect.objectContaining({ fieldApiName: 'Region__c', length: 40, objectApiName: 'Account' }),
      expect.objectContaining({ fieldApiName: 'Tier__c', picklistValues: ['Gold'] }),
      expect.objectContaining({ fieldApiName: 'Score__c', integerDigits: 2 }),
    ]);
  });

  it('says which required field the org holds unique', async () => {
    const fields = describedFieldsOf(async () => ({
      fields: [
        { name: 'Number__c', type: 'string', createable: true, nillable: false, unique: true },
        { name: 'Label__c', type: 'string', createable: true, nillable: false },
      ],
    }));
    expect(
      (await fields.required('Invoice__c')).map(({ fieldApiName, unique }) => [
        fieldApiName,
        unique,
      ]),
    ).toEqual([
      ['Number__c', true],
      ['Label__c', false],
    ]);
  });

  it('reads the lookups a record created without them keeps empty, and the fields the org requires or fills itself', async () => {
    const fields = describedFieldsOf(async () => ({
      fields: [
        { name: 'LastName', type: 'string', nillable: false },
        { name: 'AccountId', type: 'reference', nillable: true, referenceTo: ['Account'] },
        // The owner: the org fills it with the user who writes.
        {
          name: 'OwnerId',
          type: 'reference',
          nillable: false,
          defaultedOnCreate: true,
          referenceTo: ['User'],
        },
        { name: 'DoNotCall', type: 'boolean', nillable: false, defaultedOnCreate: true },
        // A text field may take a default value of its own: neither.
        { name: 'Department', type: 'string', nillable: true },
      ],
    }));

    const unset = await fields.unset('Contact');

    expect([...unset.empty]).toEqual(['AccountId']);
    expect([...unset.filled]).toEqual(['LastName', 'OwnerId', 'DoNotCall']);
  });

  it('describes each object once for the run', async () => {
    const describe = vi.fn(async (_objectApiName: string) => ACCOUNT);
    const fields = describedFieldsOf(describe);
    await fields.createable('Account');
    await fields.picklistValues('Account');
    await fields.createable('Contact');
    expect(describe.mock.calls.map(([name]) => name)).toEqual(['Account', 'Contact']);
  });

  it("reads the key prefix of an object's ids from the same describe, and none where it gives none", async () => {
    const describe = vi.fn(async (objectApiName: string) =>
      objectApiName === 'Account'
        ? { ...ACCOUNT, keyPrefix: '001' }
        : { fields: [], keyPrefix: null },
    );
    const fields = describedFieldsOf(describe);
    expect(await fields.keyPrefix('Account')).toBe('001');
    expect(await fields.keyPrefix('AccountHistory')).toBeUndefined();
    await fields.createable('Account');
    expect(describe).toHaveBeenCalledTimes(2);
  });

  it('reads the length of each field that holds text, and none for a number, a date or a field without one', async () => {
    const fields = describedFieldsOf(async () => ({
      fields: [
        { name: 'Subject', type: 'string', length: 255 },
        { name: 'Description', type: 'textarea', length: 32000 },
        { name: 'Amount', type: 'currency', length: 0, precision: 18, scale: 2 },
        { name: 'CloseDate', type: 'date', length: 0 },
        { name: 'Status', type: 'picklist', length: 255 },
        { name: 'Legacy__c', type: 'string' },
      ],
    }));
    expect(Object.fromEntries(await fields.lengths('Case'))).toEqual({
      Subject: 255,
      Description: 32000,
      Status: 255,
    });
  });

  it('reads the type of each field and the length of those that have one, off the same describe', async () => {
    const describe = vi.fn(async () => ({
      fields: [
        { name: 'Email', type: 'email', length: 80 },
        { name: 'Reach__c', type: 'phone', length: 40 },
        { name: 'HasOptedOutOfEmail', type: 'boolean', length: 0 },
        { name: 'Untyped__c' },
      ],
    }));
    const fields = describedFieldsOf(describe);
    await fields.lengths('Contact');
    expect(Object.fromEntries(await fields.types('Contact'))).toEqual({
      Email: { type: 'email', length: 80 },
      Reach__c: { type: 'phone', length: 40 },
      HasOptedOutOfEmail: { type: 'boolean' },
    });
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('fails each read of an object its describe fails for', async () => {
    const fields = describedFieldsOf(async () => Promise.reject(new Error('NOT_FOUND')));
    await expect(fields.createable('Knowledge__kav')).rejects.toThrow('NOT_FOUND');
    await expect(fields.picklistValues('Knowledge__kav')).rejects.toThrow('NOT_FOUND');
  });

  it('asks the fields the org requires less those the kind of account written leaves out', async () => {
    const fields = describedFieldsOf(async () => ({
      fields: [
        { name: 'Name', type: 'string', createable: true, nillable: false, length: 255 },
        { name: 'LastName', type: 'string', createable: true, nillable: false, length: 80 },
        { name: 'Region__c', type: 'string', createable: true, nillable: false, length: 40 },
      ],
    }));
    const named = async (
      ask: (objectApiName: string) => Promise<Array<{ fieldApiName: string }>>,
      object: string,
    ) => (await ask(object)).map((field) => field.fieldApiName);

    // A business account takes no person's name; a person account no Name,
    // the org building it from the two names.
    expect(await named(requiredForAccountKinds(fields, []), 'Account')).toEqual([
      'Name',
      'Region__c',
    ]);
    expect(await named(requiredForAccountKinds(fields, ['Account']), 'Account')).toEqual([
      'LastName',
      'Region__c',
    ]);
    // Any other object, every field it requires.
    expect(await named(requiredForAccountKinds(fields, ['Account']), 'Lead')).toEqual([
      'Name',
      'LastName',
      'Region__c',
    ]);
  });

  it('asks an account for the name of its kind where the org describes neither as required', async () => {
    // An org with person accounts: a person's name is made of its last name.
    const fields = describedFieldsOf(async () => ({
      fields: [
        { name: 'Name', type: 'string', createable: true, nillable: true, length: 255 },
        { name: 'LastName', type: 'string', createable: true, nillable: true, length: 80 },
        { name: 'Phone', type: 'phone', createable: true, nillable: true },
      ],
    }));
    const required = async (persons: string[], object: string) =>
      (await requiredForAccountKinds(fields, persons)(object)).map(
        ({ fieldApiName }) => fieldApiName,
      );

    expect(await required([], 'Account')).toEqual(['Name']);
    expect(await required(['Account'], 'Account')).toEqual(['LastName']);
    expect(await required([], 'Partner__c')).toEqual([]);
  });
});
