import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { MEMORY_ORG_USER, orgStamp } from '../../test/memoryRemovalOrg.js';
import {
  COLLEAGUE,
  LONG_AGO,
  PREVIEWED,
  RewindTestOrg,
  account,
  clock,
  contact,
} from '../../test/rewindTestOrg.js';
import {
  ChangedBefore,
  changedBeforeWriting,
  changedSinceShown,
  whoseChange,
  withChangedAsItWrote,
} from './changedBeforeWriting.js';
import { compositeReader } from './compositeQueries.js';
import { previewDirOf, type CheckpointFolder } from './OrgCheckpointStore.js';
import { deletedSpoolOf, liveSpoolOf } from './orgStreams.js';
import { classFileOf } from './rewindDiff.js';
import { RecordKeySet } from './spooledRunRecords.js';

const OWNERS: ReadonlySet<string> = new Set([MEMORY_ORG_USER.slice(0, 15)]);
/** When the read the rewind acts on began, on the org's clock. */
const READ_AT = new Date(PREVIEWED).toISOString();
const SAID_BY_READ = { since: 'preview' };
const PREVIEW = 'pv-20261022-140712-a1b2';

let dir: string;
let org: RewindTestOrg;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-before-writing-'));
  org = new RewindTestOrg();
  clock.now = LONG_AGO;
  for (const n of [1, 2, 3]) org.add('Account', { Id: account(n), Name: `Account ${n}` });
  org.add('Contact', { Id: contact(1), LastName: 'One' });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const lines = (rows: unknown[]): string => rows.map((row) => `${JSON.stringify(row)}\n`).join('');

/** Ask what changed since a read that kept `live`, `deleted` and `differing` of accounts. */
async function asked(
  kept: {
    live?: unknown[];
    deleted?: unknown[];
    differing?: string[];
    acted?: string[];
    unread?: string[];
  } = {},
  options: { asPreviewed?: boolean; signal?: AbortSignal; shown?: ChangedBefore['shown'] } = {},
): Promise<ChangedBefore | undefined> {
  mkdirSync(dir, { recursive: true });
  if (kept.live) writeFileSync(liveSpoolOf(dir, 'Account'), lines(kept.live));
  if (kept.deleted) writeFileSync(deletedSpoolOf(dir, 'Account'), lines(kept.deleted));
  const differing = (kept.differing ?? []).map((Id) => ({ Id }));
  if (differing.length > 0) {
    writeFileSync(classFileOf(dir, 'Account', 'giveBack'), lines(differing));
  }
  const acted = new RecordKeySet();
  for (const id of kept.acted ?? []) acted.add(id);
  return changedBeforeWriting(
    compositeReader(org, options.signal),
    {
      checkpoint: {
        objects: ['Account', 'Contact'].map((objectApiName) => ({ objectApiName })) as never,
      },
      ...(options.asPreviewed === false ? {} : { reusesPreview: {} }),
    },
    {
      diff: {
        readAt: READ_AT,
        unread: (kept.unread ?? []).map((objectApiName) => ({ objectApiName, reason: 'No' })),
      },
      dir,
    },
    {
      classes: ['giveBack', 'createdSince'],
      records: new Map([['Account', acted]]),
      ...(options.shown ? { shown: options.shown } : {}),
    },
    options.signal,
  );
}

