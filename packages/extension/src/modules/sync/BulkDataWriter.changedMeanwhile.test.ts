import type { Connection } from 'jsforce';
import { describe, expect, it, vi } from 'vitest';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { lookBefore } from '../../core/removal/unlessChanged.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import { BulkDataWriter, type BulkDataWriterDeps } from './BulkDataWriter.js';

/*
 * The records a delete of the writer takes, against an org a colleague works
 * in between two of its calls.
 */

const COLLEAGUE = fakeId('005', 2);
const contacts = (count: number): string[] =>
  Array.from({ length: count }, (_, at) => fakeId('003', at + 1));

/** An org of `ids`, read by the run as it begins, and the writer that deletes there. */
function deleting(ids: readonly string[], deps: Partial<BulkDataWriterDeps> = {}) {
  const org = new MemoryRemovalOrg({});
  const before = new Date(Date.now() - 60_000).toISOString();
  for (const Id of ids) org.add('Contact', { Id, LastName: Id }, before);
  /** Told as each call reaches the org, before it deletes. */
  const hooks: { onDelete?: (call: number) => void } = {};
  const calls: string[][] = [];
  const destroy = async (batch: string[]): Promise<unknown> => {
    calls.push([...batch]);
    hooks.onDelete?.(calls.length);
    return org.destroy('Contact', batch);
  };
  const connection = {
    sobject: () => ({ destroy }),
    query: async (soql: string) => org.query(soql),
  } as unknown as Connection;
  const writer = new BulkDataWriter({
    connection,
    bulkExecutor: new BulkApiExecutor(),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 0 },
    onProgress: () => undefined,
    log: () => undefined,
    look: lookBefore(
      {
        query: (soql) => org.query(soql),
        serverTime: () => org.serverTime(),
        userId: async () => MEMORY_ORG_USER,
      },
      { from: Date.now() },
    ),
    ...deps,
  });
  const live = (): string[] => org.all('Contact').map(({ Id }) => Id);
  return { org, writer, hooks, calls, live };
}

describe('the records someone changes once a run that deletes began', () => {
  it('stay, one edited between two calls, and the others go', async () => {
    const ids = contacts(5);
    const { org, writer, hooks, calls, live } = deleting(ids);
    hooks.onDelete = (call) => {
      if (call === 1) org.edit('Contact', ids[3], { LastName: 'Kept' }, COLLEAGUE);
      // What the run's own deletes date anew, as its user, still goes.
      if (call === 1) org.edit('Contact', ids[4], { LastName: 'Rolled up' }, MEMORY_ORG_USER);
    };

    const outcomes = await writer.delete('Contact', ids, 2);

    expect(calls).toEqual([[ids[0], ids[1]], [ids[2]], [ids[4]]]);
    expect(live()).toEqual([ids[3]]);
    expect(outcomes.map(({ success }) => success)).toEqual([true, true, true, false, true]);
    expect(outcomes[3].errors).toEqual([
      expect.stringMatching(/^CHANGED_SINCE_SENT: Someone changed this record/),
    ]);
  });

  it('stay out of a Bulk API job, each answered in its place', async () => {
    const ids = contacts(4);
    const sent: string[][] = [];
    const bulkExecutor = new BulkApiExecutor(2);
    vi.spyOn(bulkExecutor, 'executeBulk').mockImplementation(async (_deps, _object, _op, rows) => {
      sent.push(rows.map(({ Id }) => String(Id)));
      return {
        jobId: '750',
        successCount: rows.length,
        failureCount: 0,
        outcomes: rows.map(({ Id }) => ({ id: String(Id), success: true })),
      } as never;
    });
    const { org, writer, calls } = deleting(ids, { bulkExecutor });
    org.edit('Contact', ids[1], { LastName: 'Kept' }, COLLEAGUE);

    const outcomes = await writer.delete('Contact', ids, 200);

    expect(sent).toEqual([[ids[0], ids[2], ids[3]]]);
    expect(calls).toEqual([]);
    expect(outcomes.map(({ success }) => success)).toEqual([true, false, true, true]);
    expect(outcomes[1].errors[0]).toContain('CHANGED_SINCE_SENT');
  });
});
