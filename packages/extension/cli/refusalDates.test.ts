import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  callEndsWords,
  comeBackAt,
  mayStillRunWords,
  withComeBack,
} from '../src/core/common/callStillRunning.js';
import { sendHandlerError } from '../src/bridge/handlers/HandlerTypes.js';
import { callsUnderwayWords, waitForCallsWords } from '../src/modules/forge/callsUnderway.js';
import { jobsStillWritingWords } from '../src/modules/forge/jobsUnderway.js';
import { readUnansweredCalls } from '../src/modules/sync/unansweredCalls.js';
import { failureAnswer } from './jsonFailure.js';
import {
  refusedJson,
  refusedLine,
  refusedRemovalSummary,
  refusedSummary,
  wouldBeRefusedJson,
} from './runRefused.js';

/*
 * A refusal that waiting ends says when to come back: to a person in its
 * sentence, to a script in `retryAt`. A restore of DataOps gave the date in
 * the sentence alone, where a rewind gave both. What reads the date from the
 * words (`comeBackAt`) is held here to each sentence that gives one, and each
 * place a refusal leaves by to giving it.
 */

const AT = '2026-12-29T11:17:57Z';
const LATER = '2026-12-30T09:00:00Z';
const SENT = '2026-12-29T11:07:57.000Z';
const NOW = Date.parse('2026-12-29T11:10:57.000Z');

/** The words of a call an org may still run, and of a job it holds in `state`. */
async function unanswered(job?: Record<string, unknown> | Error): Promise<string> {
  const { running } = await readUnansweredCalls(
    [
      {
        objectApiName: 'Contact',
        ids: ['003000000000001AAA'],
        at: SENT,
        ...(job ? { job: '750000000000001AAA' } : {}),
      },
    ],
    'update',
    {
      serverTime: async () => new Date(NOW).toISOString(),
      ...(job
        ? {
            ingestJobs: {
              job: () => ({
                check: async () => {
                  if (job instanceof Error) throw job;
                  return job;
                },
              }),
            } as never,
          }
        : {}),
    },
    { now: () => NOW, leaveOpen: true },
  );
  return running.map(({ why }) => why).join('. ');
}

const call = { objectApiName: 'Contact', rows: 10, sentAt: SENT, until: AT, leftMs: 420_000 };
const job = { objectApiName: 'Contact', jobId: '750000000000001AAA', rows: 10 };

