import { describe, it, expect, beforeEach } from 'vitest';
import {
  FieldMappingService,
  fieldHeldFor,
  fieldReadFor,
  fieldsFilledFrom,
  fieldsOfFormulaFor,
  valueReadFor,
} from './FieldMapping';
import type { FieldMapping, AddOnField } from '@sandforge/shared';

describe('FieldMappingService', () => {
  let service: FieldMappingService;

  beforeEach(() => {
    service = new FieldMappingService();
  });

  describe('apply', () => {
    it('should apply a direct mapping copying value as-is, the field it does not name as read', () => {
      // This test asserted `{ Name: 'Acme' }`: one mapping cut the write down
      // to the mapped fields, and Industry was dropped unsaid.
      const record = { Name: 'Acme', Industry: 'Tech' };
      const mappings: FieldMapping[] = [
        { sourceField: 'Name', targetField: 'Name', type: 'direct' },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Name: 'Acme', Industry: 'Tech' });
    });

    it('should apply a rename mapping to a different target field', () => {
      const record = { OldName: 'Acme' };
      const mappings: FieldMapping[] = [
        { sourceField: 'OldName', targetField: 'NewName', type: 'rename' },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ NewName: 'Acme' });
    });

    it('should apply transform mapping with uppercase rule', () => {
      const record = { Name: 'acme' };
      const mappings: FieldMapping[] = [
        {
          sourceField: 'Name',
          targetField: 'Name',
          type: 'transform',
          transformRules: [{ type: 'uppercase', config: {} }],
        },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Name: 'ACME' });
    });

    it('should apply transform mapping with multiple chained rules', () => {
      const record = { Name: '  acme  ' };
      const mappings: FieldMapping[] = [
        {
          sourceField: 'Name',
          targetField: 'Name',
          type: 'transform',
          transformRules: [
            { type: 'trim', config: {} },
            { type: 'uppercase', config: {} },
          ],
        },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Name: 'ACME' });
    });

    it('should handle exclude mapping by omitting the field', () => {
      const record = { Name: 'Acme', Secret: 'hidden' };
      const mappings: FieldMapping[] = [
        { sourceField: 'Name', targetField: 'Name', type: 'direct' },
        { sourceField: 'Secret', targetField: 'Secret', type: 'exclude' },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Name: 'Acme' });
      expect(result).not.toHaveProperty('Secret');
    });

    it('should handle formula mapping with field references', () => {
      const record = { FirstName: 'John', LastName: 'Doe' };
      const mappings: FieldMapping[] = [
        {
          sourceField: '{FirstName} {LastName}',
          targetField: 'FullName',
          type: 'formula',
        },
      ];

      const result = service.apply(record, mappings);
      // A formula reads the fields it names, and takes none of them away.
      expect(result).toEqual({ FirstName: 'John', LastName: 'Doe', FullName: 'John Doe' });
    });

    it('should handle formula mapping with simple field name', () => {
      const record = { Name: 'Acme' };
      const mappings: FieldMapping[] = [
        { sourceField: 'Name', targetField: 'CompanyName', type: 'formula' },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Name: 'Acme', CompanyName: 'Acme' });
    });

    it('should apply truncate transform rule', () => {
      const record = { Name: 'A very long company name' };
      const mappings: FieldMapping[] = [
        {
          sourceField: 'Name',
          targetField: 'Name',
          type: 'transform',
          transformRules: [{ type: 'truncate', config: { length: 10 } }],
        },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Name: 'A very lon' });
    });

    it('should apply prefix transform rule', () => {
      const record = { Code: '001' };
      const mappings: FieldMapping[] = [
        {
          sourceField: 'Code',
          targetField: 'Code',
          type: 'transform',
          transformRules: [{ type: 'prefix', config: { prefix: 'SF-' } }],
        },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Code: 'SF-001' });
    });

    it('should apply suffix transform rule', () => {
      const record = { Name: 'Test' };
      const mappings: FieldMapping[] = [
        {
          sourceField: 'Name',
          targetField: 'Name',
          type: 'transform',
          transformRules: [{ type: 'suffix', config: { suffix: '_v2' } }],
        },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({ Name: 'Test_v2' });
    });

    it('should handle multiple mappings for different fields', () => {
      const record = { Name: 'Acme', Industry: 'Tech', Revenue: 1000 };
      const mappings: FieldMapping[] = [
        { sourceField: 'Name', targetField: 'Account_Name', type: 'rename' },
        { sourceField: 'Industry', targetField: 'Industry', type: 'direct' },
        { sourceField: 'Revenue', targetField: 'Revenue', type: 'direct' },
      ];

      const result = service.apply(record, mappings);
      expect(result).toEqual({
        Account_Name: 'Acme',
        Industry: 'Tech',
        Revenue: 1000,
      });
    });

    it('copies the record as read when there is no mapping', () => {
      // This test used to assert `{}`, and so locked the defect in place: a
      // sync whose objects were added but never mapped wrote empty records.
      const record = { Name: 'Acme' };
      const result = service.apply(record, []);
      expect(result).toEqual(record);
    });
  });

  describe('applyAddOns', () => {
    it('should add a new field that does not exist', () => {
      const record = { Name: 'Acme' };
      const addOns: AddOnField[] = [
        { fieldApiName: 'Source__c', value: 'Migration', overwriteExisting: false },
      ];

      const result = service.applyAddOns(record, addOns);
      expect(result).toEqual({ Name: 'Acme', Source__c: 'Migration' });
    });

    it('should not overwrite existing field when overwriteExisting is false', () => {
      const record = { Name: 'Acme', Source__c: 'Manual' };
      const addOns: AddOnField[] = [
        { fieldApiName: 'Source__c', value: 'Migration', overwriteExisting: false },
      ];

      const result = service.applyAddOns(record, addOns);
      expect(result.Source__c).toBe('Manual');
    });

    it('should overwrite existing field when overwriteExisting is true', () => {
      const record = { Name: 'Acme', Source__c: 'Manual' };
      const addOns: AddOnField[] = [
        { fieldApiName: 'Source__c', value: 'Migration', overwriteExisting: true },
      ];

      const result = service.applyAddOns(record, addOns);
      expect(result.Source__c).toBe('Migration');
    });

    it('should handle boolean add-on values', () => {
      const record = { Name: 'Acme' };
      const addOns: AddOnField[] = [
        { fieldApiName: 'IsActive__c', value: true, overwriteExisting: false },
      ];

      const result = service.applyAddOns(record, addOns);
      expect(result.IsActive__c).toBe(true);
    });

    it('should handle numeric add-on values', () => {
      const record = { Name: 'Acme' };
      const addOns: AddOnField[] = [
        { fieldApiName: 'Priority__c', value: 5, overwriteExisting: false },
      ];

      const result = service.applyAddOns(record, addOns);
      expect(result.Priority__c).toBe(5);
    });
  });
});

