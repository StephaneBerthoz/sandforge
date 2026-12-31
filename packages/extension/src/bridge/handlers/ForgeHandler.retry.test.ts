import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { BaseMessage, ForgeConfig, ForgeGraph, ForgeExecutionResult } from '@sandforge/shared';
import type { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import { nodeRunJournal } from '../../modules/forge/ForgeRunJournal.js';
import type { ExecuteOptions } from '../../modules/forge/ForgeExecutor.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/*
 * Retry failed runs the clone again against what the run it retries wrote,
 * which that run's entry in the history holds.
 */

function createGraph(): ForgeGraph {
  return {
    nodes: [
      {
        objectApiName: 'Account',
        recordCount: 10,
        fieldCount: 5,
        status: 'idle',
        progress: 0,
        included: true,
        piiFields: [],
        anonymizeFields: [],
        errors: [],
        level: 0,
        successCount: 0,
        failureCount: 0,
        createableFieldCount: 0,
        estimatedSizeMB: 0,
        estimatedApiCalls: 0,
        batchStrategy: 'auto',
      },
    ],
    edges: [],
    totalRecords: 10,
    estimatedSizeMB: 0.01,
    estimatedDurationSeconds: 0.1,
  };
}

function createConfig(): ForgeConfig {
  return {
    inputMode: 'record',
    recordId: '001000000000123',
    depth: 'direct',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  };
}

/** What the run retried wrote: an account, and a contact of its two. */
const WRITTEN = {
  '001000000000123': '001000000000TGT',
  '003000000000001': '003000000000TGT',
};

/** A run of the history, partial, as the handler kept it. */
function pastRun(overrides: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult {
  return {
    forgeId: 'forge-partial',
    status: 'partial',
    graph: createGraph(),
    duration: 1000,
    timestamp: '2026-09-24T08:00:00.000Z',
    idRemapCount: 2,
    idRemapTable: { ...WRITTEN },
    createdCount: 2,
    targetOrgId: 'tgt-org',
    ...overrides,
  };
}

function createDeps(data: Map<string, unknown>): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    // A sandbox: a clone refuses a production org before anything is read.
    orgManager: {
      getOrg: vi.fn(() => ({ orgType: 'Sandbox' })),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn((key: string) => data.get(key)),
      set: vi.fn((key: string, value: unknown) => {
        data.set(key, value);
      }),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    infraServices: {
      // Its run's questions, answered yes.
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

function buildMsg(id: string, payload: unknown): InboundRequest {
  return inboundRequest({
    id,
    type: 'forge:execute',
    timestamp: Date.now(),
    payload,
  } as BaseMessage);
}

describe('forge:execute, retrying a run', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  let data: Map<string, unknown>;
  let execute: ReturnType<typeof vi.fn>;

  /** What the handler posted to the webview of `type`. */
  function posted(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);
  }

  /** Retry the run `retryOf`, as the results page asks for it. */
  function retry(retryOf: string, id = 'wv-retry'): Promise<boolean> {
    return handler.handle(buildMsg(id, { graph: createGraph(), config: createConfig(), retryOf }));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    data = new Map();
    deps = createDeps(data);
    handler = new ForgeHandler(deps);
    execute = vi.fn().mockResolvedValue({
      ...pastRun({ forgeId: 'forge-retry', status: 'success', createdCount: 1 }),
      targetOrgId: undefined,
    });
    handler.setForgeOrchestrator({
      discover: vi.fn(),
      execute,
      on: vi.fn().mockReturnValue(vi.fn()),
      abort: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    } as unknown as ForgeOrchestrator);
  });

  it('tells the clone which records the runs it is built on only linked to', async () => {
    // The first run linked its contact to one the target held; the retry
    // after it lists the account the first wrote among those too.
    const [ACCOUNT, CONTACT] = Object.keys(WRITTEN);
    data.set('forge:history', [
      pastRun({
        forgeId: 'forge-second',
        retryOf: 'forge-partial',
        idRemapTable: { ...WRITTEN, '003000000000002': '003000000000TG2' },
        idRemapExisting: [ACCOUNT, CONTACT],
      }),
      pastRun({ idRemapExisting: [CONTACT] }),
    ]);

    await retry('forge-second');

    expect(execute.mock.calls[0][2]).toMatchObject({
      retried: { linkedOnly: [CONTACT], lookupsFilledIn: true },
    });
  });

  it('runs the clone against what the run it retries wrote, and names that run', async () => {
    data.set('forge:history', [pastRun()]);

    await retry('forge-partial');

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][2]).toMatchObject({ writtenBefore: WRITTEN });
    const [response] = posted('forge:execute:response');
    expect(response.payload.result).toMatchObject({
      forgeId: 'forge-retry',
      retryOf: 'forge-partial',
    });
    const history = data.get('forge:history') as ForgeExecutionResult[];
    expect(history.map((run) => [run.forgeId, run.retryOf])).toEqual([
      ['forge-retry', 'forge-partial'],
      ['forge-partial', undefined],
    ]);
  });

  it('runs a retry that fetches the missing parents with that setting, against what the run it retries wrote', async () => {
    // The results page's fix for a required lookup left empty: the same run,
    // retried with the parents its rows point at read by id and written.
    data.set('forge:history', [pastRun()]);

    await handler.handle(
      buildMsg('wv-fix', {
        graph: createGraph(),
        config: { ...createConfig(), expandOrphanParents: true },
        retryOf: 'forge-partial',
      }),
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][1]).toMatchObject({ expandOrphanParents: true });
    expect(execute.mock.calls[0][2]).toMatchObject({ writtenBefore: WRITTEN });
    const history = data.get('forge:history') as ForgeExecutionResult[];
    expect(history[0].config).toMatchObject({ expandOrphanParents: true });
  });

  it('runs a clone from Review with nothing written before', async () => {
    await handler.handle(buildMsg('wv-run', { graph: createGraph(), config: createConfig() }));

    expect(execute.mock.calls[0][2]).toMatchObject({ writtenBefore: undefined });
    expect(posted('forge:execute:response')[0].payload.result).not.toHaveProperty('retryOf');
  });

  /** The one error the retry was answered with, and that nothing ran. */
  function refusedWith(code: string): string {
    expect(execute).not.toHaveBeenCalled();
    const errors = posted('forge:execute:error');
    expect(errors).toHaveLength(1);
    expect(errors[0].payload.code).toBe(code);
    return String(errors[0].payload.message);
  }

  it('refuses a retry of a run the history no longer holds: what it wrote is not known', async () => {
    await retry('forge-gone');
    const said = refusedWith('RUN_NOT_IN_HISTORY');
    expect(said).toContain('no longer in the history');
    // Cloned again as it stood, the records it wrote would be there twice.
    expect(said).toContain('Delete the records it created, in Forge → History, then run the clone');
  });

  it('refuses a retry of a run whose records were removed: nothing is left to link to', async () => {
    data.set('forge:history', [
      pastRun({
        undo: {
          removedAt: '2026-09-24T09:00:00.000Z',
          deleted: 2,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
      }),
    ]);
    await retry('forge-partial');
    expect(refusedWith('RETRY_UNAVAILABLE')).toContain('were deleted on 2026-09-24T09:00:00.000Z');
  });

  it('refuses a retry built on a run whose records were removed', async () => {
    // The retry holds the first run's ids among its own; they are gone.
    data.set('forge:history', [
      pastRun({ forgeId: 'forge-retried-once', retryOf: 'forge-partial' }),
      pastRun({
        undo: {
          removedAt: '2026-09-24T09:00:00.000Z',
          deleted: 2,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
      }),
    ]);
    await retry('forge-retried-once');
    expect(refusedWith('RETRY_UNAVAILABLE')).toContain('a run it was built on');
  });

  it('goes from the first run once a rewind of the target took back the retry of it, as the ledger says', async () => {
    data.set('forge:history', [
      pastRun({
        forgeId: 'forge-later',
        retryOf: 'forge-partial',
        timestamp: '2026-09-24T10:00:00.000Z',
      }),
      pastRun(),
    ]);
    const rewind = {
      kind: 'rewind' as const,
      rewindId: 'rw-20260924-120000-aaaa',
      checkpointId: 'ck-20260924-090000-aaaa',
      checkpointName: 'Between the two',
      organizationId: '00D000000000001EAA',
      mode: 'everything' as const,
      objects: ['Account'],
      readFrom: '2026-09-24T09:00:00.000Z',
      takenAt: '2026-09-24T09:05:00.000Z',
      startedAt: '2026-09-24T12:00:00.000Z',
      endedAt: '2026-09-24T12:10:00.000Z',
      status: 'success' as const,
      totals: { deleted: 2, restored: 0, undeleted: 0, recreated: 0 },
      orgIds: ['tgt-org'],
    };
    // A ledger that cannot be read says of no run that a rewind took it back.
    handler.setRewindsKept(() => Promise.reject(new Error('EACCES: permission denied')));
    await retry('forge-partial', 'wv-unread');
    expect(refusedWith('RETRIED_SINCE')).toContain('2026-09-24T10:00:00.000Z');

    const asked = vi.fn(() => Promise.resolve([rewind]));
    handler.setRewindsKept(asked);
    await retry('forge-partial');
    expect(asked).toHaveBeenCalledWith(['tgt-org']);
    expect(execute.mock.calls[0][2]).toMatchObject({ writtenBefore: WRITTEN });
  });

  it('refuses a retry of a run that wrote to another org', async () => {
    data.set('forge:history', [pastRun({ targetOrgId: 'other-org' })]);
    await retry('forge-partial');
    expect(refusedWith('RETRY_OTHER_ORG')).toContain('another org');
  });

  it('refuses a retry of a run recorded before runs kept what they wrote', async () => {
    data.set('forge:history', [pastRun({ idRemapTable: undefined })]);
    await retry('forge-partial');
    expect(refusedWith('NOT_RECORDED')).toContain('kept no record');
  });

  describe('once an org of the run was refreshed since', () => {
    const [BEFORE, AFTER] = ['00D000000000001EAA', '00D000000000002EAA'];
    /** What the panel saw of the refresh of `org`: at `detectedAt`, it answered as another org. */
    const refreshed = (org: string, detectedAt: string): void => {
      deps.sandboxRefreshes = {
        organizationIdOf: (id: string) => (id === org ? AFTER : BEFORE),
        refreshesOf: (id: string) => (id === org ? [{ detectedAt, organizationId: AFTER }] : []),
      } as unknown as HandlerDeps['sandboxRefreshes'];
    };
    const kept = (over: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult =>
      pastRun({
        sourceOrgId: createConfig().sourceOrgId,
        sourceOrganizationId: BEFORE,
        targetOrganizationId: BEFORE,
        ...over,
      });

    it('is refused into a target that holds nothing of the run any more', async () => {
      data.set('forge:history', [kept()]);
      refreshed(createConfig().targetOrgId, '2099-01-01T00:00:00.000Z');
      await retry('forge-partial');
      expect(refusedWith('RETRY_TARGET_CHANGED')).toContain('what the run wrote is not there');
    });

    it('is refused from a source the run never read', async () => {
      data.set('forge:history', [kept()]);
      refreshed(createConfig().sourceOrgId, '2099-01-01T00:00:00.000Z');
      await retry('forge-partial');
      expect(refusedWith('RETRY_SOURCE_CHANGED')).toContain(
        'the rest would come from another org than what it wrote',
      );
    });

    it('is told of a run that kept no Organization Id by when it ran', async () => {
      const earlier = kept({ sourceOrganizationId: undefined, targetOrganizationId: undefined });
      data.set('forge:history', [earlier]);
      refreshed(createConfig().targetOrgId, '2099-01-01T00:00:00.000Z');
      await retry('forge-partial');
      expect(refusedWith('RETRY_TARGET_CHANGED')).toContain('refreshed or replaced since');
    });

    it('goes on for a run made since the refresh', async () => {
      data.set('forge:history', [kept({ targetOrganizationId: AFTER })]);
      refreshed(createConfig().targetOrgId, '2020-01-01T00:00:00.000Z');
      await retry('forge-partial');
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps what a run was asked beside its config, for its failures to be run again as it ran', async () => {
    const files = { maxFileSizeMB: 4, acceptedAsIs: true };
    await handler.handle(
      buildMsg('wv-asked', {
        graph: createGraph(),
        config: createConfig(),
        anonymizationRules: { phone: 'mask' },
        files,
        muteAutomation: true,
      }),
    );
    await handler.handle(buildMsg('wv-plain', { graph: createGraph(), config: createConfig() }));

    const history = data.get('forge:history') as ForgeExecutionResult[];
    expect(history.map((run) => run.choices)).toEqual([
      // Asked for nothing, which is known: a run recorded before says nothing.
      {},
      { anonymizationRules: { phone: 'mask' }, files, muteAutomation: true },
    ]);
  });

  it('takes a retry sent the minute after the run it retries wrote: it is not that run twice', async () => {
    execute.mockResolvedValueOnce(pastRun());
    await handler.handle(buildMsg('wv-run', { graph: createGraph(), config: createConfig() }));

    await retry('forge-partial');

    expect(execute).toHaveBeenCalledTimes(2);
    expect(posted('forge:execute:error')).toEqual([]);
  });

  it('makes names up as the run it retries did, whose journal went as it ended, and as no other run', async () => {
    const storage = mkdtempSync(join(tmpdir(), 'sandforge-retry-'));
    try {
      const drawnWith: Array<string | undefined> = [];
      const ends: Array<Partial<ForgeExecutionResult>> = [
        {},
        { forgeId: 'forge-other' },
        { forgeId: 'forge-retry', status: 'success' },
      ];
      execute.mockImplementation(async (_graph, _config, options?: ExecuteOptions) => {
        drawnWith.push(options?.stream?.store?.maskingKey?.());
        return pastRun(ends.shift());
      });
      handler.setForgeOrchestrator(
        {
          execute,
          on: vi.fn().mockReturnValue(vi.fn()),
          abort: vi.fn(),
          pause: vi.fn(),
          resume: vi.fn(),
          clearDiscoveryCache: vi.fn(),
        } as unknown as ForgeOrchestrator,
        { runJournal: nodeRunJournal(storage) },
      );
      const run = { graph: createGraph(), config: createConfig() };
      const retryKeys = (): string[] =>
        readdirSync(storage, { recursive: true, encoding: 'utf8' }).filter((name) =>
          name.endsWith('.retry.masking-key'),
        );

      await handler.handle(buildMsg('wv-first', run));
      await handler.handle(
        buildMsg('wv-other', { ...run, config: { ...run.config, recordId: '001000000000124' } }),
      );
      expect(retryKeys()).toHaveLength(2);
      await handler.handle(buildMsg('wv-retry', { ...run, retryOf: 'forge-partial' }));

      expect(posted('forge:execute:error')).toEqual([]);
      const [first, other, again] = drawnWith;
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(other).not.toBe(first);
      expect(again).toBe(first);
      // Its failures written, nothing is left to retry it for.
      expect(retryKeys()).toHaveLength(1);
    } finally {
      rmSync(storage, { recursive: true, force: true });
    }
  });
});
