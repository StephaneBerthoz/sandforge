import { describe, expect, it, vi } from 'vitest';
import { SchemaAligner, type SchemaAlignObjectInput } from './SchemaAligner.js';
import type { PicklistRule, TargetFieldDescribe, TargetObjectDescribe } from './loadTypes.js';
import type { FrozenRecord } from './types.js';

function field(overrides: Partial<TargetFieldDescribe>): TargetFieldDescribe {
  return {
    name: 'Field__c',
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    ...overrides,
  };
}

function makeDescribe(fields: TargetFieldDescribe[]): TargetObjectDescribe {
  return { name: 'Contact', fields };
}

function makeInput(overrides?: Partial<SchemaAlignObjectInput>): SchemaAlignObjectInput {
  return {
    orgId: '00D-target',
    objectApiName: 'Contact',
    records: [],
    describe: makeDescribe([]),
    resolvedRecordTypes: new Map(),
    ruleFor: () => ({ action: 'clear' }),
    ...overrides,
  };
}

describe('SchemaAligner — field alignment', () => {
  it('removes fields absent from the target describe and lists them', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { LastName: 'Doe', GhostField__c: 'x' } },
      { referenceId: 'Contact-000002', fields: { LastName: 'Roe', GhostField__c: 'y' } },
    ];
    const result = await aligner.alignObject(
      makeInput({ records, describe: makeDescribe([field({ name: 'LastName' })]) }),
    );

    expect(result.alignedRecords).toEqual([{ LastName: 'Doe' }, { LastName: 'Roe' }]);
    expect(result.removals).toEqual([
      {
        objectApiName: 'Contact',
        field: 'GhostField__c',
        reason: 'not-in-target',
        affectedRecords: 2,
      },
    ]);
  });

  it('lists no field lost for the flag that tells an event from its copies', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const result = await aligner.alignObject({
      ...makeInput({
        records: [{ referenceId: 'Event-000001', fields: { Subject: 'Visit', IsChild: false } }],
        describe: makeDescribe([
          field({ name: 'Subject' }),
          field({ name: 'IsChild', type: 'boolean', createable: false }),
        ]),
      }),
      objectApiName: 'Event',
    });

    expect(result.alignedRecords).toEqual([{ Subject: 'Visit' }]);
    expect(result.removals).toEqual([]);
  });

  it('removes non-createable fields and lists them', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { LastName: 'Doe', Formula__c: 'fx' } },
    ];
    const result = await aligner.alignObject(
      makeInput({
        records,
        describe: makeDescribe([
          field({ name: 'LastName' }),
          field({ name: 'Formula__c', createable: false }),
        ]),
      }),
    );

    expect(result.alignedRecords).toEqual([{ LastName: 'Doe' }]);
    expect(result.removals[0]).toMatchObject({ field: 'Formula__c', reason: 'not-createable' });
  });

  it('leaves the copy of an email’s sender to the target, no value of it said lost, and keeps the field of that name of another object', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const sender = field({
      name: 'ValidatedFromAddress',
      type: 'picklist',
      restrictedPicklist: true,
      picklistValues: [{ value: 'help@example.com', active: true }],
    });
    // One in the target's list, one that is not: neither goes, neither is said.
    const records: FrozenRecord[] = ['help@example.com', 'kim@example.org'].map((address, i) => ({
      referenceId: `EmailMessage-00000${i + 1}`,
      fields: { FromAddress: `made-up-${i + 1}@example.invalid`, ValidatedFromAddress: address },
    }));
    const describe = makeDescribe([field({ name: 'FromAddress', type: 'email' }), sender]);

    const result = await aligner.alignObject(
      makeInput({ objectApiName: 'EmailMessage', records, describe }),
    );

    expect(result.alignedRecords).toEqual([
      { FromAddress: 'made-up-1@example.invalid' },
      { FromAddress: 'made-up-2@example.invalid' },
    ]);
    expect(result.removals).toEqual([]);
    expect(result.adjustments).toEqual([]);

    const other = await aligner.alignObject(
      makeInput({ objectApiName: 'Letter__c', records: records.slice(0, 1), describe }),
    );
    expect(other.alignedRecords[0]).toHaveProperty('ValidatedFromAddress', 'help@example.com');
  });

  it('leaves out, when told, the fields the target encrypts, listing those that held a value as maybe masks; written as held otherwise', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    // As a user without View Encrypted Data read them, and an extraction
    // before SandForge left them out kept them.
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { LastName: 'Doe', SSN__c: '***-**-1234' } },
      { referenceId: 'Contact-000002', fields: { LastName: 'Roe', SSN__c: '****5678' } },
      { referenceId: 'Contact-000003', fields: { LastName: 'Poe', SSN__c: null } },
    ];
    const describe = makeDescribe([
      field({ name: 'LastName' }),
      field({ name: 'SSN__c', type: 'encryptedstring' }),
    ]);

    const leftOut = await aligner.alignObject(
      makeInput({ records, describe, leaveOutEncrypted: true }),
    );
    const written = await aligner.alignObject(makeInput({ records, describe }));

    expect(leftOut.alignedRecords).toEqual([
      { LastName: 'Doe' },
      { LastName: 'Roe' },
      { LastName: 'Poe' },
    ]);
    expect(leftOut.removals).toEqual([
      { objectApiName: 'Contact', field: 'SSN__c', reason: 'may-hold-masks', affectedRecords: 2 },
    ]);
    expect(written.alignedRecords.map((r) => r.SSN__c)).toEqual(['***-**-1234', '****5678', null]);
    expect(written.removals).toEqual([]);
  });
});