describe('FieldMappingService.apply with no mapping', () => {
  it('copies the record as read instead of emptying it', () => {
    // A wizard config whose objects were added but never mapped reached the
    // writer with `fieldMappings: []`, and every row was written as `{}`.
    const service = new FieldMappingService();
    const record = { Name: 'Acme', AnnualRevenue: 42, Custom__c: null };
    expect(service.apply(record, [])).toEqual(record);
  });

  it('returns a copy, so the writer cannot mutate what was read', () => {
    const service = new FieldMappingService();
    const record = { Name: 'Acme' };
    const applied = service.apply(record, []);
    applied.Name = 'changed';
    expect(record.Name).toBe('Acme');
  });
});

describe('FieldMappingService.apply: a mapping renames its field, and every other field goes as read', () => {
  const service = new FieldMappingService();
  /** An account as a source read returns it. */
  const account = {
    Id: 'source-account-1',
    Name: 'Acme',
    BillingCity: 'Lyon',
    ShippingCity: 'Paris',
    Industry: null,
    NumberOfEmployees: 250,
  };

  it('moves the renamed field to its target, and sends every other field as the source holds it', () => {
    // An SFDMU export's one rename wrote ShippingCity alone: every other
    // field of every record was dropped, unsaid.
    const result = service.apply(account, [
      { sourceField: 'BillingCity', targetField: 'ShippingCity', type: 'rename' },
    ]);

    expect(result).toEqual({
      Id: 'source-account-1',
      Name: 'Acme',
      ShippingCity: 'Lyon',
      Industry: null,
      NumberOfEmployees: 250,
    });
  });

  it('matches the fields a mapping names whatever their case, as Salesforce does', () => {
    const result = service.apply(account, [
      { sourceField: 'billingcity', targetField: 'shippingCity', type: 'rename' },
    ]);

    // Neither BillingCity as read beside its copy, nor ShippingCity twice.
    expect(result).toEqual({
      Id: 'source-account-1',
      Name: 'Acme',
      shippingCity: 'Lyon',
      Industry: null,
      NumberOfEmployees: 250,
    });
  });

  it('leaves out the fields the configuration excludes, and the one an exclude mapping names', () => {
    const result = service.apply(
      account,
      [{ sourceField: 'Industry', targetField: 'Industry', type: 'exclude' }],
      ['numberofemployees', 'BillingCity'],
    );

    expect(result).toEqual({
      Id: 'source-account-1',
      Name: 'Acme',
      ShippingCity: 'Paris',
    });
  });

  it('writes an excluded field under no name, renamed or not', () => {
    const result = service.apply(
      account,
      [{ sourceField: 'BillingCity', targetField: 'ShippingCity', type: 'rename' }],
      ['BillingCity'],
    );

    expect(result).not.toHaveProperty('BillingCity');
    expect(result).not.toHaveProperty('ShippingCity');
    expect(result.Name).toBe('Acme');
  });

  it('writes nothing for a mapping whose source field the record does not carry', () => {
    // A real-time change carries only the fields that changed: the target's
    // value stays where the change says nothing.
    const result = service.apply({ Name: 'Acme' }, [
      { sourceField: 'BillingCity', targetField: 'ShippingCity', type: 'rename' },
    ]);

    expect(result).toEqual({ Name: 'Acme' });
  });

  it("applies a mapping's rules to its value, an empty field left empty", () => {
    // These rules ran here with rules of their own, which turned null into "".
    const result = service.apply({ Name: 'acme', Industry: null }, [
      {
        sourceField: 'Name',
        targetField: 'Name',
        type: 'transform',
        transformRules: [{ type: 'prefix', config: { prefix: 'X-' } }],
      },
      {
        sourceField: 'Industry',
        targetField: 'Industry',
        type: 'transform',
        transformRules: [{ type: 'uppercase', config: {} }],
      },
    ]);

    expect(result).toEqual({ Name: 'X-acme', Industry: null });
  });

  it("applies the rules a mapping of any type carries, with the pipeline's rule set", () => {
    const result = service.apply({ Phone: '+33 1 23' }, [
      {
        sourceField: 'Phone',
        targetField: 'Phone',
        type: 'direct',
        transformRules: [{ type: 'regex_replace', config: { regex: '\\s', replace: '' } }],
      },
    ]);

    expect(result).toEqual({ Phone: '+33123' });
  });
});

