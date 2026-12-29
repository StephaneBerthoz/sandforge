import { describe, expect, it, vi } from 'vitest';
import type { ForgeRunObjectRecords } from '@sandforge/shared';

import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { paced } from '../../test/runnerPace.js';
import {
  DEPENDENTS_READ_LIMIT,
  dependentsUnreadWords,
  dependentsUnsaidWords,
  everyDependent,
  mayHoldMore,
  pagesPastTheFirst,
} from './everyDependent.js';
import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const COLLEAGUE = '005000000000002AAA';

/** `parents` accounts of a run, `children` contacts spread under them that came with it, none of them the run's. */
function accountsWithContacts(
  parents: number,
  children: number,
): { org: MemoryRemovalOrg; plan: ForgeRunObjectRecords[]; asked: string[] } {
  const org = new MemoryRemovalOrg({
    Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
  });
  const accounts = Array.from({ length: parents }, (_, n) => fakeId('001', n));
  const at = minutesAgo(10);
  for (const id of accounts) org.add('Account', { Id: id }, at);
  for (let n = 0; n < children; n++) {
    org.add('Contact', { Id: fakeId('003', n), AccountId: accounts[n % parents] }, at);
  }
  const asked: string[] = [];
  const query = org.query.bind(org);
  org.query = (soql, options) => {
    if (soql.includes(' FROM Contact WHERE AccountId IN ')) asked.push(soql);
    return query(soql, options);
  };
  return { org, plan: [{ objectApiName: 'Account', ids: accounts }], asked };
}

const OPTIONS: RunRemovalOptions = {
  runStartedAt: new Date(Date.now() - 11 * 60_000),
  runEndedAt: new Date(Date.now() - 9 * 60_000),
  includeChanged: false,
};

