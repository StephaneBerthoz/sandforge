/**
 * A clone from another org whose writer stopped with no cancel — the run's
 * file refused the line of a call (`RUN_FILE_UNWRITTEN`) — says why among the
 * errors of the object it stopped on, and is recorded under that code. It
 * said `cancelled` without a word, and was recorded as a clone the person
 * stopped (`RUN_CANCELLED`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { mayHaveBeenWrittenWords } from '../../core/engine/brokenCall.js';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import { withTheWayOut } from './stoppedRunEnd.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/** What the handler builds, each test making it answer. */
const writer = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  limitSmallerCallsBy: vi.fn(),
  limitCost: vi.fn(),
}));
const fetcher = vi.hoisted(() => ({
  fetchRecords: vi.fn(),
  countRecords: vi.fn(),
  fetchSample: vi.fn(),
  fetchColumns: vi.fn(async () => []),
  describe: vi.fn((conn: { describe: (name: string) => Promise<unknown> }, name: string) =>
    conn.describe(name),
  ),
}));
const linker = vi.hoisted(() => ({
  buildEdgesFromDescribe: vi.fn(),
  resolveInsertOrder: vi.fn(),
  lookupsFilledAfter: vi.fn(),
  lookupsOf: vi.fn(),
}));

vi.mock('../../modules/sync/BulkDataWriter.js', () => ({
  BulkDataWriter: vi.fn().mockImplementation(function () {
    return writer;
  }),
}));
vi.mock('../../modules/seed/CloneRecordFetcher.js', () => ({
  CloneRecordFetcher: vi.fn().mockImplementation(function () {
    return fetcher;
  }),
}));
vi.mock('../../modules/seed/CloneReferenceLinker.js', () => ({
  CloneReferenceLinker: vi.fn().mockImplementation(function () {
    return linker;
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';

const WHY =
  "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
  'device, write): the call was not sent, nor any after it, and the run stopped there.';
const OPERATION_ID = 'msg-seed:clone:execute';
const PREVIEW_ID = 'msg-seed:clone:preview';

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({ id: `msg-${type}`, type, timestamp: Date.now(), payload } as BaseMessage);
}

/** Accounts then contacts, of the preview the handler answered first. */
const payload = (objects = ['Account', 'Contact']) => ({
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  objects: objects.map((objectApiName) => ({ objectApiName })),
  previewId: PREVIEW_ID,
});

function posted(deps: HandlerDeps, type: string): Array<BaseMessage & { payload: never }> {
  return vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map((call) => call[0] as BaseMessage & { payload: never })
    .filter((msg) => msg.type === type);
}

describe('SeedCloneHandler — a clone its writer stopped with no cancel', () => {
  let deps: HandlerDeps;
  let store: ConfigStore;
  let handler: SeedCloneHandler;
  let registry: BackgroundOperationRegistry;

  beforeEach(async () => {
    vi.clearAllMocks();
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let idCounter = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn() },
      orgRegistry: {},
      configStore: store,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      nextId: () => String(++idCounter),
    } as unknown as HandlerDeps;
    handler = new SeedCloneHandler(deps);
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describeGlobal: vi.fn().mockResolvedValue({ sobjects: [] }),
      describe: vi.fn().mockResolvedValue({ fields: [] }),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    linker.buildEdgesFromDescribe.mockReturnValue([]);
    linker.resolveInsertOrder.mockReturnValue(['Account', 'Contact']);
    linker.lookupsFilledAfter.mockReturnValue([]);
    linker.lookupsOf.mockReturnValue([]);
    fetcher.fetchRecords.mockImplementation(async (_conn: unknown, name: string) =>
      name === 'Account' ? [{ Id: '001SRC', Name: 'Acme' }] : [{ Id: '003SRC', LastName: 'Doe' }],
    );
    fetcher.countRecords.mockResolvedValue(0);
    fetcher.fetchSample.mockResolvedValue([]);
    // A run follows the preview it names, which the handler answered for its orgs.
    await handler.handle(buildMsg('seed:clone:preview', payload()));
    vi.mocked(deps.broker.postToWebview).mockClear();
    registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);
  });

  it('says why among the errors of its results: the last object it reached, the one it stopped on not reached', async () => {
    writer.insert.mockImplementation(async (name: string) => {
      if (name === 'Contact') throw new WriteCancelledError('Contact', [], [WHY]);
      return [{ id: '001TGT', success: true, errors: [] }];
    });

    await handler.handle(buildMsg('seed:clone:execute', payload()));

    const response = posted(deps, 'seed:clone:execute:response')[0]?.payload as unknown as {
      objectResults: Array<{ objectApiName: string; errors: Array<{ message: string }> }>;
    };
    expect(response.objectResults.map((object) => object.objectApiName)).toEqual(['Account']);
    expect(response.objectResults[0]?.errors).toEqual([{ sourceId: '', message: WHY }]);
  });

  it('is recorded partial under RUN_FILE_UNWRITTEN once it wrote, never as a clone the person cancelled, and its result says why', async () => {
    writer.insert.mockImplementation(async (name: string) => {
      if (name === 'Contact') throw new WriteCancelledError('Contact', [], [WHY]);
      return [{ id: '001TGT', success: true, errors: [] }];
    });

    await handler.handle(buildMsg('seed:clone:execute', payload()));

    expect(
      new AuditTrailStore(store)
        .list()
        .entries.map((entry) => [entry.outcome, entry.details?.code]),
    ).toEqual([['partial', 'RUN_FILE_UNWRITTEN']]);
    expect(posted(deps, 'seed:clone:execute:response')[0]?.payload).toMatchObject({
      status: 'partial',
      stoppedByFile: WHY,
    });
  });

  it.each([
    ['partial once it wrote a record', ['Account', 'Contact'], 'partial', 'partial', 'completed'],
    ['failed when it wrote none', ['Contact'], 'failure', 'failed', 'failed'],
  ] as const)(
    'is listed as %s, with why, never as a clone the person cancelled',
    async (_as, objects, status, listed, registered) => {
      const tracker = new LiveOperationTracker();
      handler.setLiveOperationTracker(tracker);
      linker.resolveInsertOrder.mockReturnValue([...objects]);
      writer.insert.mockImplementation(async (name: string) => {
        if (name === 'Contact') throw new WriteCancelledError('Contact', [], [WHY]);
        return [{ id: '001TGT', success: true, errors: [] }];
      });

      await handler.handle(buildMsg('seed:clone:execute', payload([...objects])));

      const [ended] = posted(deps, 'operation:completed');
      expect((ended?.payload as unknown as { result: unknown }).result).toEqual({
        status,
        totalInserted: objects.length - 1,
        totalFailed: 0,
      });
      expect(tracker.get(OPERATION_ID)).toMatchObject({
        status: listed,
        error: withTheWayOut(WHY),
        atEnd: { records: objects.length - 1 },
      });
      await vi.waitFor(() => expect(registry.get(OPERATION_ID)?.status).toBe(registered));
      // The page is answered the same: it was told partial of a clone listed failed.
      expect(posted(deps, 'seed:clone:execute:response')[0]?.payload).toMatchObject({ status });
      tracker.dispose();
    },
  );

  it('is partial everywhere once a call before the stop broke once it was out, whose records the target may hold', async () => {
    const tracker = new LiveOperationTracker();
    handler.setLiveOperationTracker(tracker);
    const end = vi.fn(async () => undefined);
    handler.setRunCreations({
      recorder: () => ({
        note: () => undefined,
        sending: () => undefined,
        answered: () => undefined,
        callBroke: () => true,
        end,
      }),
    } as unknown as Parameters<typeof handler.setRunCreations>[0]);
    writer.insert.mockRejectedValue(
      new WriteCancelledError(
        'Account',
        [{ success: false, errors: [mayHaveBeenWrittenWords('ECONNRESET')] }],
        [WHY],
      ),
    );

    await handler.handle(buildMsg('seed:clone:execute', payload(['Account'])));

    const [ended] = posted(deps, 'operation:completed');
    expect((ended?.payload as unknown as { result: unknown }).result).toMatchObject({
      status: 'partial',
      totalInserted: 0,
    });
    expect(tracker.get(OPERATION_ID)?.status).toBe('partial');
    expect(posted(deps, 'seed:clone:execute:response')[0]?.payload).toMatchObject({
      status: 'partial',
      mayHaveWritten: true,
    });
    expect(end).toHaveBeenCalledWith(expect.objectContaining({ status: 'partial' }));
    expect(new AuditTrailStore(store).list().entries.map(({ outcome }) => outcome)).toEqual([
      'partial',
    ]);
    tracker.dispose();
  });

  it('says why when it stopped before any object had a result', async () => {
    writer.insert.mockRejectedValue(new WriteCancelledError('Account', [], [WHY]));

    await handler.handle(buildMsg('seed:clone:execute', payload(['Account'])));

    expect(posted(deps, 'seed:clone:execute:response')[0]?.payload).toMatchObject({
      objectResults: [],
      stoppedByFile: WHY,
    });
  });

  it('names no file in the result of a clone the person cancelled', async () => {
    writer.insert.mockImplementation(async () => {
      registry.abort(OPERATION_ID);
      throw new WriteCancelledError(
        'Account',
        [{ id: '001TGT', success: true, errors: [] }],
        [WHY],
      );
    });

    await handler.handle(buildMsg('seed:clone:execute', payload(['Account'])));

    expect(posted(deps, 'seed:clone:execute:response')[0]?.payload).not.toHaveProperty(
      'stoppedByFile',
    );
    expect(
      new AuditTrailStore(store)
        .list()
        .entries.map((entry) => [entry.outcome, entry.details?.code]),
    ).toEqual([['cancelled', undefined]]);
  });

  it('is recorded under RUN_FILE_UNWRITTEN when it wrote nothing, never as a cancel', async () => {
    writer.insert.mockRejectedValue(new WriteCancelledError('Account', [], [WHY]));

    await handler.handle(buildMsg('seed:clone:execute', payload(['Account'])));

    expect(
      new AuditTrailStore(store)
        .list()
        .entries.map((entry) => [entry.outcome, entry.details?.code]),
    ).toEqual([['stopped', 'RUN_FILE_UNWRITTEN']]);
  });

  it('keeps a cancel the person asked for as it was: no reason of its own, RUN_CANCELLED', async () => {
    writer.insert.mockImplementation(async () => {
      registry.abort(OPERATION_ID);
      throw new WriteCancelledError('Account', [], [WHY]);
    });

    await handler.handle(buildMsg('seed:clone:execute', payload(['Account'])));

    expect(
      new AuditTrailStore(store)
        .list()
        .entries.map((entry) => [entry.outcome, entry.details?.code]),
    ).toEqual([['stopped', 'RUN_CANCELLED']]);
  });

  it('names its org in its file by the Id it answers with, beside the one it was registered with', async () => {
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Sandbox',
      orgId: '00D000000000001AAA',
    } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);
    deps.sandboxRefreshes = {
      organizationIdOf: () => '00D000000000002AAA',
      refreshesOf: () => [],
    } as unknown as HandlerDeps['sandboxRefreshes'];
    const recorder = vi.fn(() => {
      throw new Error('the run stops here');
    });
    handler.setRunCreations({ recorder } as unknown as Parameters<
      typeof handler.setRunCreations
    >[0]);

    await handler.handle(buildMsg('seed:clone:execute', payload()));

    expect(recorder).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        targetOrgId: 'tgt-org',
        targetOrganizationId: '00D000000000002AAA',
      }),
    );
  });
});
