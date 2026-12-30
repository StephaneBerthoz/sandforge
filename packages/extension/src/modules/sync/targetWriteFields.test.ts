import { describe, it, expect } from 'vitest';
import {
  targetAccessOf,
  targetRefusalMessage,
  targetWriteFieldsOf,
  withFieldsOfItsQuery,
} from './targetWriteFields.js';
import type { SyncObjectConfig } from '@sandforge/shared';

describe('targetWriteFieldsOf', () => {
  it('reads the writable fields, the lookups among them and the record types from one describe', () => {
    const fields = targetWriteFieldsOf({
      fields: [
        { name: 'Id', createable: false, type: 'id' },
        { name: 'Name', createable: true, type: 'string' },
        { name: 'ParentId', createable: true, type: 'reference' },
        { name: 'CreatedById', createable: false, type: 'reference' },
        { name: 'RecordTypeId', createable: true, type: 'reference' },
      ],
      recordTypeInfos: [
        {
          active: true,
          available: false,
          defaultRecordTypeMapping: false,
          developerName: 'Partner',
          master: false,
          name: 'Partner',
          recordTypeId: '012Fk00000RtDeFIAV',
          urls: {},
        },
      ],
    });

    expect([...fields.creatable].sort()).toEqual(['Name', 'ParentId', 'RecordTypeId']);
    expect([...fields.references].sort()).toEqual(['ParentId', 'RecordTypeId']);
    expect(fields.recordTypes?.map((r) => [r.developerName, r.available])).toEqual([
      ['Partner', false],
    ]);
  });

  it('reads no record type from a describe that carries none', () => {
    expect(
      targetWriteFieldsOf({ fields: [{ name: 'Name', createable: true }] }).recordTypes,
    ).toEqual([]);
  });

  it('reads what the platform deletes with a record of the object, and what keeps it from being deleted', () => {
    const described = { name: 'Account', fields: [{ name: 'Id', type: 'id' }] };
    const read = targetWriteFieldsOf({
      ...described,
      childRelationships: [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
        { childSObject: 'Lead', field: 'ConvertedAccountId', cascadeDelete: false },
      ],
    });
    expect([...(read.deletedWith ?? [])]).toEqual(['Contact.AccountId']);
    expect([...(read.heldBy ?? [])]).toEqual(['Case.AccountId']);
    expect(targetWriteFieldsOf(described)).not.toHaveProperty('heldBy');
  });

  it('reads that the recycle bin gives no record of the object back on its own', () => {
    const read = (undeletable?: boolean) =>
      targetWriteFieldsOf({
        name: 'AccountContactRelation',
        ...(undeletable === undefined ? {} : { undeletable }),
        fields: [],
      });

    expect(read(false).undeletable).toBe(false);
    expect(read(true)).not.toHaveProperty('undeletable');
    expect(read()).not.toHaveProperty('undeletable');
  });

  it('says of the account whether the target has person accounts, and of no other object', () => {
    const withPersons = targetWriteFieldsOf({
      name: 'Account',
      fields: [
        { name: 'Name', createable: true, type: 'string' },
        { name: 'PersonContactId', createable: false, type: 'reference' },
      ],
    });
    const without = targetWriteFieldsOf({
      name: 'Account',
      fields: [{ name: 'Name', createable: true, type: 'string' }],
    });
    const contact = targetWriteFieldsOf({
      name: 'Contact',
      fields: [{ name: 'LastName', createable: true, type: 'string' }],
    });

    expect(withPersons.personAccounts).toBe(true);
    expect(without.personAccounts).toBe(false);
    expect(contact.personAccounts).toBeUndefined();
  });

  it('keeps what a simulation checks a row against: what is required, how long, how many places', () => {
    const fields = targetWriteFieldsOf({
      name: 'Account',
      fields: [
        {
          name: 'Region__c',
          createable: true,
          type: 'string',
          nillable: false,
          defaultedOnCreate: false,
          length: 20,
        },
        { name: 'Score__c', createable: true, type: 'double', precision: 4, scale: 1 },
        { name: 'ParentId', createable: true, type: 'reference', referenceTo: ['Account'] },
      ],
    }).fields;

    expect(fields).toEqual([
      {
        name: 'Region__c',
        queryable: true,
        createable: true,
        isReference: false,
        type: 'string',
        length: 20,
        nillable: false,
        defaultedOnCreate: false,
      },
      {
        name: 'Score__c',
        queryable: true,
        createable: true,
        isReference: false,
        type: 'double',
        precision: 4,
        scale: 1,
      },
      {
        name: 'ParentId',
        queryable: true,
        createable: true,
        isReference: true,
        type: 'reference',
        referenceTo: ['Account'],
      },
    ]);
  });
});

