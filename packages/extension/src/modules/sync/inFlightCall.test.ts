import { describe, expect, it, vi } from 'vitest';
import type { ForgeSweepListing } from '@sandforge/shared';
import { orgClock, settleCoveredCall } from './inFlightCall.js';

const AT = '2026-09-20T10:02:05.000Z';

/** A listing that looked at Contact around the call, and found `made` of it tied to the run. */
const listing = (made: number): ForgeSweepListing => ({
  window: { from: '2026-09-20T10:01:59Z', to: '2026-09-20T10:03:10Z' },
  looked: ['Account', 'Contact'],
  found:
    made > 0
      ? [
          {
            objectApiName: 'Contact',
            count: made,
            names: [],
            classes: { made, madeOver: 0, late: 0, untied: 0 },
          },
        ]
      : [],
  unread: [],
  handWork: [],
});

/** The org's clock, read once: as this machine's. */
async function clockReadNow() {
  const clock = orgClock(() => Date.parse('2026-09-20T12:00:00.000Z'));
  await clock.of(async () => '2026-09-20T12:00:00.000Z')();
  return clock;
}

describe('settleCoveredCall, as the Sync page settles a call', () => {
  const run = { runId: 'run-1', created: [] };
  const call = { objectApiName: 'Contact', rows: 2, at: AT };

  it('names an option of the sweep as it is, given no words of a command line', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({
      store,
      run,
      call,
      listing: listing(2),
      clock: await clockReadNow(),
      by: 'sweep-list',
    });

    expect(settled.settled).toBe(false);
    expect(settled.line).toContain('2 tied to the run, which --sweep takes');
    expect(store.settleInFlight).not.toHaveBeenCalled();
  });

  it('names it in the words it is given, as a command line names its own removal', async () => {
    const settled = await settleCoveredCall({
      store: { settleInFlight: vi.fn(async () => true) },
      run,
      call,
      listing: listing(2),
      clock: await clockReadNow(),
      by: 'sweep-list',
      optionWords: (option) => `the removal with ${option}`,
    });

    expect(settled.line).toContain('which the removal with --sweep takes');
  });

  it('settles the call once nothing of it is left in its window', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({
      store,
      run,
      call,
      listing: listing(0),
      clock: await clockReadNow(),
      by: 'sweep',
    });

    expect(settled.settled).toBe(true);
    expect(store.settleInFlight).toHaveBeenCalledWith('run-1', call, 'sweep', expect.any(String));
  });
});
