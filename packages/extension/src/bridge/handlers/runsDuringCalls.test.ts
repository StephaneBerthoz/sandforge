import { describe, expect, it, vi } from 'vitest';
import { mayHaveWritten } from '../../modules/forge/runsBesideCalls.js';
import type { LocalRun } from './removalSweep.js';
import { runsDuringCalls } from './runsDuringCalls.js';

const MINUTE = 60_000;
const SENT = Date.parse('2026-09-20T10:00:00.000Z');
const CALLS = { from: SENT, to: SENT + 10 * MINUTE };

describe('runsDuringCalls', () => {
  it('reads each source by the time of the calls, and keeps the runs that wrote in it', async () => {
    const during = { from: SENT + 2 * MINUTE, to: SENT + 3 * MINUTE };
    const own = vi.fn(async (): Promise<LocalRun[]> => [
      { ids: ['003000000000001AAA'], wroteOver: ['003000000000001AAA'], ...during },
      { ids: ['003000000000002AAA'], from: SENT - 90 * MINUTE, to: SENT - 80 * MINUTE },
    ]);
    const others = vi.fn(async (): Promise<LocalRun[]> => [
      { ids: [], idsUntold: true, action: 'sync_execute', ...during },
    ]);

    const runs = await runsDuringCalls(own, others)(CALLS);

    expect(runs).toEqual([
      { ids: ['003000000000001AAA'], wroteOver: ['003000000000001AAA'] },
      { ids: [], idsUntold: true, action: 'sync_execute', ...during },
    ]);
    const written = { first: '2026-09-20T10:00:00.000Z', last: '2026-09-20T10:10:00.000Z' };
    expect(own).toHaveBeenCalledExactlyOnceWith(written);
    expect(others).toHaveBeenCalledExactlyOnceWith(written);
  });

  it('tells of a source that cannot be read as of a run that may have written then, beside what the others hold', async () => {
    const run = { ids: ['003000000000001AAA'], from: SENT, to: SENT };

    const runs = await runsDuringCalls(
      () => Promise.reject(new Error('EACCES')),
      async () => [run],
    )(CALLS);

    expect(runs).toEqual([expect.objectContaining({ ids: [], idsUntold: true }), { ids: run.ids }]);
    expect(mayHaveWritten(runs[0], 'Lead', CALLS)).toEqual({});
  });
});
