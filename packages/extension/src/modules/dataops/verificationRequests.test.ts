import { describe, expect, it } from 'vitest';

import { slicesHeld, verificationRequests, type ObjectToVerify } from './verificationRequests.js';

const text = (count: number): Array<{ name: string; type: string }> =>
  Array.from({ length: count }, (_, i) => ({ name: `Text_${i}__c`, type: 'string' }));

const contacts = (over: Partial<ObjectToVerify> = {}, fields: unknown[] = []): ObjectToVerify => ({
  objectApiName: 'Contact',
  described: { fields: [{ name: 'Email', type: 'email' }, ...fields], childRelationships: [] },
  masked: ['Id', 'Email'],
  slices: [100, 100, 50],
  ...over,
});

const HISTORY = [
  { childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' },
];

describe('verificationRequests', () => {
  it('counts a read for each two hundred records of a slice, which it reads one at a time', () => {
    expect(verificationRequests([contacts()])).toBe(3);
    expect(verificationRequests([contacts({ slices: [1000, 201] })])).toBe(5 + 2);
    expect(verificationRequests([contacts({ slices: [] })])).toBe(0);
    expect(verificationRequests([])).toBe(0);
  });

  it('reads them once more for each hundred columns: the masked and the text fields, and the lookups at the objects masked with them', () => {
    expect(verificationRequests([contacts({}, text(98))])).toBe(3);
    expect(verificationRequests([contacts({}, text(99))])).toBe(6);
    // A number is not read; a lookup at an account the run masks too is.
    const lookup = { name: 'AccountId', type: 'reference', referenceTo: ['Account'] };
    const wide = contacts({}, [...text(98), { name: 'Rank__c', type: 'double' }, lookup]);
    expect(verificationRequests([wide])).toBe(3);
    const account: ObjectToVerify = { ...contacts(), objectApiName: 'Account', slices: [1] };
    expect(verificationRequests([wide, account])).toBe(6 + 1);
  });

  it('counts the sender an email holds under a picklist among the columns read, and no other picklist', () => {
    const picklist = (name: string): { name: string; type: string } => ({ name, type: 'picklist' });
    const asked = (name: string): number =>
      verificationRequests([contacts({}, [...text(98), picklist(name)])]);

    expect(asked('Status')).toBe(3);
    expect(asked('ValidatedFromAddress')).toBe(6);
  });

  it('counts who the records point at besides, of a masking of the recognized personal fields that wrote a text', () => {
    const cases: ObjectToVerify = {
      objectApiName: 'Case',
      described: {
        fields: [
          { name: 'Description', type: 'textarea' },
          { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
          { name: 'OwnerId', type: 'reference', referenceTo: ['Group', 'User'] },
        ],
      },
      masked: ['Id', 'Description'],
      slices: [200, 200],
    };
    // Of each two hundred: the cases, their roles, their contacts and their owners.
    expect(verificationRequests([cases], true)).toBe(2 * 4);
    expect(verificationRequests([cases])).toBe(2);
    expect(verificationRequests([{ ...cases, masked: ['Id', 'Rank__c'] }], true)).toBe(2);
    // One a role ties to a case may be past the filter of the contacts masked.
    const people = { ...contacts({ slices: [] }), where: "LastName LIKE 'Q%'" };
    expect(verificationRequests([cases, people], true)).toBe(2 * 4);
  });

  it('counts the lines of field history over every record, two hundred at a time, where the object has one', () => {
    const { fields } = contacts().described as { fields: unknown[] };
    const described = { fields, childRelationships: HISTORY };

    expect(verificationRequests([contacts({ described })])).toBe(3 + 2);
    // Of a field whose history keeps no value, no line holds one.
    const long = { name: 'Email', type: 'textarea', length: 32_000 };
    expect(
      verificationRequests([
        contacts({ described: { fields: [long], childRelationships: HISTORY } }),
      ]),
    ).toBe(3);
  });

  it('asks once whether the user reads encrypted fields in clear, when an object holds one', () => {
    const encrypted = { name: 'Secret__c', type: 'encryptedstring' };

    expect(
      verificationRequests([
        contacts({}, [encrypted]),
        { ...contacts({}, [encrypted]), objectApiName: 'Lead', slices: [10] },
      ]),
    ).toBe(3 + 1 + 1);
  });
});

describe('slicesHeld', () => {
  it('gives the records of the slices a set holds, then of those its run is still to cut', () => {
    expect(slicesHeld([], 250, 100)).toEqual([100, 100, 50]);
    expect(slicesHeld([{ rows: 80 }, { rows: 3 }], 100, 100)).toEqual([80, 3, 100]);
    expect(slicesHeld([{ rows: 80 }], 0, 100)).toEqual([80]);
  });
});
