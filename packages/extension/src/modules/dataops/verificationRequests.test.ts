import { describe, expect, it } from 'vitest';

import { slicesHeld, verificationRequests, type ObjectToVerify } from './verificationRequests.js';

const text = (count: number): Array<{ name: string; type: string }> =>
  Array.from({ length: count }, (_, i) => ({ name: `Text_${i}__c`, type: 'string' }));

// An object no task, case nor email is tied to: its own reads alone.
const invoices = (over: Partial<ObjectToVerify> = {}, fields: unknown[] = []): ObjectToVerify => ({
  objectApiName: 'Invoice__c',
  described: { fields: [{ name: 'Email', type: 'email' }, ...fields], childRelationships: [] },
  masked: ['Id', 'Email'],
  slices: [100, 100, 50],
  ...over,
});

const HISTORY = [
  { childSObject: 'Invoice__History', field: 'ParentId', relationshipName: 'Histories' },
];

describe('verificationRequests', () => {
  it('counts a read for each two hundred records of a slice, which it reads one at a time', () => {
    expect(verificationRequests([invoices()])).toBe(3);
    expect(verificationRequests([invoices({ slices: [1000, 201] })])).toBe(5 + 2);
    expect(verificationRequests([invoices({ slices: [] })])).toBe(0);
    expect(verificationRequests([])).toBe(0);
  });

  it('reads them once more for each hundred columns: the masked and the text fields, and the lookups at the objects masked with them', () => {
    expect(verificationRequests([invoices({}, text(98))])).toBe(3);
    expect(verificationRequests([invoices({}, text(99))])).toBe(6);
    // A number is not read; a lookup at a payment the run masks too is.
    const lookup = { name: 'Payment__c', type: 'reference', referenceTo: ['Payment__c'] };
    const wide = invoices({}, [...text(98), { name: 'Rank__c', type: 'double' }, lookup]);
    expect(verificationRequests([wide])).toBe(3);
    const payment: ObjectToVerify = { ...invoices(), objectApiName: 'Payment__c', slices: [1] };
    expect(verificationRequests([wide, payment])).toBe(6 + 1);
  });

  it('counts the sender an email holds under a picklist among the columns read, and no other picklist', () => {
    const picklist = (name: string): { name: string; type: string } => ({ name, type: 'picklist' });
    const asked = (name: string): number =>
      verificationRequests([invoices({}, [...text(98), picklist(name)])]);

    expect(asked('Status')).toBe(3);
    expect(asked('ValidatedFromAddress')).toBe(6);
  });

  it('counts who the records point at besides, of a masking of the recognized personal fields, where someone writes a text', () => {
    const description = { name: 'Description', type: 'textarea' };
    const lookups = [
      { name: 'ContactId', type: 'reference', referenceTo: ['Contact'] },
      { name: 'OwnerId', type: 'reference', referenceTo: ['Group', 'User'] },
      { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
    ];
    const cases: ObjectToVerify = {
      objectApiName: 'Case',
      described: { fields: [description, ...lookups], childRelationships: [] },
      masked: ['Id', 'Description'],
      slices: [200, 200],
    };
    // The tasks, events and emails tied to them are read either way: what is asked besides is told apart.
    const besides = (...objects: ObjectToVerify[]): number =>
      verificationRequests(objects, { everyone: true }) - verificationRequests(objects);
    // Of each two hundred, past the cases themselves: their roles, their contacts, their owners and their accounts.
    expect(besides(cases)).toBe(2 * 4);
    // Of a masking that wrote none of its texts too: they may name them.
    expect(besides({ ...cases, masked: ['Id', 'Rank__c'] })).toBe(2 * 4);
    // A text the org composes says nothing of its own.
    const composed = { ...description, createable: false, updateable: false };
    expect(
      besides({ ...cases, described: { fields: [composed, ...lookups], childRelationships: [] } }),
    ).toBe(0);
    // One a role ties to a case may be past the filter of the contacts masked.
    const people = invoices({
      objectApiName: 'Contact',
      slices: [],
      where: "LastName LIKE 'Q%'",
    });
    expect(besides(cases, people)).toBe(2 * 4);
  });

  it('counts the records an email is read through, for the company its text may name and whom they point at', () => {
    const reference = (name: string, ...referenceTo: string[]) => ({
      name,
      type: 'reference',
      referenceTo,
    });
    const body = { name: 'TextBody', type: 'textarea' };
    const emails: ObjectToVerify = {
      objectApiName: 'EmailMessage',
      described: { fields: [body, reference('ParentId', 'Case')] },
      masked: ['Id', 'TextBody'],
      slices: [250],
    };
    const accounts = invoices({ objectApiName: 'Account', masked: ['Id', 'Name'], slices: [] });
    const alone = verificationRequests([emails]);

    // Of each two hundred, their cases; and the accounts of those, where the masking leaves them.
    expect(verificationRequests([emails, accounts]) - alone).toBe(2);
    const everyone = (...objects: ObjectToVerify[]): number =>
      verificationRequests(objects, { everyone: true });
    const besides = (...objects: ObjectToVerify[]): number =>
      everyone(emails, ...objects) -
      everyone({ ...emails, described: { fields: [body] } }, ...objects);
    // And of a masking of the recognized fields, those cases for their contacts and their owners.
    expect(besides()).toBe(2 * (2 + 3));
    const unowned = invoices({
      objectApiName: 'Case',
      described: { fields: [reference('ContactId', 'Contact')] },
      slices: [],
    });
    expect(besides(unowned)).toBe(2 * (2 + 2));
  });

  it('counts the lines of field history over every record, two hundred at a time, where the object has one', () => {
    const { fields } = invoices().described as { fields: unknown[] };
    const described = { fields, childRelationships: HISTORY };

    expect(verificationRequests([invoices({ described })])).toBe(3 + 2);
    // Of a field whose history keeps no value, no line holds one.
    const long = { name: 'Email', type: 'textarea', length: 32_000 };
    expect(
      verificationRequests([
        invoices({ described: { fields: [long], childRelationships: HISTORY } }),
      ]),
    ).toBe(3);
  });

  it('counts the posts of the feed over every record, two hundred at a time, where the org follows the object', () => {
    const { fields } = invoices().described as { fields: unknown[] };
    const feeds = [{ childSObject: 'Invoice__Feed', field: 'ParentId', relationshipName: 'Feeds' }];
    const described = { fields, feedEnabled: true, childRelationships: [...HISTORY, ...feeds] };

    expect(verificationRequests([invoices({ described })])).toBe(3 + 2 + 2);
    expect(
      verificationRequests([invoices({ described: { ...described, feedEnabled: false } })]),
    ).toBe(3 + 2);
  });

  it('asks once whether the user reads encrypted fields in clear, when an object holds one', () => {
    const encrypted = { name: 'Secret__c', type: 'encryptedstring' };

    expect(
      verificationRequests([
        invoices({}, [encrypted]),
        { ...invoices({}, [encrypted]), objectApiName: 'Payment__c', slices: [10] },
      ]),
    ).toBe(3 + 1 + 1);
  });

  it('counts the reads of the tasks, cases and emails tied to them, for what the masking took away', () => {
    const people = invoices({ objectApiName: 'Contact' });
    const alone = verificationRequests([people]);
    // Of each kind, its describe, then those of the 250 people two hundred at a time.
    expect(alone).toBe(3 + 4 * (1 + 2) + 1);
    // And the emails themselves, two hundred at a time, as many as the plan counted.
    const tied = [{ objectApiName: 'EmailMessage', records: 401 }];
    expect(verificationRequests([people], { tied })).toBe(alone + 3);
  });
});

describe('slicesHeld', () => {
  it('gives the records of the slices a set holds, then of those its run is still to cut', () => {
    expect(slicesHeld([], 250, 100)).toEqual([100, 100, 50]);
    expect(slicesHeld([{ rows: 80 }, { rows: 3 }], 100, 100)).toEqual([80, 3, 100]);
    expect(slicesHeld([{ rows: 80 }], 0, 100)).toEqual([80]);
  });
});
