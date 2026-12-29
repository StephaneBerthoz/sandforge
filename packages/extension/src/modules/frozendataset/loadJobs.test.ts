import { describe, expect, it, vi } from 'vitest';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import {
  jobIsOver,
  joinedWords,
  readLoadJobs,
  recordsJoined,
  removalRefusedForJobs,
  type LoadJobRead,
} from './loadJobs.js';
import type { StoppedCall } from './SasReferenceIdMappingStore.js';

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

describe('removalRefusedForJobs', () => {
  it('says a job that ended with records, or one that runs on, and nothing of any other', async () => {
    const store = { answerJob: vi.fn(async () => true) };
    const read = async (state: string | Error) =>
      readLoadJobs(store, [STOPPED], orgWithJob(state, [fakeId('003', 1)]).conn, {
        now: () => NOW,
      });

    expect(removalRefusedForJobs(await read('JobComplete'))).toMatchObject({
      code: 'LOAD_JOB_ENDED',
      message: expect.stringContaining('check what a removal takes now, then confirm it again'),
    });
    expect(removalRefusedForJobs(await read('InProgress'))).toMatchObject({
      code: 'JOB_UNDERWAY',
      message: expect.stringContaining('remove the load again once it has'),
    });
    expect(removalRefusedForJobs(await read(new Error('NOT_FOUND')))).toBeUndefined();
    expect(removalRefusedForJobs([])).toBeUndefined();
  });
});
