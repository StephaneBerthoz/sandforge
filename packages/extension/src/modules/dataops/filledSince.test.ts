import { describe, expect, it, vi } from 'vitest';

import { filledSince, filledSinceSentence, type EndOfRun } from './filledSince.js';
import { HeldBySnapshot, type LeftSaid, type MaskedWork } from './heldBySnapshot.js';
import { LateRecords, type LateRecordsOrg } from './lateRecords.js';

const idOf = (n: number): string => `00Q${String(n).padStart(12, '0')}AAA`;

/** An object of a run, that counted `total` records of it. */
function workOf(
  objectApiName: string,
  total: number,
  progress: Partial<MaskedWork['progress']> = {},
): MaskedWork {
  return {
    tally: {
      objectApiName,
      total,
      masked: total,
      nothingToMask: 0,
      refused: 0,
      unanswered: 0,
      done: true,
    },
    progress: { objectApiName, done: total > 0, refused: [], ...progress },
  };
}

/** What a run masks of a lead: its Email, or a field its user does not read, which is always taken for filled. */
const lateOf = (over: Partial<LateRecordsOrg> = {}): LateRecords =>
  new LateRecords({
    fields: async () => [{ name: 'Id' }],
    runUser: async () => undefined,
    masked: async () => ({ select: 'Id', missing: ['Email'], rulesOf: () => [] }),
    ...over,
  });

/** The end of a run whose empty objects now hold `came` records, two to a page. */
function endOf(came: number, more: Partial<Omit<EndOfRun<MaskedWork>, 'page'>> = {}) {
  const page = vi.fn<EndOfRun<MaskedWork>['page']>(async (_of, afterId) => {
    const from = afterId === undefined ? 0 : Number(afterId.slice(3, 15));
    const rows = [from + 1, from + 2].filter((n) => n <= came).map((n) => ({ Id: idOf(n) }));
    return { rows, ...(from + 2 < came ? { next: idOf(from + 2) } : {}) };
  });
  return {
    stopped: false,
    copies: undefined,
    keeps: false,
    late: lateOf(),
    ...more,
    page,
  };
}

/** The records a snapshot holds: none of a lead but those named. */
function copiesOf(held: number[]): { copies: HeldBySnapshot; kept: ReturnType<typeof vi.fn> } {
  const kept = vi.fn();
  const said: LeftSaid = { left: () => [], open: () => {}, keep: kept, close: () => undefined };
  const rows = held.map((n) => ({ Id: idOf(n) }));
  const copies = new HeldBySnapshot('s', {
    resumed: false,
    rows: {
      kept: () => held.length || undefined,
      batches: async () => ({
        async *[Symbol.asyncIterator]() {
          yield rows;
        },
      }),
    },
    said,
  });
  return { copies, kept };
}

