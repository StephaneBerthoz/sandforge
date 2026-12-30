import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

import { limitSplitting } from '../common/governorLimit.js';
import { sendUntilAnswered, type SentBefore } from '../engine/sameSentTwice.js';
import type { BulkApiConnection } from '../engine/BulkApiExecutor.js';
import {
  BULK_DELETE_THRESHOLD,
  FILE_NOT_FOR_GOOD,
  HARD_DELETE_NOT_ENABLED,
  HARD_DELETE_UNAVAILABLE,
  LOCK_RESENDS,
  bulkDeleteJob,
  deleteBatch,
  deleteByJob,
  deleteRounds,
  deletionOrg,
  goesByJob,
  lockResendNote,
  retryRounds,
  sendDeletes,
  type BulkDeleteAnswer,
  type DeleteOutcome,
  type DeletionOrg,
} from './deleteRecords.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The deletes every removal goes through: over REST or as Bulk API 2.0 jobs,
 * to the recycle bin or for good, a record the org could not lock sent again.
 */

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** What the org says when it refuses a `hardDelete` job to a user without Bulk API Hard Delete, as asked live. */
const NO_HARD_DELETE =
  'hardDelete operation requires special user profile permission, please contact your system administrator';

/** The org's refusal of a record it could not lock, as a write is refused with it. */
const LOCKED = {
  statusCode: 'UNABLE_TO_LOCK_ROW',
  message: 'unable to obtain exclusive access to this record',
};

/**
 * The org's refusal of a delete whose trigger updated a record another
 * transaction held: the lock under the trigger's code, its message naming it
 * as the trigger's update met it.
 */
const LOCKED_UNDER_A_TRIGGER = {
  statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
  message:
    'ItemRollup: execution of AfterDelete caused by: System.DmlException: Update failed. ' +
    `First exception on row 0 with id ${fakeId('001', 9)}; first error: UNABLE_TO_LOCK_ROW, ` +
    'unable to obtain exclusive access to this record: []',
};

/**
 * An org of a few records: REST deletes and jobs kept apart, a record locked
 * for a number of tries, and the jobs it answers as told.
 */
class DeletesOrg implements DeletionOrg {
  readonly live = new Set<string>();
  readonly rest: string[][] = [];
  readonly jobs: Array<{ operation: 'delete' | 'hardDelete'; ids: string[] }> = [];
  /** Tries a record is refused for a lock, by id. */
  readonly locked = new Map<string, number>();
  /** What a record refused for a lock is refused with: the lock's own code unless told. */
  lockRefusal: { statusCode: string; message: string } = LOCKED;
  /** Refusals other than a lock, by id: `CODE: message`. */
  readonly refusals = new Map<string, { statusCode: string; message: string }>();
  /** What the next jobs answer instead of deleting, in turn. */
  readonly jobAnswers: BulkDeleteAnswer[] = [];
  hardDelete = true;
  bulkDestroy?: DeletionOrg['bulkDestroy'];
  bulkHardDestroy?: DeletionOrg['bulkHardDestroy'];

  constructor(ids: readonly string[], options: { jobs?: boolean } = {}) {
    for (const id of ids) this.live.add(id);
    if (options.jobs !== false) {
      this.bulkDestroy = async (_object, ids) => this.job('delete', ids);
      this.bulkHardDestroy = async (_object, ids) => {
        if (!this.hardDelete) {
          return { kind: 'untouched', reason: NO_HARD_DELETE, code: HARD_DELETE_NOT_ENABLED };
        }
        return this.job('hardDelete', ids);
      };
    }
  }

  private answer(id: string): { success: true } | { success: false; error: typeof LOCKED } {
    const tries = this.locked.get(id) ?? 0;
    if (tries > 0) {
      this.locked.set(id, tries - 1);
      return { success: false, error: this.lockRefusal };
    }
    const refusal = this.refusals.get(id);
    if (refusal) return { success: false, error: refusal };
    if (!this.live.delete(id)) {
      return { success: false, error: { statusCode: 'ENTITY_IS_DELETED', message: 'gone' } };
    }
    return { success: true };
  }

