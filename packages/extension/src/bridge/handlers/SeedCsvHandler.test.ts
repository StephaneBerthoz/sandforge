import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ErrorResolver } from '../../modules/ai/ErrorResolver.js';
import type { AIProvider } from '../../modules/ai/ErrorResolver.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/**
 * The writer and the validator are constructed inside the handler, so they are
 * replaced at module level. `writer` doubles as the "did anything reach the
 * target org?" probe used by the production-guard cases.
 */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  upsert: vi.fn(),
  limitCost: vi.fn(),
}));
const validator = vi.hoisted(() => ({ validate: vi.fn() }));

vi.mock('../../modules/sync/BulkDataWriter.js', async (importOriginal) => ({
  // What an import keeps of each call reads the writer's own `createdIds`.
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
import { BulkDataWriter } from '../../modules/sync/BulkDataWriter.js';
import { noteStorageWritten, uncountedWritesOf } from '../../modules/forge/storageWritten.js';
import { DATED_ORG } from '../../test/datedAccount.js';
import { AUTOMATION_READ_MOST } from '../../modules/forge/TargetAutomationReader.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import { inboundRequest } from '../../test/mockFactories.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import type { LiveOperation } from '../../modules/monitor/LiveOperationTracker.js';
import {
  nodeSeedRunCreations,
  type SeedRunCreations,
} from '../../modules/seed/SeedRunCreations.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockGetConn = vi.mocked(getJsforceConnection);

/** Message envelope shaped like what MessageBroker hands a handler. */
function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `msg-${type}`,
    type,
    timestamp: Date.now(),
    payload,
  } as BaseMessage);
}

/** A valid `seed:csv:*` payload: one mapped column, one row. */
function csvPayload(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    orgId: 'tgt-org',
    objectApiName: 'Account',
    records: [{ name: 'Acme' }],
    columnMappings: [
      {
        csvHeader: 'name',
        sfFieldApiName: 'Name',
        sfFieldType: 'string',
        sfFieldLength: 255,
      },
    ],
    ...overrides,
  };
}

