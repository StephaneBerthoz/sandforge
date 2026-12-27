import { describe, expect, it, vi } from 'vitest';
import type { IngestJobReading } from '../src/core/engine/ingestJobRead.js';
import type { LoadJobRead } from '../src/modules/frozendataset/loadJobs.js';
import type { StoppedCall } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { acceptLoadJobs, loadJobLines } from './frozenJobs.js';

const JOB = '750000000000001AAA';
const AT = '2026-10-01T10:00:10.000Z';
const WORDS = { target: 'TGT', run: 'load', removal: 'frozen remove --target TGT' };

const STOPPED: StoppedCall = {
  call: { objectApiName: 'Contact', rows: 900, at: AT, job: JOB, jobsNamed: true },
  startedAt: '2026-10-01T10:00:00.000Z',
  loadedAt: AT,
};

const job = (over: Partial<LoadJobRead>): LoadJobRead => ({
  job: JOB,
  objectApiName: 'Contact',
  rows: 900,
  at: AT,
  startedAt: STOPPED.startedAt,
  loadedAt: AT,
  read: { state: 'running' },
  answered: false,
  ...over,
});

const ENDED: LoadJobRead['read'] = { state: 'ended', created: ['003000000000001AAA'] };

/** An org whose one job reads as `state`, or as gone. */
function orgWithJob(state: string | undefined): IngestJobReading {
  return {
    bulk2: {
      job: () => ({
        check: async () => {
          if (state === undefined) throw new Error('NOT_FOUND');
          return { state };
        },
        getSuccessfulResults: async () => [{ sf__Id: '003000000000001AAA', sf__Created: 'true' }],
        abort: async () => undefined,
      }),
    },
  };
}

describe('loadJobLines', () => {
  it.each<[string, Partial<LoadJobRead>, string]>([
    [
      'one that ended, and what takes its records back',
      { read: ENDED, answered: true },
      `it ended in TGT with 1 record(s) created, now named with the load of ${AT}: a removal of ` +
        'that load takes them back',
    ],
    [
      'one a dry run only read',
      { read: ENDED, peeked: true },
      `with 1 record(s) created: a real load names them with the load of ${AT} before it writes`,
    ],
    [
      'one the sas could not take the answer of',
      { read: ENDED },
      'but the sas could not take them: they stay, and the next step reads it again',
    ],
    ['one never closed', { read: { state: 'never-closed' }, answered: true }, 'it wrote nothing'],
    ['one that runs on', {}, 'still running in TGT: what it creates stays until it has ended'],
    [
      'one still open',
      { read: { state: 'running', openUntil: '2026-10-01T11:00:00.000Z' } },
      'open, never closed: it writes nothing unless it is closed; from 11:00 UTC',
    ],
    [
      'one the org cannot be asked about',
      { read: { state: 'unread', reason: 'NOT_FOUND' } },
      'could not be read back (NOT_FOUND): what it created stays, in no file. Once you are sure ' +
        `nothing of it is left, frozen remove --target TGT --accept-unread-job ${JOB} settles it ` +
        'at your word, deleting nothing',
    ],
  ])('says %s', (_name, over, words) => {
    const [line] = loadJobLines([job(over)], WORDS);
    expect(line).toContain(`  Bulk API job ${JOB} (Contact): `);
    expect(line).toContain(words);
  });

  it('says a load that replaces none writes beside what an earlier load’s job created', () => {
    const [named, planned, nothing] = loadJobLines(
      [
        job({ read: ENDED, answered: true }),
        job({ read: ENDED, peeked: true }),
        job({ read: { state: 'ended', created: [] }, answered: true }),
      ],
      { ...WORDS, beside: true },
    );
    expect(named).toMatch(
      /: a removal of that load takes them back, and this load writes beside them$/,
    );
    expect(planned).toMatch(/ before it writes, and writes beside them$/);
    expect(nothing).toMatch(/with 0 record\(s\) created$/);
  });

  it('says from when a job may be settled, while it is priced to run on', () => {
    const now = Date.parse(AT);
    const [line] = loadJobLines([job({ read: { state: 'unread', reason: 'timeout' } })], {
      ...WORDS,
      clock: { now, ahead: 0 },
    });
    expect(line).toMatch(/, from \d\d:\d\d UTC, when it is priced to have ended$/);
  });
});

describe('acceptLoadJobs', () => {
  const accepting = (over: Partial<Parameters<typeof acceptLoadJobs>[0]> = {}) => {
    const store = {
      answerJob: vi.fn(async () => true),
      settleCall: vi.fn(async () => true),
    };
    const said: string[] = [];
    return {
      store,
      said,
      result: acceptLoadJobs({
        accepted: [JOB],
        open: [STOPPED],
        store,
        conn: orgWithJob(undefined),
        serverTime: async () => '2026-10-02T10:00:00.000Z',
        words: WORDS,
        say: (line) => said.push(line),
        badLine: (why) => {
          throw new Error(why);
        },
        now: () => new Date('2026-10-02T10:00:00.000Z'),
        ...over,
      }),
    };
  };

  it('settles at the person’s word a job the org can no longer be asked about', async () => {
    const { store, result } = accepting();

    expect((await result).refused).toBeUndefined();
    expect(store.settleCall).toHaveBeenCalledWith(STOPPED.call, AT, 'accepted', expect.any(String));
    expect(store.answerJob).not.toHaveBeenCalled();
  });

  it('refuses the word before the job is priced to have ended, nothing written', async () => {
    const { store, result } = accepting({
      serverTime: async () => '2026-10-01T10:00:20.000Z',
      now: () => new Date('2026-10-01T10:00:20.000Z'),
    });

    expect((await result).refused).toMatchObject({ code: 'UNREAD_JOB_NOT_ENDED' });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('reads the job rather than take the word when the org answers for it', async () => {
    const { store, said, result } = accepting({ conn: orgWithJob('JobComplete') });

    expect((await result).jobs).toMatchObject([{ answered: true, read: { state: 'ended' } }]);
    expect(store.answerJob).toHaveBeenCalled();
    expect(store.settleCall).not.toHaveBeenCalled();
    expect(said.join('\n')).toContain('with 1 record(s) created, now named with the load');
  });

  it('ends the command on an id that names no job of the sas', async () => {
    const { result } = accepting({ accepted: ['750000000000009AAA'] });

    await expect(result).rejects.toThrow(
      `--accept-unread-job 750000000000009AAA: no load of this sas into TGT names a Bulk API job ` +
        `of that id that nothing answered (it names ${JOB}).`,
    );
  });
});