  private job(operation: 'delete' | 'hardDelete', ids: readonly string[]): BulkDeleteAnswer {
    this.jobs.push({ operation, ids: [...ids] });
    const told = this.jobAnswers.shift();
    if (told) return told;
    return {
      kind: 'answered',
      rows: ids.map((id) => {
        const answer = this.answer(id);
        return answer.success
          ? { success: true as const }
          : {
              success: false as const,
              error: `${answer.error.statusCode}:${answer.error.message}:--`,
            };
      }),
    };
  }

  async destroy(_object: string, ids: string[]): Promise<unknown> {
    this.rest.push([...ids]);
    return ids.map((id) => {
      const answer = this.answer(id);
      return answer.success ? { id, success: true } : { success: false, errors: [answer.error] };
    });
  }

  async query(): Promise<{ totalSize: number; records: unknown[] }> {
    return { totalSize: 0, records: [] };
  }

  async describe(): Promise<unknown> {
    return { fields: [], childRelationships: [] };
  }

  async update(): Promise<unknown> {
    return [];
  }

  async queryDeleted(): Promise<{ records: unknown[] }> {
    return { records: [] };
  }
}

/** A wait that waits for nothing, and keeps what it was asked. */
function noWait(): { wait: (ms: number) => Promise<void>; asked: number[] } {
  const asked: number[] = [];
  return { asked, wait: async (ms) => void asked.push(ms) };
}

/** A Bulk API connection that keeps the jobs it was asked to open, and fails to open or to close one as told. */
function fakeBulk(
  openFails?: Error,
  closeFails?: Error,
): {
  connection: BulkApiConnection;
  opened: string[];
} {
  const opened: string[] = [];
  const connection: BulkApiConnection = {
    bulk2: {
      createJob: (options) => {
        opened.push(options.operation);
        return {
          id: '750000000000001AAA',
          open: async () => {
            if (openFails) throw openFails;
          },
          uploadData: async () => void opened.push('sent'),
          close: async () => {
            if (closeFails) throw closeFails;
          },
          abort: async () => {},
          check: async () => ({ state: 'JobComplete', numberRecordsProcessed: 1 }),
          getAllResults: async () => ({
            successfulResults: [
              { sf__Id: fakeId('001', 1), sf__Created: 'false', Id: fakeId('001', 1) },
            ],
          }),
        };
      },
    },
  };
  return { connection, opened };
}

/** The org's refusal of a job it will not open, as jsforce throws it. */
function refusedJob(errorCode: string, message: string): Error {
  return Object.assign(new Error(message), { name: errorCode, errorCode });
}

