import { describe, expect, it, vi } from 'vitest';

import {
  AccountsOfRecords,
  isAlwaysOnAnAccount,
  lookupsAtAccounts,
  lookupsAtCompanies,
  lookupsThrough,
  objectsBetween,
} from './recordsWithAnAccount.js';

const id = (prefix: string, at: number): string => prefix + String(at).padStart(12, '0') + 'AAA';
const QUORVATH = id('001', 1);
const NORTHWIND = id('001', 2);
const CASE = id('500', 1);
const DEAL = id('006', 1);
const VISIT = id('a01', 1);

const lookup = (name: string, ...referenceTo: string[]) => ({ name, referenceTo });
const FIELDS: Record<string, Array<{ name: string; referenceTo?: string[] }>> = {
  Case: [{ name: 'Subject' }, lookup('AccountId', 'Account'), lookup('ContactId', 'Contact')],
  Opportunity: [{ name: 'Name' }, lookup('AccountId', 'Account')],
  EmailMessage: [
    { name: 'TextBody' },
    lookup('ParentId', 'Case'),
    lookup('RelatedToId', 'Account', 'Case', 'Opportunity', 'Visit__c', 'Lead'),
  ],
  CaseComment: [{ name: 'CommentBody' }, lookup('ParentId', 'Case'), lookup('CreatedById', 'User')],
  Visit__c: [{ name: 'Notes__c' }, lookup('Shop__c', 'Account')],
  Photo__c: [{ name: 'Notes__c' }, lookup('Visit__c', 'Visit__c')],
  Campaign: [{ name: 'Name' }, lookup('ParentId', 'Campaign')],
  Note__c: [{ name: 'Text__c' }, lookup('Campaign__c', 'Campaign'), lookup('Topic__c', 'Topic__c')],
  Topic__c: [{ name: 'Name' }],
};

describe('the lookups that lead to a company', () => {
  it('are those at accounts, or else those at records that have one', () => {
    const of = (object: string) => lookupsAtCompanies(FIELDS[object]!);

    expect(of('Case')).toEqual([{ field: 'AccountId', objects: ['Account'] }]);
    expect(of('CaseComment')).toEqual([{ field: 'ParentId', objects: ['Case'] }]);
    expect(of('Photo__c')).toEqual([{ field: 'Visit__c', objects: ['Visit__c'] }]);
    expect(of('Campaign')).toEqual([]);
    const hidden = [{ ...lookup('AccountId', 'Account'), queryable: false }];
    expect(lookupsAtCompanies(hidden)).toEqual([]);
    expect(lookupsAtAccounts(hidden)).toEqual([]);
  });

  it('go through the case or the opportunity a record is on, whatever account and person it names itself', () => {
    const task = [
      lookup('AccountId', 'Account'),
      lookup('WhoId', 'Contact', 'Lead'),
      lookup('WhatId', 'Account', 'Case', 'Opportunity', 'Campaign'),
      lookup('Visit__c', 'Visit__c'),
    ];
    expect(lookupsThrough(task)).toEqual([
      { field: 'AccountId', objects: ['Account'] },
      { field: 'WhatId', objects: ['Account', 'Case', 'Opportunity'] },
    ]);
    expect(objectsBetween(task)).toEqual([['Case', 'Opportunity']]);
    // A custom object of one that names nobody says whom, a contact says no other.
    const photo = [lookup('AccountId', 'Account'), lookup('Visit__c', 'Visit__c')];
    expect(objectsBetween(photo)).toEqual([['Visit__c']]);
    expect(
      objectsBetween([lookup('AccountId', 'Account'), lookup('ReportsToId', 'Contact')]),
    ).toEqual([]);
  });

  it('go through no record where the object has an account of its own', () => {
    expect(objectsBetween(FIELDS['Case']!)).toEqual([]);
    expect(objectsBetween(FIELDS['EmailMessage']!)).toEqual([['Case'], ['Case', 'Opportunity']]);
    expect(isAlwaysOnAnAccount('Case')).toBe(true);
    expect(isAlwaysOnAnAccount('Visit__c')).toBe(false);
  });
});