describe('SchemaAligner — restricted picklists', () => {
  const statusField = field({
    name: 'Status__c',
    type: 'picklist',
    restrictedPicklist: true,
    picklistValues: [
      { value: 'Active', active: true },
      { value: 'Retired', active: false },
    ],
  });

  it('clears a value of a restricted list that is empty in the target', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const channel = field({
      name: 'Channel__c',
      type: 'picklist',
      restrictedPicklist: true,
      picklistValues: [],
    });

    const result = await aligner.alignObject(
      makeInput({
        objectApiName: 'Case',
        records: [
          {
            referenceId: 'Case-000001',
            fields: { Subject: 'Re', Channel__c: 'Web' },
          },
        ],
        describe: makeDescribe([field({ name: 'Subject' }), channel]),
      }),
    );

    expect(result.alignedRecords[0]['Subject']).toBe('Re');
    expect(result.alignedRecords[0]['Channel__c'] ?? '').toBe('');
    expect(result.adjustments).toMatchObject([
      { objectApiName: 'Case', field: 'Channel__c', scope: 'global' },
    ]);
  });

  it('clears a globally inactive value per the declared rule and lists it', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { Status__c: 'Retired' } },
    ];
    const result = await aligner.alignObject(
      makeInput({ records, describe: makeDescribe([statusField]) }),
    );

    expect(result.alignedRecords).toEqual([{ Status__c: '' }]);
    expect(result.adjustments).toEqual([
      {
        objectApiName: 'Contact',
        field: 'Status__c',
        referenceId: 'Contact-000001',
        value: 'Retired',
        rule: { action: 'clear' },
        scope: 'global',
      },
    ]);
  });

  it('applies a declared replacement rule', async () => {
    const replace: PicklistRule = { action: 'replace', value: 'Active' };
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { Status__c: 'Retired' } },
    ];
    const result = await aligner.alignObject(
      makeInput({ records, describe: makeDescribe([statusField]), ruleFor: () => replace }),
    );

    expect(result.alignedRecords).toEqual([{ Status__c: 'Active' }]);
    expect(result.adjustments[0].rule).toEqual(replace);
  });

  it('removes only the inactive components of a multipicklist', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const multi = field({
      name: 'Tags__c',
      type: 'multipicklist',
      restrictedPicklist: true,
      picklistValues: [
        { value: 'A', active: true },
        { value: 'B', active: false },
        { value: 'C', active: true },
      ],
    });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { Tags__c: 'A;B;C' } },
    ];
    const result = await aligner.alignObject(
      makeInput({ records, describe: makeDescribe([multi]) }),
    );

    expect(result.alignedRecords).toEqual([{ Tags__c: 'A;C' }]);
    expect(result.adjustments[0]).toMatchObject({ scope: 'global', value: 'A;B;C' });
  });

  describe('of a field the target requires', () => {
    // Emptied, the record was refused whole, with what hangs from it: no
    // default fills a field some records of the dataset hold.
    const required = { ...statusField, nillable: false };
    const spare = { value: 'Dormant', active: true };
    const records: FrozenRecord[] = ['Retired', 'Active', 'Unheard of'].map((Status__c, i) => ({
      referenceId: `Contact-00000${i + 1}`,
      fields: { Status__c },
    }));
    const align = (over: Partial<SchemaAlignObjectInput>, picklistValues = vi.fn()) =>
      new SchemaAligner({ query: vi.fn(), describe: vi.fn(), picklistValues }).alignObject(
        makeInput({ records, describe: makeDescribe([required]), ...over }),
      );
    const written = ({ alignedRecords }: { alignedRecords: Array<Record<string, unknown>> }) =>
      alignedRecords.map((record) => record.Status__c);

    it('writes the first active value of its list in place of one it does not take, and lists what it wrote', async () => {
      const result = await align({});

      expect(written(result)).toEqual(['Active', 'Active', 'Active']);
      expect(result.adjustments.map((a) => [a.referenceId, a.value, a.rule])).toEqual([
        ['Contact-000001', 'Retired', { action: 'replace', value: 'Active' }],
        ['Contact-000003', 'Unheard of', { action: 'replace', value: 'Active' }],
      ]);
      expect(result.missingRequired).toEqual([]);
    });

    it('writes the default declared for it, when its list holds it, and the first of the list otherwise', async () => {
      const describe = makeDescribe([
        { ...required, picklistValues: [...(required.picklistValues ?? []), spare] },
      ]);

      expect(written(await align({ describe, defaultFor: () => 'Dormant' }))).toEqual([
        'Dormant',
        'Active',
        'Dormant',
      ]);
      expect(written(await align({ describe, defaultFor: () => 'Retired' }))).toEqual([
        'Active',
        'Active',
        'Active',
      ]);
    });

    it('writes the first value its record type takes', async () => {
      const result = await align(
        {
          describe: makeDescribe([
            { ...required, picklistValues: [...(required.picklistValues ?? []), spare] },
          ]),
          resolvedRecordTypes: new Map(records.map((r) => [r.referenceId, '012RT1'])),
        },
        vi.fn().mockResolvedValue(['Dormant']),
      );

      expect(written(result)).toEqual(['Dormant', 'Dormant', 'Dormant']);
      expect(result.adjustments.map((a) => a.scope)).toEqual(['global', 'record-type', 'global']);
    });

    it('leaves it empty when the target gives the field a value itself, or its list holds none, and keeps the values left of a multi-select', async () => {
      const defaulted = await align({
        describe: makeDescribe([{ ...required, defaultedOnCreate: true }]),
      });
      const empty = await align({ describe: makeDescribe([{ ...required, picklistValues: [] }]) });
      const several = await align({
        describe: makeDescribe([{ ...required, type: 'multipicklist' }]),
        records: [
          { referenceId: 'Contact-000001', fields: { Status__c: 'Retired;Active' } },
          { referenceId: 'Contact-000002', fields: { Status__c: 'Retired' } },
        ],
      });

      expect(written(defaulted)).toEqual(['', 'Active', '']);
      expect(written(empty)).toEqual(['', '', '']);
      expect(written(several)).toEqual(['Active', 'Active']);
      expect(several.adjustments.map((a) => a.rule.action)).toEqual(['clear', 'replace']);
    });

    it('writes a value its list holds in another case as the list spells it, and lists none', async () => {
      const twoValues = {
        ...required,
        picklistValues: [...(required.picklistValues ?? []), spare],
      };
      const result = await align({
        records: [
          { referenceId: 'Contact-000001', fields: { Status__c: 'dormant' } },
          { referenceId: 'Contact-000002', fields: { Status__c: 'ACTIVE' } },
        ],
        describe: makeDescribe([twoValues]),
      });

      expect(written(result)).toEqual(['Dormant', 'Active']);
      expect(result.adjustments).toEqual([]);
    });

    describe('and that a record of the dataset leaves empty', () => {
      // The extraction empties a value its source no longer lists, on the
      // records that held it: one of them was refused, the others went in.
      const some: FrozenRecord[] = ['Active', '', undefined].map((Status__c, i) => ({
        referenceId: `Contact-00000${i + 1}`,
        fields: Status__c === undefined ? {} : { Status__c },
      }));
      const twoValues = {
        ...required,
        picklistValues: [...(required.picklistValues ?? []), spare],
      };

      it('writes the first value of its list, restricted or not, and lists each record so filled', async () => {
        for (const restrictedPicklist of [true, false]) {
          const result = await align({
            records: some,
            describe: makeDescribe([{ ...required, restrictedPicklist }]),
          });

          expect(written(result)).toEqual(['Active', 'Active', 'Active']);
          expect(result.adjustments).toEqual(
            ['Contact-000002', 'Contact-000003'].map((referenceId) => ({
              objectApiName: 'Contact',
              field: 'Status__c',
              referenceId,
              value: '',
              rule: { action: 'replace', value: 'Active' },
              scope: 'empty',
            })),
          );
          expect(result.missingRequired).toEqual([]);
        }
      });

      it('writes the first value its record type takes', async () => {
        const result = await align(
          {
            records: some.slice(1),
            describe: makeDescribe([twoValues]),
            resolvedRecordTypes: new Map([['Contact-000002', '012RT1']]),
          },
          vi.fn().mockResolvedValue(['Dormant']),
        );

        expect(written(result)).toEqual(['Dormant', 'Active']);
      });

      it('leaves it to the default declared, which the load gives each such record, when the target takes it', async () => {
        const listed = await align({
          records: some,
          describe: makeDescribe([twoValues]),
          defaultFor: () => 'DORMANT',
        });
        const free = await align({
          records: some,
          describe: makeDescribe([{ ...required, restrictedPicklist: false }]),
          defaultFor: () => 'Of our own',
        });

        for (const result of [listed, free]) {
          expect(written(result)[0]).toBe('Active');
          expect(result.adjustments).toEqual([]);
          expect(result.missingRequired).toMatchObject([{ field: 'Status__c' }]);
        }
      });

      it('writes the first of the list when the default declared is not on it, as nothing else would', async () => {
        const result = await align({ records: some, defaultFor: () => 'Unheard of' });

        expect(written(result)).toEqual(['Active', 'Active', 'Active']);
        expect(result.adjustments.map((a) => a.scope)).toEqual(['empty', 'empty']);
        expect(result.missingRequired).toEqual([]);
      });

      it('gives nothing to a record the load only links, nor to one the target gives a value itself', async () => {
        const linked = await align({ records: some, linked: new Set(['Contact-000002']) });
        const defaulted = await align({
          records: some,
          describe: makeDescribe([{ ...required, defaultedOnCreate: true }]),
        });

        expect(written(linked)).toEqual(['Active', '', 'Active']);
        expect(linked.missingRequired).toEqual([]);
        expect(written(defaulted)).toEqual(['Active', '', undefined]);
        expect(defaulted.adjustments).toEqual([]);
      });

      it('asks for the currency of a record rather than choose one: its amounts are in it', async () => {
        const result = await align({
          records: [{ referenceId: 'Contact-000001', fields: { CurrencyIsoCode: '' } }],
          describe: makeDescribe([
            {
              ...required,
              name: 'CurrencyIsoCode',
              picklistValues: [{ value: 'EUR', active: true }],
            },
          ]),
        });

        expect(result.alignedRecords).toEqual([{ CurrencyIsoCode: '' }]);
        expect(result.adjustments).toEqual([]);
        expect(result.missingRequired).toMatchObject([
          { field: 'CurrencyIsoCode', activeValues: ['EUR'] },
        ]);
      });
    });
  });

  it('detects a RecordType assignment gap via the UI API', async () => {
    // Value active GLOBALLY but not assigned to the record's RecordType —
    // invisible to describe, only the UI API sees it.
    const picklistValues = vi.fn().mockResolvedValue(['Other']);
    const aligner = new SchemaAligner({ query: vi.fn(), describe: vi.fn(), picklistValues });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { Status__c: 'Active', RecordTypeId: '012RT1' } },
    ];
    const result = await aligner.alignObject(
      makeInput({
        records,
        describe: makeDescribe([statusField, field({ name: 'RecordTypeId', type: 'reference' })]),
        resolvedRecordTypes: new Map([['Contact-000001', '012RT1']]),
      }),
    );

    expect(picklistValues).toHaveBeenCalledWith('00D-target', 'Contact', '012RT1', 'Status__c');
    expect(result.alignedRecords).toEqual([{ Status__c: '', RecordTypeId: '012RT1' }]);
    expect(result.adjustments).toEqual([
      {
        objectApiName: 'Contact',
        field: 'Status__c',
        referenceId: 'Contact-000001',
        value: 'Active',
        rule: { action: 'clear' },
        scope: 'record-type',
      },
    ]);
  });

  it('keeps the value when the UI API read fails, and lists a warning', async () => {
    const picklistValues = vi.fn().mockRejectedValue(new Error('UI API unavailable'));
    const aligner = new SchemaAligner({ query: vi.fn(), describe: vi.fn(), picklistValues });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { Status__c: 'Active' } },
    ];
    const result = await aligner.alignObject(
      makeInput({
        records,
        describe: makeDescribe([statusField]),
        resolvedRecordTypes: new Map([['Contact-000001', '012RT1']]),
      }),
    );

    expect(result.alignedRecords).toEqual([{ Status__c: 'Active' }]);
    expect(result.adjustments).toEqual([]);
    expect(result.uiApiWarnings).toHaveLength(1);
    expect(result.uiApiWarnings[0]).toContain('UI API picklist-values read failed');
  });
});

