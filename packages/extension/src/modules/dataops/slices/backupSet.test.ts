import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigStore } from '../../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../../test/InMemoryConfigStoreBackend.js';
import {
  BackupSetStore,
  backupSetSummaryOf,
  isPutBack,
  lateRowsOf,
  maskedWhole,
  nextSliceIndex,
  notePutBack,
  sliceDone,
  sliceSetOpenOf,
  sliceSetResultOf,
  sliceSnapshotId,
  slicesOf,
  type BackupSet,
  type BackupSlice,
} from './backupSet.js';

/** What a run that used up its bound of requests stops with. */
const OUT_OF_REQUESTS = { message: 'Stopped between slices.', budget: 'the run sent 39 of 40' };

/** The `n`-th contact id. */
function contactId(n: number): string {
  return `003${String(n).padStart(12, '0')}AAA`;
}

/** A slice of a set, masked unless said. */
function slice(index: number, overrides: Partial<BackupSlice> = {}): BackupSlice {
  return {
    index,
    ...(index > 1 ? { afterId: contactId((index - 1) * 1000) } : {}),
    lastId: contactId(index * 1000),
    rows: 1000,
    snapshotId: sliceSnapshotId('set-1', index),
    state: 'masked',
    masked: 1000,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 1000,
    ...overrides,
  };
}

/** A masking set of two masked slices and one in progress. */
function setOf(overrides: Partial<BackupSet> = {}): BackupSet {
  return {
    setId: 'set-1',
    kind: 'masking',
    orgId: 'org-1',
    templateId: 'tpl-gdpr-standard',
    size: 1000,
    state: 'open',
    startedAt: '2026-11-14T10:00:00.000Z',
    serverStartedAt: '2026-11-14T10:00:01.000Z',
    lastActivityAt: '2026-11-14T10:30:00.000Z',
    requestsSpent: 40,
    objects: [
      {
        objectApiName: 'Contact',
        done: false,
        slices: [slice(1), slice(2), slice(3, { state: 'masking', masked: 300 })],
      },
    ],
    ...overrides,
  };
}

function store(): { sets: BackupSetStore; config: ConfigStore } {
  const config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  return { sets: new BackupSetStore(config), config };
}

