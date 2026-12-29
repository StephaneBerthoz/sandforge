import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkpointRefusalWords, type OrgCheckpoint } from '@sandforge/shared';

import {
  openCheckpointStore,
  type CheckpointFolder,
  type CheckpointRead,
  type OrgCheckpointStore,
  type OrgLock,
} from './OrgCheckpointStore.js';
import { CallsOut } from '../sync/callsOut.js';
import { remakingUnderway, type RemakingInput } from './remakingUnderway.js';
import type { RewindWrites } from './rewindCalls.js';
import { openRewindJournal, type RewindJournal } from './rewindJournal.js';

const ORG_ID = '00D000000000001AAA';
const ACCOUNTS = ['001000000000001AAA', '001000000000002AAA'];
/** When the insert went, by this machine's clock, and how far ahead the org's stands. */
const SENT = Date.parse('2026-10-22T15:00:00.000Z');
const AHEAD = 90_000;

const CHECKPOINT = 'ck-20261022-140512-a1b2';

/** What a rewind to the checkpoint `checkpointId` takes. */
const takesOf = (checkpointId: string): RemakingInput['takes'] =>
  ({
    checkpoint: { checkpointId, objects: [{ objectApiName: 'Account' }] },
    bodies: new Map(),
  }) as unknown as RemakingInput['takes'];

