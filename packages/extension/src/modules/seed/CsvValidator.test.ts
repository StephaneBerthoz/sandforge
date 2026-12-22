import { describe, it, expect } from 'vitest';
import { CsvValidator } from './CsvValidator.js';
import type { CsvColumnMapping } from '@sandforge/shared';
import type { DescribeField } from './describeField.js';

function makeField(
  overrides: Partial<DescribeField> & { name: string; type: string },
): DescribeField {
  return {
    label: overrides.name,
    nillable: true,
    defaultValue: null,
    unique: false,
    externalId: false,
    length: 255,
    ...overrides,
  };
}

function makeMapping(
  csvHeader: string,
  sfFieldApiName: string,
  sfFieldType: string,
  sfFieldLength: number | null = null,
): CsvColumnMapping {
  return { csvHeader, sfFieldApiName, sfFieldType, sfFieldLength };
}

describe('CsvValidator', () => {
  const validator = new CsvValidator();

  it('returns valid result for correct data', () => {
    const fields = [makeField({ name: 'Name', type: 'string' })];
    const mappings = [makeMapping('Name', 'Name', 'string')];
    const records = [{ Name: 'Acme Corp' }, { Name: 'Globex' }];

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('detects type mismatch for numeric fields', () => {
    const fields = [makeField({ name: 'Revenue', type: 'currency' })];
    const mappings = [makeMapping('Revenue', 'Revenue', 'currency')];
    const records = [{ Revenue: 'not-a-number' }];

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].errorType).toBe('type_mismatch');
    expect(result.errors[0].row).toBe(1);
  });

  it('refuses local numbers, dates and checkboxes the import would send as text, each under the form its field takes', () => {
    // `parseFloat('12,5')` is 12, and no date or checkbox was read: all four
    // were said valid, then refused by the org.
    const types = {
      AnnualRevenue: 'currency',
      Qty__c: 'double',
      CloseDate: 'date',
      Due__c: 'datetime',
      Active__c: 'boolean',
    };
    const fields = Object.entries(types).map(([name, type]) =>
      makeField({ name, type, length: 0 }),
    );
    const mappings = Object.entries(types).map(([name, type]) => makeMapping(name, name, type, 0));
    const records = [
      {
        AnnualRevenue: '1 234,56',
        Qty__c: '12 rue X',
        CloseDate: '31/12/2026',
        Due__c: '2026-12-31 10:00',
        Active__c: 'VRAI',
      },
      {
        AnnualRevenue: '1234.56',
        Qty__c: 'null',
        CloseDate: '2026-12-31',
        Due__c: '2026-12-31T10:00:00.000+0000',
        Active__c: 'TRUE',
      },
    ];

    const result = validator.validate(records, mappings, fields);

    expect(result.errors.map((e) => [e.row, e.column, e.errorType, e.expected])).toEqual([
      [1, 'AnnualRevenue', 'type_mismatch', 'number'],
      [1, 'Qty__c', 'type_mismatch', 'number'],
      [1, 'CloseDate', 'type_mismatch', 'date'],
      [1, 'Due__c', 'type_mismatch', 'datetime'],
      [1, 'Active__c', 'type_mismatch', 'checkbox'],
    ]);
    expect(result.errors[0].message).toContain('1234.56');
  });

  it('reads null as the import does, emptying the field: missing on a required one alone', () => {
    const picklistValues = [{ value: 'Hot', active: true }];
    const fields = [
      makeField({ name: 'LastName', type: 'string', nillable: false }),
      makeField({ name: 'Rating', type: 'picklist', picklistValues }),
    ];
    const mappings = [
      makeMapping('LastName', 'LastName', 'string'),
      makeMapping('Rating', 'Rating', 'picklist'),
    ];

    const result = validator.validate([{ LastName: 'null', Rating: 'null' }], mappings, fields);
    expect(result.errors.map((e) => [e.column, e.errorType])).toEqual([
      ['LastName', 'missing_required'],
    ]);
  });

  it('detects missing required fields', () => {
    const fields = [
      makeField({ name: 'Name', type: 'string', nillable: false, defaultValue: null }),
    ];
    const mappings = [makeMapping('Name', 'Name', 'string')];
    const records = [{ Name: '' }];

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(false);
    expect(result.errors[0].errorType).toBe('missing_required');
  });

  it('detects length exceeded', () => {
    const fields = [makeField({ name: 'Code', type: 'string', length: 5 })];
    const mappings = [makeMapping('Code', 'Code', 'string')];
    const records = [{ Code: 'TOOLONG' }];

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(false);
    expect(result.errors[0].errorType).toBe('length_exceeded');
  });

  it('detects invalid picklist values', () => {
    const fields = [
      makeField({
        name: 'Status',
        type: 'picklist',
        picklistValues: [
          { value: 'Open', active: true },
          { value: 'Closed', active: true },
        ],
      }),
    ];
    const mappings = [makeMapping('Status', 'Status', 'picklist')];
    const records = [{ Status: 'Invalid' }];

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(false);
    expect(result.errors[0].errorType).toBe('invalid_picklist');
  });

  it('detects duplicate external IDs', () => {
    const fields = [makeField({ name: 'ExtId__c', type: 'string', externalId: true })];
    const mappings = [makeMapping('ExtId', 'ExtId__c', 'string')];
    const records = [{ ExtId: 'ABC' }, { ExtId: 'DEF' }, { ExtId: 'ABC' }];

    const result = validator.validate(records, mappings, fields, 'ExtId__c');
    expect(result.valid).toBe(false);
    const dupError = result.errors.find((e) => e.errorType === 'duplicate_external_id');
    expect(dupError).toBeDefined();
    expect(dupError?.row).toBe(3);
  });

  it('caps error collection at 100', () => {
    const fields = [makeField({ name: 'Revenue', type: 'currency' })];
    const mappings = [makeMapping('Revenue', 'Revenue', 'currency')];
    const records = Array.from({ length: 200 }, () => ({ Revenue: 'bad' }));

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(100);
  });

  it('skips unmapped columns', () => {
    const fields = [makeField({ name: 'Name', type: 'string' })];
    const mappings = [makeMapping('UnmappedCol', '', '')];
    const records = [{ UnmappedCol: 'value' }];

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });
});
