import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { JobAnswered } from '../src/modules/sync/inFlightJob.js';
import { nodeSyncRunCreations, SyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { jobPricedEnd } from '../src/modules/sync/jobPricedEnd.js';
import { acceptedJobArgsOf, acceptUnreadJobs, refuseJobsNotNamed } from './unreadJobs.js';

const JOB = `750${'0'.repeat(11)}1AAA`;
const OTHER = `750${'0'.repeat(11)}2AAA`;
const AT = '2026-12-05T13:36:48.904Z';

/** A job of 250 tasks, read back as `read`. */
const job = (read: JobAnswered['read'], answered = false): JobAnswered => ({
  job: JOB,
  objectApiName: 'Task',
  rows: 250,
  at: AT,
  read,
  answered,
});
const unread = job({ state: 'unread', reason: 'NOT_FOUND: The requested resource does not exist' });

/** Stop at `process.exit`, with what stderr said. */
function stubExit(): { stderr: () => string } {
  let said = '';
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    said += chunk;
    return true;
  }) as never);
  return { stderr: () => said };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the jobs a removal’s line accepts', () => {
  it('reads each --accept-unread-job, once, and nothing when none is given', () => {
    expect(
      acceptedJobArgsOf([
        '--accept-unread-job',
        JOB,
        '--accept-unread-job',
        OTHER,
        '--accept-unread-job',
        JOB,
      ]),
    ).toEqual({ acceptUnreadJobs: [JOB, OTHER] });
    expect(acceptedJobArgsOf(['--sweep-list'])).toEqual({});
  });

  it('refuses a value that is no job’s id, and the flag beside --preview, which reads no job', () => {
    const exit = stubExit();

    expect(() => acceptedJobArgsOf(['--accept-unread-job', '001000000000001AAA'])).toThrow(
      'exit 2',
    );
    expect(() => acceptedJobArgsOf(['--accept-unread-job'])).toThrow('exit 2');
    expect(() => acceptedJobArgsOf(['--preview', '--accept-unread-job', JOB])).toThrow('exit 2');
    expect(() => acceptedJobArgsOf(['--sweep-list', '--accept-unread-job', JOB])).toThrow('exit 2');

    expect(exit.stderr()).toContain(
      '--accept-unread-job takes the id of a Bulk API job, 750…, not "001000000000001AAA".',
    );
    expect(exit.stderr()).toContain(
      '--preview reads no job back, and --accept-unread-job settles one: give it to the removal.',
    );
    // Settled before the listing read, the job's object was looked at no more.
    expect(exit.stderr()).toContain(
      '--sweep-list shows what is left of a job, and --accept-unread-job settles it: list ' +
        'first, then give --accept-unread-job to the removal.',
    );
  });

  it('refuses a job the run’s file does not name as unanswered, or a run taken back from its summary', () => {
    const exit = stubExit();
    const run = { jobs: [{ objectApiName: 'Task', rows: 250, at: AT, job: JOB }] };

    expect(refuseJobsNotNamed(undefined, run, false)).toBeUndefined();
    expect(refuseJobsNotNamed([JOB], run, true)).toBeUndefined();
    expect(() => refuseJobsNotNamed([OTHER], run, true)).toThrow('exit 2');
    expect(() => refuseJobsNotNamed([JOB], run, false)).toThrow('exit 2');

    expect(exit.stderr()).toContain(
      `--accept-unread-job ${OTHER}: the run's file names no Bulk API job of that id that no ` +
        `line of it answers (it names ${JOB}).`,
    );
    expect(exit.stderr()).toContain('a removal from its summary reads none');
  });
});

