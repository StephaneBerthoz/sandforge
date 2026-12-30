import { describe, expect, it } from 'vitest';
import type { JobAnswered } from '../src/modules/sync/inFlightJob.js';
import { minuteOf } from './inFlightCall.js';
import { jobPricedEnd } from '../src/modules/sync/jobPricedEnd.js';
import { jobLines, jobsUnanswered, hourOf, jobsJson } from './jobLines.js';

const JOB = `750${'0'.repeat(11)}1AAA`;
const AT = '2026-12-05T13:36:48.904Z';

/** A job of Task read back as `read`, its answer kept in the run's file or not. */
const job = (read: JobAnswered['read'], answered: boolean): JobAnswered => ({
  job: JOB,
  objectApiName: 'Task',
  rows: 250,
  at: AT,
  read,
  answered,
});

describe('jobLines', () => {
  it('says a job left open within its hour of grace is open and never closed, and from when the next removal ends it', () => {
    expect(
      jobLines([job({ state: 'running', openUntil: '2026-12-05T14:36:48.000Z' }, false)], 'TGT'),
    ).toEqual([
      `  Bulk API job ${JOB} (Task): open, never closed: it writes nothing unless it is ` +
        'closed; from 14:36 UTC the next --remove ends it',
    ]);
  });

  it('says a job the org processes still running, what it creates staying until the next removal', () => {
    expect(jobLines([job({ state: 'running' }, false)], 'TGT')).toEqual([
      `  Bulk API job ${JOB} (Task): still running in TGT: what it creates stays, and the next ` +
        '--remove of the run reads it again',
    ]);
  });

  it('says what an ended job created is removed with the rest only once the run’s file holds it', () => {
    const ended = { state: 'ended' as const, created: ['00T000000000001AAA'] };
    expect(jobLines([job(ended, true), job(ended, false)], 'TGT')).toEqual([
      `  Bulk API job ${JOB} (Task): the run's file holds no answer of it; it ended in TGT, and ` +
        'the 1 record(s) it created are deleted with the rest',
      `  Bulk API job ${JOB} (Task): it ended in TGT with 1 record(s) created, but the run's ` +
        'file could not take them: they stay, and the next --remove of the run reads it again',
    ]);
  });

  it('says what an ended job created stays where the org takes no delete', () => {
    const ended = { state: 'ended' as const, created: ['00T000000000001AAA'] };
    expect(jobLines([job(ended, true)], 'PROD', { noDelete: true })).toEqual([
      `  Bulk API job ${JOB} (Task): the run's file holds no answer of it; it ended in PROD, and ` +
        'the 1 record(s) it created stay, now in that file: no command deletes them there',
    ]);
  });

  it('says a job never closed wrote nothing, and of one that could not be read back why, and what settles it', () => {
    expect(
      jobLines(
        [
          job({ state: 'never-closed' }, true),
          job({ state: 'unread', reason: 'INVALIDJOB' }, false),
        ],
        'TGT',
      ),
    ).toEqual([
      `  Bulk API job ${JOB} (Task): never closed, it wrote nothing`,
      // A run killed: swept from its first write to a minute after its last.
      `  Bulk API job ${JOB} (Task): could not be read back (INVALIDJOB): what it created ` +
        `stays, in no file. It went 2026-12-05 13:36 UTC by this machine's clock; --sweep-list ` +
        "shows what the run's user created on Task in the run's window, from its first write to " +
        'a minute after its last: it cannot see a record the job dated later, nor one created ' +
        'since a removal of the run began. Once you are sure nothing of it is left, ' +
        `--accept-unread-job ${JOB} settles it: it is priced to have ended since ` +
        `${minuteOf(jobPricedEnd({ at: AT, rows: 250 }))} by this machine's clock`,
    ]);
  });
});

