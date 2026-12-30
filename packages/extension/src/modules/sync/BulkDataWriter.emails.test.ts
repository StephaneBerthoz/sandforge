/**
 * A delete of emails one of which names a task of another org: the target
 * refuses every record of its call for that one. The others go again without
 * it, and its outcome says why it stays.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { emailNobodyDeletes } from '../../core/removal/undeletableEmails.js';
import { BulkDataWriter } from './BulkDataWriter.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const [FIRST, BEYOND, THIRD] = [1, 2, 3].map((n) => `02s${String(n).padStart(12, '0')}AAA`);
const UNKNOWN = {
  success: false,
  errors: [{ statusCode: 'UNKNOWN_EXCEPTION', message: 'An unknown exception has occurred.' }],
};

/** A writer into a target that holds {@link BEYOND}, and the calls it sent. */
function writerOf(query: (soql: string) => Promise<{ records: unknown[] }>, allowed?: number) {
  const calls: string[][] = [];
  const writer = new BulkDataWriter({
    connection: {
      query,
      sobject: () => ({
        destroy: async (ids: string[]) => {
          calls.push(ids);
          return ids.map((id) => (ids.includes(BEYOND) ? UNKNOWN : { id, success: true }));
        },
      }),
    } as unknown as Connection,
    bulkExecutor: new BulkApiExecutor(),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 1, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
    ...(allowed === undefined ? {} : { splitAllowance: allowed }),
  });
  return { writer, calls };
}
const emailsOfTheTarget = async (soql: string) => ({
  records: soql.includes('FROM EmailMessage')
    ? [{ Id: BEYOND, ActivityId: '00T000000000009AAA' }]
    : [],
});

describe('BulkDataWriter.delete, a call refused for one of its emails', () => {
  it('deletes the others and names the one that stays, each answer in its place', async () => {
    const { writer, calls } = writerOf(emailsOfTheTarget);

    const outcomes = await writer.delete('EmailMessage', [FIRST, BEYOND, THIRD], 200);

    expect(outcomes.map(({ success }) => success)).toEqual([true, false, true]);
    expect(outcomes[1].errors).toEqual([emailNobodyDeletes(BEYOND)]);
    expect(calls).toEqual([[FIRST, BEYOND, THIRD], [FIRST, THIRD], [BEYOND]]);
  });

  it('finds it by halves where the target would not say, in the words of the target', async () => {
    const { writer } = writerOf(async () => Promise.reject(new Error('QUERY_TIMEOUT')));

    const outcomes = await writer.delete('EmailMessage', [FIRST, BEYOND, THIRD], 200);

    expect(outcomes.map(({ success }) => success)).toEqual([true, false, true]);
    expect(outcomes[1].errors).toEqual(['UNKNOWN_EXCEPTION: An unknown exception has occurred.']);
  });

  it('sends none again past the smaller calls it allows itself', async () => {
    const { writer, calls } = writerOf(emailsOfTheTarget, 0);

    const outcomes = await writer.delete('EmailMessage', [FIRST, BEYOND, THIRD], 200);

    expect(outcomes.every(({ success }) => !success)).toBe(true);
    expect(calls).toHaveLength(1);
  });
});
