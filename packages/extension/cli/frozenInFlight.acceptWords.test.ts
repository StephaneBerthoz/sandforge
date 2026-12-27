import { describe, expect, it } from 'vitest';
import type { ForgeSweepListing } from '@sandforge/shared';
import type { StoppedCall } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { settleLoadCall } from './frozenInFlight.js';

/**
 * The word a Frozen removal names for a call no sweep can check, in the
 * removal's own words. Said in Seed's and Sync's, the line sent the person to
 * "the removal of the run's file", which "takes back the rest of the run": a
 * Frozen removal given the word settles the call and stops there.
 */

const AT = '2026-10-01T10:00:03.000Z';
const STOPPED: StoppedCall = {
  call: { objectApiName: 'Contact', rows: 150, at: AT },
  startedAt: '2026-10-01T10:00:00.000Z',
  loadedAt: AT,
  namesRecords: true,
  calls: { first: '2026-10-01T10:00:00.500Z', last: '2026-10-01T10:00:02.900Z' },
};
const LISTING = {
  looked: ['Account', 'Contact'],
  found: [],
  unread: [],
  handWork: [],
  window: { from: '2026-10-01T10:00:01.000Z', to: '2026-10-01T10:01:04.000Z' },
} as unknown as ForgeSweepListing;

describe('settleLoadCall, a call no sweep can check', () => {
  it('names the word as the Frozen removal takes it, deleting nothing, and no run’s file', async () => {
    const settled = await settleLoadCall({
      store: { settleCall: async () => true },
      stopped: STOPPED,
      // Named by the mapping, and in neither the org nor its recycle bin.
      created: [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }],
      removal: {
        serverTime: async () => new Date().toISOString(),
        query: async () => ({ totalSize: 1, records: [{ PermissionsViewAllData: true }] }),
        queryDeleted: async () => ({ records: [] }),
      },
      listing: LISTING,
      by: 'sweep-list',
      removalLine: 'sandforge frozen remove --config c.json --target TGT',
    });

    expect(settled).toMatchObject({ settled: false, unchecked: 'runGone' });
    expect(settled.line).toContain(
      'which cannot be checked: sandforge frozen remove --config c.json --target TGT ' +
        `--accept-unread-call Contact@${AT} settles it at your word, deleting nothing`,
    );
    expect(settled.line).not.toContain("run's file");
    expect(settled.line).not.toContain('takes back the rest');
  });
});