describe('bulkDeleteJob', () => {
  it('opens a hardDelete job when asked to delete for good, and a delete job otherwise', async () => {
    const { connection, opened } = fakeBulk();

    await bulkDeleteJob(connection, 'Account', [fakeId('001', 1)]);
    await bulkDeleteJob(connection, 'Account', [fakeId('001', 1)], undefined, 'hardDelete');

    expect(opened).toEqual(['delete', 'sent', 'hardDelete', 'sent']);
  });

  it('tells the job’s id before the job is given its records, and gives it none when that fails', async () => {
    const { connection, opened } = fakeBulk();
    const ids = [fakeId('001', 1)];
    const tell = async (job: string): Promise<void> => void opened.push(job);

    await bulkDeleteJob(connection, 'Account', ids, undefined, 'delete', tell);
    const untold = await bulkDeleteJob(connection, 'Account', ids, undefined, 'delete', () =>
      Promise.reject(new Error('ENOSPC')),
    );

    expect(opened).toEqual(['delete', '750000000000001AAA', 'sent', 'delete']);
    expect(untold).toMatchObject({ kind: 'untouched', reason: 'ENOSPC' });
  });

  it('throws for a job whose close got no answer, which the org may have taken, and answers untouched one it refused to close', async () => {
    // Taken for never handed over, its records went over REST while the job
    // deleted them, each then read as gone by someone else's hand.
    const broken = fakeBulk(undefined, new Error('socket hang up'));
    await expect(bulkDeleteJob(broken.connection, 'Account', [fakeId('001', 1)])).rejects.toThrow(
      'socket hang up',
    );

    const refused = fakeBulk(undefined, refusedJob('INVALIDJOBSTATE', 'no such state'));
    expect(await bulkDeleteJob(refused.connection, 'Account', [fakeId('001', 1)])).toMatchObject({
      kind: 'untouched',
    });
  });

  it("answers a hardDelete job the org refuses as it opens untouched, with the org's code and words", async () => {
    const { connection } = fakeBulk(refusedJob(HARD_DELETE_NOT_ENABLED, NO_HARD_DELETE));

    const answer = await bulkDeleteJob(
      connection,
      'Account',
      [fakeId('001', 1)],
      undefined,
      'hardDelete',
    );

    expect(answer).toEqual({
      kind: 'untouched',
      reason: NO_HARD_DELETE,
      code: HARD_DELETE_NOT_ENABLED,
      requests: 1,
    });
  });

  it('gives the jobs of a connection made for deletes their operation: delete to the bin, hardDelete for good', async () => {
    const { connection, opened } = fakeBulk();
    const org = deletionOrg(connection as unknown as Connection, 'test');

    await org.bulkDestroy?.('Account', [fakeId('001', 1)]);
    await org.bulkHardDestroy?.('Account', [fakeId('001', 1)]);

    expect(opened).toEqual(['delete', 'sent', 'hardDelete', 'sent']);
  });

  it('holds a job of a connection made for deletes to the states of an ingest job: one the org still holds open after its close is no job that deleted nothing', async () => {
    // jsforce's handle, as jsforce 3 shapes it: its `check` answers the org's
    // JSON. Taken for the executor's by a cast, a job still open after its
    // close read as one that processed nothing, and its records went to REST
    // while the org could still delete them by the job.
    const connection = {
      bulk2: {
        createJob: () => ({
          id: '750000000000001AAA',
          open: async () => ({ id: '750000000000001AAA', state: 'Open' }),
          uploadData: async () => {},
          close: async () => {},
          abort: async () => {},
          check: async () => ({ id: '750000000000001AAA', state: 'Open' }),
          getAllResults: async () => ({
            successfulResults: [],
            failedResults: [],
            unprocessedRecords: [],
          }),
        }),
      },
    };
    const org = deletionOrg(connection as unknown as Connection, 'test');

    await expect(org.bulkDestroy?.('Account', [fakeId('001', 1)])).rejects.toThrow(
      'Bulk API job 750000000000001AAA is still open after its close was sent',
    );
  });
});

describe('deleteRounds', () => {
  const ids = [fakeId('003', 1), fakeId('003', 2), fakeId('003', 3)];

  it('sends a few records over REST to the recycle bin, and by job for good, however few', async () => {
    const org = new DeletesOrg(ids);

    expect(await deleteRounds(org, 'Contact', [...ids])).toEqual([{ ids, byJob: false }]);
    expect(await deleteRounds(org, 'Contact', [...ids], 'hard')).toEqual([{ ids, byJob: true }]);
  });

  it('sends no file by job, to the bin or for good', async () => {
    const org = new DeletesOrg(ids);

    expect(await deleteRounds(org, 'ContentDocument', [...ids], 'hard')).toEqual([
      { ids, byJob: false },
    ]);
  });

  it('says which records go by job: to the bin from the threshold where the org takes jobs, for good always', () => {
    const jobs = new DeletesOrg([]);
    const noJobs = new DeletesOrg([], { jobs: false });

    expect(goesByJob(jobs, 'Contact', BULK_DELETE_THRESHOLD - 1)).toBe(false);
    expect(goesByJob(jobs, 'Contact', BULK_DELETE_THRESHOLD)).toBe(true);
    expect(goesByJob(noJobs, 'Contact', BULK_DELETE_THRESHOLD)).toBe(false);
    expect(goesByJob(noJobs, 'Contact', 1, 'hard')).toBe(true);
    expect(goesByJob(jobs, 'ContentVersion', 1, 'hard')).toBe(false);
  });
});

