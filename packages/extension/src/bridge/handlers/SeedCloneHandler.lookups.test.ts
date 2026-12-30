/**
 * "Copy records from another org" of records that name one the copy leaves
 * out, into an org that shares no id with the source: the real reader between
 * two fake orgs, the target refusing a lookup as Salesforce does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult, ClonePreviewResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

/** The records written to the target org. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  limitSmallerCallsBy: vi.fn(),
  limitCost: vi.fn(),
}));
vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { inboundRequest } from '../../test/mockFactories.js';

type Row = Record<string, unknown>;

const field = (name: string, type = 'string', nillable = true) => ({
  name,
  type,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  filterable: true,
  nillable,
});
const lookup = (name: string, referenceTo: string[], nillable = true) => ({
  ...field(name, 'reference', nillable),
  referenceTo,
});
const ID = field('Id', 'id', false);
/** Both orgs describe the objects alike. */
const FIELDS: Record<string, Array<ReturnType<typeof field> & { referenceTo?: string[] }>> = {
  Account: [ID, field('Name'), lookup('ParentId', ['Account'])],
  Contact: [ID, field('LastName'), lookup('AccountId', ['Account'])],
  Case: [
    ID,
    field('Subject'),
    lookup('ContactId', ['Contact']),
    lookup('AccountId', ['Account']),
    lookup('OwnerId', ['Group', 'User'], false),
  ],
  CaseMilestone__c: [ID, field('Name'), lookup('Case__c', ['Case'], false)],
  Product2: [ID, field('Name')],
  PricebookEntry: [
    ID,
    field('UnitPrice', 'double', false),
    lookup('Pricebook2Id', ['Pricebook2'], false),
    lookup('Product2Id', ['Product2'], false),
  ],
};
const PREFIXES: Record<string, string> = {
  Account: '001',
  Contact: '003',
  Case: '500',
  CaseMilestone__c: 'a01',
  Product2: '01t',
  Pricebook2: '01s',
  PricebookEntry: '01u',
};
const id = (objectApiName: string, n: number): string =>
  `${PREFIXES[objectApiName]}SRC00000000${n}AAA`;
const SOURCE_USER = '005SRC000000001AAA';

/** The records of the source: a case of a contact, one of its account alone, and what hangs from each. */
const ROWS: Record<string, Row[]> = {
  Account: [
    { Id: id('Account', 1), Name: 'Holding', ParentId: null },
    { Id: id('Account', 2), Name: 'Branch', ParentId: id('Account', 1) },
  ],
  Contact: [{ Id: id('Contact', 1), LastName: 'Kim', AccountId: id('Account', 1) }],
  Case: [
    {
      Id: id('Case', 1),
      Subject: 'One',
      ContactId: id('Contact', 1),
      AccountId: id('Account', 1),
      OwnerId: SOURCE_USER,
    },
    {
      Id: id('Case', 2),
      Subject: 'Two',
      ContactId: null,
      AccountId: id('Account', 2),
      OwnerId: SOURCE_USER,
    },
  ],
  CaseMilestone__c: [
    { Id: id('CaseMilestone__c', 1), Name: 'First answer', Case__c: id('Case', 1) },
    { Id: id('CaseMilestone__c', 2), Name: 'Closing', Case__c: id('Case', 2) },
  ],
  Product2: [{ Id: id('Product2', 1), Name: 'Boiler' }],
  // Every org has one standard price book, under an id of its own.
  Pricebook2: [{ Id: id('Pricebook2', 1), IsStandard: true }],
  PricebookEntry: [1, 2].map((n) => ({
    Id: id('PricebookEntry', n),
    UnitPrice: 10,
    Pricebook2Id: id('Pricebook2', n),
    Product2Id: id('Product2', 1),
  })),
};

