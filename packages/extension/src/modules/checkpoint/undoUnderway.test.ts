import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkpointRefusalWords } from '@sandforge/shared';

import { openCheckpointStore, type CheckpointFolder, type OrgLock } from './OrgCheckpointStore.js';
import type { RewindWrites } from './rewindCalls.js';
import { openRewindJournal, type RewindJournal } from './rewindJournal.js';
import { landedLate, madeUnnamed, rewindUnderway, type UndoneRewind } from './undoUnderway.js';

const ORG_ID = '00D000000000001AAA';
const USER = '005000000000001AAA';
const JOB = '750000000000001AAA';
const ACCOUNTS = ['001000000000001AAA', '001000000000002AAA'];
/** When the call went, by this machine's clock, and how far ahead the org's stands. */
const SENT = Date.parse('2026-10-22T15:00:00.000Z');
const AHEAD = 90_000;
const NOTHING = 'No record was written.';

let dir: string;
let folder: CheckpointFolder;
let lock: OrgLock;
let journal: RewindJournal;
let machine: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-undo-underway-'));
  const opened = openCheckpointStore({
    root: join(dir, 'checkpoints'),
    locksDir: join(dir, 'locks'),
  });
  if (!('store' in opened)) throw new Error('refused');
  folder = await opened.store.create(ORG_ID, 'ck-20261022-140512-a1b2');
  const taken = opened.store.lock(ORG_ID, 'rewind', folder.checkpointId);
  if (!('lock' in taken)) throw new Error('the org’s lock is held');
  lock = taken.lock;
  machine = SENT;
  journal = await begun();
});

afterEach(async () => {
  await journal.close();
  lock.release();
  rmSync(dir, { recursive: true, force: true });
});

/** The journal of the rewind, taken up where the pass before stopped. */
const begun = (): Promise<RewindJournal> =>
  openRewindJournal({
    folder,
    lock,
    startedAt: new Date(machine + AHEAD).toISOString(),
    userId: USER,
    now: () => new Date(machine),
  });

/** The org the rewind wrote to, its calls going on until `answer` settles them. */
const writing = (answer: () => Promise<unknown>) =>
  journal.namingCalls<RewindWrites>(
    {
      update: answer,
      create: answer,
      destroy: answer,
      bulkDestroy: async (_object, _ids, _signal, opened) => {
        await opened?.(JOB);
        return answer() as never;
      },
    },
    () => AHEAD,
  );

/** The same call, its process killed before the answer: the lines it wrote are on the disk. */
async function killedDuring(send: (org: RewindWrites) => Promise<unknown>) {
  const out = new Promise<void>((went) => {
    void send(
      writing(() => {
        went();
        return new Promise(() => undefined);
      }),
    );
  });
  await out;
}

/** The rewind as its undo asks of it, `after` the call went. */
function asked(after: number, org: Partial<UndoneRewind['org']> = {}): UndoneRewind {
  machine = SENT + after;
  return {
    folder,
    rewindId: journal.rewindId,
    orgName: 'DEV-ED',
    org: {
      serverTime: async () => new Date(machine + AHEAD).toISOString(),
      query: async () => ({ records: [] }),
      ...org,
    },
    now: () => new Date(machine),
  };
}

/** The Bulk API jobs of the org, the one there in `state`. */
const jobs = (state: string) => ({
  bulk2: {
    job: () => ({
      check: async () => ({ state, createdDate: new Date(SENT + AHEAD).toISOString() }),
      getSuccessfulResults: async () => [],
      abort: async () => undefined,
    }),
  },
});

