import { describe, expect, it, vi } from 'vitest';
import {
  AutopilotPicklists,
  targetFieldInfosOf,
  type DescribedTargetField,
} from './autopilotPicklists.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const level = (more: Partial<DescribedTargetField> = {}): DescribedTargetField => ({
  name: 'Level__c',
  type: 'picklist',
  createable: true,
  nillable: true,
  restrictedPicklist: true,
  picklistValues: [
    { value: 'High', active: true },
    { value: 'Old', active: false },
  ],
  ...more,
});

const over = (...fields: DescribedTargetField[]) =>
  new AutopilotPicklists({ describeFields: async () => targetFieldInfosOf(fields) });

const PLAIN = { recordTypeIdOf: () => undefined, recordTypeMappings: undefined };

const refusal = (field: string) => ({
  success: false,
  errorDetails: [
    {
      statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
      message: 'bad value for restricted picklist field',
      fields: [field],
    },
  ],
});

describe('targetFieldInfosOf', () => {
  it('keeps of a describe the active values, and an empty list of a picklist alone', () => {
    const [picklist, empty, text] = targetFieldInfosOf([
      level({ controllerName: 'Kind__c', nillable: false }),
      level({ name: 'Sender__c', picklistValues: [] }),
      { name: 'Name', type: 'string', length: 80, createable: true, picklistValues: [] },
    ]);

    expect(picklist).toMatchObject({
      picklistValues: ['High'],
      restrictedPicklist: true,
      controllerName: 'Kind__c',
      nillable: false,
    });
    expect(empty.picklistValues).toEqual([]);
    expect(text).toMatchObject({ length: 80, nillable: true });
    expect(text).not.toHaveProperty('picklistValues');
  });
});

describe('AutopilotPicklists', () => {
  it('leaves out a value inactive in the target, and counts it once the record is in', async () => {
    const picklists = over(level());
    const records = [{ Level__c: 'Old' }, { Level__c: 'High' }, { Level__c: 'Old' }];

    await picklists.settle('Case', records, PLAIN);
    picklists.wrote('Case', records[0]);
    picklists.wrote('Case', records[1]);

    expect(records).toEqual([{}, { Level__c: 'High' }, {}]);
    expect(picklists.outcomeOf('Case')).toEqual({
      picklistValuesChanged: [
        {
          objectApiName: 'Case',
          field: 'Level__c',
          reason: 'not-in-target',
          values: ['Old'],
          rows: 1,
        },
      ],
    });
    expect(picklists.outcomeOf('Account')).toEqual({});
  });

  it('keeps any value of a list that is not restricted, and the currency of a record', async () => {
    const picklists = over(
      level({ restrictedPicklist: false }),
      level({ name: 'CurrencyIsoCode', picklistValues: [{ value: 'EUR', active: true }] }),
    );
    const records = [{ Level__c: 'New', CurrencyIsoCode: 'GBP' }];

    await picklists.settle('Case', records, PLAIN);

    expect(records).toEqual([{ Level__c: 'New', CurrencyIsoCode: 'GBP' }]);
  });

  it('checks nothing against a target that would not describe the object', async () => {
    const picklists = new AutopilotPicklists({
      describeFields: async () => {
        throw new Error('INSUFFICIENT_ACCESS');
      },
    });
    const records = [{ Level__c: 'Old' }];

    await picklists.settle('Case', records, PLAIN);

    expect(records).toEqual([{ Level__c: 'Old' }]);
  });

  it('leaves out of a record what a list refused though the describe holds it, and counts it once written', async () => {
    const picklists = over(level(), level({ name: 'Kind__c' }));
    const record = { Level__c: 'High', Kind__c: 'High' };
    const named = (field: string) => [
      { field, refusedBy: 'restricted-picklist' as const, reason: 'bad value' },
    ];

    await picklists.leaveOutRefused('Case', record, named('Level__c'));
    await picklists.leaveOutRefused('Case', record, named('Kind__c'));
    expect(record).toEqual({});
    expect(picklists.list()).toEqual([]);

    picklists.wrote('Case', record);
    expect(picklists.list()).toMatchObject([
      { objectApiName: 'Case', field: 'Level__c' },
      { objectApiName: 'Case', field: 'Kind__c' },
    ]);
  });

  it('leaves the answers of the records it changed nothing of as they came', async () => {
    const picklists = over(level());
    const answers = [refusal('Level__c'), { success: true }];

    expect(
      await picklists.saidOfTheRefused('Case', [{ Level__c: 'High' }, { Name: 'x' }], answers),
    ).toEqual(answers);
  });
});

