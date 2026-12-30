import { describe, expect, it, vi } from 'vitest';
import type { AutopilotEdge, AutopilotPlanRequiredFields } from '@sandforge/shared';
import { describeOf, type LargeOrgField, type LargeOrgRow } from '../../test/largeOrg';
import { fitConnection, fitOrg } from '../../test/fitOrg';
import type { ObjectDescribeResult } from './SchemaScanner.js';
import {
  readRequiredInTarget,
  requiredInTargetLines,
  writtenWithout,
  type RequiredFieldsPlan,
  type RequiredFieldsReads,
  type TargetField,
} from './requiredInTarget.js';
import { ROWS_READ_AHEAD } from './planRows.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ONLY: TargetField = {
  name: 'Target_Only__c',
  type: 'string',
  createable: true,
  nillable: false,
  defaultedOnCreate: false,
};
const edge = (from: string, to: string, fieldApiName: string): AutopilotEdge => ({
  from,
  to,
  fieldApiName,
  relationshipType: 'lookup',
  required: false,
});

/** A plan over `rows`, each object in a wave of its own, in the order given, and its source. */
function planOf(
  rows: Record<string, LargeOrgRow[]>,
  edges: AutopilotEdge[],
  over: Partial<RequiredFieldsPlan['scan']> & {
    rules?: RequiredFieldsPlan['rules'];
    /** The fields its accounts have beside. */
    has?: LargeOrgField[];
  } = {},
) {
  const { rules = [], has = [], ...scan } = over;
  const org = fitOrg(rows);
  org.objects.get('Account')?.fields.push(...has);
  const source = fitConnection(org);
  const names = Object.keys(rows);
  const of: RequiredFieldsPlan = {
    plan: { waves: names.map((name, order) => ({ order, objects: [name], dependsOn: [] })) },
    graph: { edges },
    scan: {
      objectDescribes: new Map(
        names.map((name) => [name, describeOf(org, name) as ObjectDescribeResult]),
      ),
      recordCounts: new Map(names.map((name) => [name, rows[name].length])),
      parentIds: new Map(),
      personAccounts: new Map(),
      scope: {
        selected: names,
        maxDepth: 5,
        maxObjects: 50,
        parents: [],
        leftEmpty: [],
        standardNeeded: [],
      } as unknown as RequiredFieldsPlan['scan']['scope'],
      ...scan,
    },
    rules,
  };
  return { of, source };
}

/** What a plan says, its target requiring what `requires` lists. */
async function read(
  { of, source }: ReturnType<typeof planOf>,
  requires: Record<string, TargetField[]>,
  picklists?: RequiredFieldsReads['picklists'],
) {
  return readRequiredInTarget(
    {
      targetFields: async (name) => requires[name] ?? [],
      source: source.conn,
      ...(picklists ? { picklists } : {}),
    },
    of,
  );
}

const ACCOUNTS: LargeOrgRow[] = [1, 2, 3].map((n) => ({ Id: id('001', n), Name: `A${n}` }));

