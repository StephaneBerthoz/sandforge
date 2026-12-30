import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkpointRefusalWords,
  type CheckpointRefusal,
  type OrgCheckpoint,
} from '@sandforge/shared';

import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { CallsOut, type CallerKind, type CallGoing } from '../sync/callsOut.js';
import { settleUnreadJobs } from '../sync/settledJobs.js';
import { runsUnderway, type RewindTakes } from './runsUnderway.js';

const ORG = '00D000000000001AAA';
const JOB = '750000000000001AAA';
const SENT = Date.parse('2026-10-22T15:00:00.000Z');
/** How far ahead of this machine's clock the org's stands. */
const AHEAD = 90_000;
const MINUTE = 60_000;

const held = (...names: string[]): Pick<OrgCheckpoint, 'objects'> => ({
  objects: names.map((objectApiName) => ({ objectApiName })) as OrgCheckpoint['objects'],
});
const TAKES: RewindTakes = {
  checkpoint: held('Account', 'Contact'),
  bodies: new Map([
    ['Contact', { fields: [{ name: 'AccountId', referenceTo: ['Account'] }, { name: 'Email' }] }],
    ['Account', { fields: [{ name: 'OwnerId', referenceTo: ['User'] }] }],
  ]),
};

/** What a page is told of a refusal, sentence by sentence. */
const keysOf = (refusal: CheckpointRefusal | undefined): string[] | undefined =>
  checkpointRefusalWords(refusal?.message ?? '')?.map(({ key }) => key);
/** The same of each call its first sentence names. */
const callsSaidIn = (refusal: CheckpointRefusal | undefined): string[] => {
  const calls = checkpointRefusalWords(refusal?.message ?? '')?.[0].params.calls;
  return typeof calls === 'object' ? calls.map(({ key }) => key) : [];
};

