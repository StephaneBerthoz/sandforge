import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
  connectionAnnouncing: vi.fn(),
  sessionRefusedOn: vi.fn(),
}));

import {
  connectionAnnouncing,
  getJsforceConnection,
} from '../../core/connection/ConnectionHelper.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { CometdTransport } from '../../modules/realtime/cometdTransport.js';
import { FollowingPricesTarget, type Answer } from '../../test/followingPrices.js';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';
import type { HandlerDeps } from './HandlerTypes';
import { liveOrgAccess, RealtimeHandler } from './RealtimeHandler';

/*
 * A session of the prices, over the reads and the writer the extension gives
 * it, into an org that refuses a price that uses the standard price
 * (`UseStandardPrice`) any other amount than that one's.
 */

type Row = Record<string, unknown>;

const PARTNERS = '01s000000000999AAA';
/** The user the session writes as, whose currency is the dollar. */
const SESSION_USER = '005000000000001AAA';
const COMMIT = Date.parse('2026-09-23T10:00:00.000Z');

const field = (name: string, type: string, more: object = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  ...more,
});
const DESCRIBED = {
  name: 'PricebookEntry',
  createable: true,
  updateable: true,
  fields: [
    field('Id', 'id', { createable: false, updateable: false }),
    field('Ref__c', 'string', { externalId: true, idLookup: true, unique: true }),
    field('Pricebook2Id', 'reference', { updateable: false, referenceTo: ['Pricebook2'] }),
    field('Product2Id', 'reference', { updateable: false, referenceTo: ['Product2'] }),
    field('CurrencyIsoCode', 'picklist', { updateable: false }),
    field('UnitPrice', 'currency', { precision: 18, scale: 2 }),
    field('UseStandardPrice', 'boolean'),
    field('LastModifiedDate', 'datetime', { createable: false, updateable: false }),
  ],
};

const answered = (said: Answer, created: boolean) =>
  'id' in said
    ? { id: said.id, success: true, created, errors: [] }
    : { success: false, errors: [{ statusCode: 'REFUSED', message: said.refused, fields: [] }] };

