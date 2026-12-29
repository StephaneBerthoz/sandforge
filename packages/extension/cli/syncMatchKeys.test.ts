import { describe, it, expect } from 'vitest';
import { matchKeyLine, matchKeysOfLine } from './syncMatchKeys.js';

const OBJECTS = [{ objectApiName: 'Product2' }, { objectApiName: 'PricebookEntry' }];

describe('matchKeysOfLine', () => {
  it('reads one key per object, of one field or several', () => {
    const read = matchKeysOfLine(
      ['Product2=ProductCode', 'PricebookEntry=Product2Id, Pricebook2Id,CurrencyIsoCode'],
      OBJECTS,
      'insert',
    );

    expect(read).toEqual({
      keys: new Map([
        ['Product2', ['ProductCode']],
        ['PricebookEntry', ['Product2Id', 'Pricebook2Id', 'CurrencyIsoCode']],
      ]),
    });
  });

  it.each([
    ['Product2', 'wants "Object=Field[,Field...]"'],
    ['Product2=', 'wants "Object=Field[,Field...]"'],
    ['Product2=Product Code', 'wants "Object=Field[,Field...]"'],
    ['Account=Name', 'give the object with --object Account too'],
    ['Product2=Id', 'cannot be matched on Id'],
    ['Product2=A__c,B__c,C__c,D__c,E__c,F__c', 'a key holds 5 at most'],
  ])('refuses %s', (value, words) => {
    const read = matchKeysOfLine([value], OBJECTS, 'insert');

    expect('refusal' in read ? read.refusal : '').toContain(words);
  });

  it('refuses an object given with an External ID and with fields to match on', () => {
    const read = matchKeysOfLine(
      ['Product2=ProductCode'],
      [{ objectApiName: 'Product2', externalIdField: 'Legacy__c' }],
      'insert',
    );

    expect('refusal' in read ? read.refusal : '').toContain(
      'match it on an External ID or on fields, not both',
    );
  });

  it('refuses an object named twice', () => {
    const read = matchKeysOfLine(['Product2=ProductCode', 'Product2=Name'], OBJECTS, 'upsert');

    expect('refusal' in read ? read.refusal : '').toContain('names Product2 twice');
  });
});

describe('matchKeyLine', () => {
  it('says what was found, refused and written as read, and no value', () => {
    expect(
      matchKeyLine({
        fields: ['ProductCode'],
        found: 4,
        notFound: 1,
        ambiguous: 1,
        repeated: 2,
        empty: 0,
        parentNotFound: 3,
        keptAsRead: [],
      }),
    ).toBe(
      'matched on ProductCode: 4 found in the target, 1 not found; refused for their key: ' +
        '1 held by several target records, 2 sharing their key with another row, 3 naming in ' +
        'it a record the target does not hold',
    );
    expect(
      matchKeyLine({
        fields: ['Email', 'LastName'],
        found: 1,
        notFound: 0,
        ambiguous: 0,
        repeated: 0,
        empty: 0,
        keptAsRead: ['Email'],
      }),
    ).toBe(
      'matched on Email, LastName: 1 found in the target, 0 not found; Email written as read: ' +
        'the key finds the records by it',
    );
  });
});