describe('a removal of records under which more hangs than one read takes', () => {
  it.each([
    [1, 1_999, 1],
    [1, 2_000, 3],
    [1, 10_000, 7],
    [200, 2_000, 3],
    [200, 10_000, 7],
  ])(
    'takes %i account(s) of the run with the %i contacts that came with it, and names them',
    async (parents, children, reads) => {
      const { org, plan, asked } = accountsWithContacts(parents, children);

      const { objects } = await removeRunRecords(org, plan, OPTIONS);

      expect(objects).toEqual([
        expect.objectContaining({
          objectApiName: 'Account',
          deleted: parents,
          keptDependents: 0,
          reasons: [],
          cameAlong: { count: children, objects: ['Contact'] },
        }),
      ]);
      expect(org.all('Contact')).toEqual([]);
      expect(asked).toHaveLength(reads);
      // What a rewind's estimate counts past the first read is no less.
      expect(pagesPastTheFirst(children, 1)).toBeGreaterThanOrEqual(reads - 1);
    },
    paced(60_000),
  );

  it('keeps the one account of 200 a colleague added a contact to since, however late that contact is read', async () => {
    const { org, plan } = accountsWithContacts(200, 4_100);
    const [{ ids }] = plan;
    org.add(
      'Contact',
      { Id: fakeId('003', 99_999), AccountId: ids[7], CreatedById: COLLEAGUE },
      minutesAgo(2),
    );

    const { objects } = await removeRunRecords(org, plan, OPTIONS);

    expect(objects).toEqual([
      expect.objectContaining({ deleted: 199, keptDependents: 1, heldBy: ['Contact'] }),
    ]);
    expect(org.all('Account').map((row) => row.Id)).toEqual([ids[7]]);
  });

  it('reads no further once it knows an account stays', async () => {
    const { org, plan, asked } = accountsWithContacts(1, 0);
    const [{ ids }] = plan;
    for (let n = 0; n < 10_000; n++) {
      org.add(
        'Contact',
        { Id: fakeId('003', n), AccountId: ids[0], CreatedById: COLLEAGUE },
        minutesAgo(2),
      );
    }

    const { objects } = await removeRunRecords(org, plan, OPTIONS);

    expect(objects).toEqual([
      expect.objectContaining({ deleted: 0, keptDependents: 1, heldBy: ['Contact'] }),
    ]);
    // Its first try, then the one once the rest has gone: a read and a page each.
    expect(asked.length).toBeLessThanOrEqual(4);
  });

  it('keeps an account the org would not give every contact of, says so, and takes it once it does', async () => {
    const { org, plan } = accountsWithContacts(1, 2_500);
    const read = org.query.bind(org);
    let refuses = true;
    org.query = (soql, options) =>
      refuses && soql.includes(' AND Id > ')
        ? Promise.reject(new Error('QUERY_TIMEOUT: Your query request was running for too long.'))
        : read(soql, options);

    const first = await removeRunRecords(org, plan, OPTIONS);

    expect(first.objects).toEqual([
      expect.objectContaining({
        deleted: 0,
        keptDependents: 1,
        // Nothing is known to hold it: no object is named as though it did.
        heldBy: [],
        heldUnread: 1,
        reasons: [
          dependentsUnreadWords(
            'Contact',
            'QUERY_TIMEOUT: Your query request was running for too long.',
          ),
        ],
      }),
    ]);
    expect(org.all('Contact')).toHaveLength(2_500);

    refuses = false;
    const again = await removeRunRecords(org, plan, OPTIONS);
    expect(again.objects).toEqual([expect.objectContaining({ deleted: 1, keptDependents: 0 })]);
    expect(again.objects[0]).not.toHaveProperty('heldUnread');
  });

  it('counts apart, once it ran and in its preview, those it could not read and the one a colleague’s contact holds', async () => {
    const { org, plan } = accountsWithContacts(200, 2_500);
    const [{ ids }] = plan;
    // The first of them by its id, so on the page the org does give.
    org.add(
      'Contact',
      { Id: fakeId('002', 1), AccountId: ids[7], CreatedById: COLLEAGUE },
      minutesAgo(2),
    );
    const read = org.query.bind(org);
    org.query = (soql, options) =>
      soql.includes(' AND Id > ')
        ? Promise.reject(new Error('QUERY_TIMEOUT'))
        : read(soql, options);
    const counts = { keptDependents: 200, heldBy: ['Contact'], heldUnread: 199 };

    const { preview } = await removeRunRecords(org, plan, {
      ...OPTIONS,
      previewOnly: true,
      previewHeld: true,
    });
    const { objects } = await removeRunRecords(org, plan, OPTIONS);

    expect(preview?.objects).toEqual([expect.objectContaining({ ...counts, toDelete: 0 })]);
    expect(objects).toEqual([expect.objectContaining({ ...counts, deleted: 0 })]);
  });

  it('says so of the account above, not that a contact holds it, when it is under one of its contacts that the read stopped', async () => {
    const { org, plan } = accountsWithContacts(1, 1);
    const children = {
      Contact: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
    };
    const describeObject = org.describe.bind(org);
    org.describe = async (name) =>
      name === 'Contact'
        ? { ...((await describeObject(name)) as object), childRelationships: children.Contact }
        : describeObject(name);
    for (let n = 0; n < 2_500; n++) {
      org.add('Task', { Id: fakeId('00T', n), WhoId: fakeId('003', 0) }, minutesAgo(10));
    }
    const read = org.query.bind(org);
    org.query = (soql, options) =>
      soql.includes(' AND Id > ')
        ? Promise.reject(new Error('QUERY_TIMEOUT'))
        : read(soql, options);

    const { objects } = await removeRunRecords(org, plan, OPTIONS);

    expect(objects).toEqual([
      expect.objectContaining({
        deleted: 0,
        keptDependents: 1,
        heldBy: [],
        heldUnread: 1,
        reasons: [dependentsUnreadWords('Task', 'QUERY_TIMEOUT')],
      }),
    ]);
  });

  it('says so too when it is what hangs from one of its contacts that the org would not say', async () => {
    const { org, plan } = accountsWithContacts(1, 1);
    const describeObject = org.describe.bind(org);
    org.describe = async (name) => {
      if (name === 'Contact') throw new Error('UNKNOWN_EXCEPTION: try again');
      return describeObject(name);
    };

    const { objects } = await removeRunRecords(org, plan, OPTIONS);

    expect(objects).toEqual([
      expect.objectContaining({
        deleted: 0,
        keptDependents: 1,
        heldBy: [],
        heldUnread: 1,
        reasons: [dependentsUnsaidWords('Contact', 'UNKNOWN_EXCEPTION: try again')],
      }),
    ]);
  });

  it('stops between two pages, and deletes nothing it had not read to the end', async () => {
    const { org, plan, asked } = accountsWithContacts(1, 10_000);
    const stop = new AbortController();
    const read = org.query.bind(org);
    org.query = (soql, options) => {
      if (soql.includes(' AND Id > ')) stop.abort();
      return read(soql, options);
    };

    const outcome = await removeRunRecords(org, plan, { ...OPTIONS, signal: stop.signal });

    expect(outcome.cancelled).toBe(true);
    expect(org.deletes).toEqual([]);
    expect(asked).toHaveLength(3);
    expect(outcome.objects).toEqual([
      expect.objectContaining({ planned: 1, deleted: 0, keptDependents: 0, notReached: 1 }),
    ]);
  });
});

