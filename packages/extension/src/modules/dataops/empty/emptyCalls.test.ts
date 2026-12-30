import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sendUntilAnswered } from '../../../core/engine/sameSentTwice.js';
import type { BulkDeleteAnswer } from '../../../core/removal/deleteRecords.js';
import { CallsOut, callsOutIn } from '../../sync/callsOut.js';
import type { UnansweredCall } from '../../sync/unansweredCalls.js';
import { callsUnderway, JournaledCalls, namedDeletes } from './emptyCalls.js';
import {
  EmptyJournalStore,
  IDS_PER_LINE,
  newEmptyRunId,
  type EmptyJournal,
} from './emptyJournal.js';

const ORG = '00D000000000001AAA';
const JOB = '750000000000001AAA';
const AT = new Date('2026-11-12T10:00:00.000Z');
const id = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

let root: string;
let journal: EmptyJournal;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'sandforge-empty-calls-'));
  journal = await new EmptyJournalStore(root).begin(ORG, {
    runId: newEmptyRunId(AT),
    orgName: 'dev',
    startedAt: AT.toISOString(),
    readAt: AT.toISOString(),
    previewId: 'ep-1',
    mode: 'objects',
    deleteMode: 'recycle',
    request: { mode: 'objects', objects: ['Contact'] },
    passes: [{ objectApiName: 'Contact' }],
    toDraftAlong: [],
    beforeParent: [],
  });
  await journal.attempt(false, AT);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** What the journal says of its calls, read from its first line. */
async function read(): Promise<{ left: UnansweredCall[]; withoutAnswer: UnansweredCall[] }> {
  const calls = new JournaledCalls();
  for await (const line of journal.lines()) calls.read(line);
  return { left: calls.left(), withoutAnswer: calls.withoutAnswer() };
}

/** The org's deletes, as `send` answers a job, named in the journal. */
function deletes(send: (opened?: (job: string) => Promise<void>) => Promise<BulkDeleteAnswer>) {
  const onBroken = vi.fn();
  const org = namedDeletes(
    {
      query: vi.fn(),
      update: vi.fn(),
      destroy: vi.fn(async () => []),
      bulkDestroy: (_object, _ids, _signal, opened) => send(opened),
    },
    { write: (object, call) => journal.call(object, call), now: () => AT, onBroken },
  );
  return { org, onBroken };
}

