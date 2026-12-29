import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  account,
  changedSince,
  clock,
  contact,
  liveIds,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  stateOf,
  T0,
  taken,
  takenBeside,
  type RewindTestOrg,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { sendUntilAnswered } from '../../core/engine/sameSentTwice.js';
import { CallsOut } from '../sync/callsOut.js';
import { openCheckpointStore, type OrgCheckpointStore } from './OrgCheckpointStore.js';
import { previewCheckpoint } from './previewCheckpoint.js';
import type { RewindOutcome } from './rewindOrg.js';
import { undoCheckpoint, type UndoCheckpointOutcome } from './undoCheckpoint.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * The undo of a rewind whose last call got no answer: its process was killed
 * during it, or the connection broke, and the org goes on with it. Undone
 * meanwhile, the rewind ended as undone on records the org had yet to write,
 * and no later undo looked at them again.
 */

const now = (): Date => new Date(clock.now);
const MINUTE = 60_000;

let locks: string;
beforeEach(() => {
  locks = mkdtempSync(join(tmpdir(), 'sandforge-undo-locks-'));
  clock.now = T0;
});
afterEach(() => {
  removeTaken();
  rmSync(locks, { recursive: true, force: true });
});

/** The checkpoints of `t` as another process opens them: the killed one's lock went with it. */
function reopened(t: Taken): OrgCheckpointStore {
  const root = dirname(dirname(t.folder.dir));
  const opened = openCheckpointStore({ root, locksDir: locks });
  if (!('store' in opened)) throw new Error('refused');
  return opened.store;
}

type Write = 'destroy' | 'update' | 'create' | 'undelete';

/**
 * `run`, its process killed once a call of `write` is out: the org has the
 * call, and runs it when `finish` is called.
 */
async function killedIn(
  t: Taken,
  write: Write,
  run: () => Promise<unknown>,
): Promise<{ finish: () => Promise<unknown> }> {
  const real = (t.org[write] as (...sent: unknown[]) => Promise<unknown>).bind(t.org);
  let finish: (() => Promise<unknown>) | undefined;
  await new Promise<void>((out, failed) => {
    vi.spyOn(
      t.org as RewindTestOrg & Record<Write, () => Promise<unknown>>,
      write,
    ).mockImplementationOnce(((...sent: unknown[]) => {
      finish = () => real(...sent);
      out();
      return new Promise(() => undefined);
    }) as never);
    run().then((outcome) => failed(new Error(`not killed: ${JSON.stringify(outcome)}`)), failed);
  });
  t.org.ticking = false;
  return { finish: () => finish!() };
}

/** The rewind of `t`, killed so. */
async function killedDuring(
  t: Taken,
  write: Write,
  accepted: { acceptRecreate?: boolean } = {},
): Promise<{ finish: () => Promise<unknown> }> {
  const { previewId } = await previewed(t);
  return killedIn(t, write, () => rewound(t, previewId, { deps: { now }, request: accepted }));
}

/** The undo of the last rewind of `t`, asked by another process, or by the one that holds `store`. */
async function undone(t: Taken, store = reopened(t)): Promise<UndoCheckpointOutcome> {
  const read = await store.read(t.checkpoint.checkpointId);
  const rewindId = read?.checkpoint?.lastRewind?.rewindId;
  if (!read?.checkpoint || rewindId === undefined) throw new Error('no undo is offered');
  return undoCheckpoint(
    { org: t.org, undelete: (ids) => t.org.undelete(ids), store, now },
    { ...request(t), checkpoint: read.checkpoint, rewindId, acceptAutomation: false },
  );
}

/** What an undo refuses while the org may still run `call`. */
const refusedFor = (call: string) => ({
  undone: false,
  refusal: {
    code: 'RUN_WRITING',
    message: expect.stringContaining(`${call} got no answer`) as string,
    retryAt: expect.stringMatching(/Z$/) as string,
  },
});

