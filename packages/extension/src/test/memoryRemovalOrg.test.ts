import { describe, it, expect } from 'vitest';
import {
  MEMORY_ORG_FACTS,
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  factCombinations,
  type MemoryChild,
  type MemoryOrgOptions,
  type MemoryQueryPage,
  type MemorySubAnswer,
} from './memoryRemovalOrg';
import { realColumns } from './realDescribes';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const OTHER_USER = '005000000000002AAA';
const ACCOUNT = fakeId('001', 1);
const SECOND_ACCOUNT = fakeId('001', 2);
const CONTACT = fakeId('003', 1);
const SECOND_CONTACT = fakeId('003', 2);
const BOSS = fakeId('003', 3);
const REPORT = fakeId('003', 4);
const OPPORTUNITY = fakeId('006', 1);
const PRODUCT_LINE = fakeId('00k', 1);
const FEED_ITEM = fakeId('0D5', 1);

const RELATIONSHIPS: Record<string, MemoryChild[]> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
  ],
  Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }],
  Opportunity: [
    { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
  ],
};

/** What the org answers for one record of a delete. */
interface MemorySaved {
  success: boolean;
  errors: unknown[];
}

/** An org on a clock the test moves, from 20:17:20.966 on a day of the probes. */
function orgAt(options: Omit<MemoryOrgOptions, 'now'> = {}, children = RELATIONSHIPS) {
  let now = Date.parse('2026-10-22T20:17:20.966Z');
  const org = new MemoryRemovalOrg(children, { ...options, now: () => now });
  return {
    org,
    /** Move the org's clock on by `ms`. */
    wait: (ms: number) => {
      now += ms;
    },
  };
}

/** What {@link recordOf} reads of a record, where its object keeps it: a contact alone reports to another. */
const READ_OF_A_RECORD = [
  'Id',
  'IsDeleted',
  'SystemModstamp',
  'LastModifiedDate',
  'LastModifiedById',
  'AccountId',
  'ReportsToId',
];

/** One record of an object, live or in the bin, as queryAll reads it. */
async function recordOf(org: MemoryRemovalOrg, object: string, id: string) {
  const answer = await org.queryAll(
    `SELECT ${realColumns(object, READ_OF_A_RECORD).join(', ')} FROM ${object} WHERE Id = '${id}'`,
  );
  return answer.records[0];
}

const WHEN = '2026-10-01T08:00:00.000Z';

/** An account with two contacts, one reporting to the other, all dated `WHEN`. */
function seeded(options: Omit<MemoryOrgOptions, 'now'> = {}) {
  const made = orgAt(options);
  made.org.add('Account', { Id: ACCOUNT, Name: 'Acme', LastModifiedById: OTHER_USER }, WHEN);
  made.org.add('Contact', { Id: CONTACT, AccountId: ACCOUNT, LastModifiedById: OTHER_USER }, WHEN);
  made.org.add(
    'Contact',
    { Id: SECOND_CONTACT, AccountId: ACCOUNT, LastModifiedById: OTHER_USER },
    WHEN,
  );
  return made;
}