describe('readRequiredInTarget', () => {
  it('asks the source nothing of a plan whose target requires no more', async () => {
    const org = planOf({ Account: ACCOUNTS }, []);
    // As a real org describes the name of an account: never empty.
    const [name] = org.of.scan.objectDescribes
      .get('Account')!
      .fields.filter((field) => field.name === 'Name');
    name.nillable = false;

    const { list, requests } = await read(org, {
      Account: [
        { ...ONLY, name: 'Name' },
        { ...ONLY, nillable: true },
        { ...ONLY, createable: false },
        { ...ONLY, defaultedOnCreate: true },
      ],
    });

    expect(list).toEqual({ fields: [], heldBack: [] });
    expect(requests).toBe(0);
    expect(org.source.total()).toBe(0);
    expect(requiredInTargetLines(list, 'TGT')).toEqual([]);
  });

  it('counts whole an object the target refuses, asking nothing more when nothing hangs from it', async () => {
    const org = planOf({ Account: ACCOUNTS }, [edge('Account', 'Account', 'ParentId')]);

    const { list, requests } = await read(org, { Account: [ONLY] });

    expect(list.heldBack).toEqual([{ objectApiName: 'Account', records: 3 }]);
    expect(requests).toBe(0);
  });

  it.each([
    ['reads it in clear', true, [], []],
    ['reads it masked, and the run leaves the mask out', false, [], ['notInSource']],
    ['reads it masked, and the framework makes a value up', false, ['fake'], []],
  ] as const)(
    'says of an encrypted field the target requires, its source user: %s',
    async (_what, views, methods, reasons) => {
      const secret = {
        name: 'Secret__c',
        type: 'encryptedstring',
        nillable: false,
        referenceTo: [],
      } as unknown as LargeOrgField;
      const org = planOf({ Account: ACCOUNTS.map((row) => ({ ...row, Secret__c: '***' })) }, [], {
        has: [secret],
        rules: methods.map((method) => ({
          objectApiName: 'Account',
          fieldApiName: 'Secret__c',
          method,
        })),
      });
      const asked: string[] = [];
      const { query } = org.source.conn;
      org.source.conn.query = async (soql) => {
        if (!soql.includes('UserPermissionAccess')) return query(soql);
        asked.push(soql);
        return { done: true, totalSize: 1, records: [{ PermissionsViewEncryptedData: views }] };
      };

      const { list, requests } = await read(org, {
        Account: [{ ...ONLY, name: 'Secret__c', type: 'encryptedstring' }],
      });

      expect(list.fields.map(({ field, reason }) => [field, reason])).toEqual(
        reasons.map((reason) => ['Secret__c', reason]),
      );
      expect(list.heldBack).toEqual(
        reasons.map(() => ({ objectApiName: 'Account', records: ACCOUNTS.length })),
      );
      // Asked once of a run that reads such a field, and counted.
      expect(asked).toHaveLength(methods.length > 0 ? 0 : 1);
      expect(requests).toBe(org.source.total() + asked.length);
    },
  );

  it('names a field the framework empties, but one it makes up for a source that requires it', async () => {
    const held = { ParentId: id('001', 1), Territory__c: id('a01', 1) };
    const org = planOf({ Account: ACCOUNTS.map((row) => ({ ...row, ...held })) }, [], {
      rules: [
        { objectApiName: 'Account', fieldApiName: 'Name', method: 'nullify' },
        { objectApiName: 'Account', fieldApiName: 'ParentId', method: 'nullify', required: true },
        { objectApiName: 'Account', fieldApiName: 'Territory__c', method: 'fake' },
      ],
    });

    const { list } = await read(org, {
      Account: ['Name', 'ParentId', 'Territory__c'].map((name) => ({ ...ONLY, name })),
    });

    expect(list.fields.map(({ field, reason }) => [field, reason])).toEqual([['Name', 'emptied']]);
    expect(requiredInTargetLines(list, 'TGT')[1]).toBe(
      '  Account.Name (string): the framework empties it',
    );
  });

  it('names no picklist the framework empties, which takes a value of its list, unless the target lists none', async () => {
    const lists = ['Gender__c', 'Country__c', 'Region__c'];
    const org = planOf(
      { Account: ACCOUNTS.map((row) => ({ ...row, Gender__c: 'F', Country__c: 'FR' })) },
      [],
      {
        has: lists.map(
          (name) =>
            ({
              name,
              type: 'picklist',
              nillable: true,
              referenceTo: [],
            }) as unknown as LargeOrgField,
        ),
        rules: lists.map((fieldApiName) => ({
          objectApiName: 'Account',
          fieldApiName,
          method: 'nullify',
        })),
      },
    );
    const listed = (
      name: string,
      ...picklistValues: Array<{ value: string; active: boolean }>
    ) => ({
      ...ONLY,
      name,
      type: 'picklist',
      picklistValues,
    });

    const { list } = await read(org, {
      Account: [
        listed('Gender__c', { value: 'X', active: true }),
        listed('Country__c', { value: 'FR', active: false }),
        listed('Region__c'),
      ],
    });

    expect(list.fields.map(({ field, reason }) => [field, reason])).toEqual([
      ['Country__c', 'emptied'],
      ['Region__c', 'emptied'],
    ]);
  });

  it('names a lookup the target requires at an object written later, which requires its own record first', async () => {
    const lookup = (name: string): TargetField => ({ ...ONLY, name, type: 'reference' });
    const rows = {
      Account: ACCOUNTS.map((row, i) => ({ ...row, Primary_Contact__c: id('003', i + 1) })),
      Contact: ACCOUNTS.map(({ Id }, i) => ({ Id: id('003', i + 1), AccountId: Id })),
    };
    const edges = [
      edge('Contact', 'Account', 'Primary_Contact__c'),
      edge('Account', 'Contact', 'AccountId'),
      edge('Account', 'Account', 'ParentId'),
    ];
    const bothWays = { Account: [lookup('Primary_Contact__c')], Contact: [lookup('AccountId')] };

    const org = planOf(rows, edges);
    const { list, requests } = await read(org, bothWays);

    expect(list.fields).toEqual([
      {
        objectApiName: 'Account',
        field: 'Primary_Contact__c',
        type: 'reference',
        reason: 'requiredCycle',
        records: 3,
      },
    ]);
    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 3 },
      { objectApiName: 'Contact', records: 3, under: ['Account'] },
    ]);
    // The contacts with no account counted, then the account of each.
    expect(requests).toBe(2);
    expect(requiredInTargetLines(list, 'TGT')[1]).toBe(
      '  Account.Primary_Contact__c (reference): the records it names cannot go in before: the ' +
        'target requires a lookup the other way too, and no order writes both',
    );

    // Required one way, the contacts are written first, or the accounts: every record goes in.
    const contactsFirst = planOf({ Contact: rows.Contact, Account: rows.Account }, edges);
    for (const [plan, requires] of [
      [contactsFirst, { Account: bothWays.Account }],
      [org, { Contact: bothWays.Contact }],
    ] as const) {
      expect((await read(plan, requires)).list).toEqual({ fields: [], heldBack: [] });
    }
  });

  it('takes a lookup at several objects for the one whose prefix its id has', async () => {
    const { list } = await read(
      planOf(
        {
          Account: ACCOUNTS,
          Task: [
            { Id: id('00T', 1), WhatId: id('001', 1) },
            { Id: id('00T', 2), WhatId: id('006', 1) },
          ],
        },
        [edge('Account', 'Task', 'WhatId')],
      ),
      { Account: [ONLY] },
    );

    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 3 },
      { objectApiName: 'Task', records: 1, under: ['Account'] },
    ]);
  });

  it('holds back nothing under a record of a table cut short that the run does not copy', async () => {
    // Two of the accounts are copied: the contact of the third goes, its lookup left empty.
    const rows = {
      Account: ACCOUNTS.slice(0, 2),
      Contact: ACCOUNTS.map(({ Id }, i) => ({ Id: id('003', i + 1), AccountId: Id })),
    };
    const org = planOf(rows, [edge('Account', 'Contact', 'AccountId')]);
    const scope = {
      ...org.of.scan.scope,
      cutShort: [{ objectApiName: 'Account', copied: 2, records: 3 }],
    } as unknown as RequiredFieldsPlan['scan']['scope'];
    org.of = { ...org.of, scan: { ...org.of.scan, scope } };

    const { list, requests } = await read(org, { Account: [ONLY] });

    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 2 },
      { objectApiName: 'Contact', records: 2, under: ['Account'] },
    ]);
    expect(requests).toBe(2);
  });

  it('reads by their ids the records of an object read by id, two hundred a request', async () => {
    const licences = Array.from({ length: 250 }, (_, i) => ({
      Id: id('a03', i + 1),
      Account__c: id('001', 1 + (i % 3)),
    }));
    const org = planOf(
      { Account: ACCOUNTS, Licence__c: licences },
      [edge('Account', 'Licence__c', 'Account__c')],
      {
        parentIds: new Map([
          ['Account', [id('001', 1)]],
          ['Licence__c', licences.map(({ Id }) => Id)],
        ]),
        recordCounts: new Map([
          ['Account', 1],
          ['Licence__c', 250],
        ]),
      },
    );

    const { list, requests } = await read(org, { Account: [ONLY] });

    // Under the one account copied: the others are no record of the run.
    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 1 },
      { objectApiName: 'Licence__c', records: 84, under: ['Account'] },
    ]);
    expect(requests).toBe(2);
  });

  it('holds a person account’s field to the person accounts, and what is under them', async () => {
    const accounts: LargeOrgRow[] = ACCOUNTS.map((row, i) => ({
      ...row,
      IsPersonAccount: i === 0,
    }));
    const rows = {
      Account: accounts,
      Case: accounts.map(({ Id }, i) => ({ Id: id('500', i + 1), AccountId: Id })),
    };
    const edges = [edge('Account', 'Case', 'AccountId')];
    const field = { ...ONLY, name: 'Target_Only__pc' };

    const { list } = await read(
      planOf(rows, edges, { personAccounts: new Map([['Account', 1]]) }),
      { Account: [field] },
    );
    expect(list.fields).toEqual([
      {
        objectApiName: 'Account',
        field: 'Target_Only__pc',
        type: 'string',
        reason: 'notInSource',
        records: 1,
        personAccountsOnly: true,
      },
    ]);
    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 1 },
      { objectApiName: 'Case', records: 1, under: ['Account'] },
    ]);
    expect(requiredInTargetLines(list, 'TGT')[1]).toContain(
      'Account.Target_Only__pc (string), of person accounts: ',
    );

    // A source that copies none asks nothing: a company's account goes without it.
    const companies = await read(planOf(rows, edges), { Account: [field] });
    expect(companies.list.fields).toEqual([]);

    // Which accounts are persons' not read, as many as the scan counted stay out all the same.
    const unread = planOf(rows, edges, { personAccounts: new Map([['Account', 1]]) });
    unread.source.conn.query = async () => {
      throw new Error('QUERY_TIMEOUT');
    };
    const { list: least } = await read(unread, { Account: [field] });
    expect(least.heldBack).toEqual([
      { objectApiName: 'Account', records: 3, atLeast: 1 },
      { objectApiName: 'Case', records: 3, atLeast: 0, under: ['Account'] },
    ]);
  });

  it('counts whole, and says so, an object whose lookups it could not read', async () => {
    const rows = {
      Account: ACCOUNTS,
      Contact: ACCOUNTS.map(({ Id }, i) => ({
        Id: id('003', i + 1),
        AccountId: i === 0 ? Id : null,
      })),
      Case: [{ Id: id('500', 1), ContactId: id('003', 3) }],
    };
    const org = planOf(rows, [
      edge('Account', 'Contact', 'AccountId'),
      edge('Contact', 'Case', 'ContactId'),
    ]);
    const { query } = org.source.conn;
    org.source.conn.query = async (soql) => {
      if (soql.includes('FROM Contact')) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    };

    const { list } = await read(org, { Account: [ONLY] });

    // One contact alone names a refused account, and the case names another: none is sure.
    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 3 },
      { objectApiName: 'Contact', records: 3, atLeast: 0, under: ['Account'] },
      { objectApiName: 'Case', records: 1, atLeast: 0, under: ['Contact'] },
    ]);
    expect(list.notCounted).toEqual([{ objectApiName: 'Contact', why: 'QUERY_TIMEOUT' }]);
    expect(requiredInTargetLines(list, 'TGT')).toContain(
      '  the records of Contact were not read (QUERY_TIMEOUT): of them, and of those that name ' +
        'one, the count is the most that may stay out',
    );
  });

  it('counts for sure, under records it could not read, those that name one refused all the same', async () => {
    const rows = {
      Account: ACCOUNTS,
      Contact: [{ Id: id('003', 1), AccountId: null }],
      Case: [
        { Id: id('500', 1), AccountId: id('001', 1), ContactId: null },
        { Id: id('500', 2), AccountId: null, ContactId: id('003', 1) },
        { Id: id('500', 3), AccountId: null, ContactId: null },
      ],
    };
    const org = planOf(rows, [
      edge('Account', 'Contact', 'AccountId'),
      edge('Account', 'Case', 'AccountId'),
      edge('Contact', 'Case', 'ContactId'),
    ]);
    const { query } = org.source.conn;
    org.source.conn.query = async (soql) => {
      if (soql.includes('FROM Contact')) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    };

    const { list } = await read(org, { Account: [ONLY] });

    expect(list.heldBack[2]).toEqual({
      objectApiName: 'Case',
      records: 2,
      atLeast: 1,
      under: ['Account', 'Contact'],
    });
  });

  it('is sure of no record under those of a table cut short whose ids it could not read', async () => {
    // The third account is past the cut: its contact goes, and which two are copied is not known.
    const rows = {
      Account: ACCOUNTS.slice(0, 2),
      Contact: ACCOUNTS.map(({ Id }, i) => ({ Id: id('003', i + 1), AccountId: Id })),
    };
    const org = planOf(rows, [edge('Account', 'Contact', 'AccountId')]);
    const scope = {
      ...org.of.scan.scope,
      cutShort: [{ objectApiName: 'Account', copied: 2, records: 3 }],
    } as unknown as RequiredFieldsPlan['scan']['scope'];
    org.of = { ...org.of, scan: { ...org.of.scan, scope } };
    const { query } = org.source.conn;
    org.source.conn.query = async (soql) => {
      if (soql.includes('FROM Account')) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    };

    const { list } = await read(org, { Account: [ONLY] });

    // The accounts are refused for a field of their own, whichever they are.
    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 2 },
      { objectApiName: 'Contact', records: 3, atLeast: 0, under: ['Account'] },
    ]);
    expect(list.notCounted).toEqual([{ objectApiName: 'Account', why: 'QUERY_TIMEOUT' }]);
  });

  it('reads no table past its bound, counted whole', async () => {
    const org = planOf(
      { Account: ACCOUNTS, Contact: [{ Id: id('003', 1), AccountId: id('001', 1) }] },
      [edge('Account', 'Contact', 'AccountId')],
      {
        recordCounts: new Map([
          ['Account', 3],
          ['Contact', ROWS_READ_AHEAD + 1],
        ]),
      },
    );

    const { list, requests } = await read(org, { Account: [ONLY] });

    expect(requests).toBe(0);
    expect(list.heldBack[1]).toMatchObject({ records: ROWS_READ_AHEAD + 1, atLeast: 0 });
    expect(list.notCounted?.[0].why).toContain('more than the 50000 read for it');
  });

  it('leaves out the records that hold no value in a field the source has too, and those under them alone', async () => {
    const rows = {
      Account: ACCOUNTS.map((row, i) => ({ ...row, Territory__c: i === 1 ? null : id('a01', 1) })),
      Contact: ACCOUNTS.map(({ Id }, i) => ({ Id: id('003', i + 1), AccountId: Id })),
    };
    const org = planOf(rows, [edge('Account', 'Contact', 'AccountId')]);
    const field = { ...ONLY, name: 'Territory__c', type: 'reference' };

    const { list, requests } = await read(org, { Account: [field] });

    expect(list).toEqual({
      fields: [
        {
          objectApiName: 'Account',
          field: 'Territory__c',
          type: 'reference',
          reason: 'emptyInSource',
          records: 1,
        },
      ],
      heldBack: [
        { objectApiName: 'Account', records: 1 },
        { objectApiName: 'Contact', records: 1, under: ['Account'] },
      ],
    });
    // The count, the id of the one counted, and the lookups of the contacts.
    expect(requests).toBe(3);
    expect(requests).toBe(org.source.total());

    // Held by every record, the field costs its count, and nothing is said of it.
    const held = planOf(
      { ...rows, Account: rows.Account.map((row) => ({ ...row, Territory__c: id('a01', 1) })) },
      [edge('Account', 'Contact', 'AccountId')],
    );
    expect(await read(held, { Account: [field] })).toMatchObject({
      list: { fields: [], heldBack: [] },
      requests: 1,
    });
  });

  it('counts once a record two fields leave out, one empty and one whose value the list does not take', async () => {
    const tier = { ...ONLY, name: 'Tier__c', type: 'picklist' };
    const rows = {
      Account: [
        { Id: id('001', 1), Name: null, Tier__c: 'Gone' },
        { Id: id('001', 2), Name: 'A2', Tier__c: 'Gone' },
      ],
    };

    const { list } = await read(
      planOf(rows, [], {
        has: [{ ...tier, nillable: true, referenceTo: [] } as unknown as LargeOrgField],
      }),
      {
        Account: [
          { ...ONLY, name: 'Name' },
          { ...tier, restrictedPicklist: true, picklistValues: [] },
        ],
      },
      {},
    );

    expect(list.fields.map(({ field, reason, records }) => [field, reason, records])).toEqual([
      ['Name', 'emptyInSource', 1],
      ['Tier__c', 'valueNotInTarget', 2],
    ]);
    // The first is refused for both, and is one record of the two.
    expect(list.heldBack).toEqual([{ objectApiName: 'Account', records: 2 }]);
  });

  it('says the most and the least where which records leave the field empty could not be read', async () => {
    const rows = {
      Account: ACCOUNTS.map((row) => ({ ...row, Territory__c: null })),
      Contact: ACCOUNTS.map(({ Id }, i) => ({ Id: id('003', i + 1), AccountId: Id })),
    };
    const org = planOf(rows, [edge('Account', 'Contact', 'AccountId')], {
      recordCounts: new Map([
        ['Account', 5],
        ['Contact', 3],
      ]),
    });
    const { query } = org.source.conn;
    org.source.conn.query = async (soql) => {
      if (soql.includes('FROM Account') && !soql.includes('COUNT()')) {
        throw new Error('QUERY_TIMEOUT');
      }
      return query(soql);
    };

    const { list } = await read(org, { Account: [{ ...ONLY, name: 'Territory__c' }] });

    // Counted, three leave it empty for sure: which ones is what was not read.
    expect(list.fields).toMatchObject([{ reason: 'emptyInSource', records: 3 }]);
    expect(list.heldBack).toEqual([
      { objectApiName: 'Account', records: 5, atLeast: 3 },
      { objectApiName: 'Contact', records: 3, atLeast: 0, under: ['Account'] },
    ]);
    expect(list.notCounted).toEqual([{ objectApiName: 'Account', why: 'QUERY_TIMEOUT' }]);

    // Not even counted: that a record leaves it empty is not said.
    org.source.conn.query = async (soql) => {
      if (soql.includes('FROM Account')) throw new Error('QUERY_TIMEOUT');
      return query(soql);
    };
    const { list: uncounted } = await read(org, {
      Account: [{ ...ONLY, name: 'Territory__c', type: 'reference' }],
    });
    expect(uncounted.fields).toMatchObject([{ reason: 'emptyNotRead', records: 5 }]);
    expect(uncounted.heldBack[0]).toEqual({ objectApiName: 'Account', records: 5, atLeast: 0 });
    expect(requiredInTargetLines(uncounted, 'TGT').slice(0, 2)).toEqual([
      'fields TGT requires that records of this run would go without: it refuses each of them, ' +
        'REQUIRED_FIELD_MISSING, and the run holds back the records that name one',
      '  Account.Territory__c (reference): the source has it too, and SandForge could not read ' +
        'which records leave it empty: 5 records at most',
    ]);
  });

  it('says the objects the target would not describe, whatever the others require', async () => {
    const { of, source } = planOf({ Account: ACCOUNTS, Contact: [{ Id: id('003', 1) }] }, []);
    const targetFields = vi.fn(async (name: string) => {
      if (name === 'Account') throw new Error('INSUFFICIENT_ACCESS');
      return [ONLY];
    });

    const { list } = await readRequiredInTarget({ targetFields, source: source.conn }, of);

    expect(list.notRead).toEqual([{ objectApiName: 'Account', why: 'INSUFFICIENT_ACCESS' }]);
    expect(list.heldBack).toEqual([{ objectApiName: 'Contact', records: 1 }]);
    expect(requiredInTargetLines(list, 'TGT').at(-1)).toBe(
      'fields TGT requires of Account: not told, it would not describe it (INSUFFICIENT_ACCESS)',
    );
  });
});

