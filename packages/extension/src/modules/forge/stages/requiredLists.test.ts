import { describe, expect, it, vi } from 'vitest';
import type { SaveErrorDetail } from '../../../core/common/existingRecordMatch.js';
import type { RecordTypePicklists } from '../../../core/metadata/recordTypePicklists.js';
import {
  RequiredLists,
  asLastLeft,
  emptiedSince,
  givenIn,
  isGiven,
  wantedOfALeftOut,
  type LeftOut,
  type ListedField,
  type RefusedForAList,
} from './requiredLists.js';
import type { PicklistChange } from './RecordTypePicklists.js';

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
  /** The values `refused` goes again with, and what each is the first of: see {@link decide}. */
  const given = async (
    takes:
      | ((objectApiName: string, recordTypeId?: string) => Promise<RecordTypePicklists>)
      | undefined,
    row: RefusedForAList,
    { own = 'Unheard of', fields = [KIND] }: { own?: unknown; fields?: ListedField[] } = {},
  ) => {
    const lists = new RequiredLists(takes ? { recordTypePicklists: takes } : {});
    await lists.load('Visit__c', [row], fields);
    return lists
      .inTheirPlace('Visit__c', row, () => own)
      ?.map(({ replacedWith, firstOf }) => [replacedWith, firstOf]);
  };
  /** What `refused` goes again with, its list having refused `own`, asked of a target that answers `takes`. */
  const decide = async (...of: Parameters<typeof given>) =>
    (await given(...of))?.map(([value]) => value);

  it('is said the first of what its record type takes, or of the list of an object that has none or whose types are not read', async () => {
    const typeAnswers = async () => typed(['High', 'Low']);
    const typesOfTheObject: ListedField[] = [KIND, { name: 'RecordTypeId' }];
    const named = refused({ RecordTypeId: RETAIL });

    expect(await given(typeAnswers, named)).toEqual([['High', 'record-type']]);
    expect(await given(typeAnswers, refused({}), { fields: typesOfTheObject })).toEqual([
      ['High', 'record-type'],
    ]);
    // The master type answers for an object that has none.
    expect(await given(typeAnswers, refused({}))).toEqual([['High', 'list']]);
    expect(await given(async () => new Map(), named)).toEqual([['Low', 'list']]);
  });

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
    // Of one the target does not name, or none, it says nothing: any of the type's may do.
    expect(await ofA('Plane')).toEqual(['Low']);
    expect(await ofA(undefined)).toEqual(['Low']);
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

describe('a record refused on a value of a list, as it goes again', () => {
  const KIND: ListedField = { name: 'Kind__c', picklistValues: ['Low', 'Mid', 'High'] };
  const TIER: ListedField = { name: 'Tier__c', picklistValues: ['Gold'] };
  const requires =
    (...fields: string[]) =>
    (field: string) =>
      fields.includes(field);
  const record = { Kind__c: 'Low', Tier__c: 'Tin', RecordTypeId: RETAIL };

  it('goes without the value, or with the first its record type takes where the target requires one', async () => {
    const recordTypePicklists = vi.fn(
      async (): Promise<RecordTypePicklists> =>
        new Map([['Kind__c', { values: ['Low', 'High'], defaultValue: null }]]),
    );
    const lists = new RequiredLists({ recordTypePicklists });
    const named = [left('Kind__c'), left('Tier__c')];

    expect(
      await lists.withoutOrGiven('Visit__c', record, named, requires(), [], [KIND, TIER]),
    ).toEqual(named);
    expect(recordTypePicklists).not.toHaveBeenCalled();
    expect(
      await lists.withoutOrGiven('Visit__c', record, named, requires('Kind__c'), [], [KIND, TIER]),
    ).toEqual([left('Kind__c', { replacedWith: 'High', firstOf: 'record-type' }), left('Tier__c')]);
    expect(recordTypePicklists).toHaveBeenCalledExactlyOnceWith('Visit__c', RETAIL);
    // What it goes again with is said, and the record given is left as it was.
    expect(record).toMatchObject({ Kind__c: 'Low', Tier__c: 'Tin' });
  });

  it('keeps its refusal with no value to give in one of them, or refused on one given already', async () => {
    const lists = new RequiredLists();
    const both = requires('Kind__c', 'Tier__c');
    const gold = { ...record, Tier__c: 'Gold' };

    expect(
      await lists.withoutOrGiven(
        'Visit__c',
        gold,
        [left('Kind__c'), left('Tier__c')],
        both,
        [],
        [KIND, TIER],
      ),
    ).toBeUndefined();
    expect(
      await lists.withoutOrGiven('Visit__c', record, [left('Kind__c')], both, [
        left('Kind__c', { replacedWith: 'Low' }),
      ]),
    ).toBeUndefined();
  });
});

