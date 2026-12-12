/**
 * What a write of `DataSync` tells its run of each call as it answers
 * (`SyncWriteRun.answered`), through the real `BulkDataWriter` over a fake
 * connection: every way the write sends its rows — the first send, held rows
 * left out, the standard prices first, the rows the target refused sent
 * again, a key's creates — each row told at its place among the records the
 * write was handed, before the write returns.
 */
import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncObjectConfig } from '@sandforge/shared';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { BulkDataWriter } from './BulkDataWriter.js';
import { SyncRunLinks, type SyncWriteRun } from './syncRowPreparation.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import type { MatchKeyResolution } from './syncMatchKeys.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A lookup the target refuses, for a record it does not hold. */
const UNKNOWN_PARENT = fakeId('001', 77);

/**
 * The target, as jsforce takes the writer's calls: a create gives each row an
 * id, but a row whose `Parent__c` names a record it does not hold, refused
 * as the org refuses it; an update writes every row.
 */
function target() {
  let next = 900;
  const calls: Array<{ op: string; rows: number }> = [];
  const connection = {
    sobject: () => ({
      create: async (batch: Array<Record<string, unknown>>) => {
        calls.push({ op: 'create', rows: batch.length });
        return batch.map((row) =>
          row.Parent__c === UNKNOWN_PARENT
            ? {
                success: false,
                errors: [
                  {
                    statusCode: 'INVALID_CROSS_REFERENCE_KEY',
                    message: 'invalid cross reference id',
                    fields: ['Parent__c'],
                  },
                ],
              }
            : { id: fakeId('a01', next++), success: true, errors: [] },
        );
      },
      update: async (batch: Array<Record<string, unknown>>) => {
        calls.push({ op: 'update', rows: batch.length });
        return batch.map((row) => ({ id: row.Id, success: true, errors: [] }));
      },
    }),
  } as unknown as Connection;
  return { connection, calls };
}

function dataSync(connection: Connection): DataSync {
  const writer = new BulkDataWriter({
    connection,
    bulkExecutor: new BulkApiExecutor(10_000),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    splitOnLimits: true,
  });
  return new DataSync({
    insert: (object, records, size, calls) => writer.insert(object, records, size, calls),
    upsert: (object, key, records, size, calls) => writer.upsert(object, key, records, size, calls),
    update: (object, records, size) => writer.update(object, records, size),
    delete: async () => [],
    describeTargetFields: async (name) =>
      targetWriteFieldsOf({
        name,
        createable: true,
        updateable: true,
        fields: [
          { name: 'Id', type: 'id', createable: false, updateable: false, filterable: true },
          { name: 'Name', type: 'string', createable: true, updateable: true, filterable: true },
          {
            name: 'Parent__c',
            type: 'reference',
            referenceTo: ['Account'],
            createable: true,
            updateable: true,
          },
        ],
      }),
  });
}

function objectConfig(over: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return {
    objectApiName: 'Widget__c',
    operation: 'insert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 2,
    insertOrder: 0,
    ...over,
  };
}

/** `count` source rows, the `n`-th named `Row n`. */
const rows = (count: number, over: (n: number) => Record<string, unknown> = () => ({})) =>
  Array.from({ length: count }, (_, n) => ({
    Id: fakeId('a00', n + 1),
    Name: `Row ${n + 1}`,
    ...over(n),
  }));

/** The run a write is part of, keeping what each call told it, in order. */
function runOf(sources: Array<Record<string, unknown>>, over: Partial<SyncWriteRun> = {}) {
  const told: Array<{ places: number[]; ids: Array<string | undefined>; created: unknown[] }> = [];
  const run: SyncWriteRun = {
    links: new SyncRunLinks(),
    sources,
    answered: (places, outcomes) =>
      told.push({
        places: [...places],
        ids: outcomes.map((o) => (o.success ? o.id : undefined)),
        created: outcomes.map((o) => o.created),
      }),
    ...over,
  };
  return { run, told };
}

describe('DataSync — each call told to the run as it answers', () => {
  it('tells each call at the places of its rows among the records handed over, held rows left out', async () => {
    const source = rows(4, (n) => (n === 1 ? { Parent__c: fakeId('001', 5) } : {}));
    const { run, told } = runOf(source);
    // The second row's parent was refused earlier in the run: it is held back, never sent.
    run.links.noteRefused(fakeId('001', 5), 'Account');

    const answer = await dataSync(target().connection).write(objectConfig(), source, run);

    expect(told.map((call) => call.places)).toEqual([[0, 2], [3]]);
    // As the write answers them once it returns.
    expect(told.flatMap((call) => call.ids)).toEqual([0, 2, 3].map((at) => answer.outcomes[at].id));
  });

  it('tells the standard prices sent first, then the others, each at its place', async () => {
    const source = rows(3);
    const { run, told } = runOf(source, { standardFirst: 1 });

    await dataSync(target().connection).write(objectConfig({ batchSize: 200 }), source, run);

    expect(told.map((call) => call.places)).toEqual([[0], [1, 2]]);
  });

  it('tells a row the target refused, then the same row at its place once written without the field', async () => {
    const source = rows(3, (n) => (n === 1 ? { Parent__c: UNKNOWN_PARENT } : {}));
    const { run, told } = runOf(source);

    const answer = await dataSync(target().connection).write(
      objectConfig({ batchSize: 200 }),
      source,
      run,
    );

    expect(told.map((call) => [call.places, call.ids.map((id) => id !== undefined)])).toEqual([
      [
        [0, 1, 2],
        [true, false, true],
      ],
      [[1], [true]],
    ]);
    expect(told[1].ids[0]).toBe(answer.outcomes[1].id);
  });

  it("tells a key's creates as an upsert's creations, and nothing of its updates", async () => {
    const source = rows(3);
    const found = fakeId('a01', 1);
    const matchKeys = async (input: {
      rows: readonly Record<string, unknown>[];
    }): Promise<MatchKeyResolution> => ({
      rows: input.rows.map((_, at) => (at === 1 ? { found } : { notFound: true as const })),
      counts: { found: 1, notFound: 2, ambiguous: 0, repeated: 0, empty: 0 },
      requests: 1,
    });
    const { run, told } = runOf(source, { matchKeys });
    const org = target();

    const answer = await dataSync(org.connection).write(
      objectConfig({ operation: 'upsert', matchKey: ['Name'], batchSize: 200 }),
      source,
      run,
    );

    expect(org.calls.map((call) => call.op)).toEqual(['update', 'create']);
    expect(told).toEqual([
      {
        places: [0, 2],
        ids: [answer.outcomes[0].id, answer.outcomes[2].id],
        created: [true, true],
      },
    ]);
    expect(answer.outcomes.map((o: OperationOutcome) => o.created)).toEqual([true, false, true]);
  });

  it('tells nothing for a write on its own', async () => {
    const source = rows(2);

    const answer = await dataSync(target().connection).write(objectConfig(), source, {
      links: new SyncRunLinks(),
      sources: source,
    });

    expect(answer.outcomes.every((o) => o.success)).toBe(true);
  });
});