describe('SeedCloneHandler — lookups at a record the target does not hold', () => {
  let deps: HandlerDeps;
  /** The records of the target, by object. */
  let held: Record<string, Row[]>;
  /** The accounts the target refuses, by name. */
  let refusedAccounts: string[];
  /** A statement of either org refused, if any. */
  let refuses: RegExp | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    held = {};
    refusedAccounts = [];
    refuses = undefined;
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId) =>
        ({
          describe: async (name: string) => ({
            keyPrefix: PREFIXES[name],
            createable: true,
            fields: FIELDS[name],
            recordTypeInfos: [],
            childRelationships: [],
          }),
          describeGlobal: async () => ({
            sobjects: Object.entries(PREFIXES).map(([name, keyPrefix]) => ({ name, keyPrefix })),
          }),
          query: async (soql: string) => {
            if (refuses?.test(soql)) throw new Error('QUERY_TIMEOUT');
            const statement = parseSoql(soql);
            const rows = (orgId === 'src-org' ? ROWS : held)[statement.object] ?? [];
            const records = selectFrom(rows, statement).map((row) =>
              Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name]])),
            );
            return { records, totalSize: records.length, done: true };
          },
          sobject: () => ({
            update: async (rows: Row[]) => rows.map((row) => ({ id: row['Id'], success: true })),
          }),
          limitInfo: undefined,
        }) as unknown as Awaited<ReturnType<typeof getJsforceConnection>>,
    );
    writer.insert.mockImplementation(async (name: string, rows: Row[]) =>
      rows.map((row) => {
        const refused = (error: string) => ({ id: '', success: false, errors: [error] });
        if (name === 'Account' && refusedAccounts.includes(String(row['Name']))) {
          return refused('FIELD_CUSTOM_VALIDATION_EXCEPTION: no such account');
        }
        for (const { name: at, referenceTo } of FIELDS[name]) {
          const value = row[at];
          if (!referenceTo || value === undefined || value === null) continue;
          if (referenceTo.some((of) => held[of]?.some((record) => record['Id'] === value)))
            continue;
          return refused(
            `INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: insufficient access rights on cross-reference id: ${String(value)}`,
          );
        }
        const made = `${PREFIXES[name]}TGT00000000${(held[name] ?? []).length + 1}AAA`;
        (held[name] ??= []).push({ ...row, Id: made });
        return { id: made, success: true, errors: [] };
      }),
    );
    let at = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn() },
      orgRegistry: {},
      configStore: { get: vi.fn(), set: vi.fn() },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      nextId: () => String(++at),
    } as unknown as HandlerDeps;
  });

  const posted = <T>(type: string): T => {
    const message = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([each]) => each as BaseMessage & { payload: T })
      .find((each) => each.type === type);
    if (!message) throw new Error(`no ${type} posted`);
    return message.payload;
  };

  /** The preview of a copy of these objects, then its run. */
  async function clone(...objects: Array<string | [objectApiName: string, whereClause: string]>) {
    const handler = new SeedCloneHandler(deps);
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: objects.map((object) =>
        typeof object === 'string'
          ? { objectApiName: object }
          : { objectApiName: object[0], whereClause: object[1] },
      ),
    };
    const ask = (type: string, over: object = {}) =>
      handler.handle(
        inboundRequest({
          id: `msg-${type}`,
          type,
          timestamp: 1,
          payload: { ...payload, ...over },
        } as BaseMessage),
      );
    await ask('seed:clone:preview');
    await ask('seed:clone:execute', { previewId: 'msg-seed:clone:preview' });
    const { objects: planned } = posted<ClonePreviewResult>('seed:clone:preview:response');
    const result = posted<CloneExecutionResult>('seed:clone:execute:response');
    return {
      planned: (name: string) => planned.find((o) => o.objectApiName === name),
      ran: (name: string) => result.objectResults.find((o) => o.objectApiName === name),
      result,
    };
  }

  it('writes a case without the contact the copy leaves out, and says so before Execute as after', async () => {
    const { planned, ran, result } = await clone('Account', 'Case');

    expect(held['Case'].map(({ Subject, ContactId }) => [Subject, ContactId])).toEqual([
      ['One', undefined],
      ['Two', null],
    ]);
    expect(held['Case'].every(({ AccountId }) => String(AccountId).startsWith('001TGT'))).toBe(
      true,
    );
    // The results tell what the platform filled from what stays empty.
    expect(ran('Case')).toMatchObject({
      lookupsNotCarried: [{ field: 'OwnerId', records: 2 }],
      lookupsLeftEmpty: [{ field: 'ContactId', records: 1, why: 'notInTarget' }],
    });
    expect(planned('Case')).toMatchObject({
      recordCount: 2,
      lookupsNotCarried: [
        { field: 'ContactId', records: 1 },
        { field: 'OwnerId', records: 2 },
      ],
    });
    expect(planned('Case')).not.toHaveProperty('heldForLookups');
    // The parent of an account of the copy is the second pass's to fill.
    expect(planned('Account')).not.toHaveProperty('lookupsNotCarried');
    expect(result.status).toBe('success');
  });

  it('does not send a record that belongs to one neither org gives the clone, and counts it before Execute', async () => {
    held['Account'] = [{ Id: id('Account', 1) }];

    const { planned, ran } = await clone(['Case', "Subject = 'One'"], 'CaseMilestone__c');

    expect(writer.insert.mock.calls.map(([name, rows]) => [name, rows.length])).toEqual([
      ['Case', 1],
      ['CaseMilestone__c', 1],
    ]);
    expect(ran('CaseMilestone__c')).toMatchObject({
      sourceCount: 2,
      insertedCount: 1,
      failedCount: 1,
      errors: [
        {
          sourceId: id('CaseMilestone__c', 2),
          message: expect.stringMatching(/^PARENT_OUTSIDE_RUN: .*\[Case__c\]$/),
        },
      ],
    });
    expect(planned('CaseMilestone__c')).toMatchObject({
      recordCount: 1,
      heldForLookups: [{ field: 'Case__c', of: 'Case', why: 'outside', records: 1 }],
    });
  });

  it('does not send what hangs from a record the target refused, and says of which lookup', async () => {
    refusedAccounts = ['Branch'];

    const { ran } = await clone('Account', 'Case', 'CaseMilestone__c');

    // The case under the refused account, then what hangs from that case.
    const refused = (object: string, n: number, field: string) => [
      expect.objectContaining({
        sourceId: id(object, n),
        message: expect.stringMatching(new RegExp(`^PARENT_REFUSED: .*\\[${field}\\]$`)),
      }),
    ];
    expect(ran('Case')?.errors).toEqual(refused('Case', 2, 'AccountId'));
    expect(ran('CaseMilestone__c')?.errors).toEqual(refused('CaseMilestone__c', 2, 'Case__c'));
    expect(held['Case'].map(({ Subject }) => Subject)).toEqual(['One']);
  });

  it('takes the standard price book for the one the target has, and holds back the price of another', async () => {
    held['Pricebook2'] = [{ Id: '01sTGT000000001AAA', IsStandard: true }];

    const { planned, ran } = await clone('Product2', 'PricebookEntry');

    expect(planned('PricebookEntry')).toMatchObject({
      recordCount: 1,
      heldForLookups: [{ field: 'Pricebook2Id', of: 'Pricebook2', why: 'outside', records: 1 }],
    });
    expect(ran('PricebookEntry')).toMatchObject({ insertedCount: 1, failedCount: 1 });
    expect(held['PricebookEntry'][0]).toMatchObject({ Pricebook2Id: '01sTGT000000001AAA' });
  });

  it('leaves as read a lookup at a record the target holds under the same id', async () => {
    held['Contact'] = [{ Id: id('Contact', 1) }];
    held['User'] = [{ Id: SOURCE_USER }];

    const { planned, ran } = await clone('Account', 'Case');

    expect(held['Case'][0]).toMatchObject({ ContactId: id('Contact', 1), OwnerId: SOURCE_USER });
    expect(ran('Case')).not.toHaveProperty('lookupsNotCarried');
    expect(planned('Case')).not.toHaveProperty('lookupsNotCarried');
  });

  it('says before Execute what it could not read of them, and asks all the same as it writes', async () => {
    refuses = /^SELECT Id, ContactId/;

    const { planned, ran } = await clone('Account', 'Case');

    expect(planned('Case')).toMatchObject({ recordCount: 2, lookupsUnread: 'QUERY_TIMEOUT' });
    expect(ran('Case')?.insertedCount).toBe(2);
  });
});
