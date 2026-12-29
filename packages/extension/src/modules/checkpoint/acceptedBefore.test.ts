import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ForgeTargetAutomation } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COLLEAGUE,
  ORG_ID,
  PREVIEWED,
  SINCE,
  T0,
  account,
  changedSince,
  clock,
  contact,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  taken,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { ACCEPTED_FILE, AcceptedBefore, type RewindAccepts } from './acceptedBefore.js';
import { markDataChange } from './dataChangeMarks.js';
import { rewindDirOf } from './OrgCheckpointStore.js';
import { previewCheckpoint, type PreviewDeps } from './previewCheckpoint.js';
import type { RewindDeps } from './rewindOrg.js';
import type { RewindPlan } from './rewindPlan.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What a rewind stopped part way was accepted, for the rewind that takes it
 * up, on the memory org: every question it was asked is answered, for what it
 * was asked about, and for that rewind alone.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

/** What the org runs on an account updated: one flow of each of `names`, as its automation reads. */
const running =
  (...names: string[]): NonNullable<RewindDeps['readAutomation']> =>
  (objects) =>
    Promise.resolve({
      objectsRead: [...objects],
      objects: [
        {
          objectApiName: 'Account',
          flows: names.map((name) => ({
            apiName: name,
            label: name,
            timing: 'afterSave',
            startsOn: 'update',
            condition: 'read',
            permissions: [],
          })),
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 1,
    } as unknown as ForgeTargetAutomation);

/** A rewind of `t` stopped once its first update answered, given `accepts`. */
async function stoppedPartWay(
  t: Taken,
  accepts: RewindAccepts,
  deps: Partial<RewindDeps> = {},
): Promise<string> {
  const { previewId } = await previewed(t, accepts);
  const controller = new AbortController();
  const update = t.org.update.bind(t.org);
  const stopping = vi.spyOn(t.org, 'update').mockImplementation(async (...sent) => {
    const answer = await update(...sent);
    controller.abort();
    return answer;
  });
  const result = resultOf(
    await rewound(t, previewId, {
      request: accepts,
      deps: { ...deps, signal: controller.signal },
    }),
  );
  stopping.mockRestore();
  expect(result.status).toBe('cancelled');
  clock.now += 60_000;
  return result.rewindId;
}

/** What the preview of the rewind that takes it up says, of the checkpoint as it is kept now. */
async function takenUp(
  t: Taken,
  asked: { acceptUnmask?: boolean } = {},
  deps: Partial<PreviewDeps> = {},
) {
  clock.now = Math.max(clock.now, PREVIEWED);
  const kept = await t.store.read(t.checkpoint.checkpointId);
  if (!kept?.checkpoint) throw new Error('the checkpoint is gone');
  const outcome = await previewCheckpoint(
    { org: t.org, store: t.store, ...deps },
    { ...request(t), checkpoint: kept.checkpoint, ...asked },
  );
  if (!outcome.previewed) throw new Error(outcome.refusal.message);
  return outcome.diff;
}

const codeOf = (outcome: Awaited<ReturnType<typeof rewound>>): string | undefined =>
  outcome.rewound ? undefined : outcome.refusal.code;

describe('the automation accepted when a rewind began', () => {
  it('is not asked about again by the rewind that takes it up, and is said by its preview', async () => {
    const t = await taken();
    changedSince(t.org);
    const readAutomation = running('Account changed');
    await stoppedPartWay(t, { acceptAutomation: true }, { readAutomation });
    // Something is left for it to run on.
    t.org.edit('Account', account(1), { Name: 'Again' }, COLLEAGUE);

    const diff = await takenUp(t, {}, { readAutomation });
    expect(diff.acceptedBefore).toEqual(['automation']);

    const result = resultOf(await rewound(t, diff.previewId, { deps: { readAutomation } }));
    expect(result.status).toBe('success');
  });

  it('does not stand for a flow activated since', async () => {
    const t = await taken();
    changedSince(t.org);
    await stoppedPartWay(
      t,
      { acceptAutomation: true },
      { readAutomation: running('Account changed') },
    );
    // Something is left for it to run on.
    t.org.edit('Account', account(1), { Name: 'Again' }, COLLEAGUE);
    const readAutomation = running('Account changed', 'Account noticed');

    const diff = await takenUp(t, {}, { readAutomation });
    expect(diff.acceptedBefore).toBeUndefined();

    expect(codeOf(await rewound(t, diff.previewId, { deps: { readAutomation } }))).toBe(
      'AUTOMATION',
    );
  });

  it('was asked for nothing: a rewind given every flag it did not need answers nothing later', async () => {
    const t = await taken();
    changedSince(t.org);
    await stoppedPartWay(t, { acceptAutomation: true, acceptNoUndo: true, acceptUnseen: true });
    t.org.edit('Account', account(1), { Name: 'Again' }, COLLEAGUE);
    const readAutomation = running('Account changed');

    const { previewId } = await takenUp(t, {}, { readAutomation });
    expect(codeOf(await rewound(t, previewId, { deps: { readAutomation } }))).toBe('AUTOMATION');
  });
});

describe('what DataOps changed since, accepted when a rewind began', () => {
  /** Two names masked since, one of an account, one of a contact, the first of them given back before the stop. */
  const masked = async (): Promise<Taken> => {
    const t = await taken();
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Masked one' });
    t.org.edit('Contact', contact(1), { LastName: 'Masked' });
    clock.now += 1_000;
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Account.Name', 'Contact.LastName'] },
      { root: t.store.root, now: new Date(clock.now) },
    );
    clock.now += 600_000;
    return t;
  };
  const names = (t: Taken): unknown[] => [
    t.org.all('Account').find((row) => row.Id === account(1))?.Name,
    t.org.all('Contact').find((row) => row.Id === contact(1))?.LastName,
  ];
  const stillMasked = (t: Taken): number =>
    names(t).filter((name) => String(name).startsWith('Masked')).length;

  it('gives back the rest of the masked fields without asking, and leaves them masked for who says no', async () => {
    const t = await masked();
    await stoppedPartWay(t, { acceptUnmask: true });
    expect(stillMasked(t)).toBe(1);

    const refused = await takenUp(t, { acceptUnmask: false });
    expect(refused.acceptedBefore).toBeUndefined();
    expect(refused.maskedSince?.givenBack).toBeUndefined();

    const diff = await takenUp(t);
    expect(diff.maskedSince?.givenBack).toBe(true);
    expect(diff.acceptedBefore).toEqual(['unmask']);

    const result = resultOf(await rewound(t, diff.previewId));
    expect(result.status).toBe('success');
    expect(stillMasked(t)).toBe(0);
  });

  it('asks about a masking that ended since', async () => {
    const t = await masked();
    await stoppedPartWay(t, { acceptUnmask: true });
    t.org.edit('Contact', contact(1), { LastName: 'Masked again' });
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Contact.LastName'] },
      { root: t.store.root, now: new Date(clock.now) },
    );
    clock.now += 600_000;

    const diff = await takenUp(t);
    expect(diff.maskedSince?.givenBack).toBeUndefined();
    expect(diff.acceptedBefore).toBeUndefined();

    resultOf(await rewound(t, diff.previewId));
    expect(names(t)[1]).toBe('Masked again');
  });

  it('does not refuse again for a person erased before it began, and refuses for one erased since', async () => {
    const t = await taken();
    changedSince(t.org);
    const erase = (at: number): Promise<void> =>
      markDataChange(
        ORG_ID,
        { kind: 'erased', objects: ['Contact'] },
        { root: t.store.root, now: new Date(at) },
      );
    await erase(SINCE + 1_000);
    await stoppedPartWay(t, { acceptErased: true });

    const { previewId, acceptedBefore } = await takenUp(t);
    expect(acceptedBefore).toEqual(['erased']);
    await erase(clock.now);
    expect(codeOf(await rewound(t, previewId))).toBe('REWIND_PREDATES_ERASURE');
  });
});