describe('deleteBatch, a record the org could not lock', () => {
  const ids = [fakeId('003', 1), fakeId('003', 2), fakeId('003', 3)];

  it('sends again the records refused for a lock alone, after a wait, and says how many times', async () => {
    const org = new DeletesOrg(ids);
    org.locked.set(ids[1], 2);
    const { wait, asked } = noWait();

    const outcomes = await deleteBatch(org, 'Contact', ids, { wait });

    expect(outcomes).toEqual([
      { kind: 'deleted' },
      { kind: 'deleted', lockResends: 2 },
      { kind: 'deleted' },
    ]);
    expect(org.rest).toEqual([ids, [ids[1]], [ids[1]]]);
    // A wait before each send again, doubled each time, its upper half left to chance.
    expect(asked).toHaveLength(2);
    expect(asked[0]).toBeGreaterThanOrEqual(1_000);
    expect(asked[0]).toBeLessThanOrEqual(2_000);
    expect(asked[1]).toBeGreaterThanOrEqual(2_000);
    expect(asked[1]).toBeLessThanOrEqual(4_000);
  });

  it(`sends one again ${LOCK_RESENDS} times at most, then leaves it refused for the lock`, async () => {
    const org = new DeletesOrg(ids);
    org.locked.set(ids[0], LOCK_RESENDS + 1);

    const [outcome] = await deleteBatch(org, 'Contact', [ids[0]], noWait());

    expect(outcome).toEqual({
      kind: 'refused',
      reason: 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record',
      dependency: false,
      locked: true,
      lockResends: LOCK_RESENDS,
    });
    expect(org.rest).toHaveLength(1 + LOCK_RESENDS);
  });

  it('never sends again a record refused for anything but a lock', async () => {
    const org = new DeletesOrg(ids);
    org.refusals.set(ids[0], { statusCode: 'DELETE_FAILED', message: 'held by a case' });

    const [outcome] = await deleteBatch(org, 'Contact', [ids[0]], noWait());

    expect(outcome).toEqual({
      kind: 'refused',
      reason: 'DELETE_FAILED: held by a case',
      dependency: true,
    });
    expect(org.rest).toHaveLength(1);
  });

  it('sends nothing again once stopped: the record stays refused for the lock', async () => {
    const org = new DeletesOrg(ids);
    org.locked.set(ids[0], 1);

    const [outcome] = await deleteBatch(org, 'Contact', [ids[0]], {
      ...noWait(),
      stopped: () => true,
    });

    expect(outcome).toMatchObject({ kind: 'refused', locked: true });
    expect(org.rest).toHaveLength(1);
  });

  it("sends again a record refused by a trigger whose update met the lock, as one refused under the lock's own code", async () => {
    const org = new DeletesOrg(ids);
    org.lockRefusal = LOCKED_UNDER_A_TRIGGER;
    org.locked.set(ids[1], 1);

    const outcomes = await deleteBatch(org, 'Contact', ids, noWait());

    expect(outcomes).toEqual([
      { kind: 'deleted' },
      { kind: 'deleted', lockResends: 1 },
      { kind: 'deleted' },
    ]);
    expect(org.rest).toEqual([ids, [ids[1]]]);
  });

  it(`leaves a record a trigger's lock still holds after ${LOCK_RESENDS} sends again refused for the lock, in the trigger's words`, async () => {
    const org = new DeletesOrg(ids);
    org.lockRefusal = LOCKED_UNDER_A_TRIGGER;
    org.locked.set(ids[0], LOCK_RESENDS + 1);

    const [outcome] = await deleteBatch(org, 'Contact', [ids[0]], noWait());

    expect(outcome).toEqual({
      kind: 'refused',
      reason: `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: ${LOCKED_UNDER_A_TRIGGER.message}`,
      dependency: false,
      locked: true,
      lockResends: LOCK_RESENDS,
    });
    expect(org.rest).toHaveLength(1 + LOCK_RESENDS);
  });

  it('never sends again a record a trigger refused for anything but a lock', async () => {
    const org = new DeletesOrg(ids);
    org.refusals.set(ids[0], {
      statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
      message:
        'ItemRollup: execution of AfterDelete caused by: System.NullPointerException: ' +
        'Attempt to de-reference a null object',
    });

    const [outcome] = await deleteBatch(org, 'Contact', [ids[0]], noWait());

    expect(outcome).not.toHaveProperty('locked');
    expect(org.rest).toHaveLength(1);
  });
});

