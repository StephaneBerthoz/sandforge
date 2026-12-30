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
    // The figures too, which the page says in its language.
    expect(result.errors[0]).toMatchObject({
      errorType: 'length_exceeded',
      maxLength: 5,
      length: 7,
    });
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

  it('takes a value outside a picklist that is not restricted, as the org does, and counts it by field', () => {
    const picklistValues = [{ value: 'Web', active: true }];
    const fields = [
      makeField({
        name: 'LeadSource',
        type: 'picklist',
        restrictedPicklist: false,
        picklistValues,
      }),
      makeField({ name: 'Region__c', type: 'picklist', restrictedPicklist: true, picklistValues }),
    ];
    const mappings = [
      makeMapping('Source', 'LeadSource', 'picklist'),
      makeMapping('Region', 'Region__c', 'picklist'),
    ];
    const records = [
      { Source: 'Trade show', Region: 'Web' },
      { Source: 'Partner', Region: 'North' },
      { Source: 'Web', Region: 'Web' },
    ];

    const result = validator.validate(records, mappings, fields);
    expect(result.errors.map((e) => [e.row, e.field, e.errorType])).toEqual([
      [2, 'Region__c', 'invalid_picklist'],
    ]);
    expect(result.unlistedValues).toEqual([{ field: 'LeadSource', count: 2 }]);
    expect(result.warningCount).toBe(2);
  });

  it('checks each value of a multi-select picklist, and holds a restricted list to its active values', () => {
    const picklistValues = [
      { value: 'Solar', active: true },
      { value: 'Wind', active: true },
      { value: 'Coal', active: false },
    ];
    const over = { picklistValues, restrictedPicklist: true };
    const fields = [
      makeField({ name: 'Sources__c', type: 'multipicklist', ...over }),
      makeField({ name: 'Main__c', type: 'picklist', ...over }),
      makeField({
        name: 'Others__c',
        type: 'multipicklist',
        picklistValues,
        restrictedPicklist: false,
      }),
    ];
    const mappings = fields.map((f) => makeMapping(f.name, f.name, f.type));
    const records = [
      { Sources__c: 'Solar;Wind', Main__c: 'Wind', Others__c: 'Solar' },
      { Sources__c: 'Solar; Wind;', Main__c: 'Coal', Others__c: 'Tide;Solar;Coal' },
      { Sources__c: 'Solar;Tide;Coal', Main__c: 'null', Others__c: '' },
    ];

    const result = validator.validate(records, mappings, fields);
    expect(result.errors.map((e) => [e.row, e.field, e.errorType, e.value])).toEqual([
      [2, 'Main__c', 'invalid_picklist', 'Coal'],
      [3, 'Sources__c', 'invalid_picklist', 'Tide;Coal'],
    ]);
    expect(result.unlistedValues).toEqual([{ field: 'Others__c', count: 2 }]);
  });

  it('takes a value the list holds in another case for one of its values, restricted or not', () => {
    // The org reads `east` as the `East` of its list, and files it so.
    const picklistValues = [
      { value: 'East', active: true },
      { value: 'West', active: true },
      { value: 'North', active: false },
    ];
    const fields = [
      makeField({ name: 'Region__c', type: 'picklist', restrictedPicklist: true, picklistValues }),
      makeField({
        name: 'Zones__c',
        type: 'multipicklist',
        restrictedPicklist: true,
        picklistValues,
      }),
      makeField({ name: 'Area__c', type: 'picklist', restrictedPicklist: false, picklistValues }),
    ];
    const mappings = fields.map((f) => makeMapping(f.name, f.name, f.type));
    const records = [
      { Region__c: 'east', Zones__c: 'WEST;east', Area__c: 'west' },
      { Region__c: 'north', Zones__c: 'east;Coast', Area__c: 'coast' },
    ];

    const result = validator.validate(records, mappings, fields);
    expect(result.errors.map((e) => [e.row, e.field, e.errorType, e.value])).toEqual([
      [2, 'Region__c', 'invalid_picklist', 'north'],
      [2, 'Zones__c', 'invalid_picklist', 'Coast'],
    ]);
    expect(result.unlistedValues).toEqual([{ field: 'Area__c', count: 1 }]);
  });

  it('counts, and refuses nothing for, a value outside the list of a standard status, whatever share of the rows holds one', () => {
    // The describe of a standard status says it takes any value, and the org
    // kept each one written to it.
    const fields = [
      makeField({
        name: 'StageName',
        type: 'picklist',
        restrictedPicklist: false,
        picklistValues: [
          { value: 'Prospecting', active: true },
          { value: 'Pilot', active: false },
        ],
      }),
      makeField({
        name: 'LeadSource',
        type: 'picklist',
        restrictedPicklist: false,
        picklistValues: [{ value: 'Web', active: true }],
      }),
    ];
    const mappings = fields.map((f) => makeMapping(f.name, f.name, f.type));
    const records = [
      { StageName: 'Pilot', LeadSource: 'Web' },
      { StageName: 'Scoping', LeadSource: 'Word of mouth' },
      { StageName: 'Prospecting', LeadSource: 'Web' },
    ];

    expect(validator.validate(records, mappings, fields, undefined, 'Opportunity')).toEqual({
      valid: true,
      errors: [],
      errorCount: 0,
      errorRowCount: 0,
      unlistedValues: [
        { field: 'StageName', count: 2 },
        { field: 'LeadSource', count: 1 },
      ],
      warningCount: 3,
    });
  });

  it('takes an empty cell of a required field the org fills itself on create', () => {
    // OwnerId, as a describe gives it: the user who imports owns the row.
    const fields = [
      makeField({ name: 'OwnerId', type: 'reference', nillable: false, defaultedOnCreate: true }),
    ];
    const mappings = [makeMapping('Owner', 'OwnerId', 'reference')];

    expect(validator.validate([{ Owner: '' }], mappings, fields).valid).toBe(true);
  });

  it('names a required field no column goes to, but neither one no file can give nor the Name of a person account, made of its LastName', () => {
    const fields = [
      makeField({ name: 'Name', type: 'string', nillable: false }),
      makeField({ name: 'LastName', type: 'string' }),
      // Read only: no file can give it.
      makeField({ name: 'Number__c', type: 'string', nillable: false, createable: false }),
    ];
    const person = [makeMapping('Family', 'LastName', 'string')];

    expect(validator.validate([{ Family: 'Doe' }], person, fields).valid).toBe(true);
    const unnamed = validator.validate([{ City: 'Lyon' }], [makeMapping('City', '', '')], fields);
    expect(unnamed).toMatchObject({
      valid: false,
      requiredUnmapped: [{ field: 'Name', label: 'Name' }],
    });
  });

  it("asks a field required of contacts, shown on an account as __pc, of the person accounts of a file, and not of its companies'", () => {
    const fields = [
      makeField({ name: 'Name', type: 'string' }),
      makeField({ name: 'LastName', type: 'string' }),
      makeField({ name: 'Birth_Date__pc', type: 'date', nillable: false }),
      makeField({ name: 'Region__c', type: 'string', nillable: false }),
    ];
    const name = makeMapping('Company', 'Name', 'string');
    const family = makeMapping('Family', 'LastName', 'string');
    const born = makeMapping('Born', 'Birth_Date__pc', 'date');
    const region = makeMapping('Region', 'Region__c', 'string');
    const company = { Company: 'Acme', Family: '', Born: '', Region: 'North' };
    const person = { Company: '', Family: 'Doe', Born: '', Region: 'North' };

    // No column for it: a file of companies is whole without one.
    expect(validator.validate([company], [name, region], fields).valid).toBe(true);
    expect(validator.validate([person], [family, region], fields)).toMatchObject({
      valid: false,
      requiredUnmapped: [{ field: 'Birth_Date__pc', label: 'Birth_Date__pc' }],
    });
    // A column for it, empty on both rows: the person account's alone is refused.
    const both = validator.validate([company, person], [name, family, born, region], fields);
    expect(both.errors.map(({ row, field }) => [row, field])).toEqual([[2, 'Birth_Date__pc']]);
    // A cell that empties the field is sent, and a company takes no such field.
    const emptied = { ...company, Born: 'null' };
    expect(validator.validate([emptied], [name, born, region], fields).valid).toBe(false);
    // Any other required field is asked of both.
    const nowhere = validator.validate([{ ...company, Region: '' }], [name, region], fields);
    expect(nowhere.errors.map(({ field }) => field)).toEqual(['Region__c']);
  });

  it('asks a file of accounts for a name of either kind, and says the rows that give neither', () => {
    // As an org with person accounts describes them: neither is required.
    const fields = [
      makeField({ name: 'Name', type: 'string', label: 'Account Name' }),
      makeField({ name: 'LastName', type: 'string', label: 'Last Name' }),
      makeField({ name: 'Phone', type: 'phone' }),
    ];
    const name = makeMapping('Company', 'Name', 'string');
    const family = makeMapping('Family', 'LastName', 'string');
    const phone = makeMapping('Phone', 'Phone', 'phone');
    const check = (
      rows: Record<string, string>[],
      columns: CsvColumnMapping[],
      key?: string,
      object = 'Account',
    ) => validator.validate(rows, columns, fields, key, object);
    const unnamed = {
      errorType: 'missing_required',
      names: { business: 'Name', person: 'LastName' },
    };

    // No column for either: every row of the file is refused.
    expect(check([{ Phone: '0102030405' }], [phone])).toMatchObject({
      valid: false,
      errorCount: 0,
      requiredUnmapped: [
        {
          field: 'Name',
          label: 'Account Name',
          forPersonAccounts: { field: 'LastName', label: 'Last Name' },
        },
      ],
    });
    // Both: a row with one of them is whole, a row with neither is said.
    const rows = [
      { Company: 'Acme', Family: '', Phone: '1' },
      { Company: '', Family: 'Doe', Phone: '2' },
      { Company: '', Family: '', Phone: '3' },
      { Company: 'null', Family: '', Phone: '4' },
    ];
    const both = check(rows, [name, family, phone]);
    expect(both.errors.map(({ row, column }) => [row, column])).toEqual([
      [3, 'Company'],
      [4, 'Company'],
    ]);
    expect(both.errors[0]).toMatchObject(unnamed);
    expect(both.valid).toBe(false);
    expect(both.requiredUnmapped).toBeUndefined();
    // One of them alone, empty on a row.
    expect(check(rows.slice(1, 3), [family, phone]).errors).toMatchObject([
      { row: 2, column: 'Family', field: 'LastName', ...unnamed },
    ]);
    expect(check(rows.slice(0, 2), [name, phone]).errors).toMatchObject([
      { row: 2, column: 'Company', field: 'Name', ...unnamed },
    ]);
    // Rows that update accounts by a key need no name; one a column empties is still said.
    expect(check([{ Phone: '1' }], [phone], 'Key__c').valid).toBe(true);
    expect(check(rows.slice(2), [family, phone], 'Key__c').valid).toBe(true);
    expect(check(rows.slice(2, 3), [name, phone], 'Key__c').errorCount).toBe(1);
    // Any other object is held to its describe.
    expect(check([{ Phone: '1' }], [phone], undefined, 'Partner__c').valid).toBe(true);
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

  it('names a value given twice to a field the org keeps unique, an External ID or not, case aside', () => {
    // Only the field of an upsert was read, which the page never names.
    const fields = [
      makeField({ name: 'Ext__c', type: 'string', externalId: true, unique: true }),
      makeField({ name: 'Badge__c', type: 'double', unique: true }),
      makeField({ name: 'Token__c', type: 'string', unique: true, caseSensitive: true }),
      makeField({ name: 'City', type: 'string' }),
    ];
    const mappings = [
      makeMapping('Ext', 'Ext__c', 'string'),
      makeMapping('Badge', 'Badge__c', 'double'),
      makeMapping('Token', 'Token__c', 'string'),
      makeMapping('City', 'City', 'string'),
    ];
    const records = [
      { Ext: 'A-1', Badge: '7', Token: 'k', City: 'Lyon' },
      { Ext: 'a-1', Badge: '', Token: 'K', City: 'Lyon' },
      { Ext: 'A-2', Badge: '7.0', Token: 'null', City: 'Lyon' },
      { Ext: '', Badge: '', Token: 'null', City: 'Lyon' },
    ];

    const result = validator.validate(records, mappings, fields);
    expect(result.errors.map((e) => [e.row, e.field, e.errorType])).toEqual([
      [2, 'Ext__c', 'duplicate_external_id'],
      [3, 'Badge__c', 'duplicate_external_id'],
    ]);
    expect(result.errors.map((e) => e.firstRow)).toEqual([1, 1]);
    expect(result.errors[0].message).toContain('row 1');
  });

  it('lists the first 100 errors, and counts every error and every row that holds one', () => {
    const fields = [
      makeField({ name: 'Revenue', type: 'currency' }),
      makeField({ name: 'Seats', type: 'int' }),
    ];
    const mappings = [
      makeMapping('Revenue', 'Revenue', 'currency'),
      makeMapping('Seats', 'Seats', 'int'),
    ];
    const records = [
      ...Array.from({ length: 200 }, () => ({ Revenue: 'bad', Seats: 'bad' })),
      { Revenue: '1', Seats: '2' },
    ];

    const result = validator.validate(records, mappings, fields);
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(100);
    expect(result.errorCount).toBe(400);
    expect(result.errorRowCount).toBe(200);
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