describe('the file that keeps it', () => {
  it('names records by Id, runs by name and lists by date, its owner’s alone, and no value of the org', async () => {
    const t = await taken();
    changedSince(t.org);
    const rewindId = await stoppedPartWay(
      t,
      { acceptAutomation: true, acceptRecreate: true },
      { readAutomation: running('Account changed') },
    );
    const file = join(rewindDirOf(t.folder, rewindId), ACCEPTED_FILE);

    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { question: string; ids?: string[]; names?: string[] });
    // A new Id was accepted for what it brings back too, should the bin no longer hold it.
    expect(
      lines.filter(({ question }) => question === 'recreate').flatMap(({ ids }) => ids ?? []),
    ).toContain(account(2));
    expect(lines.find(({ question }) => question === 'automation')?.names).toEqual([
      'giveBack|Account|flow|Account changed',
    ]);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('answers nothing when it cannot be read: every question is asked', async () => {
    const t = await taken();
    changedSince(t.org);
    const readAutomation = running('Account changed');
    const rewindId = await stoppedPartWay(t, { acceptAutomation: true }, { readAutomation });
    writeFileSync(join(rewindDirOf(t.folder, rewindId), ACCEPTED_FILE), '{"question":"autom');
    t.org.edit('Account', account(1), { Name: 'Again' }, COLLEAGUE);

    const { previewId } = await takenUp(t, {}, { readAutomation });
    expect(codeOf(await rewound(t, previewId, { deps: { readAutomation } }))).toBe('AUTOMATION');
  });
});

describe('AcceptedBefore.remakes', () => {
  const left = (reason?: string): RewindPlan =>
    ({
      dir: '/nowhere',
      objects: [],
      undoCannot: [],
      beforeParent: [],
      along: [],
      left: reason ? [{ objectApiName: 'Account', reason, count: 1, ids: [] }] : [],
      recreate: { objects: [] },
      bringBack: { objects: [] },
    }) as unknown as RewindPlan;

  it('lets a rewind accepted new Ids make any record again, and one that has them from before those it was accepted for', async () => {
    const t = await taken();
    changedSince(t.org);
    await stoppedPartWay(t, { acceptRecreate: true });
    const kept = await t.store.read(t.checkpoint.checkpointId);
    if (!kept?.checkpoint) throw new Error('the checkpoint is gone');
    const { store, folder } = t;
    const read = { diff: {}, dir: folder.dir };

    const now = await AcceptedBefore.of(store, folder, kept.checkpoint);
    const given = await now.withPlan({ acceptRecreate: true }, read, () =>
      Promise.resolve({ plan: left() }),
    );
    expect(given.accepts).toEqual({});
    expect(now.remakes([account(9)])).toBe(true);

    const before = await AcceptedBefore.of(store, folder, kept.checkpoint);
    const held = await before.withPlan({}, read, () => Promise.resolve({ plan: left() }));
    expect(held.accepts).toEqual({ acceptRecreate: true });
    expect(before.remakes([account(2)])).toBe(true);
    expect(before.remakes([account(2), account(9)])).toBe(false);

    // Another rewind of the org since: this one starts afresh, with no answer of its own.
    const afresh = await AcceptedBefore.of(store, folder, t.checkpoint);
    expect(
      (await afresh.withPlan({}, read, () => Promise.resolve({ plan: left() }))).accepts,
    ).toEqual({});
  });
});
