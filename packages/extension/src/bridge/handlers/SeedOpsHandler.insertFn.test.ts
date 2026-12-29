import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { SeedExecutionResult } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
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

const mockGetConn = vi.mocked(getJsforceConnection);

/** Result shape of the insert function the handler hands to the orchestrator. */
type InsertResult = { successIds: string[]; errors: string[] };

/** The insert function signature built inside `SeedOpsHandler.executeSeed`. */
type InsertFn = (
  orgId: string,
  objectApiName: string,
  records: Record<string, unknown>[],
  batchSize: number,
) => Promise<InsertResult>;

/** ConfigStore double serving nothing: this suite injects what it needs. */
function createConfigStore(): HandlerDeps['configStore'] {
  return {
    get: vi.fn(() => undefined),
    set: vi.fn(),
    delete: vi.fn(),
    has: vi.fn(() => false),
    getKeysByPrefix: vi.fn(() => []),
    getByCategory: vi.fn(() => ({})),
    getAllKeys: vi.fn(() => []),
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  } as unknown as HandlerDeps['configStore'];
}

function createMockDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: createConfigStore(),
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    // Retries off so a rejecting `create()` settles immediately instead of
    // burning the default 1s/2s/4s backoff.
    robustness: {
      ...DEFAULT_ROBUSTNESS_CONFIG,
      retry: { ...DEFAULT_ROBUSTNESS_CONFIG.retry, maxRetries: 0 },
    },
    // A seed refuses to write without a Production Guard, and the extension
    // always injects one.
    infraServices: {
      // What a bare connection leaves unread of the org's automation is asked.
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

function seedTemplate(): Record<string, unknown> {
  return {
    id: 'tpl-fail',
    name: 'batch-failure',
    description: 'test',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Account',
        recordCount: 180,
        batchSize: 200,
        insertOrder: 0,
        excludedFields: [],
        fieldRules: [],
      },
    ],
    tags: [],
    createdAt: '2026-03-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z',
  };
}

/** A finished run that wrote nothing: this suite only needs the insert function. */
function emptySeedResult(): SeedExecutionResult {
  return {
    templateId: 'tpl-fail',
    operationId: 'op-1',
    status: 'failure',
    objectResults: [],
    totalRecordsCreated: 0,
    totalRecordsFailed: 0,
    duration: 1,
    timestamp: '2026-03-01T00:00:00.000Z',
  };
}

/**
 * Drive `seed:execute` far enough to capture the insert function the handler
 * builds, by standing in for the orchestrator factory.
 */
async function captureInsertFn(deps: HandlerDeps, orgId = 'org-1'): Promise<InsertFn> {
  let captured: InsertFn | undefined;
  deps.services = {
    getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
    // AIDataGenerator is constructed unconditionally before the orchestrator.
    isAIEnabled: () => false,
    aiClient: () => ({
      chat: () => Promise.reject(new Error('no AI in this test')),
    }),
    seedOrchestrator: (orchestratorDeps: { insert: InsertFn }) => {
      captured = orchestratorDeps.insert;
      return { execute: () => Promise.resolve(emptySeedResult()) };
    },
  } as unknown as HandlerDeps['services'];

  const handler = new SeedOpsHandler(deps);
  const msg: InboundRequest & {
    payload: {
      orgId: string;
      template: Record<string, unknown>;
      dryRun: boolean;
    };
  } = inboundRequest({
    id: 'req-insert-1',
    type: 'seed:execute',
    timestamp: Date.now(),
    payload: { orgId, template: seedTemplate(), dryRun: false },
  });
  await handler.handle(msg);

  if (!captured) {
    const posted = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls.map((c) =>
      JSON.stringify(c[0]),
    );
    throw new Error(`seed:execute never reached the orchestrator factory: ${posted.join(' | ')}`);
  }
  return captured;
}