describe('SchemaAligner — required fields', () => {
  it('lists a required lookup absent from every record', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { LastName: 'Doe' } },
    ];
    const result = await aligner.alignObject(
      makeInput({
        records,
        describe: makeDescribe([
          field({ name: 'LastName' }),
          field({
            name: 'Mandatory_Lookup__c',
            type: 'reference',
            nillable: false,
            referenceTo: ['Account'],
          }),
          // Defaulted-on-create fields are NOT flagged (platform fills them).
          field({ name: 'OwnerId', type: 'reference', nillable: false, defaultedOnCreate: true }),
        ]),
      }),
    );

    expect(result.missingRequired).toEqual([
      {
        objectApiName: 'Contact',
        field: 'Mandatory_Lookup__c',
        isLookup: true,
        referenceTo: ['Account'],
      },
    ]);
  });

  it('flags nothing on an object with no record', async () => {
    // Every required field is "absent from every record" of an empty list.
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const result = await aligner.alignObject(
      makeInput({
        records: [],
        describe: makeDescribe([
          field({ name: 'Name', nillable: false }),
          field({
            name: 'Parent__c',
            type: 'reference',
            nillable: false,
            referenceTo: ['Account'],
          }),
        ]),
      }),
    );
    expect(result.missingRequired).toEqual([]);
  });

  it("says a default must give each record its own value of a unique field, or of the object's name", async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const records: FrozenRecord[] = [{ referenceId: 'Contact-000001', fields: { Other__c: 'x' } }];
    const result = await aligner.alignObject(
      makeInput({
        records,
        describe: makeDescribe([
          field({ name: 'Other__c' }),
          field({ name: 'Code__c', nillable: false, unique: true }),
          field({ name: 'Name', nillable: false, nameField: true }),
          field({ name: 'Rating__c', nillable: false }),
        ]),
      }),
    );

    expect(result.missingRequired.map(({ field: name, distinct }) => [name, distinct])).toEqual([
      ['Code__c', 'unique'],
      ['Name', 'name'],
      ['Rating__c', undefined],
    ]);
    expect(result.missingRequired[2]).not.toHaveProperty('distinct');
  });

  it('does not flag a required field carried by at least one record', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const records: FrozenRecord[] = [
      { referenceId: 'Contact-000001', fields: { LastName: 'Doe' } },
    ];
    const result = await aligner.alignObject(
      makeInput({
        records,
        describe: makeDescribe([field({ name: 'LastName', nillable: false })]),
      }),
    );
    expect(result.missingRequired).toEqual([]);
  });

  it('says it is missing as soon as one record lacks it, for a field a default is declared for, and never so of a lookup', async () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const result = await aligner.alignObject(
      makeInput({
        records: [
          { referenceId: 'Contact-000001', fields: { LastName: 'Doe', Owner__c: '001' } },
          { referenceId: 'Contact-000002', fields: { LastName: '', Owner__c: '' } },
        ],
        describe: makeDescribe([
          field({ name: 'LastName', nillable: false }),
          field({ name: 'Owner__c', type: 'reference', referenceTo: ['Account'], nillable: false }),
        ]),
        defaultFor: () => 'Declared',
      }),
    );
    expect(result.missingRequired.map((m) => m.field)).toEqual(['LastName']);
  });

  describe('of records the load only links', () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    const describe = makeDescribe([field({ name: 'Name', nillable: false })]);

    it('flags nothing when the load writes none of them', async () => {
      // A selling model found by its key is never sent: the name the rules
      // cleared on it is nothing an insert will miss.
      const result = await aligner.alignObject(
        makeInput({
          records: [{ referenceId: 'Model-000001', fields: { Name: '' } }],
          describe,
          linked: new Set(['Model-000001']),
        }),
      );

      expect(result.alignedRecords).toEqual([{ Name: '' }]);
      expect(result.missingRequired).toEqual([]);
    });

    it('does not count one of them as carrying the field for the records it writes', async () => {
      // The standard book keeps its name; the custom book the load writes has
      // none, and goes to the target without it unless one is declared.
      const result = await aligner.alignObject(
        makeInput({
          records: [
            { referenceId: 'Book-000001', fields: { Name: 'Standard' } },
            { referenceId: 'Book-000002', fields: { Name: '' } },
          ],
          describe,
          linked: new Set(['Book-000001']),
        }),
      );

      expect(result.missingRequired).toEqual([
        {
          objectApiName: 'Contact',
          field: 'Name',
          isLookup: false,
          referenceTo: [],
          fieldType: 'string',
        },
      ]);
    });
  });

  describe('the two prices of a line, nillable in the describe', () => {
    const aligner = new SchemaAligner({
      query: vi.fn(),
      describe: vi.fn(),
      picklistValues: vi.fn(),
    });
    /** The real describe: both prices createable, neither required. */
    const line: TargetObjectDescribe = {
      name: 'OpportunityLineItem',
      fields: [
        field({ name: 'UnitPrice', type: 'currency' }),
        field({ name: 'TotalPrice', type: 'currency' }),
      ],
    };
    const alignLine = (fields: Record<string, unknown>, describe = line) =>
      aligner.alignObject(
        makeInput({
          objectApiName: describe.name,
          describe,
          records: [{ referenceId: `${describe.name}-000001`, fields }],
        }),
      );

    it('asks a value for the unit price of a line the rules left with neither', async () => {
      const result = await alignLine({ UnitPrice: '', TotalPrice: '' });

      expect(result.missingRequired).toEqual([
        {
          objectApiName: 'OpportunityLineItem',
          field: 'UnitPrice',
          isLookup: false,
          referenceTo: [],
          fieldType: 'currency',
        },
      ]);
    });

    it('asks nothing of a line that keeps either', async () => {
      expect((await alignLine({ UnitPrice: 115, TotalPrice: '' })).missingRequired).toEqual([]);
      expect((await alignLine({ UnitPrice: '', TotalPrice: 230 })).missingRequired).toEqual([]);
    });

    it('holds a quote line to its unit price: the target takes no total from an insert', async () => {
      const quoteLine: TargetObjectDescribe = {
        name: 'QuoteLineItem',
        fields: [field({ name: 'UnitPrice' }), field({ name: 'TotalPrice', createable: false })],
      };

      const result = await alignLine({ UnitPrice: '', TotalPrice: 230 }, quoteLine);

      expect(result.missingRequired.map((missing) => missing.field)).toEqual(['UnitPrice']);
    });
  });
});