describe('valueReadFor', () => {
  const record = { Name: 'Acme', Town__c: 'Lyon', Site__c: 'Nice' };

  it('gives what the source holds for a field: under its own name, or the one a mapping takes there', () => {
    expect(valueReadFor(record, [], 'name')).toBe('Acme');
    expect(
      valueReadFor(
        record,
        [{ sourceField: 'Town__c', targetField: 'Site__c', type: 'rename' }],
        'Site__c',
      ),
    ).toBe('Lyon');
  });

  it('gives nothing for a field a constant or a formula writes, whatever the source holds under its name', () => {
    for (const type of ['constant', 'formula'] as const) {
      expect(
        valueReadFor(record, [{ sourceField: 'Paris', targetField: 'Site__c', type }], 'Site__c'),
      ).toBeUndefined();
    }
  });

  it('takes the last mapping that writes the field, as the write does, and none that excludes it', () => {
    const service = new FieldMappingService();
    const mappings: FieldMapping[] = [
      { sourceField: 'Name', targetField: 'Site__c', type: 'rename' },
      { sourceField: 'Town__c', targetField: 'Site__c', type: 'rename' },
      { sourceField: 'Site__c', targetField: 'Site__c', type: 'exclude' },
    ];

    expect(valueReadFor(record, mappings, 'Site__c')).toBe('Lyon');
    expect(service.apply(record, mappings.slice(0, 2))).toMatchObject({ Site__c: 'Lyon' });
  });
});

