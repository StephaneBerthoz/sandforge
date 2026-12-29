import { describe, expect, it, vi } from 'vitest';
import { MemoryRestoreOrg } from '../../src/test/memoryRestoreOrg.js';
import type { CallStillRunning } from '../../src/modules/sync/unansweredCalls.js';
import { lessWhatIsInBin } from './deletesInBin.js';

const contacts = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, n) => `003${String(from + n).padStart(12, '0')}AAA`);

const running = (ids: string[], job?: string): CallStillRunning => ({
  call: { objectApiName: 'Contact', ids, at: '2026-03-02T09:00:00Z', ...(job ? { job } : {}) },
  why: 'their delete got no answer',
  retryAt: '2026-03-02T09:10:00Z',
});

/** A target holding `ids`, the first `deleted` of them in its recycle bin. */
function holding(ids: readonly string[], deleted: number): MemoryRestoreOrg {
  const org = new MemoryRestoreOrg();
  for (const id of ids) org.add('Contact', { Id: id, LastName: 'Held' });
  for (const id of ids.slice(0, deleted)) org.trash('Contact', id);
  return org;
}

describe('lessWhatIsInBin', () => {
  it('takes out of a REST call what is in the recycle bin, in one request for its 200 records', async () => {
    const ids = contacts(1, 200);
    const org = holding(ids, 150);
    const read = vi.spyOn(org, 'queryDeleted');

    const left = await lessWhatIsInBin(org, [running(ids)]);

    expect(left).toEqual([running(ids.slice(150))]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('leaves out a call through, and hands a Bulk API job back whole, without a request', async () => {
    const [rest, bulk] = [contacts(1, 3), contacts(10, 3)];
    const org = holding([...rest, ...bulk], 6);
    const read = vi.spyOn(org, 'queryDeleted');
    const job = running(bulk, '750000000000001AAA');

    expect(await lessWhatIsInBin(org, [running(rest), job])).toEqual([job]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('hands back whole a call whose records cannot be read there', async () => {
    const ids = contacts(1, 2);
    const org = holding(ids, 2);
    vi.spyOn(org, 'queryDeleted').mockRejectedValue(new Error('UNABLE_TO_LOCK_ROW'));

    expect(await lessWhatIsInBin(org, [running(ids)])).toEqual([running(ids)]);
  });
});
