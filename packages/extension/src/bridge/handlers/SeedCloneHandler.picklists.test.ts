/**
 * "Copy records from another org" of accounts and their contacts into an org
 * whose restricted picklists do not hold every value of the source's: the
 * real reader between two fake orgs, the target refusing a record as
 * Salesforce does.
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

/** A field as an org describes it. */
interface Field {
  name: string;
  type: string;
  createable: boolean;
  updateable: boolean;
  filterable: boolean;
  nillable: boolean;
  referenceTo?: string[];
  restrictedPicklist?: boolean;
  picklistValues?: Array<{ value: string; active: boolean }>;
}

const field = (name: string, type = 'string', more: Partial<Field> = {}): Field => ({
  name,
  type,
  createable: true,
  updateable: true,
  filterable: true,
  nillable: true,
  ...more,
});
const list = (name: string, values: string[], more: Partial<Field> = {}): Field =>
  field(name, 'picklist', {
    restrictedPicklist: true,
    picklistValues: values.map((value) => ({ value, active: true })),
    ...more,
  });
const ID = field('Id', 'id', { createable: false, updateable: false, nillable: false });

/** The fields of an account in an org whose lists hold these values. */
const accountOf = (tiers: string[], zones: string[], tags: string[]) => [
  ID,
  field('Name'),
  list('Tier__c', tiers),
  list('Zone__c', zones, { nillable: false }),
  list('Tags__c', tags, { type: 'multipicklist' }),
  list('Rating', ['Hot'], { restrictedPicklist: false }),
];
const CONTACT = [
  ID,
  field('LastName'),
  field('AccountId', 'reference', { referenceTo: ['Account'] }),
];
const SOURCE: Record<string, Field[]> = {
  Account: accountOf(['Gold', 'Tin'], ['North', 'East'], ['A', 'Z']),
  Contact: CONTACT,
};
const TARGET: Record<string, Field[]> = {
  Account: accountOf(['Gold'], ['North', 'South'], ['A']),
  Contact: CONTACT,
};

const ROWS: Readonly<Record<string, readonly Row[]>> = {
  Account: [
    {
      Id: '001SRC000000001AAA',
      Name: 'All there',
      Tier__c: 'Gold',
      Zone__c: 'North',
      Tags__c: 'A',
      Rating: 'Lukewarm',
    },
    {
      Id: '001SRC000000002AAA',
      Name: 'None there',
      Tier__c: 'Tin',
      Zone__c: 'East',
      Tags__c: 'A;Z',
      Rating: null,
    },
  ],
  Contact: [{ Id: '003SRC000000001AAA', LastName: 'Kim', AccountId: '001SRC000000002AAA' }],
};

/** What the target answers of a record it takes, or refuses for a value or a field it requires. */
function saved(name: string, row: Row, id: string) {
  const fields = TARGET[name] ?? [];
  for (const { name: at, restrictedPicklist, picklistValues, nillable } of fields) {
    if (at === 'Id') continue;
    const value = row[at];
    if (nillable === false && (value === undefined || value === null)) {
      const why = `REQUIRED_FIELD_MISSING: Required fields are missing: [${at}]`;
      return { id: '', success: false, errors: [why] };
    }
    if (!restrictedPicklist || typeof value !== 'string') continue;
    const held = (picklistValues ?? []).map((each) => each.value);
    if (value.split(';').some((each) => !held.includes(each))) {
      const why = `bad value for restricted picklist field: ${value}`;
      const errors = [`INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: ${why} [${at}]`];
      return { id: '', success: false, errors };
    }
  }
  return { id, success: true, errors: [] };
}

