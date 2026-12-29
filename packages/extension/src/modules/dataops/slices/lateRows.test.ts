import { describe, expect, it, vi } from 'vitest';

import { LateRecords, type LateRecordsOrg } from '../lateRecords.js';
import type { MaskingTally } from '../maskingTally.js';
import type { BackupSetObject, BackupSlice } from './backupSet.js';
import {
  countLateRows,
  lateBoundsOf,
  lateReadsIn,
  tookLateRows,
  type LateRowsReads,
} from './lateRows.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

const BEGAN = '2026-11-14T10:00:00.000Z';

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

/** What a run masks of a contact: its Email, or a field its user does not read, which is always taken for filled. */
const lateOf = (over: Partial<LateRecordsOrg> = {}): LateRecords =>
  new LateRecords({
    fields: async () => [{ name: 'Id' }],
    runUser: async () => undefined,
    masked: async () => ({ select: 'Id', missing: ['Email'], rulesOf: () => [] }),
    ...over,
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
    late: lateOf(),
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
    // Three pages of Ids, the first two read again with their values; each file read once.
    expect(vi.mocked(org.page).mock.calls.map(([, { afterId }]) => afterId)).toEqual([
      ...[undefined, undefined, idOf(5), idOf(5), idOf(9), idOf(9)],
    ]);
    expect(vi.mocked(org.held).mock.calls.map(([, { index }]) => index)).toEqual([1, 2]);
  });

  it('reads the recent rows of every range at once, a page of their Ids for two thousand of them, and no more', async () => {
    const recent = Array.from({ length: 5000 }, (_, i) => i + 1);
    const contact = contactIn();
    contact.slices = Array.from({ length: 50 }, (_, i) =>
      sliceOf(i + 1, {
        ...(i > 0 ? { afterId: idOf(i * 100) } : {}),
        ...{ lastId: idOf((i + 1) * 100), rows: 100 },
      }),
    );
    const org = reads(recent, recent, 2000);

    expect(await countLateRows(setOf(contact), org)).toEqual([]);

    expect(org.counts).toHaveLength(2);
    expect(org.page).toHaveBeenCalledTimes(lateReadsIn(contact));
    expect(lateReadsIn(contact)).toBe(3);
    expect(contact.slices.some((s) => s.lateLeft !== undefined)).toBe(false);
  });

  it('looks from an hour before the first slice was read, and in each range from an hour before its own', async () => {
    const contact = contactIn();
    const org = reads([3, 1500, 1600], []);
    const { page } = org;
    // Of the second range, read at 10:10, one created before 9:10, which its slice would have held.
    org.page = vi.fn<LateRowsReads['page']>(async (entry, bounds, fields) => {
      const read = await page(entry, bounds, fields);
      const at = (id: unknown) => (id === idOf(1600) ? '09:20' : '09:05');
      const dated = read.rows.map((row) => ({
        ...row,
        CreatedDate: `2026-11-14T${at(row.Id)}:00.000+0000`,
      }));
      return { ...read, rows: dated };
    });

    await countLateRows(setOf(contact), org);

    expect(org.counts).toEqual([
      `SELECT COUNT() FROM Contact WHERE Id > '${idOf(2000)}'`,
      `SELECT COUNT() FROM Contact WHERE CreatedDate >= 2026-11-14T09:00:05Z AND Id <= '${idOf(2000)}'`,
    ]);
    expect(vi.mocked(org.page).mock.calls[0]?.slice(1)).toEqual([
      { untilId: idOf(2000), createdSince: '2026-11-14T09:00:05.000Z' },
      'Id, CreatedDate',
    ]);
    expect(contact.slices.map((s) => s.lateLeft)).toEqual([1, 1]);
  });

  it('reads those past the last slice alone, and no file, of an object with no recent row in its ranges', async () => {
    const contact = contactIn();
    const org = reads([2100, 2200, 2300], []);

    await countLateRows(setOf(contact), org);

    expect(contact).toMatchObject({ tailLeft: 3, done: false });
    expect(vi.mocked(org.page).mock.calls.map(([, bounds]) => bounds)).toEqual([
      { afterId: idOf(2000) },
      { afterId: idOf(2200) },
    ]);
    expect(org.held).not.toHaveBeenCalled();
  });

  it('leaves out those that hold nothing to mask, and counts who created the others', async () => {
    const user = '005000000000001AAA';
    const colleague = '005000000000002AAA';
    const contact = contactIn();
    const org = reads([3, 5, 7, 2100, 2200], [], 10);
    const { page } = org;
    // The odd ones by the user of the run, a colleague's else; 5 and 2200 with no address.
    org.page = vi.fn<LateRowsReads['page']>(async (entry, bounds, fields) => {
      const read = await page(entry, bounds, fields);
      const rows = read.rows.map((row) => {
        const n = Number(String(row.Id).slice(3, 15));
        return {
          ...row,
          CreatedById: n % 2 === 1 ? user : colleague,
          Email: n === 5 || n === 2200 ? null : `person${n}@example.com`,
        };
      });
      return { ...read, rows };
    });
    org.late = lateOf({
      fields: async () => [{ name: 'Id' }, { name: 'CreatedById' }],
      runUser: async () => user,
      masked: async () => ({
        select: 'Id, Email',
        missing: [],
        rulesOf: () => [
          { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
        ],
      }),
    });
    const tally: MaskingTally = {
      objectApiName: 'Contact',
      total: 2000,
      masked: 2000,
      nothingToMask: 0,
      refused: 0,
      unanswered: 0,
      done: true,
    };

    expect(await countLateRows(setOf(contact), org, [tally])).toEqual([]);

    expect(contact).toMatchObject({ tailLeft: 1, done: false });
    expect(contact.slices.map((s) => s.lateLeft)).toEqual([2, undefined]);
    expect(tally.createdByRunUser).toBe(2);
    expect(vi.mocked(org.page).mock.calls[0]?.[2]).toBe('Id, CreatedById, Email');
  });

  it('calls an object read to its end when what came past its last slice holds nothing to mask', async () => {
    const contact = contactIn();
    const org = reads([2100], []);
    org.late = lateOf({ masked: async () => ({ select: 'Id', missing: [], rulesOf: () => [] }) });

    await countLateRows(setOf(contact), org);

    expect(contact).toMatchObject({ done: true, lateCounted: true });
    expect(contact).not.toHaveProperty('tailLeft');
  });

  it('takes for left every one past the last slice when they cannot be read', async () => {
    const contact = contactIn();
    const org = {
      ...reads([2100, 2200], []),
      page: () => Promise.reject(new Error('QUERY_TIMEOUT')),
    };

    expect(await countLateRows(setOf(contact), org)).toEqual(['Contact (QUERY_TIMEOUT)']);

    expect(contact).toMatchObject({ tailLeft: 2, done: false });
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
    const recent = reads([3], []);
    const org: LateRowsReads = {
      ...recent,
      count: async (object, soql) => (object === 'Lead' ? 0 : recent.count(object, soql)),
      halted: () => true,
    };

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