describe('the undo of a rewind whose call got no answer', () => {
  it('waits for the delete the org may still be running, then brings back what it took', async () => {
    const t = await taken();
    changedSince(t.org);
    const beforeRewind = stateOf(t.org);
    const { finish } = await killedDuring(t, 'destroy');

    clock.now += 5_000;
    const early = await undone(t);
    // The org goes on with the call, which nothing answers any more.
    await finish();

    expect(early).toEqual(refusedFor('their delete'));
    clock.now += 10 * MINUTE;
    const outcome = await undone(t);
    expect(outcome.undone && outcome.result.status).toBe('success');
    expect(stateOf(t.org)).toEqual(beforeRewind);
  });

  it('waits for the update that gives a value back, then gives back the one it wrote over', async () => {
    const t = await taken();
    changedSince(t.org);
    const beforeRewind = stateOf(t.org);
    const { finish } = await killedDuring(t, 'update');

    clock.now += 5_000;
    const early = await undone(t);
    await finish();

    expect(early).toEqual(refusedFor('their update'));
    clock.now += 10 * MINUTE;
    const outcome = await undone(t);
    expect(outcome.undone && outcome.result.status).toBe('success');
    expect(stateOf(t.org)).toEqual(beforeRewind);
  });

  it.each([['update' as const], ['undelete' as const]])(
    'takes back what an %s wrote a minute after the process was killed, and says so',
    async (write) => {
      const t = await taken();
      changedSince(t.org);
      const beforeRewind = stateOf(t.org);
      const { finish } = await killedDuring(t, write);
      clock.now += MINUTE;
      await finish();

      clock.now += 10 * MINUTE;
      const outcome = await undone(t);
      if (!outcome.undone) throw new Error(outcome.refusal.message);

      expect(outcome.result.status).toBe('success');
      expect(stateOf(t.org).live).toEqual(beforeRewind.live);
      expect(outcome.notes.join(' ')).toContain('were taken for what that call wrote');
    },
  );

  it('waits for the undelete, then sends back to the bin what it brought back', async () => {
    const t = await taken();
    changedSince(t.org);
    const beforeRewind = stateOf(t.org);
    const { finish } = await killedDuring(t, 'undelete');

    clock.now += 5_000;
    const early = await undone(t);
    await finish();

    expect(early).toEqual(refusedFor('their undelete'));
    clock.now += 10 * MINUTE;
    const outcome = await undone(t);
    expect(outcome.undone && outcome.result.status).toBe('success');
    expect(stateOf(t.org).live).toEqual(beforeRewind.live);
  });

  it('waits for the call another run left without an answer since the rewind, and names it', async () => {
    const t = await taken();
    changedSince(t.org);
    const beforeRewind = stateOf(t.org);
    const { previewId } = await previewed(t);
    await rewound(t, previewId, { deps: { now } });
    vi.useFakeTimers({ now: clock.now, toFake: ['Date'] });
    const { organizationId } = t.checkpoint.org;
    new CallsOut({ orgId: organizationId, runId: 'sync-1', by: 'sync' }).goes({
      doing: 'update',
      objectApiName: 'Contact',
      rows: 200,
    });

    clock.now += 5_000;
    vi.setSystemTime(clock.now);
    const early = await undone(t);

    expect(early).toEqual({
      undone: false,
      refusal: {
        code: 'RUN_WRITING',
        message: expect.stringMatching(
          /a Sync, 200 Contact record\(s\): their update got no answer.* Undone now, what they write would come after the undo\. No record was written\.$/,
        ) as string,
        retryAt: expect.stringMatching(/Z$/) as string,
      },
    });
    clock.now += 10 * MINUTE;
    vi.setSystemTime(clock.now);
    const outcome = await undone(t);
    expect(outcome.undone && outcome.result.status).toBe('success');
    expect(stateOf(t.org).live).toEqual(beforeRewind.live);
  });

  it('waits for ten minutes from the last send of a call the network broke, which went again', async () => {
    const t = await taken();
    changedSince(t.org);
    const { previewId } = await previewed(t);
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    vi.spyOn(t.org, 'update').mockImplementationOnce(() =>
      sendUntilAnswered(() => Promise.reject(lost), {
        sameTwice: true,
        most: 1,
        wait: async () => void (clock.now += MINUTE),
      }),
    );
    await rewound(t, previewId, { deps: { now } });
    clock.now += 9 * MINUTE;

    // Ten minutes after its journal named the call, nine after it went again.
    const early = await undone(t);

    expect(early).toEqual(refusedFor('their update'));
    clock.now += MINUTE;
    const outcome = await undone(t);
    expect(outcome.undone && outcome.result.status).toBe('success');
  });

  it('names what an insert without an answer left, whose Ids the rewind never had', async () => {
    const t = await taken();
    changedSince(t.org);
    t.org.empty(account(2));
    const before = liveIds(t.org, 'Account');
    const { finish } = await killedDuring(t, 'create', { acceptRecreate: true });

    clock.now += 5_000;
    expect(await undone(t)).toEqual(refusedFor('their insert'));
    await finish();
    const [made] = liveIds(t.org, 'Account').filter((id) => !before.includes(id));

    clock.now += 10 * MINUTE;
    const outcome = await undone(t);
    if (!outcome.undone) throw new Error(outcome.refusal.message);
    expect(outcome.notes).toEqual([
      expect.stringMatching(
        new RegExp(`no undo knows the Ids the org gave them: 1 its user made .*\\(${made}\\)`),
      ),
    ]);
  });

  it('brings back what a delete took before the connection broke, though the rewind then went through', async () => {
    const t = await taken();
    clock.now += MINUTE;
    t.org.add('Contact', { Id: contact(9), LastName: 'New', AccountId: account(1) });
    const beforeRewind = stateOf(t.org);
    const { previewId } = await previewed(t);
    const real = t.org.destroy.bind(t.org);
    vi.spyOn(t.org, 'destroy').mockImplementationOnce(async (objectApiName, ids) => {
      await real(objectApiName, ids);
      throw new Error('socket hang up');
    });
    const result = resultOf(await rewound(t, previewId, { deps: { now } }));
    expect(liveIds(t.org, 'Contact')).not.toContain(contact(9));
    expect(result.rewindId).toMatch(/^rw-/);

    clock.now += 5_000;
    expect(await undone(t)).toEqual(refusedFor('their delete'));
    clock.now += 10 * MINUTE;
    const outcome = await undone(t);

    expect(outcome.undone && outcome.result.status).toBe('success');
    expect(stateOf(t.org)).toEqual(beforeRewind);
  });

  it('is undone at once when every call of it was answered', async () => {
    const t = await taken();
    changedSince(t.org);
    const beforeRewind = stateOf(t.org);
    const { previewId } = await previewed(t);
    resultOf(await rewound(t, previewId, { deps: { now } }));

    clock.now += 5_000;
    const outcome = await undone(t);

    expect(outcome.undone && outcome.result.status).toBe('success');
    expect(stateOf(t.org)).toEqual(beforeRewind);
  });
});