describe('a record a check gave the first of a field’s list, before it is written', () => {
  const KIND: ListedField = { name: 'Kind__c', picklistValues: ['Low', 'Mid', 'High'] };
  const first = (more: Partial<PicklistChange> = {}): PicklistChange => ({
    field: 'Kind__c',
    reason: 'not-in-target',
    values: ['Gone'],
    replacedBy: 'Low',
    replacement: 'first',
    ...more,
  });
  const retail = { id: RETAIL, developerName: 'Retail' };

  it('holds the first its record type takes instead, and the change says the type', async () => {
    const recordTypePicklists = vi.fn(
      async (): Promise<RecordTypePicklists> =>
        new Map([['Kind__c', { values: ['High', 'Mid'], defaultValue: null }]]),
    );
    const lists = new RequiredLists({ recordTypePicklists });
    const records = [
      { Kind__c: 'Low' },
      { Kind__c: 'Low' },
      { Kind__c: 'Low' },
      { Kind__c: 'Low' },
      { Kind__c: 'Low' },
    ];
    const known = first({ recordType: 'Energy' });
    const changes = [[first()], [known], [], [first()], [first({ firstOf: 'record-type' })]];

    await lists.asTheirTypeTakes(
      'Visit__c',
      records,
      changes,
      (index) => (index === 3 ? undefined : retail),
      [KIND],
    );

    // Checked by its type already, holding a value of its own, or of a type not known: left as is.
    expect(records.map(({ Kind__c }) => Kind__c)).toEqual(['High', 'Low', 'Low', 'Low', 'Low']);
    expect(changes).toEqual([
      [first({ replacedBy: 'High', recordType: 'Retail' })],
      [known],
      [],
      [first()],
      [first({ firstOf: 'record-type' })],
    ]);
    expect(recordTypePicklists).toHaveBeenCalledExactlyOnceWith('Visit__c', RETAIL);
  });

  it('is left as it is where the target does not say, or takes no value of the field for the type', async () => {
    for (const recordTypePicklists of [
      async (): Promise<RecordTypePicklists> => {
        throw new Error('No access');
      },
      async (): Promise<RecordTypePicklists> => new Map(),
      async (): Promise<RecordTypePicklists> =>
        new Map([['Kind__c', { values: [], defaultValue: null }]]),
    ]) {
      const lists = new RequiredLists({ recordTypePicklists });
      const records = [{ Kind__c: 'Low' }];
      const changes = [[first()]];

      await lists.asTheirTypeTakes('Visit__c', records, changes, () => retail, [KIND]);

      expect(records).toEqual([{ Kind__c: 'Low' }]);
      expect(changes).toEqual([[first()]]);
    }
  });
});

describe('a picklist the target requires and a run emptied', () => {
  const COUNTRY: ListedField = { name: 'Country__c', picklistValues: ['France', 'Spain'] };
  const REGION: ListedField = {
    name: 'Region__c',
    picklistValues: ['Brittany', 'Galicia'],
    controllerName: 'Country__c',
  };
  const taken = async (): Promise<RecordTypePicklists> =>
    new Map([
      ['Country__c', { values: ['Spain'], defaultValue: null }],
      [
        'Region__c',
        {
          values: ['Brittany', 'Galicia'],
          defaultValue: null,
          allowedByControllingValue: new Map([['Spain', new Set(['Galicia'])]]),
        },
      ],
    ]);
  /** Records whose fields a run emptied after `held`, given their values in a target that answers `reads`. */
  const filled = async (
    held: Record<string, unknown>[],
    reads: ConstructorParameters<typeof RequiredLists>[0],
    type?: { id: string; developerName: string },
    recordTypes = true,
  ) => {
    const records = held.map((record) => ({ ...record }));
    const emptied = emptiedSince(records, ['Country__c', 'Region__c']);
    for (const record of records) for (const key of Object.keys(record)) record[key] = null;
    const changes = await new RequiredLists(reads).fillEmptied(
      'Visit__c',
      records,
      emptied,
      () => type,
      [...(recordTypes ? [{ name: 'RecordTypeId' }] : []), REGION, COUNTRY],
    );
    return { records, changes: [...changes] };
  };
  /** What a record is said to have been given in `field`. */
  const given = (field: string, replacedBy: string, more: Partial<PicklistChange> = {}) => ({
    field,
    reason: 'anonymized',
    values: [],
    replacedBy,
    replacement: 'first',
    ...more,
  });

  it('takes the first value the record type allows, one that goes with the list that controls it', async () => {
    const recordTypePicklists = vi.fn(taken);
    const retail = { id: RETAIL, developerName: 'Retail' };

    expect(
      await filled(
        [{ Region__c: 'Brittany', country__c: 'France', Name: 'A' }],
        { recordTypePicklists },
        retail,
      ),
    ).toEqual({
      records: [{ Region__c: 'Galicia', country__c: 'Spain', Name: null }],
      changes: [
        [
          0,
          [
            given('country__c', 'Spain', { recordType: 'Retail' }),
            given('Region__c', 'Galicia', { recordType: 'Retail' }),
          ],
        ],
      ],
    });
    expect(recordTypePicklists).toHaveBeenCalledExactlyOnceWith('Visit__c', RETAIL);
  });

  it('takes the first of its list where the target does not say, whatever the value read', async () => {
    expect(await filled([{ Country__c: 'France' }, { Country__c: 'Spain' }], {})).toEqual({
      records: [{ Country__c: 'France' }, { Country__c: 'France' }],
      changes: [
        [0, [given('Country__c', 'France')]],
        [1, [given('Country__c', 'France')]],
      ],
    });
  });

  it('is said the first of the type the target gives a record that names none, and of the list of an object without any', async () => {
    const changesOf = async (recordTypes: boolean) =>
      (
        await filled(
          [{ Country__c: 'France' }],
          { recordTypePicklists: taken },
          undefined,
          recordTypes,
        )
      ).changes;

    expect(await changesOf(true)).toEqual([
      [0, [given('Country__c', 'Spain', { firstOf: 'record-type' })]],
    ]);
    expect(await changesOf(false)).toEqual([[0, [given('Country__c', 'Spain')]]]);
  });

  it('is left empty when it held nothing before, and asks the target nothing for it', async () => {
    const recordTypePicklists = vi.fn(taken);

    expect(
      await filled([{ Country__c: null }, { Country__c: '' }, {}], { recordTypePicklists }),
    ).toEqual({ records: [{ Country__c: null }, { Country__c: null }, {}], changes: [] });
    expect(recordTypePicklists).not.toHaveBeenCalled();
  });
});
