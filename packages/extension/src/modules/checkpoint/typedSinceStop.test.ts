/**
 * A rewind stopped part way, on an org where someone corrects a record it had
 * given back before it is taken up: what they typed is kept, and the undo of
 * the rewind gives that back, not the value from before the rewind.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RewindDiff } from '@sandforge/shared';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MAY_BE_WRITTEN_THEN_CHANGED } from '../../core/common/changedSinceSent.js';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { MEMORY_ORG_USER, type MemoryRow } from '../../test/memoryRemovalOrg.js';
import {
  AUTOMATED_PROCESS,
  COLLEAGUE,
  SINCE,
  T0,
  account,
  clock,
  contact,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
  undone,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { GivenBack, givenBackOfRewind } from './givenBack.js';
import { readRewindJournal } from './rewindJournal.js';
import { someonesSince } from './typedSinceStop.js';

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

const nameOf = (t: Taken, n: number): unknown => held(t, n).Name;

function held(t: Taken, n: number): MemoryRow {
  const row = t.org.all('Account').find(({ Id }) => Id === account(n));
  if (!row) throw new Error(`The org holds no live account ${n}`);
  return row;
}

/**
 * Two accounts renamed since the checkpoint and one made since, and a rewind
 * of them stopped once it had given both their names back, a minute and a
 * half ago. With `typed`, that call lost its answer, and the rewind's own user
 * gave the first account that name before it went again: the connection leaves
 * the account, and says so.
 */
