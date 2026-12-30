import { describe, it, expect } from 'vitest';
import {
  allowsControllingValue,
  controllersOf,
  fieldBoundsOf,
  numberRoomOf,
  uniqueValueKey,
} from './describeBounds.js';

describe('fieldBoundsOf', () => {
  it('reads the digits, uniqueness, formula and lookup filter a describe gives', () => {
    expect(
      fieldBoundsOf(
        {
          name: 'Amount__c',
          precision: 18,
          scale: 2,
          digits: 0,
          unique: true,
          calculated: true,
          filteredLookupInfo: { controllingFields: [] },
        },
        new Set(),
      ),
    ).toEqual({ precision: 18, scale: 2, unique: true, calculated: true, filteredLookup: true });
  });

  it('reads nothing a describe leaves at zero, null or false', () => {
    expect(
      fieldBoundsOf(
        {
          name: 'Name',
          precision: 0,
          scale: 0,
          digits: 0,
          unique: false,
          calculated: false,
          filteredLookupInfo: null,
        },
        new Set(),
      ),
    ).toEqual({});
  });

  it('keeps the compound a field is a part of, and says none of a field that is part of none', () => {
    const fields = [
      { name: 'BillingCity', compoundFieldName: 'BillingAddress' },
      { name: 'Site', compoundFieldName: null },
    ];
    expect(fields.map((field) => fieldBoundsOf(field, new Set()))).toEqual([
      { compoundFieldName: 'BillingAddress' },
      {},
    ]);
  });

  it("keeps a checkbox's label, which may say something of a person, and no other field's", () => {
    const read = (type: string, label: string | null) =>
      fieldBoundsOf({ name: 'Flag_3__c', type, label }, new Set());
    expect(read('boolean', 'Declared disability')).toEqual({ label: 'Declared disability' });
    expect(read('string', 'Declared disability')).toEqual({});
    expect(read('boolean', null)).toEqual({});
  });

  it('reads whether a unique field tells values apart by case, and says nothing of it for another field', () => {
    expect(
      fieldBoundsOf({ name: 'Code__c', unique: true, caseSensitive: false }, new Set()),
    ).toEqual({ unique: true, caseSensitive: false });
    expect(
      fieldBoundsOf({ name: 'Code__c', unique: true, caseSensitive: true }, new Set()),
    ).toEqual({ unique: true, caseSensitive: true });
    // Every field's describe says it, and only a unique field's matters.
    expect(fieldBoundsOf({ name: 'Name', unique: false, caseSensitive: false }, new Set())).toEqual(
      {},
    );
    expect(
      fieldBoundsOf({ name: 'Code__c', unique: true, caseSensitive: null }, new Set()),
    ).toEqual({ unique: true });
  });

  it("keeps a dependent picklist's validFor per active value", () => {
    const bounds = fieldBoundsOf(
      {
        name: 'Product__c',
        controllerName: 'Category__c',
        picklistValues: [
          { value: 'Laptop', active: true, validFor: 'gA==' },
          { value: 'Retired', active: false, validFor: 'gA==' },
          { value: 'Unbound', active: true },
          null,
        ],
      },
      new Set(),
    );

    expect(bounds).toEqual({ validFor: { Laptop: 'gA==' } });
  });

  it('keeps every value of a field another depends on, inactive ones too, in order', () => {
    const fields = [
      {
        name: 'Category__c',
        picklistValues: [
          { value: 'Computers', active: true },
          { value: 'Old', active: false },
          { value: 'Mobile', active: true },
        ],
      },
      { name: 'Product__c', controllerName: 'Category__c' },
    ];

    expect(fieldBoundsOf(fields[0], controllersOf(fields))).toEqual({
      controllingValues: ['Computers', 'Old', 'Mobile'],
    });
  });
});

describe('allowsControllingValue', () => {
  it('reads bit n left to right in the decoded bytes', () => {
    // 0x40 0x01: bits 1 and 15.
    const validFor = Buffer.from([0x40, 0x01]).toString('base64');

    expect([0, 1, 2, 14, 15, 16].map((n) => allowsControllingValue(validFor, n))).toEqual([
      false,
      true,
      false,
      false,
      true,
      false,
    ]);
    expect(allowsControllingValue(validFor, -1)).toBe(false);
  });
});

describe('uniqueValueKey', () => {
  it('compares in any case a field that ignores case, as written one that tells case apart or does not say', () => {
    expect(uniqueValueKey({ caseSensitive: false }, 'TAKEN')).toBe(
      uniqueValueKey({ caseSensitive: false }, 'taken'),
    );
    expect(uniqueValueKey({ caseSensitive: true }, 'TAKEN')).not.toBe(
      uniqueValueKey({ caseSensitive: true }, 'taken'),
    );
    // Unsaid, the more careful: the row counts to be written.
    expect(uniqueValueKey({}, 'TAKEN')).not.toBe(uniqueValueKey({}, 'taken'));
    expect(uniqueValueKey({}, 'TAKEN')).toBe('TAKEN');
  });
});

describe('numberRoomOf', () => {
  it('gives the digits of a field of numbers, and nothing of an amount, a percentage or a text', () => {
    const digits = { precision: 18, scale: 2, digits: 0 };
    expect(numberRoomOf({ type: 'double', ...digits })).toEqual({ precision: 18, scale: 2 });
    expect(numberRoomOf({ type: 'int', precision: 0, scale: 0, digits: 9 })).toEqual({ digits: 9 });
    expect(numberRoomOf({ type: 'double' })).toEqual({});
    for (const type of ['currency', 'percent', 'string', undefined]) {
      expect(numberRoomOf({ ...digits, ...(type ? { type } : {}) }), type).toEqual({});
    }
  });
});
