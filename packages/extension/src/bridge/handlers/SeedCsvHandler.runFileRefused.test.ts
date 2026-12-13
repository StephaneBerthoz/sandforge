/**
 * A CSV import whose writer stopped with no cancel — the run's file refused
 * the line of a call (`RUN_FILE_UNWRITTEN`) — says why among its errors, and
 * is recorded under that code. It said `cancelled` without a word, and was
 * recorded as an import the person stopped (`IMPORT_CANCELLED`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/** The writer the handler builds: what each test makes it answer. */
const writer = vi.hoisted(() => ({ insert: vi.fn(), upsert: vi.fn() }));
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

function answerOf(deps: HandlerDeps): { errors: string[]; cancelled?: boolean } {
  const response = vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map((call) => call[0] as BaseMessage & { payload: never })
    .find((msg) => msg.type === 'seed:csv:execute:response');
  return response?.payload as unknown as { errors: string[]; cancelled?: boolean };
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
});
