import { describe, expect, it, vi } from 'vitest';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import {
  jobIsOver,
  joinedWords,
  loadOnceItsJobsAnswered,
  readLoadJobs,
  recordsJoined,
  refusedForItsJobs,
  type LoadJobRead,
} from './loadJobs.js';
import type { RecordedLoad, StoppedCall } from './SasReferenceIdMappingStore.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const JOB = fakeId('750', 1);
const AT = '2026-10-01T10:00:10.000Z';
const NOW = new Date('2026-10-01T10:05:00.000Z');

const STOPPED: StoppedCall = {
  call: { objectApiName: 'Contact', rows: 900, at: AT, job: JOB, jobsNamed: true },
  startedAt: '2026-10-01T10:00:00.000Z',
  loadedAt: AT,
};

/** An org holding one ingest job in `state`, whose successful results are the contacts `ids`. */
function orgWithJob(state: string | Error, ids: readonly string[] = []) {
  const abort = vi.fn(async () => undefined);
  const conn: IngestJobReading = {
    bulk2: {
      job: () => ({
        check: async () => {
          if (state instanceof Error) throw state;
          return {
            state,
            createdDate: '2026-10-01T08:00:00.000+0000',
            systemModstamp: '2026-10-01T10:01:00.000+0000',
          };
        },
        getSuccessfulResults: async () => ids.map((id) => ({ sf__Id: id, sf__Created: 'true' })),
        abort,
      }),
    },
  };
  return { conn, abort };
}

describe('readLoadJobs', () => {
  it('names what a job created with the load that sent it, once the org says it ended', async () => {
    const store = { answerJob: vi.fn(async () => true) };
    const ids = [fakeId('003', 1), fakeId('003', 2)];
    const { conn } = orgWithJob('JobComplete', ids);

    const jobs = await readLoadJobs(store, [STOPPED], conn, { now: () => NOW });

    expect(store.answerJob).toHaveBeenCalledWith(STOPPED, expect.objectContaining({ ids }));
    expect(jobs).toEqual([
      expect.objectContaining({
        job: JOB,
        objectApiName: 'Contact',
        rows: 900,
        at: AT,
        answered: true,
        loadedAt: AT,
        read: expect.objectContaining({ state: 'ended', created: ids }),
      }),
    ]);
    expect(recordsJoined(jobs)).toBe(2);
    expect(joinedWords(jobs)).toBe(
      `Bulk API job ${JOB} ended in the org: the 2 Contact record(s) it created are now named ` +
        `with the load of ${AT}`,
    );
  });

  it('leaves a job open that runs on, or that the org cannot be asked about', async () => {
    const store = { answerJob: vi.fn(async () => true) };
    const running = await readLoadJobs(store, [STOPPED], orgWithJob('InProgress').conn);
    const unread = await readLoadJobs(store, [STOPPED], orgWithJob(new Error('NOT_FOUND')).conn);

    expect(running[0]).toMatchObject({ answered: false, read: { state: 'running' } });
    expect(unread[0]).toMatchObject({ answered: false, read: { state: 'unread' } });
    expect([...running, ...unread].some(jobIsOver)).toBe(false);
    expect(store.answerJob).not.toHaveBeenCalled();
  });

  it('keeps nothing and aborts nothing for a dry run, which only peeks', async () => {
    const store = { answerJob: vi.fn(async () => true) };
    const open = orgWithJob('Open');
    await readLoadJobs(store, [STOPPED], open.conn, { peek: true, now: () => NOW });
    const ended = await readLoadJobs(
      store,
      [STOPPED],
      orgWithJob('JobComplete', [fakeId('003', 1)]).conn,
      { peek: true },
    );

    expect(open.abort).not.toHaveBeenCalled();
    expect(store.answerJob).not.toHaveBeenCalled();
    expect(ended[0]).toMatchObject({ answered: false, peeked: true });
    // Over for the load the dry run tells of, its records named by none yet.
    expect(jobIsOver(ended[0])).toBe(true);
    expect(recordsJoined(ended)).toBe(0);
  });

  it('says a job read whose answer the sas could not take, and asks nothing of a REST call', async () => {
    const store = {
      answerJob: vi.fn(async (): Promise<boolean> => Promise.reject(new Error('EROFS'))),
    };
    const rest: StoppedCall = {
      ...STOPPED,
      call: { objectApiName: 'Contact', rows: 150, at: AT, jobsNamed: true },
    };
    const jobs = await readLoadJobs(
      store,
      [rest, STOPPED],
      orgWithJob('JobComplete', [fakeId('003', 1)]).conn,
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0].answered).toBe(false);
    expect(jobIsOver(jobs[0])).toBe(false);
  });
});