describe('SeedCloneHandler — picklist values the target’s lists do not hold', () => {
  let deps: HandlerDeps;
  let taken: Record<string, Row[]>;
  /** The statement the source refuses to answer, if any. */
  let refuses: RegExp | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    taken = {};
    refuses = undefined;
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId) =>
        ({
          describe: async (name: string) => ({
            keyPrefix: { Account: '001', Contact: '003' }[name],
            createable: true,
            fields: (orgId === 'src-org' ? SOURCE : TARGET)[name],
            recordTypeInfos: [],
            childRelationships: [],
          }),
          query: async (soql: string) => {
            if (refuses?.test(soql)) throw new Error('QUERY_TIMEOUT');
            const statement = parseSoql(soql);
            const held = orgId === 'src-org' ? (ROWS[statement.object] ?? []) : [];
            const records = selectFrom(held, statement).map((row) =>
              Object.fromEntries((statement.columns ?? []).map((name) => [name, row[name]])),
            );
            return { records, totalSize: records.length, done: true };
          },
          limitInfo: undefined,
        }) as unknown as Awaited<ReturnType<typeof getJsforceConnection>>,
    );
    writer.insert.mockImplementation(async (name: string, rows: Row[]) =>
      rows.map((row) => {
        const id = `${name === 'Account' ? '001' : '003'}TGT00000000${(taken[name] ?? []).length}AAA`;
        const answer = saved(name, row, id);
        if (answer.success) (taken[name] ??= []).push({ ...row });
        return answer;
      }),
    );
    let id = 0;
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
      nextId: () => String(++id),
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

  /** The preview of the accounts and their contacts, then its run. */
  async function clone() {
    const handler = new SeedCloneHandler(deps);
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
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
    return {
      preview: posted<ClonePreviewResult>('seed:clone:preview:response'),
      result: posted<CloneExecutionResult>('seed:clone:execute:response'),
    };
  }

  const CHANGED = [
    {
      objectApiName: 'Account',
      field: 'Tier__c',
      reason: 'not-in-target',
      values: ['Tin'],
      rows: 1,
    },
    {
      objectApiName: 'Account',
      field: 'Zone__c',
      reason: 'not-in-target',
      values: ['East'],
      rows: 1,
      replacedBy: 'North',
      replacement: 'first',
    },
    {
      objectApiName: 'Account',
      field: 'Tags__c',
      reason: 'not-in-target',
      values: ['Z'],
      rows: 1,
    },
  ];
  const byField = (a: { field: string }, b: { field: string }) => a.field.localeCompare(b.field);

  it('costs the value and not the record, nor the contact that hangs from it, and says so before Execute as after', async () => {
    const { preview, result } = await clone();

    expect(taken['Account']).toEqual([
      { Name: 'All there', Tier__c: 'Gold', Zone__c: 'North', Tags__c: 'A', Rating: 'Lukewarm' },
      { Name: 'None there', Zone__c: 'North', Tags__c: 'A', Rating: null },
    ]);
    expect(taken['Contact']).toHaveLength(1);
    expect(result).toMatchObject({ status: 'success', totalInserted: 3, totalFailed: 0 });

    const [run] = result.objectResults.filter((o) => o.objectApiName === 'Account');
    const [planned] = preview.objects.filter((o) => o.objectApiName === 'Account');
    const expected = [...CHANGED].sort(byField);
    expect([...(run.picklistValuesChanged ?? [])].sort(byField)).toEqual(expected);
    expect([...(planned.picklistValuesChanged ?? [])].sort(byField)).toEqual(expected);
    const contact = result.objectResults.find((o) => o.objectApiName === 'Contact');
    expect(contact).not.toHaveProperty('picklistValuesChanged');
  });

  it('names the fields and the records in its log, and no value read', async () => {
    await clone();

    const lines = vi.mocked(deps.log).mock.calls.map(([line]) => String(line));
    const [said] = lines.filter((line) => line.includes('picklist values not written as read'));
    expect(said).toContain('Tier__c on 1, left out');
    expect(lines.join('\n')).not.toMatch(/\bTin\b|\bEast\b/);
  });

  it('says what it could not read before Execute, and leaves the value out all the same', async () => {
    refuses = /NOT IN|Tags__c != null/;

    const { preview, result } = await clone();

    expect(preview.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      picklistsUnread: 'QUERY_TIMEOUT',
    });
    expect(result).toMatchObject({ status: 'success', totalInserted: 3 });
    expect(taken['Account'][1]).not.toHaveProperty('Tier__c');
  });
});
