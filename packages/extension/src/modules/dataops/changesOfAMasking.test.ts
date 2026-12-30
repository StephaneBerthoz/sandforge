import { describe, expect, it, vi } from 'vitest';

import type { ForgeTargetAutomation } from '@sandforge/shared';
import type { OrgClock } from '../../core/common/orgClock.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import {
  changesOfAMasking,
  lastChangeField,
  latestInSlice,
  sliceStoppedIn,
  type MaskingOfChanges,
  type SliceMasked,
} from './changesOfAMasking.js';
import type { SinceLine } from './keptSince.js';
import type { MaskingCheckpoint } from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import type { BackupSlice } from './slices/backupSet.js';
import { ValuesSent } from './valuesSent.js';

const RUN_USER = '005000000000001AAA';
const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const TAKEN = '2026-12-01T09:00:00.000Z';
/** Of a run of whole objects that masks no person twice. */
const ALONE = { sliceSet: undefined, twice: undefined };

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
  options: {
    automation?: ForgeTargetAutomation;
    may?: boolean;
    at?: string;
    noted?: boolean;
  } = {},
) {
  const { at = '2026-12-01T10:00:00.000+0000', may = true, noted = true } = options;
  const last = { Id: idOf(1), LastModifiedById: RUN_USER, LastModifiedDate: at };
  const { conn, asked } = orgOf([{ ...last, LastModifiedBy: { UserType: 'Standard' } }]);
  const kept: SinceLine[] = [];
  const store = new Map<string, unknown>(Object.entries(others));
  const resumed = {
    ...{ id: 'run-1', savedAt: '2026-12-01T09:05:00.000Z' },
    objects: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
  };
  /** What the run it carries on noted as it wrote its first object. */
  const line = new ValuesSent({ copied: true }).noting([{ Id: '', Phone: '3' }]);
  const changes = changesOfAMasking({
    ...{ orgId: 'org-1', conn, resumed: resumed as unknown as MaskingCheckpoint },
    ...{ copies: { snapshotId: 'run-1-snapshot', takenAt: TAKEN }, ...ALONE },
    kept: {
      since: async (_id, name) =>
        (async function* () {
          if (noted && name === 'Account') yield [line as unknown as Record<string, unknown>];
        })(),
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

  it('holds them in doubt when the run it carries on noted nothing of what it sent, and asks nothing', async () => {
    const { kept, asked } = await resumedOver({}, { automation: TRIGGER, noted: false });
    expect(kept).toEqual([{ Id: idOf(1), unsure: { Phone: '2' } }]);
    expect(asked).toEqual([]);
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
    [
      'one that masks other fields of the object',
      { ...other, masking: { rules: [{ objectApiName: 'Contact', fieldApiName: 'Fax' }] } },
      'now',
    ],
    [
      'one that masks this field',
      { ...other, masking: { rules: [{ objectApiName: 'contact', fieldApiName: 'PHONE' }] } },
      'unsure',
    ],
  ] as const)('sees another masking by its snapshot: %s', async (_name, meta, as) => {
    const { kept } = await resumedOver(
      { 'backup:run-2-snapshot': meta, 'backup:run-1-snapshot': other },
      { automation: NOTHING },
    );
    expect(kept).toEqual([{ Id: idOf(1), [as]: { Phone: '2' } }]);
  });

  it('takes what another masking wrote on any object for what a trigger could copy', async () => {
    const leads = { ...other, objects: [{ objectApiName: 'Lead' }] };
    const { kept, asked } = await resumedOver(
      { 'backup:run-2-snapshot': leads },
      { automation: TRIGGER },
    );
    expect(kept).toEqual([{ Id: idOf(1), unsure: { Phone: '2' } }]);
    expect(asked).toEqual([]);
  });

  it('is told nothing of a run that keeps no value it writes over', () => {
    const { conn } = orgOf();
    const of = { ...{ orgId: 'org-1', conn, copies: undefined }, ...ALONE };
    expect(changesOfAMasking(of as unknown as MaskingOfChanges)).toBeUndefined();
  });
});

describe('the rows a slice is masked from', () => {
  /** Every one of them, batch by batch. */
  async function all<T>(rows: AsyncIterable<T>): Promise<T[]> {
    const given: T[] = [];
    for await (const batch of rows) given.push(batch);
    return given;
  }
  const rowsOf = (...ns: number[]) => ns.map((n) => ({ Id: idOf(n), Phone: String(n) }));
  const slice = {
    ...{ index: 2, snapshotId: 's-1', lastId: idOf(6), afterId: idOf(0) },
    readSince: '2026-12-01T09:00:00.000Z',
  } as BackupSlice;

  /** Two rows a batch of the slice's file, on an org that answers `answers`. */
  function maskedFrom(
    of: Partial<SliceMasked> & { broken?: boolean } = {},
    ...answers: Parameters<typeof orgOf>
  ) {
    const { conn, asked } = orgOf(...answers);
    const { broken, ...given } = of;
    const changes = changesOfAMasking({
      ...{ orgId: 'org-1', conn, clock: { aheadMs: async () => 0 } as OrgClock },
      ...{ copies: { snapshotId: 's-1' }, ...ALONE },
      kept: { since: async () => (async function* () {})(), keepSince: async () => undefined },
      config: { get: () => undefined, getKeysByPrefix: () => [] },
      runUser: async () => RUN_USER,
      ...{ may: () => true, asked: vi.fn() },
    });
    const reading = vi.fn();
    const rows = latestInSlice(changes, {
      ...{ conn, objectApiName: 'Contact', fields: 'Id, Phone', written: () => ['Phone'], slice },
      batches: (async function* () {
        yield* [rowsOf(1, 2), rowsOf(3, 4), rowsOf(5, 6)];
        if (broken) throw new Error('a row did not come');
      })(),
      ...{ position: undefined, pageSize: 4, may: () => true, changedAt: 'LastModifiedDate' },
      ...{ reading, asked: vi.fn() },
      ...given,
    });
    return { rows, asked, reading };
  }

  it('are what the org holds of those changed since, asked a page of the file at a time', async () => {
    const typed = [2, 5].map((n) => ({ Id: idOf(n), Phone: 'typed' }));
    const { rows, asked, reading } = maskedFrom({}, [typed[0]], [typed[1]]);
    expect(await all(rows)).toEqual([
      [...rowsOf(1), typed[0]],
      rowsOf(3, 4),
      [typed[1], ...rowsOf(6)],
    ]);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain(`Id > '${idOf(0)}'`);
    expect(asked[0]).toContain(`Id <= '${idOf(4)}' AND LastModifiedDate >= 2026-12-01T09:00:00Z`);
    expect(asked[1]).toContain(`Id > '${idOf(4)}'`);
    expect(asked[1]).toContain(`Id <= '${idOf(6)}'`);
    // No more rows than the file holds of the page: an org slow to read gives them all the same.
    expect(asked.map((soql) => / LIMIT (\d+)$/.exec(soql)?.[1])).toEqual(['4', '2']);
    expect(reading).toHaveBeenCalledTimes(2);
  });

  it('are asked in one read when every record of a page changed, and in more past what one holds', async () => {
    const whole = maskedFrom({ pageSize: 6 }, rowsOf(1, 2, 3, 4, 5, 6));
    await all(whole.rows);
    expect(whole.asked).toHaveLength(1);
    // Six more were created in the range since.
    const made = Array.from({ length: 6 }, (_, i) => ({ Id: `${idOf(2).slice(0, 14)}${i}AAA` }));
    const more = maskedFrom({ pageSize: 6 }, made, [{ Id: idOf(5), Phone: 'typed' }]);
    expect((await all(more.rows)).at(-1)?.[0]).toMatchObject({ Phone: 'typed' });
    expect(more.asked[1]).toContain(`Id > '${made[5].Id}'`);
  });

  it('are those past the record the run stopped at, and refused when the file holds it no more', async () => {
    const { rows, asked } = maskedFrom({ position: idOf(3) });
    expect(await all(rows)).toEqual([rowsOf(4), rowsOf(5, 6)]);
    expect(asked[0]).toContain(`Id > '${idOf(3)}'`);
    await expect(all(maskedFrom({ position: idOf(9) }).rows)).rejects.toThrow(
      'The snapshot of slice 2 of Contact no longer holds the row the run stopped at',
    );
  });

  it('stop where the run may ask no more, with nothing asked', async () => {
    const { rows, asked } = maskedFrom({ may: () => false });
    expect(await all(rows)).toEqual([undefined]);
    expect(asked).toEqual([]);
  });

  it('come before what a file short of some throws', async () => {
    const { rows } = maskedFrom({ broken: true });
    const given: unknown[] = [];
    await expect(
      (async () => {
        for await (const batch of rows) given.push(batch);
      })(),
    ).rejects.toThrow('a row did not come');
    expect(given).toHaveLength(3);
  });

  it('are asked by the date the object has, and all of them when it has none', async () => {
    const named = (...names: string[]) => lastChangeField(names.map((name) => ({ name })));
    expect(named('SystemModstamp', 'LastModifiedDate')).toBe('LastModifiedDate');
    expect(named('SystemModstamp')).toBe('SystemModstamp');
    expect(named('Id')).toBeUndefined();
    const { rows, asked } = maskedFrom({ changedAt: undefined });
    await all(rows);
    expect(asked[0]).toContain(`Id <= '${idOf(4)}'`);
    expect(asked[0]).not.toContain(' >= ');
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
