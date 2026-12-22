import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertInstance, BaseMessage } from '@sandforge/shared';

const mockGetJsforceConnection = vi.hoisted(() => vi.fn());

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: mockGetJsforceConnection,
}));
vi.mock('../../core/common/soqlQueryHelper.js', () => ({
  queryAll: vi.fn(async () => []),
  queryAllBounded: vi.fn(async () => ({ records: [], truncated: false })),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { MonitorOpsHandler } from './MonitorOpsHandler.js';

describe('the alerts of an org, on the page and in the history', () => {
  let store: ConfigStore;
  let post: ReturnType<typeof vi.fn>;
  let handler: MonitorOpsHandler;
  /** Daily API requests the org has left, of 100. */
  let remaining: number;

  /** A handler over the store, as a window opened on it starts one. */
  function start(): MonitorOpsHandler {
    let n = 0;
    return new MonitorOpsHandler({
      log: vi.fn(),
      broker: { postToWebview: post },
      stateSync: {},
      orgManager: { getOrg: () => ({ alias: 'uat', orgType: 'Sandbox', metadata: {} }) },
      orgRegistry: {},
      configStore: store,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      nextId: () => String(++n),
    } as unknown as HandlerDeps);
  }

  const send = (type: string, payload?: Record<string, unknown>): Promise<boolean> =>
    handler.handle(
      inboundRequest({
        id: `req-${type}`,
        type,
        timestamp: 0,
        ...(payload ? { payload } : {}),
      } as BaseMessage),
    );

  /** What the page is answered when it asks for the alerts. */
  async function alerts(): Promise<{ alerts: AlertInstance[]; history: AlertInstance[] }> {
    await send('monitor:alerts');
    const answers = post.mock.calls
      .map((call) => call[0] as BaseMessage & { payload: never })
      .filter((message) => message.type === 'monitor:alerts:result');
    return answers[answers.length - 1].payload;
  }

  beforeEach(() => {
    remaining = 5;
    mockGetJsforceConnection.mockImplementation(async () => ({
      request: vi.fn(async (url: string) =>
        url === '/services/data' ? [] : { DailyApiRequests: { Max: 100, Remaining: remaining } },
      ),
      query: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
      limitInfo: {},
      version: '62.0',
    }));
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    post = vi.fn();
    handler = start();
  });

  it.each([
    ['monitor:alert:dismiss', 'dismissed'],
    ['monitor:alert:acknowledge', 'acknowledged'],
  ])('writes in the history what %s made of an alert', async (type, status) => {
    await send('monitor:refresh', { orgId: 'org' });
    const { alerts: open, history: raised } = await alerts();
    expect(raised.map((a) => a.status)).toEqual(['active']);

    await send(type, { alertId: open[0].id });

    expect((await alerts()).history).toEqual([
      expect.objectContaining({ id: open[0].id, status }),
    ]);
  });

  it('resolves an alert, on the page and in the history, once the org is back under the limit', async () => {
    await send('monitor:refresh', { orgId: 'org' });
    remaining = 90;
    // A second window: the first keeps what it read of the limits for 30 seconds.
    handler = start();
    await send('monitor:refresh', { orgId: 'org' });

    const after = await alerts();
    expect(after.alerts).toEqual([]);
    expect(after.history).toEqual([
      expect.objectContaining({ status: 'resolved', resolvedAt: expect.any(String) }),
    ]);
  });

  it('closes, once started, what an earlier version left active in the history for good', async () => {
    await send('monitor:refresh', { orgId: 'org' });
    const raised = (await alerts()).history[0];
    store.set('alert:state:history', [{ ...raised, id: 'old' }, raised], 'alerts');

    handler = start();

    expect((await alerts()).history.map((a) => [a.id, a.status])).toEqual([
      ['old', 'dismissed'],
      [raised.id, 'active'],
    ]);
  });
});
