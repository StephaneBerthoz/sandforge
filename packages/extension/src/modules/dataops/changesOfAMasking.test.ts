import { describe, expect, it, vi } from 'vitest';

import type { ForgeTargetAutomation } from '@sandforge/shared';
import type { OrgClock } from '../../core/common/orgClock.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import {
  changedInSlice,
  changesOfAMasking,
  latestInSlice,
  sliceStoppedIn,
} from './changesOfAMasking.js';
import type { SinceLine } from './keptSince.js';
import type { MaskingCheckpoint } from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import type { BackupSlice } from './slices/backupSet.js';

const RUN_USER = '005000000000001AAA';
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const TAKEN = '2026-12-01T09:00:00.000Z';

/** An org that answers each statement with the next of `answers`, the statements noted. */
function orgOf(...answers: Array<Array<Record<string, unknown>>>) {
  const asked: string[] = [];
  const query = vi.fn(async (soql: string) => {
    asked.push(soql);
    const records = answers.shift() ?? [];
    return { totalSize: records.length, done: true, records };
  });
  return { conn: { query, queryMore: vi.fn() } as unknown as PagedReads, asked };
}

const TRIGGER: ForgeTargetAutomation = {
  objectsRead: ['Contact'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [],
      triggers: [{ name: 'ContactTrigger', events: ['afterUpdate'] }],
    },
  ],
  ...{ unread: [], conditionsNotRead: 0, conditionsBound: 0, requests: 0 },
};

/** A resume over a snapshot of one contact, whose phone someone changed at `at`. */
async function resumedOver(
  others: Record<string, unknown> = {},
  options: { automation?: ForgeTargetAutomation; may?: boolean; at?: string } = {},
) {
  const { at = '2026-12-01T10:00:00.000+0000', may = true } = options;
  const last = { Id: idOf(1), LastModifiedById: RUN_USER, LastModifiedDate: at };
  const { conn, asked } = orgOf([{ ...last, LastModifiedBy: { UserType: 'Standard' } }]);
  const kept: SinceLine[] = [];
  const store = new Map<string, unknown>(Object.entries(others));
  const resumed = { id: 'run-1', savedAt: '2026-12-01T09:05:00.000Z' };
  const changes = changesOfAMasking({
    ...{ orgId: 'org-1', conn, resumed: resumed as MaskingCheckpoint, takenAt: TAKEN },
    kept: {
      since: async () => (async function* () {})(),
      keepSince: async (_id, _object, lines) => void kept.push(...lines),
    },
    config: {
      get: <T>(key: string) => store.get(key) as T | undefined,
      getKeysByPrefix: () => [...store.keys()],
    },
    ...('automation' in options ? { automation: options.automation } : {}),
    clock: { aheadMs: async () => 0 } as OrgClock,
    runUser: async () => RUN_USER,
    may: () => may,
    asked: vi.fn(),
    keeps: true,
  });
  if (!changes) throw new Error('nothing told of it');
  const read = await changes.of('run-1-snapshot', 'Contact', () => ['Phone'], [], true);
  read([{ Id: idOf(1), Phone: '1' }]);
  await changes.keep({ objectApiName: 'Contact' } as MaskingTally, [{ Id: idOf(1), Phone: '2' }]);
  return { kept, asked };
}

const NOTHING: ForgeTargetAutomation = { ...TRIGGER, objects: [] };

describe('what a masking knows of who changed its records', () => {
  it('asks the org nothing where nothing runs as records change', async () => {
    const { kept, asked } = await resumedOver({}, { automation: NOTHING });
    expect(kept).toEqual([{ Id: idOf(1), now: { Phone: '2' } }]);
    expect(asked).toEqual([]);
  });

  it('asks who changed them where something does, or where it could not be read', async () => {
    for (const automation of [TRIGGER, undefined]) {
      const { kept, asked } = await resumedOver({}, { automation });
      expect(kept).toEqual([{ Id: idOf(1), now: { Phone: '2' } }]);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('LastModifiedBy.UserType FROM Contact');
    }
  });

  it('holds them in doubt when it has no request left to ask', async () => {
    const { kept, asked } = await resumedOver({}, { automation: TRIGGER, may: false });
    expect(kept).toEqual([{ Id: idOf(1), unsure: { Phone: '2' } }]);
    expect(asked).toEqual([]);
  });

  const other = {
    ...{ orgId: 'org-1', timestamp: '2026-12-01T09:30:00.000Z', masking: {} },
    objects: [{ objectApiName: 'Contact' }],
  };
  it.each([
    ['one of the same object since', other, 'unsure'],
    ['one of another object', { ...other, objects: [{ objectApiName: 'Lead' }] }, 'now'],
    ['one of another org', { ...other, orgId: 'org-2' }, 'now'],
    ['one taken before', { ...other, timestamp: '2026-12-01T08:00:00.000Z' }, 'now'],
    ['a backup taken by hand', { ...other, masking: undefined }, 'now'],
  ] as const)('sees another masking by its snapshot: %s', async (_name, meta, as) => {
    const { kept } = await resumedOver(
      { 'backup:run-2-snapshot': meta, 'backup:run-1-snapshot': other },
      { automation: NOTHING },
    );
    expect(kept).toEqual([{ Id: idOf(1), [as]: { Phone: '2' } }]);
  });

  it('is told nothing of a run that keeps no value it writes over', () => {
    const { conn } = orgOf();
    const of = { orgId: 'org-1', conn, keeps: false } as Parameters<typeof changesOfAMasking>[0];
    expect(changesOfAMasking(of)).toBeUndefined();
  });
});

