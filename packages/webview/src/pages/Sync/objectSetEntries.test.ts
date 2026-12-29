import { describe, expect, it } from 'vitest';
import {
  configObjects,
  matchKeyOfEntry,
  matchedOnlyOf,
  objectSetEntryOf,
  objectOfEntry,
} from './objectSetEntries';

describe('configObjects', () => {
  it('keeps the objects that name their object, and reads no list as none', () => {
    expect(
      configObjects({ objects: [{ objectApiName: 'Account' }, { operation: 'insert' }, null, 7] }),
    ).toEqual([{ objectApiName: 'Account' }]);
    expect(configObjects({ objects: 'Account' })).toEqual([]);
    expect(configObjects({})).toEqual([]);
  });
});

describe('matchedOnlyOf', () => {
  it('keeps the matched objects that name their object and key, and reads no list as none', () => {
    expect(
      matchedOnlyOf({
        matched: [
          { objectApiName: 'Product2', matchKey: ['ProductCode', 7], where: "Name != 'X'" },
          { objectApiName: 'User' },
          { matchKey: ['Name'] },
          null,
        ],
      }),
    ).toEqual([{ objectApiName: 'Product2', matchKey: ['ProductCode'] }]);
    expect(matchedOnlyOf({})).toEqual([]);
  });
});

describe('an object read for its related records', () => {
  it('is said so on its row, and any other is not', () => {
    const contact = { objectApiName: 'Contact', operation: 'insert' };
    expect(objectSetEntryOf({ ...contact, relatedOnly: true }).relatedOnly).toBe(true);
    expect(objectSetEntryOf(contact)).not.toHaveProperty('relatedOnly');
    // Its row edited, the choice stays with the object.
    const row = objectSetEntryOf({ ...contact, relatedOnly: true });
    expect(objectOfEntry({ ...contact, relatedOnly: true }, row).relatedOnly).toBe(true);
  });
});

describe('a key of fields', () => {
  it('shows an object matched on fields with its fields, in the fields mode', () => {
    expect(
      objectSetEntryOf({
        objectApiName: 'PricebookEntry',
        operation: 'upsert',
        matchKey: ['Product2Id', 'Pricebook2Id', 'CurrencyIsoCode'],
      }),
    ).toMatchObject({
      externalIdField: '',
      keyMode: 'fields',
      matchKey: 'Product2Id, Pricebook2Id, CurrencyIsoCode',
    });
  });

  it('gives the fields of an update or an upsert in the fields mode, and none otherwise', () => {
    const row = objectSetEntryOf({ objectApiName: 'Product2', operation: 'upsert' });
    expect(
      matchKeyOfEntry({ ...row, keyMode: 'fields', matchKey: ' ProductCode, ,Family ' }),
    ).toEqual(['ProductCode', 'Family']);
    expect(matchKeyOfEntry({ ...row, keyMode: 'externalId', matchKey: 'ProductCode' })).toBe(
      undefined,
    );
    expect(
      matchKeyOfEntry({ ...row, operation: 'insert', keyMode: 'fields', matchKey: 'ProductCode' }),
    ).toBeUndefined();
    expect(matchKeyOfEntry({ ...row, keyMode: 'fields', matchKey: ' , ' })).toBeUndefined();
  });
});

describe('objectSetEntryOf', () => {
  it('shows an object with its operation, key, batch size and filter, a delete as one', () => {
    expect(
      objectSetEntryOf({
        objectApiName: 'Case',
        operation: 'delete',
        externalIdField: 'Legacy_Key__c',
        batchSize: 50,
        where: "Status = 'Closed'",
      }),
    ).toEqual({
      objectApiName: 'Case',
      operation: 'delete',
      externalIdField: 'Legacy_Key__c',
      batchSize: 50,
      where: "Status = 'Closed'",
    });
  });

  it('shows what an object does not say as the editor starts a row', () => {
    expect(objectSetEntryOf({ objectApiName: 'Account' })).toEqual({
      objectApiName: 'Account',
      operation: 'insert',
      externalIdField: '',
      batchSize: 200,
      where: '',
    });
  });
});

describe('objectOfEntry', () => {
  const imported = {
    objectApiName: 'Account',
    operation: 'upsert',
    externalIdField: 'Ext__c',
    query: 'SELECT Id, Name FROM Account',
    fieldMappings: [],
    batchSize: 200,
    where: "Type = 'Customer'",
  };

  it('keeps everything its row does not show, and the row as it is', () => {
    expect(objectOfEntry(imported, objectSetEntryOf(imported))).toEqual(imported);
  });

  it('holds one key: the fields matched on, or the External ID, never both', () => {
    const row = objectSetEntryOf(imported);
    const matched = objectOfEntry(imported, { ...row, keyMode: 'fields', matchKey: 'Name, Phone' });
    expect(matched).toMatchObject({ matchKey: ['Name', 'Phone'] });
    expect(matched).not.toHaveProperty('externalIdField');

    // On fields with none typed, it has no key: the row shows no External ID.
    const none = objectOfEntry(imported, { ...row, keyMode: 'fields' });
    expect(none).not.toHaveProperty('matchKey');
    expect(none).not.toHaveProperty('externalIdField');

    const back = objectOfEntry(matched, { ...row, keyMode: 'externalId', matchKey: 'Name, Phone' });
    expect(back).toMatchObject({ externalIdField: 'Ext__c' });
    expect(back).not.toHaveProperty('matchKey');
  });

  it('reads an empty box as no key and no filter', () => {
    const emptied = objectOfEntry(imported, {
      ...objectSetEntryOf(imported),
      externalIdField: ' ',
      where: '  ',
    });
    expect(emptied).not.toHaveProperty('externalIdField');
    expect(emptied).not.toHaveProperty('where');
  });
});