describe('writtenWithout', () => {
  it('takes the records left out off what a plan writes, never below none', () => {
    const list = {
      fields: [],
      heldBack: [
        { objectApiName: 'Account', records: 3 },
        { objectApiName: 'Contact', records: 1, under: ['Account'] },
      ],
    } satisfies AutopilotPlanRequiredFields;
    const objects = [
      { objectApiName: 'Account', rows: 2 },
      { objectApiName: 'Contact', rows: 5 },
      { objectApiName: 'Case', rows: 1 },
    ];

    expect(writtenWithout(objects, list)).toEqual({
      objects: [
        { objectApiName: 'Account', count: 0 },
        { objectApiName: 'Contact', count: 4 },
        { objectApiName: 'Case', count: 1 },
      ],
      leftOut: 3,
    });
    expect(writtenWithout(objects, undefined).leftOut).toBe(0);
  });

  it('gives the least and the most a plan writes where what it holds back is not known', () => {
    const objects = [
      { objectApiName: 'Account', rows: 2 },
      { objectApiName: 'Contact', rows: 5 },
      { objectApiName: 'Case', rows: 4 },
    ];

    expect(
      writtenWithout(objects, {
        heldBack: [
          { objectApiName: 'Account', records: 2 },
          { objectApiName: 'Contact', records: 5, atLeast: 0, under: ['Account'] },
          { objectApiName: 'Case', records: 3, atLeast: 1, under: ['Account', 'Contact'] },
        ],
        notCounted: [{ objectApiName: 'Contact', why: 'QUERY_TIMEOUT' }],
      }),
    ).toEqual({
      objects: [
        { objectApiName: 'Account', count: 0 },
        { objectApiName: 'Contact', count: 0 },
        { objectApiName: 'Case', count: 1 },
      ],
      leftOut: 10,
      atBest: {
        objects: [
          { objectApiName: 'Account', count: 0 },
          { objectApiName: 'Contact', count: 5 },
          { objectApiName: 'Case', count: 3 },
        ],
        leftOut: 3,
        notRead: ['Contact'],
      },
    });
  });
});