describe('a delete sent again, told of the sends before it', () => {
  const ids = [fakeId('003', 1), fakeId('003', 2), fakeId('003', 3)];
  const lost = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

  /** The org, each call keeping what it was told; the first `broken` of them lose their answer. */
  class ToldOrg extends DeletesOrg {
    readonly told: SentBefore[] = [];
    broken = 0;
    override async destroy(object: string, batch: string[]): Promise<unknown> {
      return sendUntilAnswered(
        async (before) => {
          this.told.push(before);
          if (this.broken-- > 0) throw lost();
          return super.destroy(object, batch);
        },
        { sameTwice: true, most: 0 },
      );
    }
  }

  it('looks at one a lock refused for what others did since, not at what its own call set off', async () => {
    const org = new ToldOrg(ids);
    org.locked.set(ids[1], 1);
    await deleteBatch(org, 'Contact', ids, noWait());
    const [first, again] = org.told;
    expect(first.went).toBe(false);
    expect(again).toMatchObject({ went: true, answerLost: false });
    expect(again.wentOnAt).toBe(again.firstSentAt);
  });

  it('tells apart, on the next try, the records whose answer was lost', async () => {
    const org = new ToldOrg(ids);
    org.broken = 1;
    const [refusal] = await deleteBatch(org, 'Contact', [ids[0]]);
    expect(refusal).toMatchObject({ kind: 'refused', reason: 'socket hang up' });
    expect(await deleteBatch(org, 'Contact', ids)).toEqual(ids.map(() => ({ kind: 'deleted' })));
    expect(org.rest).toEqual([[ids[1], ids[2]], [ids[0]]]);
    expect(org.told.map(({ went, answerLost }) => [went, answerLost])).toEqual([
      [false, false],
      [false, false],
      [true, true],
    ]);
  });

  it('sends those of a job to the recycle bin over REST once its answer was lost', async () => {
    const org = new ToldOrg(ids);
    org.bulkDestroy = () => Promise.reject(lost());
    await deleteByJob(org, 'Contact', [ids[0]]);
    expect(await deleteRounds(org, 'Contact', [ids[0]])).toEqual([{ ids: [ids[0]], byJob: false }]);
    await deleteBatch(org, 'Contact', [ids[0]]);
    expect(org.told[0]).toMatchObject({ went: true, answerLost: true });
  });

  it('looks, at the next try, at those of a job the org never had, and at one a lock still held', async () => {
    const org = new ToldOrg(ids);
    org.jobAnswers.push({ kind: 'untouched', reason: 'job Failed' });
    await deleteByJob(org, 'Contact', [ids[0]]);
    await deleteBatch(org, 'Contact', [ids[0]]);
    expect(org.told.at(-1)).toMatchObject({ went: true, answerLost: false });

    org.locked.set(ids[1], LOCK_RESENDS + 1);
    await deleteBatch(org, 'Contact', [ids[1]], noWait());
    const [{ firstSentAt }] = org.told.slice(1);
    await deleteBatch(org, 'Contact', [ids[1]], noWait());
    expect(org.told.at(-1)).toMatchObject({ went: true, answerLost: false, firstSentAt });
  });

  it('says who changed the record that stays, and when', async () => {
    const org = new DeletesOrg(ids);
    const error = { statusCode: 'CHANGED_SINCE_SENT', message: 'changed' };
    org.refusals.set(ids[0], Object.assign(error, { changedAt: 1_000, changedBy: '005A' }));
    expect(await deleteBatch(org, 'Contact', [ids[0]])).toEqual([
      {
        kind: 'refused',
        reason: 'CHANGED_SINCE_SENT: changed',
        dependency: false,
        changed: { at: 1_000, by: '005A' },
      },
    ]);
  });
});

