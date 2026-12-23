/**
 * A Sync run of the panel its file stopped before a call says so, not that it
 * was cancelled.
 *
 * The writer stops such a write as a cancel stops one, and the orchestrator
 * read every stop as the person's cancel: the panel's run said `cancelled`
 * and "Cancelled before …", the disk's words in an object's notes alone.
 * Through the real orchestrator, `DataSync`, `BulkDataWriter` and the runs'
 * store over a disk that refuses the second call's line.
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
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { SyncRunCreations, type SyncRunCreationsDeps } from './SyncRunCreations.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const RUN = 'run-file-stopped';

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
  batchSize: 1,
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

/** A disk in memory that refuses, as a full one does, the line of the run's second call. */
function diskRefusingTheSecondCall(): SyncRunCreationsDeps {
  const files = new Map<string, string>();
  let sendings = 0;
  return {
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
      if (content.includes('"sending"') && ++sendings === 2) {
        throw new Error('ENOSPC: no space left on device, write');
      }
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    rename: async () => undefined,
    mkdir: async () => undefined,
    rm: async () => undefined,
    listFiles: async () => [],
  };
}

describe('SyncOrchestrator — a run its file stopped before a call', () => {
  it('says why it stopped and what it never reached, never that it was cancelled', async () => {
    const runs = new SyncRunCreations(diskRefusingTheSecondCall());
    const recorder = runs.recorder({
      runId: RUN,
      configId: CONFIG.id,
      configName: CONFIG.name,
      sourceOrgId: CONFIG.sourceOrgId,
      targetOrgId: CONFIG.targetOrgId,
    });
    let made = 0;
    const sent: number[] = [];
    const writer = new BulkDataWriter({
      connection: {
        sobject: () => ({
          create: async (rows: unknown[]) => {
            sent.push(rows.length);
            return rows.map(() => ({ id: fakeId('001', 900 + ++made), success: true, errors: [] }));
          },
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
      signal: new AbortController().signal,
    });

    const result = await orchestrator.execute(CONFIG);

    expect(sent).toEqual([1]);
    expect(result.cancelled).toBeUndefined();
    expect(result.stoppedByFile).toBe(true);
    expect(result.status).toBe('partial');
    expect(result.error).toBe(
      "The run's file could not take the line of a call (ENOSPC: no space left on device, " +
        'write): the call was not sent, nor any after it, and the run stopped there. Stopped ' +
        'before Account was synced.',
    );
    expect(result.objectResults[0]?.errors.join('\n')).toContain(
      "The run's file could not take the line of a call of Account",
    );
  });
});
