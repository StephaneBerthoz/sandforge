import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CompareItem, CompareResult } from '@sandforge/shared';
import { CompareHandler } from './CompareHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { CompareOrchestrator } from '../../modules/compare/CompareOrchestrator.js';
import { inboundRequest } from '../../test/mockFactories.js';

/*
 * What "modified" rests on, through the real orchestrator, diff engine,
 * comparator and content reader; only the connection is a stand-in.
 *
 * Run against two sandboxes, Compare called all 22 Apex classes they shared
 * modified because their listings differed: each org gives a class its own
 * id, dates and users. Read, 7 differed, 7 were the same, and 8 came from a
 * managed package, whose body reads "(hidden)" in both.
 */

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const mockGetConn = vi.mocked(getJsforceConnection);

interface ApexClassHeld {
  fullName: string;
  namespace?: string;
  body: string;
}

/**
 * An org holding Apex classes: listMetadata answers with this org's own ids
 * and dates, the query with the bodies.
 */
function orgWith(orgKey: string, classes: ApexClassHeld[]) {
  const list = vi.fn(() =>
    Promise.resolve(
      classes.map((c, index) => ({
        fullName: c.fullName,
        type: 'ApexClass',
        id: `01p${orgKey}${index}`,
        lastModifiedDate: `2026-0${orgKey === 'S' ? 1 : 3}-0${index + 1}T10:00:00.000Z`,
        lastModifiedByName: `User ${orgKey}`,
      })),
    ),
  );
  const query = vi.fn((soql: string) => {
    const asked = [...soql.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    return Promise.resolve({
      records: classes
        .map((c) => ({
          NamespacePrefix: c.namespace ?? null,
          Name: c.namespace ? c.fullName.slice(c.namespace.length + 2) : c.fullName,
          Body: c.body,
        }))
        .filter((row) => asked.includes(row.Name)),
      done: true,
      totalSize: classes.length,
    });
  });
  return { metadata: { list, read: vi.fn() }, query, limitInfo: undefined };
}

function createDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {
      getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox' }),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as HandlerDeps['orgRegistry'],
    configStore: {} as HandlerDeps['configStore'],
    secretVault: {} as HandlerDeps['secretVault'],
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: {} as HandlerDeps['sfdxBridge'],
    services: {
      compareOrchestrator: (d: ConstructorParameters<typeof CompareOrchestrator>[0]) =>
        new CompareOrchestrator(d),
    } as unknown as HandlerDeps['services'],
    nextId: () => String(++idCounter),
  };
}

