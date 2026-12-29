import { describe, expect, it, vi } from 'vitest';
import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { ForgeExecutor, type ForgeExecutorDeps, type InsertResult } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { ForgeJournalRefusedError } from './forgeAborted.js';
import type { BulkRowState } from './forgeBulkWrite.js';
import { bytesOf } from './heldRunFile.js';
import { partialSummaryOf } from './interruptedRun.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A run whose journal the disk refuses part way: whichever call it is at —
 * an insert by REST, a job of the Bulk API, an update of its second pass —,
 * it sends none after it, and says what it wrote.
 */

const ACCOUNT = '001000000000001AAA';
/** Three calls of 200, 200 and 1 row. */
const ROWS = 401;
const contact = (at: number): string => `003${String(at).padStart(12, '0')}AAA`;

/** An account and contacts, each reporting to the last of them when `lookups`. */
function orgOf(rows: number, lookups = false) {
  return keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      Contact: [
        idField,
        textField('LastName'),
        lookupField('AccountId', 'Account'),
        lookupField('ReportsToId', 'Contact'),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Contact: Array.from({ length: rows }, (_, i) => ({
        Id: contact(i + 1),
        LastName: `Contact ${String(i + 1)}`,
        AccountId: ACCOUNT,
        ...(lookups ? { ReportsToId: contact(rows) } : {}),
      })),
    },
  );
}

/** A journal in memory whose disk refuses every line from when it is full. */
function journal() {
  const kept = memoryRunFile();
  const disk = { full: false };
  const append = (added: string | Buffer): void => {
    if (disk.full) throw new Error('ENOSPC: no space left on device');
    kept.append(bytesOf(added));
  };
  return { disk, kept, store: ForgeRunStore.open({ ...kept, append }) };
}

/** Run the clone of the account and its contacts, and give what it threw. */
function run(deps: ForgeExecutorDeps, store: ForgeRunStore, writeApi?: 'auto'): Promise<unknown> {
  return new ForgeExecutor(deps)
    .execute(
      graphOf(
        [graphNode('Account', 0), graphNode('Contact', 1)],
        [graphEdge('Account', 'Contact')],
      ),
      'src',
      'tgt',
      () => undefined,
      {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
        ...(writeApi ? { writeApi } : {}),
        stream: { store },
      },
    )
    .catch((err: unknown) => err);
}

describe('ForgeExecutor, a run whose journal the disk refuses', () => {
  it('sends no call of an insert after the one whose line was refused, and says what it wrote', async () => {
    const org = orgOf(ROWS);
    const { disk, store } = journal();
    const calls: Array<[string, number]> = [];
    const stopped = await run(
      {
        ...org.deps,
        insertRecords: async (orgId, object, rows) => {
          calls.push([object, rows.length]);
          const answers = await org.deps.insertRecords(orgId, object, rows);
          if (object === 'Contact') disk.full = true;
          return answers;
        },
      },
      store,
    );

    expect(stopped).toBeInstanceOf(ForgeJournalRefusedError);
    expect(stopped).toMatchObject({ code: 'RUN_FILE_UNWRITTEN' });
    expect(calls.filter(([object]) => object === 'Contact')).toHaveLength(1);
    const wrote = calls.reduce((sum, [, rows]) => sum + rows, 0);
    expect(partialSummaryOf(stopped)?.successCount).toBe(wrote);
    // Read from the journal the disk has part of: every record it created is named.
    expect(store.mappedSize).toBe(wrote);
    expect(store.unwritten).toBe('ENOSPC: no space left on device');
  });

  it('sends no job after the one whose line was refused', async () => {
    const org = orgOf(12_000);
    const { disk, store } = journal();
    const jobs: number[] = [];
    const stopped = await run(
      {
        ...org.deps,
        duplicateRuleObjects: async () => new Set<string>(),
        bulkWriteRecords: async (_org, _object, _operation, records) => {
          jobs.push(records.length);
          disk.full = true;
          return {
            answers: records.map((_, i): InsertResult => ({
              id: `003T${String(jobs.length)}${String(i).padStart(10, '0')}AAA`,
              success: true,
              errors: [],
            })),
            rows: records.map((): BulkRowState => 'answered'),
            unmatchedIds: [],
            requests: 5,
          };
        },
      },
      store,
      'auto',
    );

    expect(stopped).toBeInstanceOf(ForgeJournalRefusedError);
    expect(jobs).toEqual([10_000]);
    expect(partialSummaryOf(stopped)?.successCount).toBe(10_001);
  });

  it('sends no update of its second pass after the one whose line was refused', async () => {
    const org = orgOf(ROWS, true);
    const { disk, store } = journal();
    let updates = 0;
    const stopped = await run(
      {
        ...org.deps,
        updateRecords: async (orgId, object, rows) => {
          updates++;
          disk.full = true;
          return org.deps.updateRecords(orgId, object, rows);
        },
      },
      store,
    );

    expect(stopped).toBeInstanceOf(ForgeJournalRefusedError);
    expect(updates).toBe(1);
    expect(partialSummaryOf(stopped)?.successCount).toBe(ROWS + 1);
  });

  it('is a cancel when the user stopped it first, whatever the disk refuses after', async () => {
    const org = orgOf(ROWS);
    const { disk, store } = journal();
    const executor = new ForgeExecutor({
      ...org.deps,
      insertRecords: async (orgId, object, rows) => {
        executor.abort();
        disk.full = true;
        return org.deps.insertRecords(orgId, object, rows);
      },
    });
    const stopped: unknown = await executor
      .execute(graphOf([graphNode('Account', 0)], []), 'src', 'tgt', () => undefined, {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
        stream: { store },
      })
      .catch((err: unknown) => err);

    expect((stopped as Error).name).toBe('ForgeAbortedError');
  });

  it('stops too when the line refused is of its last insert: its second pass would write past it', async () => {
    const org = orgOf(1);
    const { disk, store } = journal();
    const ended = await run(
      {
        ...org.deps,
        insertRecords: async (orgId, object, rows) => {
          if (object === 'Contact') disk.full = true;
          return org.deps.insertRecords(orgId, object, rows);
        },
      },
      store,
    );

    expect(ended).toBeInstanceOf(ForgeJournalRefusedError);
    expect(partialSummaryOf(ended)?.successCount).toBe(2);
    expect(store.unwritten).toContain('ENOSPC');
  });
});
