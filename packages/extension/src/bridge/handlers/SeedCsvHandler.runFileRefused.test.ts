/**
 * A CSV import whose writer stopped with no cancel — the run's file refused
 * the line of a call (`RUN_FILE_UNWRITTEN`) — says why among its errors, and
 * is recorded under that code. It said `cancelled` without a word, and was
 * recorded as an import the person stopped (`IMPORT_CANCELLED`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import { withTheWayOut } from './stoppedRunEnd.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/** The writer the handler builds: what each test makes it answer. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  upsert: vi.fn(),
  limitCost: vi.fn(),
}));
const validator = vi.hoisted(() => ({ validate: vi.fn() }));

vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../modules/sync/BulkDataWriter.js')>()),
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));
vi.mock('../../modules/seed/CsvValidator.js', () => ({
  CsvValidator: vi.fn().mockImplementation(function () {
    return validator;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';

const WHY =
  "The run's file could not take the line of a call of Account (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';
const OPERATION_ID = 'msg-seed:csv:execute';

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({ id: `msg-${type}`, type, timestamp: Date.now(), payload } as BaseMessage);
}

const payload = {
  orgId: 'tgt-org',
  objectApiName: 'Account',
  records: [{ name: 'Acme' }],
  columnMappings: [
    { csvHeader: 'name', sfFieldApiName: 'Name', sfFieldType: 'string', sfFieldLength: 255 },
  ],
};

function depsRecording(): { deps: HandlerDeps; store: ConfigStore } {
  const store = new ConfigStore(new InMemoryConfigStoreBackend());
  store.initialize();
  let idCounter = 0;
  const deps = {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: store,
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: { productionGuard: new ProductionGuard() },
    nextId: () => String(++idCounter),
  } as unknown as HandlerDeps;
  return { deps, store };
}

function answerOf(deps: HandlerDeps): {
  errors: string[];
  cancelled?: boolean;
  stoppedFor?: string[];
} {
  const response = vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map((call) => call[0] as BaseMessage & { payload: never })
    .find((msg) => msg.type === 'seed:csv:execute:response');
  return response?.payload as unknown as { errors: string[]; cancelled?: boolean };
}

/** What the recent operations and Home read of the import's end. */
function endOf(deps: HandlerDeps): Record<string, unknown> | undefined {
  const ended = vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map((call) => call[0] as BaseMessage & { payload: never })
    .find((msg) => msg.type === 'operation:completed');
  return (ended?.payload as unknown as { result: Record<string, unknown> } | undefined)?.result;
}