describe('changedBeforeWriting', () => {
  it('asks a row an object, and nothing more of an org nothing changed in', async () => {
    const changed = await asked();

    expect(org.requests).toBe(1);
    expect(changed?.found).toBe(false);
    expect(changed?.notes()).toEqual([]);
  });

  it('holds what was changed, made, deleted and brought back since the read, and by whom', async () => {
    clock.now = PREVIEWED - 60_000;
    org.trash('Account', account(3), COLLEAGUE);
    const bin = org.inBin('Account').map((row) => ({ ...row }));
    clock.now = PREVIEWED + 9_000;
    org.edit('Account', account(1), { Name: 'Changed' }, MEMORY_ORG_USER);
    org.trash('Account', account(2), MEMORY_ORG_USER);
    await org.undelete([account(3)]);
    org.add('Account', { Id: account(4), Name: 'Made', LastModifiedById: COLLEAGUE });

    const changed = await asked({ deleted: bin });

    expect([1, 2, 3, 4].map((n) => changed?.has('Account', account(n)))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(changed?.has('Contact', contact(1))).toBe(false);
    expect([1, 2, 3, 4].filter((n) => changed?.gone(account(n)))).toEqual([2]);
    expect(changed?.said(account(1), OWNERS)).toEqual(SAID_BY_READ);
    expect(changed?.said(account(4), OWNERS)).toEqual({ since: 'read', by: COLLEAGUE });
  });

  it('leaves out what the read already found as it is, changed in the second it began, and what was only stamped again', async () => {
    clock.now = PREVIEWED;
    org.edit('Account', account(1), { Name: 'Changed' }, MEMORY_ORG_USER);
    org.trash('Account', account(2), MEMORY_ORG_USER);
    const live = org.all('Account').map((row) => ({ ...row }));
    const deleted = org.inBin('Account').map((row) => ({ ...row }));
    // A roll-up recalculated moves this stamp alone.
    const third = org.all('Account').find((row) => row.Id === account(3));
    if (third) third.SystemModstamp = orgStamp(PREVIEWED + 5_000);

    const changed = await asked({ live, deleted });

    expect(changed?.found).toBe(false);
  });

  it('holds what a transaction still open as the org was read changed, made and deleted, dated before that read', async () => {
    clock.now = PREVIEWED - 60_000;
    for (const n of [1, 2]) org.edit('Account', account(n), { Name: 'Changed' }, COLLEAGUE);
    org.trash('Account', account(3), COLLEAGUE);
    const live = org.all('Account').map((row) => ({ ...row }));
    const deleted = org.inBin('Account').map((row) => ({ ...row }));
    // Saved four seconds before the read, committed after it.
    clock.now = PREVIEWED - 4_000;
    org.edit('Account', account(1), { Name: 'Worked on' }, MEMORY_ORG_USER);
    org.add('Account', { Id: account(4), Name: 'Made', LastModifiedById: COLLEAGUE });
    org.trash('Contact', contact(1), COLLEAGUE);
    clock.now = PREVIEWED + 9_000;

    const changed = await asked({ live, deleted });

    expect([1, 2, 3, 4].filter((n) => changed?.has('Account', account(n)))).toEqual([1, 4]);
    expect(changed?.gone(contact(1))).toBe(true);
  });

  it('holds what changed as a read made once the rewind was confirmed went, though that read found it so', async () => {
    clock.now = PREVIEWED + 4_000;
    org.edit('Account', account(1), { Name: 'Changed as it read' }, MEMORY_ORG_USER);
    const live = org.all('Account').map((row) => ({ ...row }));

    expect((await asked({ live }, { asPreviewed: false }))?.has('Account', account(1))).toBe(true);
    expect((await asked({ live }))?.has('Account', account(1))).toBe(false);
  });

  it('never leaves to the second pass what the read found differing and the first does not act on, nor an object unread', async () => {
    const changed = await asked({
      differing: [account(1), account(2)],
      acted: [account(1)],
      unread: ['Contact'],
    });

    expect(changed?.mayHold('Account', account(1))).toBe(false);
    expect(changed?.mayHold('Account', account(2))).toBe(true);
    expect(changed?.said(account(2), OWNERS)).toEqual(SAID_BY_READ);
    expect(changed?.mayHold('Contact', contact(1))).toBe(true);
  });

  it('holds what a delete of the rewind left for the change of someone else, named by them, and nothing its own users changed', () => {
    const before = new ChangedBefore(new RecordKeySet(), new Set(), true);

    before.keptFor(account(1), COLLEAGUE, OWNERS);
    before.keptFor(account(2), MEMORY_ORG_USER, OWNERS);
    before.keptFor(account(3), undefined, OWNERS);

    expect([1, 2, 3].map((n) => before.has('Account', account(n)))).toEqual([true, false, false]);
    expect(before.mayHold('Account', account(1))).toBe(true);
    expect(before.gone(account(1))).toBe(false);
  });

  it('says the object it could not read, whose changes are nobody’s it can tell', async () => {
    org.refuseRead.set('Account', { errorCode: 'QUERY_TIMEOUT', message: 'Took too long' });

    const changed = await asked();

    expect(changed?.found).toBe(true);
    expect(changed?.has('Account', account(1))).toBe(true);
    expect(changed?.has('Contact', contact(1))).toBe(false);
    expect(changed?.mayHold('Account', account(1))).toBe(true);
    expect(changed?.mayHold('Contact', contact(1))).toBe(false);
    expect(changed?.notes()).toEqual([expect.stringContaining('Took too long')]);
  });

  it('answers nothing once stopped', async () => {
    const stop = new AbortController();
    stop.abort();

    expect(await asked({}, { signal: stop.signal })).toBeUndefined();
  });
});

describe('changedSinceShown', () => {
  /** The rows two reads of accounts kept, the first with those confirmed of it. */
  const between = async (
    shown: { live?: unknown[]; deleted?: unknown[]; confirmed: string[] },
    fresh: unknown[],
  ): Promise<ChangedBefore> => {
    const folder = { previewsDir: join(dir, 'previews') } as CheckpointFolder;
    const previewDir = previewDirOf(folder, PREVIEW);
    const freshDir = join(dir, 'fresh');
    mkdirSync(previewDir, { recursive: true });
    mkdirSync(freshDir);
    writeFileSync(liveSpoolOf(previewDir, 'Account'), lines(shown.live ?? []));
    writeFileSync(deletedSpoolOf(previewDir, 'Account'), lines(shown.deleted ?? []));
    writeFileSync(
      classFileOf(previewDir, 'Account', 'giveBack'),
      lines(shown.confirmed.map((Id) => ({ Id }))),
    );
    writeFileSync(liveSpoolOf(freshDir, 'Account'), lines(fresh));
    const objects = ['Account', 'Contact'].map((objectApiName) => ({ objectApiName }));
    return changedSinceShown({ checkpoint: { objects }, folder, previewId: PREVIEW }, freshDir, [
      'giveBack',
      'createdSince',
    ]);
  };
  const at = (n: number, seconds: number, by = COLLEAGUE): Record<string, string> => ({
    Id: account(n),
    LastModifiedDate: orgStamp(PREVIEWED + seconds * 1_000),
    LastModifiedById: by,
  });

  it('holds the records confirmed that changed again between the two reads, by anyone, and no other', async () => {
    const changed = await between(
      { live: [at(1, -60), at(2, -60), at(3, -60)], confirmed: [account(1), account(2)] },
      [at(1, -60), at(2, 10, MEMORY_ORG_USER), at(3, 10)],
    );

    expect([1, 2, 3].map((n) => changed.has('Account', account(n)))).toEqual([false, true, false]);
    // Left by the first pass, and never taken for its own by the second.
    expect(changed.mayHold('Account', account(2))).toBe(true);
    expect(changed.said(account(2), OWNERS)).toEqual(SAID_BY_READ);
    expect(changed.found).toBe(false);
  });

  it('holds a record confirmed in the recycle bin that someone brought back since', async () => {
    const changed = await between({ deleted: [at(1, -60)], confirmed: [account(1)] }, [at(1, -60)]);

    expect(changed.has('Account', account(1))).toBe(true);
  });

  it('is still left once the org was asked again before the first write', async () => {
    const shown = await between({ live: [at(1, -60)], confirmed: [account(1)] }, [at(1, 10)]);

    const changed = await asked({}, { asPreviewed: false, shown: shown.shown });

    expect(changed?.has('Account', account(1))).toBe(true);
    expect(changed?.has('Account', account(2))).toBe(false);
  });
});

describe('withChangedAsItWrote', () => {
  it('has the next pass leave what someone changed as the rewind waited, whether or not anything changed before', () => {
    const [none, some] = [undefined, new ChangedBefore(new RecordKeySet(), new Set(), true)];
    for (const early of [none, some]) {
      const held = withChangedAsItWrote(early, [account(1)], MEMORY_ORG_USER);

      expect(held?.has('Account', account(1))).toBe(true);
      expect(held?.mayHold('Account', account(1))).toBe(true);
      expect(held?.gone(account(1))).toBe(false);
      expect(held?.has('Account', account(2))).toBe(false);
      // Theirs, though the org names the rewind's own user, whose change since a preview is nobody's.
      expect(held?.said(account(1), OWNERS)).toEqual({ since: 'read', by: MEMORY_ORG_USER });
    }
    expect(withChangedAsItWrote(undefined, [], MEMORY_ORG_USER)).toBeUndefined();
    expect(withChangedAsItWrote(some, [], MEMORY_ORG_USER)).toBe(some);
  });
});

describe('whoseChange', () => {
  const TR = Date.parse('2026-10-22T14:07:12.731Z');
  const at = (seconds: number): string => orgStamp(TR + seconds * 1_000);
  const rewind = { before: TR - 1_000, early: undefined, mine: true, owners: OWNERS };
  const now = { by: MEMORY_ORG_USER, at: at(30) };

  it('is the rewind’s own for a change of its users since, and another’s for anyone else’s', () => {
    expect(whoseChange(account(1), now, undefined, rewind)).toEqual({ whose: 'rewind' });
    expect(
      whoseChange(account(1), { ...now, by: COLLEAGUE }, undefined, { ...rewind, mine: false }),
    ).toEqual({ whose: 'another', by: COLLEAGUE });
  });

  it('is neither’s for one made before the org was read, and another’s for one the first read found', () => {
    expect(whoseChange(account(1), { ...now, at: at(-30) }, undefined, rewind)).toEqual({
      whose: 'neither',
    });
    expect(whoseChange(account(1), now, now, rewind)).toEqual({
      whose: 'another',
      by: MEMORY_ORG_USER,
    });
  });

  it('is never the rewind’s own once the record was changed before its first write', () => {
    const early = new ChangedBefore(new RecordKeySet(), new Set(), true);
    early.add(account(1), MEMORY_ORG_USER);
    early.add(account(2), COLLEAGUE);

    expect(whoseChange(account(1), now, undefined, { ...rewind, early })).toEqual({
      whose: 'neither',
    });
    expect(whoseChange(account(2), now, undefined, { ...rewind, early })).toEqual({
      whose: 'another',
      by: COLLEAGUE,
    });
    expect(whoseChange(account(3), now, undefined, { ...rewind, early })).toEqual({
      whose: 'rewind',
    });
  });
});
