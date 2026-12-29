import { describe, expect, it, vi } from 'vitest';
import type { SyncRunKept } from './SyncRunCreations.js';
import { syncRunOfBackup } from './syncRunOfBackup.js';

const C1 = '003000000000001AAA';
const JOB = '750000000000001AAA';
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const serverTime = async (): Promise<string> => new Date().toISOString();

/** The runs kept here: one, `run-1`, holding `more`. */
const runsOf = (more: Partial<SyncRunKept> = {}) => ({
  get: async (runId: string) =>
    runId === 'run-1' ? ({ runId, lastWriteAt: ago(5), ...more } as SyncRunKept) : undefined,
});

describe('syncRunOfBackup', () => {
  it('hands back the run kept here, and asks the org nothing of one whose calls were answered', async () => {
    const asked = vi.fn(serverTime);
    const log = vi.fn();
    const org = { serverTime: asked };
    expect((await syncRunOfBackup(runsOf(), 'run-1', org, log)).run).toMatchObject({
      runId: 'run-1',
    });
    expect(await syncRunOfBackup(runsOf(), 'run-2', org, log)).toEqual({});
    expect(await syncRunOfBackup(runsOf(), undefined, org, log)).toEqual({});
    expect(await syncRunOfBackup(undefined, 'run-1', org, log)).toEqual({});
    expect(asked).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('takes a run it cannot read for one no longer kept, and logs why', async () => {
    const log = vi.fn();
    const runs = {
      get: async () => {
        throw new Error('EACCES: permission denied');
      },
    };
    expect(await syncRunOfBackup(runs, 'run-1', { serverTime }, log)).toEqual({});
    expect(log).toHaveBeenCalledWith(expect.stringContaining('EACCES: permission denied'));
  });

  it('says what the restore waits for while the org may still be writing the records over', async () => {
    const overwritesOpen = [{ objectApiName: 'Contact', ids: [C1], at: ago(1) }];
    const { run, wait } = await syncRunOfBackup(
      runsOf({ overwritesOpen }),
      'run-1',
      { serverTime },
      () => undefined,
    );
    expect(run?.runId).toBe('run-1');
    expect(wait).toMatch(
      /^The Sync run run-1 stopped as it was writing over records .*Nothing was restored\. 1 Contact record\(s\): their update got no answer: .*ask again from /,
    );
  });

  it('dates the run by the end of the job that ran on after it', async () => {
    const ended = ago(2);
    const org = {
      serverTime,
      ingestJobs: {
        bulk2: {
          job: () => ({
            check: async () => ({ state: 'JobComplete', systemModstamp: ended }),
            getSuccessfulResults: async () => [],
            abort: async () => undefined,
          }),
        },
      },
    };
    const overwritesOpen = [{ objectApiName: 'Contact', ids: [C1], at: ago(5), job: JOB }];
    const clock = [{ at: ago(5), ahead: 0 }];
    const { run, wait } = await syncRunOfBackup(
      runsOf({ overwritesOpen, clock }),
      'run-1',
      org,
      () => undefined,
    );
    expect(wait).toBeUndefined();
    expect(run?.lastWriteAt).toBe(ended);
  });
});