async function stopped(typed?: string): Promise<{ t: Taken; diff: RewindDiff }> {
  const t = await taken();
  clock.now = SINCE;
  for (const n of [1, 2]) {
    t.org.edit('Account', account(n), { Name: `Renamed ${n}` }, COLLEAGUE);
  }
  t.org.add('Account', { Id: account(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
  const diff = await previewed(t);
  const stop = new AbortController();
  const update = t.org.update.bind(t.org);
  t.org.update = async (...call) => {
    t.org.update = update;
    const answer = (await update(...call)) as unknown[];
    stop.abort();
    if (typed === undefined) return answer;
    clock.now += 2_000;
    t.org.edit('Account', account(1), { Name: typed }, MEMORY_ORG_USER);
    changedAsItWrote('Account', [account(1)]);
    const errors = [{ statusCode: MAY_BE_WRITTEN_THEN_CHANGED, message: 'Changed', fields: [] }];
    return call[1].map(({ Id }, at) =>
      Id === account(1) ? { id: Id, success: false, errors } : answer[at],
    );
  };
  const result = resultOf(
    await rewound(t, diff.previewId, {
      deps: { signal: stop.signal, now: () => new Date(Date.now() - 90_000) },
    }),
  );
  expect(result.status).toBe('cancelled');
  expect([nameOf(t, 1), nameOf(t, 2)]).toEqual([typed ?? 'Account one', 'Account two']);
  return { t, diff };
}

const KEPT =
  '1 Account record(s) the rewind had given back were changed by someone since it stopped: what ' +
  'they typed is kept, and Undo gives that back, not the values from before the rewind.';
const GIVEN =
  '1 Account record(s) someone changed while the rewind was stopped, before it was taken up, ' +
  'hold what they typed then, not the values from before the rewind.';

describe('a rewind taken up once someone corrected a record it had given back', () => {
  it.each([
    { who: 'a colleague', by: COLLEAGUE },
    { who: 'its own user', by: MEMORY_ORG_USER },
  ])('writes over what $who typed, keeps it, and its undo gives that back', async ({ by }) => {
    const { t } = await stopped();
    clock.now += 120_000;
    t.org.edit('Account', account(1), { Name: 'Typed', Industry: 'Typed industry' }, by);
    clock.now += 60_000;

    const again = await rewound(t, (await previewed(t)).previewId);

    const result = resultOf(again);
    expect(held(t, 1)).toMatchObject({ Name: 'Account one', Industry: 'Energy' });
    if (!again.rewound) throw new Error('refused');
    expect(again.notes).toContain(KEPT);
    expect(result.typedSinceStop).toEqual([{ objectApiName: 'Account', count: 1 }]);

    const undo = await undone(t, result.rewindId);

    expect(held(t, 1)).toMatchObject({ Name: 'Typed', Industry: 'Typed industry' });
    expect(nameOf(t, 2)).toBe('Renamed 2');
    expect(undo.notes).toContain(GIVEN);
    expect(undo.typedSinceStop).toEqual([{ objectApiName: 'Account', count: 1 }]);
    expect(undo.status).toBe('success');
  });

  it.each([
    { who: 'a colleague', by: COLLEAGUE },
    { who: 'its own user', by: MEMORY_ORG_USER },
  ])(
    'taken up on the preview it was stopped on, leaves what $who typed since, its undo too, and says none was written over',
    async ({ by }) => {
      const { t, diff } = await stopped();
      clock.now += 120_000;
      t.org.edit('Account', account(1), { Name: 'Typed' }, by);

      const again = await rewound(t, diff.previewId);

      const result = resultOf(again);
      expect(nameOf(t, 1)).toBe('Typed');
      expect(result.residual).toEqual([
        { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(1)] },
      ]);
      expect(result.typedSinceStop).toBeUndefined();
      if (!again.rewound) throw new Error('refused');
      expect(again.notes).not.toContain(KEPT);

      const undo = await undone(t, result.rewindId);

      expect(nameOf(t, 1)).toBe('Typed');
      expect(nameOf(t, 2)).toBe('Renamed 2');
      expect(undo.typedSinceStop).toBeUndefined();
      expect(undo.notes).not.toContain(GIVEN);
    },
  );

  it('takes nothing for typed that the automation of the org left as it answered', async () => {
    const { t } = await stopped();
    t.org.edit('Account', account(1), { Name: 'Set by a flow' }, MEMORY_ORG_USER);
    t.org.edit('Account', account(2), { Name: 'Set by the platform' }, AUTOMATED_PROCESS);
    clock.now += 180_000;

    const again = await rewound(t, (await previewed(t)).previewId);

    const result = resultOf(again);
    if (!again.rewound) throw new Error('refused');
    expect(again.notes.join(' ')).not.toContain('typed');
    const undo = await undone(t, result.rewindId);
    expect([nameOf(t, 1), nameOf(t, 2)]).toEqual(['Renamed 1', 'Renamed 2']);
    expect(undo.notes.join(' ')).not.toContain('typed');
  });

  it('stopped twice, gives back what was typed after each stop', async () => {
    const { t } = await stopped();
    clock.now += 120_000;
    t.org.edit('Account', account(1), { Name: 'Typed first' }, COLLEAGUE);
    clock.now += 60_000;
    const stop = new AbortController();
    const diff = await previewed(t);
    const update = t.org.update.bind(t.org);
    t.org.update = async (...call) => {
      t.org.update = update;
      const answer = await update(...call);
      stop.abort();
      return answer;
    };
    const second = resultOf(
      await rewound(t, diff.previewId, {
        deps: { signal: stop.signal, now: () => new Date(Date.now() - 80_000) },
      }),
    );
    expect(second.status).toBe('cancelled');
    expect(nameOf(t, 1)).toBe('Account one');
    clock.now += 120_000;
    t.org.edit('Account', account(2), { Name: 'Typed second' }, COLLEAGUE);
    clock.now += 60_000;

    const result = resultOf(await rewound(t, (await previewed(t)).previewId));
    expect(result.rewindId).toBe(second.rewindId);
    await undone(t, result.rewindId);

    expect([nameOf(t, 1), nameOf(t, 2)]).toEqual(['Typed first', 'Typed second']);
  });
});

describe('a rewind taken up once its own user changed a record as a call of it waited', () => {
  it('writes over it on a preview that shows it, keeps what they typed, and its undo gives that back', async () => {
    const { t } = await stopped('Typed');
    clock.now += 20_000;

    const again = await rewound(t, (await previewed(t)).previewId);

    const { rewindId, typedSinceStop } = resultOf(again);
    expect(nameOf(t, 1)).toBe('Account one');
    if (!again.rewound) throw new Error('refused');
    expect(again.notes).toContain(KEPT);
    expect(typedSinceStop).toEqual([{ objectApiName: 'Account', count: 1 }]);
    // Given back since, on their word: the record is the rewind's again.
    const { changedAsItWrote: left } = await readRewindJournal(t.folder, rewindId ?? '');
    expect(left).toBeUndefined();

    const undo = await undone(t, rewindId);

    expect([nameOf(t, 1), nameOf(t, 2)]).toEqual(['Typed', 'Renamed 2']);
    expect(undo.notes).toContain(GIVEN);
  });

  it.each([
    ['on the same preview, which does not show it', 'Typed', false],
    ['which has nothing to give back on it', 'Account one', true],
  ])('leaves it as theirs, %s', async (_, typed, previewedAgain) => {
    const { t, diff } = await stopped(typed);
    clock.now += 20_000;

    const { previewId } = previewedAgain ? await previewed(t) : diff;
    const { rewindId } = resultOf(await rewound(t, previewId));

    expect(nameOf(t, 1)).toBe(typed);
    // The removal of the run that made the record is told so too.
    const list = await GivenBack.read(givenBackOfRewind(t.folder, rewindId ?? ''));
    expect(list?.size).toBe(1);
    expect(list?.spans.flatMap((span) => span.changedAsItWrote ?? [])).toEqual([account(1)]);

    const undo = await undone(t, rewindId);

    expect([nameOf(t, 1), nameOf(t, 2)]).toEqual([typed, 'Renamed 2']);
    expect(undo.keptAsChanged).toEqual([
      { objectApiName: 'Account', count: 1, records: [{ id: account(1), by: MEMORY_ORG_USER }] },
    ]);
  });
});

describe('what someone typed meanwhile on a record the undo does not hand back', () => {
  it('goes to the recycle bin with a record the rewind had brought back from it', async () => {
    const t = await taken();
    clock.now = SINCE;
    await t.org.destroy('Account', [account(1)]);
    const diff = await previewed(t);
    const stop = new AbortController();
    await rewound(t, diff.previewId, {
      deps: {
        signal: stop.signal,
        undelete: async (ids) => {
          const answer = await t.org.undelete(ids);
          stop.abort();
          return answer;
        },
        now: () => new Date(Date.now() - 90_000),
      },
    });
    clock.now += 120_000;
    t.org.edit('Account', account(1), { Name: 'Typed' }, COLLEAGUE);
    clock.now += 60_000;
    const result = resultOf(await rewound(t, (await previewed(t)).previewId));
    expect(nameOf(t, 1)).toBe('Account one');

    await undone(t, result.rewindId);

    const inBin = await t.org.connectionQuery(
      `SELECT Id, Name, IsDeleted FROM Account WHERE Id = '${account(1)}'`,
      { scanAll: true },
    );
    expect(inBin.records).toEqual([expect.objectContaining({ Name: 'Typed', IsDeleted: true })]);
  });

  it('stays, counted, when the undo was the one stopped and taken up', async () => {
    const t = await taken();
    clock.now = SINCE;
    for (const n of [1, 2]) {
      t.org.edit('Account', account(n), { Name: `Renamed ${n}` }, COLLEAGUE);
    }
    t.org.edit('Contact', contact(1), { LastName: 'Renamed' }, COLLEAGUE);
    const { rewindId } = resultOf(await rewound(t, (await previewed(t)).previewId));
    const stop = new AbortController();
    const update = t.org.update.bind(t.org);
    t.org.update = async (...call) => {
      t.org.update = update;
      const answer = await update(...call);
      stop.abort();
      return answer;
    };
    expect(await undone(t, rewindId, stop.signal)).toMatchObject({ status: 'cancelled' });
    expect(nameOf(t, 1)).toBe('Account one');
    clock.now += 120_000;
    t.org.edit('Account', account(1), { Name: 'Typed' }, COLLEAGUE);

    const undo = await undone(t, rewindId);

    expect([nameOf(t, 1), nameOf(t, 2)]).toEqual(['Typed', 'Renamed 2']);
    expect(undo.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', restored: 1, keptChanged: 1 }),
    ]);
  });
});

describe('someonesSince', () => {
  const read = {
    head: { userId: '005000000000001AAA', automatedProcessUserId: '005000000000002AAA' },
    passes: [{ startedAt: '2027-01-01T10:00:00.000Z', userId: '005000000000004AAA' }],
    lastWriteAt: '2027-01-01T10:00:00.000Z',
    orgAheadMs: 5_000,
  } as unknown as Parameters<typeof someonesSince>[0];
  const at = (seconds: number): string =>
    new Date(Date.parse('2027-01-01T10:00:00.000Z') + seconds * 1000).toISOString();

  it.each([
    { by: '005000000000003AAA', after: 1, someones: true },
    { by: '005000000000001AAA', after: 65, someones: false },
    { by: '005000000000001', after: 66, someones: true },
    { by: '005000000000004AAA', after: 65, someones: false },
    { by: '005000000000002AAA', after: 900, someones: false },
    { by: undefined, after: 65, someones: false },
    { by: undefined, after: 66, someones: true },
  ])('of $by, $after s after the last write: $someones', ({ by, after, someones }) => {
    const row = { LastModifiedById: by, LastModifiedDate: at(after) };
    expect(someonesSince(read)(row)).toBe(someones);
  });

  it('takes for someone’s any change of a record they changed as a call waited', () => {
    const [Id, other] = ['001000000000001AAA', '001000000000002AAA'];
    const someones = someonesSince({ ...read, changedAsItWrote: [Id] });
    for (const by of ['005000000000001AAA', '005000000000002AAA', undefined]) {
      const row = { LastModifiedById: by, LastModifiedDate: at(1) };
      expect([Id, other].map((id) => someones({ Id: id, ...row }))).toEqual([true, false]);
    }
  });
});