/** A session started between an org and `target`, on which the test sends changes. */
async function session(target: FollowingPricesTarget) {
  /** The amounts of each call, by the key of each price. */
  const calls: Array<Record<string, unknown>> = [];
  const upsert = vi.fn(async (rows: Row[], key: string) => {
    calls.push(Object.fromEntries(rows.map((row) => [String(row[key]), row.UnitPrice])));
    return rows.map((row) => {
      const held = target.held.PricebookEntry.find((price) => price[key] === row[key]);
      if (!held) return answered(target.create('PricebookEntry', row), true);
      return answered(target.update('PricebookEntry', { ...row, Id: held.Id }), false);
    });
  });
  const answer = (soql: string): Row[] => {
    if (/ FROM User WHERE /.test(soql)) {
      return soql.includes(SESSION_USER) ? [{ DefaultCurrencyIsoCode: 'USD' }] : [];
    }
    return target.query(soql);
  };
  vi.mocked(getJsforceConnection).mockResolvedValue({
    instanceUrl: 'https://target.example.invalid',
    request: async () => ({}),
    identity: async () => ({ user_id: SESSION_USER }),
    describe: async () => DESCRIBED,
    sobject: () => ({ describe: async () => DESCRIBED }),
    query: async (soql: string) => {
      const records = answer(soql);
      return { totalSize: records.length, done: true, records };
    },
  } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
  vi.mocked(connectionAnnouncing).mockResolvedValue({
    sobject: () => ({ upsert }),
  } as unknown as Awaited<ReturnType<typeof connectionAnnouncing>>);

  let n = 0;
  const broker = createMockBroker();
  const deps = {
    log: vi.fn(),
    broker,
    configStore: { get: () => undefined, set: vi.fn(), getByCategory: () => ({}) },
    orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
    orgRegistry: {},
    nextId: () => `ext-${++n}`,
    infraServices: { productionGuard: new ProductionGuard() },
  } as unknown as HandlerDeps;
  let publish: ((message: unknown) => void) | undefined;
  const transport: CometdTransport = {
    subscribe: async (_channel, _from, onMessage) => {
      publish = onMessage;
    },
    onDown: () => {},
    onNetwork: () => undefined,
    heardAt: () => undefined,
    disconnect: () => {},
  };
  const handler = new RealtimeHandler(deps, {
    ...liveOrgAccess(deps),
    openTransport: async () => transport,
    clocked: undefined,
  });
  await handler.handle(
    inboundRequest({
      id: 'req-1',
      type: 'realtime:start',
      timestamp: Date.now(),
      payload: {
        sourceOrgId: 'org-source',
        targetOrgId: 'org-target',
        watchedObjects: ['PricebookEntry'],
        apply: [
          {
            objectApiName: 'PricebookEntry',
            match: { kind: 'externalId', field: 'Ref__c' },
            applyDeletes: false,
          },
        ],
        conflictStrategy: 'source_wins',
        flushIntervalMs: 150,
        maxBatchSize: 100,
      },
    } as BaseMessage),
  );
  const said = (type: string): Row[] =>
    broker.postToWebview.mock.calls
      .map(([message]) => message as BaseMessage & { payload: Row })
      .filter((message) => message.type === type)
      .map(({ payload }) => payload);
  let replayId = 0;
  return {
    calls,
    /** The outcomes of these changes, each a creation or an update of a price known by its key. */
    async changed(changeType: 'CREATE' | 'UPDATE', ...prices: Row[]): Promise<unknown[]> {
      const before = said('realtime:events-batch').length;
      for (const values of prices) {
        publish?.({
          event: { replayId: ++replayId },
          payload: {
            ChangeEventHeader: {
              entityName: 'PricebookEntry',
              changeType,
              recordIds: [`01u0000000007${String(replayId).padStart(2, '0')}AAA`],
              commitTimestamp: COMMIT,
              changedFields: changeType === 'UPDATE' ? Object.keys(values) : [],
            },
            ...values,
          },
        });
      }
      await vi.advanceTimersByTimeAsync(150);
      return said('realtime:events-batch')
        .slice(before)
        .flatMap(({ events }) => (events as Row[]).map(({ outcome, error }) => error ?? outcome));
    },
    notes: () => said('realtime:status:response').at(-1)?.notes,
  };
}

describe('RealtimeHandler — a price that uses the standard price', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearDescribeCache();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('goes in after that one, at its amount, and at the one the org holds it at where it alone came, as the session’s notes say', async () => {
    const target = new FollowingPricesTarget();
    const made = target.create('Product2', { Name: 'MADE', Code__c: 'MADE' });
    const twice = target.held.Product2.find(({ Name }) => Name === 'TWICE')?.Id;
    const Product2Id = 'id' in made ? made.id : '';
    const { calls, changed, notes } = await session(target);

    const both = await changed(
      'CREATE',
      { Ref__c: 'USES', Pricebook2Id: PARTNERS, Product2Id, UnitPrice: 20, UseStandardPrice: true },
      {
        Ref__c: 'STANDARD',
        Pricebook2Id: target.standardBook,
        Product2Id,
        UnitPrice: 20,
        UseStandardPrice: false,
      },
    );

    expect(both).toEqual(['applied', 'applied']);
    expect(calls).toEqual([{ STANDARD: 20 }, { USES: 20 }]);
    expect(notes() ?? []).toEqual([]);

    // The org prices this one in two currencies, and the change names none.
    const alone = await changed('CREATE', {
      Ref__c: 'TWICE',
      Pricebook2Id: PARTNERS,
      Product2Id: twice,
      UnitPrice: 40,
      UseStandardPrice: true,
    });

    expect(alone).toEqual(['applied']);
    expect(calls.slice(2)).toEqual([{ TWICE: 48 }]);
    expect(target.followed()).toEqual({ MADE: 20, TWICE: 48 });
    expect(notes()).toEqual([expect.stringMatching(/^1 price .*standard price/)]);
  });
});