describe('deleteByJob', () => {
  const ids = [fakeId('001', 1), fakeId('001', 2)];

  it('deletes for good through a hardDelete job alone, never a delete job nor REST', async () => {
    const org = new DeletesOrg(ids);

    const outcomes = await deleteByJob(org, 'Account', ids, 'hard');

    expect(outcomes).toEqual([{ kind: 'deleted' }, { kind: 'deleted' }]);
    expect(org.jobs).toEqual([{ operation: 'hardDelete', ids }]);
    expect(org.rest).toEqual([]);
  });

  it("ends with the org's refusal when it will not open a hardDelete job for the user, nothing sent", async () => {
    const org = new DeletesOrg(ids);
    org.hardDelete = false;

    const answer = await deleteByJob(org, 'Account', ids, 'hard');

    expect(answer).toEqual({ hardRefused: expect.stringContaining(NO_HARD_DELETE) });
    expect(org.live.size).toBe(2);
    expect(org.rest).toEqual([]);
  });

  it('ends with a refusal when the org cannot send a job for good at all', async () => {
    const org = new DeletesOrg(ids, { jobs: false });

    expect(await deleteByJob(org, 'Account', ids, 'hard')).toEqual({
      hardRefused: HARD_DELETE_UNAVAILABLE,
    });
  });

  it('refuses for good the records of a job not handed over, rather than leave them to REST', async () => {
    const org = new DeletesOrg(ids);
    org.jobAnswers.push({
      kind: 'untouched',
      reason: "Entity 'Account' is not supported by the Bulk API",
    });

    const outcomes = await deleteByJob(org, 'Account', ids, 'hard');

    expect(outcomes).toEqual(
      ids.map(() => ({
        kind: 'refused',
        reason:
          "Not deleted for good: the job was not handed over — Entity 'Account' is not supported by the Bulk API",
        dependency: false,
      })),
    );
    expect(org.rest).toEqual([]);
  });

  it('leaves a job to the recycle bin the org deleted none of to REST', async () => {
    const org = new DeletesOrg(ids);
    org.jobAnswers.push({ kind: 'untouched', reason: 'no' });

    expect(await deleteByJob(org, 'Account', ids)).toBe('untouched');
  });

  it('sends again by a job of the same kind the records the org could not lock', async () => {
    const org = new DeletesOrg(ids);
    org.locked.set(ids[0], 1);

    const outcomes = await deleteByJob(org, 'Account', ids, 'hard', noWait());

    expect(outcomes).toEqual([{ kind: 'deleted', lockResends: 1 }, { kind: 'deleted' }]);
    expect(org.jobs).toEqual([
      { operation: 'hardDelete', ids },
      { operation: 'hardDelete', ids: [ids[0]] },
    ]);
  });

  describe('for good, a second time', () => {
    const RUN_USER = fakeId('005', 1);
    const COLLEAGUE = fakeId('005', 2);
    const lost = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

    /** An org whose clock is two minutes behind this machine's, and that dates the changes of its records. */
    class DatingOrg extends DeletesOrg {
      readonly dated = new Map<string, { at: number; by: string }>();
      readonly asked: string[] = [];
      readFails?: Error;
      now = (): number => Date.now() - 120_000;
      userId = async (): Promise<string> => RUN_USER;
      serverTime = async (): Promise<string> => new Date(this.now()).toISOString();
      /** Change the record `id` now, by the org's clock. */
      change(id: string, by: string, ms = 0): void {
        this.dated.set(id, { at: Math.floor((this.now() + ms) / 1_000) * 1_000, by });
      }
      override async query(soql?: string): Promise<{ totalSize: number; records: unknown[] }> {
        this.asked.push(String(soql));
        if (this.readFails) throw this.readFails;
        const named = [...String(soql).matchAll(/'(\w+)'/g)].map(([, id]) => id);
        const records = named
          .filter((id) => this.live.has(id))
          .map((Id) => {
            const { at, by } = this.dated.get(Id) ?? { at: this.now() - 3_600_000, by: COLLEAGUE };
            return { Id, LastModifiedDate: new Date(at).toISOString(), LastModifiedById: by };
          });
        return { totalSize: records.length, records };
      }
    }
    const jobs = (org: DeletesOrg) => org.jobs.map(({ ids: held }) => held);
    /** The refusal of a record a colleague changed. */
    const changed = {
      kind: 'refused',
      reason: expect.stringMatching(/^CHANGED_SINCE_SENT: This record was changed in the org/),
      dependency: false,
      changed: { at: expect.any(Number) as number, by: COLLEAGUE },
    };

    it('leaves the record someone changed while it waited for a lock, and sends the others', async () => {
      const org = new DatingOrg(ids);
      for (const id of ids) org.locked.set(id, 1);
      const wait = async (): Promise<void> => org.change(ids[0], COLLEAGUE);

      const outcomes = await deleteByJob(org, 'Account', ids, 'hard', { wait });

      expect(outcomes).toMatchObject([changed, { kind: 'deleted', lockResends: 1 }]);
      expect(jobs(org)).toEqual([ids, [ids[1]]]);
      expect([...org.live]).toEqual([ids[0]]);
      expect(org.rest).toEqual([]);
    });

    it('sends one the run itself changed, as the deletes of the job before it do', async () => {
      const org = new DatingOrg(ids);
      org.locked.set(ids[0], 1);
      const wait = async (): Promise<void> => org.change(ids[0], RUN_USER.slice(0, 15));

      expect(await deleteByJob(org, 'Account', [ids[0]], 'hard', { wait })).toEqual([
        { kind: 'deleted', lockResends: 1 },
      ]);
    });

    it.each<[string, (org: DatingOrg) => void]>([
      [
        'whose answer was lost',
        (org) => {
          const job = org.bulkHardDestroy;
          org.bulkHardDestroy = async () => {
            org.bulkHardDestroy = job;
            throw lost();
          };
        },
      ],
      [
        'the org never had',
        (org) => void org.jobAnswers.push({ kind: 'untouched', reason: 'job Failed' }),
      ],
      [
        'that a lock held through every send',
        (org) => ids.forEach((id) => org.locked.set(id, LOCK_RESENDS + 1)),
      ],
    ])('looks at the records of a job %s before the next try', async (_, breaks) => {
      const org = new DatingOrg(ids);
      breaks(org);
      expect(await deleteByJob(org, 'Account', ids, 'hard', noWait())).toMatchObject(
        ids.map(() => ({ kind: 'refused' })),
      );
      const before = org.jobs.length;
      org.change(ids[1], COLLEAGUE, 60_000);

      const outcomes = await deleteByJob(org, 'Account', ids, 'hard', noWait());

      expect(outcomes).toMatchObject([{ kind: 'deleted' }, changed]);
      expect(jobs(org).slice(before)).toEqual([[ids[0]]]);
      expect(org.rest).toEqual([]);
    });

    it('sends none it cannot look at, and says why', async () => {
      const org = new DatingOrg(ids);
      org.locked.set(ids[0], 1);
      org.readFails = new Error('SERVER_UNAVAILABLE');

      const [outcome] = (await deleteByJob(org, 'Account', [ids[0]], 'hard', noWait())) as [
        DeleteOutcome,
      ];

      expect(outcome).toMatchObject({
        kind: 'refused',
        reason: expect.stringMatching(/^Not deleted for good: .*SERVER_UNAVAILABLE$/),
      });
      expect(org.jobs).toHaveLength(1);
    });
  });

  it("sends again over REST, which looks at it first, a record a job's trigger refused for the lock its update met", async () => {
    const org = new DeletesOrg(ids);
    org.lockRefusal = LOCKED_UNDER_A_TRIGGER;
    org.locked.set(ids[1], 1);

    const outcomes = await deleteByJob(org, 'Account', ids, 'recycle', noWait());

    expect(outcomes).toEqual([{ kind: 'deleted' }, { kind: 'deleted', lockResends: 1 }]);
    expect(org.jobs).toEqual([{ operation: 'delete', ids }]);
    expect(org.rest).toEqual([[ids[1]]]);
  });
});

