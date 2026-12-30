import { describe, expect, it, vi } from 'vitest';
import type { SyncConfig } from '@sandforge/shared';
import { sayUnreadThrough } from '../../core/storage/unreadKept.js';
import { fakeId } from '../../test/sampleSource.js';
import {
  OwnWritesOfRun,
  overtakenByOwnWrite,
  ownWritesOf,
  readOwnWrites,
  withOwnWrite,
  type OwnWrite,
} from './ownWrites.js';

const USER = fakeId('005', 1);
const CONFIG = {
  id: 'cfg-1',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'bidirectional',
  conflictStrategy: 'newest_wins',
} as SyncConfig;

const write = (overrides: Partial<OwnWrite> = {}): OwnWrite => ({
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  objectApiName: 'Account',
  readUpTo: '2026-10-01T10:00:00.000Z',
  from: '2026-10-01T10:01:00.000Z',
  to: '2026-10-01T10:02:00.000Z',
  userId: USER,
  ...overrides,
});

describe('overtakenByOwnWrite', () => {
  const missed = { modifiedAt: '2026-10-01T10:00:30.000+0000' };
  const own = { modifiedAt: '2026-10-01T10:01:30.000+0000', modifiedBy: USER };

  it('is a source edited after the write read it, under a target nobody changed since', () => {
    expect(overtakenByOwnWrite(missed, own, [write()])).toBe(true);
    // The user's id in either of the two lengths Salesforce gives it.
    expect(overtakenByOwnWrite(missed, { ...own, modifiedBy: USER.slice(0, 15) }, [write()])).toBe(
      true,
    );
  });

  it.each([
    ['a source the write read', { modifiedAt: '2026-10-01T10:00:00.000+0000' }, own],
    ['a target changed since', missed, { ...own, modifiedAt: '2026-10-01T10:02:01.000+0000' }],
    ['a target changed by another user', missed, { ...own, modifiedBy: fakeId('005', 2) }],
    ['a target that says no user', missed, { ...own, modifiedBy: undefined }],
    ['a date that is none', { modifiedAt: 'yesterday' }, own],
  ])('is not %s', (_what, source, target) => {
    expect(overtakenByOwnWrite(source, target, [write()])).toBe(false);
  });
});

describe('the writes kept', () => {
  it('are the last ten of each object, between the same two orgs', () => {
    let kept: OwnWrite[] = [write({ objectApiName: 'Contact' }), write({ targetOrgId: 'other' })];
    for (let day = 10; day < 22; day++) {
      kept = withOwnWrite(kept, write({ to: `2026-10-${day}T10:02:00.000Z` })).entries;
    }

    const load = () => kept;
    expect(ownWritesOf({ load }, CONFIG, 'Account').map(({ to }) => to.slice(8, 10))).toEqual(
      Array.from({ length: 10 }, (_, at) => String(12 + at)),
    );
    expect(ownWritesOf({ load }, CONFIG, 'Contact')).toHaveLength(1);
    expect(ownWritesOf({ load: () => null }, CONFIG, 'Account')).toEqual([]);
  });

  it('read as such or as none', () => {
    const said = vi.fn();
    sayUnreadThrough(said);
    expect(readOwnWrites({ version: 1, entries: [write()] }, 'sync:own-writes:cfg')).toEqual([
      write(),
    ]);
    expect(readOwnWrites(undefined, 'sync:own-writes:cfg')).toEqual([]);
    expect(said).not.toHaveBeenCalled();
    const later = { version: 1, entries: [{ ...write(), from: 'then' }] };
    expect(readOwnWrites(later, 'sync:own-writes:cfg')).toEqual([]);
    expect(said.mock.calls.flat()).toEqual([
      expect.stringMatching(/sync:own-writes:cfg.* is kept, and does not read: entries\.0\.from: /),
    ]);
    sayUnreadThrough();
  });
});

describe('OwnWritesOfRun', () => {
  const store = () => ({ load: vi.fn(() => []), record: vi.fn() });

  it('is for a saved configuration that settles by date, with a way to read the target', () => {
    const query = vi.fn();
    expect(OwnWritesOfRun.of(CONFIG, store(), query)).toBeDefined();
    expect(OwnWritesOfRun.of(CONFIG, { ...store(), load: () => null }, query)).toBeUndefined();
    expect(OwnWritesOfRun.of(CONFIG, store(), undefined)).toBeUndefined();
    expect(
      OwnWritesOfRun.of({ ...CONFIG, conflictStrategy: 'merge' }, store(), query),
    ).toBeUndefined();
  });

  it('keeps the span its user left, read from two hundred of the records at most', async () => {
    const kept = store();
    const query = vi.fn(async (_soql: string) => [
      { LastModifiedDate: '2026-10-01T10:03:00.000+0000', LastModifiedById: USER },
      { LastModifiedDate: '2026-10-01T10:01:00.000+0000', LastModifiedById: USER },
      // An automation's, after the write.
      { LastModifiedDate: '2026-10-01T10:09:00.000+0000', LastModifiedById: fakeId('005', 9) },
    ]);
    const ids = Array.from({ length: 1_000 }, (_, n) => fakeId('001', n));
    const writes = OwnWritesOfRun.of(CONFIG, kept, query)!;

    writes.read('Account', [
      { LastModifiedDate: '2026-09-02T10:00:00.000+0000' },
      { LastModifiedDate: '2026-09-03T10:00:00.000+0000' },
      { LastModifiedDate: null },
    ]);
    writes.wrote('Account', [
      ...ids.map((id) => ({ id, success: true, errors: [] })),
      { success: false, errors: ['refused'] },
    ]);
    expect(await writes.keep()).toEqual(new Map());

    const asked = [...query.mock.calls[0][0].matchAll(/'(\w+)'/g)].map(([, id]) => id);
    expect(asked).toHaveLength(200);
    expect([asked[0], asked[199]]).toEqual([ids[0], ids[999]]);
    expect(kept.record).toHaveBeenCalledExactlyOnceWith(
      'cfg-1',
      write({
        readUpTo: '2026-09-03T10:00:00.000Z',
        from: '2026-10-01T10:01:00.000Z',
        to: '2026-10-01T10:03:00.000Z',
      }),
    );
    // Kept once: a run that ends asks for it a second time.
    await writes.keep();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks nothing of an object whose source rows say no date', async () => {
    const query = vi.fn();
    const writes = OwnWritesOfRun.of(CONFIG, store(), query)!;
    writes.read('Account', [{ Id: 'x' }]);
    writes.wrote('Account', [{ id: fakeId('001', 1), success: true, errors: [] }]);

    await writes.keep();

    expect(query).not.toHaveBeenCalled();
  });
});
