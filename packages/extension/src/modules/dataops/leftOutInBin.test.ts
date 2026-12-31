import { describe, expect, it, vi } from 'vitest';

import { LeftOutInBin } from './leftOutInBin.js';

/** A slice left out of a restore: its object, and the records its backup holds. */
interface Slice {
  objectApiName: string;
  ids: string[];
}

/** A record in the bin, with what its lookup names. */
interface Binned {
  Id: string;
  AccountId?: string;
  ContactId?: string;
  WhatId?: string;
  ActivityId?: string;
}

const SINCE = '2026-12-01T09:00:00.000Z';

/** The lookups of each object, as the org describes them. */
const LOOKUPS: Record<string, Array<{ name: string; referenceTo?: string[] | null }>> = {
  Contact: [
    { name: 'Name', referenceTo: null },
    { name: 'AccountId', referenceTo: ['Account'] },
    { name: 'OwnerId', referenceTo: ['User'] },
  ],
  Case: [
    { name: 'AccountId', referenceTo: ['Account'] },
    { name: 'ContactId', referenceTo: ['Contact'] },
  ],
  Task: [{ name: 'WhatId', referenceTo: ['Account', 'Case'] }],
  EmailMessage: [
    { name: 'ParentId', referenceTo: ['Case'] },
    { name: 'ActivityId', referenceTo: ['Task'] },
  ],
  Lead: [{ name: 'OwnerId', referenceTo: ['User', 'Group'] }],
};

/** What is left out of a restore, on an org whose bin holds `binned`, `page` records a page. */
function leftOutOf(
  slices: Slice[],
  binned: Record<string, Binned[]>,
  page = 2000,
  objects = ['Account', 'Contact', 'Case'],
) {
  const pages = new Map<string, Binned[]>();
  const answerOf = (rows: Binned[], object: string) => {
    const nextRecordsUrl = `/query/${object}-${rows.length}`;
    const rest = rows.slice(page);
    pages.set(nextRecordsUrl, rest);
    return {
      records: rows.slice(0, page),
      done: rest.length === 0,
      ...(rest.length > 0 ? { nextRecordsUrl } : {}),
    };
  };
  const query = vi.fn(async (soql: string, _options?: unknown) => {
    const object = / FROM (\w+) /.exec(soql)?.[1] ?? '';
    return answerOf(binned[object] ?? [], object);
  });
  const queryMore = vi.fn(async (url: string) => answerOf(pages.get(url) ?? [], 'more'));
  const describes = vi.fn(async (name: string) => {
    if (!LOOKUPS[name]) throw Object.assign(new Error('NOT_FOUND'), { errorCode: 'NOT_FOUND' });
    return { fields: LOOKUPS[name] };
  });
  const bin = {
    recordsOf: vi.fn(async ({ ids }: Slice): Promise<AsyncIterable<Array<{ Id: string }>>> =>
      (async function* () {
        yield ids.map((Id) => ({ Id }));
      })(),
    ),
    stopped: vi.fn(() => false),
    log: vi.fn(),
  };
  const leftOut = new LeftOutInBin<Slice>(
    { query, queryMore } as never,
    {
      parts: slices,
      objects,
      since: SINCE,
      describe: describes,
    },
    bin,
  );
  return { leftOut, query, queryMore, describes, bin };
}