function createMockDeps(): HandlerDeps {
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
    // An import refuses to write without a Production Guard, and the
    // extension always injects one.
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/** All messages of one type posted to the webview, in emission order. */
function posted(deps: HandlerDeps, type: string): Array<BaseMessage & { payload: never }> {
  return vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map((call) => call[0] as BaseMessage & { payload: never })
    .filter((msg) => msg.type === type);
}

/** A target nothing fires on as the rows go in: nothing is asked about emails. */
const nothingFires = async (_orgId: string, objects: readonly string[]) => ({
  objectsRead: [...objects],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 1,
});

describe('SeedCsvHandler', () => {
  let deps: HandlerDeps;
  let handler: SeedCsvHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createMockDeps();
    handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation({ read: nothingFires });

    mockGetConn.mockResolvedValue({
      describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    validator.validate.mockReturnValue({
      valid: true,
      errors: [],
      validRowCount: 1,
    });
    writer.insert.mockResolvedValue([{ id: '001TGT', success: true, errors: [] }]);
    writer.upsert.mockResolvedValue([{ id: '001TGT', success: true, errors: [] }]);
  });

  describe('routing', () => {
    it('ignores message types it does not own', async () => {
      expect(await handler.handle(buildMsg('seed:clone:execute'))).toBe(false);
      expect(deps.broker.postToWebview).not.toHaveBeenCalled();
    });
  });

  describe('seed:csv:validate', () => {
    it('validates the rows against the live describe and returns the verdict', async () => {
      await handler.handle(buildMsg('seed:csv:validate', csvPayload()));

      expect(validator.validate).toHaveBeenCalledWith(
        [{ name: 'Acme' }],
        expect.any(Array),
        [{ name: 'Name', type: 'string' }],
        undefined,
        'Account',
      );
      const responses = posted(deps, 'seed:csv:validate:response');
      expect(responses).toHaveLength(1);
      expect(responses[0].payload as unknown).toMatchObject({ valid: true });
    });

    it('reports describe failures on seed:csv:error', async () => {
      mockGetConn.mockRejectedValue(new Error('org unreachable'));

      await handler.handle(buildMsg('seed:csv:validate', csvPayload()));

      const errors = posted(deps, 'seed:csv:error');
      expect(errors).toHaveLength(1);
      expect((errors[0].payload as { message: string }).message).toContain('org unreachable');
    });
  });

  describe('audit trail', () => {
    /** A real store, read back the way the Reports page reads it. */
    function recordingStore(): ConfigStore {
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      deps.configStore = store;
      return store;
    }

    it('records an import once: the rows it created and the rows the org refused', async () => {
      const store = recordingStore();
      writer.insert.mockResolvedValue([
        { id: '001TGT', success: true, errors: [] },
        { success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
      ]);

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ records: [{ name: 'Acme' }, { name: '' }] })),
      );

      const { entries } = new AuditTrailStore(store).list();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: 'seed_csv_import',
        module: 'seed',
        operationId: 'msg-seed:csv:execute',
        orgId: 'tgt-org',
        outcome: 'partial',
        objects: [{ objectApiName: 'Account', created: 1, updated: 0, deleted: 0, failed: 1 }],
      });
      // Neither the refused value nor the new record's id goes in.
      const stored = JSON.stringify([store.get('audit:trail'), store.get('lineage:runs')]);
      expect(stored).not.toContain('001TGT');
      expect(stored).not.toContain('REQUIRED_FIELD_MISSING');
      expect(new LineageStore(store).get()?.nodes[0]).toMatchObject({ origin: 'csv' });
    });

    it('refuses an import past the data storage the org has left before its first write, naming how many rows fit', async () => {
      // Read for the question alone, the storage held back no import: a file
      // of a few thousand rows into a Developer Edition ran until the org
      // answered STORAGE_LIMIT_EXCEEDED, part of it in.
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({
          DataStorageMB: { Max: 5, Remaining: 5 },
          DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
        })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({ alias: 'my-dev-org' } as never);
      // The last row holds a number the import cannot read: it is not sent,
      // so it takes no room.
      const records = [
        ...Array.from({ length: 3000 }, (_, i) => ({ name: `Acme ${i}`, revenue: '10' })),
        { name: 'Globex', revenue: 'ten' },
      ];
      const columnMappings = [
        { csvHeader: 'name', sfFieldApiName: 'Name', sfFieldType: 'string', sfFieldLength: 255 },
        {
          csvHeader: 'revenue',
          sfFieldApiName: 'AnnualRevenue',
          sfFieldType: 'currency',
          sfFieldLength: 0,
        },
      ];

      await handler.handle(buildMsg('seed:csv:execute', csvPayload({ records, columnMappings })));

      expect(writer.insert).not.toHaveBeenCalled();
      const [error] = posted(deps, 'seed:csv:error');
      // The rows that fit are counted on what is left less the half MB
      // `/limits` may round up: counted on the 5 MB it said, 2,560 rows of
      // 2 KB, the first part of a file split by it could be refused again.
      expect(error.payload as unknown).toMatchObject({
        code: 'CSV_STORAGE_EXCEEDED',
        org: 'my-dev-org',
        rows: 3000,
        fitting: 2304,
        remainingMB: 5,
        maxMB: 5,
        message:
          'The import was refused before it wrote anything: its 3000 rows take about 5.86 MB of ' +
          'data storage, and my-dev-org has 5 MB left of 5 MB, room for about 2304 of them: split ' +
          'the file and import one part at a time, freeing data storage in between as needed. ' +
          'Nothing was written.',
      });
      expect(posted(deps, 'operation:started')).toEqual([]);
    });

    it.each([
      ['no MB left', 0],
      ['no more MB left than /limits may round up', 0.4],
    ])(
      'refuses an import into an org with %s without telling to split the file, as none of its rows fits',
      async (_case, remaining) => {
        // Under half a MB left, none of the rows fit, and the refusal said
        // "room for about 0 of them: split the file", which no split gets through.
        mockGetConn.mockResolvedValue({
          describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
          request: vi.fn(async () => ({
            DataStorageMB: { Max: 5, Remaining: remaining },
            DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
          })),
          limitInfo: undefined,
        } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
        vi.mocked(deps.orgManager.getOrg).mockReturnValue({ alias: 'my-dev-org' } as never);
        const records = [{ name: 'Acme' }, { name: 'Globex' }, { name: 'Initech' }];

        await handler.handle(buildMsg('seed:csv:execute', csvPayload({ records })));

        expect(writer.insert).not.toHaveBeenCalled();
        const [error] = posted(deps, 'seed:csv:error');
        const payload = error.payload as { message: string };
        expect(payload).toMatchObject({ code: 'CSV_STORAGE_EXCEEDED', rows: 3, fitting: 0 });
        expect(payload.message).toContain(
          ', room for none of them: free data storage in my-dev-org',
        );
        expect(payload.message).toMatch(/then import it again\. Nothing was written\.$/);
        expect(payload.message).not.toContain('split');
      },
    );

    it('notes, before its first row, what it is about to write, for a gate of the same org until its entry ends it', async () => {
      // Two runs into one org at once did not see each other: the second's
      // gate read room the first was about to take.
      const org = '00D000000000006AAA';
      const sized = (_object: string, rows: number): number => rows * 2 * 1024;
      let whileWriting: ReturnType<typeof uncountedWritesOf>;
      writer.insert.mockImplementation(async () => {
        whileWriting = uncountedWritesOf(org, 5, sized);
        return [{ id: '001TGT', success: true, errors: [] }];
      });
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({
          DataStorageMB: { Max: 5, Remaining: 5 },
          DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
        })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);

      await handler.handle(buildMsg('seed:csv:execute', csvPayload({ orgId: org })));

      await vi.waitFor(() => expect(writer.insert).toHaveBeenCalled());
      expect(whileWriting).toMatchObject({ runs: 1, writing: 1 });
      // Ended, what it wrote is taken off, no longer as still writing.
      await vi.waitFor(() =>
        expect(uncountedWritesOf(org, 5, sized)).toEqual({ mb: 2 / 1024, runs: 1, minutes: 1 }),
      );
    });

    it('lets an upsert past the storage left through to its question: what it updates takes no room', async () => {
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({
          DataStorageMB: { Max: 5, Remaining: 5 },
          DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
        })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      const records = Array.from({ length: 3000 }, (_, i) => ({ name: `Acme ${i}` }));

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ records, externalIdField: 'Name' })),
      );

      expect(
        posted(deps, 'seed:csv:error').map((e) => (e.payload as { code?: string }).code),
      ).not.toContain('CSV_STORAGE_EXCEEDED');
    });

    it('refuses an import past the API requests the org has left today, writing nothing', async () => {
      // Nothing compared them: an import into an org whose integrations had
      // used the day's requests stopped part way through.
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({ DailyApiRequests: { Max: 15_000, Remaining: 2 } })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      const records = Array.from({ length: 25_000 }, (_, i) => ({ name: `Acme ${i}` }));

      await handler.handle(buildMsg('seed:csv:execute', csvPayload({ records })));

      expect(writer.insert).not.toHaveBeenCalled();
      const [error] = posted(deps, 'seed:csv:error');
      expect((error.payload as { code?: string }).code).toBe('API_BUDGET_EXCEEDED');
      // No duplicate rule watches the accounts: the writer sends the 25,000
      // rows in one job, about 441 seconds at 60 rows a second read every
      // five, its results read three ways: 96 calls. Counted 15, as three
      // jobs of five calls. Then what the run reads as it writes: the limits
      // its gate reads, who it writes as; the read of the target's
      // automation just before, which says it sent one; and the describe
      // that finds the fields holding an email address or a phone number.
      expect(String((error.payload as { message?: string }).message)).toContain(
        `The run takes about ${96 + 4 + 1 + 1} API requests`,
      );
      // The writer sends again the rows the org refuses for a lock, which no
      // estimate counts: the refusal says so, as Sync's does.
      expect(String((error.payload as { message?: string }).message)).toContain(
        `${LOCK_RESENDS_NOT_COUNTED} Nothing was written.`,
      );
    });

    it('counts the reads that keep the dates it moves on the records of the other runs of the org', async () => {
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({ DailyApiRequests: { Max: 15_000, Remaining: 2 } })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      const records = Array.from({ length: 450 }, (_, i) => ({ name: `Acme ${i}` }));
      const priced = async (): Promise<number> => {
        vi.mocked(deps.broker.postToWebview).mockClear();
        await handler.handle(
          buildMsg('seed:csv:execute', csvPayload({ records, orgId: DATED_ORG })),
        );
        const { message } = posted(deps, 'seed:csv:error')[0]?.payload as { message: string };
        return Number(/The run takes about (\d+) API requests/.exec(message)?.[1]);
      };
      const alone = await priced();
      noteStorageWritten(DATED_ORG, { Account: 1 }, { over: [] });

      // A describe, and, for each call of 200, what it goes under, before and
      // after it, three levels up, and its rows.
      expect(await priced()).toBe(alone + 1 + 3 * 7);
    });

    it('counts the API requests of the rows it sends alone, not of one left out for a number it cannot read', async () => {
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({ DailyApiRequests: { Max: 15_000, Remaining: 2 } })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      const { columnMappings } = csvPayload() as { columnMappings: unknown[] };

      await handler.handle(
        buildMsg(
          'seed:csv:execute',
          csvPayload({
            records: Array.from({ length: 201 }, (_, i) => ({
              name: `Acme ${i}`,
              staff: i === 0 ? 'twelve' : '12',
            })),
            columnMappings: [
              ...columnMappings,
              {
                csvHeader: 'staff',
                sfFieldApiName: 'NumberOfEmployees',
                sfFieldType: 'int',
                sfFieldLength: null,
              },
            ],
          }),
        ),
      );

      expect(writer.insert).not.toHaveBeenCalled();
      // The 200 rows left go in one REST call; the 201 of the file were
      // priced as a Bulk API job, past what goes by REST.
      const [error] = posted(deps, 'seed:csv:error');
      expect(String((error.payload as { message?: string }).message)).toContain(
        `The run takes about ${1 + 4 + 1 + 1} API requests`,
      );
    });

    it('counts the read of the target’s automation it sent just before its gate, the most a read sends when it said nothing', async () => {
      // Its time ran out: the read said nothing of what it sent, which may
      // all have reached the org. Every row may go again by REST, the rules
      // not read.
      handler.setTargetAutomation({
        read: async () => Promise.reject(new Error('the org did not answer within 60 s')),
      });
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({ DailyApiRequests: { Max: 15_000, Remaining: 2 } })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      const records = Array.from({ length: 25_000 }, (_, i) => ({ name: `Acme ${i}` }));

      await handler.handle(buildMsg('seed:csv:execute', csvPayload({ records })));

      expect(writer.insert).not.toHaveBeenCalled();
      const [error] = posted(deps, 'seed:csv:error');
      expect(String((error.payload as { message?: string }).message)).toContain(
        `The run takes about ${96 + 125 + 4 + AUTOMATION_READ_MOST + 1} API requests`,
      );
    });

    it('counts again by REST the rows a duplicate rule watching the object may refuse in the job', async () => {
      // The writer sends what a rule refused in a job again, 200 rows a
      // call, with the header that lets its matches be saved: every row of
      // 25,000 accounts may go so, 125 calls past the job's 96.
      handler.setTargetAutomation({
        read: async (_orgId: string, objects: readonly string[]) => ({
          ...(await nothingFires(_orgId, objects)),
          objects: [
            {
              objectApiName: 'Account',
              flows: [],
              triggers: [],
              duplicateRules: [{ name: 'Standard Account Rule', developerName: 'Standard_Rule' }],
            },
          ],
        }),
      });
      mockGetConn.mockResolvedValue({
        describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
        request: vi.fn(async () => ({ DailyApiRequests: { Max: 15_000, Remaining: 2 } })),
        limitInfo: undefined,
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      const records = Array.from({ length: 25_000 }, (_, i) => ({ name: `Acme ${i}` }));

      await handler.handle(buildMsg('seed:csv:execute', csvPayload({ records })));

      expect(writer.insert).not.toHaveBeenCalled();
      const [error] = posted(deps, 'seed:csv:error');
      expect(String((error.payload as { message?: string }).message)).toContain(
        `The run takes about ${96 + 125 + 4 + 1 + 1} API requests`,
      );
    });

    it('counts an upsert apart: it says it wrote a row, not whether it created it', async () => {
      const store = recordingStore();

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ externalIdField: 'Ext_Id__c' })),
      );

      expect(new AuditTrailStore(store).list().entries[0].objects).toEqual([
        { objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 0, upserted: 1 },
      ]);
    });

    describe('an import a cancel stopped', () => {
      /** The id the import runs under: its request's. */
      const OPERATION_ID = 'msg-seed:csv:execute';

      let registry: BackgroundOperationRegistry;
      beforeEach(() => {
        registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
      });

      it('records one stopped before its first row as stopped, under the code that says why', async () => {
        // Read as partial, an import that wrote nothing said it had put part
        // of its rows in the org.
        const store = recordingStore();
        mockGetConn.mockImplementation(async () => {
          registry.abort(OPERATION_ID);
          return {
            describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
            limitInfo: undefined,
          } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>;
        });

        await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

        expect(writer.insert).not.toHaveBeenCalled();
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'seed_csv_import',
            outcome: 'stopped',
            objects: [],
            details: { code: 'IMPORT_CANCELLED' },
          }),
        ]);
        // It carried no row: no lineage names it.
        expect(new LineageStore(store).get()).toBeNull();
      });

      it('records one whose upload the cancel aborted as stopped too: no row landed and none was refused', async () => {
        const store = recordingStore();
        writer.insert.mockImplementation(async () => {
          registry.abort(OPERATION_ID);
          throw new WriteCancelledError('Account');
        });

        await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({ outcome: 'stopped', details: { code: 'IMPORT_CANCELLED' } }),
        ]);
      });

      it('keeps one as cancelled once a row landed, as a Sync run the user stopped', async () => {
        const store = recordingStore();
        writer.insert.mockImplementation(async () => {
          registry.abort(OPERATION_ID);
          throw new WriteCancelledError('Account', [{ id: '001TGT1', success: true, errors: [] }]);
        });

        await handler.handle(
          buildMsg(
            'seed:csv:execute',
            csvPayload({ records: [{ name: 'Acme' }, { name: 'Beta' }] }),
          ),
        );

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'cancelled',
            // Beta never went: read without it, the file held Acme alone.
            objects: [
              {
                objectApiName: 'Account',
                created: 1,
                updated: 0,
                deleted: 0,
                failed: 0,
                notSent: 1,
              },
            ],
            details: { startedAt: expect.any(String) },
          }),
        ]);
      });
    });

    it('records an import that failed after it started as failed, and one never started not at all', async () => {
      const store = recordingStore();
      writer.insert.mockRejectedValue(new Error('Bulk job failed'));
      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      mockGetConn.mockRejectedValue(new Error('No credentials for org tgt-org'));
      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({ outcome: 'failure', objects: [] }),
      ]);
    });
  });

  describe('seed:csv:execute', () => {
    /** The dependencies each run handed to the (mocked) BulkDataWriter. */
    function writerDeps(): Array<ConstructorParameters<typeof BulkDataWriter>[0]> {
      return vi.mocked(BulkDataWriter).mock.calls.map((call) => call[0]);
    }

    it('writes through the injected Bulk API job limiter, the same one every run', async () => {
      const bulkManager = new BulkApiManager(2);
      deps.bulkManager = bulkManager;

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));
      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      const managers = writerDeps().map((d) => d.bulkManager);
      expect(managers).toHaveLength(2);
      expect(managers[0]).toBe(bulkManager);
      expect(managers[1]).toBe(bulkManager);
    });

    it('bounds concurrent bulk jobs with the default limit when none is injected', async () => {
      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(writerDeps()[0].bulkManager.maxConcurrentJobs).toBe(
        DEFAULT_ROBUSTNESS_CONFIG.bulk.maxConcurrentJobs,
      );
    });

    it('coerces cell values and skips unmapped columns before writing', async () => {
      await handler.handle(
        buildMsg(
          'seed:csv:execute',
          csvPayload({
            records: [
              {
                name: 'Acme',
                active: 'true',
                employees: '42',
                note: 'null',
                skip: 'x',
              },
            ],
            columnMappings: [
              {
                csvHeader: 'name',
                sfFieldApiName: 'Name',
                sfFieldType: 'string',
                sfFieldLength: 255,
              },
              {
                csvHeader: 'active',
                sfFieldApiName: 'Active__c',
                sfFieldType: 'boolean',
                sfFieldLength: null,
              },
              {
                csvHeader: 'employees',
                sfFieldApiName: 'NumberOfEmployees',
                sfFieldType: 'int',
                sfFieldLength: null,
              },
              {
                csvHeader: 'note',
                sfFieldApiName: 'Description',
                sfFieldType: 'textarea',
                sfFieldLength: null,
              },
              // Empty target = column deliberately left unmapped in the wizard.
              {
                csvHeader: 'skip',
                sfFieldApiName: '',
                sfFieldType: '',
                sfFieldLength: null,
              },
            ],
          }),
        ),
      );

      expect(writer.insert).toHaveBeenCalledWith(
        'Account',
        [
          {
            Name: 'Acme',
            Active__c: true,
            NumberOfEmployees: 42,
            Description: null,
          },
        ],
        200,
      );
    });

    it('writes the numerals of a text field as the file writes them, a number field’s as a number', async () => {
      await handler.handle(
        buildMsg(
          'seed:csv:execute',
          csvPayload({
            records: [{ name: 'Acme', code: '000042', zip: '01234', revenue: '1500.5' }],
            columnMappings: [
              {
                csvHeader: 'name',
                sfFieldApiName: 'Name',
                sfFieldType: 'string',
                sfFieldLength: 255,
              },
              {
                csvHeader: 'code',
                sfFieldApiName: 'AccountNumber',
                sfFieldType: 'string',
                sfFieldLength: 40,
              },
              {
                csvHeader: 'zip',
                sfFieldApiName: 'BillingPostalCode',
                sfFieldType: 'string',
                sfFieldLength: 20,
              },
              {
                csvHeader: 'revenue',
                sfFieldApiName: 'AnnualRevenue',
                sfFieldType: 'currency',
                sfFieldLength: null,
              },
            ],
          }),
        ),
      );

      expect(writer.insert).toHaveBeenCalledWith(
        'Account',
        [
          {
            Name: 'Acme',
            AccountNumber: '000042',
            BillingPostalCode: '01234',
            AnnualRevenue: 1500.5,
          },
        ],
        200,
      );
    });

    it('counts failures and caps the errors carried back to the webview', async () => {
      const outcomes = Array.from({ length: 150 }, () => ({
        success: false,
        errors: ['REQUIRED_FIELD_MISSING: Name'],
      }));
      writer.insert.mockResolvedValue(outcomes);

      await handler.handle(
        buildMsg(
          'seed:csv:execute',
          csvPayload({
            records: Array.from({ length: 150 }, () => ({ name: 'Acme' })),
          }),
        ),
      );

      const responses = posted(deps, 'seed:csv:execute:response');
      const payload = responses[0].payload as unknown as {
        insertedCount: number;
        failedCount: number;
        errors: string[];
      };
      expect(payload.insertedCount).toBe(0);
      expect(payload.failedCount).toBe(150);
      expect(payload.errors).toHaveLength(100);
    });

    it('upserts when the payload carries an external ID field', async () => {
      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ externalIdField: 'External_Id__c' })),
      );

      expect(writer.upsert).toHaveBeenCalledWith(
        'Account',
        'External_Id__c',
        [{ Name: 'Acme' }],
        200,
      );
      expect(writer.insert).not.toHaveBeenCalled();
    });

    it('reports execute failures on operation:failed as retryable', async () => {
      writer.insert.mockRejectedValue(new Error('bulk write exploded'));

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      const failures = posted(deps, 'operation:failed');
      expect(failures).toHaveLength(1);
      expect(failures[0].payload as unknown).toMatchObject({
        error: 'bulk write exploded',
        retryable: true,
      });
    });

    describe('an import a cancel stopped', () => {
      /** The id the import runs under: its request's. */
      const OPERATION_ID = 'msg-seed:csv:execute';

      let registry: BackgroundOperationRegistry;
      beforeEach(() => {
        registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
      });

      it('writes no row when the cancel came before the write, and ends as aborted', async () => {
        // Nothing but an upload of more than ten thousand rows looked at the
        // cancel: every other import wrote all of its rows.
        mockGetConn.mockImplementation(async () => {
          registry.abort(OPERATION_ID);
          return {
            describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Name', type: 'string' }] }),
            limitInfo: undefined,
          } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>;
        });

        await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

        expect(writer.insert).not.toHaveBeenCalled();
        expect(posted(deps, 'operation:failed')).toEqual([]);
        expect(posted(deps, 'operation:completed')[0].payload as unknown).toEqual({
          operationId: OPERATION_ID,
          result: { aborted: true, insertedCount: 0, failedCount: 0 },
        });
        expect(registry.get(OPERATION_ID)?.status).toBe('aborted');
        expect(posted(deps, 'seed:csv:execute:response')[0].payload as unknown).toEqual({
          insertedCount: 0,
          failedCount: 0,
          errors: [],
          cancelled: true,
          notSent: 1,
        });
      });

      it('ends as aborted when the cancel aborted the upload of its rows', async () => {
        writer.insert.mockImplementation(async () => {
          registry.abort(OPERATION_ID);
          throw new WriteCancelledError('Account');
        });

        await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

        expect(posted(deps, 'operation:failed')).toEqual([]);
        expect(posted(deps, 'operation:completed')[0].payload as unknown).toMatchObject({
          result: { aborted: true, insertedCount: 0 },
        });
      });

      it('counts the rows written before the cancel stopped the write between two batches', async () => {
        // Those rows stay in the org: an import that left them out said it
        // wrote nothing.
        writer.insert.mockImplementation(async () => {
          registry.abort(OPERATION_ID);
          throw new WriteCancelledError('Account', [
            { id: '001TGT1', success: true, errors: [] },
            { success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
          ]);
        });

        await handler.handle(
          buildMsg(
            'seed:csv:execute',
            csvPayload({ records: ['Acme', 'Beta', 'Gamma', 'Delta'].map((name) => ({ name })) }),
          ),
        );

        expect(posted(deps, 'operation:completed')[0].payload as unknown).toEqual({
          operationId: OPERATION_ID,
          result: { aborted: true, insertedCount: 1, failedCount: 1 },
        });
        // And the two of the file that never went.
        expect(posted(deps, 'seed:csv:execute:response')[0].payload as unknown).toEqual({
          insertedCount: 1,
          failedCount: 1,
          errors: ['REQUIRED_FIELD_MISSING: Name'],
          cancelled: true,
          notSent: 2,
        });
      });

      it('still fails when the write fails while the cancel is pending', async () => {
        writer.insert.mockImplementation(async () => {
          registry.abort(OPERATION_ID);
          throw new Error('bulk write exploded');
        });

        await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

        expect(posted(deps, 'operation:completed')).toEqual([]);
        expect(posted(deps, 'operation:failed')[0].payload as unknown).toMatchObject({
          operationId: OPERATION_ID,
          error: 'bulk write exploded',
        });
      });
    });
  });

  describe('what an import created, kept for its removal', () => {
    const OPERATION_ID = 'msg-seed:csv:execute';
    const fakeId = (prefix: string, n: number): string =>
      `${prefix}${String(n).padStart(12, '0')}AAA`;
    let storage: string;
    let runs: SeedRunCreations;

    /** The calls hook the run handed the (mocked) writer. */
    const callsOfTheWriter = () => {
      const calls = vi.mocked(BulkDataWriter).mock.calls.at(-1)?.[0].calls;
      if (!calls) throw new Error('the writer was handed no calls hook');
      return calls;
    };
    const response = () =>
      posted(deps, 'seed:csv:execute:response')[0]?.payload as unknown as Record<string, unknown>;

    beforeEach(() => {
      storage = mkdtempSync(join(tmpdir(), 'sandforge-csv-runs-'));
      runs = nodeSeedRunCreations(storage);
      handler.setRunCreations(runs);
    });
    afterEach(() => {
      rmSync(storage, { recursive: true, force: true });
    });

    it('keeps what an import inserted as each call answers, named a CSV import, and answers with the id it is kept under', async () => {
      const running: boolean[] = [];
      writer.insert.mockImplementation(async () => {
        const calls = callsOfTheWriter();
        running.push(handler.isRunning(OPERATION_ID));
        calls.sending('Account', 'insert', 2);
        const outcomes = [
          { id: fakeId('001', 1), success: true, errors: [] },
          { success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
        ];
        calls.answered('Account', 'insert', outcomes);
        return outcomes;
      });

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(running).toEqual([true]);
      expect(handler.isRunning(OPERATION_ID)).toBe(false);
      expect(response()).toMatchObject({ insertedCount: 1, failedCount: 1, runId: OPERATION_ID });
      const kept = await nodeSeedRunCreations(storage).get(OPERATION_ID);
      expect(kept).toMatchObject({
        origin: 'csv',
        targetOrgId: 'tgt-org',
        end: { status: 'partial' },
        created: [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }],
      });
    });

    it('keeps of an upsert only the rows the org created, the ones it wrote over being the org own records', async () => {
      writer.upsert.mockImplementation(async () => {
        const outcomes = [
          { id: fakeId('001', 1), success: true, created: false, errors: [] },
          { id: fakeId('001', 2), success: true, created: true, errors: [] },
        ];
        callsOfTheWriter().sending('Account', 'upsert', 2);
        callsOfTheWriter().answered('Account', 'upsert', outcomes);
        return outcomes;
      });

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ externalIdField: 'External_Id__c' })),
      );

      expect((await runs.get(OPERATION_ID))?.created).toEqual([
        { objectApiName: 'Account', ids: [fakeId('001', 2)] },
      ]);
    });

    it('names no run, and keeps nothing, of an import that created nothing', async () => {
      writer.upsert.mockImplementation(async () => {
        const outcomes = [{ id: fakeId('001', 1), success: true, created: false, errors: [] }];
        callsOfTheWriter().sending('Account', 'upsert', 1);
        callsOfTheWriter().answered('Account', 'upsert', outcomes);
        return outcomes;
      });

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ externalIdField: 'External_Id__c' })),
      );

      expect(response().runId).toBeUndefined();
      expect(await runs.list()).toEqual([]);
    });

    it('keeps what an import wrote before a cancel or a failure, its end said', async () => {
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      writer.insert.mockImplementationOnce(async () => {
        callsOfTheWriter().sending('Account', 'insert', 1);
        callsOfTheWriter().answered('Account', 'insert', [
          { id: fakeId('001', 1), success: true, errors: [] },
        ]);
        registry.abort(OPERATION_ID);
        throw new WriteCancelledError('Account', [
          { id: fakeId('001', 1), success: true, errors: [] },
        ]);
      });

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(response()).toMatchObject({ cancelled: true, runId: OPERATION_ID });
      expect(await runs.get(OPERATION_ID)).toMatchObject({
        end: { status: 'partial', cancelled: true },
        created: [{ objectApiName: 'Account', ids: [fakeId('001', 1)] }],
      });

      await runs.updateRemoval(OPERATION_ID, () => ({}));
      writer.insert.mockImplementationOnce(async () => {
        callsOfTheWriter().sending('Contact', 'insert', 1);
        callsOfTheWriter().answered('Contact', 'insert', [
          { id: fakeId('003', 1), success: true, errors: [] },
        ]);
        throw new Error('bulk write exploded');
      });
      const failing = new SeedCsvHandler(deps);
      failing.setTargetAutomation({ read: nothingFires });
      failing.setRunCreations(runs);
      await failing.handle(
        inboundRequest({
          id: 'msg-failed',
          type: 'seed:csv:execute',
          timestamp: Date.now(),
          payload: csvPayload({ objectApiName: 'Contact' }),
        } as BaseMessage),
      );

      expect(await runs.get('msg-failed')).toMatchObject({
        origin: 'csv',
        end: { status: 'failure' },
        created: [{ objectApiName: 'Contact', ids: [fakeId('003', 1)] }],
      });
    });
  });

  describe('in Live Operations', () => {
    /** The id the import runs under: its request's. */
    const OPERATION_ID = 'msg-seed:csv:execute';

    let tracker: LiveOperationTracker;
    let registry: BackgroundOperationRegistry;
    beforeEach(() => {
      tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
    });
    afterEach(() => {
      tracker.dispose();
    });

    it('lists an import the org refused a row of as partial', async () => {
      writer.insert.mockResolvedValue([
        { id: '001TGT1', success: true, errors: [] },
        { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
      ]);

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ records: [{ name: 'Acme' }, { name: 'Beta' }] })),
      );

      expect(tracker.get(OPERATION_ID)).toMatchObject({
        status: 'partial',
        atEnd: { records: 2, of: 2 },
      });
    });

    it('lists an import while it runs, with its rows, under the id its Cancel reaches it by', async () => {
      let listed: LiveOperation[] = [];
      writer.insert.mockImplementation(async () => {
        const { onProgress } = vi.mocked(BulkDataWriter).mock.calls[0][0] as unknown as {
          onProgress: (processed: number, total: number, label: string) => void;
        };
        onProgress(1, 2, 'Account: 1/2');
        listed = tracker.getAll().map((op) => ({ ...op }));
        return [
          { id: '001TGT1', success: true, errors: [] },
          { id: '001TGT2', success: true, errors: [] },
        ];
      });

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ records: [{ name: 'Acme' }, { name: 'Beta' }] })),
      );

      expect(listed).toEqual([
        expect.objectContaining({
          operationId: OPERATION_ID,
          module: 'csv',
          status: 'running',
          percentage: 50,
          processedRecords: 1,
          totalRecords: 2,
        }),
      ]);
      expect(registry.get(OPERATION_ID)).toBeDefined();
      expect(tracker.get(OPERATION_ID)).toMatchObject({
        status: 'completed',
        atEnd: { records: 2, of: 2 },
      });
    });

    it('ends an import whose write failed as failed, with its error', async () => {
      writer.insert.mockRejectedValue(new Error('bulk write exploded'));

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(tracker.get(OPERATION_ID)).toMatchObject({
        status: 'failed',
        error: 'bulk write exploded',
      });
    });

    it('ends an import that wrote no row as failed, with the first refusal', async () => {
      writer.insert.mockResolvedValue([
        { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
      ]);

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(tracker.get(OPERATION_ID)).toMatchObject({
        status: 'failed',
        error: 'REQUIRED_FIELD_MISSING: Name',
        atEnd: { records: 1, of: 1 },
      });
    });

    it('ends an import a cancel stopped as cancelled', async () => {
      writer.insert.mockImplementation(async () => {
        registry.abort(OPERATION_ID);
        throw new WriteCancelledError('Account', [{ id: '001TGT1', success: true, errors: [] }]);
      });

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ records: [{ name: 'Acme' }, { name: 'Beta' }] })),
      );

      // One of its two rows was in: it was listed at none of them.
      expect(tracker.get(OPERATION_ID)).toMatchObject({
        status: 'cancelled',
        percentage: 50,
        atEnd: { records: 1, of: 2 },
      });
    });
  });

  describe('how an import ends, in the recent operations and the registry', () => {
    /** The id the import runs under: its request's. */
    const OPERATION_ID = 'msg-seed:csv:execute';

    let registry: BackgroundOperationRegistry;
    beforeEach(() => {
      registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
    });

    /** Two rows to import: the writer's answer decides how the import ends. */
    const twoRows = (): Record<string, unknown> =>
      csvPayload({ records: [{ name: 'Acme' }, { name: 'Beta' }] });

    it('ends an import that wrote no row as failed, with the first refusal', async () => {
      writer.insert.mockResolvedValue([
        { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
        { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
      ]);

      await handler.handle(buildMsg('seed:csv:execute', twoRows()));

      // `failure` is what the recent operations read as Failed.
      expect(posted(deps, 'operation:completed')[0].payload as unknown).toEqual({
        operationId: OPERATION_ID,
        result: { status: 'failure', insertedCount: 0, failedCount: 2 },
      });
      await vi.waitFor(() => expect(registry.get(OPERATION_ID)?.status).toBe('failed'));
      expect(registry.get(OPERATION_ID)?.resultSummary).toBe('REQUIRED_FIELD_MISSING: Name');
    });

    it('ends an import that wrote some rows as partial', async () => {
      writer.insert.mockResolvedValue([
        { id: '001TGT1', success: true, errors: [] },
        { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING: Name'] },
      ]);

      await handler.handle(buildMsg('seed:csv:execute', twoRows()));

      expect(posted(deps, 'operation:completed')[0].payload as unknown).toEqual({
        operationId: OPERATION_ID,
        result: { status: 'partial', insertedCount: 1, failedCount: 1 },
      });
      await vi.waitFor(() => expect(registry.get(OPERATION_ID)?.status).toBe('completed'));
    });

    it('ends an import that wrote every row as a success', async () => {
      writer.insert.mockResolvedValue([
        { id: '001TGT1', success: true, errors: [] },
        { id: '001TGT2', success: true, errors: [] },
      ]);

      await handler.handle(buildMsg('seed:csv:execute', twoRows()));

      expect(posted(deps, 'operation:completed')[0].payload as unknown).toEqual({
        operationId: OPERATION_ID,
        result: { status: 'success', insertedCount: 2, failedCount: 0 },
      });
      await vi.waitFor(() => expect(registry.get(OPERATION_ID)?.status).toBe('completed'));
    });
  });

  describe('production guard', () => {
    /** Wire a mock ProductionGuard into deps.infraServices and return its spies. */
    function wireGuard(behavior: {
      allowed: boolean;
      requiresConfirmation?: boolean;
      blockedReason?: string;
      confirmed?: boolean;
    }): {
      check: ReturnType<typeof vi.fn>;
      confirmIfNeeded: ReturnType<typeof vi.fn>;
    } {
      const check = vi.fn().mockReturnValue({
        allowed: behavior.allowed,
        requiresConfirmation: behavior.requiresConfirmation ?? false,
        blockedReason: behavior.blockedReason,
        warnings: [],
        impactSummary: 'INSERT 1 Account record(s) on production org tgt-org [module: seed]',
      });
      const confirmIfNeeded = vi.fn().mockResolvedValue(behavior.confirmed ?? true);
      deps.infraServices = {
        performanceTracker: { start: vi.fn(), complete: vi.fn() },
        productionGuard: { check, confirmIfNeeded },
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      return { check, confirmIfNeeded };
    }

    function mockTargetOrgType(orgType: string): void {
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType,
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);
    }

    it('refuses with NOT_INITIALIZED, writing nothing, when no Production Guard was injected', async () => {
      // A host that never wired the guard used to skip it and import on.
      deps.infraServices = undefined;
      mockTargetOrgType('Production');

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(writer.insert).not.toHaveBeenCalled();
      expect(writer.upsert).not.toHaveBeenCalled();
      const failed = posted(deps, 'operation:failed') as Array<
        BaseMessage & { payload: { code?: string; retryable?: boolean } }
      >;
      expect(failed).toHaveLength(1);
      expect(failed[0].payload).toMatchObject({ code: 'NOT_INITIALIZED', retryable: false });
      expect(posted(deps, 'seed:csv:execute:response')).toHaveLength(0);
      // The page's request is answered on its own channel, correlated, with
      // the code: on `operation:failed` alone it waited out its two minutes.
      const answered = posted(deps, 'seed:csv:error') as Array<
        BaseMessage & { payload: { code?: string; retryable?: boolean } }
      >;
      expect(answered).toHaveLength(1);
      expect(answered[0].correlationId).toBe('msg-seed:csv:execute');
      expect(answered[0].payload).toMatchObject({ code: 'NOT_INITIALIZED', retryable: false });
      // Recorded as the guard's own refusals are, with the code that says why.
      const trail = vi
        .mocked(deps.configStore.set)
        .mock.calls.filter(([key]) => key === 'audit:trail');
      expect(trail.at(-1)?.[1]).toEqual([
        expect.objectContaining({
          action: 'seed_csv_import',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    it('resolves the guard tier from the target org and imports once confirmed', async () => {
      const guard = wireGuard({
        allowed: true,
        requiresConfirmation: true,
        confirmed: true,
      });
      mockTargetOrgType('Production');

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(guard.check.mock.calls[0][0]).toMatchObject({
        orgId: 'tgt-org',
        orgTier: 'production',
        operation: 'insert',
        objectName: 'Account',
        recordCount: 1,
        module: 'seed',
      });
      expect(guard.check).toHaveBeenCalledTimes(1);
      expect(writer.insert).toHaveBeenCalledTimes(1);
      expect(posted(deps, 'seed:csv:execute:response')).toHaveLength(1);
    });

    it('declares an external-ID import as an upsert to the guard', async () => {
      const guard = wireGuard({ allowed: true });
      mockTargetOrgType('Scratch');

      await handler.handle(
        buildMsg('seed:csv:execute', csvPayload({ externalIdField: 'External_Id__c' })),
      );

      expect(guard.check.mock.calls[0][0]).toMatchObject({
        orgTier: 'scratch',
        operation: 'upsert',
      });
    });

    it('blocks the import when the guard refuses — no write, retryable operation:failed', async () => {
      const guard = wireGuard({
        allowed: false,
        blockedReason: 'insert is not allowed on production org tgt-org',
      });
      mockTargetOrgType('Production');

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(guard.check).toHaveBeenCalledTimes(1);
      expect(guard.confirmIfNeeded).not.toHaveBeenCalled();
      expect(writer.insert).not.toHaveBeenCalled();
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(posted(deps, 'seed:csv:execute:response')).toHaveLength(0);

      const failures = posted(deps, 'operation:failed');
      expect(failures).toHaveLength(1);
      expect(failures[0].payload as unknown).toEqual({
        operationId: 'msg-seed:csv:execute',
        error:
          'Operation blocked by Production Guard: insert is not allowed on production org tgt-org',
        retryable: true,
      });
      // Answered where the page's request waits, with the code it translates:
      // it waited out its two minutes on operation:failed alone.
      const errors = posted(deps, 'seed:csv:error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        correlationId: 'msg-seed:csv:execute',
        payload: { code: 'GUARD_BLOCKED' },
      });
    });

    it('falls back to the impact summary when the guard blocks without a reason', async () => {
      wireGuard({ allowed: false });
      mockTargetOrgType('Production');

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      const failures = posted(deps, 'operation:failed');
      expect((failures[0].payload as { error: string }).error).toBe(
        'Operation blocked by Production Guard: INSERT 1 Account record(s) on production org tgt-org [module: seed]',
      );
    });

    it('cancels the import when the user declines confirmation — no write, not retryable', async () => {
      const guard = wireGuard({
        allowed: true,
        requiresConfirmation: true,
        confirmed: false,
      });
      mockTargetOrgType('Production');

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(guard.confirmIfNeeded).toHaveBeenCalledTimes(1);
      expect(writer.insert).not.toHaveBeenCalled();
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(posted(deps, 'operation:started')).toHaveLength(0);
      expect(posted(deps, 'seed:csv:execute:response')).toHaveLength(0);

      const failures = posted(deps, 'operation:failed');
      expect(failures).toHaveLength(1);
      expect(failures[0].payload as unknown).toEqual({
        operationId: 'msg-seed:csv:execute',
        error: 'Operation cancelled by user (confirmation declined).',
        retryable: false,
      });
      const errors = posted(deps, 'seed:csv:error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        correlationId: 'msg-seed:csv:execute',
        payload: { code: 'GUARD_DECLINED' },
      });
    });

    it('asks before importing into an org the registry does not know, and writes nothing when declined', async () => {
      // A real guard, and getOrg left unstubbed: nothing shows 'tgt-org' is a
      // sandbox. It was classed as development, so the rows went straight to
      // the writer without a word to the user.
      const requestConfirmation = vi.fn().mockResolvedValue(false);
      const guard = new ProductionGuard({ requestConfirmation });
      const check = vi.spyOn(guard, 'check');
      deps.infraServices = {
        performanceTracker: { start: vi.fn(), complete: vi.fn() },
        productionGuard: guard,
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));

      expect(requestConfirmation).toHaveBeenCalledWith(
        'INSERT 1 Account record(s) on production org tgt-org [module: seed]',
        'production',
      );
      expect(check.mock.calls.map(([request]) => request.orgTier)).toEqual(['production']);
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(writer.insert).not.toHaveBeenCalled();
      expect(writer.upsert).not.toHaveBeenCalled();
      expect(posted(deps, 'operation:failed')[0].payload as unknown).toEqual({
        operationId: 'msg-seed:csv:execute',
        error: 'Operation cancelled by user (confirmation declined).',
        retryable: false,
      });
    });

    it('does not leave a declined import listed as running', async () => {
      // Registered before the question was asked; left unsettled, it stayed
      // "running" in Live Operations for the rest of the session.
      const registry = new BackgroundOperationRegistry();
      handler.setRegistry(registry);
      deps.infraServices = {
        performanceTracker: { start: vi.fn(), complete: vi.fn() },
        productionGuard: new ProductionGuard({
          requestConfirmation: vi.fn().mockResolvedValue(false),
        }),
        offlineManager: undefined,
        piiDetector: undefined,
      } as unknown as NonNullable<HandlerDeps['infraServices']>;

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(registry.getRunning()).toEqual([]);
    });

    it('tells the model the object and batch size a failed import was writing to', async () => {
      // The prompt is all the model sees: without the run behind it, an org
      // error arrives as a bare sentence and the answer fits any import.
      const provider = vi.fn<AIProvider>(function () {
        return Promise.resolve(
          JSON.stringify({ explanation: 'why', suggestions: [], confidence: 0.4 }),
        );
      });
      deps.errorResolver = new ErrorResolver(provider);
      deps.broker = {
        postToWebview: vi.fn(),
        panelCount: 1,
        showFixSuggestion: vi.fn(),
      } as unknown as HandlerDeps['broker'];
      writer.insert.mockRejectedValue(new Error('SOMETHING_WE_HAVE_NEVER_SEEN: odd'));

      await handler.handle(buildMsg('seed:csv:execute', csvPayload()));
      await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));

      const [prompt] = provider.mock.calls[0];
      expect(prompt).toContain('Module: seed');
      expect(prompt).toContain('Operation: seed:csv:execute');
      expect(prompt).toContain('Target object: Account');
      expect(prompt).toContain('Batch size: 200');
    });
  });
});
