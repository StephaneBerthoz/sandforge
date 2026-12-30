import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForgeWrittenBetween } from '@sandforge/shared';
import {
  keepLoadDates,
  loadWindowOf,
  type LoadDated,
  type LoadWindowReads,
} from './removalWindow.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = id('001', 1);
const CASE = id('500', 1);
const CREATED = [
  { objectApiName: 'Account', ids: [ACCOUNT] },
  { objectApiName: 'Case', ids: [CASE] },
];
/** As the org dated the account and the case. */
const DATED = { first: '2026-10-01T10:00:01.000Z', last: '2026-10-01T10:00:02.000Z' };
/** The call of the contacts the load was killed during, eight seconds after the case. */
const CALL = { objectApiName: 'Contact', rows: 3, at: '2026-10-01T10:00:10.000Z' };
const KILLED: LoadDated = {
  endedAt: CALL.at,
  inFlight: CALL,
  calls: { first: '2026-10-01T10:00:01.000Z', last: '2026-10-01T10:00:02.500Z' },
};

/**
 * The org: the account and the case in its recycle bin, dated as `DATED`
 * says, its clock `ahead` of this machine's by so many milliseconds.
 */
function orgOf(
  ahead = 0,
  rows: Record<string, string> = { [ACCOUNT]: DATED.first, [CASE]: DATED.last },
) {
  const queryDeleted = vi.fn(async (soql: string) => ({
    records: Object.entries(rows)
      .filter(([recordId]) => soql.includes(`'${recordId}'`))
      .map(([recordId, at]) => ({ Id: recordId, CreatedDate: at })),
  }));
  const serverTime = vi.fn(async () => new Date(Date.now() + ahead).toISOString());
  return { queryDeleted, serverTime };
}

/** A store that keeps what it is handed. */
function keeping(): LoadWindowReads['keepIn'] & { kept: Array<[string, ForgeWrittenBetween]> } {
  const kept: Array<[string, ForgeWrittenBetween]> = [];
  return {
    kept,
    recordWindow: vi.fn(async (endedAt: string, window: ForgeWrittenBetween) => {
      kept.push([endedAt, window]);
      return true;
    }),
  };
}

// The clock stands still. The window is set by how far the org's clock is from
// this machine's, read one after the other: a millisecond gone by between the
// two put the org's behind, and the window started a millisecond early. The
// shared setup gives the real clock back after each test.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});

