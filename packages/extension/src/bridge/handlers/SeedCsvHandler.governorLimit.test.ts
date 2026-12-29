import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import {
  DATED_ACCOUNT,
  DATED_LINE,
  DATED_ORG,
  TO_AN_ACCOUNT,
  datesKept,
  withDatedAccount,
} from '../../test/datedAccount.js';
import { limitTriggerOrg, type LimitTriggerOrg } from '../../test/limitTriggerOrg.js';
import { nodeSeedRunCreations } from '../../modules/seed/SeedRunCreations.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/*
 * The import writes through the writer itself, not a double of it, into an
 * org whose trigger runs a query per record: a call of more than 50 passes
 * the 100 queries a transaction allows, and the org rolls the whole call
 * back. Sent at 200 a call, or as a Bulk API job whose chunks of 200 the
 * trigger is handed, an import into such an org wrote none of its rows,
 * where the same rows go in 50 at a time.
 */

/** The id the import runs under: its request's. */
const OPERATION_ID = 'msg-seed:csv:execute';

function createDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn().mockReturnValue(undefined),
      set: vi.fn(),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/** An import of `count` accounts, each named by its place. */
function importOf(count: number) {
  return inboundRequest({
    id: OPERATION_ID,
    type: 'seed:csv:execute',
    timestamp: Date.now(),
    payload: {
      orgId: 'tgt-org',
      objectApiName: 'Account',
      records: Array.from({ length: count }, (_, i) => ({ name: `Acme ${i}` })),
      columnMappings: [
        { csvHeader: 'name', sfFieldApiName: 'Name', sfFieldType: 'string', sfFieldLength: 255 },
      ],
    },
  } as BaseMessage);
}

/** What the target runs as the rows go in: nothing. */
const quiet: Parameters<SeedCsvHandler['setTargetAutomation']>[0] = {
  read: async (_orgId, objects) => ({
    objectsRead: [...objects],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 1,
  }),
};

describe('a CSV import into an org whose trigger passes a Salesforce limit on a call of 200', () => {
  let deps: HandlerDeps;
  let storage: string;

  /**
   * Runs an import of `count` rows into `org`, the daily API requests it
   * has left `remaining` when given (unread otherwise), and answers what the
   * page was told.
   */
  async function run(
    org: LimitTriggerOrg,
    count: number,
    remaining?: number,
  ): Promise<Record<string, unknown>> {
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
      ...(remaining !== undefined
        ? {
            request: vi.fn(async () => ({
              DailyApiRequests: { Max: 15_000, Remaining: remaining },
            })),
          }
        : {}),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    const handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation(quiet);
    handler.setRunCreations(nodeSeedRunCreations(storage));
    await handler.handle(importOf(count));
    const response = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> })
      .find((msg) => msg.type === 'seed:csv:execute:response');
    if (!response) throw new Error('the import answered nothing');
    return response.payload;
  }

  /** Whether each row of an import of `count` was written once. */
  function eachRowWrittenOnce(org: LimitTriggerOrg, count: number): boolean {
    const names = new Set(org.written.map(({ row }) => row['Name']));
    return org.written.length === count && names.size === count;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
    storage = mkdtempSync(join(tmpdir(), 'sandforge-csv-limits-'));
  });
  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('writes every row of a Bulk API job the trigger refused, sent again in smaller calls, and says what they cost', async () => {
    const org = limitTriggerOrg({ above: 50 });

    const answer = await run(org, 600);

    expect(answer).toMatchObject({ insertedCount: 600, failedCount: 0, errors: [] });
    expect(eachRowWrittenOnce(org, 600)).toBe(true);
    // One job, its three chunks refused; then a record on its own, one call
    // of 100 refused, and twelve of 50 that went in.
    expect(org.jobs).toEqual([600]);
    expect(org.rest).toEqual([1, 100, ...Array.from({ length: 11 }, () => 50), 49]);
    expect(answer['limitCost']).toEqual({
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 200,
      size: 50,
      extraCalls: 14,
      refusedAlone: 0,
      notTried: 0,
      allowed: 500,
    });
    const kept = await nodeSeedRunCreations(storage).get(OPERATION_ID);
    expect(kept?.created.flatMap((object) => object.ids)).toHaveLength(600);
  });

  it('writes every row of an import sent through REST, a call of the file refused, in smaller calls', async () => {
    const org = limitTriggerOrg({ above: 50 });

    const answer = await run(org, 150);

    expect(answer).toMatchObject({ insertedCount: 150, failedCount: 0 });
    expect(eachRowWrittenOnce(org, 150)).toBe(true);
    expect(org.rest[0]).toBe(150);
    expect(answer['limitCost']).toMatchObject({
      from: 150,
      size: 38,
      refusedAlone: 0,
      notTried: 0,
    });
  });

  it('sends no more smaller calls than half of what the daily API requests leave past the import’s own, and says the rows it left refused', async () => {
    const org = limitTriggerOrg({ above: 50 });

    // Fourteen left today: past what its gate prices the import at — one call
    // of 150, and what it reads of the org as it writes —, half is three.
    const answer = await run(org, 150, 14);

    // The record on its own, then the two halves of 75, refused: the third
    // call more was the last.
    expect(org.rest).toEqual([150, 1, 75, 74]);
    expect(answer).toMatchObject({ insertedCount: 1, failedCount: 149 });
    expect(answer['limitCost']).toMatchObject({ notTried: 149, allowed: 3 });
  });

  it('says that the day’s API requests allowed no smaller call, where the import’s own take what is left', async () => {
    const org = limitTriggerOrg({ above: 50 });

    const answer = await run(org, 150, 8);

    expect(org.rest).toEqual([150]);
    expect(answer).toMatchObject({ insertedCount: 0, failedCount: 150 });
    expect(answer['limitCost']).toMatchObject({ extraCalls: 0, notTried: 150, allowed: 0 });
  });

  it('says nothing of smaller calls when no limit refused a call', async () => {
    const answer = await run(limitTriggerOrg({ above: 1_000 }), 150);

    expect(answer).toMatchObject({ insertedCount: 150, failedCount: 0 });
    expect(answer).not.toHaveProperty('limitCost');
  });

  it('keeps the date its contacts give an account another run made, for the removal of that run', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValue(
      withDatedAccount({
        ...limitTriggerOrg().connection,
        describe: vi.fn().mockResolvedValue({
          fields: [{ name: 'LastName', type: 'string' }, TO_AN_ACCOUNT],
        }),
        limitInfo: undefined,
      }) as unknown as Awaited<ReturnType<typeof getJsforceConnection>>,
    );
    const handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation(quiet);
    const columns = [
      { csvHeader: 'name', sfFieldApiName: 'LastName', sfFieldType: 'string', sfFieldLength: 80 },
      {
        csvHeader: 'account',
        sfFieldApiName: 'AccountId',
        sfFieldType: 'reference',
        sfFieldLength: 18,
      },
    ];
    await handler.handle(
      inboundRequest({
        id: OPERATION_ID,
        type: 'seed:csv:execute',
        timestamp: Date.now(),
        payload: {
          orgId: DATED_ORG,
          objectApiName: 'Contact',
          records: [{ name: 'Doe', account: DATED_ACCOUNT }],
          columnMappings: columns,
        },
      } as BaseMessage),
    );

    expect(datesKept()).toEqual([DATED_LINE]);
  });
});