describe('the date a refusal gives to come back at', () => {
  it.each<[string, () => string | Promise<string>, string]>([
    ['a call', () => mayStillRunWords(AT, 420_000), AT],
    ['a call, its end alone', () => `Rewind again from ${callEndsWords(AT, 420_000)}`, AT],
    ['a call of a rewind', () => unanswered(), AT],
    [
      'the calls of a clone taken up',
      () => waitForCallsWords([call], 'TGT', 'Run the same --resume again'),
      AT,
    ],
    [
      'the calls of a clone removed',
      () => callsUnderwayWords([call], 'TGT', 'run this line again', NOW).join(' '),
      AT,
    ],
    [
      'an open job of a clone',
      () =>
        jobsStillWritingWords(
          [{ ...job, state: 'Open', openUntil: AT }],
          'run the removal again',
        ).join(' '),
      AT,
    ],
    [
      'a job the org says it does not hold',
      () =>
        jobsStillWritingWords(
          [{ ...job, notRead: 'gone', retryAt: AT, settled: true }],
          'run the removal again',
        ).join(' '),
      AT,
    ],
    [
      'a job the org will not say',
      () =>
        jobsStillWritingWords(
          [{ ...job, notRead: 'no right', retryAt: LATER }],
          'run the removal again',
        ).join(' '),
      LATER,
    ],
    [
      'two calls, the last of them',
      () => `1 Contact record(s): ask again from ${AT}. 1 Case record(s): ask again from ${LATER}`,
      LATER,
    ],
    [
      'a lock left behind',
      () =>
        'a lock its process could not remove holds until that process has ended, ' +
        `${AT} at the latest. Run again in a moment.`,
      AT,
    ],
  ])('is read from the words of %s', async (_of, words, at) => {
    expect(comeBackAt(await words())).toBe(at);
  });

  it('is none of the other dates a refusal names', () => {
    for (const words of [
      `The checkpoint was taken at ${AT} and kept until ${LATER}: it is gone.`,
      `Plan "p1" holds until ${AT}, and no run of it wrote.`,
      `The org was refreshed at ${AT}, after the run.`,
      'Ask again once the job has ended.',
    ]) {
      expect(comeBackAt(words)).toBeUndefined();
      expect(withComeBack({ code: 'GONE', message: words })).toEqual({
        code: 'GONE',
        message: words,
      });
    }
  });

  it('is the last of the one a refusal holds and of those its words name', () => {
    const message = `Ask again once the org answers for it, or from ${LATER}, when it is over.`;
    expect(withComeBack({ message, retryAt: AT }).retryAt).toBe(LATER);
    expect(withComeBack({ message: 'Wait.', retryAt: AT }).retryAt).toBe(AT);
    expect(withComeBack({ message: `Again from ${AT}.`, retryAt: LATER }).retryAt).toBe(LATER);
  });

  it('goes with a refusal by each way it leaves: the JSON of a run, of a removal, of a dry run, of a failure, and the page', () => {
    const refusal = { code: 'CALL_UNDERWAY', message: `Ask again from ${AT}, once it is over.` };
    const run = { tool: 'sandforge-x', target: 'ORG', elapsedMs: 1 };
    expect(refusedJson([refusal, refusal])).toMatchObject({
      refused: { retryAt: AT },
      alsoRefused: [{ retryAt: AT }],
    });
    expect(JSON.parse(refusedSummary(run, refusal, [refusal]))).toMatchObject({
      refused: { retryAt: AT },
      alsoRefused: [{ retryAt: AT }],
    });
    expect(
      JSON.parse(refusedRemovalSummary({ ...run, summary: 'run.json' }, refusal)),
    ).toMatchObject({ refused: { retryAt: AT } });
    expect(wouldBeRefusedJson([refusal])).toMatchObject({ retryAt: AT });
    expect(wouldBeRefusedJson([{ code: 'OTHER', message: 'No.' }])).not.toHaveProperty('retryAt');
    expect(
      failureAnswer({ tool: 'sandforge-x', exitCode: 1, stderr: `${refusedLine(refusal)}\n` }),
    ).toMatchObject({ refused: { code: 'CALL_UNDERWAY', retryAt: AT } });

    const postToWebview = vi.fn();
    sendHandlerError(
      { log: vi.fn(), broker: { postToWebview }, nextId: () => 'm-1' } as never,
      'dataops:rollback',
      'dataops:error',
      { id: 'r-1' } as never,
      new Error(refusal.message),
      { code: 'RESTORE_CALL_UNDERWAY' },
    );
    expect(postToWebview.mock.calls[0]?.[0]).toMatchObject({ payload: { retryAt: AT } });
  });

  /**
   * Each source that writes such a date in words: read above, by the sentence
   * it makes or by those it makes them with, or no refusal, with what it is.
   */
  const SAID_IN: Readonly<Record<string, string>> = {
    'src/core/common/callStillRunning.ts': 'read above',
    'src/modules/sync/unansweredCalls.ts': 'read above',
    'src/modules/forge/callsUnderway.ts': 'read above',
    'src/modules/forge/jobsUnderway.ts': 'read above',
    'src/modules/forge/AutomationMuteLease.ts': 'read above: a lock left behind',
    'src/modules/checkpoint/remakingUnderway.ts': 'read above: "again from", a call’s end',
    'src/modules/frozendataset/loadCallWord.ts': 'a call’s words, read above',
    'src/modules/frozendataset/loadCallSettle.ts': 'a call’s words, read above',
    'src/modules/sync/inFlightCall.ts': 'a call’s words, read above',
    'cli/frozenInFlight.ts': 'a call’s words, read above',
    'cli/wordBeforeCallEnds.ts': 'a call’s words, read above',
    'cli/sandforge-clone.ts': 'the --resume of a clone: "again from", read above',
    'cli/mcpClonePlanRuns.ts': 'the way on beside a refusal, made of its retryAt',
    'cli/clone/callsBeforeResume.ts': 'a line said as a resume waits, before any refusal',
    'src/modules/forge/ForgeInFlight.ts': 'the lines of what a run left under way, no refusal',
    'src/modules/sync/inFlightJob.ts': 'a line of the log, no refusal',
  };

  it('is written in words by no source these tests do not know', () => {
    const root = join(__dirname, '..');
    const sources = ['src', 'cli'].flatMap((folder) =>
      readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts') && !/\.(?:test|fixtures)\.ts$/.test(name))
        .map((name) => join(root, folder, name)),
    );
    const DATED =
      /\b(?:callEndsWords|mayStillRunWords)\(|\b(?:from|ended by|holds until) \$\{[^}]*(?:retryAt|[uU]ntil|endsAt)\b/;
    const dated = sources
      .filter((path) => DATED.test(readFileSync(path, 'utf8')))
      .map((path) => relative(root, path).split(sep).join('/'))
      .sort();
    expect(dated).toEqual(Object.keys(SAID_IN).sort());
  });
});
