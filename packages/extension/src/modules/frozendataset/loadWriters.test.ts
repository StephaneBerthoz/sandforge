import { describe, it, expect } from 'vitest';
import type { Connection } from 'jsforce';
import type { SeedLimitCost } from '@sandforge/shared';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { limitTriggerOrg, type LimitTriggerOrg } from '../../test/limitTriggerOrg.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import { createBulkDmlWriter } from './BulkDmlWriterAdapter.js';
import { callsOutIn } from '../sync/callsOut.js';
import { loadWriters, smallerCallsOf } from './loadWriters.js';

/** The writers of a load over `org`, and what they logged. */
function writersOver(org: LimitTriggerOrg, signal = new AbortController().signal) {
  const logged: string[] = [];
  const writers = loadWriters({
    connection: org.connection as unknown as Connection,
    orgId: 'org',
    threshold: 200,
    bulkManager: new BulkApiManager(5),
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    signal,
    log: (line) => logged.push(line),
  });
  return { writers, logged };
}

/** What a limit cost the calls of an object, in figures. */
const COST: SeedLimitCost = {
  limit: 'Too many SOQL queries',
  from: 200,
  size: 50,
  extraCalls: 9,
  refusedAlone: 0,
  notTried: 0,
  allowed: 500,
};

/** `count` accounts, each named by its place. */
function accounts(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({ Name: `Acme ${i}` }));
}

/** `count` contacts, each named by its place: the org builds their `Name` itself. */
function contacts(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({ LastName: `Acme ${i}` }));
}

describe('loadWriters, the calls noted while they are out', () => {
  const ORG = '00D000000000001AAA';
  const ID = '003000000000001AAA';

  /** An org whose calls are answered once what is noted as they run is seen, or whose answer is lost. */
  function watched(lost = false) {
    const seen: string[][] = [];
    const answer = async (rows: readonly unknown[]): Promise<unknown[]> => {
      seen.push(
        callsOutIn(ORG).map(({ by, doing, objectApiName, rows: sent }) =>
          [by, doing, sent, objectApiName].join(' '),
        ),
      );
      if (lost) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return rows.map(() => ({ id: ID, success: true, errors: [] }));
    };
    const connection = {
      sobject: () => ({ create: answer, update: answer, destroy: answer }),
      query: async () => ({ totalSize: 0, done: true, records: [] }),
    };
    const writers = loadWriters({
      connection: connection as unknown as Connection,
      orgId: ORG,
      threshold: 2_000,
      bulkManager: new BulkApiManager(1),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      signal: new AbortController().signal,
      log: () => undefined,
    });
    return { seen, writers, load: createBulkDmlWriter(writers.writer, undefined, writers.unkept) };
  }

  it('are the updates and the deletes of both writers, and an insert no journal keeps', async () => {
    const { seen, writers, load } = watched();
    const row = { Id: ID, Status: 'Draft' };

    await load.update(ORG, 'Order', [row]);
    await load.delete(ORG, 'Contact', [ID]);
    await createBulkDmlWriter(writers.restoring).update(ORG, 'Contract', [row]);
    await load.insert(ORG, 'Task', [{ Subject: 'Example' }]);
    // Kept by the load's journal, which notes it.
    await load.insert(ORG, 'Account', [{ Name: 'Example' }], () => undefined);

    expect(seen).toEqual([
      ['load update 1 Order'],
      ['load delete 1 Contact'],
      ['load update 1 Contract'],
      ['load insert 1 Task'],
      [],
    ]);
    expect(callsOutIn(ORG)).toEqual([]);
  });

  it('stay noted when no answer came of them', async () => {
    const { load } = watched(true);
    await load.update(ORG, 'Order', [{ Id: ID, Status: 'Draft' }]);
    expect(callsOutIn(ORG)).toEqual([
      expect.objectContaining({ by: 'load', doing: 'update', objectApiName: 'Order' }),
    ]);
  });
});

