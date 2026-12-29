import { describe, expect, it, vi } from 'vitest';

import type { BackupSetObject, BackupSlice } from './backupSet.js';
import { countLateRows, lateBoundsOf, tookLateRows, type LateRowsReads } from './lateRows.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

const BEGAN = '2026-11-14T10:00:00.000Z';
const AN_HOUR_BEFORE = '2026-11-14T09:00:00Z';

const sliceOf = (index: number, more: Partial<BackupSlice> = {}): BackupSlice => ({
  index,
  rows: 1000,
  snapshotId: `run-1-s000${index}`,
  state: 'masked',
  masked: 1000,
  refused: 0,
  deletedSince: 0,
  nothingToMask: 0,
  sizeUsed: 1000,
  ...more,
});

/** Contact, read to its end in two slices: up to 1,000, and up to 2,000. */
const contactIn = (): BackupSetObject => ({
  objectApiName: 'Contact',
  done: true,
  slices: [
    sliceOf(1, { lastId: idOf(1000), readSince: '2026-11-14T10:00:05.000Z' }),
    sliceOf(2, { afterId: idOf(1000), lastId: idOf(2000), readSince: '2026-11-14T10:10:00.000Z' }),
  ],
});

const setOf = (...objects: BackupSetObject[]) => ({
  setId: 'run-1',
  startedAt: BEGAN,
  serverStartedAt: BEGAN,
  objects,
});

/** The org: `recent` rows created lately, by number, and what the slices hold of them. */
function reads(
  recent: readonly number[],
  heldRows: readonly number[],
  pageSize = 2,
): LateRowsReads & { counts: string[] } {
  const within = (n: number, afterId = '', untilId = 'z'): boolean =>
    idOf(n) > afterId && idOf(n) <= untilId;
  const counts: string[] = [];
  return {
    counts,
    count: async (_object, soql) => {
      counts.push(soql);
      const afterId = /Id > '(\w+)'/.exec(soql)?.[1];
      const untilId = /Id <= '(\w+)'/.exec(soql)?.[1];
      return recent.filter((n) => within(n, afterId, untilId)).length;
    },
    page: vi.fn<LateRowsReads['page']>(async (_entry, { afterId, untilId }) => {
      const rows = recent.filter((n) => within(n, afterId, untilId)).map((n) => ({ Id: idOf(n) }));
      const page = rows.slice(0, pageSize);
      const last = page.at(-1)?.Id;
      return { rows: page, ...(rows.length > pageSize && last ? { next: last } : {}) };
    }),
    held: vi.fn<LateRowsReads['held']>(async () => new Set(heldRows.map(idOf))),
    halted: () => false,
    log: vi.fn(),
  };
}

describe('countLateRows', () => {
  it('counts, page after page, the recent rows of a range that no slice holds', async () => {
    const contact = contactIn();
    const org = reads([3, 5, 7, 9, 11, 1500], [3, 7, 1500]);

    expect(await countLateRows(setOf(contact), org)).toEqual([]);

    expect(contact.slices.map((s) => s.lateLeft)).toEqual([3, undefined]);
    expect(contact).toMatchObject({ done: true, lateCounted: true });
  });

  it('looks from an hour before the set began, then before each slice was read', async () => {
    const org = reads([3, 1500], []);

    await countLateRows(setOf(contactIn()), org);

    expect(org.counts).toEqual([
      `SELECT COUNT() FROM Contact WHERE Id > '${idOf(2000)}'`,
      `SELECT COUNT() FROM Contact WHERE CreatedDate >= ${AN_HOUR_BEFORE} AND Id <= '${idOf(2000)}'`,
      `SELECT COUNT() FROM Contact WHERE CreatedDate >= 2026-11-14T09:00:05Z AND Id <= '${idOf(1000)}'`,
      `SELECT COUNT() FROM Contact WHERE CreatedDate >= 2026-11-14T09:10:00Z AND ` +
        `Id > '${idOf(1000)}' AND Id <= '${idOf(2000)}'`,
    ]);
  });

  it('reads no Id, and no file, of an object with no recent row in its ranges', async () => {
    const contact = contactIn();
    const org = reads([2100, 2200], []);

    await countLateRows(setOf(contact), org);

    expect(contact).toMatchObject({ tailLeft: 2, done: false });
    expect(org.page).not.toHaveBeenCalled();
    expect(org.held).not.toHaveBeenCalled();
  });

  it('forgets what it had counted late in a range once its slices hold it', async () => {
    const contact = contactIn();
    contact.slices[0]!.lateLeft = 1;

    await countLateRows(setOf(contact), reads([3], [3]));

    expect(contact.slices[0]).not.toHaveProperty('lateLeft');
  });

  it('says of an object that it was not counted, with why, when a stop comes, and goes on to the next', async () => {
    const contact = contactIn();
    const lead: BackupSetObject = { objectApiName: 'Lead', done: true, slices: [] };
    const org = { ...reads([3], []), halted: () => true };

    expect(await countLateRows(setOf(contact, lead), org)).toEqual([
      'Contact (the run was stopped first)',
    ]);

    expect(contact).not.toHaveProperty('lateCounted');
    expect(lead.lateCounted).toBe(true);
  });

  it('says so too when the file of a slice cannot be read again', async () => {
    const org = {
      ...reads([3], []),
      held: () => Promise.reject(new Error('no file for run-1-s0001')),
    };

    expect(await countLateRows(setOf(contactIn()), org)).toEqual([
      'Contact (no file for run-1-s0001)',
    ]);
  });
});

describe('lateBoundsOf', () => {
  it('holds a slice of late rows to the range it came in, past the last one taken', () => {
    const [, second] = contactIn().slices;

    expect(lateBoundsOf(second!, setOf(), idOf(1200))).toEqual({
      afterId: idOf(1200),
      untilId: idOf(2000),
      createdSince: '2026-11-14T09:10:00.000Z',
    });
  });

  it('looks from an hour before the set began for a slice that kept no clock', () => {
    const slice = sliceOf(1, { lastId: idOf(1000) });

    expect(lateBoundsOf(slice, { startedAt: BEGAN }).createdSince).toBe('2026-11-14T09:00:00.000Z');
  });
});

describe('tookLateRows', () => {
  it('keeps how far it got when the slice came back full, and clears the count once it did not', () => {
    const range = sliceOf(1, { lastId: idOf(1000), lateLeft: 3 });

    tookLateRows(range, { lastId: idOf(900), read: 1000, sizeUsed: 1000, readSince: BEGAN });
    expect(range).toMatchObject({ lateLeft: 3, lateAfterId: idOf(900) });

    tookLateRows(range, { lastId: idOf(950), read: 2, sizeUsed: 1000, readSince: BEGAN });
    expect(range).not.toHaveProperty('lateLeft');
    expect(range).not.toHaveProperty('lateAfterId');
    expect(range.readSince).toBe(BEGAN);
  });
});