describe('rewindUnderway', () => {
  it('refuses until ten minutes after the call went, by the org’s clock, and says when on this machine’s', async () => {
    await killedDuring((org) => org.destroy('Account', ACCOUNTS));

    const refused = await rewindUnderway(asked(4 * 60_000), NOTHING);
    expect(refused).toEqual({
      code: 'RUN_WRITING',
      message:
        'The org may not be through with the rewind of DEV-ED: ' +
        '2 Account record(s): their delete got no answer: the org may still be running it, which ' +
        'Salesforce lets last ten minutes at most, and what it writes would come after this read: ' +
        'ask again from 2026-10-22T15:10:00Z, in about 6 minute(s). Undone now, the rewind would ' +
        'write over what its undo put back. No record was written.',
      retryAt: '2026-10-22T15:10:00Z',
    });
    // Every word of it known to the page, which says it in its own language.
    expect(checkpointRefusalWords(refused?.message ?? '')).toEqual([
      {
        key: 'checkpoint.refused.underway.undo',
        params: {
          org: 'DEV-ED',
          calls: [
            {
              key: 'common.callsRunning.noAnswer',
              params: { count: 2, apiName: 'Account', until: '2026-10-22T15:10:00Z', minutes: 6 },
            },
          ],
        },
      },
      { key: 'checkpoint.refused.nothing.written', params: {} },
    ]);
    expect(await rewindUnderway(asked(10 * 60_000), NOTHING)).toBeUndefined();
  });

  it.each([
    ['an update', 'update', (org: RewindWrites) => org.update('Account', [{}, {}])],
    ['an insert', 'insert', (org: RewindWrites) => org.create('Account', [{}, {}])],
  ])('waits for %s too', async (_what, doing, send) => {
    await killedDuring(send);

    expect((await rewindUnderway(asked(60_000), NOTHING))?.message).toContain(
      `2 Account record(s): their ${doing} got no answer`,
    );
  });

  it('waits for the undelete of a batch, which its own line names', async () => {
    const plan = [{ objectApiName: 'Account', ids: ACCOUNTS }];
    await new Promise<void>((went) => {
      const undelete = journal.bringingBack(plan, () => {
        went();
        return new Promise(() => undefined);
      });
      void undelete(ACCOUNTS);
    });

    expect((await rewindUnderway(asked(60_000), NOTHING))?.message).toContain(
      '2 Account record(s): their undelete got no answer',
    );
  });

  it('waits for a call whose connection broke, though the rewind went on and through', async () => {
    const org = writing(async () => {
      throw new Error('socket hang up');
    });
    await expect(org.destroy('Account', ACCOUNTS)).rejects.toThrow('socket hang up');
    await journal.wrote(AHEAD);
    await journal.end(AHEAD);

    expect(await rewindUnderway(asked(60_000), NOTHING)).toHaveProperty('code', 'RUN_WRITING');
    expect(await rewindUnderway(asked(10 * 60_000), NOTHING)).toBeUndefined();
  });

  it('waits for a Bulk API job as long as the org runs it, past ten minutes too', async () => {
    await killedDuring((org) => org.bulkDestroy!('Account', ACCOUNTS));

    const running = await rewindUnderway(
      asked(20 * 60_000, { ingestJobs: jobs('InProgress') }),
      NOTHING,
    );
    expect(running?.message).toContain(`Bulk API job ${JOB} is still deleting them in the org`);
    expect(running).not.toHaveProperty('retryAt');
    expect(
      await rewindUnderway(asked(20 * 60_000, { ingestJobs: jobs('JobComplete') }), NOTHING),
    ).toBeUndefined();
  });

  it('names its Bulk API job the org cannot be asked about, by the records it was sent, and goes on past one it does not hold', async () => {
    await killedDuring((org) => org.bulkDestroy!('Account', ACCOUNTS));
    const failing = (error: string) => ({
      bulk2: {
        job: () => ({ ...jobs('').bulk2.job(), check: () => Promise.reject(new Error(error)) }),
      },
    });
    const after = (ms: number, error: string) =>
      rewindUnderway(asked(ms, { ingestJobs: failing(error) }), NOTHING);

    expect(await after(20 * 60_000, 'connect ETIMEDOUT')).toMatchObject({
      code: 'RUN_WRITING',
      unreadJobs: [JOB],
    });
    expect(await after(1_000, 'NOT_FOUND: no such job')).toHaveProperty('retryAt');
    expect(await after(20 * 60_000, 'NOT_FOUND: no such job')).toBeUndefined();
  });

  it('asks the org nothing of a rewind whose every call was answered, once closed as the last one answered', async () => {
    const serverTime = vi.fn(async () => new Date(machine).toISOString());
    await writing(async () => []).destroy('Account', ACCOUNTS);
    machine = SENT + 5_000;
    await journal.close();

    expect(await rewindUnderway(asked(60_000, { serverTime }), NOTHING)).toBeUndefined();
    expect(serverTime).not.toHaveBeenCalled();
  });

  it('says nothing of a journal that is lost: the undo says it', async () => {
    const rewind = { ...asked(60_000), rewindId: 'rw-20261022-150000-ffff' };
    expect(await rewindUnderway(rewind, NOTHING)).toBeUndefined();
    expect(await madeUnnamed(rewind, () => false)).toEqual([]);
  });
});