describe('the line of a job the org can no longer be asked about', () => {
  const unread = job({ state: 'unread', reason: 'NOT_FOUND' }, false);
  const records = [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }];
  const ended = { end: { at: AT, status: 'failure' as const } };

  it('says of a run that ended the window of its records, which may end before the job went', () => {
    const [line] = jobLines([unread], 'TGT', { run: { ...ended, created: records } });

    expect(line).toContain(
      "--sweep-list shows what the run's user created on Task in the window of the run's " +
        'records, which ends a minute after the last of them and may end before the job went: ' +
        'it cannot see a record the job dated later',
    );
    expect(line).toContain("It went 2026-12-05 13:36 UTC by this machine's clock");
  });

  it('says of a run that ended with no record of its own that --sweep-list has no window', () => {
    const [line] = jobLines([unread], 'TGT', { run: { ...ended, created: [] } });

    expect(line).toContain(
      '--sweep-list has no window to look in: the run ended with no record of its own to date it.',
    );
  });

  it('says from when, on the org’s clock once read, before the time the job is priced to end', () => {
    // The org's clock two minutes ahead, read just after the job went.
    const clock = { now: Date.parse(AT) + 10_000 + 120_000, ahead: 120_000 };
    const [line] = jobLines([unread], 'TGT', { run: { created: [] }, clock });

    expect(line).toContain(
      `--accept-unread-job ${JOB} settles it from ` +
        `${hourOf(jobPricedEnd({ at: AT, rows: 250 }, 120_000))} on the org's clock, when it is ` +
        'priced to have ended',
    );
  });

  it('says it cannot be settled when its line names no date it went', () => {
    const [line] = jobLines([{ ...unread, at: 'not a date' }], 'TGT');

    expect(line).toContain(
      '--accept-unread-job cannot settle it: its line names no date it went, and when it is ' +
        'priced to end cannot be told',
    );
  });
});

describe('jobsUnanswered', () => {
  it('names each job the run’s file still holds no answer of, an open one with when its grace ends', () => {
    const answered = [
      job({ state: 'running', openUntil: '2026-12-05T14:36:48.000Z' }, false),
      job({ state: 'running' }, false),
      job({ state: 'unread', reason: 'INVALIDJOB' }, false),
      job({ state: 'ended', created: [] }, true),
      job({ state: 'never-closed' }, true),
    ];

    // As audit --left names a job, its rows and when it went, with what reading it back said.
    const named = { job: JOB, objectApiName: 'Task', rows: 250, at: AT };
    expect(jobsUnanswered(answered)).toEqual([
      { ...named, state: 'open', openUntil: '2026-12-05T14:36:48.000Z' },
      { ...named, state: 'running' },
      { ...named, state: 'unread' },
    ]);
    expect(jobsJson(answered).jobsUnanswered).toHaveLength(3);
  });

  it('names under unreadJobs those a person’s word settles, beside the ones the run deleted or wrote over with', () => {
    const answered = [
      job({ state: 'running' }, false),
      job({ state: 'unread', reason: 'INVALIDJOB' }, false),
    ];
    const OTHER = '750000000000009AAA';

    expect(jobsJson(answered).unreadJobs).toEqual([JOB]);
    expect(jobsJson(answered, { unreadJobs: [OTHER, JOB] }).unreadJobs).toEqual([JOB, OTHER]);
    expect(jobsJson([], { unreadJobs: [OTHER] })).toEqual({ unreadJobs: [OTHER] });
    expect(jobsJson([job({ state: 'running' }, false)], {})).not.toHaveProperty('unreadJobs');
  });

  it('names under jobsSettled a job the person settled, apart from those still unanswered', () => {
    expect(
      jobsJson([{ ...job({ state: 'unread', reason: 'NOT_FOUND' }, true), settled: 'accepted' }]),
    ).toEqual({
      jobsSettled: [{ job: JOB, objectApiName: 'Task', rows: 250, at: AT, by: 'accepted' }],
    });
  });

  it('gives no key once every job is answered', () => {
    expect(jobsJson([job({ state: 'never-closed' }, true)])).toEqual({});
    expect(jobsJson([])).toEqual({});
  });
});
