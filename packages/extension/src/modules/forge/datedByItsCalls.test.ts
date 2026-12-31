import { describe, expect, it, vi } from 'vitest';

import { datedByItsCalls } from './datedByItsCalls.js';
import type { JournalWriteBounds } from './journalDates.js';

const BEGAN = '2026-12-01T10:00:00.000Z';
const ENDED = '2026-12-01T10:05:00.000Z';
/** A run recorded as it ended, five minutes after it began. */
const run = { timestamp: ENDED, duration: 300_000 };
const JOURNALED = { ...run, journalId: 'journal-1', journalPart: 0 };

/** The journals of a machine that holds `journal-1`, whose lines say `bounds`. */
function journals(bounds: Partial<JournalWriteBounds>, held = ['journal-1']) {
  return {
    present: vi.fn(
      async (ids: readonly string[]) => new Set(ids.filter((id) => held.includes(id))),
    ),
    pathOf: (journalId: string) => `/storage/${journalId}.ndjson`,
    writeBoundsAt: vi.fn((_path: string, _part?: number) => bounds as JournalWriteBounds),
  };
}

/** The org's clock, `aheadMs` ahead of this machine's. */
const clockAhead = (aheadMs: number) =>
  vi.fn(async () => new Date(Date.now() + aheadMs).toISOString());

describe('datedByItsCalls', () => {
  it('dates a run by its first call to its end, moved onto the clock of the org its journal read', async () => {
    const kept = journals({
      calls: { at: '2026-12-01T10:01:00.000Z', lastAt: '2026-12-01T10:02:00.000Z' },
      clock: [{ at: BEGAN, ahead: 30_000 }],
    });
    const serverTime = clockAhead(0);

    expect(await datedByItsCalls(JOURNALED, kept, serverTime)).toEqual({
      first: '2026-12-01T10:01:30.000Z',
      last: '2026-12-01T10:05:30.000Z',
    });
    expect(kept.writeBoundsAt).toHaveBeenCalledWith('/storage/journal-1.ndjson', 0);
    // The clock the journal kept is the run's own: the org's now is not asked.
    expect(serverTime).not.toHaveBeenCalled();
  });

  it('ends a run a closed window stopped at its last call: it is recorded as of when it began', async () => {
    const kept = journals({
      calls: { at: '2026-12-01T10:01:00.000Z', lastAt: '2026-12-01T10:02:00.000Z' },
      clock: [{ at: BEGAN, ahead: 0 }],
    });

    expect(
      await datedByItsCalls({ ...JOURNALED, timestamp: BEGAN, duration: 0 }, kept, clockAhead(0)),
    ).toEqual({ first: '2026-12-01T10:01:00.000Z', last: '2026-12-01T10:02:00.000Z' });
  });

  it.each([
    ['keeps no journal', run, undefined],
    ['has a journal that is gone', JOURNALED, journals({}, [])],
    ['has a journal that names no call', JOURNALED, journals({})],
  ])('dates from its beginning to its end a run that %s', async (_which, asked, kept) => {
    const dated = await datedByItsCalls(asked, kept, clockAhead(60_000));

    // By how far the two clocks stand apart now, to the time the read took.
    expect(Math.abs(Date.parse(dated?.first ?? '') - Date.parse(BEGAN) - 60_000)).toBeLessThan(
      5_000,
    );
    expect(Math.abs(Date.parse(dated?.last ?? '') - Date.parse(ENDED) - 60_000)).toBeLessThan(
      5_000,
    );
  });

  it('dates none that nothing tells of, nor any while the clock of the org cannot be read', async () => {
    expect(
      await datedByItsCalls({ timestamp: BEGAN, duration: 0 }, undefined, clockAhead(0)),
    ).toBeUndefined();
    expect(
      await datedByItsCalls(run, undefined, async () => {
        throw new Error('INVALID_SESSION_ID');
      }),
    ).toBeUndefined();
  });
});