describe('loadWriters, the records of the loads before it that a reload deletes', () => {
  it('stay when a colleague changes them between two of its calls, and the others go', async () => {
    const org = new MemoryRemovalOrg({});
    const before = new Date(Date.now() - 60_000).toISOString();
    const ids = [1, 2, 3, 4, 5].map((n) => fakeId('003', n));
    for (const Id of ids) org.add('Contact', { Id, LastName: 'Example' }, before);
    const calls: string[][] = [];
    const connection = {
      query: async (soql: string) => org.query(soql),
      soap: {
        getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
        getUserInfo: async () => ({ userId: MEMORY_ORG_USER }),
      },
      sobject: () => ({
        destroy: async (call: string[]) => {
          calls.push(call);
          if (calls.length === 1) {
            org.edit('Contact', ids[3], { LastName: 'Kept' }, fakeId('005', 2));
            // What the purge's own deletes date anew, as its user, still goes.
            org.edit('Contact', ids[4], { LastName: 'Rolled up' }, MEMORY_ORG_USER);
          }
          return org.destroy('Contact', call);
        },
      }),
    };
    const { writer } = loadWriters({
      connection: connection as unknown as Connection,
      orgId: 'org',
      threshold: 2_000,
      bulkManager: new BulkApiManager(1),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      signal: new AbortController().signal,
      log: () => undefined,
    });

    const outcomes = await createBulkDmlWriter(writer, 2).delete('org', 'Contact', ids);

    expect(calls).toEqual([[ids[0], ids[1]], [ids[2]], [ids[4]]]);
    expect(org.all('Contact').map(({ Id }) => Id)).toEqual([ids[3]]);
    expect(outcomes.map(({ success }) => success)).toEqual([true, true, true, false, true]);
    expect(outcomes[3].errors).toEqual([expect.stringMatching(/^CHANGED_SINCE_SENT: /)]);
  });

  it('stay when a colleague changed them before the delete of what they hold dated them anew as its user', async () => {
    const org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.datesAbove.set('Contact', ['AccountId']);
    const before = new Date(Date.now() - 60_000).toISOString();
    const [changed, datedAnew] = [1, 2].map((n) => fakeId('001', n));
    const ids = [1, 2].map((n) => fakeId('003', n));
    for (const Id of [changed, datedAnew]) org.add('Account', { Id, Name: 'Example' }, before);
    ids.forEach((Id, at) => {
      org.add(
        'Contact',
        {
          Id,
          LastName: 'Example',
          AccountId: [changed, datedAnew][at],
          LastModifiedById: MEMORY_ORG_USER,
        },
        before,
      );
    });
    const { writer, look } = loadWriters({
      connection: {
        query: async (soql: string) => org.query(soql),
        describe: async (name: string) => org.describe(name),
        soap: {
          getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
          getUserInfo: async () => ({ userId: MEMORY_ORG_USER }),
        },
        sobject: (name: string) => ({ destroy: async (call: string[]) => org.destroy(name, call) }),
      } as unknown as Connection,
      orgId: 'org',
      threshold: 2_000,
      bulkManager: new BulkApiManager(1),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      signal: new AbortController().signal,
      log: () => undefined,
    });
    const toGo = new Map([
      ['Contact', 2],
      ['Account', 2],
    ]);
    look.ahead.deletes(() => toGo);
    const load = createBulkDmlWriter(writer);
    org.edit('Account', changed, { Name: 'Kept' }, fakeId('005', 2));

    await load.delete('org', 'Contact', ids);
    toGo.delete('Contact');
    const outcomes = await load.delete('org', 'Account', [changed, datedAnew]);

    expect(org.all('Contact')).toEqual([]);
    expect(org.all('Account')).toMatchObject([{ Id: changed, LastModifiedById: MEMORY_ORG_USER }]);
    expect(outcomes.map(({ success }) => success)).toEqual([false, true]);
    expect(outcomes[0].errors).toEqual([expect.stringMatching(/^CHANGED_SINCE_SENT: /)]);
  });
});

