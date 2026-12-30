import { describe, expect, it, vi } from 'vitest';
import type { SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import type { RecordTypePicklists } from '../../../core/metadata/recordTypePicklists.js';
import {
  RequiredLists,
  asLastLeft,
  givenIn,
  isGiven,
  wantedOfALeftOut,
  type LeftOut,
  type ListedField,
  type RefusedForAList,
} from './requiredLists.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const RETAIL = '012000000000101AAA';
const missing = (...fields: string[]): SaveErrorDetail => ({
  statusCode: 'REQUIRED_FIELD_MISSING',
  message: `Required fields are missing: [${fields.join(', ')}]`,
  fields,
});
const left = (field: string, more: Partial<LeftOut> = {}): LeftOut => ({
  field,
  refusedBy: 'restricted-picklist',
  reason: 'bad value for restricted picklist field',
  ...more,
});

describe('what a record refused for want of a value may go again with one in', () => {
  it('is each field it went without for a value its list refused, whatever the case the target names it in', () => {
    const both = [left('Kind__c'), left('Tier__c')];

    expect(wantedOfALeftOut([missing('kind__c', 'Tier__c')], both)).toEqual(both);
    expect(wantedOfALeftOut([missing('Kind__c'), missing('Tier__c')], both)).toEqual(both);
  });

  it.each<[string, SaveErrorDetail[] | undefined, LeftOut[]]>([
    [
      'it lacks a field it went with none of as read too',
      [missing('Kind__c', 'Name')],
      [left('Kind__c')],
    ],
    [
      'something else refused it too',
      [missing('Kind__c'), { statusCode: 'DUPLICATE_VALUE', message: 'Held', fields: ['Code__c'] }],
      [left('Kind__c')],
    ],
    [
      'a validation rule refused the value it went without',
      [missing('Kind__c')],
      [left('Kind__c', { refusedBy: 'validation-rule' })],
    ],
    [
      'it was given a value there already',
      [missing('Kind__c')],
      [left('Kind__c'), left('Kind__c', { replacedWith: 'Low' })],
    ],
    ['the target named no field', [missing()], [left('Kind__c')]],
    ['the target gave no detail', undefined, [left('Kind__c')]],
  ])('is nothing when %s', (_when, details, without) => {
    expect(wantedOfALeftOut(details, without)).toBeUndefined();
  });
});

describe('a field a record went without, then with a value given', () => {
  const both = [left('Kind__c'), left('Tier__c'), left('Kind__c', { replacedWith: 'Low' })];

  it('is said once, as the last refusal on it left it', () => {
    expect(asLastLeft(both)).toEqual([left('Kind__c', { replacedWith: 'Low' }), left('Tier__c')]);
    expect(givenIn(both)).toEqual({ Kind__c: 'Low' });
    expect(isGiven(both, 'kind__c')).toBe(true);
    expect(isGiven(both, 'Tier__c')).toBe(false);
  });
});

describe('the value a record goes in with in place of the one its list refused', () => {
  const KIND: ListedField = {
    name: 'Kind__c',
    picklistValues: [
      { value: 'Retired', active: false },
      { value: 'Low', active: true },
      { value: 'High', active: true },
    ],
  };
  const typed = (values: string[], allowed?: Record<string, string[]>): RecordTypePicklists =>
    new Map([
      [
        'Kind__c',
        {
          values,
          defaultValue: values.at(-1) ?? null,
          ...(allowed
            ? {
                allowedByControllingValue: new Map(
                  Object.entries(allowed).map(([value, kinds]) => [value, new Set(kinds)]),
                ),
              }
            : {}),
        },
      ],
    ]);
  const refused = (payload: Record<string, unknown>, more: Partial<RefusedForAList> = {}) => ({
    details: [missing('Kind__c')],
    payload,
    left: [left('Kind__c')],
    ...more,
  });
  /** What `refused` goes again with, its list having refused `own`, asked of a target that answers `takes`. */
  const decide = async (
    takes:
      | ((objectApiName: string, recordTypeId?: string) => Promise<RecordTypePicklists>)
      | undefined,
    row: RefusedForAList,
    { own = 'Unheard of', fields = [KIND] }: { own?: unknown; fields?: ListedField[] } = {},
  ) => {
    const lists = new RequiredLists(takes ? { recordTypePicklists: takes } : {});
    await lists.load('Visit__c', [row], fields);
    return lists.inTheirPlace('Visit__c', row, () => own)?.map(({ replacedWith }) => replacedWith);
  };

  it('is the first the record type of the record takes, not the first of the list', async () => {
    const takes = vi.fn(async (_object: string, type?: string) =>
      typed(type === RETAIL ? ['High', 'Low'] : ['Low']),
    );

    expect(await decide(takes, refused({ RecordTypeId: RETAIL }))).toEqual(['High']);
    expect(await decide(takes, refused({}))).toEqual(['Low']);
    expect(takes.mock.calls).toEqual([
      ['Visit__c', RETAIL],
      ['Visit__c', undefined],
    ]);
  });

  it('is never the value refused, nor one retired from the list', async () => {
    expect(await decide(async () => typed(['High', 'Low']), refused({}), { own: 'High' })).toEqual([
      'Low',
    ]);
    expect(await decide(async () => typed(['Retired', 'Low']), refused({}))).toEqual(['Low']);
    expect(await decide(async () => typed(['High']), refused({}), { own: 'High' })).toBeUndefined();
  });

  it('is the first of the field’s own list where the target does not say what the type takes', async () => {
    const unread = async (): Promise<RecordTypePicklists> => {
      throw new Error('No access');
    };

    expect(await decide(unread, refused({}))).toEqual(['Low']);
    expect(await decide(undefined, refused({}), { own: 'Low' })).toEqual(['High']);
    expect(await decide(undefined, refused({}), { fields: [] })).toBeUndefined();
  });

  it('is one the field that controls it allows, for the value the record holds there', async () => {
    const dependent = [{ ...KIND, controllerName: 'Family__c' }];
    const takes = async () => typed(['Low', 'High'], { Boat: ['High'], Car: [] });

    const ofA = (Family__c: string | undefined) =>
      decide(takes, refused({ Family__c }), { fields: dependent });
    expect(await ofA('Boat')).toEqual(['High']);
    expect(await ofA('Car')).toBeUndefined();
    expect(await ofA(undefined)).toBeUndefined();
  });

  it('is given in every field the record lacks, or in none', async () => {
    const row = refused(
      {},
      { details: [missing('Kind__c', 'Tier__c')], left: [left('Kind__c'), left('Tier__c')] },
    );

    expect(await decide(undefined, row)).toBeUndefined();
    const tier = { name: 'Tier__c', picklistValues: ['Gold'] };
    expect(await decide(undefined, row, { fields: [KIND, tier] })).toEqual(['Low', 'Gold']);
  });

  it('asks the target nothing for a record refused for anything else, and once a record type of the rest', async () => {
    const recordTypePicklists = vi.fn(async () => typed(['Low']));
    const describe = vi.fn(async () => [KIND]);
    const lists = new RequiredLists({ recordTypePicklists, describe });

    await lists.load('Visit__c', [refused({}, { details: [missing('Name')] })]);
    expect(describe).not.toHaveBeenCalled();
    expect(recordTypePicklists).not.toHaveBeenCalled();

    await lists.load('Visit__c', [refused({}), refused({ RecordTypeId: RETAIL }), refused({})]);
    await lists.load('Visit__c', [refused({ RecordTypeId: RETAIL })]);
    expect(describe).toHaveBeenCalledTimes(1);
    expect(recordTypePicklists).toHaveBeenCalledTimes(2);
  });
});