describe('the calls a journal names', () => {
  it('lets an update through with the date it is held to', async () => {
    const update = vi.fn(async () => []);
    const org = namedDeletes(
      { query: vi.fn(), update, destroy: vi.fn(async () => []) },
      { write: async () => undefined, now: () => AT, onBroken: vi.fn() },
    );
    const sent = ['Order', [{ Id: id(1), Status: 'Activated' }], { unmodifiedSince: 7 }] as const;

    await org.update(sent[0], [...sent[1]], sent[2]);

    expect(update).toHaveBeenCalledExactlyOnceWith(...sent);
  });

  it('names a job’s records before it is opened, its id before it is given them, and what broke', async () => {
    const seen: Array<Awaited<ReturnType<typeof read>>['withoutAnswer']> = [];
    const { org, onBroken } = deletes(async (opened) => {
      seen.push((await read()).withoutAnswer);
      await opened?.(JOB);
      seen.push((await read()).withoutAnswer);
      throw new Error('socket hang up');
    });

    await expect(org.bulkDestroy?.('Contact', [id(1), id(2)])).rejects.toThrow('socket hang up');

    const call = { objectApiName: 'Contact', ids: [id(1), id(2)], at: AT.toISOString() };
    expect(seen).toEqual([[call], [{ ...call, job: JOB }]]);
    expect(await read()).toEqual({
      left: [{ ...call, job: JOB }],
      withoutAnswer: [{ ...call, job: JOB }],
    });
    expect(onBroken).toHaveBeenCalledOnce();
  });

  it('reads back a call of more records than a line holds as one', async () => {
    const ids = Array.from({ length: IDS_PER_LINE + 5 }, (_, n) => id(n + 1));
    await journal.call('Contact', { at: AT.toISOString(), ids });

    expect((await read()).withoutAnswer).toEqual([
      { objectApiName: 'Contact', ids, at: AT.toISOString() },
    ]);
  });

  it('settles a call with what it deleted, and one aborted or not handed over with nothing', async () => {
    const { org } = deletes(async () => ({ kind: 'aborted' }));
    await org.bulkDestroy?.('Contact', [id(1)]);
    expect((await read()).left).toEqual([]);

    await org.destroy('Contact', [id(2)]);
    // Answered, and its process gone before what it answered was written.
    expect((await read()).left).toHaveLength(1);
    await journal.settled('Contact', [], []);
    expect((await read()).left).toEqual([]);
  });

  it('keeps the records of a call answered but not settled as its process ended, and waits for none of them', async () => {
    await journal.call('Contact', { at: AT.toISOString(), ids: [id(1)] });
    // The first was answered: this one sends again what it could not lock.
    await journal.call('Contact', { at: AT.toISOString(), ids: [id(2)] });
    await journal.attempt(true, AT);
    await journal.call('Contact', { at: AT.toISOString(), ids: [id(2)] });
    await journal.settled('Contact', [], [id(2)]);

    const { left, withoutAnswer } = await read();
    expect(left.map((call) => call.ids)).toEqual([[id(1)], [id(2)]]);
    // The second, sent again, was told gone.
    expect(withoutAnswer).toEqual([]);
  });

  it('are noted while they are out, for a rewind of the org, and after that when no answer came', async () => {
    const callsOut = new CallsOut({ orgId: ORG, runId: 'empty-1', by: 'empty' });
    const out = () => callsOutIn(ORG).map(({ by, rows, job }) => ({ by, rows, job }));
    const seen: Array<ReturnType<typeof out>> = [];
    const org = namedDeletes(
      {
        query: vi.fn(),
        update: vi.fn(),
        destroy: vi
          .fn()
          .mockImplementationOnce(async () => {
            seen.push(out());
            return [];
          })
          .mockRejectedValueOnce(Object.assign(new Error('no'), { errorCode: 'INVALID_TYPE' }))
          .mockRejectedValueOnce(new Error('socket hang up')),
        bulkDestroy: async (_object, _ids, _signal, opened) => {
          await opened?.(JOB);
          seen.push(out());
          return { kind: 'aborted' };
        },
      },
      {
        write: (object, call) => journal.call(object, call),
        now: () => AT,
        onBroken: vi.fn(),
        callsOut,
      },
    );

    await org.destroy('Contact', [id(1)]);
    await org.bulkDestroy?.('Contact', [id(1), id(2)]);
    await expect(org.destroy('Contact', [id(3)])).rejects.toThrow('no');
    expect(seen).toEqual([
      [{ by: 'empty', rows: 1, job: undefined }],
      [{ by: 'empty', rows: 2, job: JOB }],
    ]);
    expect(out()).toEqual([]);

    await expect(org.destroy('Contact', [id(4)])).rejects.toThrow('socket hang up');
    expect(out()).toEqual([{ by: 'empty', rows: 1, job: undefined }]);
  });

  it('are noted when they set a record back to Draft too, or give its status back', async () => {
    const callsOut = new CallsOut({ orgId: ORG, runId: 'empty-1', by: 'empty' });
    const update = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const org = namedDeletes(
      { query: vi.fn(), update, destroy: vi.fn() },
      { write: vi.fn(), now: () => AT, onBroken: vi.fn(), callsOut },
    );

    await expect(org.update('Order', [{ Id: '801', Status: 'Draft' }])).rejects.toThrow();

    expect(callsOutIn(ORG)).toEqual([
      expect.objectContaining({ by: 'empty', doing: 'update', objectApiName: 'Order', rows: 1 }),
    ]);
  });

  it('name one that sets records to Draft before it goes, and settle it with the org’s answer', async () => {
    const draftsLeft = async (): Promise<UnansweredCall[]> => {
      const calls = new JournaledCalls();
      for await (const line of journal.lines()) calls.read(line);
      return calls.drafting();
    };
    const seen: UnansweredCall[][] = [];
    const update = vi.fn(async (): Promise<unknown> => {
      seen.push(await draftsLeft());
      return [{ success: true }];
    });
    const org = namedDeletes(
      { query: vi.fn(), update, destroy: vi.fn() },
      {
        write: (object, call) => journal.call(object, call),
        now: () => AT,
        onBroken: vi.fn(),
        drafting: {
          statusOf: () => 'Draft',
          write: (object, call) => journal.draftCall(object, call),
        },
      },
    );
    const draft = [{ Id: id(1), Status: 'Draft' }];
    const call = { objectApiName: 'Order', ids: [id(1)], at: AT.toISOString() };

    await org.update('Order', draft);
    // Its status given back: late, it gives what the undo gives.
    await org.update('Order', [{ Id: id(1), Status: 'Activated' }]);
    expect(seen).toEqual([[call], []]);
    expect(await draftsLeft()).toEqual([]);

    update.mockRejectedValueOnce(Object.assign(new Error('no'), { errorCode: 'INVALID_TYPE' }));
    await expect(org.update('Order', draft)).rejects.toThrow('no');
    expect(await draftsLeft()).toEqual([]);

    update.mockRejectedValueOnce(new Error('socket hang up'));
    await expect(org.update('Order', draft)).rejects.toThrow('socket hang up');
    // The one of a resume is another call: its answer says nothing of the first.
    await journal.attempt(true, AT);
    await org.update('Order', draft);
    expect(await draftsLeft()).toEqual([call]);
    expect((await read()).left).toEqual([]);
  });

  it('are dated by their last send, the network having broken those before, a delete and an update to Draft alike', async () => {
    let clock = AT.getTime();
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const neverAnswered = (): Promise<never> =>
      sendUntilAnswered(() => Promise.reject(lost), {
        sameTwice: true,
        wait: async () => void (clock += 5_000),
      });
    const callsOut = new CallsOut(
      { orgId: ORG, runId: 'empty-1', by: 'empty' },
      { now: () => new Date(clock) },
    );
    const org = namedDeletes(
      { query: vi.fn(), update: neverAnswered, destroy: neverAnswered },
      {
        write: (object, call) => journal.call(object, call),
        now: () => new Date(clock),
        onBroken: vi.fn(),
        callsOut,
        drafting: {
          statusOf: () => 'Draft',
          write: (object, call) => journal.draftCall(object, call),
        },
      },
    );

    await expect(org.update('Order', [{ Id: id(9), Status: 'Draft' }])).rejects.toBe(lost);
    const drafted = new Date(clock).toISOString();
    await expect(org.destroy('Contact', [id(1), id(2)])).rejects.toBe(lost);
    const deleted = new Date(clock).toISOString();

    expect(deleted).toBe('2026-11-12T10:00:30.000Z');
    const calls = new JournaledCalls();
    for await (const line of journal.lines()) calls.read(line);
    expect(calls.drafting()).toEqual([{ objectApiName: 'Order', ids: [id(9)], at: drafted }]);
    // One call, sent four times: its records are counted once.
    expect(calls.left()).toEqual([{ objectApiName: 'Contact', ids: [id(1), id(2)], at: deleted }]);
    expect(
      callsOutIn(ORG)
        .map(({ at }) => at)
        .sort(),
    ).toEqual([drafted, deleted]);
  });

  it('sends nothing the journal would not name', async () => {
    const { org } = deletes(async () => ({ kind: 'answered', rows: [{ success: true }] }));
    const destroy = vi.fn();
    const full = namedDeletes(
      { ...org, destroy },
      {
        write: () => Promise.reject(new Error('ENOSPC')),
        now: () => AT,
        onBroken: vi.fn(),
      },
    );
    await expect(full.destroy('Contact', [id(1)])).rejects.toThrow('ENOSPC');
    expect(destroy).not.toHaveBeenCalled();
  });
});

describe('callsUnderway', () => {
  it('names the job the org still runs, and lets the undo go once it has ended', async () => {
    await journal.call('Contact', { at: AT.toISOString(), ids: [id(1), id(2)] });
    await journal.call('Contact', { job: JOB });
    const state = { now: 'InProgress' };
    const org = {
      serverTime: async () => AT.toISOString(),
      ingestJobs: {
        bulk2: {
          job: () => ({
            check: async () => ({ id: JOB, state: state.now }),
            getSuccessfulResults: async () => [],
            getFailedResults: async () => [],
            getUnprocessedRecords: async () => [],
          }),
        },
      } as never,
    };

    // A day later, by a job as long: the ten minutes of a call are not a job's.
    const later = (): Date => new Date(AT.getTime() + 86_400_000);
    const refusal = await callsUnderway(journal, org, later);
    expect(refusal).toEqual({
      code: 'RUN_WRITING',
      message: expect.stringContaining(
        `2 Contact record(s): Bulk API job ${JOB} is still deleting them in the org`,
      ),
    });
    expect(refusal?.message).toMatch(/Nothing was brought back\.$/);

    state.now = 'JobComplete';
    expect(await callsUnderway(journal, org, later)).toBeUndefined();
  });
});
