/**
 * A rewind on an org whose people sign in as the user it writes as: what that
 * user changed, made or deleted before the rewind's first write is never
 * taken for the rewind's own doing, whether it acts on the preview as read,
 * as the command line and a pipeline's step do, or reads the org again, as
 * the panel does. What its own writes set off is taken all the same.
 */

import { existsSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RewindDiff } from '@sandforge/shared';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MEMORY_ORG_USER, type MemoryRow } from '../../test/memoryRemovalOrg.js';
import {
  COLLEAGUE,
  ORG_ID,
  PREVIEWED,
  SINCE,
  T0,
  account,
  automationOf,
  clock,
  contact,
  liveIds,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  stateOf,
  taken,
  undone,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { ChangedBefore } from './changedBeforeWriting.js';
import { markDataChange } from './dataChangeMarks.js';
import { rewindDirOf } from './OrgCheckpointStore.js';
import type { RewindDeps } from './rewindOrg.js';

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

/** The live row of a record, or a failed test. */
function row(t: Taken, objectApiName: string, id: string): MemoryRow {
  const held = t.org.all(objectApiName).find((each) => each.Id === id);
  if (!held) throw new Error(`The org holds no live ${objectApiName} ${id}`);
  return held;
}

/** An account renamed since the checkpoint, the one record the preview lists. */
async function oneRenamed(): Promise<Taken> {
  const t = await taken();
  clock.now = SINCE;
  t.org.edit('Account', account(1), { Name: 'Renamed' }, COLLEAGUE);
  return t;
}

/**
 * A checkpoint its org was rewound to once, whose undo is offered, and the
 * preview of a second rewind that has another plan to make once it asked: of
 * the two accounts it lists, one was changed meanwhile.
 */
async function oneRewoundBefore(): Promise<{
  t: Taken;
  diff: RewindDiff;
  earlier: NonNullable<Taken['checkpoint']['lastRewind']>;
}> {
  const t = await oneRenamed();
  resultOf(await rewound(t, (await previewed(t)).previewId));
  const earlier = (await t.store.read(t.checkpoint.checkpointId))?.checkpoint?.lastRewind;
  if (!earlier) throw new Error('No rewind to undo');
  clock.now += 60_000;
  for (const n of [2, 3]) t.org.edit('Account', account(n), { Industry: 'Retail' }, COLLEAGUE);
  clock.now += 5_000;
  const diff = await previewed(t);
  clock.now += 20_000;
  t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, MEMORY_ORG_USER);
  return { t, diff, earlier };
}

/** Runs `act` in the org a few seconds after the preview, while its question waits for an answer. */
function whileAsked(act: () => void): void {
  clock.now = PREVIEWED + 20_000;
  act();
}

/** Runs `act` once the rewind's first update went through, as the org's automation answers a save. */
function inAnswer(t: Taken, act: () => void): void {
  const update = t.org.update.bind(t.org);
  t.org.update = async (objectApiName, records) => {
    t.org.update = update;
    const answer = await update(objectApiName, records);
    act();
    return answer;
  };
}