describe('the window of a Frozen load the target did not date', () => {
  it('is the target’s own for a load that ended, nothing read', async () => {
    const org = orgOf();
    const written = { first: '2026-09-01T10:00:00.000Z', last: '2026-09-01T10:05:00.000Z' };

    await expect(
      loadWindowOf({ endedAt: written.last, writtenBetween: written }, { org, created: CREATED }),
    ).resolves.toBe(written);
    expect(org.queryDeleted).not.toHaveBeenCalled();
  });

  it('reaches the call the load was killed during, set on the org’s clock', async () => {
    // The org's clock half a minute ahead: the call, at ten seconds by this
    // machine's, went at forty by the org's.
    const window = await loadWindowOf(KILLED, { org: orgOf(30_000), created: CREATED });

    expect(window?.first).toBe(DATED.first);
    const last = Date.parse(window?.last ?? '');
    expect(last).toBeGreaterThanOrEqual(Date.parse(CALL.at) + 29_000);
    expect(last).toBeLessThanOrEqual(Date.parse(CALL.at) + 31_000);
  });

  it('reaches the last of the calls no answer came for, of a load the target dated too', async () => {
    const written = DATED;
    const broke = { ...CALL, broke: true as const };
    const later = { ...broke, objectApiName: 'Case', at: '2026-10-01T10:00:20.000Z' };

    const window = await loadWindowOf(
      {
        endedAt: written.last,
        writtenBetween: written,
        calls: KILLED.calls!,
        unanswered: [later, broke],
      },
      { org: orgOf(), created: CREATED },
    );

    expect(window?.first).toBe(written.first);
    expect(window?.last).toBe(later.at);
  });

  it('reaches when the org dated the end of a job of the load read back since', async () => {
    const written = DATED;
    const jobEndedAt = '2026-10-01T10:03:00.000Z';

    await expect(
      loadWindowOf(
        { endedAt: written.last, writtenBetween: written, jobEndedAt },
        { org: orgOf(), created: CREATED },
      ),
    ).resolves.toEqual({ ...written, last: jobEndedAt });
  });

  it('ends at the last record when the org’s clock cannot be read, and the call is past it', async () => {
    const org = orgOf();
    org.serverTime.mockRejectedValue(new Error('UNKNOWN_EXCEPTION'));

    await expect(loadWindowOf(KILLED, { org, created: CREATED })).resolves.toEqual(DATED);
  });

  it('is the records’ alone for a load that stopped between two calls', async () => {
    const window = await loadWindowOf(
      { endedAt: DATED.last },
      { org: orgOf(30_000), created: CREATED },
    );

    expect(window).toEqual(DATED);
  });

  it('fails, and keeps nothing, when the records cannot be read: no read is none', async () => {
    const org = orgOf();
    org.queryDeleted.mockRejectedValue(new Error('INVALID_SESSION_ID'));
    const store = keeping();

    await expect(loadWindowOf(KILLED, { org, created: CREATED, keepIn: store })).rejects.toThrow(
      'INVALID_SESSION_ID',
    );
    expect(store.kept).toEqual([]);
  });

  describe('kept', () => {
    it('keeps the dates of the records the first time, as the org gave them, and not the call', async () => {
      const store = keeping();

      await loadWindowOf(KILLED, { org: orgOf(30_000), created: CREATED, keepIn: store });

      expect(store.kept).toEqual([[CALL.at, DATED]]);
    });

    it('keeps nothing from a read a stop cut short', async () => {
      const stop = new AbortController();
      const org = orgOf();
      // Stopped as the second object is read: the case's date never read.
      org.queryDeleted.mockImplementation(async (soql: string) => {
        if (soql.includes(ACCOUNT)) stop.abort();
        return { records: [{ Id: ACCOUNT, CreatedDate: DATED.first }] };
      });
      const store = keeping();

      await loadWindowOf(KILLED, { org, created: CREATED, signal: stop.signal, keepIn: store });

      expect(store.kept).toEqual([]);
    });

    it('keeps nothing from a read stopped during its last statement, which it answered', async () => {
      // Stopped as the case's date is read: the read went through every list,
      // and dates the window, but what its last answer gave is not taken for
      // all of it.
      const stop = new AbortController();
      const org = orgOf();
      org.queryDeleted.mockImplementation(async (soql: string) => {
        if (soql.includes(CASE)) stop.abort();
        return {
          records: soql.includes(CASE)
            ? [{ Id: CASE, CreatedDate: DATED.last }]
            : [{ Id: ACCOUNT, CreatedDate: DATED.first }],
        };
      });
      const store = keeping();

      const window = await loadWindowOf(KILLED, {
        org,
        created: CREATED,
        signal: stop.signal,
        keepIn: store,
      });

      expect(window?.first).toBe(DATED.first);
      expect(store.kept).toEqual([]);
    });

    it('keeps nothing over a window kept before, which it never widens', async () => {
      const store = keeping();
      const kept = { first: DATED.first, last: DATED.first };

      await loadWindowOf(
        { ...KILLED, sweepWindow: kept },
        { org: orgOf(), created: CREATED, keepIn: store },
      );

      expect(store.kept).toEqual([]);
    });

    describe('once nothing of the load is read now: taken back whole, its recycle bin emptied', () => {
      it('reaches the call by the kept window, the org’s clock where it stood as it dated it', async () => {
        const window = await loadWindowOf(
          { ...KILLED, sweepWindow: DATED },
          { org: orgOf(), created: [] },
        );

        expect(window).toEqual({ first: DATED.first, last: CALL.at });
      });

      it('is the kept window alone once the org’s clock stands elsewhere, which places the call nowhere', async () => {
        const org = orgOf(30_000);

        await expect(
          loadWindowOf({ ...KILLED, sweepWindow: DATED }, { org, created: [] }),
        ).resolves.toEqual(DATED);
      });

      it('is the kept window alone while the org does not say its time', async () => {
        const org = orgOf();
        org.serverTime.mockRejectedValue(new Error('the clock could not be read'));

        await expect(
          loadWindowOf({ ...KILLED, sweepWindow: DATED }, { org, created: [] }),
        ).resolves.toEqual(DATED);
      });

      it('goes by the clock its journal read before the call, whatever the org says now', async () => {
        const org = orgOf(3_600_000);
        const clock = [{ at: '2026-10-01T10:00:00.500Z', ahead: 500 }];

        const window = await loadWindowOf(
          { ...KILLED, sweepWindow: DATED, clock },
          { org, created: [] },
        );

        expect(window).toEqual({ first: DATED.first, last: '2026-10-01T10:00:10.500Z' });
        expect(org.serverTime).not.toHaveBeenCalled();
      });

      it('is the kept window alone of a load that holds no call open', async () => {
        const org = orgOf();
        const settled = {
          ...CALL,
          settlement: { by: 'sweep' as const, settledAt: '2026-10-01T10:20:00.000Z' },
        };

        await expect(
          loadWindowOf({ ...KILLED, inFlight: settled, sweepWindow: DATED }, { org, created: [] }),
        ).resolves.toEqual(DATED);
        expect(org.serverTime).not.toHaveBeenCalled();
      });
    });

    describe('of a load killed as its very first call went, which names no record', () => {
      const ALONE: LoadDated = {
        endedAt: CALL.at,
        inFlight: CALL,
        calls: { first: CALL.at, last: CALL.at },
      };

      it('is its call, on the clock its journal read before it went', async () => {
        const org = orgOf();
        const clock = [{ at: '2026-10-01T10:00:09.000Z', ahead: 30_000 }];

        await expect(loadWindowOf({ ...ALONE, clock }, { org, created: [] })).resolves.toEqual({
          first: '2026-10-01T10:00:40.000Z',
          last: '2026-10-01T10:00:40.000Z',
        });
        expect(org.serverTime).not.toHaveBeenCalled();
      });

      it('is undated when its journal read none: the clock now may have been set since', async () => {
        await expect(loadWindowOf(ALONE, { org: orgOf(), created: [] })).resolves.toBeUndefined();
      });
    });

    it('spans the kept window and the records read now, then reaches the call', async () => {
      // Kept by a removal that took the account, and left the case changed since.
      const kept = { first: '2026-10-01T10:00:00.500Z', last: DATED.first };
      const window = await loadWindowOf(
        { ...KILLED, sweepWindow: kept },
        { org: orgOf(), created: [{ objectApiName: 'Case', ids: [CASE] }] },
      );

      expect(window?.first).toBe(kept.first);
      expect(Date.parse(window?.last ?? '')).toBeGreaterThanOrEqual(Date.parse(CALL.at) - 1_000);
    });

    it('dates the sweep all the same when the store cannot keep the window', async () => {
      const store = keeping();
      vi.mocked(store.recordWindow).mockRejectedValue(new Error('EACCES'));

      await expect(
        loadWindowOf({ endedAt: DATED.last }, { org: orgOf(), created: CREATED, keepIn: store }),
      ).resolves.toEqual(DATED);
    });
  });
});

