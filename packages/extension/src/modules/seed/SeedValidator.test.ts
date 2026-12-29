import { describe, it, expect, beforeEach } from 'vitest';
import { SeedValidator, refusalText } from './SeedValidator';
import { PREBUILT_SEED_TEMPLATES } from '@sandforge/shared';
import type { FieldRule, SeedRelation, SeedTemplate } from '@sandforge/shared';

function createValidTemplate(overrides?: Partial<SeedTemplate>): SeedTemplate {
  return {
    id: 'tpl-1',
    name: 'Valid Template',
    description: 'A valid seed template',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Account',
        recordCount: 10,
        fieldRules: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'Test' } }],
        excludedFields: [],
        insertOrder: 0,
        batchSize: 200,
      },
    ],
    tags: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('SeedValidator', () => {
  let validator: SeedValidator;

  beforeEach(() => {
    validator = new SeedValidator();
  });

  describe('validate', () => {
    it('should pass for a valid template', () => {
      const result = validator.validate(createValidTemplate());
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should fail when template name is empty', () => {
      const template = createValidTemplate({ name: '' });
      const result = validator.validate(template);

      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes('name'))).toBe(true);
    });

    it('should fail when template name is whitespace only', () => {
      const template = createValidTemplate({ name: '   ' });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
    });

    it('should fail when objects array is empty', () => {
      const template = createValidTemplate({ objects: [] });
      const result = validator.validate(template);

      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes('at least one object'))).toBe(true);
    });

    it('should fail when record count is zero or negative', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 0,
            fieldRules: [],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes('positive'))).toBe(true);
    });

    it('should warn when record count exceeds 100,000', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 150000,
            fieldRules: [],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.warnings.some((w) => w.message.includes('grappe'))).toBe(true);
    });

    it('should fail when batch size is zero', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 10,
            fieldRules: [],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 0,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
    });

    it('should fail when reference target is missing from template', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Contact',
            recordCount: 10,
            fieldRules: [
              {
                fieldApiName: 'AccountId',
                ruleType: 'reference',
                config: { referenceObject: 'Account' },
              },
            ],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes('not in the template'))).toBe(true);
    });

    it("takes a price book the template does not write for the org's standard one", () => {
      // Every org has its standard book and none can create it: a template
      // that wrote one made a custom book, whose prices the org refused.
      const prices = (writesBook: boolean) =>
        createValidTemplate({
          objects: [
            ...(writesBook
              ? [
                  {
                    objectApiName: 'Pricebook2',
                    recordCount: 1,
                    fieldRules: [
                      {
                        fieldApiName: 'Name',
                        ruleType: 'static' as const,
                        config: { staticValue: 'B' },
                      },
                    ],
                    excludedFields: [],
                    insertOrder: 0,
                    batchSize: 200,
                  },
                ]
              : []),
            {
              objectApiName: 'PricebookEntry',
              recordCount: 1,
              fieldRules: [
                {
                  fieldApiName: 'Pricebook2Id',
                  ruleType: 'reference',
                  config: { referenceObject: 'Pricebook2' },
                },
                { fieldApiName: 'UnitPrice', ruleType: 'static', config: { staticValue: 10 } },
              ],
              excludedFields: [],
              insertOrder: 1,
              batchSize: 200,
            },
          ],
        });
      expect(validator.validate(prices(false)).valid).toBe(true);
      expect(validator.validate(prices(true)).valid).toBe(true);
    });

    it('should pass when reference target exists in template', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 10,
            // A rule, because an object with none writes nothing: this test is
            // about the reference resolving, not about an empty object.
            fieldRules: [
              { fieldApiName: 'Name', ruleType: 'faker', config: { fakerMethod: 'company.name' } },
            ],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
          {
            objectApiName: 'Contact',
            recordCount: 10,
            fieldRules: [
              {
                fieldApiName: 'AccountId',
                ruleType: 'reference',
                config: { referenceObject: 'Account' },
              },
            ],
            excludedFields: [],
            insertOrder: 1,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(true);
    });

    it('should detect circular dependencies', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'A',
            recordCount: 10,
            fieldRules: [
              { fieldApiName: 'BId', ruleType: 'reference', config: { referenceObject: 'B' } },
            ],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
          {
            objectApiName: 'B',
            recordCount: 10,
            fieldRules: [
              { fieldApiName: 'AId', ruleType: 'reference', config: { referenceObject: 'A' } },
            ],
            excludedFields: [],
            insertOrder: 1,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes('Circular'))).toBe(true);
    });

    it('should fail when reference rule lacks referenceObject', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Contact',
            recordCount: 10,
            fieldRules: [{ fieldApiName: 'AccountId', ruleType: 'reference', config: {} }],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
      expect(result.errors.some((e) => e.message.includes('referenceObject'))).toBe(true);
    });

    it('should fail when picklist rule has no values', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 10,
            fieldRules: [{ fieldApiName: 'Status', ruleType: 'picklist_random', config: {} }],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
    });

    it('should fail when faker rule has no fakerMethod', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 10,
            fieldRules: [{ fieldApiName: 'Email', ruleType: 'faker', config: {} }],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
    });

    it('fails a faker method the generator does not implement, on any object of the template', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 10,
            fieldRules: [
              { fieldApiName: 'Name', ruleType: 'faker', config: { fakerMethod: 'company' } },
            ],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
          {
            objectApiName: 'Contact',
            recordCount: 10,
            fieldRules: [
              {
                fieldApiName: 'Pet__c',
                ruleType: 'faker',
                config: { fakerMethod: 'animal.petName' },
              },
            ],
            excludedFields: [],
            insertOrder: 1,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
      expect(result.errors).toEqual([
        {
          field: 'objects[Contact].fieldRules[Pet__c].config.fakerMethod',
          message: expect.stringContaining('"animal.petName"'),
        },
      ]);
    });

    it('accepts the faker.js spelling of a method the generator implements', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 10,
            fieldRules: [
              {
                fieldApiName: 'IBAN__c',
                ruleType: 'faker',
                config: { fakerMethod: 'finance.iban' },
              },
            ],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      expect(validator.validate(template).errors).toEqual([]);
    });

    it.each(['double', 'currency', 'date', 'boolean', 'email', 'picklist'])(
      'fails an AI rule on a %s field, where a generated sentence is not a valid value',
      (fieldType) => {
        const template = createValidTemplate({
          objects: [
            {
              objectApiName: 'Opportunity',
              recordCount: 10,
              fieldRules: [
                {
                  fieldApiName: 'Amount__c',
                  fieldType,
                  ruleType: 'ai_generate',
                  config: { aiPrompt: 'Deal size' },
                },
              ],
              excludedFields: [],
              insertOrder: 0,
              batchSize: 200,
            },
          ],
        });
        const result = validator.validate(template);
        expect(result.valid).toBe(false);
        expect(result.errors).toEqual([
          {
            field: 'objects[Opportunity].fieldRules[Amount__c].ruleType',
            message: expect.stringContaining(`"${fieldType}"`),
          },
        ]);
      },
    );

    it('accepts an AI rule on a text field, and on a rule that does not name its field type', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Case',
            recordCount: 10,
            fieldRules: [
              {
                fieldApiName: 'Description',
                fieldType: 'textarea',
                ruleType: 'ai_generate',
                config: { aiPrompt: 'Customer complaint' },
              },
              { fieldApiName: 'Subject', ruleType: 'ai_generate', config: { aiPrompt: 'Title' } },
            ],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      expect(validator.validate(template).errors).toEqual([]);
    });

    it.each(PREBUILT_SEED_TEMPLATES.map((t) => [t.id, t] as const))(
      'passes the prebuilt template %s',
      (_id, template) => {
        expect(validator.validate(template).errors).toEqual([]);
      },
    );

    it('should fail when regex rule has no pattern', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 10,
            fieldRules: [{ fieldApiName: 'Code', ruleType: 'regex', config: {} }],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
    });

    it('refuses a pattern in regex syntax, which nothing expands, and takes a mask', () => {
      const errorsOf = (regexPattern: string): string[] =>
        validator
          .validate(
            createValidTemplate({
              objects: [
                {
                  objectApiName: 'Account',
                  recordCount: 10,
                  fieldRules: [
                    { fieldApiName: 'Code__c', ruleType: 'regex', config: { regexPattern } },
                  ],
                  excludedFields: [],
                  insertOrder: 0,
                  batchSize: 200,
                },
              ],
            }),
          )
          .errors.map((error) => error.message);

      for (const pattern of ['[A-Z]{3}-\\d{4}', '\\d+', '[0-9]##', 'A{2,}']) {
        expect(errorsOf(pattern), pattern).toEqual([
          expect.stringContaining('such as ABC-#### for three letters and four digits'),
        ]);
      }
      for (const mask of ['ABC-####', '###########00##', 'REF[##]', '(+33) # ## ##', 'fixed']) {
        expect(errorsOf(mask), mask).toEqual([]);
      }
    });

    /** What a run is told of a single rule on Account.Data__c. */
    const refusalsOf = (ruleType: FieldRule['ruleType'], config: FieldRule['config']): string[] =>
      validator
        .validate(
          createValidTemplate({
            objects: [
              {
                objectApiName: 'Account',
                recordCount: 10,
                fieldRules: [{ fieldApiName: 'Data__c', ruleType, config }],
                excludedFields: [],
                insertOrder: 0,
                batchSize: 200,
              },
            ],
          }),
        )
        .errors.map((error) => error.message);

    it('refuses a rule that takes a column of a CSV, which no run reads, and names CSV Upload', () => {
      for (const config of [{}, { csvColumn: 'Region' }]) {
        expect(refusalsOf('from_csv', config)).toEqual([
          'The rule of Account.Data__c takes a column of a CSV, and a run reads no ' +
            'file: the field would stay empty on every record. Import the file with CSV Upload ' +
            'in the Seed panel, or give the field another rule. No record was written.',
        ]);
      }
    });

    it('refuses a formula with nothing to write, or one that waits to be computed', () => {
      expect(refusalsOf('formula', {})).toEqual([
        expect.stringContaining('The Formula rule of Account.Data__c holds no text'),
      ]);
      for (const formula of ['Qty__c * 2', '{!Account.Name}', 'TODAY() + 30', 'Owner__r.Name']) {
        expect(refusalsOf('formula', { formula }), formula).toEqual([
          expect.stringMatching(/nothing computes it.*static.*No record was written\.$/s),
        ]);
      }
      // The text a file was told it may write as it stands.
      for (const formula of ['CI account', 'A + B', 'Agence (Lyon)']) {
        expect(refusalsOf('formula', { formula }), formula).toEqual([]);
      }
    });

    it('should fail when object API name is empty', () => {
      const template = createValidTemplate({
        objects: [
          {
            objectApiName: '',
            recordCount: 10,
            fieldRules: [],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      });
      const result = validator.validate(template);
      expect(result.valid).toBe(false);
    });
  });
});