describe.each([
  { from: 'the preview as read, as the command line does', reuses: true },
  { from: 'a fresh read, as the panel does', reuses: false },
])('a rewind from $from', ({ reuses }) => {
  const rewind = async (
    t: Taken,
    diff: RewindDiff,
    deps: Partial<RewindDeps> = {},
  ): Promise<ReturnType<typeof resultOf>> =>
    resultOf(
      await rewound(t, diff.previewId, {
        deps,
        request: { acceptUnmask: true, ...(reuses ? { reusesPreview: diff } : {}) },
      }),
    );

  it('leaves a record its own user changed between the preview and the answer, and names it as changed since the preview', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    whileAsked(() =>
      t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, MEMORY_ORG_USER),
    );

    const result = await rewind(t, diff);

    expect(row(t, 'Account', account(1)).Name).toBe('Account one');
    expect(row(t, 'Account', account(3)).Industry).toBe('Changed meanwhile');
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(3)] },
    ]);
    expect(result.restored).toEqual([
      expect.objectContaining({ objectApiName: 'Account', planned: 1, restored: 1 }),
    ]);
  });

  it('never deletes a record its own user made between the preview and the answer', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    whileAsked(() => t.org.add('Account', { Id: account(9), Name: 'Made meanwhile' }));
    row(t, 'Account', account(9)).LastModifiedById = MEMORY_ORG_USER;

    const result = await rewind(t, diff);

    expect(liveIds(t.org, 'Account')).toContain(account(9));
    expect(t.org.deletes).toEqual([]);
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(9)] },
    ]);
  });

  it('leaves in the recycle bin a record its own user deleted between the preview and the answer', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    whileAsked(() => t.org.trash('Contact', contact(3), MEMORY_ORG_USER));

    const result = await rewind(t, diff);

    expect(liveIds(t.org, 'Contact')).not.toContain(contact(3));
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      { objectApiName: 'Contact', reason: 'changedSincePreview', count: 1, ids: [contact(3)] },
    ]);
  });

  it('leaves them all the same when the automation its writes set off changes them again', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    whileAsked(() => {
      t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, MEMORY_ORG_USER);
      t.org.add('Contact', {
        Id: contact(9),
        LastName: 'Made meanwhile',
        AccountId: account(1),
        LastModifiedById: MEMORY_ORG_USER,
      });
    });
    // A flow of the org, on the account given back, dates both anew.
    inAnswer(t, () => {
      t.org.edit('Account', account(3), {}, MEMORY_ORG_USER);
      t.org.edit('Contact', contact(9), {}, MEMORY_ORG_USER);
    });

    const result = await rewind(t, diff);

    expect(row(t, 'Account', account(3)).Industry).toBe('Changed meanwhile');
    expect(liveIds(t.org, 'Contact')).toContain(contact(9));
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      { objectApiName: 'Contact', reason: 'changedSincePreview', count: 1, ids: [contact(9)] },
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(3)] },
    ]);
  });

  it('still takes back what the automation set off by its own writes changes and makes, beside what it leaves', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    whileAsked(() =>
      t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, MEMORY_ORG_USER),
    );
    inAnswer(t, () => {
      t.org.edit('Contact', contact(3), { LastName: 'Set by a flow' }, MEMORY_ORG_USER);
      t.org.add('Contact', {
        Id: contact(9),
        LastName: 'Made by a flow',
        AccountId: account(1),
        LastModifiedById: MEMORY_ORG_USER,
      });
    });

    const result = await rewind(t, diff);

    expect(result.passes).toBe(2);
    expect(row(t, 'Contact', contact(3)).LastName).toBe('Three');
    expect(liveIds(t.org, 'Contact')).not.toContain(contact(9));
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(3)] },
    ]);
  });

  it('leaves what its own user changed after the read it acts on, and before its first write', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    // The org's automation is read once the rewind planned, before it writes.
    const readAutomation: RewindDeps['readAutomation'] = () => {
      clock.now += 5_000;
      t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, MEMORY_ORG_USER);
      return automationOf()();
    };

    const result = await rewind(t, diff, { readAutomation });

    expect(row(t, 'Account', account(3)).Industry).toBe('Changed meanwhile');
    expect(result.residual).toEqual([
      reuses
        ? { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(3)] }
        : {
            objectApiName: 'Account',
            reason: 'changedDuringRewind',
            by: MEMORY_ORG_USER,
            byName: 'Ada Admin',
            count: 1,
            ids: [account(3)],
          },
    ]);
    expect(result.status).toBe(reuses ? 'partial' : 'unstable');
  });

  it.each([
    { by: 'its own user', who: MEMORY_ORG_USER },
    { by: 'a colleague', who: COLLEAGUE },
  ])(
    'leaves what $by saved in a transaction still open as the org was read, dated before that read and shown only after it',
    async ({ who }) => {
      const t = await oneRenamed();
      t.org.edit('Account', account(2), { Industry: 'Retail' }, COLLEAGUE);
      t.org.add('Account', { Id: account(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
      const diff = await previewed(t);
      const readAutomation: RewindDeps['readAutomation'] = () => {
        const now = clock.now;
        clock.now = (reuses ? PREVIEWED : now) - 3_000;
        t.org.edit('Account', account(2), { Name: 'Worked on' }, who);
        t.org.edit('Account', account(9), { Name: 'Worked on' }, who);
        clock.now = now + 5_000;
        return automationOf()();
      };

      const result = await rewind(t, diff, { readAutomation });

      expect(row(t, 'Account', account(1)).Name).toBe('Account one');
      expect(row(t, 'Account', account(2))).toMatchObject({
        Name: 'Worked on',
        Industry: 'Retail',
      });
      expect(liveIds(t.org, 'Account')).toContain(account(9));
      expect(result.status).not.toBe('success');
      expect(result.residual.flatMap(({ ids }) => ids)).toEqual(
        expect.arrayContaining([account(2), account(9)]),
      );
    },
  );

  it('gives back and deletes the rest of what was confirmed, and leaves a record confirmed that its own user changed again', async () => {
    const t = await oneRenamed();
    t.org.edit('Account', account(2), { Industry: 'Retail' }, COLLEAGUE);
    for (const n of [8, 9]) {
      t.org.add('Account', { Id: account(n), Name: 'Made since', LastModifiedById: COLLEAGUE });
    }
    const diff = await previewed(t);
    whileAsked(() => {
      t.org.edit('Account', account(2), { Name: 'Worked on' }, MEMORY_ORG_USER);
      t.org.edit('Account', account(9), { Name: 'Worked on' }, MEMORY_ORG_USER);
    });

    const result = await rewind(t, diff);

    expect(row(t, 'Account', account(1)).Name).toBe('Account one');
    expect(row(t, 'Account', account(2))).toMatchObject({ Name: 'Worked on', Industry: 'Retail' });
    expect(liveIds(t.org, 'Account')).toEqual([1, 2, 3, 9].map(account));
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      expect.objectContaining({
        reason: 'changedSincePreview',
        count: 2,
        ids: expect.arrayContaining([account(2), account(9)]) as unknown,
      }),
    ]);
  });

  it('is undone to the org as its answer found it, what it left included', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    whileAsked(() => {
      t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, MEMORY_ORG_USER);
      t.org.add('Account', { Id: account(9), Name: 'Made meanwhile' });
    });
    const answered = stateOf(t.org);
    const { rewindId } = await rewind(t, diff);

    await undone(t, rewindId);

    expect(stateOf(t.org)).toEqual(answered);
  });
});