describe('MemoryRemovalOrg', () => {
  describe('reads', () => {
    it('reads the rows a statement names, column by column, by either length of id', async () => {
      const org = new MemoryRemovalOrg();
      org.add('Account', { Id: ACCOUNT, Name: 'Acme' }, '2026-10-14T08:00:00.000Z');

      const answer = await org.query(
        `SELECT Id, LastModifiedDate FROM Account WHERE Id IN ('${ACCOUNT.slice(0, 15)}')`,
      );

      expect(answer.records).toEqual([
        { Id: ACCOUNT, LastModifiedDate: '2026-10-14T08:00:00.000Z' },
      ]);
    });

    it('refuses a statement it cannot read, rather than select nothing', async () => {
      const org = new MemoryRemovalOrg();
      await expect(org.query("SELECT Id FROM Account WHERE Name LIKE 'A%'")).rejects.toThrow();
      await expect(org.query('SELECT Account.Name FROM Contact')).rejects.toThrow();
    });

    it('refuses a statement that names a column twice, in the org’s words, whichever way it is written', async () => {
      const org = new MemoryRemovalOrg();
      org.add('Account', { Id: ACCOUNT });

      await expect(org.query('SELECT Id, CreatedDate, CreatedDate FROM Account')).rejects.toThrow(
        expect.objectContaining({
          errorCode: 'INVALID_FIELD',
          message: 'duplicate field selected: CreatedDate',
        }),
      );
      await expect(org.query('SELECT Id, id FROM Account')).rejects.toThrow(
        'duplicate field selected: id',
      );
    });

    it('answers a column of the record a lookup names under that lookup, and refuses one of a lookup no row holds', async () => {
      const org = new MemoryRemovalOrg();
      org.add('Account', { Id: ACCOUNT, Name: 'Acme' });
      org.add('Contact', { Id: CONTACT, AccountId: ACCOUNT });
      org.add('Contact', { Id: SECOND_CONTACT, AccountId: null });

      const { records } = await org.query('SELECT Id, Account.Name FROM Contact');

      expect(records).toEqual([
        { Id: CONTACT, Account: { Name: 'Acme' } },
        { Id: SECOND_CONTACT, Account: null },
      ]);
      await expect(org.query('SELECT Id, Owner.Name FROM Contact')).rejects.toThrow('Owner.Name');
    });

    it('dates a row it takes in now, to the second, its system stamp with its modified date', async () => {
      const { org } = orgAt();
      org.add('Account', { Id: ACCOUNT });
      org.add('Account', { Id: SECOND_ACCOUNT, LastModifiedDate: WHEN });

      expect(org.all('Account')).toEqual([
        expect.objectContaining({
          CreatedDate: '2026-10-22T20:17:20.000Z',
          SystemModstamp: '2026-10-22T20:17:20.000Z',
          IsDeleted: false,
        }),
        expect.objectContaining({ SystemModstamp: WHEN }),
      ]);
    });

    it('leaves deleted records and archived activities out of a plain query, and reads both through queryAll', async () => {
      const { org } = seeded();
      org.add('Task', { Id: fakeId('00T', 1), Status: 'Completed' }, WHEN);
      org.add('Task', { Id: fakeId('00T', 2), Status: 'Open' }, WHEN);
      org.archive('Task', fakeId('00T', 1));
      org.trash('Contact', CONTACT);

      expect((await org.query('SELECT COUNT() FROM Task')).totalSize).toBe(1);
      expect((await org.query('SELECT COUNT() FROM Contact')).totalSize).toBe(1);
      expect(
        (await org.query('SELECT COUNT() FROM Task WHERE IsDeleted = false', { scanAll: true }))
          .totalSize,
      ).toBe(2);
      expect((await org.queryAll('SELECT Id FROM Contact WHERE IsDeleted = true')).records).toEqual(
        [{ Id: CONTACT }],
      );
      expect((await org.queryDeleted('SELECT Id FROM Contact')).records).toHaveLength(2);
    });

    it('answers the one-row pre-check with the latest stamp, live or in the bin, and no row for an empty object', async () => {
      const { org, wait } = seeded();
      wait(5_000);
      org.trash('Contact', SECOND_CONTACT);
      const latest = 'SELECT SystemModstamp FROM Contact ORDER BY SystemModstamp DESC LIMIT 1';

      expect((await org.queryAll(latest)).records).toEqual([
        { SystemModstamp: '2026-10-22T20:17:25.000Z' },
      ]);
      expect((await org.query(latest)).records).toEqual([{ SystemModstamp: WHEN }]);
      expect((await org.queryAll(latest.replace('Contact', 'Event'))).records).toEqual([]);
    });

    it('splits the recycle bin exactly at a stamp written with milliseconds, by count and by id', async () => {
      const { org, wait } = seeded();
      org.add('Contact', { Id: BOSS }, WHEN);
      org.trash('Contact', CONTACT);
      wait(1_000);
      org.trash('Contact', SECOND_CONTACT);
      wait(1_000);
      org.trash('Contact', BOSS);
      // The second deletion's second, half a second in: it counts from that second's start.
      const at = '2026-10-22T20:17:21.500Z';

      const before = await org.queryAll(
        `SELECT Id FROM Contact WHERE IsDeleted = true AND SystemModstamp < ${at}`,
      );
      const after = await org.queryAll(
        `SELECT Id FROM Contact WHERE IsDeleted = true AND SystemModstamp >= ${at}`,
      );

      expect(before.records).toEqual([{ Id: CONTACT }]);
      expect(after.records).toEqual([{ Id: SECOND_CONTACT }, { Id: BOSS }]);
    });

    it('refuses to read an object it is told the org will not read whole, with the org’s words', async () => {
      const org = new MemoryRemovalOrg();
      org.refuseRead.set('ContentDocumentLink', {
        errorCode: 'MALFORMED_QUERY',
        message: 'Implementation restriction: filter by Id',
      });

      await expect(org.query('SELECT Id FROM ContentDocumentLink')).rejects.toMatchObject({
        errorCode: 'MALFORMED_QUERY',
      });
    });

    it('refuses a user without View All Data a read of feed items by anything but their Id, in the org’s words, and reads them so with it', async () => {
      const org = new MemoryRemovalOrg();
      const permissions = { Id: '0Up000000000001AAA', PermissionsViewAllData: false };
      org.add('UserPermissionAccess', permissions, WHEN);
      org.add('Account', { Id: ACCOUNT, Name: 'Acme' }, WHEN);
      org.add('FeedItem', { Id: FEED_ITEM, ParentId: ACCOUNT }, WHEN);
      const byParent =
        `SELECT Id, ParentId FROM FeedItem WHERE ParentId IN ('${ACCOUNT}') ` +
        'AND CreatedDate >= 2026-10-01T00:00:00.000Z';

      await expect(org.query(byParent)).rejects.toMatchObject({
        errorCode: 'MALFORMED_QUERY',
        message: 'Implementation restriction: FeedItem requires a filter by Id',
      });
      await expect(org.queryAll('SELECT Id FROM FeedItem')).rejects.toMatchObject({
        errorCode: 'MALFORMED_QUERY',
      });
      // A composite answers it in its subrequest, as the org did.
      const composite = (await org.request({
        method: 'POST',
        url: '/services/data/v66.0/composite',
        body: {
          compositeRequest: [
            {
              method: 'GET',
              url: `/services/data/v66.0/query?q=${encodeURIComponent(byParent)}`,
              referenceId: 'q0',
            },
          ],
        },
      })) as { compositeResponse: MemorySubAnswer[] };
      expect(composite.compositeResponse).toEqual([
        expect.objectContaining({
          httpStatusCode: 400,
          body: [
            {
              errorCode: 'MALFORMED_QUERY',
              message: 'Implementation restriction: FeedItem requires a filter by Id',
            },
          ],
        }),
      ]);
      expect(
        (await org.query(`SELECT Id, ParentId FROM FeedItem WHERE Id IN ('${FEED_ITEM}')`)).records,
      ).toEqual([{ Id: FEED_ITEM, ParentId: ACCOUNT }]);

      org.edit('UserPermissionAccess', permissions.Id, { PermissionsViewAllData: true });
      expect((await org.query(byParent)).records).toEqual([{ Id: FEED_ITEM, ParentId: ACCOUNT }]);
    });

    it('reads feed items by their parent for an org whose user it holds no permissions of, as the fake’s user always read them', async () => {
      const org = new MemoryRemovalOrg();
      org.add('FeedItem', { Id: FEED_ITEM, ParentId: ACCOUNT }, WHEN);

      const answer = await org.query(`SELECT Id FROM FeedItem WHERE ParentId = '${ACCOUNT}'`);

      expect(answer.records).toEqual([{ Id: FEED_ITEM }]);
    });
  });

  describe('cursors', () => {
    /** An org of `count` accounts. */
    function accounts(count: number, options: Omit<MemoryOrgOptions, 'now'> = {}) {
      const { org } = orgAt(options, {});
      for (let n = 1; n <= count; n++) org.add('Account', { Id: fakeId('001', n) }, WHEN);
      return org;
    }

    /** Every row behind a query, page by page. */
    async function drain(org: MemoryRemovalOrg, first: MemoryQueryPage): Promise<number[]> {
      const sizes = [first.records.length];
      let page = first;
      while (!page.done && page.nextRecordsUrl) {
        page = await org.queryMore(page.nextRecordsUrl);
        sizes.push(page.records.length);
      }
      return sizes;
    }

    it('answers a large read in pages of 2,000 behind a cursor, read to the end', async () => {
      const org = accounts(4_500);

      const first = await org.query('SELECT Id FROM Account');

      expect(first).toMatchObject({ totalSize: 4_500, done: false });
      expect(await drain(org, first)).toEqual([2_000, 2_000, 500]);
      expect(org.openCursors).toBe(0);
    });

    it('pages as unevenly as an org does when told to, so no reader may count on a page size', async () => {
      const org = accounts(4_500, { pageSize: (page) => (page === 0 ? 200 : 2_000 - page * 28) });

      expect(await drain(org, await org.query('SELECT Id FROM Account'))).toEqual([
        200, 1_972, 1_944, 384,
      ]);
    });

    it('pages a statement as it is told for its width, a wide one shorter, as a scratch org answered a snapshot (P-D2)', async () => {
      const org = accounts(2_500, {
        pageSize: (_page, soql) => (soql.startsWith('SELECT Id, Name') ? 1_000 : 2_000),
      });

      expect(await drain(org, await org.query('SELECT Id, Name FROM Account'))).toEqual([
        1_000, 1_000, 500,
      ]);
      expect(await drain(org, await org.query('SELECT Id FROM Account'))).toEqual([2_000, 500]);
    });

    it('reads a semi-join as the list of what its inner statement selects, through the recycle bin when the outer one reads it', async () => {
      const org = accounts(3);
      org.add('Contact', { Id: '003000000000001AAA', AccountId: fakeId('001', 1) });
      org.add('Contact', { Id: '003000000000002AAA', AccountId: fakeId('001', 3) });
      org.trash('Account', fakeId('001', 3));

      const live = await org.query(
        "SELECT Id FROM Contact WHERE AccountId IN (SELECT Id FROM Account WHERE Name != 'none')",
      );
      const none = await org.query(
        "SELECT COUNT() FROM Contact WHERE AccountId IN (SELECT Id FROM Account WHERE Name = 'none')",
      );

      expect(live.records.map((row) => row.Id)).toEqual(['003000000000001AAA']);
      expect(none.totalSize).toBe(0);
    });

    it('keeps every cursor open by default: the oldest of 150 still reads its next page', async () => {
      const org = accounts(201, { pageSize: 200 });
      const oldest = await org.query('SELECT Id FROM Account');
      for (let n = 0; n < 149; n++) await org.query('SELECT Id FROM Account');

      expect(org.openCursors).toBe(150);
      expect((await org.queryMore(oldest.nextRecordsUrl ?? '')).records).toHaveLength(1);
    });

    it('fails the next read of a cursor it released or let expire, never ends it short', async () => {
      const org = accounts(201, { pageSize: 200, cursorLimit: 2 });
      const released = await org.query('SELECT Id FROM Account');
      const kept = await org.query('SELECT Id FROM Account');
      await org.query('SELECT Id FROM Account');

      await expect(org.queryMore(released.nextRecordsUrl ?? '')).rejects.toMatchObject({
        errorCode: 'INVALID_QUERY_LOCATOR',
      });
      expect((await org.queryMore(kept.nextRecordsUrl ?? '')).done).toBe(true);
      const left = await org.query('SELECT Id FROM Account');
      org.expireCursors();
      await expect(org.queryMore(left.nextRecordsUrl ?? '')).rejects.toMatchObject({
        errorCode: 'INVALID_QUERY_LOCATOR',
      });
    });
  });

  describe('the composite call', () => {
    const query = (soql: string, n: number, all = false) => ({
      method: 'GET',
      url: `/services/data/v66.0/${all ? 'queryAll' : 'query'}?q=${encodeURIComponent(soql)}`,
      referenceId: `q${n}`,
    });
    const describeOf = (object: string, n: number, since?: string) => ({
      method: 'GET',
      url: `/services/data/v66.0/sobjects/${object}/describe`,
      referenceId: `d${n}`,
      ...(since ? { httpHeaders: { 'If-Modified-Since': since } } : {}),
    });
    const send = async (org: MemoryRemovalOrg, compositeRequest: unknown[]) =>
      (
        (await org.request({
          method: 'POST',
          url: '/services/data/v66.0/composite',
          body: JSON.stringify({ allOrNone: false, compositeRequest }),
        })) as { compositeResponse: MemorySubAnswer[] }
      ).compositeResponse;

    it('runs five queries and halts the sixth, the call itself answering, as one request', async () => {
      const { org } = seeded();

      const answers = await send(
        org,
        Array.from({ length: 6 }, (_, n) => query('SELECT Id FROM Contact', n, n % 2 === 1)),
      );

      expect(answers.slice(0, 5).map((answer) => answer.httpStatusCode)).toEqual([
        200, 200, 200, 200, 200,
      ]);
      expect(answers[5]).toEqual({
        body: [
          {
            errorCode: 'PROCESSING_HALTED',
            message: 'Limit number of query or Collections in Rest Operations reached.',
          },
        ],
        httpHeaders: {},
        httpStatusCode: 400,
        referenceId: 'q5',
      });
      expect(org.requests).toBe(1);
    });

    it('counts a cursor’s next page among the five, and not a describe', async () => {
      const { org } = orgAt({ pageSize: 1 }, {});
      for (let n = 1; n <= 7; n++) org.add('Account', { Id: fakeId('001', n) }, WHEN);
      const cursors = await Promise.all(
        Array.from({ length: 6 }, () => org.query('SELECT Id FROM Account')),
      );

      const pages = await send(
        org,
        cursors.map((page, n) => ({
          method: 'GET',
          url: page.nextRecordsUrl,
          referenceId: `n${n}`,
        })),
      );
      const mixed = await send(org, [
        ...Array.from({ length: 5 }, (_, n) => query('SELECT Id FROM Account LIMIT 1', n)),
        ...Array.from({ length: 20 }, (_, n) => describeOf('Account', n)),
      ]);

      expect(pages.map((answer) => answer.httpStatusCode)).toEqual([200, 200, 200, 200, 200, 400]);
      expect(pages[0].body).toMatchObject({ records: [{ Id: fakeId('001', 2) }], done: false });
      expect(mixed.every((answer) => answer.httpStatusCode === 200)).toBe(true);
    });

    it('refuses a call of 26 subrequests whole', async () => {
      const { org } = seeded();

      await expect(
        send(
          org,
          Array.from({ length: 26 }, (_, n) => describeOf('Account', n)),
        ),
      ).rejects.toMatchObject({
        errorCode: 'LIMIT_EXCEEDED',
        message: 'The request can’t contain more than 25 operations.',
      });
    });

    it('answers a describe not modified since a date with 304 and no body, until the schema changes', async () => {
      const { org, wait } = seeded();
      const since = '2026-10-22T20:17:20.000Z';

      const [unchanged] = await send(org, [describeOf('Account', 0, since)]);
      wait(5_000);
      org.changeSchema('Account', [{ name: 'Region__c', type: 'string' }]);
      const [changed] = await send(org, [describeOf('Account', 1, since)]);

      expect(unchanged).toMatchObject({ httpStatusCode: 304, body: null });
      expect(changed).toMatchObject({
        httpStatusCode: 200,
        body: { name: 'Account', fields: [{ name: 'Region__c' }] },
      });
    });

    it('answers a refused read and a released cursor in their own subrequest, the others read', async () => {
      const { org } = seeded();
      org.refuseRead.set('Lead', {
        errorCode: 'INVALID_TYPE',
        message: 'sObject type Lead is not supported',
      });

      const answers = await send(org, [
        query('SELECT Id FROM Lead', 0),
        { method: 'GET', url: '/services/data/v66.0/query/01gMEM99-2000', referenceId: 'n0' },
        query('SELECT Id FROM Account', 1),
      ]);

      expect(answers.map((answer) => [answer.httpStatusCode, answer.body])).toEqual([
        [400, [{ errorCode: 'INVALID_TYPE', message: 'sObject type Lead is not supported' }]],
        [400, [{ errorCode: 'INVALID_QUERY_LOCATOR', message: 'invalid query locator' }]],
        [200, { totalSize: 1, done: true, records: [{ Id: ACCOUNT }] }],
      ]);
    });

    it('refuses a statement naming a field the object does not have, as the org does, and reads one that does not', async () => {
      const { org } = seeded();
      org.missingFields.set('Account', new Set(['CreatedDate']));

      const answers = await send(org, [
        query('SELECT Id FROM Account WHERE CreatedDate >= 2026-01-01T00:00:00Z', 0),
        query('SELECT Id FROM Account', 1),
      ]);

      expect(answers.map((answer) => [answer.httpStatusCode, answer.body])).toEqual([
        [
          400,
          [
            {
              errorCode: 'INVALID_FIELD',
              message: "No such column 'CreatedDate' on entity 'Account'.",
            },
          ],
        ],
        [200, { totalSize: 1, done: true, records: [{ Id: ACCOUNT }] }],
      ]);
    });

    it('answers a read sent alone through the connection, and rejects one the org refuses', async () => {
      const { org } = seeded();

      await expect(
        org.request({
          method: 'GET',
          url: `/query?q=${encodeURIComponent('SELECT Id FROM Account')}`,
        }),
      ).resolves.toMatchObject({ records: [{ Id: ACCOUNT }] });
      await expect(
        org.request({ method: 'GET', url: '/services/data/v66.0/query/01gMEM99-2000' }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_QUERY_LOCATOR' });
    });

    it('counts the SOAP calls apart from the REST requests', async () => {
      const { org } = seeded();
      org.trash('Account', ACCOUNT);

      await org.serverTime();
      await org.undelete([ACCOUNT]);
      await org.query('SELECT Id FROM Account');

      expect({ requests: org.requests, soapCalls: org.soapCalls }).toEqual({
        requests: 1,
        soapCalls: 2,
      });
    });
  });

  describe('deleting', () => {
    it('deletes into its recycle bin, taking along what cascades, and refuses what it is told to', async () => {
      const org = new MemoryRemovalOrg({
        Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
      });
      org.add('Account', { Id: ACCOUNT });
      org.add('Account', { Id: SECOND_ACCOUNT });
      org.add('Contact', { Id: CONTACT, AccountId: ACCOUNT });
      org.refuse.set(SECOND_ACCOUNT, 'locked');

      const answer = await org.destroy('Account', [ACCOUNT, SECOND_ACCOUNT]);

      expect(answer).toEqual([
        { id: ACCOUNT, success: true, errors: [] },
        { success: false, errors: [{ statusCode: 'DELETE_FAILED', message: 'locked' }] },
      ]);
      expect(org.all('Contact')).toEqual([]);
      const bin = await org.queryDeleted(
        `SELECT Id FROM Contact WHERE Id IN ('${CONTACT}') AND IsDeleted = true`,
      );
      expect(bin.records).toEqual([{ Id: CONTACT }]);
    });

    it('stamps a delete to its second, as the deleting user, on the record and on what cascades from it', async () => {
      const { org } = seeded();

      await org.destroy('Account', [ACCOUNT]);

      const deleted = {
        IsDeleted: true,
        SystemModstamp: '2026-10-22T20:17:20.000Z',
        LastModifiedDate: '2026-10-22T20:17:20.000Z',
        LastModifiedById: MEMORY_ORG_USER,
      };
      expect(await recordOf(org, 'Account', ACCOUNT)).toMatchObject(deleted);
      expect(await recordOf(org, 'Contact', CONTACT)).toMatchObject(deleted);
      const since = await org.queryAll(
        'SELECT Id FROM Contact WHERE IsDeleted = true AND SystemModstamp >= 2026-10-22T20:17:20Z',
      );
      expect(since.records).toHaveLength(2);
    });

    it('sends a record to the bin with the stamps it had, when told a delete stamps nothing', async () => {
      const { org } = seeded({ facts: { deleteStamps: false } });

      await org.destroy('Account', [ACCOUNT]);

      expect(await recordOf(org, 'Contact', CONTACT)).toMatchObject({
        IsDeleted: true,
        SystemModstamp: WHEN,
        LastModifiedById: OTHER_USER,
      });
    });

    it('clears a lookup to the deleted record and restamps the child as the deleting user, or leaves its stamps when told', async () => {
      for (const restamps of [true, false]) {
        const { org } = seeded({ facts: { clearedLookupRestamps: restamps } });
        org.add('Contact', { Id: BOSS, LastModifiedById: OTHER_USER }, WHEN);
        org.add('Contact', { Id: REPORT, ReportsToId: BOSS, LastModifiedById: OTHER_USER }, WHEN);

        await org.destroy('Contact', [BOSS]);

        expect(await recordOf(org, 'Contact', REPORT)).toMatchObject(
          restamps
            ? {
                ReportsToId: null,
                SystemModstamp: '2026-10-22T20:17:20.000Z',
                LastModifiedById: MEMORY_ORG_USER,
              }
            : { ReportsToId: null, SystemModstamp: WHEN, LastModifiedById: OTHER_USER },
        );
      }
    });

    it('deletes the parents of a call of several objects first: a child listed before its parent goes with it', async () => {
      const { org } = seeded();

      const answer = await org.destroy('Contact', [CONTACT, SECOND_CONTACT, ACCOUNT]);
      await org.undelete([ACCOUNT]);

      expect(answer).toEqual([
        { success: false, errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'gone' }] },
        { success: false, errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'gone' }] },
        { id: ACCOUNT, success: true, errors: [] },
      ]);
      // Gone with their account, they come back with it.
      expect(org.all('Contact').map((row) => row.Id)).toEqual([CONTACT, SECOND_CONTACT]);
    });

    it('deletes in the order listed when told the org does: the children go alone and stay when the parent comes back', async () => {
      const { org } = seeded({ facts: { parentsDeletedFirst: false } });

      const answer = await org.destroy('Contact', [CONTACT, SECOND_CONTACT, ACCOUNT]);
      await org.undelete([ACCOUNT]);

      expect((answer as Array<{ success: boolean }>).map((one) => one.success)).toEqual([
        true,
        true,
        true,
      ]);
      expect(org.all('Contact')).toEqual([]);
    });

    it('refuses the delete of an activated order in the org’s words, and of the account it hangs from in its own, until the order is a draft (P8)', async () => {
      const ORDER = fakeId('801', 1);
      const { org } = orgAt(
        {},
        { Account: [{ childSObject: 'Order', field: 'AccountId', cascadeDelete: true }] },
      );
      org.add('Account', { Id: ACCOUNT });
      org.add('Order', { Id: ORDER, AccountId: ACCOUNT, Status: 'Activated' });

      expect(await org.destroy('Order', [ORDER])).toEqual([
        {
          success: false,
          errors: [
            {
              statusCode: 'DELETE_FAILED',
              message:
                'unable to modify activated order:  cannot delete order, or add or remove order products',
            },
          ],
        },
      ]);
      expect(await org.destroy('Account', [ACCOUNT])).toEqual([
        {
          success: false,
          errors: [
            {
              statusCode: 'DELETE_FAILED',
              message:
                `Your attempt to delete ${ACCOUNT} could not be completed because it is associated ` +
                `with the following active orders.: ${ORDER}`,
            },
          ],
        },
      ]);
      org.edit('Order', ORDER, { Status: 'Draft' });
      expect(await org.destroy('Order', [ORDER])).toEqual([
        { id: ORDER, success: true, errors: [] },
      ]);
    });

    it('refuses to delete a parent a live child names through a restricted lookup, until the child goes', async () => {
      const { org } = orgAt(
        {},
        {
          Account: [{ childSObject: 'Contract', field: 'AccountId', restrictedDelete: true }],
        },
      );
      org.add('Account', { Id: ACCOUNT });
      org.add('Contract', { Id: fakeId('800', 1), AccountId: ACCOUNT });

      const refused = await org.destroy('Account', [ACCOUNT]);
      await org.destroy('Contract', [fakeId('800', 1)]);
      const deleted = await org.destroy('Account', [ACCOUNT]);

      expect(refused).toEqual([
        {
          success: false,
          errors: [
            {
              statusCode: 'DELETE_FAILED',
              message: `Contract ${fakeId('800', 1)} still names it in AccountId`,
            },
          ],
        },
      ]);
      expect(deleted).toEqual([{ id: ACCOUNT, success: true, errors: [] }]);
      expect((await org.describe('Account')) as object).toMatchObject({
        childRelationships: [{ childSObject: 'Contract', restrictedDelete: true }],
      });
    });

    it('shows a hard-deleted record and what went with it deleted in queryAll, as the org did, or nowhere when told; it never comes back', async () => {
      // A Bulk API hardDelete of an account with two contacts and an
      // opportunity, on a test org: queryAll read the account and its
      // children IsDeleted = true, as after a delete to the recycle bin, and
      // their undelete answered "Entity is not in the recycle bin".
      for (const shown of [true, false]) {
        const { org } = seeded(shown ? {} : { facts: { hardDeleteInQueryAll: false } });

        org.hardDelete('Account', ACCOUNT);

        const read = await org.queryAll('SELECT Id, IsDeleted FROM Contact');
        expect(read.records).toEqual(
          shown
            ? [
                { Id: CONTACT, IsDeleted: true },
                { Id: SECOND_CONTACT, IsDeleted: true },
              ]
            : [],
        );
        expect(await org.undelete([ACCOUNT])).toEqual([
          {
            id: ACCOUNT,
            success: false,
            errors: [
              { statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' },
            ],
          },
        ]);
      }
    });
  });

  describe('bringing back', () => {
    it('brings a parent back with the children deleted with it, stamped to its second as the undeleting user', async () => {
      const { org, wait } = seeded();
      await org.destroy('Account', [ACCOUNT]);
      wait(5_765);

      const answer = await org.undelete([ACCOUNT]);

      expect(answer).toEqual([{ id: ACCOUNT, success: true, errors: [] }]);
      const back = {
        IsDeleted: false,
        SystemModstamp: '2026-10-22T20:17:26.000Z',
        LastModifiedDate: '2026-10-22T20:17:26.000Z',
        LastModifiedById: MEMORY_ORG_USER,
      };
      expect(await recordOf(org, 'Account', ACCOUNT)).toMatchObject(back);
      expect(await recordOf(org, 'Contact', CONTACT)).toMatchObject(back);
      expect(await recordOf(org, 'Contact', SECOND_CONTACT)).toMatchObject(back);
    });

    it('refuses its user, told they lack Modify All Data, the undelete of what another user deleted, and brings back their own', async () => {
      const { org } = seeded();
      org.add('Account', { Id: SECOND_ACCOUNT, Name: 'Own' }, WHEN);
      org.trash('Account', ACCOUNT, OTHER_USER);
      org.trash('Account', SECOND_ACCOUNT);
      org.othersDeletionsRefused = true;

      const answer = await org.undelete([ACCOUNT, SECOND_ACCOUNT]);

      expect(answer).toEqual([
        {
          id: ACCOUNT,
          success: false,
          errors: [
            {
              statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
              message: 'insufficient access rights on object id',
            },
          ],
        },
        { id: SECOND_ACCOUNT, success: true, errors: [] },
      ]);
      expect(org.inBin('Contact').map((row) => row.Id)).toEqual([CONTACT, SECOND_CONTACT]);
      // Someone else in the org brings back whoever's deletion, as before.
      org.untrash(ACCOUNT, OTHER_USER);
      expect(org.all('Contact')).toHaveLength(2);
    });

    it('shows its user, of an object told so, only their own deletions in the recycle bin', async () => {
      const { org } = seeded();
      org.trash('Contact', CONTACT, OTHER_USER);
      org.trash('Contact', SECOND_CONTACT);
      org.binShowsOwnOnly.add('Contact');

      const answer = await org.queryAll('SELECT Id FROM Contact WHERE IsDeleted = true');

      expect(answer.records.map((row) => row.Id)).toEqual([SECOND_CONTACT]);
      expect(org.inBin('Contact')).toHaveLength(2);
    });

    it('leaves the last modifier as it was when told an undelete does not set it, the dates moving all the same', async () => {
      const { org, wait } = seeded({ facts: { undeleterIsLastModifier: false } });
      org.trash('Account', ACCOUNT, OTHER_USER);
      wait(5_000);

      await org.undelete([ACCOUNT]);

      expect(await recordOf(org, 'Contact', CONTACT)).toMatchObject({
        SystemModstamp: '2026-10-22T20:17:25.000Z',
        LastModifiedById: OTHER_USER,
      });
    });

    it('leaves in the bin a child deleted on its own before its parent, its stamp unmoved by either', async () => {
      const { org, wait } = seeded();
      org.trash('Contact', CONTACT);
      wait(3_000);
      org.trash('Account', ACCOUNT);
      wait(3_000);

      await org.undelete([ACCOUNT]);

      expect(org.all('Contact').map((row) => row.Id)).toEqual([SECOND_CONTACT]);
      expect(await recordOf(org, 'Contact', CONTACT)).toMatchObject({
        IsDeleted: true,
        SystemModstamp: '2026-10-22T20:17:20.000Z',
      });
    });

    it('brings back a child deleted on its own with its parent, when told the bin does', async () => {
      const { org, wait } = seeded({ facts: { childDeletedAloneStays: false } });
      org.trash('Contact', CONTACT);
      wait(3_000);
      org.trash('Account', ACCOUNT);

      await org.undelete([ACCOUNT]);

      expect(
        org
          .all('Contact')
          .map((row) => row.Id)
          .sort(),
      ).toEqual([CONTACT, SECOND_CONTACT]);
    });

    it('refuses a child deleted with its parent while the parent is in the bin, or brings it back alone when told', async () => {
      for (const alone of [false, true]) {
        const { org } = seeded({ facts: { cascadeChildComesBackAlone: alone } });
        org.trash('Account', ACCOUNT);

        const answer = await org.undelete([CONTACT]);

        expect(answer).toEqual([
          alone
            ? { id: CONTACT, success: true, errors: [] }
            : {
                id: CONTACT,
                success: false,
                errors: [
                  {
                    statusCode: 'UNDELETE_FAILED',
                    message: 'Entity is not in the recycle bin',
                  },
                ],
              },
        ]);
      }
    });

    it('keeps for good in the bin a child deleted on its own, then its parent: refused with its parent, after it or before it, though queryAll reads it deleted', async () => {
      const refused = {
        id: CONTACT,
        success: false,
        errors: [{ statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' }],
      };
      const stuck = (): ReturnType<typeof seeded> => {
        const made = seeded();
        made.org.trash('Contact', CONTACT);
        made.wait(3_000);
        made.org.trash('Account', ACCOUNT);
        return made;
      };

      const together = stuck().org;
      expect(await together.undelete([ACCOUNT, CONTACT])).toEqual([
        { id: ACCOUNT, success: true, errors: [] },
        refused,
      ]);
      const after = stuck().org;
      await after.undelete([ACCOUNT]);
      expect(await after.undelete([CONTACT])).toEqual([refused]);
      const before = stuck().org;
      expect(await before.undelete([CONTACT])).toEqual([refused]);

      for (const org of [together, after, before]) {
        expect(await recordOf(org, 'Contact', CONTACT)).toMatchObject({ IsDeleted: true });
        expect(org.all('Contact').map((row) => row.Id)).not.toContain(CONTACT);
      }
      expect(after.all('Account').map((row) => row.Id)).toEqual([ACCOUNT]);
      expect(before.all('Account')).toEqual([]);
    });

    it('keeps for good a child deleted on its own whose parent then goes with its own parent, and leaves alone one whose parent stays', async () => {
      const { org, wait } = seeded();
      org.add('Opportunity', { Id: OPPORTUNITY, AccountId: ACCOUNT }, WHEN);
      org.add('OpportunityLineItem', { Id: PRODUCT_LINE, OpportunityId: OPPORTUNITY }, WHEN);
      org.trash('OpportunityLineItem', PRODUCT_LINE);
      org.trash('Contact', SECOND_CONTACT);
      wait(2_000);
      org.trash('Account', ACCOUNT);
      await org.undelete([ACCOUNT]);

      expect(await org.undelete([PRODUCT_LINE, SECOND_CONTACT])).toEqual([
        {
          id: PRODUCT_LINE,
          success: false,
          errors: [{ statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' }],
        },
        {
          id: SECOND_CONTACT,
          success: false,
          errors: [{ statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' }],
        },
      ]);
      const alone = seeded().org;
      alone.trash('Contact', CONTACT);
      expect(await alone.undelete([CONTACT])).toEqual([{ id: CONTACT, success: true, errors: [] }]);
    });

    it('keeps for good in the bin a case deleted on its own, then the account it points at through a lookup that restricts the account’s delete, though the account’s undelete never brings it back: refused with it, after it or before it (F41, a case under its account, live)', async () => {
      const CASE = fakeId('500', 1);
      const refused = {
        id: CASE,
        success: false,
        errors: [{ statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' }],
      };
      const restricting: Record<string, MemoryChild[]> = {
        Account: [{ childSObject: 'Case', field: 'AccountId', restrictedDelete: true }],
      };
      const stuck = (facts: MemoryOrgOptions['facts'] = {}): MemoryRemovalOrg => {
        const { org, wait } = orgAt({ facts }, restricting);
        org.add('Account', { Id: ACCOUNT, Name: 'Acme' }, WHEN);
        org.add('Case', { Id: CASE, AccountId: ACCOUNT }, WHEN);
        org.trash('Case', CASE);
        wait(3_000);
        org.trash('Account', ACCOUNT);
        return org;
      };

      const together = stuck();
      expect(await together.undelete([ACCOUNT, CASE])).toEqual([
        { id: ACCOUNT, success: true, errors: [] },
        refused,
      ]);
      const after = stuck();
      await after.undelete([ACCOUNT]);
      expect(await after.undelete([CASE])).toEqual([refused]);
      const before = stuck();
      expect(await before.undelete([CASE])).toEqual([refused]);
      for (const org of [together, after, before]) {
        expect(await recordOf(org, 'Case', CASE)).toMatchObject({ IsDeleted: true });
      }
      // The account's undelete never brings back a record it restricts the
      // delete by, with the bin's other fact either way: the case was never
      // its parent's to take along.
      const loose = stuck({
        childDeletedAloneStays: false,
        childDeletedAloneThenParentLimbo: false,
      });
      await loose.undelete([ACCOUNT]);
      expect(loose.all('Case')).toEqual([]);
      expect(await loose.undelete([CASE])).toEqual([{ id: CASE, success: true, errors: [] }]);
      // A live case still refuses the account's delete.
      const { org: held } = orgAt({}, restricting);
      held.add('Account', { Id: ACCOUNT, Name: 'Acme' }, WHEN);
      held.add('Case', { Id: CASE, AccountId: ACCOUNT }, WHEN);
      expect(await held.destroy('Account', [ACCOUNT])).toEqual([
        {
          success: false,
          errors: [{ statusCode: 'DELETE_FAILED', message: expect.stringContaining(CASE) }],
        },
      ]);
    });

    it('brings back on its own a child deleted on its own, then its parent, when told the org does', async () => {
      const { org, wait } = seeded({ facts: { childDeletedAloneThenParentLimbo: false } });
      org.trash('Contact', CONTACT);
      wait(3_000);
      org.trash('Account', ACCOUNT);

      expect(await org.undelete([CONTACT])).toEqual([{ id: CONTACT, success: true, errors: [] }]);
      expect(org.all('Contact').map((row) => row.Id)).toEqual([CONTACT]);
    });

    it('puts back a lookup the delete cleared and restamps the child as the undeleting user, or leaves it cleared when told', async () => {
      for (const restores of [true, false]) {
        const { org, wait } = seeded({ facts: { undeleteRestoresLookups: restores } });
        org.add('Contact', { Id: BOSS }, WHEN);
        org.add('Contact', { Id: REPORT, ReportsToId: BOSS }, WHEN);
        org.trash('Contact', BOSS, OTHER_USER);
        wait(4_000);

        org.untrash(BOSS);

        expect(await recordOf(org, 'Contact', REPORT)).toMatchObject(
          restores
            ? {
                ReportsToId: BOSS,
                SystemModstamp: '2026-10-22T20:17:24.000Z',
                LastModifiedById: MEMORY_ORG_USER,
              }
            : {
                ReportsToId: null,
                SystemModstamp: '2026-10-22T20:17:20.000Z',
                LastModifiedById: OTHER_USER,
              },
        );
      }
    });

    it('brings back a record Salesforce does not undelete on its own only with its parent', async () => {
      const { org } = seeded();
      org.comesBackOnlyWithParent.add('OpportunityLineItem');
      org.add('Opportunity', { Id: OPPORTUNITY, AccountId: ACCOUNT }, WHEN);
      org.add('OpportunityLineItem', { Id: PRODUCT_LINE, OpportunityId: OPPORTUNITY }, WHEN);
      org.add('OpportunityLineItem', { Id: fakeId('00k', 2), OpportunityId: OPPORTUNITY }, WHEN);
      org.trash('OpportunityLineItem', fakeId('00k', 2));
      org.trash('Opportunity', OPPORTUNITY);

      const alone = await org.undelete([fakeId('00k', 2)]);
      await org.undelete([OPPORTUNITY]);

      expect((await org.describe('OpportunityLineItem')) as object).toMatchObject({
        undeletable: false,
      });
      expect(alone).toEqual([
        {
          id: fakeId('00k', 2),
          success: false,
          errors: [
            {
              statusCode: 'UNDELETE_FAILED',
              message:
                'OpportunityLineItem records come back from the recycle bin with their parent only',
            },
          ],
        },
      ]);
      expect(org.all('OpportunityLineItem').map((row) => row.Id)).toEqual([PRODUCT_LINE]);
    });

    it('empties from the bin with a record what its delete took along', async () => {
      const { org } = seeded();
      org.trash('Account', ACCOUNT);
      expect(org.inBin('Contact').length).toBeGreaterThan(0);

      org.purge(ACCOUNT);

      expect(org.inBin('Account')).toEqual([]);
      expect(org.inBin('Contact')).toEqual([]);
      expect(org.objectNames()).toContain('Contact');
    });

    it('reads a record emptied from the bin, and what went with it, still deleted through queryAll, and answers its undelete that it is not in the bin (P11, live)', async () => {
      const { org } = seeded();
      org.trash('Account', ACCOUNT);

      org.empty(ACCOUNT);

      expect(org.facts.emptiedStillListed).toBe(true);
      expect(await recordOf(org, 'Account', ACCOUNT)).toMatchObject({ IsDeleted: true });
      expect(await recordOf(org, 'Contact', CONTACT)).toMatchObject({ IsDeleted: true });
      expect(
        (await org.queryDeleted(`SELECT Id FROM Contact WHERE IsDeleted = true`)).records,
      ).toHaveLength(2);
      expect(org.inBin('Account')).toEqual([]);
      expect(org.inBin('Contact')).toEqual([]);
      expect(await org.undelete([ACCOUNT, CONTACT])).toEqual(
        [ACCOUNT, CONTACT].map((id) => ({
          id,
          success: false,
          errors: [{ statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' }],
        })),
      );
      expect(org.all('Contact')).toEqual([]);
    });

    it('shows a record emptied from the bin nowhere once the fact is off, as a purge does', async () => {
      const { org } = seeded({ facts: { emptiedStillListed: false } });
      org.trash('Account', ACCOUNT);

      org.empty(ACCOUNT);

      expect(await recordOf(org, 'Account', ACCOUNT)).toBeUndefined();
      expect(await recordOf(org, 'Contact', CONTACT)).toBeUndefined();
    });

    it('answers a record no longer in the bin as not there', async () => {
      const { org } = seeded();
      org.trash('Contact', CONTACT);
      org.purge(CONTACT);

      expect(await org.undelete([CONTACT, SECOND_CONTACT])).toEqual([
        {
          id: CONTACT,
          success: false,
          errors: [{ statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' }],
        },
        {
          id: SECOND_CONTACT,
          success: false,
          errors: [{ statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' }],
        },
      ]);
    });
  });

  describe('person accounts', () => {
    const PERSON = fakeId('001', 9);
    const PERSON_CONTACT = fakeId('003', 9);

    it('refuses an account whose own contact holds a relation to another account, in the org’s words, and takes it once that relation went, on its own or with the other account (a rewind of three accounts, live)', async () => {
      const RELATION = 'AccountContactRelation';
      const { org } = orgAt(
        {},
        {
          Account: [
            { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
            { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
          ],
          Contact: [{ childSObject: RELATION, field: 'ContactId', cascadeDelete: true }],
        },
      );
      const [first, second, third] = [1, 2, 3].map((n) => fakeId('001', n));
      const [own, other] = [1, 2].map((n) => fakeId('07k', n));
      const add = (): void => {
        org.add('Account', { Id: first }, WHEN);
        org.add('Contact', { Id: CONTACT, LastName: 'One', AccountId: first }, WHEN);
        org.add(RELATION, { Id: own, AccountId: first, ContactId: CONTACT }, WHEN);
        org.add(RELATION, { Id: other, AccountId: second, ContactId: CONTACT }, WHEN);
      };
      org.add('Account', { Id: second }, WHEN);
      org.add('Account', { Id: third }, WHEN);
      add();
      const destroyed = async (object: string, ids: string[]): Promise<MemorySaved[]> =>
        (await org.destroy(object, ids)) as MemorySaved[];

      const answers = await destroyed('Account', [first, second, third]);

      // One after the other: the second goes, and the relation with it.
      expect(answers.map(({ success }) => success)).toEqual([false, true, true]);
      expect(answers[0].errors).toEqual([
        {
          statusCode: 'DELETE_FAILED',
          message:
            "You can't delete this account because one or more of its direct contacts are " +
            'related to other accounts. Remove the indirect relationships, then try deleting ' +
            'the account again. Only contacts you have access to are listed.: One\n',
        },
      ]);
      expect((await destroyed('Account', [first]))[0].success).toBe(true);

      add();
      expect((await destroyed(RELATION, [other]))[0].success).toBe(true);
      expect((await destroyed('Account', [first]))[0].success).toBe(true);
    });

    it('dates a person account’s contact with its account as someone changes that account', async () => {
      const { org } = orgAt({}, {});
      org.addPersonAccount({ Id: PERSON, LastName: 'Doe' }, PERSON_CONTACT, WHEN);

      org.edit('Account', PERSON, { Description: 'Theirs' }, OTHER_USER);

      const dated = { LastModifiedDate: '2026-10-22T20:17:20.000Z', LastModifiedById: OTHER_USER };
      expect(org.all('Account')).toEqual([expect.objectContaining(dated)]);
      expect(org.all('Contact')).toEqual([expect.objectContaining(dated)]);
    });

    it('deletes and brings back a person account’s contact with its account, never on its own', async () => {
      // No relationship listed: the contact goes with its account as a person account's, not by a cascade.
      const { org } = orgAt({}, {});
      org.addPersonAccount({ Id: PERSON, LastName: 'Doe' }, PERSON_CONTACT, WHEN);

      const alone = await org.destroy('Contact', [PERSON_CONTACT]);
      await org.destroy('Account', [PERSON]);
      const contactAlone = await org.undelete([PERSON_CONTACT]);
      await org.undelete([PERSON]);

      const refusal = {
        statusCode: 'INVALID_PERSON_ACCOUNT_OPERATION',
        message: 'cannot reference person contact',
      };
      expect(alone).toEqual([{ success: false, errors: [refusal] }]);
      expect(contactAlone).toEqual([
        {
          id: PERSON_CONTACT,
          success: false,
          errors: [{ ...refusal, statusCode: 'UNDELETE_FAILED' }],
        },
      ]);
      expect(org.all('Account')).toEqual([
        expect.objectContaining({
          Id: PERSON,
          IsPersonAccount: true,
          PersonContactId: PERSON_CONTACT,
        }),
      ]);
      expect(org.all('Contact')).toEqual([
        expect.objectContaining({ Id: PERSON_CONTACT, AccountId: PERSON, IsPersonAccount: true }),
      ]);
    });
  });

  describe('told what the org dates anew above a record', () => {
    it('dates the records above one deleted or brought back, and those above them, by who did it', async () => {
      const { org, wait } = seeded();
      org.datesAbove.set('OpportunityLineItem', ['OpportunityId']);
      org.datesAbove.set('Opportunity', ['AccountId']);
      org.add('Opportunity', { Id: OPPORTUNITY, AccountId: ACCOUNT }, WHEN);
      org.add('OpportunityLineItem', { Id: PRODUCT_LINE, OpportunityId: OPPORTUNITY }, WHEN);

      org.trash('OpportunityLineItem', PRODUCT_LINE, OTHER_USER);
      const deleted = { SystemModstamp: '2026-10-22T20:17:20.000Z', LastModifiedById: OTHER_USER };
      expect(org.all('Opportunity')).toEqual([expect.objectContaining(deleted)]);
      expect(org.all('Account')).toEqual([expect.objectContaining(deleted)]);

      wait(4_000);
      await org.undelete([PRODUCT_LINE]);
      const back = {
        SystemModstamp: '2026-10-22T20:17:24.000Z',
        LastModifiedById: MEMORY_ORG_USER,
      };
      expect(org.all('Opportunity')).toEqual([expect.objectContaining(back)]);
      expect(org.all('Account')).toEqual([expect.objectContaining(back)]);
    });

    it('dates none unless told', async () => {
      const { org } = seeded();
      org.add('Opportunity', { Id: OPPORTUNITY, AccountId: ACCOUNT }, WHEN);
      org.add('OpportunityLineItem', { Id: PRODUCT_LINE, OpportunityId: OPPORTUNITY }, WHEN);
      await org.destroy('OpportunityLineItem', [PRODUCT_LINE]);
      expect(org.all('Opportunity')).toEqual([expect.objectContaining({ SystemModstamp: WHEN })]);
    });
  });

  describe('changes made in the org', () => {
    it('stamps an edit to its second as who made it, and moves both dates on a touch', async () => {
      const { org } = seeded();

      org.edit('Contact', CONTACT, { LastName: 'Changed' }, OTHER_USER);
      org.touch('Contact', SECOND_CONTACT, '2026-10-22T09:00:00.000Z');

      expect(org.all('Contact')).toEqual([
        expect.objectContaining({
          LastName: 'Changed',
          SystemModstamp: '2026-10-22T20:17:20.000Z',
          LastModifiedById: OTHER_USER,
        }),
        expect.objectContaining({
          SystemModstamp: '2026-10-22T09:00:00.000Z',
          LastModifiedDate: '2026-10-22T09:00:00.000Z',
        }),
      ]);
      expect(() => org.edit('Contact', BOSS, {})).toThrow();
    });
  });

  describe('facts', () => {
    it('holds by default to what the live probes saw', () => {
      expect(new MemoryRemovalOrg().facts).toEqual(MEMORY_ORG_FACTS);
      expect(MEMORY_ORG_FACTS).toEqual({
        deleteStamps: true,
        childDeletedAloneStays: true,
        undeleterIsLastModifier: true,
        clearedLookupRestamps: true,
        undeleteRestoresLookups: true,
        hardDeleteInQueryAll: true,
        parentsDeletedFirst: true,
        cascadeChildComesBackAlone: false,
        childDeletedAloneThenParentLimbo: true,
        emptiedStillListed: true,
        itemOfDeletedSetLost: true,
        relationOfBothDeletedLost: true,
      });
    });

    it('never brings back an item of a deleted duplicate record set, in any order, and brings it back with its record while the set stays', async () => {
      // The probe (G-Z03): the set deleted before the contacts or after them,
      // brought back first or last, came back empty each time.
      const SET = fakeId('0GK', 1);
      const ITEM = fakeId('0GL', 1);
      const children: Record<string, MemoryChild[]> = {
        Contact: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
        DuplicateRecordSet: [
          {
            childSObject: 'DuplicateRecordItem',
            field: 'DuplicateRecordSetId',
            cascadeDelete: true,
          },
        ],
      };
      const run = async (
        lost: boolean,
        deleted: readonly string[],
        broughtBack: readonly string[],
      ): Promise<{ item: boolean; answers: unknown }> => {
        const { org } = orgAt({ facts: { itemOfDeletedSetLost: lost } }, children);
        org.add('Contact', { Id: CONTACT }, WHEN);
        org.add('DuplicateRecordSet', { Id: SET }, WHEN);
        org.add(
          'DuplicateRecordItem',
          { Id: ITEM, RecordId: CONTACT, DuplicateRecordSetId: SET },
          WHEN,
        );
        for (const id of deleted) {
          await org.destroy(id === SET ? 'DuplicateRecordSet' : 'Contact', [id]);
        }
        for (const id of broughtBack) await org.undelete([id]);
        const answers = await org.undelete([ITEM]);
        return { item: org.all('DuplicateRecordItem').some((row) => row.Id === ITEM), answers };
      };

      for (const deleted of [
        [SET, CONTACT],
        [CONTACT, SET],
      ]) {
        for (const broughtBack of [
          [SET, CONTACT],
          [CONTACT, SET],
        ]) {
          const { item, answers } = await run(true, deleted, broughtBack);
          expect(item).toBe(false);
          expect(answers).toEqual([
            expect.objectContaining({
              success: false,
              errors: [expect.objectContaining({ message: 'Entity is not in the recycle bin' })],
            }),
          ]);
          expect((await run(false, deleted, broughtBack)).item).toBe(true);
        }
      }
      // The set alive, the item goes with its contact and comes back with it.
      expect((await run(true, [CONTACT], [CONTACT])).item).toBe(true);
    });

    it('never brings back the relation of a contact to another account once both were deleted, in any order, and brings it back when one of them was', async () => {
      // The probe: five relations, the account undeleted first, the contact
      // first, or both in one call.
      const RELATION = 'AccountContactRelation';
      const [own, other] = [1, 2].map((n) => fakeId('001', n));
      const [direct, indirect] = [1, 2].map((n) => fakeId('07k', n));
      const run = async (
        lost: boolean,
        deleted: ReadonlyArray<[string, string]>,
        broughtBack: readonly string[][],
      ): Promise<string[]> => {
        const { org } = orgAt(
          { facts: { relationOfBothDeletedLost: lost } },
          {
            Account: [{ childSObject: RELATION, field: 'AccountId', cascadeDelete: true }],
            Contact: [{ childSObject: RELATION, field: 'ContactId', cascadeDelete: true }],
          },
        );
        for (const id of [own, other]) org.add('Account', { Id: id }, WHEN);
        org.add('Contact', { Id: CONTACT, AccountId: own }, WHEN);
        org.add(RELATION, { Id: direct, AccountId: own, ContactId: CONTACT }, WHEN);
        org.add(RELATION, { Id: indirect, AccountId: other, ContactId: CONTACT }, WHEN);
        for (const [object, id] of deleted) await org.destroy(object, [id]);
        for (const ids of broughtBack) await org.undelete(ids);
        return org.all(RELATION).map((row) => row.Id);
      };

      const contact: [string, string] = ['Contact', CONTACT];
      const account: [string, string] = ['Account', other];
      for (const deleted of [
        [contact, account],
        [account, contact],
      ]) {
        for (const broughtBack of [
          [[CONTACT], [other]],
          [[other], [CONTACT]],
          [[CONTACT, other]],
        ]) {
          expect(await run(true, deleted, broughtBack)).toEqual([direct]);
          expect(await run(false, deleted, broughtBack)).toContain(indirect);
        }
      }
      // One of the two deleted alone: it comes back with it.
      expect((await run(true, [contact], [[CONTACT]])).sort()).toEqual([direct, indirect]);
      expect((await run(true, [account], [[other]])).sort()).toEqual([direct, indirect]);
    });

    it('gives every combination of the facts named, each once', () => {
      const combinations = factCombinations(['deleteStamps', 'hardDeleteInQueryAll']);

      // The probes' own answers first: queryAll reads a hard-deleted record.
      expect(combinations).toEqual([
        { ...MEMORY_ORG_FACTS, deleteStamps: true, hardDeleteInQueryAll: true },
        { ...MEMORY_ORG_FACTS, deleteStamps: true, hardDeleteInQueryAll: false },
        { ...MEMORY_ORG_FACTS, deleteStamps: false, hardDeleteInQueryAll: true },
        { ...MEMORY_ORG_FACTS, deleteStamps: false, hardDeleteInQueryAll: false },
      ]);
      expect(factCombinations()).toHaveLength(2 ** Object.keys(MEMORY_ORG_FACTS).length);
    });

    it('brings every record of a deleted family back with its id under every combination', async () => {
      for (const facts of factCombinations()) {
        const { org, wait } = seeded({ facts });
        org.add('Contact', { Id: REPORT, ReportsToId: CONTACT }, WHEN);
        wait(2_000);
        await org.destroy('Account', [ACCOUNT, SECOND_ACCOUNT]);
        wait(2_000);

        const answer = await org.undelete([ACCOUNT]);

        expect(answer, JSON.stringify(facts)).toEqual([{ id: ACCOUNT, success: true, errors: [] }]);
        expect(
          org
            .all('Contact')
            .map((row) => row.Id)
            .sort(),
        ).toEqual([CONTACT, SECOND_CONTACT, REPORT].sort());
        expect(org.inBin('Contact')).toEqual([]);
        expect((await recordOf(org, 'Contact', REPORT)).ReportsToId).toBe(
          facts.undeleteRestoresLookups ? CONTACT : null,
        );
      }
    });
  });
});
