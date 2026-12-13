/**
 * A run of two objects whose lookups name each other, the cycle written
 * last, through the real orchestrator, `DataSync`, `BulkDataWriter` and the
 * runs' store, over a disk that refuses a line once the contacts are in: the
 * run's last call is the update that gives each account its contact. The
 * writer stops on a line its file refuses, no cancel asked; the cycle's pass
 * went on as if nothing stopped it, and the panel's run ended `success`, the
 * update never sent, without a word.
 */
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { DataSync } from './DataSync.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { ConflictResolver } from './ConflictResolver.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { SyncRunCreations, type SyncRunCreationsDeps } from './SyncRunCreations.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { runFileStoppedWords } from '../../core/engine/callLines.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const FULL = 'ENOSPC: no space left on device, write';

const ref = (name: string, to: string) => ({
  name,
  createable: true,
  updateable: true,
  type: 'reference',
  referenceTo: [to],
  nillable: true,
});

const DESCRIBES: Record<string, TargetWriteFields> = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    fields: [
      { name: 'Name', createable: true, type: 'string' },
      ref('Primary_Contact__c', 'Contact'),
    ],
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [{ name: 'LastName', createable: true, type: 'string' }, ref('AccountId', 'Account')],
  }),
};

const SOURCE: Record<string, Array<Record<string, unknown>>> = {
  Account: [
    { Id: fakeId('001', 1), Name: 'Acme', Primary_Contact__c: fakeId('003', 1) },
    { Id: fakeId('001', 2), Name: 'Globex', Primary_Contact__c: fakeId('003', 2) },
  ],
  Contact: [
    { Id: fakeId('003', 1), LastName: 'Roe', AccountId: fakeId('001', 1) },
    { Id: fakeId('003', 2), LastName: 'Doe', AccountId: fakeId('001', 2) },
  ],
};

const insertOf = (objectApiName: string, insertOrder: number): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
});

const CONFIG: SyncConfig = {
  id: 'cfg-cycle-file',
  name: 'Accounts and their contacts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [insertOf('Account', 0), insertOf('Contact', 1)],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

/** A disk in memory that takes no line from the first one `refuses` matches. */
function diskOf(refuses: (content: string) => boolean): SyncRunCreationsDeps {
  const files = new Map<string, string>();
  let full = false;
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
      if (full || refuses(content)) {
        full = true;
        throw new Error(FULL);
      }
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    rename: async () => undefined,
    mkdir: async () => undefined,
    rm: async () => undefined,
    listFiles: async () => [],
  };
}

/** One run as the panel's runs it, its recorder the run's file alone. */
async function runOver(refuses: (content: string) => boolean) {
  const recorder = new SyncRunCreations(diskOf(refuses)).recorder({
    runId: 'run-cycle-file',
    configId: CONFIG.id,
    configName: CONFIG.name,
    sourceOrgId: CONFIG.sourceOrgId,
    targetOrgId: CONFIG.targetOrgId,
  });
  const gestures: string[] = [];
  let made = 0;
  const writer = new BulkDataWriter({
    connection: {
      sobject: (name: string) => ({
        create: async (rows: unknown[]) => {
          gestures.push(`create ${name} ${rows.length}`);
          const prefix = name === 'Account' ? '001' : '003';
          return rows.map(() => ({ id: fakeId(prefix, 900 + ++made), success: true, errors: [] }));
        },
        update: async (rows: Array<{ Id: string }>) => {
          gestures.push(`update ${name} ${rows.length}`);
          return rows.map((row) => ({ id: row.Id, success: true, errors: [] }));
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
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  const orchestrator = new SyncOrchestrator({
    dataSync: new DataSync({
      insert: (object, records, size, calls) => writer.insert(object, records, size, calls),
      update: (object, records, size, options) => writer.update(object, records, size, options),
      upsert: async () => [],
      delete: async () => [],
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, objectConfig) => SOURCE[objectConfig.objectApiName],
    queryTarget: async () => [],
    describeTargetFields,
    creations: recorder,
    signal: new AbortController().signal,
  });
  const result = await orchestrator.execute(CONFIG);
  return { result, gestures };
}

/** The line of the update that sets the lookups: the run's first `writing`. */
const theUpdatesLine = (content: string): boolean => content.includes('"writing"');
/** The answer of the contacts' call: the disk fills as the last create answers. */
const theContactsAnswer = (content: string): boolean =>
  content.includes('"created"') && content.includes('"Contact"');

describe('SyncOrchestrator — a cycle written last, the run’s file refusing a line before its pass', () => {
  it('sends the update and ends a success when the file takes every line', async () => {
    const { result, gestures } = await runOver(() => false);

    expect(gestures).toEqual(['create Account 2', 'create Contact 2', 'update Account 2']);
    expect(result.status).toBe('success');
  });

  it.each([
    ['the update’s line', theUpdatesLine],
    ['the contacts’ answer', theContactsAnswer],
  ] as const)(
    'ends partial with the file’s words, the update not sent, when it refuses %s',
    async (_line, refuses) => {
      const { result, gestures } = await runOver(refuses);

      expect(gestures).toEqual(['create Account 2', 'create Contact 2']);
      expect(result.status).toBe('partial');
      expect(result.cancelled).toBeUndefined();
      expect(result.error).toBe(runFileStoppedWords(FULL));
      const accounts = result.objectResults.find((o) => o.objectApiName === 'Account');
      expect(accounts?.lookupsLeftOut).toEqual([
        expect.objectContaining({ records: 2, reason: 'notReached' }),
      ]);
      // The writer's words on the stop, on the object whose update it stopped.
      expect(accounts?.errors.join(' ')).toContain(FULL);
    },
  );
});