describe('the dates a removal without its sweep keeps', () => {
  const LOAD = {
    endedAt: DATED.last,
    mapping: new Map([
      ['Account-000001', ACCOUNT],
      ['Case-000001', CASE],
    ]),
    created: [
      { objectApiName: 'Account', referenceIds: ['Account-000001'] },
      { objectApiName: 'Case', referenceIds: ['Case-000001'] },
    ],
  };

  it('keeps the dates of the records the load named, read from the org and its recycle bin', async () => {
    const store = keeping();

    await keepLoadDates(LOAD, orgOf(), store);

    expect(store.kept).toEqual([[DATED.last, DATED]]);
  });

  it('keeps none for a load the target dated, one kept already, or one that names no record', async () => {
    const store = keeping();
    const org = orgOf();

    await keepLoadDates({ ...LOAD, writtenBetween: DATED }, org, store);
    await keepLoadDates({ ...LOAD, sweepWindow: DATED }, org, store);
    await keepLoadDates({ ...LOAD, created: [], mapping: new Map() }, org, store);

    expect(store.kept).toEqual([]);
    expect(org.queryDeleted).not.toHaveBeenCalled();
  });

  it('keeps none from a read that failed, or that a stop cut during its last statement', async () => {
    const store = keeping();
    const failing = orgOf();
    failing.queryDeleted.mockRejectedValue(new Error('INVALID_SESSION_ID'));
    const stop = new AbortController();
    const stopped = orgOf();
    // The load's objects are read the last it wrote first: the account, read
    // last, answers as the stop comes.
    stopped.queryDeleted.mockImplementation(async (soql: string) => {
      if (soql.includes(ACCOUNT)) stop.abort();
      return {
        records: soql.includes(CASE)
          ? [{ Id: CASE, CreatedDate: DATED.last }]
          : [{ Id: ACCOUNT, CreatedDate: DATED.first }],
      };
    });

    await expect(keepLoadDates(LOAD, failing, store)).resolves.toBeUndefined();
    await keepLoadDates(LOAD, stopped, store, stop.signal);

    expect(stopped.queryDeleted).toHaveBeenCalledTimes(2);
    expect(store.kept).toEqual([]);
  });
});