describe('the lists the target requires a value of', () => {
  const list = {
    name: 'Kind__c',
    type: 'picklist',
    createable: true,
    nillable: false,
    defaultedOnCreate: false,
    restrictedPicklist: true,
    picklistValues: [
      { value: 'Retired', active: false },
      { value: 'Low', active: true },
      { value: 'High', active: true },
    ],
  };
  const requiredLists = (
    field: Partial<Omit<typeof list, 'picklistValues'>> & {
      picklistValues?: Array<string | { value: string; active: boolean }>;
      controllerName?: string;
      type?: string;
    },
  ) => targetWriteFieldsOf({ name: 'Asset__c', fields: [{ ...list, ...field }] }).requiredLists;
  const kind = (picklistValues: string[], controllerName?: string) =>
    new Map([
      [
        'Kind__c',
        { name: 'Kind__c', picklistValues, ...(controllerName ? { controllerName } : {}) },
      ],
    ]);

  it('come with the values a record may take, in their order, the retired ones aside', () => {
    expect(requiredLists({})).toEqual(kind(['Low', 'High']));
    expect(requiredLists({ picklistValues: ['High', 'Low'] })).toEqual(kind(['High', 'Low']));
    expect(requiredLists({ controllerName: 'Tier__c' })).toEqual(kind(['Low', 'High'], 'Tier__c'));
    // One that takes any other value has a list too, for a value the run empties.
    expect(requiredLists({ restrictedPicklist: false })).toEqual(kind(['Low', 'High']));
  });

  it('come with the values in use of every restricted list the user may set, required or not', () => {
    const listed = (field: Partial<typeof list>) =>
      targetWriteFieldsOf({ name: 'Asset__c', fields: [{ ...list, ...field }] }).listedValues;

    expect(listed({ nillable: true })).toEqual(new Map([['Kind__c', new Set(['Low', 'High'])]]));
    expect(listed({ restrictedPicklist: false })).toBeUndefined();
    expect(listed({ createable: false })).toBeUndefined();
  });

  it.each([
    ['may stay empty', { nillable: true }],
    ['the target fills by default', { defaultedOnCreate: true }],
    ['holds no list', { restrictedPicklist: false, type: 'string' }],
    ['the user may not set', { createable: false }],
    ['lists no value in use', { picklistValues: [{ value: 'Retired', active: false }] }],
  ])('are none for a field that %s', (_what, field) => {
    expect(requiredLists(field)).toBeUndefined();
  });
});

