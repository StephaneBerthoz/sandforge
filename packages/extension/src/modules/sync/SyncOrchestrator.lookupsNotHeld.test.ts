import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncWriteCheck } from '@sandforge/shared';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { BulkDataWriter } from './BulkDataWriter.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import type { SyncCountedWrite } from './SyncRunGate.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/*
 * Cases copied without their accounts into a target whose trigger runs two
 * queries a record: a call of more than fifty passes its hundred queries and
 * is refused whole, before the platform looks at the lookups of its rows; a
 * smaller one is refused row by row for each account it does not hold.
 */

const ROWS = 622;
const ROWS_THE_TRIGGER_TAKES = 50;
const LIMIT_REFUSAL = 'Case_Trigger: System.LimitException: Too many SOQL queries: 101';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The target: what it refuses, its REST calls, its jobs, the statements it answers. */
function targetOrg(held: ReadonlySet<string> = new Set()) {
  const written: Array<Record<string, unknown>> = [];
  const calls: Array<{ rows: number; refusedForALookup: number }> = [];
  const jobs: number[] = [];
  const statements: string[] = [];
  /** What the target answers a chunk a trigger is handed: an id per row, or its refusal. */
  const take = (rows: Array<Record<string, unknown>>) =>
    rows.map((row): { id?: string; code?: string; message?: string } => {
      if (rows.length > ROWS_THE_TRIGGER_TAKES) {
        return { code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY', message: LIMIT_REFUSAL };
      }
      if (row['AccountId'] && !held.has(String(row['AccountId']))) {
        return { code: 'INVALID_CROSS_REFERENCE_KEY', message: 'invalid cross reference id' };
      }
      written.push(row);
      return { id: fakeId('500', 10_000 + written.length) };
    });
  const create = async (rows: Array<Record<string, unknown>>) => {
    const answers = take(rows);
    calls.push({
      rows: rows.length,
      refusedForALookup: answers.filter(({ code }) => code === 'INVALID_CROSS_REFERENCE_KEY')
        .length,
    });
    return answers.map(({ id, code, message }) =>
      id
        ? { success: true, id, created: true, errors: [] }
        : { success: false, errors: [{ statusCode: code, message, fields: [] }] },
    );
  };
  const connection = {
    sobject: () => ({ create }),
    bulk2: {
      createJob: () => {
        let uploaded: Array<Record<string, string>> = [];
        return {
          id: fakeId('750', jobs.length + 1),
          open: async () => undefined,
          uploadData: async (csv: string) => {
            const cellsOf = (line: string) =>
              line.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
            const [header = '', ...lines] = csv.trim().split('\n');
            uploaded = lines.map((line) =>
              Object.fromEntries(cellsOf(line).map((cell, i) => [cellsOf(header)[i], cell])),
            );
            jobs.push(uploaded.length);
          },
          close: async () => undefined,
          abort: async () => undefined,
          check: async () => ({
            state: 'JobComplete',
            numberRecordsProcessed: uploaded.length,
          }),
          getAllResults: async () => {
            const chunks = Array.from({ length: Math.ceil(uploaded.length / 200) }, (_, at) =>
              uploaded.slice(at * 200, at * 200 + 200),
            );
            const answers = chunks.flatMap((chunk) =>
              take(chunk).map((answer, i) => ({ ...answer, row: chunk[i] })),
            );
            return {
              successfulResults: answers.flatMap(({ id, row }) =>
                id ? [{ sf__Id: id, sf__Created: 'true', ...row }] : [],
              ),
              failedResults: answers.flatMap(({ id, code, message, row }) =>
                id ? [] : [{ sf__Id: '', sf__Error: `${code}:${message}:--`, ...row }],
              ),
              unprocessedRecords: [],
            };
          },
        };
      },
    },
  };
  const query = async (soql: string) => {
    statements.push(soql);
    const named = [...soql.matchAll(/'([^']*)'/g)].map(([, id]) => id);
    return named.filter((id) => held.has(id)).map((Id) => ({ Id }));
  };
  return {
    connection: connection as unknown as Connection,
    written,
    calls,
    jobs,
    statements,
    query,
  };
}

const DESCRIBE = targetWriteFieldsOf({
  name: 'Case',
  fields: [
    { name: 'Subject', createable: true, type: 'string', nillable: true },
    {
      name: 'AccountId',
      createable: true,
      type: 'reference',
      nillable: true,
      referenceTo: ['Account'],
    },
  ],
});

const CONFIG: SyncConfig = {
  id: 'config-cases',
  name: 'Cases',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    {
      objectApiName: 'Case',
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
    },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

/** What the gate answers: nothing of it is read here. */
const CHECK: SyncWriteCheck = {
  objects: [],
  total: 0,
  alreadyCopied: 0,
  storage: { verdict: 'fits', estimateMB: 0 },
  emails: [],
  verdict: 'writes',
};

/** `count` cases of the source, each of an account of its own. */
const casesOf = (count: number): Array<Record<string, unknown>> =>
  Array.from({ length: count }, (_, n) => ({
    Id: fakeId('500', n + 1),
    Subject: `Case ${n + 1}`,
    AccountId: fakeId('001', n + 1),
  }));

/** The run of `CONFIG` into `org`, and what its gate was handed. */
function runInto(
  org: ReturnType<typeof targetOrg>,
  rows: Array<Record<string, unknown>>,
  query: ((soql: string) => Promise<readonly unknown[]>) | undefined = org.query,
) {
  const measured: SyncCountedWrite[] = [];
  const writer = new BulkDataWriter({
    connection: org.connection,
    bulkExecutor: new BulkApiExecutor(200),
    bulkManager: new BulkApiManager(5),
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    splitOnLimits: true,
  });
  const describeTargetFields = async () => DESCRIBE;
  const orchestrator = new SyncOrchestrator({
    dataSync: new DataSync({
      insert: (object, records, batchSize, calls) =>
        writer.insert(object, records, batchSize, calls),
      update: async () => [],
      upsert: async () => [],
      delete: async () => [],
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async () => rows,
    queryTarget: async () => [],
    describeTargetFields,
    ...(query ? { queryTargetRows: query } : {}),
    countSource: async () => rows.length,
    writeGate: {
      hold: async (counted) => {
        measured.push(counted);
        return { check: CHECK, answer: { go: true, asked: false } };
      },
      measure: async () => CHECK,
    },
  });
  return { result: orchestrator.execute(CONFIG), measured };
}

describe('SyncOrchestrator — a large insert whose lookups name records the target does not hold', () => {
  it('writes every record without the lookup from its first call, none refused for it while a trigger has the calls go smaller', async () => {
    const org = targetOrg();

    const run = runInto(org, casesOf(ROWS));
    const [object] = (await run.result).objectResults;

    expect(object).toMatchObject({
      success: ROWS,
      failed: 0,
      lookupsLeftOut: [{ records: ROWS, fields: ['AccountId'], reason: 'notInTarget' }],
    });
    expect(org.written).toHaveLength(ROWS);
    expect(org.calls.reduce((sum, call) => sum + call.refusedForALookup, 0)).toBe(0);
    // One job, not a second one of the rows sent again without the lookup.
    expect(org.jobs).toEqual([ROWS]);
    // A statement for two hundred ids, as the gate was told to count.
    expect(org.statements).toHaveLength(Math.ceil(ROWS / 200));
    expect(run.measured[0]?.objects[0]).toMatchObject({ rows: ROWS, lookupsAsked: [1] });
  });

  it('keeps the lookup of each record whose account the target holds', async () => {
    const rows = casesOf(ROWS);
    const org = targetOrg(
      new Set([String(rows[0]?.['AccountId']), String(rows[621]?.['AccountId'])]),
    );

    const [object] = (await runInto(org, rows).result).objectResults;

    expect(object).toMatchObject({ success: ROWS, failed: 0 });
    expect(object?.lookupsLeftOut).toEqual([
      { records: ROWS - 2, fields: ['AccountId'], reason: 'notInTarget' },
    ]);
    const under = org.written.filter((row) => row['AccountId']).map((row) => row['Subject']);
    expect(under.sort()).toEqual(['Case 1', 'Case 622']);
  });

  it('leaves the lookups in when the target could not be asked, and writes the records once refused for them', async () => {
    const org = targetOrg();
    const refusing = async (): Promise<readonly unknown[]> => {
      throw new Error('INVALID_TYPE: Account');
    };

    const [object] = (await runInto(org, casesOf(ROWS), refusing).result).objectResults;

    expect(object).toMatchObject({
      success: ROWS,
      lookupsLeftOut: [{ records: ROWS, fields: ['AccountId'], reason: 'notInTarget' }],
    });
    expect(org.calls.some((call) => call.refusedForALookup > 0)).toBe(true);
  });

  it('asks before a write that goes in REST calls too: none of its records is refused for the lookup', async () => {
    const org = targetOrg();

    const run = runInto(org, casesOf(40));
    const [object] = (await run.result).objectResults;

    expect(object).toMatchObject({
      success: 40,
      failed: 0,
      lookupsLeftOut: [{ records: 40, fields: ['AccountId'], reason: 'notInTarget' }],
    });
    expect(org.calls).toEqual([{ rows: 40, refusedForALookup: 0 }]);
    expect(org.statements).toHaveLength(1);
    expect(run.measured[0]?.objects[0]).toMatchObject({ rows: 40, lookupsAsked: [1] });
  });
});