describe('a read of what hangs from some records, page by page', () => {
  const READ = { columns: ['Id', 'AccountId'], child: 'Contact', field: 'AccountId' };

  it('goes on past a page shorter than it asked for, which the org says is not all', async () => {
    const pages = [
      { totalSize: 3, records: [{ Id: fakeId('003', 1) }, { Id: fakeId('003', 2) }] },
      { totalSize: 1, records: [{ Id: fakeId('003', 3) }] },
    ];
    const asked: string[] = [];
    const told: unknown[] = [];

    const answer = await everyDependent(
      {
        query: async (soql) => {
          asked.push(soql);
          return pages[asked.length - 1];
        },
      },
      READ,
      {
        open: () => [fakeId('001', 1)],
        stopped: () => false,
        page: async (rows) => void told.push(...rows),
      },
    );

    expect(answer).toEqual({});
    expect(told).toHaveLength(3);
    expect(asked).toEqual([
      `SELECT Id, AccountId FROM Contact WHERE AccountId IN ('${fakeId('001', 1)}') ORDER BY Id LIMIT 2000`,
      `SELECT Id, AccountId FROM Contact WHERE AccountId IN ('${fakeId('001', 1)}') ` +
        `AND Id > '${fakeId('003', 2)}' ORDER BY Id LIMIT 2000`,
    ]);
  });

  it('may hold more once it fills its limit, or gives fewer than there are', () => {
    const rows = (count: number): unknown[] => new Array<unknown>(count).fill({});
    expect(mayHoldMore({ records: rows(DEPENDENTS_READ_LIMIT - 1) })).toBe(false);
    expect(mayHoldMore({ records: rows(DEPENDENTS_READ_LIMIT) })).toBe(true);
    expect(mayHoldMore({ records: rows(10), totalSize: 10 })).toBe(false);
    expect(mayHoldMore({ records: rows(10), totalSize: 11 })).toBe(true);
  });

  it('counts no page past the first until a read could fill, then each page and one that ends each', () => {
    expect(pagesPastTheFirst(1_999, 1)).toBe(0);
    expect(pagesPastTheFirst(2_000, 1)).toBe(2);
    expect(pagesPastTheFirst(10_000, 1)).toBe(6);
    // Spread over five reads or gathered under one: at most what either takes.
    expect(pagesPastTheFirst(10_000, 5)).toBe(10);
  });
});