describe('targetAccessOf', () => {
  const described = (access: { createable?: boolean; updateable?: boolean }) => async () =>
    targetWriteFieldsOf({
      name: 'Case',
      ...access,
      fields: [{ name: 'Subject', createable: true }],
    });

  it('reads from the describe whether the user may create and edit the object at all', () => {
    expect(targetWriteFieldsOf({ createable: false, updateable: true, fields: [] })).toMatchObject({
      objectCreateable: false,
      objectUpdateable: true,
    });
  });

  it('refuses an insert or an upsert of an object the user may not create, and an update or an upsert of one it may not edit', async () => {
    expect(await targetAccessOf(described({ createable: false }), 'Case', 'insert')).toMatchObject({
      refused: { why: 'notCreateable' },
    });
    expect(await targetAccessOf(described({ createable: false }), 'Case', 'upsert')).toMatchObject({
      refused: { why: 'notCreateable' },
    });
    expect(await targetAccessOf(described({ updateable: false }), 'Case', 'update')).toMatchObject({
      refused: { why: 'notUpdateable' },
    });
    expect(
      await targetAccessOf(described({ createable: false }), 'Case', 'update'),
    ).not.toHaveProperty('refused');
    expect(await targetAccessOf(described({}), 'Case', 'upsert')).not.toHaveProperty('refused');
  });

  it('reads the fields an upsert may match on from what the describe says of each, in lower case', () => {
    const { upsertKeys } = targetWriteFieldsOf({
      fields: [
        { name: 'Id', idLookup: true, externalId: false },
        { name: 'Name', idLookup: false, externalId: false },
        { name: 'Legacy_Key__c', idLookup: true, externalId: true },
      ],
    });

    expect([...(upsertKeys ?? [])].sort()).toEqual(['id', 'legacy_key__c']);
    expect(targetWriteFieldsOf({ fields: [{ name: 'Name' }] })).not.toHaveProperty('upsertKeys');
  });

  it('reads the key of an upsert in any case, and no key as the Id, as the org does', async () => {
    const keyed = async () =>
      targetWriteFieldsOf({
        fields: [
          { name: 'Id', idLookup: true },
          { name: 'Legacy_Key__c', createable: true, externalId: true, idLookup: true },
        ],
      });

    for (const key of ['legacy_key__C', 'Legacy_Key__c', 'ID', undefined, '  ']) {
      expect(await targetAccessOf(keyed, 'Case', 'upsert', key)).not.toHaveProperty('refused');
    }
  });

  it('refuses an upsert on a field the target matches none on, once it may write the object at all', async () => {
    const keyed = async () =>
      targetWriteFieldsOf({
        createable: false,
        fields: [{ name: 'Name', createable: true, idLookup: false }],
      });

    expect(await targetAccessOf(keyed, 'Case', 'upsert', 'Name')).toMatchObject({
      refused: { why: 'notCreateable' },
    });
    expect(
      await targetAccessOf(
        async () => ({ ...(await keyed()), objectCreateable: true }),
        'Case',
        'upsert',
        'Name',
      ),
    ).toMatchObject({ refused: { why: 'notAKey', key: 'Name' } });
  });

  it('tells an object the target has not, or hides, from a describe that failed for another reason', async () => {
    const notFound = Object.assign(new Error('The requested resource does not exist'), {
      errorCode: 'NOT_FOUND',
    });
    expect(
      await targetAccessOf(() => Promise.reject(notFound), 'Invoice__c', 'insert'),
    ).toMatchObject({
      refused: { why: 'notInTarget' },
    });
    expect(
      await targetAccessOf(() => Promise.reject(new Error('socket hang up')), 'Case', 'insert'),
    ).toMatchObject({
      refused: { why: 'unread', message: expect.stringContaining('socket hang up') as unknown },
    });
  });

  // Read as "could not say", such a describe had every row go as it was read,
  // the addresses and the numbers in it with the values an anonymization replaces.
  it('refuses an object whose describe names no field the user may set, but for a delete', async () => {
    const none = async () => targetWriteFieldsOf({ name: 'Contact', fields: [] });
    const readOnly = async () =>
      targetWriteFieldsOf({
        name: 'Contact',
        createable: true,
        updateable: true,
        fields: [
          { name: 'Id', type: 'id', createable: false },
          { name: 'Email', type: 'email', createable: false },
        ],
      });

    for (const describe of [none, readOnly]) {
      for (const operation of ['insert', 'upsert', 'update'] as const) {
        expect(await targetAccessOf(describe, 'Contact', operation)).toMatchObject({
          refused: {
            why: 'noFieldToSet',
            message: targetRefusalMessage('Contact', 'noFieldToSet'),
          },
        });
      }
      expect(await targetAccessOf(describe, 'Contact', 'delete')).not.toHaveProperty('refused');
    }
    expect(targetRefusalMessage('Contact', 'noFieldToSet')).toBe(
      "The target org's describe of Contact names no field the user the run writes as may set on " +
        'a record it creates, so which of its fields hold an email address, a phone number or a ' +
        'personal value could not be told. Give that user the right to create the object there ' +
        'and Edit access to its fields, or leave it out of the run. None of its records were sent.',
    );
  });

  it('takes the update of a user who may edit the records and create none, with the fields they may edit', async () => {
    const target = targetWriteFieldsOf({
      name: 'Contact',
      createable: false,
      updateable: true,
      fields: [
        { name: 'Id', type: 'id', createable: false, updateable: false },
        { name: 'Email', type: 'email', createable: false, updateable: true },
        { name: 'AccountId', type: 'reference', createable: false, updateable: true },
        { name: 'Name', type: 'string', createable: false, updateable: false },
      ],
    });
    const describe = async () => target;

    expect([...target.creatable]).toEqual(['Email', 'AccountId']);
    expect([...target.references]).toEqual(['AccountId']);
    expect(target.fields?.filter((f) => f.createable).map((f) => f.name)).toEqual([
      'Email',
      'AccountId',
    ]);
    expect(await targetAccessOf(describe, 'Contact', 'update')).toEqual({ target });
    expect(await targetAccessOf(describe, 'Contact', 'insert')).toMatchObject({
      refused: { why: 'notCreateable' },
    });
  });

  it('refuses no delete: it sends ids alone', async () => {
    expect(await targetAccessOf(() => Promise.reject(new Error('down')), 'Case', 'delete')).toEqual(
      {
        notAsked: true,
      },
    );
  });
});