describe('LeftOutInBin', () => {
  it('gives the records of the slices that name one that comes back, and those that name them in turn', async () => {
    const { leftOut } = leftOutOf(
      [
        { objectApiName: 'Case', ids: ['c1', 'c2', 'c3'] },
        { objectApiName: 'Contact', ids: ['p1', 'p2'] },
      ],
      {
        Contact: [
          { Id: 'p1', AccountId: 'a1' },
          { Id: 'p2', AccountId: 'a2' },
        ],
        Case: [
          { Id: 'c1', AccountId: 'a1' },
          { Id: 'c2', ContactId: 'p1' },
          { Id: 'c3', ContactId: 'p2' },
        ],
      },
    );

    expect(await leftOut.along(['a1'])).toEqual([
      { objectApiName: 'Case', ids: ['c1', 'c2'] },
      { objectApiName: 'Contact', ids: ['p1'] },
    ]);
    expect(leftOut.unread).toBe(false);
  });

  it('gives the tasks of the emails that come back, which name them nowhere, and no email of a task', async () => {
    const { leftOut } = leftOutOf(
      [
        { objectApiName: 'Task', ids: ['t1', 't2', 't3'] },
        { objectApiName: 'EmailMessage', ids: ['e2'] },
      ],
      {
        Task: [{ Id: 't1' }, { Id: 't2', WhatId: 'a1' }, { Id: 't3', WhatId: 'a2' }],
        EmailMessage: [
          { Id: 'e1', ActivityId: 't1' },
          { Id: 'e2', ActivityId: 't3' },
        ],
      },
      2000,
      ['Account', 'EmailMessage', 'Task'],
    );

    expect(await leftOut.along(['e1'])).toEqual([{ objectApiName: 'Task', ids: ['t1'] }]);
    expect(await leftOut.along(['a1', 't3'])).toEqual([{ objectApiName: 'Task', ids: ['t2'] }]);
    expect(leftOut.unread).toBe(false);
  });

  it('leaves out a record no slice holds: the backup has no copy of it', async () => {
    const { leftOut } = leftOutOf([{ objectApiName: 'Contact', ids: ['p1'] }], {
      Contact: [
        { Id: 'p1', AccountId: 'a1' },
        { Id: 'p9', AccountId: 'a1' },
      ],
    });

    expect(await leftOut.along(['a1'])).toEqual([{ objectApiName: 'Contact', ids: ['p1'] }]);
  });

  it('reads the bin of an object once, every page of it, for the records deleted since the set', async () => {
    const binned = [1, 2, 3, 4, 5].map((n) => ({ Id: `p${n}`, AccountId: `a${n}` }));
    const { leftOut, query, queryMore } = leftOutOf(
      [
        { objectApiName: 'Contact', ids: ['p1', 'p2', 'p3'] },
        { objectApiName: 'Contact', ids: ['p4', 'p5'] },
      ],
      { Contact: binned },
      2,
    );

    expect(await leftOut.along(['a5'])).toEqual([{ objectApiName: 'Contact', ids: ['p5'] }]);
    expect(await leftOut.along(['a1', 'a4'])).toEqual([
      { objectApiName: 'Contact', ids: ['p1', 'p4'] },
    ]);
    expect(query.mock.calls).toEqual([
      [
        `SELECT Id, AccountId FROM Contact WHERE IsDeleted = true AND SystemModstamp >= ${SINCE}`,
        { scanAll: true },
      ],
    ]);
    expect(queryMore).toHaveBeenCalledTimes(2);
  });

  it('reads no slice while the bin holds nothing of its object, nor the bin of one that points at none of the set', async () => {
    const { leftOut, query, bin } = leftOutOf(
      [
        { objectApiName: 'Contact', ids: ['p1'] },
        { objectApiName: 'Lead', ids: ['l1'] },
      ],
      { Lead: [{ Id: 'l1' }] },
    );

    expect(await leftOut.along(['a1'])).toEqual([]);
    expect(query.mock.calls.map(([soql]) => / FROM (\w+) /.exec(soql)?.[1])).toEqual(['Contact']);
    expect(bin.recordsOf).not.toHaveBeenCalled();
    expect(leftOut.unread).toBe(false);
  });

  it('takes an object the org no longer has for one with nothing to come back', async () => {
    const { leftOut, bin } = leftOutOf([{ objectApiName: 'Gone__c', ids: ['g1'] }], {});

    expect(await leftOut.along(['a1'])).toEqual([]);
    expect(leftOut.unread).toBe(false);
    expect(bin.log).not.toHaveBeenCalled();
  });

  it.each([
    ['the org does not describe', 'describe'],
    ['whose bin is not read', 'query'],
    ['whose file does not read', 'file'],
  ])('says it did not read an object %s, and why, and gives the others', async (_, what) => {
    const { leftOut, query, describes, bin } = leftOutOf(
      [
        { objectApiName: 'Contact', ids: ['p1'] },
        { objectApiName: 'Case', ids: ['c1'] },
      ],
      { Contact: [{ Id: 'p1', AccountId: 'a1' }], Case: [{ Id: 'c1', AccountId: 'a1' }] },
    );
    const refused = new Error('REFUSED');
    if (what === 'describe') describes.mockRejectedValueOnce(refused);
    if (what === 'query') query.mockRejectedValueOnce(refused);
    if (what === 'file') bin.recordsOf.mockRejectedValueOnce(refused);

    expect(await leftOut.along(['a1'])).toEqual([{ objectApiName: 'Case', ids: ['c1'] }]);
    expect(leftOut.unread).toBe(true);
    expect(bin.log).toHaveBeenCalledTimes(1);
    expect(bin.log).toHaveBeenCalledWith(expect.stringMatching(/Contact.*REFUSED/));
  });

  it('reads no more once stopped, and says it did not read', async () => {
    const { leftOut, query, bin } = leftOutOf([{ objectApiName: 'Contact', ids: ['p1'] }], {
      Contact: [{ Id: 'p1', AccountId: 'a1' }],
    });
    bin.stopped.mockReturnValue(true);

    expect(await leftOut.along(['a1'])).toEqual([]);
    expect(query).not.toHaveBeenCalled();
    expect(leftOut.unread).toBe(true);
  });
});