describe('AccountsOfRecords', () => {
  const reading = (rows: ReadonlyArray<Record<string, unknown>>) => {
    const asked = vi.fn(async (objectApiName: string, ids: readonly string[]) =>
      rows.filter(({ Id }) => ids.includes(String(Id)) && objectApiName !== 'Topic__c'),
    );
    return {
      asked,
      reads: {
        describe: async (name: string) => (FIELDS[name] ? { fields: FIELDS[name] } : undefined),
        rows: asked,
      },
    };
  };

  it('reads a record once, and gives its accounts, itself where it is one', async () => {
    const { asked, reads } = reading([{ Id: VISIT, Shop__c: QUORVATH, Notes__c: 'a text' }]);
    const accounts = new AccountsOfRecords(reads);
    const photo = { Id: id('a02', 1), Visit__c: VISIT };

    expect(await accounts.readFor(FIELDS['Photo__c']!, [photo])).toEqual({
      read: [{ Id: VISIT, Shop__c: QUORVATH }],
      by: [expect.objectContaining({ name: 'Shop__c', referenceTo: ['Account'] })],
      unseen: [],
    });
    const nothing = { read: [], by: [], unseen: [] };
    expect(await accounts.readFor(FIELDS['Photo__c']!, [photo])).toEqual(nothing);

    expect(asked).toHaveBeenCalledTimes(1);
    expect(accounts.of(photo)).toEqual([QUORVATH]);
    expect(accounts.of({ Id: QUORVATH, ParentId: NORTHWIND })).toEqual([QUORVATH, NORTHWIND]);
    expect(accounts.of({ Id: CASE, Subject: 'Quorvath Reliures' })).toEqual([]);
  });

  it('asks for no record whose accounts are held, nor for one of an object that has none', async () => {
    const { asked, reads } = reading([{ Id: DEAL, AccountId: NORTHWIND }]);
    const held = vi.fn((objectApiName: string) => objectApiName === 'Case');
    const accounts = new AccountsOfRecords({ ...reads, held });
    const emails = [
      { ParentId: CASE, RelatedToId: DEAL },
      { ParentId: CASE, RelatedToId: QUORVATH },
      { ParentId: null, RelatedToId: id('00Q', 1) },
    ];

    expect(await accounts.readFor(FIELDS['EmailMessage']!, emails)).toEqual({
      read: [{ Id: DEAL, AccountId: NORTHWIND }],
      by: [expect.objectContaining({ name: 'AccountId' })],
      unseen: [],
    });
    expect(held).toHaveBeenCalledWith('Case', CASE.slice(0, 15));
    expect(asked.mock.calls.map(([name, ids]) => [name, ids])).toEqual([['Opportunity', [DEAL]]]);

    const note = { Campaign__c: id('701', 1), Topic__c: id('a03', 1) };
    const nothing = { read: [], by: [], unseen: [] };
    expect(await accounts.readFor(FIELDS['Note__c']!, [note])).toEqual(nothing);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('tells the records it was not given, and an object that hides its account', async () => {
    const { reads } = reading([]);
    const accounts = new AccountsOfRecords(reads);
    const notGiven = { objectApiName: 'Case', ids: [CASE] };
    expect(await accounts.readFor(FIELDS['CaseComment']!, [{ ParentId: CASE }])).toEqual({
      read: [],
      by: [expect.objectContaining({ name: 'AccountId' })],
      unseen: [{ ...notGiven, lookupShown: true }],
    });

    const hiding = { ...reads, describe: async () => ({ fields: [{ name: 'Subject' }] }) };
    const comments = new AccountsOfRecords(hiding);
    expect((await comments.readFor(FIELDS['CaseComment']!, [{ ParentId: CASE }])).unseen).toEqual([
      { ...notGiven, lookupShown: false },
    ]);
    // Of a custom object, one without an account is on none.
    expect((await comments.readFor(FIELDS['Photo__c']!, [{ Visit__c: VISIT }])).unseen).toEqual([]);

    const refusing = new AccountsOfRecords({ ...reads, describe: async () => undefined });
    expect((await refusing.readFor(FIELDS['Photo__c']!, [{ Visit__c: VISIT }])).unseen).toEqual([
      { objectApiName: 'Visit__c', ids: [VISIT], lookupShown: false },
    ]);
  });
});