describe('a key of fields', () => {
  /** A product's describe as the target gives it, every field filterable unless said. */
  const product = async () =>
    targetWriteFieldsOf({
      name: 'Product2',
      createable: true,
      updateable: true,
      fields: [
        { name: 'Id', type: 'id', filterable: true, updateable: false, idLookup: true },
        {
          name: 'ProductCode',
          type: 'string',
          createable: true,
          updateable: true,
          filterable: true,
        },
        { name: 'Family', type: 'picklist', createable: true, updateable: true, filterable: true },
        {
          name: 'Description',
          type: 'textarea',
          createable: true,
          updateable: true,
          filterable: false,
        },
        { name: 'Notes__c', type: 'string', createable: true, updateable: true, filterable: false },
        {
          name: 'Secret__c',
          type: 'encryptedstring',
          createable: true,
          updateable: true,
          filterable: false,
        },
        {
          name: 'Tags__c',
          type: 'multipicklist',
          createable: true,
          updateable: true,
          filterable: true,
        },
        {
          name: 'Launched__c',
          type: 'datetime',
          createable: true,
          updateable: true,
          filterable: true,
        },
        {
          name: 'Weight__c',
          type: 'double',
          scale: 2,
          precision: 8,
          createable: true,
          filterable: true,
        },
        {
          name: 'Units__c',
          type: 'double',
          scale: 0,
          precision: 8,
          createable: true,
          filterable: true,
        },
        {
          name: 'Margin__c',
          type: 'currency',
          calculated: true,
          createable: false,
          filterable: true,
        },
        {
          name: 'Pricebook__c',
          type: 'reference',
          createable: true,
          updateable: false,
          filterable: true,
        },
      ],
    });

  it('reads which fields a WHERE may name and which the user may edit', async () => {
    const target = await product();

    expect(target.filterable?.has('ProductCode')).toBe(true);
    expect(target.filterable?.has('Description')).toBe(false);
    expect(target.updatable?.has('ProductCode')).toBe(true);
    expect(target.updatable?.has('Pricebook__c')).toBe(false);
    // A describe that says neither leaves both untold.
    expect(targetWriteFieldsOf({ fields: [{ name: 'Name' }] })).not.toHaveProperty('filterable');
    expect(targetWriteFieldsOf({ fields: [{ name: 'Name' }] })).not.toHaveProperty('updatable');
  });

  it('takes an upsert matched on fields of the kinds a record can be found by, with no External ID', async () => {
    for (const key of [['ProductCode'], ['productcode', 'Family'], ['Units__c', 'Pricebook__c']]) {
      expect(
        await targetAccessOf(product, 'Product2', 'upsert', undefined, { fields: key }),
      ).not.toHaveProperty('refused');
    }
  });

  it.each([
    ['Description', 'a text area'],
    ['Secret__c', 'encrypted'],
    ['Tags__c', 'a multi-select picklist'],
    ['Launched__c', 'a date and time'],
    ['Margin__c', 'a formula'],
    ['Weight__c', 'a number with decimals'],
    ['Notes__c', 'not filterable'],
    ['Missing__c', 'not in the target org'],
  ])('refuses a key on %s, naming it and why: %s', async (field, cause) => {
    const access = await targetAccessOf(product, 'Product2', 'update', undefined, {
      fields: ['ProductCode', field],
    });

    expect(access).toMatchObject({ refused: { why: 'notAMatchKey', key: field } });
    const message = 'refused' in access ? access.refused.message : '';
    expect(message).toContain(`Product2 is matched on ${field}`);
    expect(message).toContain(cause);
    expect(message).toContain('None of its records were sent.');
  });

  it('refuses a key on a field the run leaves out of its write', async () => {
    const access = await targetAccessOf(product, 'Product2', 'upsert', undefined, {
      fields: ['ProductCode'],
      excluded: ['productcode'],
    });

    expect(access).toMatchObject({ refused: { why: 'notAMatchKey', key: 'ProductCode' } });
    expect('refused' in access ? access.refused.message : '').toContain('the run leaves it out');
  });

  it('offers to match on a field when it refuses an upsert key the target does not match on', () => {
    expect(targetRefusalMessage('Account', 'notAKey', 'Name')).toContain(
      'or, in a run that writes one way only, match on it as a field',
    );
  });
});