describe('remakingUnderway', () => {
  let dir: string;
  let store: OrgCheckpointStore;
  let folder: CheckpointFolder;
  let lock: OrgLock;
  let journal: RewindJournal;
  /** What the checkpoint's file says of its last rewind, beside its id. */
  let last: Partial<NonNullable<OrgCheckpoint['lastRewind']>>;
  let machine: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-remaking-'));
    const opened = openCheckpointStore({
      root: join(dir, 'checkpoints'),
      locksDir: join(dir, 'locks'),
    });
    if (!('store' in opened)) throw new Error('refused');
    store = opened.store;
    folder = await store.create(ORG_ID, CHECKPOINT);
    const taken = store.lock(ORG_ID, 'rewind', folder.checkpointId);
    if (!('lock' in taken)) throw new Error('the org’s lock is held');
    lock = taken.lock;
    machine = SENT;
    last = {};
    journal = await openRewindJournal({
      folder,
      lock,
      startedAt: new Date(SENT + AHEAD).toISOString(),
      userId: '005000000000001AAA',
      now: () => new Date(machine),
    });
  });

  afterEach(async () => {
    await journal.close();
    lock.release();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The guard, `after` the insert went, on a read of the org begun `readAfter` it, of a rewind to `to`. */
  const asked = (
    after: number,
    readAfter = after,
    to = CHECKPOINT,
  ): ReturnType<typeof remakingUnderway> => {
    machine = SENT + after;
    const read = {
      folder,
      checkpoint: { lastRewind: { rewindId: journal.rewindId, ...last } },
    } as unknown as CheckpointRead;
    return remakingUnderway({
      store: { checkpointsOf: async () => [read] },
      organizationId: ORG_ID,
      orgName: 'DEV-ED',
      org: { serverTime: async () => new Date(machine + AHEAD).toISOString() },
      readAt: new Date(SENT + AHEAD + readAfter).toISOString(),
      nothingDone: 'No record was written.',
      takes: takesOf(to),
      now: () => new Date(machine),
    });
  };

  it('refuses until ten minutes after the insert went, by the org’s clock, and names when on this machine’s', async () => {
    await journal.recreating('Account', ACCOUNTS);

    const refused = await asked(4 * 60_000);
    expect(refused).toEqual([
      {
        code: 'RUN_WRITING',
        message:
          'The last rewind of DEV-ED stopped during the call that made 2 Account record(s) again, ' +
          'which Salesforce may still be running, ten minutes at most after it went: made again ' +
          'now, they would be there twice. Rewind again from 2026-10-22T15:10:00Z, in about 6 ' +
          'minute(s). No record was written.',
        retryAt: '2026-10-22T15:10:00Z',
      },
    ]);
    // Every word of it known to the page, which says it in its own language.
    expect(checkpointRefusalWords(refused[0]?.message ?? '')).toEqual([
      {
        key: 'checkpoint.refused.underway.remaking',
        params: {
          org: 'DEV-ED',
          count: 2,
          apiName: 'Account',
          until: '2026-10-22T15:10:00Z',
          minutes: 6,
        },
      },
      { key: 'checkpoint.refused.nothing.written', params: {} },
    ]);
    expect(await asked(10 * 60_000)).toEqual([]);
  });

  it('refuses a read of the org made before the insert was over, though it is by now', async () => {
    await journal.recreating('Account', ACCOUNTS);

    const [refusal] = await asked(15 * 60_000, 4 * 60_000);

    expect(refusal?.message).toContain('may have written after DEV-ED was read. Rewind again');
    expect(refusal).not.toHaveProperty('retryAt');
    expect(checkpointRefusalWords(refusal?.message ?? '')?.map(({ key }) => key)).toEqual([
      'checkpoint.refused.underway.remade',
      'checkpoint.refused.nothing.written',
    ]);
  });

  it('holds the rewind after an undo of the one that stopped, which took back nothing of the insert', async () => {
    await journal.recreating('Account', ACCOUNTS);
    await journal.undone({}, 'success');
    last = { undoneAt: new Date(SENT + 60_000).toISOString() };

    expect(await asked(2 * 60_000)).toHaveLength(1);
  });

  it.each([
    [
      'its answer came',
      () => journal.recreated('Account', [{ from: ACCOUNTS[0], id: ACCOUNTS[1] }]),
    ],
    ['the org refused every record', () => journal.wrote()],
    ['the rewind went on', () => journal.relinked([{ from: ACCOUNTS[0], id: ACCOUNTS[1] }])],
  ])('refuses nothing once %s', async (_what, then) => {
    await then();

    expect(await asked(60_000)).toEqual([]);
  });

  it('refuses nothing after a rewind that went through, or none at all, or whose journal is lost', async () => {
    await journal.recreating('Account', ACCOUNTS);
    last = { endedAt: new Date(SENT).toISOString() };
    expect(await asked(60_000)).toEqual([]);

    last = { rewindId: 'rw-20261022-150000-ffff' };
    expect(await asked(60_000)).toEqual([]);

    expect(
      await remakingUnderway({
        store: { checkpointsOf: async () => [{ folder } as CheckpointRead] },
        organizationId: ORG_ID,
        orgName: 'DEV-ED',
        org: { serverTime: async () => new Date(SENT).toISOString() },
        readAt: new Date(SENT).toISOString(),
        nothingDone: 'No record was written.',
        takes: takesOf(CHECKPOINT),
      }),
    ).toEqual([]);
  });

  it('refuses for a call of another run beside the insert of the last rewind, each said', async () => {
    await journal.recreating('Account', ACCOUNTS);
    const masking = new CallsOut({ orgId: ORG_ID, runId: 'mask-1', by: 'masking' });
    masking.goes({ doing: 'update', objectApiName: 'Account', rows: 7 });

    const [insert, other, ...more] = await asked(60_000);

    expect(insert?.message).toContain('The last rewind of DEV-ED stopped during the call');
    expect(other).toMatchObject({
      code: 'RUN_WRITING',
      message: expect.stringContaining('a masking, 7 Account record(s): '),
    });
    expect(more).toEqual([]);
  });

  describe('whose update got no answer', () => {
    const ANOTHER = 'ck-20261022-120000-c3d4';
    beforeEach(async () => {
      const lost = { update: () => Promise.reject(new Error('socket hang up')) };
      const org = journal.namingCalls(lost as never, () => AHEAD) as RewindWrites;
      await expect(org.update('Account', [{ Id: ACCOUNTS[0] }])).rejects.toThrow();
    });

    it('holds no rewind that takes it up, which writes the same values', async () => {
      expect(await asked(60_000)).toEqual([]);
    });

    it.each([
      ['a rewind to another checkpoint', undefined, ANOTHER],
      ['the rewind after its undo', new Date(SENT + 30_000).toISOString(), CHECKPOINT],
    ])('holds %s until the org cannot be running it', async (_which, undoneAt, to) => {
      last = undoneAt !== undefined ? { undoneAt } : {};

      expect(await asked(60_000, 60_000, to)).toEqual([
        {
          code: 'RUN_WRITING',
          message: expect.stringContaining(
            'a rewind, 1 Account record(s): their update got no answer',
          ) as string,
          retryAt: '2026-10-22T15:10:00Z',
        },
      ]);
      expect(await asked(10 * 60_000, 10 * 60_000, to)).toEqual([]);
    });
  });

  it('says the insert of the rewind before once, to another checkpoint too', async () => {
    await journal.recreating('Account', ACCOUNTS);
    const lost = { create: () => Promise.reject(new Error('socket hang up')) };
    const org = journal.namingCalls(lost as never, () => AHEAD) as RewindWrites;
    await expect(org.create('Account', [{ Name: 'Acme' }])).rejects.toThrow();

    const refusals = await asked(60_000, 60_000, 'ck-20261022-120000-c3d4');

    expect(refusals.map(({ message }) => message)).toEqual([
      expect.stringContaining('The last rewind of DEV-ED stopped during the call'),
    ]);
  });
});
