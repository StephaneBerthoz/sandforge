import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CompareDataComparison } from '@sandforge/shared';
import { CompareHandler } from './CompareHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/** The deps the handler reads: a log, the webview, the next id. */
function createDeps(): HandlerDeps {
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    orgManager: {} as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    nextId: () => String(++id),
  } as unknown as HandlerDeps;
}

/** A connection to an org holding `figures` records, answering COUNT() with the same. */
function orgHolding(figures: Record<string, number>): unknown {
  return {
    version: '62.0',
    limitInfo: undefined,
    describeGlobal: vi.fn().mockResolvedValue({
      sobjects: ['Account', 'Invoice__c'].map((name) => ({
        name,
        queryable: true,
        createable: true,
        updateable: true,
        deletable: true,
        layoutable: true,
      })),
    }),
    request: vi.fn().mockResolvedValue({
      sObjects: Object.entries(figures).map(([name, count]) => ({ name, count })),
    }),
    describe: vi.fn().mockResolvedValue({ fields: [{ name: 'Id' }, { name: 'Name' }] }),
    query: vi.fn((soql: string) => {
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      return Promise.resolve({ totalSize: figures[object] ?? 0, done: true, records: [] });
    }),
    queryMore: vi.fn(),
  };
}

/** What the handler posted, the one message it is asked for. */
function posted(deps: HandlerDeps): BaseMessage & { correlationId?: string; payload: unknown } {
  const post = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
  expect(post).toHaveBeenCalledTimes(1);
  return post.mock.calls[0][0] as BaseMessage & { correlationId?: string; payload: unknown };
}

describe('CompareHandler compare:data', () => {
  let deps: HandlerDeps;
  let handler: CompareHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
    handler = new CompareHandler(deps);
  });

  it('answers with the records of both orgs, an object the target lacks first', async () => {
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve(
        (orgId === 'src'
          ? orgHolding({ Account: 12, Invoice__c: 40 })
          : orgHolding({ Account: 3 })) as never,
      ),
    );
    const handled = await handler.handle(
      inboundRequest({
        id: 'req-cmp-data',
        type: 'compare:data',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'src', targetOrgId: 'tgt' },
      }),
    );
    expect(handled).toBe(true);
    const response = posted(deps);
    expect(response.type).toBe('compare:data:response');
    expect(response.correlationId).toBe('req-cmp-data');
    const { data } = response.payload as { data: CompareDataComparison };
    expect(data.objects).toEqual([
      { objectApiName: 'Invoice__c', source: 40, target: 0, counted: true },
      { objectApiName: 'Account', source: 12, target: 3, counted: false },
    ]);
  });

  it('says what the org refused rather than an empty comparison', async () => {
    mockGetConn.mockResolvedValue({
      ...(orgHolding({}) as object),
      request: vi.fn().mockRejectedValue(new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests')),
    } as never);
    await handler.handle(
      inboundRequest({
        id: 'req-cmp-data-err',
        type: 'compare:data',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'src', targetOrgId: 'tgt' },
      }),
    );
    const response = posted(deps);
    expect(response.type).toBe('compare:error');
    expect(JSON.stringify(response.payload)).toContain('REQUEST_LIMIT_EXCEEDED');
  });

  it('refuses a request that names one org only, before connecting to either', async () => {
    await handler.handle(
      inboundRequest({
        id: 'req-cmp-data-bad',
        type: 'compare:data',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'src' },
      }),
    );
    expect(mockGetConn).not.toHaveBeenCalled();
    expect(posted(deps).type).toBe('compare:error');
  });
});