describe('AutopilotPicklists — a field the target requires, of a record of a type', () => {
  const RETAIL = { source: '012000000000001AAA', target: '012000000000011AAA' };
  const ENERGY = '012000000000012AAA';
  const active = (...values: string[]) => values.map((value) => ({ value, active: true }));
  const required = level({
    nillable: false,
    picklistValues: active('Low', 'Mid', 'High'),
  });
  const typed: DescribedTargetField = { name: 'RecordTypeId', type: 'reference', createable: true };
  const type = (recordTypeId: string, developerName: string, isDefault = false) => ({
    recordTypeId,
    developerName,
    name: developerName,
    available: true,
    active: true,
    master: false,
    defaultRecordTypeMapping: isDefault,
  });
  /** A target whose types take of the level what `takes` says, by id; energy is the user's default. */
  const inA = (takes: Record<string, string[]>, ...fields: DescribedTargetField[]) => {
    const asked: string[] = [];
    const picklists = new AutopilotPicklists({
      describeFields: async () => targetFieldInfosOf(fields),
      describeRecordTypes: async () => [
        type(RETAIL.target, 'Retail'),
        type(ENERGY, 'Energy', true),
      ],
      recordTypePicklists: async (_object, id) => {
        asked.push(id);
        if (!takes[id]) throw new Error('FUNCTIONALITY_NOT_ENABLED');
        return new Map([['Level__c', { values: takes[id], defaultValue: null }]]);
      },
    });
    return { picklists, asked };
  };
  const mapped = {
    recordTypeIdOf: () => RETAIL.source,
    recordTypeMappings: [
      { sourceId: RETAIL.source, targetId: RETAIL.target, developerName: 'Retail' } as never,
    ],
  };
  const LEVEL = { field: 'Level__c', refusedBy: 'restricted-picklist', reason: '' } as const;
  const saidOf = (picklists: AutopilotPicklists, record: Record<string, unknown>) => {
    picklists.wrote('Case', record);
    return picklists.list();
  };

  it('gives a record that names no type the first the type it is given takes, not the first of the list', async () => {
    const { picklists, asked } = inA({ [ENERGY]: ['High', 'Mid'] }, required, typed);
    const records = [{ Level__c: 'Urgent' }, { Level__c: 'Mid' }];

    await picklists.settle('Case', records, PLAIN);

    expect(records).toEqual([{ Level__c: 'High' }, { Level__c: 'Mid' }]);
    expect(asked).toEqual([ENERGY]);
    expect(picklists.requests).toBe(1);
    expect(saidOf(picklists, records[0])).toMatchObject([
      { values: ['Urgent'], recordType: 'Energy', replacedBy: 'High', replacement: 'first' },
    ]);
  });

  it('gives the first of the list where the target does not say what the type takes', async () => {
    const { picklists } = inA({}, required, typed);
    const records = [{ Level__c: 'Urgent' }];

    await picklists.settle('Case', records, PLAIN);

    expect(records).toEqual([{ Level__c: 'Low' }]);
    expect(saidOf(picklists, records[0])[0]).not.toHaveProperty('recordType');
  });

  it('sends a record its type refused again with the first it takes, asked once, and says the value read', async () => {
    const { picklists, asked } = inA({ [RETAIL.target]: ['Mid', 'High'] }, required, typed);
    // The value the mapping's read let through, and the target refuses all the same.
    const records = [{ Level__c: 'Mid', RecordTypeId: RETAIL.target }];
    await picklists.settle('Case', records, mapped);

    expect(await picklists.leaveOutRefused('Case', records[0], [LEVEL])).toBe(true);
    expect(records).toEqual([{ Level__c: 'High', RecordTypeId: RETAIL.target }]);
    expect(asked).toEqual([RETAIL.target]);
    expect(saidOf(picklists, records[0])).toMatchObject([
      {
        reason: 'record-type',
        values: ['Mid'],
        recordType: 'Retail',
        replacedBy: 'High',
        replacement: 'first',
      },
    ]);
    expect(saidOf(picklists, records[0])[0]).not.toHaveProperty('firstOf');
  });

  it('says the first of the list given in place of a value refused for the type of a record, which the target did not say the values of', async () => {
    const { picklists } = inA({}, required, typed);
    const records = [{ Level__c: 'Mid', RecordTypeId: RETAIL.target }];
    await picklists.settle('Case', records, mapped);

    expect(await picklists.leaveOutRefused('Case', records[0], [LEVEL])).toBe(true);
    expect(saidOf(picklists, records[0])).toEqual([
      {
        objectApiName: 'Case',
        field: 'Level__c',
        reason: 'record-type',
        values: ['Mid'],
        rows: 1,
        recordType: 'Retail',
        replacedBy: 'Low',
        replacement: 'first',
        firstOf: 'list',
      },
    ]);
  });

  it('gives one value once: refused with that too, a record keeps its refusal and says both', async () => {
    const { picklists } = inA({}, required);
    const records = [{ Level__c: 'Urgent' }];
    await picklists.settle('Case', records, PLAIN);

    expect(await picklists.leaveOutRefused('Case', records[0], [LEVEL])).toBe(true);
    expect(records).toEqual([{ Level__c: 'Mid' }]);
    expect(await picklists.leaveOutRefused('Case', records[0], [LEVEL])).toBe(false);
    expect(records).toEqual([{ Level__c: 'Mid' }]);
    const [answer] = await picklists.saidOfTheRefused('Case', records, [refusal('Level__c')]);
    expect(answer.errorDetails?.[0].message).toMatch(
      /the run replaced in the source's record what the target does not take: Level__c: "Urgent" not a value of the field in the target, replaced by "Mid"/,
    );
  });
});