describe('a rewind after a rewind, or an undo, whose call got no answer', () => {
  /** A rewind to the checkpoint of `t`, asked by another process on a preview it asked for. */
  const rewoundAgain = async (t: Taken): Promise<RewindOutcome> => {
    const other = { ...t, store: reopened(t) };
    const { previewId } = await previewed(other);
    return rewound(other, previewId, { deps: { now } });
  };

  /** What a rewind refuses while the org may still run `call`, with when to ask again. */
  const waitsFor = (call: string) => ({
    code: 'RUN_WRITING',
    message: expect.stringContaining(`${call} got no answer`) as string,
    retryAt: expect.stringMatching(/Z$/) as string,
  });

  it('waits for the update of an undo killed during it, then puts the org back as at the checkpoint', async () => {
    const t = await taken();
    changedSince(t.org);
    const { previewId } = await previewed(t);
    resultOf(await rewound(t, previewId, { deps: { now } }));
    clock.now += MINUTE;
    const { finish } = await killedIn(t, 'update', () => undone(t, t.store));

    clock.now += 5_000;
    const early = await rewoundAgain(t);
    const preview = await previewCheckpoint({ org: t.org, store: reopened(t), now }, request(t));
    // The org goes on with the call, which nothing answers any more.
    await finish();

    const refusal = waitsFor('the undo of a rewind, 2 Account record(s): their update');
    expect(early).toEqual({ rewound: false, refusal });
    expect(preview).toMatchObject({ previewed: true, refusal });
    clock.now += 10 * MINUTE;
    const outcome = resultOf(await rewoundAgain(t));
    expect(outcome).toMatchObject({ status: 'success', residual: [] });
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });

  it('waits for the update of a rewind to another checkpoint, not for one of the rewind it takes up', async () => {
    const t = await taken();
    const before = await takenBeside(t, 'After UAT');
    changedSince(t.org);
    const { finish } = await killedDuring(t, 'update');

    clock.now += 5_000;
    const toTheOther = await rewoundAgain(before);
    const takenUp = await rewoundAgain(t);
    await finish();

    const refusal = waitsFor('a rewind, 2 Account record(s): their update');
    expect(toTheOther).toEqual({ rewound: false, refusal });
    expect(resultOf(takenUp)).toMatchObject({ status: 'success', residual: [] });
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });
});
