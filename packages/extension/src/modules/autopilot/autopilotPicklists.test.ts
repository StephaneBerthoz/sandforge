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

  it('sends a refused record again without each field named, one refusal after the other', async () => {
    const picklists = over(level(), level({ name: 'Kind__c' }), level({ name: 'Must__c' }));
    const records = [{ Level__c: 'High', Kind__c: 'High', Must__c: 'High' }];
    const sent: unknown[] = [];

    const [answer] = await picklists.sendWithoutRefused(
      'Case',
      records,
      [refusal('Level__c')],
      async ([record]) => {
        sent.push({ ...record });
        return ['Kind__c' in record ? refusal('Kind__c') : { success: true }];
      },
    );

    expect(answer.success).toBe(true);
    expect(sent).toEqual([{ Kind__c: 'High', Must__c: 'High' }, { Must__c: 'High' }]);
  });

  it('sends nothing again of a record refused on a required field, or for another reason, and none a stop kept', async () => {
    const picklists = over(level({ nillable: false }), level({ name: 'Kind__c' }));
    const other = {
      success: false,
      errorDetails: [{ statusCode: 'STRING_TOO_LONG', message: 'too long', fields: ['Name'] }],
    };
    const send = vi.fn(async () => [undefined]);

    const answers = await picklists.sendWithoutRefused(
      'Case',
      [{ Level__c: 'High' }, { Name: 'x' }, { Kind__c: 'High' }],
      [refusal('Level__c'), other, refusal('Kind__c')],
      send,
    );

    expect(send).toHaveBeenCalledOnce();
    expect(answers).toEqual([refusal('Level__c'), other, refusal('Kind__c')]);
  });
});