describe('withFieldsOfItsQuery', () => {
  const target = targetWriteFieldsOf({
    fields: ['Name', 'Phone', 'Industry', 'Ext__c', 'BillingCity', 'ShippingCity', 'OwnerId'].map(
      (name) => ({ name, createable: true, type: 'string' }),
    ),
  });
  const account = (operation: SyncObjectConfig['operation'], query?: string): SyncObjectConfig => ({
    objectApiName: 'Account',
    operation,
    ...(query !== undefined ? { query } : {}),
    fieldMappings: [],
    transformRules: [],
    excludedFields: ['Phone'],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
  });

  it('leaves out every field the target takes that the query does not select', () => {
    const written = withFieldsOfItsQuery(account('insert', 'SELECT Id, Name FROM Account'), target);

    expect(written.excludedFields).toEqual([
      'Phone',
      'Industry',
      'Ext__c',
      'BillingCity',
      'ShippingCity',
      'OwnerId',
    ]);
  });

  it('keeps the field an upsert matches on, and the source field of a mapping', () => {
    const written = withFieldsOfItsQuery(
      {
        ...account('upsert', 'SELECT Name FROM Account'),
        externalIdField: 'Ext__c',
        fieldMappings: [
          { sourceField: 'BillingCity', targetField: 'ShippingCity', type: 'rename' },
          { sourceField: 'Retail', targetField: 'Industry', type: 'constant' },
        ],
      },
      target,
    );

    expect(written.excludedFields).toEqual(['Phone', 'Industry', 'ShippingCity', 'OwnerId']);
  });

  it.each([
    ['no query', account('insert')],
    ['a query of Id alone', account('insert', 'SELECT Id FROM Account')],
    ['a query of SFDMU’s all', account('upsert', 'SELECT all FROM Account')],
    ['a keyword', account('update', 'SELECT Name, custom_true FROM Account')],
    ['a delete', account('delete', 'SELECT Id, Name FROM Account')],
  ])('changes nothing of an object with %s', (_label, objectConfig) => {
    expect(withFieldsOfItsQuery(objectConfig, target)).toBe(objectConfig);
  });
});