describe('a rewind from the preview as read, of records changed again since', () => {
  const rewind = async (
    t: Taken,
    diff: RewindDiff,
    deps: Partial<RewindDeps> = {},
  ): Promise<Extract<Awaited<ReturnType<typeof rewound>>, { rewound: true }>> => {
    const outcome = await rewound(t, diff.previewId, {
      deps,
      request: { acceptUnmask: true, reusesPreview: diff },
    });
    if (!outcome.rewound) throw new Error(`refused: ${outcome.refusal.message}`);
    return outcome;
  };

  it('undoes nothing of a masking that ended before the answer, on the records it was asked to give back and on the others', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Industry: 'Retail' }, COLLEAGUE);
    t.org.edit('Account', account(2), { Industry: 'Retail' }, COLLEAGUE);
    const diff = await previewed(t, { acceptUnmask: true });
    whileAsked(() => {
      for (const n of [1, 2, 3]) {
        t.org.edit('Account', account(n), { Name: `Masked ${n}` }, MEMORY_ORG_USER);
      }
    });
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Account.Name'] },
      { root: t.store.root, now: new Date(clock.now) },
    );
    const answered = stateOf(t.org);

    const { result } = await rewind(t, diff);

    expect(stateOf(t.org)).toEqual(answered);
    expect(result.status).toBe('failure');
    expect(result.residual).toEqual([
      {
        objectApiName: 'Account',
        reason: 'changedSincePreview',
        count: 3,
        ids: [account(1), account(2), account(3)],
      },
    ]);
  });

  it('names a colleague’s change as made during the rewind, though its automation dated the record again', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    whileAsked(() =>
      t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, COLLEAGUE),
    );
    inAnswer(t, () => t.org.edit('Account', account(3), {}, MEMORY_ORG_USER));

    const { result } = await rewind(t, diff);

    expect(row(t, 'Account', account(3)).Industry).toBe('Changed meanwhile');
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      expect.objectContaining({
        reason: 'changedDuringRewind',
        by: COLLEAGUE,
        ids: [account(3)],
      }),
    ]);
  });

  it('keeps an account to delete for a contact its own user made under it meanwhile', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.add('Account', { Id: account(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
    const diff = await previewed(t);
    whileAsked(() =>
      t.org.add('Contact', {
        Id: contact(9),
        LastName: 'Made meanwhile',
        AccountId: account(9),
        LastModifiedById: MEMORY_ORG_USER,
      }),
    );

    const { result } = await rewind(t, diff);

    expect(liveIds(t.org, 'Account')).toContain(account(9));
    expect(liveIds(t.org, 'Contact')).toContain(contact(9));
    expect(result.residual).toEqual([
      expect.objectContaining({ reason: 'changedSincePreview', ids: [contact(9)] }),
      expect.objectContaining({ reason: 'kept', ids: [account(9)] }),
    ]);
  });

  it('takes no change of its own user for its own in an object it could not ask what changed in, and says so', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.edit('Contact', contact(1), { LastName: 'Renamed' }, COLLEAGUE);
    const diff = await previewed(t);
    whileAsked(() =>
      t.org.edit('Account', account(3), { Industry: 'Changed meanwhile' }, MEMORY_ORG_USER),
    );
    const readAutomation: RewindDeps['readAutomation'] = () => {
      t.org.refuseRead.set('Account', { errorCode: 'QUERY_TIMEOUT', message: 'Took too long' });
      return automationOf()();
    };
    inAnswer(t, () => t.org.refuseRead.clear());

    const { result, notes } = await rewind(t, diff, { readAutomation });

    expect(row(t, 'Contact', contact(1)).LastName).toBe('One');
    expect(row(t, 'Account', account(3)).Industry).toBe('Changed meanwhile');
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(3)] },
    ]);
    expect(notes).toEqual([
      expect.stringMatching(
        /^What changed in Account just before the rewind wrote .*Took too long/,
      ),
    ]);
  });

  it('leaves the records confirmed of an object it could not ask what changed in, and names them', async () => {
    const t = await oneRenamed();
    t.org.edit('Contact', contact(1), { LastName: 'Renamed' }, COLLEAGUE);
    t.org.add('Account', { Id: account(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
    const diff = await previewed(t);
    whileAsked(() => {
      t.org.edit('Account', account(1), { Name: 'Worked on' }, MEMORY_ORG_USER);
      t.org.edit('Account', account(9), { Name: 'Worked on' }, MEMORY_ORG_USER);
    });
    const readAutomation: RewindDeps['readAutomation'] = () => {
      t.org.refuseRead.set('Account', { errorCode: 'QUERY_TIMEOUT', message: 'Took too long' });
      return automationOf()();
    };
    inAnswer(t, () => t.org.refuseRead.clear());

    const { result, notes } = await rewind(t, diff, { readAutomation });

    expect(row(t, 'Contact', contact(1)).LastName).toBe('One');
    expect(row(t, 'Account', account(1)).Name).toBe('Worked on');
    expect(row(t, 'Account', account(9)).Name).toBe('Worked on');
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      expect.objectContaining({
        reason: 'changedSincePreview',
        count: 2,
        ids: expect.arrayContaining([account(1), account(9)]) as unknown,
      }),
    ]);
    expect(notes).toEqual([expect.stringMatching(/^What changed in Account .*Took too long/)]);
  });

  it('keeps an account to delete for an older contact moved under it, that its own user changed again meanwhile', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.add('Account', { Id: account(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
    t.org.edit('Contact', contact(1), { AccountId: account(9) }, COLLEAGUE);
    const diff = await previewed(t);
    whileAsked(() => t.org.edit('Contact', contact(1), { LastName: 'Worked on' }, MEMORY_ORG_USER));

    const { result } = await rewind(t, diff);

    expect(row(t, 'Contact', contact(1))).toMatchObject({
      LastName: 'Worked on',
      AccountId: account(9),
    });
    expect(liveIds(t.org, 'Account')).toContain(account(9));
    expect(result.residual).toContainEqual(
      expect.objectContaining({ reason: 'changedSincePreview', ids: [contact(1)] }),
    );
  });

  it.each([
    { by: 'its own user', who: MEMORY_ORG_USER },
    { by: 'a colleague', who: COLLEAGUE },
  ])('deletes an account though $by deleted the contact under it meanwhile', async ({ who }) => {
    const t = await taken();
    clock.now = SINCE;
    t.org.add('Account', { Id: account(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
    t.org.add('Contact', {
      Id: contact(9),
      LastName: 'Made since',
      AccountId: account(9),
      LastModifiedById: COLLEAGUE,
    });
    const diff = await previewed(t);
    whileAsked(() => t.org.trash('Contact', contact(9), who));

    const { result } = await rewind(t, diff);

    expect(liveIds(t.org, 'Account')).not.toContain(account(9));
    expect(result.status).toBe('success');
    expect(result.residual).toEqual([]);
  });

  it('stopped as it asks what changed meanwhile, writes nothing and leaves nothing to undo', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    const before = stateOf(t.org);
    const stop = new AbortController();
    // The last thing it is told before its journal opens and it asks.
    const { result } = await rewind(t, diff, {
      signal: stop.signal,
      onWriting: () => stop.abort(),
    });

    expect(result.status).toBe('cancelled');
    expect(stateOf(t.org)).toEqual(before);
    const kept = await t.store.read(t.checkpoint.checkpointId);
    expect(kept?.checkpoint?.lastRewind).toBeUndefined();
  });

  it('stopped once the org answered, as it plans again, writes nothing and keeps the undo of the rewind before it', async () => {
    const { t, diff, earlier } = await oneRewoundBefore();
    const before = stateOf(t.org);
    const stop = new AbortController();
    // Told of what it could not read, it has its answer and plans again.
    vi.spyOn(ChangedBefore.prototype, 'notes').mockImplementationOnce(() => {
      stop.abort();
      return [];
    });

    const { result } = await rewind(t, diff, { signal: stop.signal });

    expect(result.status).toBe('cancelled');
    expect(result.undo).toBeUndefined();
    expect(stateOf(t.org)).toEqual(before);
    const kept = await t.store.read(t.checkpoint.checkpointId);
    expect(kept?.checkpoint?.lastRewind).toEqual(earlier);
    expect(existsSync(rewindDirOf(t.folder, result.rewindId))).toBe(false);

    await undone(t, earlier.rewindId);
    expect(row(t, 'Account', account(1)).Name).toBe('Renamed');
  });

  it('failed as it plans again, leaves the checkpoint its last rewind and the undo of it', async () => {
    const { t, diff, earlier } = await oneRewoundBefore();
    const before = stateOf(t.org);
    vi.spyOn(ChangedBefore.prototype, 'notes').mockImplementationOnce(() => {
      throw new Error('No space left on this machine');
    });

    await expect(rewind(t, diff)).rejects.toThrow('No space left on this machine');

    expect(stateOf(t.org)).toEqual(before);
    const kept = await t.store.read(t.checkpoint.checkpointId);
    expect(kept?.checkpoint?.lastRewind).toEqual(earlier);
  });
});

describe('a rewind that reads the org again', () => {
  it('leaves a record confirmed that changed as that read went, though the read found it so', async () => {
    const t = await oneRenamed();
    const diff = await previewed(t);
    // Its first act is to ask the org its time: the read counts from there.
    const serverTime = t.org.serverTime.bind(t.org);
    let begun = false;
    t.org.serverTime = async () => {
      const at = await serverTime();
      if (!begun) {
        begun = true;
        clock.now += 3_000;
        t.org.edit('Account', account(1), { Name: 'Worked on' }, MEMORY_ORG_USER);
      }
      return at;
    };

    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptUnmask: true } }));

    expect(row(t, 'Account', account(1)).Name).toBe('Worked on');
    expect(result.status).toBe('unstable');
    expect(result.residual).toEqual([
      {
        objectApiName: 'Account',
        reason: 'changedDuringRewind',
        by: MEMORY_ORG_USER,
        byName: 'Ada Admin',
        count: 1,
        ids: [account(1)],
      },
    ]);
  });

  it('leaves a record confirmed a colleague changed again before the answer, and names it as changed since the preview', async () => {
    const t = await oneRenamed();
    t.org.edit('Account', account(2), { Industry: 'Retail' }, COLLEAGUE);
    const diff = await previewed(t);
    whileAsked(() => t.org.edit('Account', account(1), { Name: 'Worked on' }, COLLEAGUE));

    const result = resultOf(await rewound(t, diff.previewId));

    expect(row(t, 'Account', account(1)).Name).toBe('Worked on');
    expect(row(t, 'Account', account(2)).Industry).toBe('Energy');
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(1)] },
    ]);
  });

  it('leaves as it is a record to bring back that someone brought back and worked on before the answer', async () => {
    const t = await oneRenamed();
    t.org.trash('Contact', contact(3), COLLEAGUE);
    const diff = await previewed(t);
    clock.now = PREVIEWED + 20_000;
    await t.org.undelete([contact(3)]);
    t.org.edit('Contact', contact(3), { LastName: 'Worked on' }, COLLEAGUE);

    const result = resultOf(await rewound(t, diff.previewId));

    expect(row(t, 'Contact', contact(3)).LastName).toBe('Worked on');
    expect(row(t, 'Account', account(1)).Name).toBe('Account one');
    expect(result.residual).toEqual([
      { objectApiName: 'Contact', reason: 'changedSincePreview', count: 1, ids: [contact(3)] },
    ]);
  });

  it('has nothing to write when all it was to rewind changed before the answer, and lists it', async () => {
    const t = await oneRenamed();
    t.org.add('Account', { Id: account(9), Name: 'Made since', LastModifiedById: COLLEAGUE });
    const diff = await previewed(t);
    whileAsked(() => {
      for (const n of [1, 9]) {
        t.org.edit('Account', account(n), { Name: 'Worked on' }, MEMORY_ORG_USER);
      }
    });
    const answered = stateOf(t.org);

    const result = resultOf(await rewound(t, diff.previewId));

    expect(stateOf(t.org)).toEqual(answered);
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual([
      expect.objectContaining({
        reason: 'changedSincePreview',
        count: 2,
        ids: expect.arrayContaining([account(1), account(9)]) as unknown,
      }),
    ]);
  });

  /** A rewind of a renamed account and one made since, stopped once the first was given back, `ago` before now. */
  const stoppedOnceGivenBack = async (t: Taken, diff: RewindDiff, ago: number): Promise<void> => {
    const stop = new AbortController();
    inAnswer(t, () => stop.abort());
    const result = resultOf(
      await rewound(t, diff.previewId, {
        deps: { signal: stop.signal, now: () => new Date(Date.now() - ago) },
      }),
    );
    expect(result.status).toBe('cancelled');
    expect(row(t, 'Account', account(1)).Name).toBe('Account one');
  };

  it('taken up on the preview it was stopped on, finishes what it began, and leaves what someone else changed since', async () => {
    const t = await oneRenamed();
    for (const n of [8, 9]) {
      t.org.add('Account', { Id: account(n), Name: 'Made since', LastModifiedById: COLLEAGUE });
    }
    const diff = await previewed(t);
    await stoppedOnceGivenBack(t, diff, 0);
    // The automation of the org answers the give-back, and a colleague works on another.
    t.org.edit('Account', account(1), { Industry: 'Set by a flow' }, MEMORY_ORG_USER);
    t.org.edit('Account', account(9), { Name: 'Worked on' }, COLLEAGUE);

    const result = resultOf(await rewound(t, diff.previewId));

    expect(row(t, 'Account', account(1)).Industry).toBe('Energy');
    expect(liveIds(t.org, 'Account')).toEqual([1, 2, 3, 9].map(account));
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(9)] },
    ]);
  });

  it('taken up on a preview made after the stop, leaves what its own user changed since that preview', async () => {
    const t = await oneRenamed();
    for (const n of [8, 9]) {
      t.org.add('Account', { Id: account(n), Name: 'Made since', LastModifiedById: COLLEAGUE });
    }
    await stoppedOnceGivenBack(t, await previewed(t), 60_000);
    clock.now += 60_000;
    const diff = await previewed(t);
    clock.now += 20_000;
    t.org.edit('Account', account(9), { Name: 'Worked on' }, MEMORY_ORG_USER);

    const result = resultOf(await rewound(t, diff.previewId));

    expect(liveIds(t.org, 'Account')).toEqual([1, 2, 3, 9].map(account));
    expect(result.residual).toEqual([
      { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [account(9)] },
    ]);
  });
});
