import { describe, expect, it, vi } from 'vitest';
import { lookupsPreviewed, type CloneLookupsPreviewInput } from './cloneLookupsPreview.js';

type Row = Record<string, unknown>;

const lookup = (name: string, referenceTo: string[], nillable = true) => ({
  name,
  type: 'reference',
  createable: true,
  nillable,
  referenceTo,
});
const NAME = { name: 'Name', type: 'string', createable: true };
const DESCRIBED = {
  Account: { fields: [NAME] },
  Contact: { fields: [lookup('AccountId', ['Account']), lookup('ReportsToId', ['Contact'])] },
  Case: { fields: [lookup('ContactId', ['Contact']), lookup('OwnerId', ['Group', 'User'], false)] },
  Milestone__c: { fields: [lookup('Case__c', ['Case'], false)] },
  Product2: { fields: [NAME] },
  EmailMessage: {
    fields: [lookup('ParentId', ['Case']), lookup('ActivityId', ['Task'])],
  },
  EmailMessageRelation: {
    fields: [
      lookup('EmailMessageId', ['EmailMessage'], false),
      lookup('RelationId', ['Contact', 'Lead', 'User']),
    ],
  },
  Task: { fields: [lookup('WhatId', ['Account', 'Case'])] },
};
const id = (prefix: string, n: number): string => `${prefix}000000000${n}AAAAA`;
const USER = id('005', 1);

/** What the preview says of these records, in a target that holds the ids given. */
async function preview(
  rows: Record<string, Row[]>,
  over: Partial<CloneLookupsPreviewInput> = {},
  held: string[] = [],
) {
  const describes = new Map(Object.entries(DESCRIBED));
  const rowsOf = vi.fn(async (name: string, _columns: string[]) => rows[name]);
  const query = vi.fn(async (soql: string) =>
    held.filter((each) => soql.includes(`'${each}'`)).map((Id) => ({ Id })),
  );
  const said = await lookupsPreviewed({
    objects: Object.keys(rows).map((objectApiName) => ({ objectApiName })),
    describes: { source: describes, target: describes },
    rowsOf,
    typeHeldBack: () => undefined,
    asSent: async (_name, sent) => sent.map(({ Id: _id, RecordTypeId: _type, ...row }) => row),
    ask: {
      holds: new Map(),
      query,
      describeTarget: async () => ({ fields: [] }),
      sourceObjects: async () => [],
    },
    log: vi.fn(),
    ...over,
  });
  return { said: Object.fromEntries(said), rowsOf, query };
}

