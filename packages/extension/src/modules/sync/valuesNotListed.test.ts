import { describe, expect, it, vi } from 'vitest';
import { RequiredLists } from '../forge/stages/requiredLists.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { valuesNotListed } from './valuesNotListed.js';

const list = (name: string, more: object = {}) => ({
  name,
  type: 'picklist',
  createable: true,
  nillable: true,
  restrictedPicklist: true,
  picklistValues: [
    { value: 'Retired', active: false },
    { value: 'Low', active: true },
    { value: 'High', active: true },
  ],
  ...more,
});
const REQUIRED = { nillable: false, defaultedOnCreate: false };
const row = (payload: Record<string, unknown>, creates = true) => ({
  payload,
  source: {},
  creates,
});

/** What the simulation finds of `rows` in a target that describes `fields`. */
const found = (
  rows: ReturnType<typeof row>[],
  fields: ReturnType<typeof list>[],
  takes?: readonly string[],
  asRead?: string[],
  recordTypes = true,
) => {
  const recordTypePicklists = vi.fn(
    async () => new Map([['Kind__c', { values: takes ?? [], defaultValue: null }]]),
  );
  const lists = new RequiredLists(takes ? { recordTypePicklists } : {});
  const target = targetWriteFieldsOf({
    name: 'Visit__c',
    fields: recordTypes ? [...fields, { name: 'RecordTypeId', type: 'reference' }] : fields,
  });
  return valuesNotListed('Visit__c', rows, target, lists, asRead).then((said) => ({
    ...said,
    asked: recordTypePicklists.mock.calls.length,
  }));
};

describe('the values a Sync’s simulation finds off the lists of the target', () => {
  it('are left out of their records, counted by field, the target asked nothing', async () => {
    const said = await found(
      [
        row({ Tier__c: 'Gold', Level__c: 'High' }),
        row({ Tier__c: 'Retired' }),
        row({ Tier__c: 'Low;Gold' }),
        row({ Level__c: 'Top' }, false),
      ],
      [list('Tier__c'), list('Level__c')],
      ['Low'],
    );

    expect(said.notes).toEqual([
      "3 record(s) hold a Tier__c the target's list does not hold: the run writes them without it.",
      "1 record(s) hold a Level__c the target's list does not hold: the run writes them without it.",
    ]);
    expect(said.refused.size).toBe(0);
    expect(said.asked).toBe(0);
  });

  it('are replaced, in a field the target requires of a record it creates, by the first its record type takes', async () => {
    const said = await found(
      [row({ Kind__c: 'Odd' }), row({ Kind__c: 'Odder' }), row({ Kind__c: 'Odd' }, false)],
      [list('Kind__c', REQUIRED)],
      ['High', 'Low'],
    );

    expect(said.notes).toEqual([
      // One it updates keeps the value it holds.
      "1 record(s) hold a Kind__c the target's list does not hold: the run writes them without it.",
      `2 record(s) hold a Kind__c the target's list does not hold: the run writes "High" there, ` +
        'the first value their record type takes, as the target requires one.',
    ]);
    expect(said.asked).toBe(1);
  });

  it('are said replaced by the first of the list of an object without record types, or whose type is not read', async () => {
    const said = (takes?: string[], recordTypes?: boolean) =>
      found(
        [row({ Kind__c: 'Odd' })],
        [list('Kind__c', REQUIRED)],
        takes,
        undefined,
        recordTypes,
      ).then(({ notes }) => notes);
    const written = (value: string, what: string) => [
      `1 record(s) hold a Kind__c the target's list does not hold: the run writes "${value}" ` +
        `there, the first value ${what}, as the target requires one.`,
    ];

    expect(await said(['High'])).toEqual(written('High', 'its record type takes'));
    expect(await said(['High'], false)).toEqual(written('High', 'of its list'));
    expect(await said()).toEqual(written('Low', 'of its list'));
  });

  it('are refused with their record where its list takes no other in such a field', async () => {
    const said = await found(
      [row({ Kind__c: 'High' }), row({ Kind__c: 'Odd' })],
      [list('Kind__c', REQUIRED)],
      ['Gone from the list'],
    );

    expect([...said.refused]).toEqual([1]);
    expect(said.notes).toEqual([
      "1 record(s) hold a Kind__c the target's list does not hold, and the target takes no other " +
        'value there: it refuses them (REQUIRED_FIELD_MISSING). Add the value to the list in the ' +
        'target, and to the record type if the object has any.',
    ]);
    expect(said.refusedFor).toEqual([
      { code: 'REQUIRED_FIELD_MISSING', rows: 1, note: said.notes[0] },
    ]);
  });

  it.each([
    ['one listed in another case, which goes as the list spells it', { Tier__c: 'high;LOW' }, {}],
    ['one of a list that takes any value', { Tier__c: 'Gold' }, { restrictedPicklist: false }],
    ['an empty one', { Tier__c: '' }, {}],
    ['none', { Tier__c: null }, {}],
  ])('are none of %s', async (_what, payload, more) => {
    expect((await found([row(payload)], [list('Tier__c', more)])).notes).toEqual([]);
  });

  it('are none in the field the rows are matched on, sent as read', async () => {
    const said = await found([row({ Tier__c: 'Gold' })], [list('Tier__c')], undefined, ['Tier__c']);
    expect(said.notes).toEqual([]);
  });
});
