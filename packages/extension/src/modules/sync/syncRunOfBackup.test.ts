import { describe, expect, it, vi } from 'vitest';
import { restoreHeldWords } from '@sandforge/shared';
import type { SyncRunKept } from './SyncRunCreations.js';
import { changesSince, syncRunOfBackup } from './syncRunOfBackup.js';

const C1 = '003000000000001AAA';
const JOB = '750000000000001AAA';
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const getServerTimestamp = async () => ({ timestamp: new Date().toISOString() });

/** The org the backup is restored to: its clock, and its Bulk API jobs. */
const connection = (soap = { getServerTimestamp }, job: unknown = undefined) =>
  ({ soap, bulk2: { job: () => job } }) as unknown as Parameters<typeof syncRunOfBackup>[2];

/** A backup a Sync took of what it was about to write over. */
const backupOf = (runId?: string) => ({ origin: 'sync', runId });

/** The runs kept here: one, `run-1`, holding `more`. */
const runsOf = (more: Partial<SyncRunKept> = {}) => ({
  get: async (runId: string) =>
    runId === 'run-1'
      ? ({
          runId,
          startedAt: ago(6),
          lastWriteAt: ago(5),
          created: [],
          ...more,
        } as unknown as SyncRunKept)
      : undefined,
});

describe('syncRunOfBackup', () => {
  it('hands back the run kept here, and asks the org nothing of one whose calls were answered', async () => {
    const asked = vi.fn(getServerTimestamp);
    const log = vi.fn();
    const org = connection({ getServerTimestamp: asked });
    expect((await syncRunOfBackup(runsOf(), backupOf('run-1'), org, log)).run).toMatchObject({
      runId: 'run-1',
    });
    expect(await syncRunOfBackup(runsOf(), backupOf('run-2'), org, log)).toEqual({});
    expect(await syncRunOfBackup(runsOf(), backupOf(), org, log)).toEqual({});
    expect(await syncRunOfBackup(undefined, backupOf('run-1'), org, log)).toEqual({});
    const masking = { origin: 'anonymize', runId: 'run-1' };
    expect(await syncRunOfBackup(runsOf(), masking, org, log)).toEqual({});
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
    expect(await syncRunOfBackup(runs, backupOf('run-1'), connection(), log)).toEqual({});
    expect(log).toHaveBeenCalledWith(expect.stringContaining('EACCES: permission denied'));
  });

  it('says what the restore waits for while the org may still be writing the records over', async () => {
    const overwritesOpen = [{ objectApiName: 'Contact', ids: [C1], at: ago(1) }];
    const { run, wait } = await syncRunOfBackup(
      runsOf({ overwritesOpen }),
      backupOf('run-1'),
      connection(),
      () => undefined,
    );
    expect(run?.runId).toBe('run-1');
    expect(wait?.message).toMatch(
      /^The Sync run run-1 stopped as it was writing over records .*Nothing was restored\. 1 Contact record\(s\): their update got no answer: .*ask again from /,
    );
    expect(wait).not.toHaveProperty('unreadJobs');
    expect(restoreHeldWords(wait?.message ?? '')?.at(-1)?.key).toBe('common.callsRunning.noAnswer');
  });

  it('names the job of the run the org cannot be asked about, for a person to say it has ended', async () => {
    const org = connection(undefined, {
      check: async () => {
        throw Object.assign(new Error('insufficient access rights on entity'), {
          errorCode: 'INSUFFICIENT_ACCESS',
        });
      },
    });
    const overwritesOpen = [{ objectApiName: 'Contact', ids: [C1], at: ago(300), job: JOB }];
    const { wait } = await syncRunOfBackup(
      runsOf({ overwritesOpen }),
      backupOf('run-1'),
      org,
      () => undefined,
    );
    expect(wait?.message).toContain('insufficient access rights');
    expect(wait?.unreadJobs).toEqual([JOB]);
    // Every word of it known to the page, which says it in its own language.
    expect(restoreHeldWords(wait?.message ?? '')?.map(({ key }) => key)).toEqual([
      'common.callsRunning.restoreSync',
      'common.callsRunning.nothingRestored',
      'common.callsRunning.jobUnreadUntil',
    ]);
  });

  it('dates the run by the end of the job that ran on after it', async () => {
    const ended = ago(2);
    const org = connection(undefined, {
      check: async () => ({ state: 'JobComplete', systemModstamp: ended }),
      getSuccessfulResults: async () => [],
      abort: async () => undefined,
    });
    const overwritesOpen = [{ objectApiName: 'Contact', ids: [C1], at: ago(5), job: JOB }];
    const clock = [{ at: ago(5), ahead: 0 }];
    const { run, wait } = await syncRunOfBackup(
      runsOf({ overwritesOpen, clock }),
      backupOf('run-1'),
      org,
      () => undefined,
    );
    expect(wait).toBeUndefined();
    expect(run?.lastWriteAt).toBe(ended);
  });

  it('tells what an update that got no answer wrote after the run, and whose the changes made during it are', async () => {
    const [user, colleague] = ['005000000000001AAA', '005000000000002AAA'];
    const C2 = '003000000000002AAA';
    const row = (Id: string, LastModifiedDate: string, LastModifiedById: string) => ({
      Id,
      LastModifiedDate,
      LastModifiedById,
    });
    const landed = ago(26);
    const org = Object.assign(connection(), {
      query: async (soql: string) => ({
        records: [row(C1, landed, user), row(C2, ago(32), colleague)].filter(({ Id }) =>
          soql.includes(Id),
        ),
      }),
    });
    const { late, wroteOver } = await syncRunOfBackup(
      runsOf({
        runUserId: user,
        startedAt: ago(35),
        lastWriteAt: ago(30),
        overwritesOpen: [{ objectApiName: 'Contact', ids: [C1], at: ago(30) }],
        overwritten: [{ objectApiName: 'Contact', ids: [C1, C2] }] as SyncRunKept['overwritten'],
      }),
      backupOf('run-1'),
      org,
      () => undefined,
    );
    expect(late?.stamps).toEqual({ [C1]: landed });
    await wroteOver?.judge('Contact', [row(C2, ago(32), colleague)]);
    expect(wroteOver?.whose(C2)).toEqual({ by: 'someone' });
  });
});