describe('loadWriters', () => {
  it('writes every record of a load whose target’s trigger passes a limit on a call of 200, a Bulk API job’s included, and says what it cost', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const { writers } = writersOver(org);
    const load = createBulkDmlWriter(writers.writer);

    const rest = await load.insert('org', 'Account', accounts(150));
    const job = await load.insert('org', 'Contact', contacts(600));

    expect(rest.every((outcome) => outcome.success)).toBe(true);
    expect(job.every((outcome) => outcome.success)).toBe(true);
    expect(org.written).toHaveLength(750);
    expect(new Set(org.written.map(({ id }) => id)).size).toBe(750);
    expect(writers.smallerCallsPart()).toEqual({
      smallerCalls: [
        {
          objectApiName: 'Account',
          write: 'insert',
          notes: [
            expect.stringMatching(
              /^Ledger_Trigger hit Too many SOQL queries on a call of 150: sent \d+ at a time, \d+ calls more\.$/,
            ),
          ],
          cost: expect.objectContaining({ from: 150, notTried: 0 }),
        },
        {
          objectApiName: 'Contact',
          write: 'insert',
          notes: [
            expect.stringMatching(
              /^Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, \d+ calls more\.$/,
            ),
          ],
          cost: expect.objectContaining({ from: 200, size: 50, notTried: 0 }),
        },
      ],
    });
  });

  it('holds both writers to one allowance, bounded by the load’s gate: the statuses given back pay out of what the load left', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const { writers } = writersOver(org);

    // 106 left for a load priced at 100: three smaller calls for the two.
    writers.limitBy({ estimate: 100, remaining: 106 });
    await createBulkDmlWriter(writers.writer).insert('org', 'Account', accounts(150));
    const given = await createBulkDmlWriter(writers.restoring).update(
      'org',
      'Order',
      Array.from({ length: 60 }, (_, i) => ({ Id: `801${i}`, Status: 'Activated' })),
    );

    // The record on its own, the two halves of 75 refused, nothing left to
    // send them smaller, nor the statuses.
    expect(org.rest).toEqual([150, 1, 75, 74, 60]);
    expect(given.some((outcome) => outcome.success)).toBe(false);
    const said = writers.smallerCallsPart().smallerCalls ?? [];
    expect(said.map(({ objectApiName, write }) => `${write} ${objectApiName}`)).toEqual([
      'insert Account',
      'update Order',
    ]);
    expect(said[1]?.notes).toContain(
      '60 not sent in smaller calls: the run had spent the 3 smaller calls it allows itself.',
    );
  });

  it('gives the statuses back past the load’s cancel, which stops the load’s own writer', async () => {
    const org = limitTriggerOrg({ above: 50 });
    const stop = new AbortController();
    const { writers } = writersOver(org, stop.signal);
    stop.abort();

    const inserted = await createBulkDmlWriter(writers.writer).insert(
      'org',
      'Account',
      accounts(10),
    );
    const given = await createBulkDmlWriter(writers.restoring).update('org', 'Order', [
      { Id: '8011', Status: 'Activated' },
    ]);

    expect(inserted).toEqual([]);
    expect(given.map((outcome) => outcome.success)).toEqual([true]);
    expect(org.rest).toEqual([1]);
  });

  it('says nothing when no limit refused a call', async () => {
    const org = limitTriggerOrg({ above: 1_000 });
    const { writers } = writersOver(org);

    await createBulkDmlWriter(writers.writer).insert('org', 'Account', accounts(150));

    expect(writers.smallerCallsPart()).toEqual({});
    expect(
      smallerCallsOf({
        limitReports: () => [{ objectApiName: 'Account', op: 'upsert', notes: ['said'] }],
        limitCost: (_object, op) => (op === 'upsert' ? COST : undefined),
      }),
    ).toEqual([{ objectApiName: 'Account', write: 'insert', notes: ['said'], cost: COST }]);
  });
});