describe('fieldReadFor', () => {
  it('names the source field a value is read from, the last mapping that writes there having it, whatever the case', () => {
    const mappings: FieldMapping[] = [
      { sourceField: 'Name', targetField: 'LastName', type: 'rename' },
      { sourceField: 'Family__c', targetField: 'LastName', type: 'rename' },
      { sourceField: 'LastName', targetField: 'LastName', type: 'exclude' },
    ];

    expect(fieldReadFor(mappings, 'lastname')).toBe('Family__c');
    expect(fieldReadFor(mappings, 'FirstName')).toBe('FirstName');
  });

  it('names none for a field the configuration writes a constant in', () => {
    expect(
      fieldReadFor([{ sourceField: 'x', targetField: 'LastName', type: 'constant' }], 'LastName'),
    ).toBeUndefined();
  });
});

describe('fieldsFilledFrom', () => {
  it('names the fields a source field fills, by a mapping or under its own name, whatever the case', () => {
    const mappings: FieldMapping[] = [
      { sourceField: 'Tax_Id__c', targetField: 'Tax_Ref__c', type: 'rename' },
      { sourceField: 'none', targetField: 'Badge__c', type: 'constant' },
    ];
    expect(fieldsFilledFrom(mappings, ['tax_id__c'])).toEqual(['Tax_Ref__c', 'tax_id__c']);
    expect(fieldsFilledFrom(mappings, ['Badge__c'])).toEqual([]);
    expect(fieldsFilledFrom([], ['Tax_Id__c'])).toEqual(['Tax_Id__c']);
    expect(fieldsFilledFrom(mappings, [])).toEqual([]);
  });
});

describe('fieldHeldFor', () => {
  it('names the source field a value is read from, and its own of the same name for one a constant or a formula writes', () => {
    const mappings: FieldMapping[] = [
      { sourceField: 'Prenom__c', targetField: 'FirstName', type: 'rename' },
      { sourceField: 'Test', targetField: 'LastName', type: 'constant' },
      { sourceField: '{Name} (copy)', targetField: 'Name', type: 'formula' },
    ];

    expect(fieldHeldFor(mappings, 'FirstName')).toBe('Prenom__c');
    expect(fieldHeldFor(mappings, 'LastName')).toBe('LastName');
    expect(fieldHeldFor(mappings, 'Name')).toBe('Name');
  });
});

describe('fieldsOfFormulaFor', () => {
  it('names the fields a formula makes a value of, a field given alone among them, and none for any other mapping', () => {
    const mappings: FieldMapping[] = [
      { sourceField: '{Salutation} {LastName}', targetField: 'lastname', type: 'formula' },
      { sourceField: 'Prenom__c', targetField: 'FirstName', type: 'formula' },
      { sourceField: '{x}', targetField: 'Name', type: 'constant' },
    ];

    expect(fieldsOfFormulaFor(mappings, 'LastName')).toEqual(['Salutation', 'LastName']);
    expect(fieldsOfFormulaFor(mappings, 'FirstName')).toEqual(['Prenom__c']);
    expect(fieldsOfFormulaFor(mappings, 'Name')).toEqual([]);
  });
});
