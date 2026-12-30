import { describe, expect, it, vi } from 'vitest';

import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { PeopleAMaskingLeft, pointingFieldsOf } from './peopleAMaskingLeft.js';

type Row = Record<string, unknown>;

const ASTRID = '003000000000001AAA';
const MARK = '003000000000002AAA';
const CASE = '500000000000001AAA';

const DESCRIBED: Record<string, unknown> = {
  Case: { fields: [{ name: 'Id' }, { name: 'ContactId', referenceTo: ['Contact'] }] },
  Contact: { fields: [{ name: 'Id' }, { name: 'FirstName' }, { name: 'LastName' }] },
};
const CONTACTS: Row[] = [
  { Id: ASTRID, FirstName: 'Astrid', LastName: 'Lindqvist' },
  { Id: MARK, FirstName: 'Mark', LastName: 'Stone' },
];

function reading(room = 100, fail?: (soql: string) => void) {
  const soql: string[] = [];
  const onBound = vi.fn();
  const query = async (statement: string) => {
    soql.push(statement);
    fail?.(statement);
    const parsed = parseSoql(statement);
    const records = selectFrom(parsed.object === 'Contact' ? CONTACTS : [], parsed);
    return { totalSize: records.length, records };
  };
  const people = new PeopleAMaskingLeft({
    describe: async (name) => DESCRIBED[name] ?? { fields: [] },
    query,
    byId: () => ({ query }) as never,
    hasRoom: () => soql.length < room,
    onBound,
    stopped: () => false,
  });
  const about = (id: string): Row => ({ Id: CASE, ContactId: id });
  return { people, soql, onBound, about };
}

describe('PeopleAMaskingLeft', () => {
  it('finds, in a text the masking wrote, the name of whom its record points at that it held before', async () => {
    const { people, about } = reading();
    expect(people.lookupsOf(DESCRIBED.Case)).toEqual(['ContactId']);
    await people.readFor('Case', DESCRIBED.Case, [about(ASTRID), { ...about(MARK), Id: MARK }]);

    const text = 'Parcel of Astrid Lindqvist';
    expect(people.leftIn(text, about(ASTRID), text)).toBe('name');
    expect(people.leftIn('LINDQVIST Astrid', about(ASTRID), text)).toBe('name');
    expect(people.leftIn('Parcel of Noor Vance', about(ASTRID), text)).toBeUndefined();
    // Typed since, and in a text it did not keep, which it did not write.
    expect(people.leftIn(text, about(ASTRID), 'Parcel of Noor Vance')).toBeUndefined();
    expect(people.leftIn(text, about(ASTRID), undefined)).toBeUndefined();
    // Words that say something else as well, on a record about someone else.
    const words = 'please mark stone as delivered';
    expect(people.leftIn(words, about(ASTRID), words)).toBe('words');
    expect(people.notRead()).toEqual({});
  });

  it('finds their name in a text the masking wrote nothing in, whatever it held before', async () => {
    const { people, about } = reading();
    expect(people.heldIn('Astrid Lindqvist', about(ASTRID))).toBeUndefined();
    await people.readFor('Case', DESCRIBED.Case, [about(ASTRID), { ...about(MARK), Id: MARK }]);

    expect(people.heldIn('Call Astrid Lindqvist back', about(ASTRID))).toBe('name');
    expect(people.heldIn('Call Noor Vance back', about(ASTRID))).toBeUndefined();
    // Words that say something else as well, on a record about someone else.
    expect(people.heldIn('please mark stone as delivered', about(ASTRID))).toBe('words');
  });

  it('finds half the name a text the masking wrote held whole', async () => {
    const { people, about } = reading();
    await people.readFor('Case', DESCRIBED.Case, [about(ASTRID), { ...about(MARK), Id: MARK }]);

    const text = '<p>Bonjour Astrid Lindqvist,</p>';
    for (const record of [about(ASTRID), about(MARK)]) {
      expect(people.leftIn('<p>Bonjour Astrid Hale,</p>', record, text)).toBe('name');
      expect(people.leftIn('<p>Bonjour Noor Lindqvist,</p>', record, text)).toBe('name');
      expect(people.leftIn('<p>Bonjour Noor Hale,</p>', record, text)).toBeUndefined();
    }
    const word = 'Please mark it for Mark Stone';
    expect(people.leftIn('Please mark it for Noor Hale', about(ASTRID), word)).toBeUndefined();
    expect(people.leftIn('Please mark it for Mark Hale', about(ASTRID), word)).toBeDefined();
  });

  it('counts those a text held and no longer holds, where a made-up name stands for each', async () => {
    const { people, about } = reading();
    const text = 'Mme Lindqvist, puis Mark Stone';
    expect(people.goneFrom('', about(ASTRID), text)).toBe(0);
    await people.readFor('Case', DESCRIBED.Case, [about(ASTRID), { ...about(MARK), Id: MARK }]);

    expect(people.goneFrom(text, about(ASTRID), text)).toBe(0);
    expect(people.goneFrom('Mme Hale, puis Mark Stone', about(ASTRID), text)).toBe(1);
    expect(people.goneFrom('Mme Hale, puis Noor Vance', about(ASTRID), text)).toBe(2);
    expect(people.goneFrom('Mme Hale', about(ASTRID), undefined)).toBe(0);
  });

  it('asks nothing of someone the masking masked', async () => {
    const { people, soql, about } = reading();
    people.masked('Contact', ASTRID);
    await people.readFor('Case', DESCRIBED.Case, [about(ASTRID)]);
    expect(soql.filter((each) => / FROM Contact /.test(each))).toEqual([]);
  });

  it('counts those the org did not give, and says the bound that left some unread', async () => {
    const refused = reading(100, (statement) => {
      if (/ FROM Contact /.test(statement)) {
        throw Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' });
      }
    });
    await refused.people.readFor('Case', DESCRIBED.Case, [refused.about(ASTRID)]);
    expect(refused.people.notRead()).toEqual({
      peopleNotRead: [
        { objectApiName: 'Contact', code: 'INSUFFICIENT_ACCESS', people: 1, from: ['Case'] },
      ],
    });

    const bound = reading(0);
    await bound.people.readFor('Case', DESCRIBED.Case, [bound.about(ASTRID)]);
    expect(bound.soql).toEqual([]);
    expect(bound.onBound).toHaveBeenCalled();
  });
});

describe('pointingFieldsOf', () => {
  it('reads the fields of a describe with what they point at, and none of what is no describe', () => {
    expect(
      pointingFieldsOf({
        fields: [
          { name: 'Id', referenceTo: null },
          { name: 'ContactId', referenceTo: ['Contact'], queryable: true },
          { name: 'Hidden__c', queryable: false },
          { label: 'No name' },
          null,
        ],
      }),
    ).toEqual([
      { name: 'Id' },
      { name: 'ContactId', referenceTo: ['Contact'] },
      { name: 'Hidden__c', queryable: false },
    ]);
    expect(pointingFieldsOf(null)).toEqual([]);
  });
});
