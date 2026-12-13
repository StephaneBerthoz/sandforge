/**
 * The pair a Sync run keeps of a record it wrote goes to the configuration's
 * store once the run's file has the line naming that record.
 *
 * The pairs went by a queue of their own: a pair could be on the disk before
 * the line of the run's file that named its record, and a run killed in
 * between left a pair whose record its removal's sweep took, the next run
 * counting the source record copied. Here the run's answer line is held on
 * its way to the disk: no pair is kept until it is written, through the real
 * orchestrator, `DataSync`, `BulkDataWriter`, the runs' store and the
 * configuration's pairs over the same disk.
 */
import path from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { savedConfigIdMap } from './SyncIdMap.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { SyncRunCreations, type SyncRunCreationsDeps } from './SyncRunCreations.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const RUN = 'run-pairs';

const SOURCE = [1, 2].map((n) => ({ Id: fakeId('001', n), Name: `Account ${n}` }));
const DESCRIBE = targetWriteFieldsOf({
  name: 'Account',
  fields: [{ name: 'Name', createable: true, type: 'string' }],
});

const ACCOUNTS: SyncObjectConfig = {
  objectApiName: 'Account',
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 2,
  insertOrder: 0,
};

const CONFIG: SyncConfig = {
  id: 'cfg-pairs',
  name: 'Accounts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [ACCOUNTS],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

/** A disk in memory whose write of the run's answer line waits until the test lets it go. */
function diskHoldingTheAnswer() {
  const files = new Map<string, string>();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding = false;
  const deps: SyncRunCreationsDeps = {
    storagePath: path.join(path.sep, 'storage'),
    readFile: async (filePath) => {
      const text = files.get(filePath);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (filePath, content) => {
      files.set(filePath, content);
    },
    appendFile: async (filePath, content) => {
      if (filePath.endsWith(`${RUN}.ndjson`) && content.includes('"created"')) {
        holding = true;
        await held;
      }
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    rename: async (from, to) => {
      const text = files.get(from);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      files.set(to, text);
      files.delete(from);
    },
    mkdir: async () => undefined,
    rm: async (filePath) => {
      files.delete(filePath);
    },
    listFiles: async () => [],
  };
  return { deps, release: () => release(), holding: () => holding };
}

describe('SyncOrchestrator — a pair kept once the line naming its record is written', () => {
  it("keeps no pair of the configuration before the run's file has the answer that names its record", async () => {
    const disk = diskHoldingTheAnswer();
    const runs = new SyncRunCreations(disk.deps);
    const idMap = runs.idMap();
    const recorder = runs.recorder({
      runId: RUN,
      configId: CONFIG.id,
      configName: CONFIG.name,
      sourceOrgId: CONFIG.sourceOrgId,
      targetOrgId: CONFIG.targetOrgId,
    });
    let made = 0;
    const writer = new BulkDataWriter({
      connection: {
        sobject: () => ({
          create: async (rows: unknown[]) =>
            rows.map(() => ({ id: fakeId('001', 900 + ++made), success: true, errors: [] })),
        }),
      } as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(10_000),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls: syncWriterCalls(recorder),
      splitOnLimits: true,
    });
    const unused = async (): Promise<OperationOutcome[]> => [];
    const orchestrator = new SyncOrchestrator({
      dataSync: new DataSync({
        insert: (object, records, size, calls) => writer.insert(object, records, size, calls),
        upsert: unused,
        update: unused,
        delete: unused,
        describeTargetFields: async () => DESCRIBE,
      }),
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      querySource: async () => SOURCE,
      queryTarget: async () => [],
      findInTarget: async () => new Map(),
      describeTargetFields: async () => DESCRIBE,
      readSourceIds: async () => SOURCE.map((row) => row.Id),
      creations: recorder,
      idMap: savedConfigIdMap(idMap, () => true),
    });
    const pairs = async () =>
      (await idMap.load(CONFIG.id, {
        sourceOrgId: CONFIG.sourceOrgId,
        targetOrgId: CONFIG.targetOrgId,
      })) ?? new Map<string, string>();

    const running = orchestrator.execute(CONFIG);
    await vi.waitFor(() => expect(disk.holding()).toBe(true));
    // The call answered, its answer line on its way: no pair yet.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await pairs()).size).toBe(0);
    disk.release();
    const result = await running;

    expect(result.status).toBe('success');
    expect([...(await pairs()).keys()].sort()).toEqual(
      SOURCE.map((row) => row.Id.slice(0, 15)).sort(),
    );
  });
});