describe('lookupsPreviewed', () => {
  const accounts = [{ Id: id('001', 1) }];
  const contacts = [
    { Id: id('003', 1), AccountId: id('001', 1), ReportsToId: id('003', 8) },
    { Id: id('003', 2), AccountId: id('001', 2) },
    { Id: id('003', 3), AccountId: id('001', 3), ReportsToId: id('003', 9) },
  ];

  it('counts the records that go without a lookup and those not sent, the target asked of no record of the copy', async () => {
    const { said, rowsOf, query } = await preview(
      { Account: accounts, Contact: contacts, Product2: [{ Id: id('01t', 1) }] },
      {},
      [id('001', 3), id('003', 9)],
    );

    expect(said).toEqual({
      Contact: {
        lookupsNotCarried: [{ field: 'ReportsToId', records: 1 }],
        heldForLookups: [{ field: 'AccountId', of: 'Account', why: 'outside', records: 1 }],
      },
    });
    expect(query.mock.calls.flat().sort()).toEqual([
      `SELECT Id FROM Account WHERE Id IN ('${id('001', 2)}', '${id('001', 3)}')`,
      `SELECT Id FROM Contact WHERE Id IN ('${id('003', 8)}', '${id('003', 9)}')`,
    ]);
    // An object with no lookup that none names is not read.
    expect(rowsOf.mock.calls).toEqual([
      ['Account', ['Id']],
      ['Contact', ['Id', 'AccountId', 'ReportsToId']],
    ]);
  });

  it('holds back with a record those that belong to it, and counts the users the platform replaces', async () => {
    const { said } = await preview({
      Contact: contacts.slice(1, 2),
      Case: [
        { Id: id('500', 1), ContactId: id('003', 2), OwnerId: USER },
        { Id: id('500', 2), ContactId: null, OwnerId: USER },
      ],
      Milestone__c: [
        { Id: id('a01', 1), Case__c: id('500', 1) },
        { Id: id('a01', 2), Case__c: id('500', 3) },
      ],
    });

    expect(said).toEqual({
      Contact: {
        heldForLookups: [{ field: 'AccountId', of: 'Account', why: 'outside', records: 1 }],
      },
      // Its contact held back, a case goes without it: it does not belong to it.
      Case: {
        lookupsNotCarried: [
          { field: 'ContactId', records: 1 },
          { field: 'OwnerId', records: 2 },
        ],
      },
      Milestone__c: {
        heldForLookups: [{ field: 'Case__c', of: 'Case', why: 'outside', records: 1 }],
      },
    });
  });

  it('holds back what belongs to a record of a type the clone holds back', async () => {
    const closed = '012000000000001AAA';
    const { said, rowsOf } = await preview(
      {
        Account: [{ Id: id('001', 1), RecordTypeId: closed }],
        Contact: [{ Id: id('003', 1), AccountId: id('001', 1) }],
      },
      { typeHeldBack: (name) => (name === 'Account' ? (type) => type === closed : undefined) },
    );

    expect(rowsOf).toHaveBeenCalledWith('Account', ['Id', 'RecordTypeId']);
    expect(said).toEqual({
      Contact: {
        heldForLookups: [{ field: 'AccountId', of: 'Account', why: 'notWritten', records: 1 }],
      },
    });
  });

  it('takes a task written after its email for one of the copy, and says the others the email goes without', async () => {
    const { said } = await preview(
      {
        Case: [{ Id: id('500', 1) }],
        EmailMessage: [
          { Id: id('02s', 1), ParentId: id('500', 1), ActivityId: id('00T', 1) },
          { Id: id('02s', 2), ParentId: id('500', 1), ActivityId: id('00T', 2) },
        ],
        Task: [{ Id: id('00T', 1), WhatId: id('500', 1) }],
      },
      // The target answers of no task, as when its user may not read them.
      {
        ask: {
          holds: new Map(),
          query: async () => {
            throw new Error('INVALID_TYPE');
          },
          describeTarget: async () => ({ fields: [] }),
          sourceObjects: async () => [],
        },
      },
    );

    expect(said).toEqual({
      EmailMessage: { lookupsNotCarried: [{ field: 'ActivityId', records: 1 }] },
    });
  });

  it('judges a lookup as the clone sends it: one it fills in later, or with an id of the target, is not counted', async () => {
    const { said } = await preview(
      { Contact: contacts.slice(0, 1) },
      {
        asSent: async (_name, rows) =>
          rows.map(({ Id: _id, ReportsToId: _later, ...row }) => ({
            ...row,
            AccountId: id('001', 7),
          })),
      },
    );

    expect(said).toEqual({});
  });

  it('says of an object it could not read that it could not, and judges no lookup that may name one of its records', async () => {
    const log = vi.fn();
    const rows = {
      Contact: contacts,
      Case: [{ Id: id('500', 1), ContactId: id('003', 1), OwnerId: USER }],
    };
    const { said } = await preview(rows, {
      log,
      rowsOf: async (name) => {
        if (name === 'Contact') throw new Error('QUERY_TIMEOUT');
        return rows.Case;
      },
    });

    expect(said).toEqual({
      Contact: { lookupsUnread: 'QUERY_TIMEOUT' },
      Case: { lookupsNotCarried: [{ field: 'OwnerId', records: 1 }] },
    });
    expect(log).toHaveBeenCalledWith('Contact: its lookups could not be read: QUERY_TIMEOUT');
  });

  describe('of the relations of emails', () => {
    const relation = (n: number, to: string): Row => ({
      Id: id('0CZ', n),
      EmailMessageId: id('02s', 1),
      RelationId: to,
    });
    const rows = {
      Account: accounts,
      Contact: contacts.slice(0, 1),
      EmailMessage: [{ Id: id('02s', 1) }],
      EmailMessageRelation: [
        relation(1, id('003', 1)),
        relation(2, id('003', 5)),
        relation(3, id('003', 6)),
        relation(4, USER),
      ],
    };

    it('counts those tied to nobody the clone copies nor the target holds, which it does not send', async () => {
      // One contact outside the clone is in the target, under the same id.
      const { said, query } = await preview(rows, {}, [id('003', 6), id('003', 8)]);

      // None is said to go without whom it names.
      expect(said).toEqual({ EmailMessageRelation: { relationsNotSent: { rows: 2, untied: 2 } } });
      expect(query.mock.calls.flat()).toContain(
        `SELECT Id FROM Contact WHERE Id IN ('${id('003', 5)}', '${id('003', 6)}')`,
      );
    });

    it('counts one of a contact the clone holds back, whatever the target holds under its id', async () => {
      const { said } = await preview(
        { ...rows, Account: [], EmailMessageRelation: rows.EmailMessageRelation.slice(0, 1) },
        {},
        [id('003', 1), id('003', 8)],
      );

      expect(said['EmailMessageRelation']).toEqual({ relationsNotSent: { rows: 1, untied: 1 } });
    });

    it('counts every one where the target takes no lookup at whom it names, as the platform writes them', async () => {
      const describes = new Map(
        Object.entries({
          ...DESCRIBED,
          EmailMessageRelation: { fields: [DESCRIBED.EmailMessageRelation.fields[0]] },
        }),
      );
      const { said } = await preview(rows, {
        describes: { source: new Map(Object.entries(DESCRIBED)), target: describes },
      });

      expect(said['EmailMessageRelation']).toEqual({ relationsNotSent: { rows: 4, untied: 0 } });
    });

    it('counts none where the contacts of the clone could not be read: whom they name is not known', async () => {
      const { said } = await preview(rows, {
        rowsOf: async (name) => {
          if (name === 'Contact') throw new Error('QUERY_TIMEOUT');
          return rows[name as keyof typeof rows];
        },
      });

      expect(said['EmailMessageRelation']).toBeUndefined();
    });
  });
});
