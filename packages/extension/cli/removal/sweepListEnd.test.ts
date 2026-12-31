import { describe, expect, it, vi } from 'vitest';
import type { ForgeSweepListing, ForgeSweepResult } from '@sandforge/shared';
import { MemoryRemovalOrg } from '../../src/test/memoryRemovalOrg.js';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { sweepListEnd, type SweepListed } from './sweepListEnd.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = id('001', 1);
const AT = '2026-10-01T10:00:10.000Z';
const CALL = { objectApiName: 'Contact', rows: 3, at: AT };

/** A run that created an account, then stopped during a call of three contacts. */
const RUN = {
  runId: 'run-1',
  created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
  firstWrittenAt: '2026-10-01T10:00:00.000Z',
  lastWrittenAt: '2026-10-01T10:00:05.000Z',
  inFlight: CALL,
} as unknown as SyncRunKept;

/** What the list says of a window that reaches a minute past the call, `more` found there. */
const listing = (more: Partial<ForgeSweepListing> = {}): ForgeSweepListing => ({
  window: { from: '2026-10-01T10:00:00Z', to: '2026-10-01T10:01:10Z' },
  readAt: '2026-10-01T11:00:00.000Z',
  looked: ['Account', 'Contact'],
  found: [],
  unread: [],
  handWork: [],
  wouldEnd: { status: 'success' },
  ...more,
});
const TIED = listing({
  found: [
    {
      objectApiName: 'Contact',
      count: 2,
      classes: { made: 2, madeOver: 0, late: 0, untied: 0 },
      examples: [],
    } as unknown as ForgeSweepListing['found'][number],
  ],
});

/** What a sweep of what `TIED` lists would leave: nothing, unless told. */
const swept = (more: Partial<ForgeSweepResult> = {}): ForgeSweepResult => ({
  status: 'success',
  objects: [],
  unread: [],
  handWork: [],
  ...more,
});

function ended(over: Partial<SweepListed> = {}, sweep = swept()) {
  const store = { settleInFlight: vi.fn(async () => true) };
  const said: string[] = [];
  const foreseen = vi.fn((_goes: (key: string) => boolean) => sweep);
  const list = over.listing ?? listing();
  return {
    store,
    said,
    foreseen,
    end: sweepListEnd({
      store,
      run: RUN,
      call: CALL,
      listing: list,
      parts: { listing: list, foreseen },
      clock: {
        ahead: () => 0,
        recordsDated: async () => ({
          first: '2026-10-01T10:00:01.000Z',
          last: '2026-10-01T10:00:04.000Z',
        }),
        unseen: async () => undefined,
      },
      jobs: 0,
      org: new MemoryRemovalOrg({}, {}),
      noDelete: false,
      say: (line) => said.push(line),
      ...over,
    }),
  };
}

describe('sweepListEnd', () => {
  it('ends 0 once the list settled the call, nothing of it found in its window', async () => {
    const { end, store, foreseen } = ended();

    await expect(end).resolves.toEqual({
      call: { ...CALL, settled: true, by: 'sweep-list' },
      leaves: false,
    });
    expect(store.settleInFlight).toHaveBeenCalledTimes(1);
    expect(foreseen).not.toHaveBeenCalled();
  });

  it('ends 0 for a call left named whose records its sweep takes, and marks nothing for that sweep', async () => {
    const { end, store, said, foreseen } = ended({ listing: TIED });

    await expect(end).resolves.toEqual({ call: CALL, leaves: false });
    expect(store.settleInFlight).not.toHaveBeenCalled();
    // Judged with the run's records gone, and said once, as the list says it.
    expect(foreseen.mock.calls[0][0](ACCOUNT.slice(0, 15))).toBe(true);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('stays named: 2 Contact record(s)');
  });

  it('ends 3 for a call its sweep would leave named, and says so', async () => {
    const left = { handWork: [{ objectApiName: 'Contact', count: 3 }] };
    const { end } = ended({ listing: listing(left) }, swept(left));

    await expect(end).resolves.toEqual({
      call: { ...CALL, unchecked: 'handWork' },
      leaves: true,
      line:
        'a sweep asked so would end partial, exit 3: a call of the run no answer came for would ' +
        'stay named',
    });
  });

  it('ends 3 when the run’s file could not take the mark, which its sweep would write there too', async () => {
    const store = { settleInFlight: vi.fn(async () => false) };
    const { end } = ended({ store });

    await expect(end).resolves.toMatchObject({ leaves: true });
  });

  it('ends 3 where no sweep may run, the call named still, and promises none', async () => {
    const { end } = ended({ listing: TIED, noDelete: true });

    await expect(end).resolves.toMatchObject({
      leaves: true,
      line: expect.stringContaining('no command deletes there, and this list ends partial'),
    });
  });

  it('ends 3 for a job no line of the file answers, and for a call that writes over records still out', async () => {
    await expect(ended({ jobs: 1 }).end).resolves.toMatchObject({
      leaves: true,
      line: expect.stringContaining('1 Bulk API job(s) of the run no answer came for'),
    });

    const now = new Date().toISOString();
    const run = {
      ...RUN,
      overwritten: [{ objectApiName: 'Account', ids: [ACCOUNT], backupId: 'bk-1' }],
      overwritesOpen: [{ objectApiName: 'Account', ids: [ACCOUNT], at: now }],
    } as unknown as SyncRunKept;
    await expect(ended({ run }).end).resolves.toMatchObject({
      leaves: true,
      line: expect.stringContaining('the org may still run a call of the run, or have run it'),
    });
  });

  it('ends as the sweep of a run that stopped during no call: on its records alone', async () => {
    await expect(ended({ call: undefined }).end).resolves.toEqual({
      call: undefined,
      leaves: false,
    });
    await expect(
      ended({
        call: undefined,
        listing: listing({
          wouldEnd: { status: 'partial', kept: [{ objectApiName: 'Task', keptChanged: 1 }] },
        }),
      }).end,
    ).resolves.toMatchObject({ leaves: true, line: expect.stringContaining('Task: 1 kept') });
  });
});