describe('backupSet', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('names a slice by its set and its number on four digits, with no colon', () => {
    expect(sliceSnapshotId('cli-dataops-anonymize-1', 7)).toBe('cli-dataops-anonymize-1-s0007');
    expect(sliceSnapshotId('set', 2000)).not.toContain(':');
  });

  it('notes a slice as put back whole, or but for the values the org refused', () => {
    const { sets } = store();
    const set = setOf({ state: 'done' });
    const [one, two, three] = slicesOf(set);

    // Each slice keeps the time it was put back at: a minute goes by between the two.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-14T11:00:00.000Z') });
    notePutBack(set, one, new Set());
    vi.setSystemTime(new Date('2026-11-14T11:01:00.000Z'));
    notePutBack(set, two, new Set(['Phone', 'Email']));
    sets.save(set);

    expect(sets.get('set-1')).toEqual(set);
    expect(one).toMatchObject({ state: 'restored', restoredAt: '2026-11-14T11:00:00.000Z' });
    expect(two).toMatchObject({
      state: 'restored',
      restoredBut: { at: '2026-11-14T11:01:00.000Z', fields: ['Email', 'Phone'] },
    });
    expect(set.lastActivityAt).toBe('2026-11-14T11:01:00.000Z');
    expect([one, two, three].map(isPutBack)).toEqual([true, true, false]);
    expect(backupSetSummaryOf(set).slices[1]).toMatchObject({ restoredBut: two.restoredBut });
    // Not whole: a restore of the set takes it up again, and may put it back whole.
    expect(two.restoredAt).toBeUndefined();
    notePutBack(set, two, new Set());
    expect(two.restoredAt).toBe('2026-11-14T11:01:00.000Z');
    expect(two).not.toHaveProperty('restoredBut');
    // Written over again, one put back whole may be short of a value.
    notePutBack(set, one, new Set(['Email']));
    expect(one).toMatchObject({ restoredBut: { fields: ['Email'] } });
    expect(one).not.toHaveProperty('restoredAt');
  });

  it('numbers slices across the objects of a set, and tells the ones done with', () => {
    const set = setOf();
    set.objects.push({ objectApiName: 'Lead', done: true, slices: [slice(4)] });

    expect(slicesOf(set).map((s) => s.index)).toEqual([1, 2, 3, 4]);
    expect(nextSliceIndex(set)).toBe(5);
    expect(slicesOf(set).map(sliceDone)).toEqual([true, true, false, true]);
    expect(sliceDone({ state: 'snapshotted' })).toBe(true);
    expect(sliceDone({ state: 'pending' })).toBe(false);
  });

  it('keeps a manifest and reads it back, and finds the open set of a template on an org', () => {
    const { sets } = store();
    sets.save(setOf());
    sets.save(setOf({ setId: 'set-2', state: 'done', objects: [] }));
    sets.save(setOf({ setId: 'set-3', orgId: 'org-2', objects: [] }));

    expect(sets.get('set-1')).toEqual(setOf());
    expect(
      sets
        .list('org-1')
        .map((s) => s.setId)
        .sort(),
    ).toEqual(['set-1', 'set-2']);
    expect(sets.openFor('org-1', 'tpl-gdpr-standard')?.setId).toBe('set-1');
    expect(sets.openFor('org-1', 'tpl-hipaa-health')).toBeUndefined();
    expect(sets.ofSnapshot('set-1-s0002')?.setId).toBe('set-1');

    sets.delete('set-1');
    expect(sets.get('set-1')).toBeUndefined();
  });

  it('reads no set from an entry edited by hand, and keeps none that does not read as one', () => {
    const { sets, config } = store();
    config.set('backupSet:set-x', { ...setOf({ setId: 'set-x' }), size: -1 });
    config.set('backupSet:set-y', { ...setOf({ setId: 'set-z' }) });

    expect(sets.get('set-x')).toBeUndefined();
    // Kept under another set's key: not that set.
    expect(sets.get('set-y')).toBeUndefined();
    expect(() =>
      sets.save({
        ...setOf(),
        objects: [
          {
            objectApiName: 'Contact',
            done: false,
            slices: [slice(1, { afterId: "x' OR Id != '" })],
          },
        ],
      }),
    ).toThrow();
  });

  it('lists a backup in slices that is not done as partial: no run takes a backup up', () => {
    const set = setOf();

    expect(backupSetSummaryOf({ ...set, kind: 'backup' }).state).toBe('partial');
    expect(backupSetSummaryOf({ ...set, kind: 'backup', state: 'done' }).state).toBe('done');
    expect(backupSetSummaryOf(set).state).toBe('open');
    expect(backupSetSummaryOf({ ...set, state: 'abandoned' }).state).toBe('abandoned');
  });

  it('says the rows created late that no slice holds: past the last slice, and in a range masked', () => {
    const set = setOf();
    set.objects[0].tailLeft = 2;
    set.objects[0].slices[0].lateLeft = 3;

    expect(lateRowsOf(set)).toBe(5);
  });

  it('masked whole only a set read to its end, no row refused, and what came during its runs counted', () => {
    const set = setOf();
    const [entry] = set.objects;
    entry!.slices.forEach((slice) => Object.assign(slice, { state: 'masked', refused: 0 }));
    Object.assign(entry!, { done: true, lateCounted: true });
    expect(maskedWhole(set)).toBe(true);

    delete entry!.lateCounted;
    expect(maskedWhole(set)).toBe(false);
    expect(sliceSetResultOf(set, { requestsSpent: 1 })).toMatchObject({
      lateNotCounted: ['Contact'],
      slicesLeft: false,
    });
    for (const short of [{ done: false }, { tailLeft: 1 }]) {
      const left = { ...set, objects: [{ ...entry!, lateCounted: true as const, ...short }] };
      expect(maskedWhole(left)).toBe(false);
    }
    entry!.lateCounted = true;
    entry!.slices[0]!.refused = 1;
    expect(maskedWhole(set)).toBe(false);
  });

  it('says a set whose slices went through left with its last check, and no slice', () => {
    const set = setOf();

    const said = sliceSetResultOf(set, {
      requestsSpent: 39,
      stopped: { ...OUT_OF_REQUESTS, lastCheck: 23 },
    });

    expect(said).toMatchObject({ lastCheckLeft: { requests: 23 }, slicesLeft: false });
    expect(sliceSetResultOf(set, { requestsSpent: 39, stopped: OUT_OF_REQUESTS })).toMatchObject({
      slicesLeft: true,
    });
  });

  it('says what else stopped the run, with a code and what the panel words it with', () => {
    const stopped = {
      code: 'SLICE_DISK_SHORT',
      message: 'The run stopped between two slices.',
      params: { needed: 2048, free: 1024 },
    };

    const said = sliceSetResultOf(setOf(), { requestsSpent: 12, stopped });

    expect(said.stoppedFor).toEqual(stopped);
    expect(said).not.toHaveProperty('stoppedOnBudget');
  });

  it('says a set as a run ends, as the listing gives it, and as a coverage names it open', () => {
    const set = setOf();

    expect(sliceSetResultOf(set, { requestsSpent: 12, stopped: OUT_OF_REQUESTS })).toEqual({
      setId: 'set-1',
      size: 1000,
      state: 'open',
      objects: [
        {
          objectApiName: 'Contact',
          slices: [1, 2, 3].map((index) =>
            expect.objectContaining({ index, objectApiName: 'Contact' }),
          ),
        },
      ],
      lateRecords: 0,
      requestsSpent: 12,
      stoppedOnBudget: true,
      slicesLeft: true,
    });
    expect(
      backupSetSummaryOf({ ...set, objects: [{ ...set.objects[0], where: "LastName LIKE 'S%'" }] }),
    ).toMatchObject({
      setId: 'set-1',
      kind: 'masking',
      totalRecords: 3000,
      wheres: { Contact: "LastName LIKE 'S%'" },
    });
    expect(sliceSetOpenOf(set)).toEqual({
      setId: 'set-1',
      savedAt: '2026-11-14T10:30:00.000Z',
      done: 2,
      total: 3,
      recordsMasked: 2300,
      recordsWithNothingToMask: 0,
      recordsRefused: 0,
      state: 'open',
      size: 1000,
    });
  });
});