describe('changesSince', () => {
  it('dates the end of the run by the org’s clock as it stood then, and reads every record as changed since one no longer kept', async () => {
    const lastWriteAt = ago(30);
    const run = {
      runId: 'run-1',
      startedAt: ago(35),
      lastWriteAt,
      clock: [{ at: ago(35), ahead: 60_000 }],
      created: [],
    } as unknown as SyncRunKept;
    const since = await changesSince({ run }, connection());
    expect(since.runEnd).toBeGreaterThanOrEqual(Date.parse(lastWriteAt) + 60_000);
    expect(since.runEnd).toBeLessThan(Date.parse(lastWriteAt) + 2 * 60_000);
    expect(since).toMatchObject({ runNotKept: false, of: {}, notes: [] });

    const late = {
      stamps: { [C1]: ago(26) },
      counts: [{ objectApiName: 'Contact', count: 1 }],
      kept: [{ objectApiName: 'Lead', count: 2 }],
      notes: ['One record of an update that landed late.'],
    };
    expect(await changesSince({ run, late }, connection())).toMatchObject({
      of: { late: late.stamps },
      landedLate: late.counts,
      keptLate: late.kept,
      notes: late.notes,
    });

    expect(await changesSince({}, connection())).toEqual({
      runEnd: Number.NEGATIVE_INFINITY,
      runNotKept: true,
      of: {},
      landedLate: [],
      keptLate: [],
      notes: [],
    });
  });
});