describe('madeUnnamed', () => {
  const MADE = Array.from({ length: 7 }, (_, n) => `001000000000${String(100 + n)}AAA`);

  it('names what the rewind’s user made in the ten minutes of an insert without an answer, but what the journal names', async () => {
    await killedDuring((org) => org.create('Account', [{}, {}]));
    const query = vi.fn(async () => ({ records: MADE.map((Id) => ({ Id })) }));

    const notes = await madeUnnamed(asked(11 * 60_000, { query }), (id) => id === MADE[0]);

    expect(query).toHaveBeenCalledWith(
      `SELECT Id FROM Account WHERE CreatedById IN ('${USER}') ` +
        'AND CreatedDate >= 2026-10-22T15:01:30Z AND CreatedDate <= 2026-10-22T15:11:30Z ' +
        'LIMIT 2000',
    );
    expect(notes).toEqual([
      'The rewind got no answer for 2 Account record(s) it was making again, and no undo knows ' +
        'the Ids the org gave them: 6 its user made in DEV-ED between 2026-10-22T15:01:30Z and ' +
        `2026-10-22T15:11:30Z (${MADE.slice(1, 6).join(', ')}, and 1 more) stay there. Delete ` +
        'those no one made by hand.',
    ]);
  });

  it.each([1_000, 1_999, 2_000, 4_000])(
    'names the one record no line names after %i the journal does, made in the same ten minutes',
    async (count) => {
      await killedDuring((org) => org.create('Account', [{}]));
      const idAt = (n: number): string => `001${String(n).padStart(12, '0')}AAA`;
      const made = Array.from({ length: count + 1 }, (_, n) => idAt(n));
      const asks: string[] = [];
      // As the org answers: by id, from after the one asked, a LIMIT of them.
      const query = async (soql: string): Promise<{ records: unknown[] }> => {
        asks.push(soql);
        const after = / AND Id > '(\w+)'/.exec(soql)?.[1] ?? '';
        const limit = Number(/ LIMIT (\d+)$/.exec(soql)?.[1]);
        const page = made.filter((id) => id > after).slice(0, limit);
        return { records: page.map((Id) => ({ Id })) };
      };

      const notes = await madeUnnamed(
        asked(11 * 60_000, { query }),
        (id) => id !== made.at(-1) && made.includes(id),
      );

      expect(notes).toEqual([
        expect.stringContaining(`1 its user made in DEV-ED between 2026-10-22T15:01:30Z`),
      ]);
      expect(notes[0]).toContain(`(${idAt(count)}) stay there.`);
      expect(asks.length).toBeLessThanOrEqual(2 + Math.floor((count + 1) / 2_000));
    },
  );

  it('says nothing when the org holds none, and says so when it cannot be read', async () => {
    await killedDuring((org) => org.create('Account', [{}]));

    expect(await madeUnnamed(asked(11 * 60_000), () => false)).toEqual([]);
    const query = async (): Promise<never> => {
      throw new Error('INVALID_TYPE: not supported');
    };
    expect(await madeUnnamed(asked(11 * 60_000, { query }), () => false)).toEqual([
      expect.stringMatching(/could not be read \(INVALID_TYPE: not supported\), and stay there\.$/),
    ]);
  });

  it('says of links that those inserted stay, and nothing of a call that inserts nothing', async () => {
    await killedDuring((org) => org.destroy('Account', ACCOUNTS));
    expect(await madeUnnamed(asked(60_000), () => false)).toEqual([]);

    await killedDuring((org) => org.create('ContentDocumentLink', [{}]));
    expect(await madeUnnamed(asked(60_000), () => false)).toEqual([
      expect.stringMatching(/^The rewind got no answer for 1 link\(s\) between files and records/),
    ]);
  });
});

