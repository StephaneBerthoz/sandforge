import { describe, expect, it } from 'vitest';

import { datedByTarget, type JournalDatesTarget, type JournalWriteBounds } from './journalDates.js';

const ACCOUNT = '001000000000101AAA';
const CONTACT = '003000000000101AAA';
const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';

const MINUTE = 60_000;

/** A target that holds these records, its clock this far ahead of the machine's when it reads. */
function holding(rows: Record<string, Record<string, string>>, aheadMs?: number) {
  const clock = { reads: 0 };
  const target = {
    query: async (soql: string) => {
      const [, fields = '', id = ''] =
        /^SELECT ([\w, ]+) FROM \w+ WHERE Id = '(\w+)'$/.exec(soql) ?? [];
      const row = rows[id];
      const records = row
        ? [Object.fromEntries(fields.split(', ').map((field) => [field, row[field] ?? null]))]
        : [];
      return { totalSize: records.length, done: true, records };
    },
    ...(aheadMs === undefined
      ? {}
      : {
          soap: {
            getServerTimestamp: async () => {
              clock.reads++;
              return { timestamp: new Date(Date.now() + aheadMs).toISOString() };
            },
          },
        }),
  } as unknown as JournalDatesTarget;
  return { target, clock };
}

/** A run of one part, begun at 10:00 by its machine's clock, that wrote an account then a contact. */
const BOUNDS: JournalWriteBounds = {
  first: { objectApiName: 'Account', id: ACCOUNT, since: '2026-10-13T10:00:00.000Z' },
  lastCreated: { objectApiName: 'Contact', id: CONTACT, since: '2026-10-13T10:00:00.000Z' },
  runUserId: RUN_USER,
  lastAt: '2026-10-13T10:02:00.000Z',
  stoppedAt: '2026-10-13T10:02:00.000Z',
  calls: { at: '2026-10-13T10:00:01.000Z', lastAt: '2026-10-13T10:02:00.000Z' },
};

/** The records of that run, each with the date its source gave it, saved as the run wrote. */
const COPIED = {
  [ACCOUNT]: {
    CreatedDate: '2019-03-04T09:00:00.000+0000',
    LastModifiedDate: '2019-03-05T09:00:00.000+0000',
    LastModifiedById: COLLEAGUE,
    SystemModstamp: '2026-10-13T10:00:02.000+0000',
  },
  [CONTACT]: {
    CreatedDate: '2020-01-05T09:00:00.000+0000',
    LastModifiedDate: '2020-02-05T09:00:00.000+0000',
    LastModifiedById: COLLEAGUE,
    SystemModstamp: '2026-10-13T10:02:01.000+0000',
  },
};

describe('datedByTarget', () => {
  it('dates a run by the creation dates of its first and last records, without reading a clock', async () => {
    const { target, clock } = holding(
      {
        [ACCOUNT]: { CreatedDate: '2026-10-13T10:00:02.000+0000' },
        [CONTACT]: { CreatedDate: '2026-10-13T10:02:01.000+0000' },
      },
      0,
    );

    expect(await datedByTarget(BOUNDS, target, 'run')).toEqual({
      first: '2026-10-13T10:00:02.000Z',
      last: '2026-10-13T10:02:01.000Z',
      stoppedAt: '2026-10-13T10:02:00.000Z',
    });
    expect(clock.reads).toBe(0);
  });

  it('dates by their system stamps records that keep the dates of their source', async () => {
    const { target } = holding(COPIED);

    expect(await datedByTarget(BOUNDS, target, 'run')).toMatchObject({
      first: '2026-10-13T10:00:02.000Z',
      last: '2026-10-13T10:02:01.000Z',
    });
  });

  it('begins no later than the first call when the second pass saved the first record again', async () => {
    const { target } = holding(
      {
        ...COPIED,
        [ACCOUNT]: { ...COPIED[ACCOUNT], SystemModstamp: '2026-10-13T10:01:50.000+0000' },
      },
      0,
    );

    const dated = await datedByTarget(BOUNDS, target, 'run');

    expect(
      Math.abs(Date.parse(dated?.first ?? '') - Date.parse(BOUNDS.calls?.at ?? '')),
    ).toBeLessThan(5_000);
    expect(dated?.last).toBe('2026-10-13T10:02:01.000Z');
  });

  it('reads as the target created them the records of a run whose machine was an hour ahead of it', async () => {
    const { target } = holding(
      {
        [ACCOUNT]: {
          CreatedDate: '2026-10-13T09:00:02.000+0000',
          // Someone wrote to it the day after: no date of the run.
          SystemModstamp: '2026-10-14T09:00:00.000+0000',
        },
        [CONTACT]: { CreatedDate: '2026-10-13T09:02:01.000+0000' },
      },
      -60 * MINUTE,
    );

    expect(await datedByTarget(BOUNDS, target, 'run')).toMatchObject({
      first: '2026-10-13T09:00:02.000Z',
      last: '2026-10-13T09:02:01.000Z',
    });
  });

  it("does not take a colleague's save of the last record for the run's end", async () => {
    const { target } = holding({
      ...COPIED,
      [CONTACT]: {
        ...COPIED[CONTACT],
        LastModifiedDate: '2026-10-13T10:07:00.000+0000',
        SystemModstamp: '2026-10-13T10:07:00.000+0000',
      },
    });

    expect(await datedByTarget(BOUNDS, target, 'run')).toBeUndefined();
  });

  it('takes the save the run itself made of its last record as its end', async () => {
    const { target } = holding({
      ...COPIED,
      [CONTACT]: {
        ...COPIED[CONTACT],
        LastModifiedDate: '2026-10-13T10:02:30.000+0000',
        LastModifiedById: RUN_USER,
        SystemModstamp: '2026-10-13T10:02:30.000+0000',
      },
    });

    expect(await datedByTarget(BOUNDS, target, 'run')).toMatchObject({
      last: '2026-10-13T10:02:30.000Z',
    });
  });

  it('dates nothing by a stamp past the end of the journal', async () => {
    const { target } = holding({
      ...COPIED,
      [CONTACT]: { ...COPIED[CONTACT], SystemModstamp: '2026-10-14T08:00:00.000+0000' },
    });

    expect(await datedByTarget(BOUNDS, target, 'run')).toBeUndefined();
  });
});