describe('filledSince', () => {
  it('reads again the objects counted empty alone, and says one that still is is read to its end', async () => {
    const lead = workOf('Lead', 0);
    const end = endOf(0);

    expect(await filledSince([workOf('Contact', 3), lead], end)).toBeUndefined();

    expect(end.page.mock.calls).toEqual([[lead, undefined, 'Id']]);
    expect(lead.progress.done).toBe(true);
    expect(lead.tally).toMatchObject({ done: true });
    expect(lead.tally).not.toHaveProperty('late');
  });

  it('counts what came, page after page, for a resume when the run kept no value', async () => {
    const lead = workOf('Lead', 0);

    await filledSince([lead], endOf(5));

    expect(lead.tally.late).toBe(5);
    expect(lead.progress.done).toBe(false);
  });

  it('names what came when the snapshot of the run holds no copy of it, and keeps it with the snapshot', async () => {
    const lead = workOf('Lead', 0);
    const { copies, kept } = copiesOf([]);

    await filledSince([lead], endOf(3, { copies, keeps: true }));

    const ids = [1, 2, 3].map(idOf);
    expect(lead.tally).toMatchObject({ notInSnapshot: 3, notInSnapshotIds: ids });
    expect(lead.tally).not.toHaveProperty('late');
    expect(lead.progress).toMatchObject({ done: true, notInSnapshot: { records: 3, ids } });
    expect(kept).toHaveBeenLastCalledWith({ objectApiName: 'Lead', records: 3, ids });
  });

  it('counts those the run’s own user created, and reads who created them only once some came', async () => {
    const user = '005000000000001AAA';
    const org = {
      fields: vi.fn(async () => [{ name: 'Id' }, { name: 'CreatedById' }]),
      runUser: vi.fn(async () => user),
    };
    const late = lateOf(org);
    const still = endOf(0, { late });
    await filledSince([workOf('Lead', 0)], still);
    expect(still.page).toHaveBeenCalledTimes(1);
    expect(org.fields).not.toHaveBeenCalled();
    expect(org.runUser).not.toHaveBeenCalled();

    // Of the three that came, one is in the snapshot, and one a colleague created.
    const lead = workOf('Lead', 0);
    const end = endOf(3, { late, copies: copiesOf([1]).copies, keeps: true });
    const { page } = end;
    end.page = vi.fn(async (of, afterId, fields) => {
      const read = await page(of, afterId, fields);
      const creators = [user, user, '005000000000002AAA'];
      return fields === 'Id'
        ? read
        : {
            ...read,
            rows: read.rows.map((row) => ({
              ...row,
              CreatedById: creators[Number(String(row.Id).slice(3, 15)) - 1],
            })),
          };
    });
    await filledSince([lead], end);

    expect(end.page.mock.calls.map(([, afterId, fields]) => [afterId, fields])).toEqual([
      [undefined, 'Id'],
      [undefined, 'Id, CreatedById'],
      [idOf(2), 'Id, CreatedById'],
    ]);
    expect(lead.tally).toMatchObject({ notInSnapshot: 2, createdByRunUser: 1 });
  });

  it('leaves out what came with nothing to mask, and calls the object read to its end', async () => {
    const late = lateOf({
      masked: async () => ({
        select: 'Id, Email',
        missing: [],
        rulesOf: () => [
          { objectApiName: 'Lead', fieldApiName: 'Email', method: 'fake', config: {} },
        ],
      }),
    });
    const emails: Array<string | null> = [null, 'person2@example.com', null];
    const withEmails = (came: number, more: Partial<Omit<EndOfRun<MaskedWork>, 'page'>> = {}) => {
      const end = endOf(came, { late, ...more });
      const { page } = end;
      end.page = vi.fn(async (of, afterId, fields) => {
        const read = await page(of, afterId, fields);
        if (!fields.includes('Email')) return read;
        const rows = read.rows.map((row) => ({
          ...row,
          Email: emails[Number(String(row.Id).slice(3, 15)) - 1],
        }));
        return { ...read, rows };
      });
      return end;
    };
    const lead = workOf('Lead', 0);
    await filledSince([lead], withEmails(3));
    expect(lead.tally.late).toBe(1);
    expect(lead.progress.done).toBe(false);

    const only = workOf('Lead', 0);
    await filledSince([only], withEmails(1));
    expect(only.tally).not.toHaveProperty('late');
    expect(only.progress.done).toBe(true);

    const kept = workOf('Lead', 0);
    await filledSince([kept], withEmails(3, { copies: copiesOf([]).copies, keeps: true }));
    expect(kept.tally).toMatchObject({ notInSnapshot: 1, notInSnapshotIds: [idOf(2)] });
  });

  it('leaves to a resume a record of its snapshot that came back', async () => {
    const lead = workOf('Lead', 0);

    await filledSince([lead], endOf(2, { copies: copiesOf([1]).copies, keeps: true }));

    expect(lead.tally).toMatchObject({ late: 1, notInSnapshot: 1, notInSnapshotIds: [idOf(2)] });
    expect(lead.progress.done).toBe(false);
  });

  it('names what came when the run was to keep the values and found none to keep', async () => {
    const lead = workOf('Lead', 0);

    await filledSince([lead], endOf(1, { keeps: true }));

    expect(lead.tally).toMatchObject({ notInSnapshot: 1, notInSnapshotIds: [idOf(1)] });
    expect(lead.tally).not.toHaveProperty('late');
  });

  it('reads nothing once the run was stopped, and calls the object read to its end no more', async () => {
    const lead = workOf('Lead', 0);
    const end = endOf(1, { stopped: true });

    await filledSince([lead], end);

    expect(end.page).not.toHaveBeenCalled();
    expect(lead.tally.done).toBe(false);
    expect(lead.progress.done).toBe(false);
  });

  it('says which could not be read again, and why, and reads the others', async () => {
    const [lead, account] = [workOf('Lead', 0), workOf('Account', 0)];
    const page = vi.fn<EndOfRun<MaskedWork>['page']>(async (of) => {
      if (of === lead) throw new Error('QUERY_TIMEOUT: too long.');
      return { rows: [{ Id: idOf(1) }] };
    });

    const unread = await filledSince([lead, account], { ...endOf(0), page });

    expect(unread).toContain('Lead held no record when the run counted it');
    expect(unread).toContain('(QUERY_TIMEOUT: too long)');
    expect(unread).toContain('Run it again');
    expect(lead.tally.done).toBe(false);
    expect(account.tally.late).toBe(1);
  });
});

describe('filledSinceSentence', () => {
  it('counts what came by object, and names a new run when no resume masks it', () => {
    const lead = workOf('Lead', 0);
    lead.tally.late = 2;

    expect(filledSinceSentence([workOf('Contact', 3), lead], true)).toBe(
      ' 2 record(s) came during the run into an object that held none when it counted it (Lead 2): ' +
        'they keep their values.',
    );
    expect(filledSinceSentence([lead], false)).toMatch(/ Run it again to mask them\.$/);
    expect(filledSinceSentence([workOf('Lead', 0)], true)).toBe('');
  });
});