describe('SeedCsvHandler — an import its writer stopped with no cancel', () => {
  let deps: HandlerDeps;
  let store: ConfigStore;
  let handler: SeedCsvHandler;
  let registry: BackgroundOperationRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    ({ deps, store } = depsRecording());
    handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 1,
      }),
    });
    registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    validator.validate.mockReturnValue({ valid: true, errors: [], validRowCount: 1 });
  });

  it('says why among its errors, and is recorded under RUN_FILE_UNWRITTEN, never as a cancel', async () => {
    writer.insert.mockRejectedValue(new WriteCancelledError('Account', [], [WHY]));

    await handler.handle(buildMsg('seed:csv:execute', payload));

    expect(answerOf(deps).errors).toEqual([WHY]);
    expect(new AuditTrailStore(store).list().entries).toEqual([
      expect.objectContaining({ outcome: 'stopped', details: { code: 'RUN_FILE_UNWRITTEN' } }),
    ]);
  });

  /** Two rows, the first written before the write stopped. */
  const twoRows = { ...payload, records: [{ name: 'Acme' }, { name: 'Globex' }] };
  const TAKEN = { id: '001000000000001AAA', success: true, errors: [] };

  it('is recorded partial under its code once it wrote rows, where it read as cancelled by the person', async () => {
    writer.insert.mockRejectedValue(new WriteCancelledError('Account', [TAKEN], [WHY]));

    await handler.handle(buildMsg('seed:csv:execute', twoRows));

    // The page says of it that it stopped, and why, never that it was cancelled.
    expect(answerOf(deps)).toMatchObject({ insertedCount: 1, errors: [WHY], stoppedFor: [WHY] });
    const [entry] = new AuditTrailStore(store).list().entries;
    expect(entry).toMatchObject({ outcome: 'partial', details: { code: 'RUN_FILE_UNWRITTEN' } });
  });

  it.each([
    ['partial once it wrote rows', [TAKEN], 'partial', 'partial', 'completed', 1],
    ['failed when it wrote none', [], 'failure', 'failed', 'failed', 0],
  ] as const)(
    'is listed as %s, with why, never as an import the person cancelled',
    async (_as, written, status, listed, registered, insertedCount) => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      writer.insert.mockRejectedValue(new WriteCancelledError('Account', [...written], [WHY]));

      await handler.handle(buildMsg('seed:csv:execute', twoRows));

      expect(endOf(deps)).toEqual({ status, insertedCount, failedCount: 0 });
      expect(tracker.get(OPERATION_ID)).toMatchObject({
        status: listed,
        error: withTheWayOut(WHY),
        // The rows it wrote, where its last progress was said before its call.
        atEnd: { records: written.length, of: 2 },
      });
      await vi.waitFor(() => expect(registry.get(OPERATION_ID)?.status).toBe(registered));
      tracker.dispose();
    },
  );

  it.each([
    {
      as: 'partial, everywhere, once a call before the stop broke once it was out: the org may hold its rows',
      status: 'partial',
      callBroke: true,
    },
    {
      as: 'failed, everywhere, when the org refused every row before the stop',
      status: 'failure',
      callBroke: false,
    },
  ])('is $as', async ({ status, callBroke }) => {
    const tracker = new LiveOperationTracker();
    handler.setLiveOperationTracker(tracker);
    const end = vi.fn(async () => undefined);
    handler.setRunCreations({
      recorder: () => ({
        note: () => undefined,
        sending: () => undefined,
        answered: () => undefined,
        callBroke: () => callBroke,
        end,
      }),
    } as unknown as Parameters<typeof handler.setRunCreations>[0]);
    writer.insert.mockRejectedValue(
      new WriteCancelledError('Account', [{ success: false, errors: ['ECONNRESET'] }], [WHY]),
    );

    await handler.handle(buildMsg('seed:csv:execute', twoRows));

    expect(endOf(deps)).toMatchObject({ status, insertedCount: 0, failedCount: 1 });
    expect(tracker.get(OPERATION_ID)?.status).toBe(status === 'partial' ? 'partial' : 'failed');
    expect(end).toHaveBeenCalledWith(expect.objectContaining({ status }));
    expect(new AuditTrailStore(store).list().entries.map(({ outcome }) => outcome)).toEqual([
      status,
    ]);
    tracker.dispose();
  });

  it('says why when it stopped as it sent refused rows again, in another form of their address', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn().mockResolvedValue({
        fields: [
          { name: 'Name', type: 'string', createable: true },
          { name: 'Email__c', type: 'email', createable: true, length: 80 },
        ],
      }),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    const words = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Write it the way we do';
    writer.insert
      .mockResolvedValueOnce([
        TAKEN,
        {
          success: false,
          errors: [words],
          errorDetails: [
            {
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              message: 'Write it the way we do',
              fields: ['Email__c'],
            },
          ],
        },
      ])
      .mockRejectedValueOnce(new WriteCancelledError('Account', [], [WHY]));

    await handler.handle(
      buildMsg('seed:csv:execute', {
        ...payload,
        records: [
          { name: 'Acme', email: 'jane@example.com' },
          { name: 'Globex', email: 'john@example.com' },
        ],
        columnMappings: [
          ...payload.columnMappings,
          {
            csvHeader: 'email',
            sfFieldApiName: 'Email__c',
            sfFieldType: 'email',
            sfFieldLength: 80,
          },
        ],
      }),
    );

    expect(writer.insert).toHaveBeenCalledTimes(2);
    expect(answerOf(deps).errors).toEqual([WHY, words]);
    expect(new AuditTrailStore(store).list().entries).toEqual([
      expect.objectContaining({
        outcome: 'partial',
        details: expect.objectContaining({ code: 'RUN_FILE_UNWRITTEN' }),
      }),
    ]);
  });

  it('records as cancelled, with no code, an import the person stopped once it wrote rows', async () => {
    writer.insert.mockImplementation(async () => {
      registry.abort(OPERATION_ID);
      throw new WriteCancelledError('Account', [TAKEN], [WHY]);
    });

    await handler.handle(buildMsg('seed:csv:execute', twoRows));

    expect(answerOf(deps)).not.toHaveProperty('stoppedFor');
    const [entry] = new AuditTrailStore(store).list().entries;
    expect(entry.outcome).toBe('cancelled');
    expect(entry.details).not.toHaveProperty('code');
  });

  it('keeps a cancel the person asked for as it was: no reason of its own, IMPORT_CANCELLED', async () => {
    writer.insert.mockImplementation(async () => {
      registry.abort(OPERATION_ID);
      throw new WriteCancelledError('Account', [], [WHY]);
    });

    await handler.handle(buildMsg('seed:csv:execute', payload));

    expect(answerOf(deps).errors).toEqual([]);
    expect(new AuditTrailStore(store).list().entries).toEqual([
      expect.objectContaining({ outcome: 'stopped', details: { code: 'IMPORT_CANCELLED' } }),
    ]);
  });

  it('names its org in its file by the Id it answers with, beside the one it was registered with', async () => {
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Sandbox',
      orgId: '00D000000000001AAA',
    } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);
    deps.sandboxRefreshes = {
      organizationIdOf: () => '00D000000000002AAA',
      refreshesOf: () => [],
    } as unknown as HandlerDeps['sandboxRefreshes'];
    const recorder = vi.fn(() => {
      throw new Error('the run stops here');
    });
    handler.setRunCreations({ recorder } as unknown as Parameters<
      typeof handler.setRunCreations
    >[0]);

    await handler.handle(buildMsg('seed:csv:execute', payload));

    expect(recorder).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        targetOrgId: 'tgt-org',
        targetOrganizationId: '00D000000000002AAA',
      }),
    );
  });
});