describe('runsUnderway', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-runs-underway-'));
    vi.useFakeTimers({ now: SENT, toFake: ['Date'] });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A run killed during a call. */
  const killed = (by: CallerKind, call: Partial<CallGoing> = {}, job?: string): void => {
    const run = new CallsOut({ orgId: ORG, runId: `${by}-1`, by }, { dir });
    const going = { doing: 'update', objectApiName: 'Contact', rows: 200, ...call } as const;
    run.goes(going);
    if (job !== undefined) run.opened(going.objectApiName, job);
  };
  const serverTime = vi.fn(async () => new Date(Date.now() + AHEAD).toISOString());
  /** The guard, `after` the call went, on a read of the org begun `readAfter` it. */
  const asked = (
    after: number,
    more: { readAfter?: number; takes?: RewindTakes; state?: string | Error; act?: 'undo' } = {},
  ): ReturnType<typeof runsUnderway> => {
    vi.setSystemTime(SENT + after);
    serverTime.mockClear();
    return runsUnderway({
      organizationId: ORG,
      orgName: 'DEV-ED',
      org: {
        serverTime,
        ingestJobs: {
          bulk2: {
            job: () => ({
              check: async () => {
                if (more.state instanceof Error) throw more.state;
                return {
                  id: JOB,
                  state: more.state ?? 'InProgress',
                  createdDate: new Date(SENT + AHEAD).toISOString(),
                  systemModstamp: new Date(SENT + AHEAD + 20 * MINUTE).toISOString(),
                };
              },
              abort: async () => expect.unreachable('another run’s job is not ended here'),
              getSuccessfulResults: async () => [],
            }),
          },
        } as never,
      },
      readAt: new Date(SENT + AHEAD + (more.readAfter ?? after)).toISOString(),
      ...(more.act ? { act: more.act } : {}),
      nothingDone: 'No record was written.',
      takes: more.takes ?? TAKES,
      notes: { dir },
    });
  };

  it('refuses until ten minutes after a killed Sync’s call went, by the org’s clock, and names when', async () => {
    killed('sync');

    const refused = await asked(4 * MINUTE);
    expect(refused).toEqual([
      {
        code: 'RUN_WRITING',
        message:
          'DEV-ED has not answered every call of the runs of SandForge that wrote to it, and may ' +
          'still be running them: a Sync, 200 Contact record(s): their update got no answer: the ' +
          'org may still be running it, which Salesforce lets last ten minutes at most, and what ' +
          'it writes would come after this read: ask again from 2026-10-22T15:10:00Z, in about 6 ' +
          'minute(s). Rewound now, what they write would come after the rewind. No record was ' +
          'written.',
        retryAt: '2026-10-22T15:10:00Z',
      },
    ]);
    // Every word of it known to the page, which says it in its own language.
    expect(checkpointRefusalWords(refused[0].message)).toEqual([
      {
        key: 'checkpoint.refused.underway.runsRewind',
        params: {
          org: 'DEV-ED',
          calls: [
            {
              key: 'common.callsRunning.ofRun',
              params: {
                run: [{ key: 'common.callsRunning.by.sync', params: {} }],
                call: [
                  {
                    key: 'common.callsRunning.noAnswer',
                    params: {
                      count: 200,
                      apiName: 'Contact',
                      until: '2026-10-22T15:10:00Z',
                      minutes: 6,
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      { key: 'checkpoint.refused.nothing.written', params: {} },
    ]);
    expect(await asked(10 * MINUTE)).toEqual([]);
  });

  it('refuses a read of the org made before the call was over, though it is by now', async () => {
    killed('empty', { doing: 'delete' });
    const [refusal] = await asked(15 * MINUTE, { readAfter: 4 * MINUTE });

    expect(refusal?.message).toMatch(
      /^A run of SandForge got no answer for a call that may have written after DEV-ED was read\. Rewind again: .* No record was written\.$/,
    );
    expect(refusal).not.toHaveProperty('retryAt');
    expect(keysOf(refusal)).toEqual([
      'checkpoint.refused.underway.runLate',
      'checkpoint.refused.nothing.written',
    ]);
  });

  it('waits for the last of several runs, each named', async () => {
    killed('masking');
    vi.setSystemTime(SENT + 3 * MINUTE);
    killed('empty', { doing: 'delete', objectApiName: 'Account', rows: 1_200 });

    const [refusal, ...others] = await asked(5 * MINUTE);
    expect(others).toEqual([]);
    expect(refusal?.message).toContain('a masking, 200 Contact record(s): ');
    expect(refusal?.message).toContain('an emptying, 1,200 Account record(s): their delete got');
    expect(refusal?.retryAt).toBe('2026-10-22T15:13:00Z');
    expect(callsSaidIn(refusal)).toEqual([
      'common.callsRunning.ofRun',
      'common.callsRunning.ofRun',
    ]);
  });

  it('refuses an undo the same way', async () => {
    killed('seed');

    const [refusal] = await asked(4 * MINUTE, { act: 'undo' });
    expect(refusal?.message).toContain('Undone now, what they write would come after the undo.');
    expect(keysOf(refusal)).toEqual([
      'checkpoint.refused.underway.runsUndo',
      'checkpoint.refused.nothing.written',
    ]);
  });

  it('waits for a Bulk API job as long as the org runs it, then for a read made after its end', async () => {
    killed('sync', { doing: 'insert', rows: 9_000 }, JOB);

    const [refusal] = await asked(15 * MINUTE);
    expect(refusal?.message).toContain(`Bulk API job ${JOB} is still writing them`);
    expect(refusal).not.toHaveProperty('retryAt');

    const [late] = await asked(25 * MINUTE, { state: 'JobComplete', readAfter: 15 * MINUTE });
    expect(late?.message).toContain('Rewind again: it is read again first');
    expect(await asked(25 * MINUTE, { state: 'JobComplete' })).toEqual([]);
  });

  it('waits no longer than its priced end for a job the org says it does not hold, then for a read made after it', async () => {
    killed('sync', { rows: 250 }, JOB);
    const state = Object.assign(new Error('no such job'), { errorCode: 'NOT_FOUND' });

    const [early, ...others] = await asked(MINUTE, { state });
    expect(others).toEqual([]);
    expect(early).toMatchObject({ code: 'RUN_WRITING', retryAt: '2026-10-22T15:01:30Z' });
    expect(early).not.toHaveProperty('unreadJobs');
    expect(callsSaidIn(early)).toEqual(['common.callsRunning.ofRun']);

    const [late] = await asked(3 * MINUTE, { state, readAfter: MINUTE });
    expect(late?.message).toContain('Rewind again: it is read again first');
    expect(await asked(3 * MINUTE, { state })).toEqual([]);
  });

  it('names a job the org cannot be asked about, and goes on once a person said it has ended', async () => {
    killed('sync', { rows: 250 }, JOB);
    const state = new Error('connect ETIMEDOUT');

    expect(await asked(3 * MINUTE, { state })).toEqual([
      expect.objectContaining({
        code: 'RUN_WRITING',
        message: expect.stringContaining('could not be read back (connect ETIMEDOUT)'),
        unreadJobs: [JOB],
      }),
    ]);

    await settleUnreadJobs([JOB], {
      bulk2: { job: () => ({ check: () => Promise.reject(state) }) },
    } as unknown as IngestJobReading);
    expect(await asked(3 * MINUTE, { state })).toEqual([]);
    // What the org answers of it is read all the same.
    expect(await asked(3 * MINUTE)).toHaveLength(1);
  });

  it('lets go, after its hour, of a job no one closed', async () => {
    killed('sync', { doing: 'insert' }, JOB);
    expect(await asked(30 * MINUTE, { state: 'Open' })).toEqual([
      expect.objectContaining({ retryAt: new Date(SENT + AHEAD + 60 * MINUTE).toISOString() }),
    ]);
    expect(await asked(62 * MINUTE, { state: 'Open' })).toEqual([]);
  });

  it('waits for no call of an object it does not take, and asks the org nothing then', async () => {
    killed('sync', { objectApiName: 'Lead' });
    killed('sync', { objectApiName: 'User' });
    expect(await asked(MINUTE)).toEqual([]);
    expect(serverTime).not.toHaveBeenCalled();

    // Asked for its contacts alone, it takes no account: an update of one is none of its own.
    killed('seed', { objectApiName: 'Account' });
    expect(await asked(MINUTE, { takes: { ...TAKES, objects: ['Contact'] } })).toEqual([]);
    expect(await asked(MINUTE)).toHaveLength(1);
  });

  it('waits for a delete of the records those it takes hang from, which takes them along', async () => {
    killed('sync', { objectApiName: 'Account', doing: 'delete', rows: 1 });
    expect(await asked(MINUTE, { takes: { ...TAKES, objects: ['Contact'] } })).toHaveLength(1);
  });

  it('waits for the files a checkpoint of files holds, and for a call whose note does not read', async () => {
    killed('sync', { objectApiName: 'ContentVersion', doing: 'insert' });
    const files = { ...TAKES.checkpoint, files: {} } as RewindTakes['checkpoint'];
    expect(await asked(MINUTE)).toEqual([]);
    expect(await asked(MINUTE, { takes: { ...TAKES, checkpoint: files } })).toHaveLength(1);
    expect(
      await asked(MINUTE, { takes: { ...TAKES, checkpoint: files, objects: ['Contact'] } }),
    ).toEqual([]);

    const [name] = readdirSync(dir);
    writeFileSync(join(dir, name), 'not a note');
    const [refusal] = await asked(MINUTE);
    expect(refusal?.message).toContain('a run whose note does not read (');
    expect(callsSaidIn(refusal)).toEqual(['common.callsRunning.noteUnread']);
  });
});