describe('settling a job at the person’s word', () => {
  let dir: string;
  let file: string;
  let runs: SyncRunCreations;
  const said: string[] = [];
  /** The removal refused: thrown, as the command's exit would end it. */
  const refuse = (refused: { code: string; message: string }): never => {
    throw Object.assign(new Error(refused.message), { code: refused.code });
  };
  /** The org's clock reads `at`, this machine's level with it. */
  const input = (at: number, over: Partial<Parameters<typeof acceptUnreadJobs>[0]> = {}) => ({
    accepted: [JOB],
    jobs: [unread],
    runs,
    runId: 'run',
    serverTime: async () => new Date(at).toISOString(),
    say: (line: string) => said.push(line),
    refuse,
    now: () => new Date(at),
    ...over,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'accept-job-'));
    runs = nodeSyncRunCreations(dir);
    file = runs.pathOf('run');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ run: { runId: 'run' } })}\n`);
    said.length = 0;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('marks the job settled by the person past its priced end, its answer none created', async () => {
    const later = jobPricedEnd(unread) + 1_000;

    const jobs = await acceptUnreadJobs(input(later));

    expect(jobs).toEqual([{ ...unread, answered: true, settled: 'accepted' }]);
    expect(said).toEqual([
      `  Bulk API job ${JOB} of 250 Task row(s), not read back, is settled as you accepted ` +
        '(--accept-unread-job): what it may have written stays in the org, in no file, and no ' +
        'removal names it again',
    ]);
    expect(JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1) ?? '')).toEqual({
      object: 'Task',
      created: [],
      at: AT,
      job: JOB,
      readBack: true,
      settledBy: 'accepted',
      settledAt: new Date(later).toISOString(),
    });
  });

  it('refuses it before its priced end, rounded up to the minute, writing nothing', async () => {
    // A second before the minute it is priced to end by: said that minute, not the one before.
    const end = jobPricedEnd(unread);
    const before = readFileSync(file, 'utf8');

    await expect(acceptUnreadJobs(input(end - 1_000))).rejects.toMatchObject({
      code: 'UNREAD_JOB_NOT_ENDED',
      message:
        `--accept-unread-job ${JOB}: the job is priced to end by ` +
        `${new Date(end).toISOString().slice(11, 16)} UTC on the org's clock, and it is ` +
        `${new Date(end - 1_000).toISOString().slice(11, 16)} UTC there: give it from then. ` +
        'Nothing was deleted.',
    });
    expect(readFileSync(file, 'utf8')).toBe(before);
    // At that minute, accepted.
    expect((await acceptUnreadJobs(input(end)))[0]?.settled).toBe('accepted');
  });

  it('refuses it when the org’s clock cannot be read', async () => {
    await expect(
      acceptUnreadJobs(
        input(jobPricedEnd(unread) + 60_000, {
          serverTime: async () => {
            throw new Error('ECONNRESET');
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'UNREAD_JOB_NOT_ENDED' });
  });

  it('refuses a job whose line names no date it went: no threshold holds it', async () => {
    const undated = { ...unread, at: 'not a date' };

    await expect(
      acceptUnreadJobs(input(Date.parse(AT) + 3_600_000, { jobs: [undated] })),
    ).rejects.toMatchObject({
      code: 'UNREAD_JOB_NOT_ENDED',
      message:
        `--accept-unread-job ${JOB}: the job's line names no date it went, and whether it is ` +
        'past the time it is priced to end cannot be told. Nothing was deleted.',
    });
  });

  it('holds the job to the clock it was given, the time it says on that same clock', async () => {
    // The org's clock thirty seconds ahead: the threshold and the time said are both the org's.
    const end = jobPricedEnd(unread, 30_000);
    const clock = { now: end - 5_000, ahead: 30_000 };

    await expect(
      acceptUnreadJobs(
        input(end - 5_000 - 30_000, {
          clock,
          serverTime: async () => {
            throw new Error('the clock given is read, not this one');
          },
        }),
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        `priced to end by ${new Date(end).toISOString().slice(11, 16)} UTC on the org's clock, ` +
          `and it is ${new Date(end - 5_000).toISOString().slice(11, 16)} UTC there`,
      ) as string,
    });
  });

  it('takes nothing of a job the org answered for, and says so', async () => {
    const running = job({ state: 'running', openUntil: '2026-12-05T14:36:48.000Z' });

    const jobs = await acceptUnreadJobs(input(Date.parse(AT) + 3_600_000, { jobs: [running] }));

    expect(jobs).toEqual([running]);
    expect(said).toEqual([
      `  Bulk API job ${JOB} (Task): the org answered for it (running): it is read, and ` +
        '--accept-unread-job settles nothing of it',
    ]);
  });

  it('keeps its mark, and the line the store writes meanwhile, each whole: the mark goes through the store', async () => {
    // A store whose writes to a run's file take a while, as a slow disk's
    // do: read, then written whole. A mark written beside them, by a write of
    // its own, was lost under the store's line, or lost it.
    const slow = new SyncRunCreations({
      storagePath: dir,
      readFile: (path) => readFile(path, 'utf8'),
      writeFile: (path, content) => writeFile(path, content),
      appendFile: async (path, content) => {
        const before = await readFile(path, 'utf8').catch(() => '');
        await new Promise((resolve) => setTimeout(resolve, 30));
        await writeFile(path, before + content);
      },
      rename: (from, to) => rename(from, to),
      mkdir: async () => undefined,
      rm: (path) => rm(path, { force: true }),
      listFiles: async () => [],
    });
    const later = jobPricedEnd(unread) + 1_000;

    const [settledCall, jobs] = await Promise.all([
      slow.settleInFlight('run', { objectApiName: 'Contact', at: AT }, 'sweep', AT),
      acceptUnreadJobs(input(later, { runs: slow })),
    ]);

    expect(settledCall).toBe(true);
    expect(jobs[0]?.settled).toBe('accepted');
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual([
      { run: { runId: 'run' } },
      { callSettled: expect.objectContaining({ object: 'Contact', by: 'sweep' }) },
      expect.objectContaining({ job: JOB, settledBy: 'accepted' }),
    ]);
  });

  it('says the mark could not be kept when the run’s file is gone, the job named again', async () => {
    rmSync(file);

    const jobs = await acceptUnreadJobs(input(jobPricedEnd(unread) + 1_000));

    expect(jobs).toEqual([unread]);
    expect(said[0]).toContain("you accepted it, but the run's file could not take the mark");
  });
});