describe('compare:execute content', () => {
  let deps: HandlerDeps;
  let handler: CompareHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = createDeps();
    handler = new CompareHandler(deps);
  });

  /** What the handler posted first in answer to a comparison of `types`. */
  async function answerTo(
    types: string[],
    extra: Record<string, unknown> = {},
  ): Promise<BaseMessage & { payload: Record<string, unknown> }> {
    await handler.handle(
      inboundRequest({
        id: 'req-cmp-content',
        type: 'compare:execute',
        timestamp: Date.now(),
        payload: { sourceOrgId: 'src', targetOrgId: 'tgt', types, ...extra },
      }),
    );
    const postToWebview = deps.broker.postToWebview as ReturnType<typeof vi.fn>;
    return postToWebview.mock.calls[0][0] as BaseMessage & { payload: Record<string, unknown> };
  }

  async function compare(
    types: string[],
    extra: Record<string, unknown> = {},
  ): Promise<CompareResult> {
    const response = await answerTo(types, extra);
    expect(response.type).toBe('compare:execute:response');
    return response.payload as unknown as CompareResult;
  }

  const byName = (diffs: CompareItem[]) => new Map(diffs.map((d) => [d.fullName, d]));

  it('calls modified only the classes whose bodies differ, not the ones whose listings do', async () => {
    const source = orgWith('S', [
      { fullName: 'Invoicing', body: 'public class Invoicing {\n  Integer total;\n}' },
      { fullName: 'Billing', body: 'public class Billing {\n  Integer due;\n}' },
      { fullName: 'pkg__Engine', namespace: 'pkg', body: '(hidden)' },
    ]);
    const target = orgWith('T', [
      // Saved from Windows: the same body.
      { fullName: 'Invoicing', body: 'public class Invoicing {\r\n  Integer total;\r\n}' },
      { fullName: 'Billing', body: 'public class Billing {\n  Decimal due;\n}' },
      { fullName: 'pkg__Engine', namespace: 'pkg', body: '(hidden)' },
    ]);
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve((orgId === 'src' ? source : target) as never),
    );

    const result = await compare(['ApexClass']);
    const diffs = byName(result.diffs);

    expect(diffs.get('Invoicing')?.status).toBe('unchanged');
    expect(diffs.get('Billing')?.status).toBe('modified');
    expect(diffs.get('Billing')?.sourceValue).toContain('2│   Integer due;');
    expect(diffs.get('Billing')?.targetValue).toContain('2│   Decimal due;');
    expect(diffs.get('pkg__Engine')?.status).toBe('not_compared');
    expect(diffs.get('pkg__Engine')?.notComparedReason).toBe('unreadable');
    expect(result.summary).toMatchObject({ modified: 1, unchanged: 1, notCompared: 1 });
  });

  /**
   * `org` as a connection stored at `stored` whose org serves up to `newest`
   * (`GET /services/data`); each listing records the version it was sent at.
   */
  const atVersion = (
    versions: string[],
    org: ReturnType<typeof orgWith>,
    stored: string,
    newest: string,
  ) => {
    const conn = {
      ...org,
      version: stored,
      request: vi.fn((url: string) =>
        url === '/services/data'
          ? Promise.resolve([
              { version: '62.0', url: '/services/data/v62.0' },
              { version: newest, url: `/services/data/v${newest}` },
            ])
          : Promise.reject(new Error(`not served: ${url}`)),
      ),
    };
    const list = org.metadata.list;
    conn.metadata = {
      ...org.metadata,
      list: vi.fn((...given: unknown[]) => {
        versions.push(conn.version);
        return (list as (...a: unknown[]) => ReturnType<typeof list>)(...given);
      }),
    };
    return conn;
  };

  it('lists and reads both orgs at the newest API version both serve, where each was read at the version stored when it was imported', async () => {
    // Read at 67.0, the source listed and held what 66.0 does not have, and
    // the same class read as modified.
    const versions: string[] = [];
    const source = atVersion(
      versions,
      orgWith('S', [{ fullName: 'Invoicing', body: 'a' }]),
      '67.0',
      '67.0',
    );
    const target = atVersion(
      versions,
      orgWith('T', [{ fullName: 'Invoicing', body: 'a' }]),
      '66.0',
      '66.0',
    );
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve((orgId === 'src' ? source : target) as never),
    );

    const result = await compare(['ApexClass']);

    expect(versions).toEqual(['66.0', '66.0']);
    expect([source.version, target.version]).toEqual(['66.0', '66.0']);
    expect(result.content.apiVersion).toBe('66.0');
  });

  it('reads two orgs that both run 66.0 at 66.0, where one stored at 62.0 when it was added by password read both at 62.0 and hid what later versions add', async () => {
    const versions: string[] = [];
    const source = atVersion(
      versions,
      orgWith('S', [{ fullName: 'Invoicing', body: 'a' }]),
      '62.0',
      '66.0',
    );
    const target = atVersion(
      versions,
      orgWith('T', [{ fullName: 'Invoicing', body: 'a' }]),
      '65.0',
      '66.0',
    );
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve((orgId === 'src' ? source : target) as never),
    );

    const result = await compare(['ApexClass']);

    expect(versions).toEqual(['66.0', '66.0']);
    expect(result.content.apiVersion).toBe('66.0');
  });

  it('says in the result how many components were compared by content and how many were not', async () => {
    const source = orgWith('S', [
      { fullName: 'Invoicing', body: 'a' },
      { fullName: 'pkg__Engine', namespace: 'pkg', body: '(hidden)' },
    ]);
    const target = orgWith('T', [
      { fullName: 'Invoicing', body: 'a' },
      { fullName: 'pkg__Engine', namespace: 'pkg', body: '(hidden)' },
    ]);
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve((orgId === 'src' ? source : target) as never),
    );

    const result = await compare(['ApexClass']);

    expect(result.content).toEqual({
      compared: 1,
      notCompared: { unreadable: 1, read_failed: 0, over_budget: 0 },
      budget: { components: 500, seconds: 90 },
    });
  });

  it('calls a component both orgs hold not compared when its read fails, never modified', async () => {
    const source = orgWith('S', [{ fullName: 'Invoicing', body: 'a' }]);
    const target = orgWith('T', [{ fullName: 'Invoicing', body: 'a' }]);
    target.query.mockRejectedValue(new Error('REQUEST_LIMIT_EXCEEDED'));
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve((orgId === 'src' ? source : target) as never),
    );

    const result = await compare(['ApexClass']);

    expect(result.diffs).toEqual([
      expect.objectContaining({
        fullName: 'Invoicing',
        status: 'not_compared',
        notComparedReason: 'read_failed',
      }),
    ]);
    expect(result.summary.modified).toBe(0);
  });

  it('reads as many components from each org as the request asks for, and says that bound in the result', async () => {
    // A fixed bound of 500 left 12,925 of 13,425 components both orgs held
    // not compared, with no way to read more.
    const classes = ['Billing', 'Invoicing', 'Tax'].map((fullName) => ({ fullName, body: 'a' }));
    const source = orgWith('S', classes);
    const target = orgWith('T', classes);
    mockGetConn.mockImplementation((orgId: string) =>
      Promise.resolve((orgId === 'src' ? source : target) as never),
    );

    const narrow = await compare(['ApexClass'], { readBudget: 1 });
    expect(narrow.content).toMatchObject({
      compared: 1,
      notCompared: { over_budget: 2 },
      budget: { components: 1, seconds: 90 },
    });

    vi.mocked(deps.broker.postToWebview).mockClear();
    const wide = await compare(['ApexClass'], { readBudget: 2000 });
    expect(wide.content).toMatchObject({
      compared: 3,
      notCompared: { over_budget: 0 },
      budget: { components: 2000, seconds: 360 },
    });
  });

  it('refuses a bound past the most one run reads, before it reads either org', async () => {
    const response = await answerTo(['ApexClass'], { readBudget: 30_001 });

    expect(response.type).toBe('compare:error');
    expect(response.payload.code).toBe('INVALID_PAYLOAD');
    expect(mockGetConn).not.toHaveBeenCalled();
  });
});