describe('SeedOpsHandler REST insert error accounting', () => {
  let deps: HandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
  });

  it('reports one error per record when a whole REST batch fails', async () => {
    const create = vi.fn().mockRejectedValue(new Error('INVALID_FIELD: no such column'));
    mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);

    const insert = await captureInsertFn(deps);
    const records = Array.from({ length: 180 }, (_, i) => ({
      Name: `Acme ${i}`,
    }));

    const result = await insert('org-1', 'Account', records, 200);

    // recordsFailed in SeedOrchestrator is `insertResult.errors.length` — one
    // push per lost batch would report 180 dead records as a single failure.
    expect(create).toHaveBeenCalledTimes(1);
    expect(result.successIds).toHaveLength(0);
    expect(result.errors).toHaveLength(180);
    expect(result.errors[0]).toContain('INVALID_FIELD');
    expect(result.errors[179]).toContain('INVALID_FIELD');
  });

  it('counts every record of every failed batch, not every batch', async () => {
    const create = vi.fn().mockRejectedValue(new Error('SERVER_UNAVAILABLE'));
    mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);

    const insert = await captureInsertFn(deps);
    const records = Array.from({ length: 150 }, (_, i) => ({
      Name: `Acme ${i}`,
    }));

    // batchSize 50 -> 3 batches, all lost.
    const result = await insert('org-1', 'Account', records, 50);

    expect(create).toHaveBeenCalledTimes(3);
    expect(result.errors).toHaveLength(150);
  });

  it('still reports per-record errors when the batch itself succeeds', async () => {
    const create = vi.fn().mockResolvedValue([
      { success: true, id: '001000000000001' },
      { success: false, errors: [{ message: 'REQUIRED_FIELD_MISSING: Name' }] },
    ]);
    mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);

    const insert = await captureInsertFn(deps);
    const result = await insert('org-1', 'Account', [{ Name: 'a' }, {}], 200);

    expect(result.successIds).toEqual(['001000000000001']);
    expect(result.errors).toEqual(['REQUIRED_FIELD_MISSING: Name']);
  });

  it('keeps the date its contacts give an account another run made, for the removal of that run', async () => {
    const create = vi.fn().mockResolvedValue([{ success: true, id: '003000000000001AAA' }]);
    mockGetConn.mockResolvedValue(
      withDatedAccount({
        sobject: () => ({ create }),
        describe: async () => ({ fields: [TO_AN_ACCOUNT] }),
      }) as never,
    );

    const insert = await captureInsertFn(deps, DATED_ORG);
    await insert(DATED_ORG, 'Contact', [{ LastName: 'Doe', AccountId: DATED_ACCOUNT }], 200);

    expect(create).toHaveBeenCalledTimes(1);
    expect(datesKept()).toEqual([DATED_LINE]);
  });

  it("creates with duplicate rules waived and the target's assignment rules off", async () => {
    // A create over REST that does not say otherwise has the target's active
    // assignment rules reassign the cases, leads and accounts a seed writes,
    // and the new owners can be mailed.
    const create = vi.fn().mockResolvedValue([{ success: true, id: '00Q000000000001' }]);
    mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);

    const insert = await captureInsertFn(deps);
    await insert('org-1', 'Lead', [{ LastName: 'Doe', Company: 'Acme' }], 200);

    expect(create).toHaveBeenCalledWith([{ LastName: 'Doe', Company: 'Acme' }], {
      headers: { 'Sforce-Duplicate-Rule-Header': 'allowSave=true', 'Sforce-Auto-Assign': 'FALSE' },
    });
  });

  it('answers per record, with the code and fields of each refusal, for a row to be sent again from', async () => {
    // The run writes a row refused on a field a validation rule named again
    // without it, and reads which field from here: without it, a phone rule
    // of the target refused every seeded contact for good.
    const create = vi.fn().mockResolvedValue([
      { success: true, id: '003000000000001' },
      {
        success: false,
        errors: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: 'Phone must be written +33 X XX XX XX XX.',
            fields: ['Phone'],
          },
        ],
      },
    ]);
    mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);

    const insert = await captureInsertFn(deps);
    const result = (await insert(
      'org-1',
      'Contact',
      [{ LastName: 'a' }, { LastName: 'b' }],
      200,
    )) as InsertResult & { rows?: unknown[] };

    expect(result.rows).toEqual([
      { id: '003000000000001' },
      {
        // The refusal's text carries its code and the fields it named, as
        // the results group it by them.
        error:
          'FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 X XX XX XX XX. [Phone]',
        errorDetails: [
          {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: 'Phone must be written +33 X XX XX XX XX.',
            fields: ['Phone'],
          },
        ],
      },
    ]);
  });

  it('keeps every error the org gives a record, in its one entry, up to a bound', async () => {
    // Only the first was kept: a row refused for a missing name and a bad
    // email said only the first, and fixing it met the second on the next run.
    const eight = Array.from({ length: 8 }, (_, i) => ({ message: `problem ${i + 1}` }));
    const create = vi.fn().mockResolvedValue([
      {
        success: false,
        errors: [
          { message: 'REQUIRED_FIELD_MISSING: Name' },
          { message: 'INVALID_EMAIL_ADDRESS: Email' },
        ],
      },
      { success: false, errors: eight },
    ]);
    mockGetConn.mockResolvedValue({ sobject: () => ({ create }) } as never);

    const insert = await captureInsertFn(deps);
    const result = await insert('org-1', 'Account', [{}, {}], 200);

    // One entry per record: the orchestrator counts refused records by them.
    expect(result.errors).toEqual([
      'REQUIRED_FIELD_MISSING: Name; INVALID_EMAIL_ADDRESS: Email',
      'problem 1; problem 2; problem 3; problem 4; problem 5 (and 3 more)',
    ]);
  });
});
