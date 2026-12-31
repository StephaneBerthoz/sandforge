import { describe, expect, it, vi } from 'vitest';

import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { PeopleAMaskingLeft, pointingFieldsOf } from './peopleAMaskingLeft.js';

type Row = Record<string, unknown>;

const ASTRID = '003000000000001AAA';
const MARK = '003000000000002AAA';
const CASE = '500000000000001AAA';

const COMMENT = '00a000000000001AAA';

const DESCRIBED: Record<string, unknown> = {
  CaseComment: { fields: [{ name: 'Id' }, { name: 'ParentId', referenceTo: ['Case'] }] },
  Case: { fields: [{ name: 'Id' }, { name: 'ContactId', referenceTo: ['Contact'] }] },
  Contact: { fields: [{ name: 'Id' }, { name: 'FirstName' }, { name: 'LastName' }] },
};
const CONTACTS: Row[] = [
  { Id: ASTRID, FirstName: 'Astrid', LastName: 'Lindqvist' },
  { Id: MARK, FirstName: 'Mark', LastName: 'Stone' },
];

function reading(room = 100, fail?: (soql: string) => void, cases: Row[] = []) {
  const soql: string[] = [];
  const onBound = vi.fn();
  const query = async (statement: string) => {
    soql.push(statement);
    fail?.(statement);
    const parsed = parseSoql(statement);
    const held: Record<string, Row[]> = { Contact: CONTACTS, Case: cases };
    const records = selectFrom(held[parsed.object] ?? [], parsed);
    return { totalSize: records.length, records };
  };
  const people = new PeopleAMaskingLeft({
    describe: async (name) => DESCRIBED[name] ?? { fields: [] },
    query,
    byId: () => ({ query }) as never,
    hasRoom: () => soql.length < room,
    onBound,
    stopped: () => false,
    ...(cases.length > 0 ? { companies: () => undefined } : {}),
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

  it('finds their name cut by the end of its field, or lists what may be it', async () => {
    const { people, about } = reading();
    await people.readFor('Case', DESCRIBED.Case, [about(ASTRID), { ...about(MARK), Id: MARK }]);
    const text = 'Parcel of Astrid Lindq';
    const { length } = text;

    expect(people.leftIn(text, about(MARK), text, length)).toBe('name');
    expect(people.leftIn('Parcel of Noor Lindq', about(MARK), text, length)).toBe('name');
    expect(people.leftIn('Parcel of Noor Vance', about(MARK), text, length)).toBeUndefined();
    expect(people.heldIn(text, about(MARK), length)).toBe('name');
    expect(people.heldIn(text, about(MARK), 255)).toBeUndefined();
    const letter = 'Parcel of Astrid L';
    expect(people.leftIn(letter, about(MARK), letter, letter.length)).toBe('words');
    expect(people.heldIn(letter, about(MARK), letter.length)).toBe('words');
  });

  it('finds a name alone in the comment of a case, by whom that case points at', async () => {
    const cases = [
      { Id: CASE, ContactId: ASTRID },
      { Id: '500000000000002AAA', ContactId: MARK },
    ];
    const { people, soql } = reading(100, undefined, cases);
    const on = (at: number): Row => ({ Id: COMMENT, ParentId: cases[at]!.Id });
    expect(people.lookupsOf(DESCRIBED.CaseComment)).toEqual(['ParentId']);
    await people.readFor('CaseComment', DESCRIBED.CaseComment, [on(0), { ...on(1), Id: 'other' }]);
    expect(soql.filter((each) => / FROM Case /.test(each))).toHaveLength(1);

    const text = 'Astrid injoignable, Lindqvist sera rappelée';
    expect(people.leftIn(text, on(0), text)).toBe('name');
    expect(people.heldIn('Astrid injoignable', on(0))).toBe('name');
    expect(people.heldIn('Le dossier Lindqvist avance', on(0))).toBe('name');
    expect(people.leftIn('Noor injoignable, Vance sera rappelée', on(0), text)).toBeUndefined();
    // On the case of someone else, a word alone says no one.
    expect(people.heldIn('Astrid injoignable', on(1))).toBeUndefined();
    expect(people.heldIn('Le dossier Lindqvist avance', on(1))).toBeUndefined();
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

  it('finds the name of whom a record names in an object an admin added, by its fields', async () => {
    const PATIENT = 'a0P000000000001AAA';
    const soql: string[] = [];
    const ofPatient = {
      fields: [
        { name: 'Name', type: 'string' },
        { name: 'First_Name__c', type: 'string' },
        { name: 'Last_Name__c', type: 'string' },
      ],
    };
    const ofCase = { fields: [{ name: 'Patient__c', referenceTo: ['Patient__c'] }] };
    const query = async (statement: string) => {
      soql.push(statement);
      const patient = {
        Id: PATIENT,
        Name: 'P-0001',
        First_Name__c: 'Octavia',
        Last_Name__c: 'Pemberwick',
      };
      const records = selectFrom([patient], parseSoql(statement));
      return { totalSize: records.length, records };
    };
    const org = {
      describe: async (name: string) => (name === 'Patient__c' ? ofPatient : { fields: [] }),
      query,
      byId: () => ({ query }) as never,
      hasRoom: () => true,
      onBound: vi.fn(),
      stopped: () => false,
    };
    const people = new PeopleAMaskingLeft(org);
    const record = { Id: CASE, Patient__c: PATIENT };
    expect(people.lookupsOf(ofCase)).toEqual(['Patient__c']);
    await people.readFor('Case', ofCase, [record]);

    const text = 'Octavia Pemberwick called';
    expect(people.leftIn(text, record, text)).toBe('name');
    expect(people.heldIn('Pemberwick called, Octavia too', record)).toBe('name');
    expect(people.heldIn('Noor Vance called', record)).toBeUndefined();
    const ofPatients = () => soql.filter((statement) => statement.includes('FROM Patient__c'));
    expect(ofPatients()).toEqual([
      `SELECT Id, First_Name__c, Last_Name__c, Name FROM Patient__c WHERE Id IN ('${PATIENT}')`,
    ]);

    // One the masking named anew is not asked for: the values it kept say who she was.
    const masked = new PeopleAMaskingLeft(org);
    masked.masked('Patient__c', PATIENT);
    await masked.readFor('Case', ofCase, [record]);
    expect(ofPatients()).toHaveLength(1);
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