describe('landedLate', () => {
  const dated = (minute: number, by = USER) => ({
    LastModifiedDate: new Date(SENT + AHEAD + minute * 60_000).toISOString(),
    LastModifiedById: by,
  });

  const IDS = [1, 2, 3, 4, 5].map((n) => `00100000000000${n}AAA`);
  const TAKEN =
    "record(s) the rewind's user last changed in the ten minutes after a call of the rewind that " +
    'got no answer were taken for what that call wrote, and undone with it.';
  const KEPT =
    "record(s) the rewind's user last changed in the ten minutes after a call of the rewind that " +
    'got no answer are kept as changed since: the org dates them well after that call went, and ' +
    'nothing says the call wrote them.';

  /** The rewind killed as it gave `Name` back to `ids`. */
  const killedGiving = async (ids: readonly string[]): Promise<void> => {
    await journal.keep(
      'Account',
      ids.map((Id) => ({ Id, Name: 'Before' })),
    );
    await killedDuring((org) =>
      org.update(
        'Account',
        ids.map((Id) => ({ Id, Name: 'Then' })),
      ),
    );
  };
  /** What is read of an org that holds `rows`, `deleted` being what the undo deletes. */
  const landing = async (
    rows: Array<Record<string, unknown> & { Id: string }>,
    deleted: readonly string[] = [],
  ) => {
    const { org } = asked(12 * 60_000, {
      query: async (soql) => ({ records: rows.filter(({ Id }) => soql.includes(Id)) }),
    });
    return landedLate(org as never, await journal.facts(), (id) => deleted.includes(id));
  };

  it('dates the records of an update without an answer that landed after the rewind’s last line, but those someone else changed or changed after it', async () => {
    await killedGiving(IDS);
    const [late, atOnce, theirs, after, typed] = IDS;

    const read = await landing([
      { Id: late, Name: 'Then', ...dated(2) },
      { Id: atOnce, Name: 'Then', ...dated(0) },
      { Id: theirs, Name: 'Then', ...dated(2, '005000000000003AAA') },
      { Id: after, Name: 'Then', ...dated(11) },
      // The rewind's own user, who opened the org to see what the killed rewind left.
      { Id: typed, Name: 'Typed', ...dated(4) },
    ]);

    expect(read.stamps).toEqual({ [late]: dated(2).LastModifiedDate });
    expect(read.notes).toEqual([`1 Account ${TAKEN}`, `1 Account ${KEPT}`]);
  });

  it('takes a record dated moments after the call went whatever it holds: a trigger may have rewritten it', async () => {
    await killedGiving(IDS.slice(0, 2));
    const [written, typed] = IDS;
    const soon = dated(0.3);

    const read = await landing([
      { Id: written, Name: 'THEN', ...soon },
      { Id: typed, Name: 'Typed', ...dated(4) },
    ]);

    expect(read.stamps).toEqual({ [written]: soon.LastModifiedDate });
  });

  it('keeps one the undo deletes that was changed well after the call, though it holds what it was sent', async () => {
    await killedGiving(IDS.slice(0, 2));
    const [given, again] = IDS;

    const read = await landing(
      [
        { Id: given, Name: 'Then', ...dated(4) },
        { Id: again, Name: 'Then', ...dated(4) },
      ],
      [again],
    );

    expect(read.stamps).toEqual({ [given]: dated(4).LastModifiedDate });
    expect(read.notes).toEqual([`1 Account ${TAKEN}`, `1 Account ${KEPT}`]);
  });

  it.each([
    ['five seconds before', -5 / 60],
    ['in the second the call went', 0],
  ])(
    'takes what an update saved a while after it went, though it refused a record the rewind had brought back %s',
    async (_when, broughtBack) => {
      const [refused, ...saved] = IDS.slice(0, 3);
      await killedGiving([refused!, ...saved]);
      const after = dated(14 / 60);

      const read = await landing(
        [
          // As the undelete of the rewind dated it: the update left it as it was.
          { Id: refused!, Name: 'Before', ...dated(broughtBack) },
          ...saved.map((Id) => ({ Id, Name: 'Then', ...after })),
        ],
        IDS,
      );

      expect(read.stamps).toEqual(
        Object.fromEntries(saved.map((id) => [id, after.LastModifiedDate])),
      );
      expect(read.notes).toEqual([`2 Account ${TAKEN}`]);
    },
  );

  it('keeps an edit made a while after an update whose records it saved at once', async () => {
    await killedGiving(IDS.slice(0, 2));
    const [written, typed] = IDS;

    const read = await landing(
      [
        { Id: written!, Name: 'Then', ...dated(2 / 60) },
        { Id: typed!, Name: 'Typed', ...dated(15 / 60) },
      ],
      IDS,
    );

    expect(read.stamps).toEqual({});
    expect(read.notes).toEqual([`1 Account ${KEPT}`]);
  });

  it('counts once a record two such calls were sent, as the call that wrote it last', async () => {
    await killedGiving(IDS.slice(0, 1));
    machine = SENT + 5 * 60_000;
    await journal.close();
    journal = await begun();
    await killedGiving(IDS.slice(0, 1));
    const [again] = IDS;

    const read = await landing([{ Id: again, Name: 'THEN', ...dated(5.3) }]);

    expect(read.stamps).toEqual({ [again]: dated(5.3).LastModifiedDate });
    expect(read.notes).toEqual([`1 Account ${TAKEN}`]);
  });

  it('takes of an undelete what the org brought back moments after it went, and no edit made later', async () => {
    const plan = [{ objectApiName: 'Account', ids: ACCOUNTS }];
    writing(async () => []);
    await new Promise<void>((went) => {
      const undelete = journal.bringingBack(plan, () => {
        went();
        return new Promise(() => undefined);
      });
      void undelete(ACCOUNTS);
    });
    const [back, edited] = ACCOUNTS;
    const soon = dated(0.3);

    const read = await landing(
      [
        { Id: back, ...soon },
        { Id: edited, ...dated(4) },
      ],
      ACCOUNTS,
    );

    expect(read.stamps).toEqual({ [back]: soon.LastModifiedDate });
    expect(read.notes).toEqual([`1 Account ${TAKEN}`, `1 Account ${KEPT}`]);
  });

  it('asks the org nothing of a rewind whose every call was answered, nor of a delete', async () => {
    const query = vi.fn(async () => ({ records: [] }));
    await journal.keep('Account', [{ Id: ACCOUNTS[0], Name: 'Before' }]);
    await writing(async () => []).update('Account', [{}]);
    await journal.wrote(AHEAD);
    await killedDuring((org) => org.destroy('Account', ACCOUNTS));

    const { org } = asked(12 * 60_000, { query });
    expect(await landedLate(org as never, await journal.facts(), () => false)).toEqual({
      stamps: {},
      notes: [],
    });
    expect(query).not.toHaveBeenCalled();
  });
});