describe('joinedWords', () => {
  it('says each job that put records with its load, and no other', () => {
    const read = (over: Partial<LoadJobRead>): LoadJobRead => ({
      job: JOB,
      objectApiName: 'Contact',
      rows: 900,
      at: AT,
      startedAt: STOPPED.startedAt,
      answered: true,
      read: { state: 'ended', created: [fakeId('003', 1)] },
      ...over,
    });

    expect(joinedWords([read({ read: { state: 'never-closed' } })])).toBe('');
    expect(joinedWords([read({})])).toContain(`with the load begun at ${STOPPED.startedAt}`);
  });
});

describe('refusedForItsJobs', () => {
  const LOAD = { orgId: 'org' };
  const REMOVED = { code: 'ALREADY_REMOVED', message: 'already removed' };
  const readOf = (state: string | Error) => () =>
    readLoadJobs(
      { answerJob: vi.fn(async () => true) },
      [STOPPED],
      orgWithJob(state, [fakeId('003', 1)]).conn,
      { now: () => NOW },
    );
  const open = () => false;

  it('says a job that ended with records, or one that runs on, and nothing of any other', async () => {
    const said = (read: () => Promise<readonly LoadJobRead[]>) =>
      refusedForItsJobs(REMOVED, LOAD, { guarded: open, read });

    expect(await said(readOf('JobComplete'))).toMatchObject({
      code: 'LOAD_JOB_ENDED',
      message: expect.stringContaining('check what a removal deletes now, then confirm it again'),
    });
    expect(await said(readOf('InProgress'))).toMatchObject({
      code: 'JOB_UNDERWAY',
      message: expect.stringContaining('start the removal of the load again once it has'),
    });
    expect(await said(readOf(new Error('NOT_FOUND')))).toBe(REMOVED);
    expect(await said(async () => [])).toBe(REMOVED);
    expect(await said(async () => Promise.reject(new Error('no session')))).toBe(REMOVED);
  });

  it('asks nothing of an org the guard refuses, nor for a load refused for anything else', async () => {
    const read = vi.fn(readOf('InProgress'));
    const changed = { code: 'LOAD_CHANGED', message: 'changed' };

    expect(await refusedForItsJobs(REMOVED, LOAD, { guarded: () => true, read })).toBe(REMOVED);
    expect(await refusedForItsJobs(changed, LOAD, { guarded: open, read })).toBe(changed);
    expect(await refusedForItsJobs(REMOVED, undefined, { guarded: open, read })).toBe(REMOVED);
    expect(await refusedForItsJobs(undefined, LOAD, { guarded: open, read })).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('loadOnceItsJobsAnswered', () => {
  const load: RecordedLoad = {
    orgId: 'org-dev',
    mapping: new Map(),
    created: [],
    startedAt: STOPPED.startedAt,
    endedAt: AT,
    removalStamps: {},
    removalSpans: [],
    inFlight: STOPPED.call,
    callsAlone: true,
  };

  it('is the load with the records its job created, as the store names it now', async () => {
    const joined: RecordedLoad = {
      ...load,
      mapping: new Map([['Contact-000001', fakeId('003', 1)]]),
    };
    const store = { loadsToTakeBack: async () => [joined] };
    await expect(loadOnceItsJobsAnswered(store, load)).resolves.toBe(joined);
  });

  it('holds no call once its one job wrote nothing and the store names it no more', async () => {
    const after = await loadOnceItsJobsAnswered({ loadsToTakeBack: async () => [] }, load);
    expect(after).not.toHaveProperty('inFlight');
    expect(after.endedAt).toBe(AT);
  });

  it('is as it was when the store could not be read', async () => {
    const loadsToTakeBack = async (): Promise<RecordedLoad[]> => {
      throw new Error('EBUSY');
    };
    await expect(loadOnceItsJobsAnswered({ loadsToTakeBack }, load)).resolves.toBe(load);
  });
});