describe('the records of a slice that changed since it was read', () => {
  const slice = {
    ...{ lastId: idOf(9), readSince: '2026-12-01T09:00:00.000Z', afterId: idOf(2) },
  };

  it('are read past where the run stopped, up to the last of the slice, page after page', async () => {
    const { conn, asked } = orgOf([{ Id: idOf(5) }, { Id: idOf(6) }], [{ Id: idOf(8) }]);
    const sent = vi.fn();
    const changed = await changedInSlice(
      ...([conn, 'Contact', 'Id, Phone', slice, idOf(4), 2, () => true, sent] as const),
    );
    expect([...(changed ?? []).keys()]).toEqual([5, 6, 8].map((n) => idOf(n).slice(0, 15)));
    expect(asked[0]).toContain(`Id > '${idOf(4)}'`);
    expect(asked[0]).toContain(`Id <= '${idOf(9)}' AND LastModifiedDate >= 2026-12-01T09:00:00Z`);
    expect(asked[1]).toContain(`Id > '${idOf(6)}'`);
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it('are not known when the run may not ask, and none of a slice that holds nothing', async () => {
    const { conn, asked } = orgOf();
    const of = async (one: Partial<BackupSlice>) =>
      changedInSlice(conn, 'Contact', 'Id', one, undefined, 2, () => false, vi.fn());
    expect(await of(slice)).toBeUndefined();
    expect(await of({ ...slice, lastId: undefined })).toEqual(new Map());
    expect(asked).toEqual([]);
  });
});

describe('the rows a slice is masked from', () => {
  const file = [
    { Id: idOf(1), Phone: '1' },
    { Id: idOf(2), Phone: '2' },
  ];
  const slice = { snapshotId: 's-1', lastId: idOf(2) } as BackupSlice;
  /** A run that keeps the values it writes over, on an org that answers `answers`. */
  const of = async (stoppedIn: boolean, may: boolean, ...answers: Parameters<typeof orgOf>) => {
    const { conn, asked } = orgOf(...answers);
    const changes = changesOfAMasking({
      ...{ orgId: 'org-1', conn, clock: { aheadMs: async () => 0 } as OrgClock, keeps: true },
      kept: { since: async () => (async function* () {})(), keepSince: async () => undefined },
      config: { get: () => undefined, getKeysByPrefix: () => [] },
      runUser: async () => RUN_USER,
      ...{ may: () => may, asked: vi.fn() },
    });
    const latestOf = await latestInSlice(changes, {
      ...{ conn, objectApiName: 'Contact', fields: 'Id, Phone', written: () => ['Phone'], slice },
      ...{ stoppedIn, afterId: undefined, pageSize: 200, may: () => may, asked: vi.fn() },
    });
    return { rows: latestOf?.(file), asked };
  };

  it('are what the org holds of those changed since, in the slice the run stopped in', async () => {
    const typed = { Id: idOf(2), Phone: 'typed' };
    expect((await of(true, true, [typed])).rows).toEqual([file[0], typed]);
  });

  it('are the file’s in any other, nothing asked, and none when the run may not ask', async () => {
    const other = await of(false, false);
    expect(other.rows).toBe(file);
    expect(other.asked).toEqual([]);
    expect((await of(true, false)).rows).toBeUndefined();
  });
});

describe('the slice a masking stopped in', () => {
  it('is the one it had begun to mask, or the last', () => {
    const slices = ['done', 'masking', 'read'].map((state) => ({ state }) as BackupSlice);
    expect(sliceStoppedIn(slices)?.state).toBe('masking');
    expect(sliceStoppedIn([slices[0]])?.state).toBe('done');
    expect(sliceStoppedIn([])).toBeUndefined();
  });
});