describe('sendDeletes', () => {
  const ids = [fakeId('003', 1), fakeId('003', 2)];

  it('deletes for good by job with nothing over REST, and settles each record', async () => {
    const org = new DeletesOrg(ids);
    const settled: Array<[readonly string[], readonly DeleteOutcome[]]> = [];

    const end = await sendDeletes(org, 'Contact', [...ids], {
      mode: 'hard',
      stopped: () => false,
      splitting: limitSplitting(),
      settle: (sent, outcomes) => void settled.push([sent, outcomes]),
    });

    expect(end).toEqual({ stopped: false });
    expect(settled).toEqual([[ids, [{ kind: 'deleted' }, { kind: 'deleted' }]]]);
    expect(org.rest).toEqual([]);
  });

  it("stops with the org's refusal to delete for good, nothing settled", async () => {
    const org = new DeletesOrg(ids);
    org.hardDelete = false;
    const settle = vi.fn();

    const end = await sendDeletes(org, 'Contact', [...ids], {
      mode: 'hard',
      stopped: () => false,
      splitting: limitSplitting(),
      settle,
    });

    expect(end).toEqual({ stopped: true, hardRefused: expect.stringContaining(NO_HARD_DELETE) });
    expect(settle).not.toHaveBeenCalled();
    expect(org.live.size).toBe(2);
  });

  it('refuses a file for good unsent', async () => {
    const files = [fakeId('069', 1)];
    const org = new DeletesOrg(files);
    const settle = vi.fn();

    await sendDeletes(org, 'ContentDocument', [...files], {
      mode: 'hard',
      stopped: () => false,
      splitting: limitSplitting(),
      settle,
    });

    expect(settle).toHaveBeenCalledWith(files, [
      { kind: 'refused', reason: FILE_NOT_FOR_GOOD, dependency: false },
    ]);
    expect(org.rest).toEqual([]);
    expect(org.jobs).toEqual([]);
  });
});

