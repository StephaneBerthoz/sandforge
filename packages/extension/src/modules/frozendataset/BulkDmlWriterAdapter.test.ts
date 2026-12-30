import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import { BulkDataWriter, type WriterCalls } from '../sync/BulkDataWriter.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { duplicateRuleOrg } from '../../test/duplicateRuleOrg.js';
import { limitTriggerOrg } from '../../test/limitTriggerOrg.js';
import { WriteCancelledError } from '../sync/WriteCancelledError.js';
import { createBulkDmlWriter, DEFAULT_FROZEN_LOAD_BATCH_SIZE } from './BulkDmlWriterAdapter.js';
import type { CallLine } from '../../core/engine/callLines.js';
import { journalCallsOf } from './loadJournalCalls.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';

/** A writer double whose three writes answer as given. */
function writerAnswering(answer: () => Promise<unknown>): BulkDataWriter {
  return {
    insert: vi.fn(answer),
    update: vi.fn(answer),
    delete: vi.fn(answer),
  } as unknown as BulkDataWriter;
}

describe('createBulkDmlWriter', () => {
  it('hands each write to the writer with the load batch size, the org aside', async () => {
    const outcomes = [{ id: '001Fk00000AbCdEIAV', success: true, errors: [] }];
    const writer = writerAnswering(async () => outcomes);
    const dml = createBulkDmlWriter(writer);

    await expect(dml.insert('00D-any', 'Account', [{ Name: 'Anon' }])).resolves.toBe(outcomes);
    await dml.update('00D-any', 'Account', [{ Id: '001Fk00000AbCdEIAV' }]);
    await dml.delete('00D-any', 'Account', ['001Fk00000AbCdEIAV']);

    expect(writer.insert).toHaveBeenCalledWith(
      'Account',
      [{ Name: 'Anon' }],
      DEFAULT_FROZEN_LOAD_BATCH_SIZE,
      undefined,
    );
    expect(writer.update).toHaveBeenCalledWith(
      'Account',
      [{ Id: '001Fk00000AbCdEIAV' }],
      DEFAULT_FROZEN_LOAD_BATCH_SIZE,
    );
    expect(writer.delete).toHaveBeenCalledWith(
      'Account',
      ['001Fk00000AbCdEIAV'],
      DEFAULT_FROZEN_LOAD_BATCH_SIZE,
    );
  });

  it('hands the writer what the load tells of the calls of one update, beside its own hooks', async () => {
    const writer = writerAnswering(async () => []);
    const calls: WriterCalls = { sending: () => undefined, answered: () => undefined };

    await createBulkDmlWriter(writer).update(
      '00D-any',
      'Contact',
      [{ Id: '003x' }],
      undefined,
      calls,
    );

    expect(writer.update).toHaveBeenCalledWith(
      'Contact',
      [{ Id: '003x' }],
      DEFAULT_FROZEN_LOAD_BATCH_SIZE,
      { calls },
    );
  });

  it('answers a write the cancel aborted with nothing written, for the loader to stop at its next check', async () => {
    // Raised through the loader, the cancel ended the load as a failure
    // before the mapping of what it had written was kept.
    const dml = createBulkDmlWriter(
      writerAnswering(async () => {
        throw new WriteCancelledError('Contact');
      }),
    );

    await expect(dml.insert('00D-any', 'Contact', [{ LastName: 'Doe' }])).resolves.toEqual([]);
    await expect(dml.update('00D-any', 'Contact', [{ Id: '003x' }])).resolves.toEqual([]);
    await expect(dml.delete('00D-any', 'Contact', ['003x'])).resolves.toEqual([]);
  });

  it('answers a write stopped between two batches with what the batches before wrote', async () => {
    // The loader maps each written record to its new id: answered with
    // nothing, those records stayed in the org with no mapping to find them.
    const written = [{ id: '003Fk00000AbCdEIAV', success: true, errors: [] }];
    const dml = createBulkDmlWriter(
      writerAnswering(async () => {
        throw new WriteCancelledError('Contact', written);
      }),
    );

    await expect(
      dml.insert('00D-any', 'Contact', [{ LastName: 'Doe' }, { LastName: 'Roe' }]),
    ).resolves.toBe(written);
  });

  it('tells the loader of each call of an insert as it answers, with the place of its first record', async () => {
    // Told once the insert had returned, a load killed during an object's
    // write kept none of the batches already answered.
    const told: Array<[number, number]> = [];
    const writer = {
      insert: vi.fn(
        async (_object: string, records: unknown[], _batch: number, calls?: WriterCalls) => {
          const outcome = { id: '003Fk00000AbCdEIAV', success: true, errors: [] };
          calls?.sending('Contact', 'insert', 2);
          calls?.answered('Contact', 'insert', [outcome, outcome]);
          calls?.sending('Contact', 'insert', 2);
          // An answer cut short: the next call still starts after both rows sent.
          calls?.answered('Contact', 'insert', [outcome]);
          calls?.sending('Contact', 'insert', 1);
          calls?.answered('Contact', 'insert', [outcome]);
          return records.map(() => outcome);
        },
      ),
    } as unknown as BulkDataWriter;

    await createBulkDmlWriter(writer).insert(
      '00D-any',
      'Contact',
      Array.from({ length: 5 }, () => ({ LastName: 'Doe' })),
      (offset, outcomes) => told.push([offset, outcomes.length]),
    );

    expect(told).toEqual([
      [0, 2],
      [2, 1],
      [4, 1],
    ]);
  });

  it("tells the loader of the rows a duplicate rule refused in a job, saved on the writer's second try, each at its place", async () => {
    // A load of 250 accounts went as one job, which carries no header: the
    // twins were refused and counted as duplicates skipped, though a smaller
    // load of the same rows saved them.
    const org = duplicateRuleOrg();
    const writer = new BulkDataWriter({
      connection: org.connection as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(200),
      bulkManager: new BulkApiManager(5),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => {},
      log: () => {},
    });
    const told: Array<[number, string | undefined]> = [];

    const outcomes = await createBulkDmlWriter(writer).insert(
      '00D-any',
      'Account',
      Array.from({ length: 250 }, (_, i) => ({
        Name: i === 30 || i === 240 ? `Twin ${i}` : `A${i}`,
      })),
      (offset, answered, at) =>
        answered.forEach((outcome, k) => {
          if (outcome.success) told.push([at ? at[k] : offset + k, outcome.id]);
        }),
    );

    expect(outcomes).toHaveLength(250);
    expect(outcomes.every((outcome) => outcome.success)).toBe(true);
    // Every record told once, at its own place, with the id it was saved under.
    expect(told.map(([place]) => place).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 250 }, (_, i) => i),
    );
    expect(told.find(([place]) => place === 240)?.[1]).toBe(outcomes[240].id);
    expect(org.rest.map((call) => call.rows.map((row) => row.Name))).toEqual([
      ['Twin 30', 'Twin 240'],
    ]);
  });

  it('tells the loader of each call before it goes, the writer’s own calls, the one it never got an answer to included', async () => {
    // Told at the answer alone, a load killed while its second call of
    // contacts was under way named nothing of it.
    const sent: Array<Array<Record<string, unknown>>> = [];
    const connection = {
      sobject: () => ({
        create: (rows: Array<Record<string, unknown>>) => {
          sent.push(rows);
          return sent.length === 1
            ? Promise.resolve(
                rows.map((_, i) => ({
                  id: `003${String(i + 1).padStart(12, '0')}AAA`,
                  success: true,
                })),
              )
            : new Promise(() => undefined);
        },
      }),
    };
    const writer = new BulkDataWriter({
      connection: connection as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(200),
      bulkManager: new BulkApiManager(5),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => {},
      log: () => {},
    });
    const told: string[] = [];

    void createBulkDmlWriter(writer, 2).insert(
      '00D-any',
      'Contact',
      Array.from({ length: 3 }, (_, i) => ({ LastName: `Doe ${i}` })),
      (offset, outcomes) => told.push(`answered ${offset} ${outcomes.length}`),
      (rows) => {
        told.push(`sending ${rows}`);
      },
    );

    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(told).toEqual(['sending 2', 'answered 0 2', 'sending 1']);
  });

  it('tells the loader of a call again before each try after the first, and of its answer once', async () => {
    // A call tried again after a wait writes long after its first line: the
    // load's journal takes the last one said, and a load killed during the
    // second try is read with the date that try went.
    let tries = 0;
    const connection = {
      sobject: () => ({
        create: (rows: Array<Record<string, unknown>>) => {
          if (tries++ === 0) {
            return Promise.reject(
              Object.assign(new Error('UNABLE_TO_LOCK_ROW'), { errorCode: 'UNABLE_TO_LOCK_ROW' }),
            );
          }
          return Promise.resolve(
            rows.map((_, i) => ({ id: `003${String(i + 1).padStart(12, '0')}AAA`, success: true })),
          );
        },
      }),
    };
    const writer = new BulkDataWriter({
      connection: connection as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(200),
      bulkManager: new BulkApiManager(5),
      retryConfig: { maxRetries: 1, initialDelay: 0, jitter: false },
      onProgress: () => {},
      log: () => {},
    });
    const told: string[] = [];

    const outcomes = await createBulkDmlWriter(writer, 2).insert(
      '00D-any',
      'Contact',
      [{ LastName: 'Doe' }, { LastName: 'Roe' }],
      (offset, answered) => told.push(`answered ${offset} ${answered.length}`),
      (rows) => {
        told.push(`sending ${rows}`);
      },
    );

    expect(tries).toBe(2);
    expect(outcomes.every((outcome) => outcome.success)).toBe(true);
    expect(told).toEqual(['sending 2', 'sending 2', 'answered 0 2']);
  });

  it("hands the writer, before each call goes, the promise of that call's line, for it to wait on", async () => {
    // Dropped by the adapter, the promise never reached the writer, which sent
    // the call while its line was still on its way to the load's journal.
    const handed: unknown[] = [];
    const writer = {
      insert: vi.fn(
        async (_object: string, _records: unknown[], _batch: number, calls?: WriterCalls) => {
          handed.push(calls?.sending('Contact', 'insert', 2));
          calls?.answered('Contact', 'insert', [], []);
          return [];
        },
      ),
    } as unknown as BulkDataWriter;
    const line = Promise.resolve();
    const told: number[] = [];

    await createBulkDmlWriter(writer).insert(
      '00D-any',
      'Contact',
      [{ LastName: 'Doe' }, { LastName: 'Roe' }],
      undefined,
      (rows) => {
        told.push(rows);
        return line;
      },
    );

    expect(told).toEqual([2]);
    expect(handed).toEqual([line]);
    expect(handed[0]).toBe(line);
  });

  it('tells the loader of a call whose connection dropped once it was out, before its answer of refused rows', async () => {
    // Kept in the adapter, the call reached the load as one that had created
    // nothing: no file named it, and the next load wrote its rows again.
    const connection = {
      sobject: () => ({
        create: () =>
          Promise.reject(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })),
      }),
    };
    const writer = new BulkDataWriter({
      connection: connection as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(200),
      bulkManager: new BulkApiManager(5),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => {},
      log: () => {},
    });
    const told: string[] = [];

    await createBulkDmlWriter(writer).insert(
      '00D-any',
      'Contact',
      [{ LastName: 'Doe' }, { LastName: 'Roe' }],
      (offset, outcomes) =>
        told.push(`answered ${offset} ${outcomes.filter((each) => each.success).length}`),
      undefined,
      { opened: () => undefined, broken: (rows) => told.push(`broken ${rows}`) },
    );

    expect(told).toEqual(['broken 2', 'answered 0 0']);
  });

  it('hands the writer the line that names a Bulk API job by its id, for it to wait on before the job is closed', async () => {
    const handed: unknown[] = [];
    const writer = {
      insert: vi.fn(
        async (_object: string, _records: unknown[], _batch: number, calls?: WriterCalls) => {
          handed.push(calls?.opened?.('Contact', 'insert', 900, '750000000000001AAA'));
          return [];
        },
      ),
    } as unknown as BulkDataWriter;
    const line = Promise.resolve();
    const told: unknown[] = [];

    await createBulkDmlWriter(writer).insert('00D-any', 'Contact', [{}], undefined, undefined, {
      opened: (rows, jobId) => {
        told.push([rows, jobId]);
        return line;
      },
      broken: () => undefined,
    });

    expect(told).toEqual([[900, '750000000000001AAA']]);
    expect(handed[0]).toBe(line);
  });

  it("hands the writer the line of the load's own journal, on the disk once the promise resolves", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-adapter-journal-'));
    try {
      const store = new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(findRepoRoot(process.cwd())),
        orgId: 'org-dev',
      });
      const journal = store.journal(new Date('2026-09-24T11:00:00.000Z'));
      const handed: CallLine[] = [];
      const writer = {
        insert: vi.fn(
          async (_object: string, _records: unknown[], _batch: number, calls?: WriterCalls) => {
            handed.push(calls?.sending('Contact', 'insert', 2));
            return [];
          },
        ),
      } as unknown as BulkDataWriter;
      const rows = [{ referenceId: 'Contact-000001' }, { referenceId: 'Contact-000002' }];

      await createBulkDmlWriter(writer).insert(
        '00D-any',
        'Contact',
        [{ LastName: 'Doe' }, { LastName: 'Roe' }],
        ...journalCallsOf(journal, 'Contact', rows),
      );
      await handed[0];

      const file = join(
        dir,
        `referenceid-mapping.org-dev.load-${Date.parse('2026-09-24T11:00:00.000Z')}.ndjson`,
      );
      expect(readFileSync(file, 'utf8')).toContain('"object":"Contact","sending":2}');
      await journal.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps in the load's journal one line of what each call created, a call a limit had the writer send smaller among them", async () => {
    // Told record by record, a call of 50 sent smaller wrote 50 lines, and
    // the first already read as the call answered: a load killed before the
    // last left records in the target that neither the mapping nor a call
    // under way named, for no removal to take.
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-adapter-journal-'));
    try {
      const store = new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(findRepoRoot(process.cwd())),
        orgId: 'org-dev',
      });
      const journal = store.journal(new Date('2026-09-24T11:00:00.000Z'));
      const org = limitTriggerOrg({ above: 50 });
      const writer = new BulkDataWriter({
        connection: org.connection as unknown as Connection,
        bulkExecutor: new BulkApiExecutor(200),
        bulkManager: new BulkApiManager(5),
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        onProgress: () => {},
        log: () => {},
        splitOnLimits: true,
      });
      const rows = Array.from({ length: 150 }, (_, i) => ({
        referenceId: `Contact-${String(i + 1).padStart(6, '0')}`,
      }));

      const outcomes = await createBulkDmlWriter(writer).insert(
        '00D-any',
        'Contact',
        rows.map((_, i) => ({ LastName: `Doe ${i}` })),
        ...journalCallsOf(journal, 'Contact', rows),
      );
      await journal.flush();

      const file = join(
        dir,
        `referenceid-mapping.org-dev.load-${Date.parse('2026-09-24T11:00:00.000Z')}.ndjson`,
      );
      const lines = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as { sending?: number; created?: unknown[] });
      // The lines of what was created after each call's own, call by call.
      const answersPerCall: number[] = [];
      for (const line of lines) {
        if (line.sending !== undefined) answersPerCall.push(0);
        else if (line.created !== undefined && answersPerCall.length > 0) {
          answersPerCall[answersPerCall.length - 1] += 1;
        }
      }
      expect(outcomes.every((outcome) => outcome.success)).toBe(true);
      expect(org.rest.length).toBeGreaterThan(3);
      expect(answersPerCall).toEqual(org.rest.map(() => 1));
      const named = lines.flatMap((line) => (line.created ?? []) as Array<[string, string]>);
      expect(new Set(named.map(([key]) => key)).size).toBe(150);
      await journal.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tells the loader once of a call answered with nothing, its rows sent out of their order', async () => {
    // A call of rows sent again at their places, cancelled before it was
    // tried again, answers none: told nothing, the call stayed said as under
    // way in the load's journal.
    const told: Array<[number, number]> = [];
    const writer = {
      insert: vi.fn(
        async (_object: string, _records: unknown[], _batch: number, calls?: WriterCalls) => {
          calls?.sending('Contact', 'insert', 2);
          calls?.answered('Contact', 'insert', [], []);
          return [];
        },
      ),
    } as unknown as BulkDataWriter;

    await createBulkDmlWriter(writer).insert(
      '00D-any',
      'Contact',
      [{ LastName: 'Doe' }, { LastName: 'Roe' }],
      (offset, outcomes) => told.push([offset, outcomes.length]),
    );

    expect(told).toEqual([[0, 0]]);
  });

  it('lets any other error through: a failure stays a failure', async () => {
    const dml = createBulkDmlWriter(
      writerAnswering(async () => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      }),
    );

    await expect(dml.insert('00D-any', 'Contact', [{ LastName: 'Doe' }])).rejects.toThrow(
      'INVALID_SESSION_ID',
    );
  });
});
