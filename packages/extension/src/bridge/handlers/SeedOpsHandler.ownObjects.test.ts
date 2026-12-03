/**
 * The org's own objects, read for the Seed wizard and for a fill of the org:
 * its custom objects, with the records each holds, read by a bounded query.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OWN_OBJECT_COUNT_BOUND, type BaseMessage } from '@sandforge/shared';

import { SeedOpsHandler } from './SeedOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** A custom object of the org's, as its global describe lists it. */
const custom = (name: string) => ({
  name,
  label: name.replace(/__c$/, ''),
  custom: true,
  createable: true,
  queryable: true,
  customSetting: false,
});

/** An org whose invoices hold no record and whose payments hold `payments`. */
function orgHolding(payments: number) {
  const queried: string[] = [];
  vi.mocked(getJsforceConnection).mockResolvedValue({
    version: '66.0',
    describeGlobal: vi.fn(async () => ({
      sobjects: [
        { name: 'Account', label: 'Account', custom: false, createable: true },
        custom('Invoice__c'),
        custom('Payment__c'),
      ],
    })),
    // An answer that is no composite's: the reads go one call each.
    request: vi.fn(async () => ({})),
    query: vi.fn(async (soql: string) => {
      queried.push(soql);
      if (soql.includes('Organization')) return { totalSize: 1, done: true, records: [{}] };
      const rows = soql.includes('Payment__c') ? payments : 0;
      return {
        totalSize: rows,
        done: true,
        records: Array.from({ length: rows }, (_, i) => ({ Id: `row${i}` })),
      };
    }),
    queryMore: vi.fn(),
  } as never);
  return queried;
}

describe('SeedOpsHandler — the org’s own objects', () => {
  let deps: HandlerDeps;
  let handler: SeedOpsHandler;

  const posted = () =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(
        ([m]) => m as BaseMessage & { correlationId?: string; payload: Record<string, unknown> },
      );

  beforeEach(() => {
    vi.clearAllMocks();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: {
        get: vi.fn(),
        set: vi.fn(),
        getKeysByPrefix: vi.fn(() => []),
      } as unknown as HandlerDeps['configStore'],
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      nextId: () => String(++n),
    };
    handler = new SeedOpsHandler(deps);
  });

  it('answers with the org’s custom objects and the records each holds, for the org asked', async () => {
    const queried = orgHolding(12);

    const handled = await handler.handle(
      inboundRequest({
        id: 'req-own',
        type: 'seed:own-objects',
        timestamp: Date.now(),
        payload: { orgId: 'org-dev' },
      }),
    );

    expect(handled).toBe(true);
    const [answer] = posted();
    expect(answer.type).toBe('seed:own-objects:response');
    expect(answer.correlationId).toBe('req-own');
    expect(answer.payload).toEqual({
      orgId: 'org-dev',
      objects: [
        { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
        { apiName: 'Payment__c', label: 'Payment', records: 12 },
      ],
    });
    // Read, never counted whole: no COUNT() of an object of the org's.
    expect(queried.filter((soql) => soql.includes('__c'))).toEqual([
      `SELECT Id FROM Invoice__c LIMIT ${OWN_OBJECT_COUNT_BOUND}`,
      `SELECT Id FROM Payment__c LIMIT ${OWN_OBJECT_COUNT_BOUND}`,
    ]);
  });

  it('answers on the Seed error channel when the org cannot be reached', async () => {
    vi.mocked(getJsforceConnection).mockRejectedValue(new Error('Session expired'));

    await handler.handle(
      inboundRequest({
        id: 'req-own-2',
        type: 'seed:own-objects',
        timestamp: Date.now(),
        payload: { orgId: 'org-dev' },
      }),
    );

    const [answer] = posted();
    expect(answer.type).toBe('seed:error');
    expect(answer.correlationId).toBe('req-own-2');
  });

  it('refuses a request that names no org, reading nothing', async () => {
    await handler.handle(
      inboundRequest({
        id: 'req-own-3',
        type: 'seed:own-objects',
        timestamp: Date.now(),
        payload: {},
      }),
    );

    expect(getJsforceConnection).not.toHaveBeenCalled();
    expect(posted()[0].type).toBe('seed:error');
  });
});