describe('SeedValidator — an object that can only write nothing', () => {
  it('refuses an object that asks for records and names no field', () => {
    // FieldMapper answers an empty list for it, so the run reported
    // "success, 0 created" — asking a real org for five accounts wrote
    // nothing and said it had worked.
    const result = new SeedValidator().validate(
      createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 5,
            fieldRules: [],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      }),
    );

    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.field.endsWith('.fieldRules'))).toBe(true);
    expect(result.errors.find((e) => e.field.endsWith('.fieldRules'))?.message).toContain(
      'Account',
    );
  });

  it('says nothing about an object that asks for no records', () => {
    // A zero count is already refused on its own terms; naming no field for
    // it as well would be two complaints about one mistake.
    const result = new SeedValidator().validate(
      createValidTemplate({
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 0,
            fieldRules: [],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      }),
    );

    expect(result.errors.some((e) => e.field.endsWith('.fieldRules'))).toBe(false);
  });
});

describe('SeedValidator — relations', () => {
  /** Accounts, then contacts whose only rule is a last name. */
  function accountsAndContacts(relations: SeedRelation[]): SeedTemplate {
    return createValidTemplate({
      objects: [
        {
          objectApiName: 'Account',
          recordCount: 5,
          fieldRules: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'A' } }],
          excludedFields: [],
          insertOrder: 0,
          batchSize: 200,
        },
        {
          objectApiName: 'Contact',
          recordCount: 15,
          fieldRules: [
            { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
          ],
          excludedFields: [],
          insertOrder: 1,
          batchSize: 200,
        },
      ],
      relations,
    });
  }

  /** Three contacts for each account this run writes. */
  const contactsPerAccount: SeedRelation = {
    childObject: 'Contact',
    lookupField: 'AccountId',
    parentObject: 'Account',
    parents: { kind: 'generated' },
    distribution: { mode: 'perParent', count: 3 },
  };

  it('accepts a relation between two objects of the template', () => {
    const result = new SeedValidator().validate(accountsAndContacts([contactsPerAccount]));
    expect(result.errors).toEqual([]);
  });

  it('refuses parents drawn from this run when the template writes none of them', () => {
    const result = new SeedValidator().validate(
      accountsAndContacts([{ ...contactsPerAccount, parentObject: 'Lead' }]),
    );
    expect(result.valid).toBe(false);
    expect(result.errors[0].message).toContain('Lead');
  });

  it('refuses a relation whose parents are records written by the same insert', () => {
    // An account cannot point at an account the same insert writes: its id
    // does not exist yet.
    const result = new SeedValidator().validate(
      accountsAndContacts([
        { ...contactsPerAccount, childObject: 'Account', lookupField: 'ParentId' },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.message).join(' ')).toContain('records already in the org');
  });

  it('accepts new records under records of their own object already in the org', () => {
    const result = new SeedValidator().validate(
      accountsAndContacts([
        {
          ...contactsPerAccount,
          childObject: 'Account',
          lookupField: 'ParentId',
          parents: { kind: 'existing', where: "Type = 'Customer'", limit: 3 },
        },
      ]),
    );
    expect(result.errors).toEqual([]);
  });

  it('refuses a relation on an object the template does not write', () => {
    const result = new SeedValidator().validate(
      accountsAndContacts([{ ...contactsPerAccount, childObject: 'Case' }]),
    );
    expect(result.valid).toBe(false);
    expect(result.errors[0].message).toContain('Case.AccountId');
  });

  it('refuses a second relation on the same child, which would claim its count twice', () => {
    const result = new SeedValidator().validate(
      accountsAndContacts([
        contactsPerAccount,
        {
          ...contactsPerAccount,
          lookupField: 'ReportsToId',
          parentObject: 'Contact',
          parents: { kind: 'existing', limit: 5 },
        },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.errors[0].message).toContain('more than one relation');
  });

  it('refuses a spread that gives a parent a number of children it cannot use', () => {
    for (const distribution of [
      { mode: 'perParent' as const, count: 0 },
      { mode: 'perParent' as const, count: 1.5 },
      { mode: 'range' as const, min: 4, max: 2 },
      { mode: 'ratio' as const, ratio: 0 },
    ]) {
      const result = new SeedValidator().validate(
        accountsAndContacts([{ ...contactsPerAccount, distribution }]),
      );
      expect(result.errors.some((e) => e.field.endsWith('.distribution'))).toBe(true);
    }
  });

  it('refuses parents from the org read without a bound', () => {
    const result = new SeedValidator().validate(
      accountsAndContacts([{ ...contactsPerAccount, parents: { kind: 'existing', limit: 0 } }]),
    );
    expect(result.errors.some((e) => e.field.endsWith('.parents.limit'))).toBe(true);
  });

  it('accepts parents named by id, of an object the template does not write', () => {
    const template = accountsAndContacts([
      {
        ...contactsPerAccount,
        parents: { kind: 'records', ids: ['001000000000001AAA', '001000000000002'] },
      },
    ]);
    template.objects = template.objects.filter((o) => o.objectApiName === 'Contact');
    expect(new SeedValidator().validate(template).errors).toEqual([]);
  });

  it('refuses parents named by id that are none, too many, not record ids, or one record twice', () => {
    const errorsOf = (ids: string[]) =>
      new SeedValidator()
        .validate(
          accountsAndContacts([{ ...contactsPerAccount, parents: { kind: 'records', ids } }]),
        )
        .errors.filter((e) => e.field.endsWith('.parents.ids'))
        .map((e) => e.message);
    const many = Array.from({ length: 2001 }, (_, n) => `001${String(n).padStart(12, '0')}AAA`);

    expect(errorsOf([])).toEqual([
      'The relation on Contact.AccountId names between 1 and 2000 Account records by id, not 0',
    ]);
    expect(errorsOf(many)[0]).toContain('not 2001');
    expect(errorsOf(['001000000000001AAA', 'Acme'])[0]).toContain(
      'names 1 parent(s) by something that is not a record id, 15 or 18 letters and digits: Acme',
    );
    expect(errorsOf(['001000000000001AAA', '001000000000001'])).toEqual([
      'The relation on Contact.AccountId names the same Account record more than once: each parent is given once',
    ]);
  });

  it('lets the relation answer for the rule on the lookup it fills', () => {
    // The wizard describes AccountId as a reference rule to Account. With the
    // parents read from the org, Account need not be in the template at all.
    const template = accountsAndContacts([
      { ...contactsPerAccount, parents: { kind: 'existing', limit: 10 } },
    ]);
    template.objects = template.objects.filter((o) => o.objectApiName === 'Contact');
    template.objects[0].fieldRules.push({
      fieldApiName: 'AccountId',
      ruleType: 'reference',
      config: { referenceObject: 'Account' },
    });

    expect(new SeedValidator().validate(template).errors).toEqual([]);
  });

  it('counts the lookup a relation fills as a field to fill', () => {
    const template = accountsAndContacts([contactsPerAccount]);
    template.objects[1].fieldRules = [];

    expect(new SeedValidator().validate(template).errors).toEqual([]);
  });

  it('sees a cycle made of relations', () => {
    const template = accountsAndContacts([
      contactsPerAccount,
      {
        childObject: 'Account',
        lookupField: 'Primary_Contact__c',
        parentObject: 'Contact',
        parents: { kind: 'generated' },
        distribution: { mode: 'perParent', count: 1 },
      },
    ]);

    const result = new SeedValidator().validate(template);
    expect(result.errors.map((e) => e.message)).toContainEqual(
      expect.stringContaining(
        'Account.Primary_Contact__c waits for the Contact records, and Contact.AccountId waits ' +
          'for the Account records',
      ),
    );
  });
});

describe('SeedValidator — an object that waits for itself', () => {
  const pointsAt = (fieldApiName: string, referenceObject: string): FieldRule => ({
    fieldApiName,
    ruleType: 'reference',
    config: { referenceObject },
  });
  const object = (objectApiName: string, ...rules: FieldRule[]) => ({
    ...createValidTemplate().objects[0],
    objectApiName,
    fieldRules: [
      { fieldApiName: 'Name', ruleType: 'static' as const, config: { staticValue: 'One' } },
      ...rules,
    ],
  });
  const refusals = (...objects: SeedTemplate['objects']): string[] =>
    new SeedValidator().validate(createValidTemplate({ objects })).errors.map(refusalText);

  it('says of accounts then their sub-accounts that both are written together, and how to write them', () => {
    expect(refusals(object('Account'), object('Account', pointsAt('ParentId', 'Account')))).toEqual(
      [
        'Account (entry 2).ParentId: Circular dependency detected: Account.ParentId points at ' +
          'Account records, and a run writes all the records of an object together, whichever ' +
          'entry they are of. Write the parents in one run, then these in another, with a ' +
          'relation on Account.ParentId to Account records already in the org. No record was ' +
          'written.',
      ],
    );
  });

  it('says it of an object given once without a word of entries', () => {
    const [refusal] = refusals(object('Account', pointsAt('ParentId', 'Account')));

    expect(refusal).toContain('Circular dependency detected: Account.ParentId points at Account');
    expect(refusal).not.toMatch(/entry|entries/);
  });

  it('names the entry to write in another run when what it waits for waits for another entry', () => {
    expect(
      refusals(
        object('Account', pointsAt('Main__c', 'Contact')),
        object('Account'),
        object('Contact', pointsAt('AccountId', 'Account')),
      ),
    ).toEqual([
      'Account (entry 1).Main__c: Circular dependency detected: Account.Main__c waits for the ' +
        'Contact records, and Contact.AccountId waits for the Account records. A run writes all ' +
        'the records of an object together, whichever entry they are of: write entry 1 of ' +
        'Account in another run, with a relation on Account.Main__c to Contact records already ' +
        'in the org. No record was written.',
    ]);
  });

  it('names every lookup of a longer chain, and has one taken out when no entry stands apart', () => {
    expect(
      refusals(
        object('A', pointsAt('BId', 'B')),
        object('B', pointsAt('CId', 'C')),
        object('C', pointsAt('AId', 'A')),
      ),
    ).toEqual([
      'Circular dependency detected: A.BId waits for the B records, B.CId waits for the C ' +
        'records, and C.AId waits for the A records. None can be written first: take one of ' +
        'these lookups out of the template. No record was written.',
    ]);
  });
});

describe('SeedValidator — rows and relations by key', () => {
  type Rows = NonNullable<SeedTemplate['objects'][number]['rows']>;

  const rowsObject = (objectApiName: string, rows: Rows, insertOrder = 0) => ({
    objectApiName,
    recordCount: rows.length,
    fieldRules: [],
    excludedFields: [],
    insertOrder,
    batchSize: 200,
    rows,
  });

  const keyed: SeedRelation = {
    childObject: 'Contact',
    lookupField: 'AccountId',
    parentObject: 'Account',
    parents: { kind: 'generated' },
    distribution: { mode: 'byKey' },
  };

  /** Two accounts, and a contact under each, placed by key. */
  function keyedTemplate(contacts?: Rows): SeedTemplate {
    return createValidTemplate({
      objects: [
        rowsObject('Account', [
          { key: 'a1', values: { Name: 'Acme' } },
          { key: 'a2', values: { Name: 'Globex' } },
        ]),
        rowsObject(
          'Contact',
          contacts ?? [
            { key: 'c1', parentKey: 'a1', values: { LastName: 'One' } },
            { key: 'c2', parentKey: 'a2', values: { LastName: 'Two' } },
          ],
          1,
        ),
      ],
      relations: [keyed],
    });
  }

  const messages = (template: SeedTemplate) =>
    new SeedValidator().validate(template).errors.map((e) => e.message);

  it('accepts rows placed under the rows of their parent by key, with no field rule', () => {
    expect(new SeedValidator().validate(keyedTemplate()).errors).toEqual([]);
  });

  it('refuses an object whose count is not its rows’', () => {
    const template = keyedTemplate();
    template.objects[0].recordCount = 3;
    expect(messages(template)).toContain(
      'Account gives 2 row(s) and asks for 3 record(s): an object with rows writes one record per row',
    );
  });

  it('refuses a key given to two rows of one object', () => {
    const template = keyedTemplate([
      { key: 'c1', parentKey: 'a1', values: { LastName: 'One' } },
      { key: 'c1', parentKey: 'a2', values: { LastName: 'Two' } },
    ]);
    const result = new SeedValidator().validate(template);
    expect(result.errors).toContainEqual({
      field: 'objects[Contact].rows[1].key',
      message: 'The key "c1" names more than one row: each row is named once',
    });
  });

  it('refuses a row placed under a parent row no row is, and names it', () => {
    const template = keyedTemplate([{ key: 'c1', parentKey: 'a9', values: { LastName: 'One' } }]);
    const result = new SeedValidator().validate(template);
    expect(result.errors).toContainEqual({
      field: 'objects[Contact].rows[0].parentKey',
      message: 'Contact row "c1" is placed under Account "a9", which no Account row is',
    });
  });

  it('refuses a row of a relation by key that names no parent row', () => {
    const template = keyedTemplate([{ key: 'c1', values: { LastName: 'One' } }]);
    expect(messages(template)).toContain(
      'Contact row "c1" names no Account row: a relation by key places every row under the one it names',
    );
  });

  it('refuses a parent key no relation places by', () => {
    const template = keyedTemplate();
    template.relations = [];
    expect(messages(template)).toContain(
      'Contact row "c1" names a parent row, and no relation places Contact by key',
    );
  });

  it('refuses a relation by key over parents the org already holds, which have no keys', () => {
    const template = keyedTemplate();
    template.relations = [{ ...keyed, parents: { kind: 'existing', limit: 10 } }];
    expect(messages(template)).toContain(
      'The relation on Contact places by key, which only the Account rows this run writes have',
    );
  });

  it('refuses a relation by key whose parent or child has no rows', () => {
    const template = keyedTemplate();
    template.objects[0] = {
      ...template.objects[0],
      rows: undefined,
      fieldRules: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'Acme' } }],
    };
    expect(messages(template)).toContain(
      'The relation on Contact places by key, and Account has no rows to name',
    );
  });

  it('refuses a value no field takes, before anything is written', () => {
    const template = keyedTemplate([
      {
        key: 'c1',
        parentKey: 'a1',
        values: { LastName: 'One', Tags: ['a', 'b'] } as unknown as Rows[number]['values'],
      },
    ]);
    expect(new SeedValidator().validate(template).errors).toContainEqual({
      field: 'objects[Contact].rows[0].values[Tags]',
      message:
        'Tags is given a value no field takes: a text of at most 131072 characters, a number, true or false, or null',
    });
  });

  it('refuses rows that give no field a value, as it refuses an object with no rule', () => {
    const template = createValidTemplate({
      objects: [rowsObject('Account', [{ key: 'a1', values: {} }])],
    });
    expect(messages(template)).toContain(
      'Account asks for 1 record(s) and names no field to fill: add at least one field rule',
    );
  });
});

