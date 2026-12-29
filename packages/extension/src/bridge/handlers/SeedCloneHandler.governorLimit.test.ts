/**
 * "Copy records from another org" into a target whose trigger runs a query
 * per record: the real reader, order, writer and second pass between two fake
 * orgs. A call of more than 50 records passes the 100 queries a transaction
 * allows, and the org rolls the whole call back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { limitTriggerOrg, type LimitTriggerOrg } from '../../test/limitTriggerOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { DATED_ORG } from '../../test/datedAccount.js';
import { MovedDates } from '../../modules/forge/movedDates.js';

type Row = Record<string, unknown>;

const FIELDS: Row[] = [
  { name: 'Id', type: 'id', createable: false },
  { name: 'Name', type: 'string', createable: true, updateable: true },
  {
    name: 'ParentId',
    type: 'reference',
    referenceTo: ['Account'],
    createable: true,
    updateable: true,
    nillable: true,
  },
];

const accountId = (i: number): string => `001S${String(i).padStart(11, '0')}AAA`;

/** `count` accounts of the source, all under the first: the second pass fills their parent in. */
const accounts = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    Id: accountId(i),
    Name: `Acme ${i}`,
    ParentId: i === 0 ? null : accountId(0),
  }));

/** What both orgs answer; `remaining` is what the target says it has left of its daily requests. */
const reads = (rows: Row[], remaining?: number) => ({
  describe: vi.fn(async (name: string) => ({
    name,
    keyPrefix: '001',
    fields: FIELDS,
    recordTypeInfos: [],
  })),
  query: vi.fn(async (soql: string) => {
    const [, asked = '', from = ''] = /^SELECT (.*?) FROM (\w+)/.exec(soql) ?? [];
    const held = from === 'Account' ? rows : [];
    if (asked === 'COUNT()') return { records: [], totalSize: held.length, done: true };
    return {
      records: held.map((row) =>
        Object.fromEntries(asked.split(', ').map((column) => [column, row[column] ?? null])),
      ),
      totalSize: held.length,
      done: true,
    };
  }),
  ...(remaining === undefined
    ? {}
    : {
        // Its `/limits`.
        request: vi.fn(async () => ({
          DataStorageMB: { Max: 200, Remaining: 200 },
          DailyApiRequests: { Max: 15_000, Remaining: remaining },
        })),
      }),
  identity: vi.fn(async () => ({ user_id: '005T00000000001AAA' })),
  limitInfo: undefined,
});

function deps(): HandlerDeps {
  let n = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: { get: vi.fn().mockReturnValue(undefined), set: vi.fn() },
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    },
    nextId: () => String(++n),
  } as unknown as HandlerDeps;
}

async function clone(
  rows: Row[],
  target: LimitTriggerOrg,
  remaining?: number,
  targetOrgId = 'tgt-org',
) {
  const source = reads(rows);
  const into = { ...reads([], remaining), ...target.connection };
  vi.mocked(getJsforceConnection).mockImplementation((async (id: string) =>
    id === 'src-org' ? source : into) as unknown as typeof getJsforceConnection);
  const handlerDeps = deps();
  const handler = new SeedCloneHandler(handlerDeps);
  const payload = {
    sourceOrgId: 'src-org',
    targetOrgId,
    objects: [{ objectApiName: 'Account' }],
    previewId: 'msg-seed:clone:preview',
  };
  for (const type of ['seed:clone:preview', 'seed:clone:execute']) {
    await handler.handle(
      inboundRequest({ id: `msg-${type}`, type, timestamp: 1, payload } as BaseMessage),
    );
  }
  const answers = vi
    .mocked(handlerDeps.broker.postToWebview)
    .mock.calls.map(([posted]) => posted as unknown as { type: string; payload: unknown });
  const answered = answers.find((posted) => posted.type === 'seed:clone:execute:response');
  if (!answered) throw new Error(`the clone gave no result: ${JSON.stringify(answers.at(-1))}`);
  return answered.payload as CloneExecutionResult;
}

describe('a copy of records into an org whose trigger passes a Salesforce limit on a call of 200', () => {
  beforeEach(() => vi.clearAllMocks());

  it('writes every record in smaller calls, fills their parent in the same way, and says what it cost', async () => {
    const target = limitTriggerOrg();

    const result = await clone(accounts(120), target);

    expect(result).toMatchObject({ status: 'success', totalInserted: 120, totalFailed: 0 });
    expect(result.secondPass).toMatchObject({ owed: 119, filled: 119 });
    expect(result.objectResults[0]?.limitCost).toMatchObject({
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 120,
      size: 30,
      refusedAlone: 0,
      notTried: 0,
    });
    // The second pass had calls of its own refused: their cost is told apart.
    const smaller = target.rest.slice(target.rest.lastIndexOf(119) + 1);
    expect(result.objectResults[0]?.limitCostOfUpdates).toMatchObject({
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 119,
      size: 30,
      extraCalls: smaller.length,
      refusedAlone: 0,
      notTried: 0,
    });
    // Each record written once, then once more to give it its parent.
    const names = target.written.flatMap(({ row }) => (row['Name'] ? [row['Name']] : []));
    expect(new Set(names).size).toBe(120);
    expect(names).toHaveLength(120);
  });

  it('sends no smaller call past half of what the org has left of its daily requests, and says how many it could', async () => {
    const result = await clone(accounts(120), limitTriggerOrg(), 20);

    const [accountsWritten] = result.objectResults;
    expect(result.totalFailed).toBeGreaterThan(0);
    expect(accountsWritten?.limitCost?.notTried).toBe(result.totalFailed);
    expect(accountsWritten?.limitCost?.allowed).toBeLessThan(10);
  });

  it('says nothing of a limit no call met', async () => {
    const result = await clone(accounts(40), limitTriggerOrg());

    expect(result).toMatchObject({ status: 'success', totalInserted: 40 });
    expect(result.objectResults[0]).not.toHaveProperty('limitCost');
    expect(result.objectResults[0]).not.toHaveProperty('limitCostOfUpdates');
  });

  it('writes through what keeps the dates it gives the records of other runs, under its own id', async () => {
    const writing = vi.spyOn(MovedDates.prototype, 'writing');
    const result = await clone(accounts(2), limitTriggerOrg(), undefined, DATED_ORG);

    expect(result).toMatchObject({ status: 'success', totalInserted: 2 });
    expect(writing).toHaveBeenCalledTimes(1);
    expect(writing.mock.contexts[0]).toMatchObject({
      options: { orgId: DATED_ORG, itself: 'msg-seed:clone:execute' },
    });
  });
});