describe('retryRounds', () => {
  it('goes round again while a round deletes something more, and stops at the first that takes nothing', async () => {
    // Three records, each going only once the one before it has gone.
    const waiting = ['a', 'b', 'c'];
    let deleted = 0;
    const rounds: number[] = [];

    const stopped = await retryRounds(['object'], {
      stopped: () => false,
      idsOf: () => waiting,
      send: async (_object, _ids, round) => {
        rounds.push(round);
        if (waiting.length > 0) {
          waiting.shift();
          deleted++;
        }
        return false;
      },
      deleted: () => deleted,
    });

    expect(stopped).toBe(false);
    expect(rounds).toEqual([0, 1, 2]);
    expect(waiting).toEqual([]);
  });

  it('says it was stopped, and sends nothing once it is', async () => {
    const send = vi.fn(async () => false);

    expect(
      await retryRounds(['object'], {
        stopped: () => true,
        idsOf: () => ['a'],
        send,
        deleted: () => 0,
      }),
    ).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('lockResendNote', () => {
  it('says how many records the org could not lock and what became of them', () => {
    expect(lockResendNote(['deleted', 'deleted', 'refused'])).toEqual([
      `The org could not lock 3 record(s) (UNABLE_TO_LOCK_ROW), each sent again up to ${LOCK_RESENDS} times, a wait before each: 2 deleted, 1 still refused.`,
    ]);
    expect(lockResendNote([])).toEqual([]);
  });
});