describe('what a refused rule is said of', () => {
  it('names the object and the field, never where the rule stands in the template', () => {
    const rules = [
      { ruleType: 'faker', config: { fakerMethod: 'nope.nope' } },
      { ruleType: 'ai_generate', fieldType: 'double', config: {} },
      { ruleType: 'regex', config: {} },
      { ruleType: 'regex', config: { regexPattern: '[A-Z]{3}' } },
      { ruleType: 'formula', config: {} },
      { ruleType: 'formula', config: { formula: 'TODAY()' } },
      { ruleType: 'from_csv', config: {} },
      { ruleType: 'reference', config: {} },
      { ruleType: 'picklist_random', config: {} },
    ].map((rule) => ({ fieldApiName: 'Data__c', ...rule }));

    for (const rule of rules) {
      const { errors } = new SeedValidator().validate({
        ...createValidTemplate(),
        objects: [
          {
            objectApiName: 'Account',
            recordCount: 1,
            fieldRules: [rule],
            excludedFields: [],
            insertOrder: 0,
            batchSize: 200,
          },
        ],
      } as never);
      expect(errors.map(refusalText)).toEqual([expect.stringContaining('Account.Data__c')]);
      expect(errors.map(refusalText)[0]).not.toMatch(/objects\[|fieldRules/);
    }
  });
});

describe('refusalText', () => {
  it('puts the object and the field before a message that names neither', () => {
    expect(
      refusalText({
        field: 'objects[Account].recordCount',
        message: 'Record count must be positive',
      }),
    ).toBe('Account: Record count must be positive');
    expect(
      refusalText({
        field: 'objects[Case].fieldRules[Reason].config.picklistValues',
        message: 'Picklist rule requires at least one value',
      }),
    ).toBe('Case.Reason: Picklist rule requires at least one value');
    expect(
      refusalText({ field: 'objects[Case].rows[2].key', message: 'A row is named by a key' }),
    ).toBe('Case.rows[2]: A row is named by a key');
  });

  it('says which entry of an object given more than once a refusal is of', () => {
    const [account] = createValidTemplate().objects;
    const { errors } = new SeedValidator().validate(
      createValidTemplate({ objects: [account, { ...account, recordCount: 0 }] }),
    );
    expect(errors).toEqual([
      { field: 'objects[Account].recordCount', message: 'Record count must be positive', entry: 2 },
    ]);
    expect(errors.map(refusalText)).toEqual(['Account (entry 2): Record count must be positive']);
  });

  it('leaves a message that says where, or is about no object, as it is', () => {
    for (const [field, message] of [
      ['name', 'Template name is required'],
      ['objects[]', 'Object API name is required'],
      ['objects[Account].fieldRules', 'Account asks for 5 record(s) and names no field to fill'],
      ['objects[Account].fieldRules[Fax].ruleType', 'The rule of Account.Fax is …'],
      ['objects[Case].rows[9].parentKey', 'Case row "stray" is placed under Contact "c9", which …'],
      ['relations[Contact.AccountId]', 'Contact has more than one relation'],
    ]) {
      expect(refusalText({ field, message })).toBe(message);
    }
  });
});
