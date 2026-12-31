import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
  ForgeTargetAutomation,
  RunCheckpointTaken,
} from '@sandforge/shared';
import type { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import { ForgeAbortedError } from '../../modules/forge/ForgeExecutor.js';
import { ForgeJournalRefusedError } from '../../modules/forge/forgeAborted.js';
import type { ExecuteOptions, ExecutionSummary } from '../../modules/forge/ForgeExecutor.js';
import {
  foundBeforeLine,
  leftAfterLine,
  stampsKeptLine,
} from '../../modules/forge/changedAtResume.js';
import { sayUnreadThrough } from '../../core/storage/unreadKept.js';
import {
  ForgeRemovalPlanStore,
  REMOVAL_PLANS_FILE,
} from '../../modules/forge/ForgeRemovalPlanStore.js';
import { ForgeRunJournal, HISTORY_IDS_BOUND } from '../../modules/forge/ForgeRunJournal.js';
import { fingerprintFields, rowFingerprint } from '../../modules/forge/ForgeInFlight.js';
import { keepPartialSummary } from '../../modules/forge/interruptedRun.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { muteOrgOf } from '../../modules/forge/AutomationMuteLease.js';
import { memoryJournalKey } from '../../modules/forge/journalKey.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import { windowJournalLocks, type WindowJournalLocks } from '../../test/windowJournalLocks.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/*
 * A run that stops part way — a cancel, a failure, a window closed under
 * it — is kept with its journal, which says how it was set up,
 * what it wrote and where it stood: the run is offered to be taken up where
 * it stopped, from Forge's history, its results and Live Operations, and is
 * refused when the org it wrote to or its setup is no longer what it was.
 */

/** The key of the journals held in memory: what a run of this version prints its rows under. */
const KEY = memoryJournalKey().read();
const CONTACT = '003000000000001AAA';
const NEW_CONTACT = '003000000000901AAA';
const TARGET_ORG = '00D000000000001AAA';
const REFRESHED_ORG = '00D000000000002AAA';

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 10,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    errors: [],
    level,
    successCount: 0,
    failureCount: 0,
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account', 0), node('Contact', 1)],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
  ],
  totalRecords: 20,
  estimatedSizeMB: 0.02,
  estimatedDurationSeconds: 0.1,
};

const CONFIG: ForgeConfig = {
  inputMode: 'soql',
  soqlQuery: 'SELECT Id FROM Contact',
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

const QUIET: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 3,
};

const reader = { readForGraph: vi.fn(async () => QUIET) } as unknown as TargetAutomationReader;

/** What the executor kept of a run that stopped once it had created the one contact. */
function stoppedSummary(): ExecutionSummary {
  return {
    successCount: 1,
    updatedCount: 0,
    linkedCount: 0,
    wouldInsertCount: 0,
    failedCount: 0,
    skippedCount: 0,
    remapCount: 1,
    errors: [],
    truncatedObjects: [],
    remapTable: { [CONTACT]: NEW_CONTACT },
    existingRecords: [],
    existingSourceIds: [],
    updatedSourceIds: [],
    remapByObject: [{ objectApiName: 'Contact', created: 1, linked: 0 }],
    createdByObject: [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
    readByObject: [{ objectApiName: 'Contact', read: 5 }],
    failedReads: [],
  };
}

const DONE: ForgeExecutionResult = {
  forgeId: 'forge-done',
  status: 'success',
  graph: GRAPH,
  duration: 10,
  timestamp: '2026-10-14T00:00:00.000Z',
  idRemapCount: 2,
  createdCount: 1,
};

/**
 * A disk in memory, keyed as the platform writes paths: the journal joins its
 * paths with the platform's separator (a backslash on Windows), and a test
 * names a file with forward slashes. Both reach the same entry.
 */
class PathMap extends Map<string, string> {
  override get(key: string): string | undefined {
    return super.get(path.normalize(key));
  }
  override set(key: string, value: string): this {
    return super.set(path.normalize(key), value);
  }
  override has(key: string): boolean {
    return super.has(path.normalize(key));
  }
  override delete(key: string): boolean {
    return super.delete(path.normalize(key));
  }
}

/** A disk in memory under a real journal: each file's text, by its path. */
function journalOnMemory(
  files: Map<string, string>,
  over: Partial<ConstructorParameters<typeof ForgeRunJournal>[0]> = {},
): ForgeRunJournal {
  return new ForgeRunJournal({
    storagePath: '/storage',
    appendFile: async (filePath, content) => {
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    readLines: (filePath) =>
      (async function* lines(): AsyncGenerator<string> {
        for (const line of (files.get(filePath) ?? '').split('\n')) yield line;
      })(),
    mkdir: async () => {},
    rm: async (filePath) => void files.delete(filePath),
    listFiles: async (dirPath) =>
      [...files.keys()]
        .filter((filePath) => path.dirname(filePath) === path.normalize(dirPath))
        .map((filePath) => path.basename(filePath)),
    openRunFile: (filePath) => ({
      size: () => Buffer.byteLength(files.get(filePath) ?? ''),
      append: (text) => void files.set(filePath, (files.get(filePath) ?? '') + text),
      read: (offset, length) =>
        Buffer.from(files.get(filePath) ?? '').subarray(offset, offset + length),
      close: () => {},
      key: memoryJournalKey(),
    }),
    ...over,
  });
}

type Execute = (
  graph: ForgeGraph,
  config: ForgeConfig,
  options?: Pick<ExecuteOptions, 'beforeWrite' | 'stream' | 'writtenBefore'>,
) => Promise<ForgeExecutionResult>;

describe('a run taken up where it stopped', () => {
  let deps: HandlerDeps;
  let configStore: ConfigStore;
  let settings: Record<string, unknown>;
  let files: Map<string, string>;
  let tracker: LiveOperationTracker;
  /** The org the registry holds as the target, as Salesforce knows it; none once it is gone. */
  let targetOrg: string | undefined;
  /** The journals' locks, each window a process of its own, gone once the next one opens. */
  let locks: WindowJournalLocks;

  beforeEach(() => {
    settings = {};
    files = new PathMap();
    locks = windowJournalLocks();
    targetOrg = TARGET_ORG;
    tracker = new LiveOperationTracker();
    configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn((id: string) =>
          id === 'tgt-org'
            ? targetOrg && { orgType: 'Sandbox', alias: 'DEV', orgId: targetOrg }
            : { orgType: 'Sandbox', alias: 'UAT', orgId: '00D000000000009AAA' },
        ),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      services: {
        getSandforgeSetting: <T>(key: string, fallback: T): T =>
          (key in settings ? settings[key] : fallback) as T,
      } as unknown as HandlerDeps['services'],
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    vi.mocked(getJsforceConnection).mockImplementation(
      async () =>
        ({
          query: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
          queryMore: vi.fn(),
          request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
        }) as never,
    );
  });
  afterEach(() => locks.dispose());

  /** A handler of a window, whose orchestrator runs `execute`. */
  function windowRunning(
    execute: Execute,
    journal: ForgeRunJournal = journalOnMemory(files),
    removalPlans?: ForgeRemovalPlanStore,
  ): {
    handler: ForgeHandler;
    execute: ReturnType<typeof vi.fn>;
  } {
    const handler = new ForgeHandler(deps);
    const run = vi.fn(execute);
    handler.setForgeOrchestrator(
      {
        execute: run,
        on: vi.fn().mockReturnValue(vi.fn()),
        abort: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        clearDiscoveryCache: vi.fn(),
      } as unknown as ForgeOrchestrator,
      {
        targetAutomation: reader,
        runJournal: journal,
        journalLocks: locks.opened(),
        ...(removalPlans ? { removalPlans } : {}),
      },
    );
    handler.setLiveOperationTracker(tracker);
    return { handler, execute: run };
  }

  /** A run that writes the one contact through its journal, then is cancelled. */
  const cancelledAfterOne: Execute = async (_graph, _config, options) => {
    const store = options?.stream?.store;
    store?.beginPart(new Date());
    store?.setMapping('created', CONTACT, NEW_CONTACT, 'Contact');
    store?.checkpoint('Contact', { lastId: CONTACT, read: 5 });
    const error = new ForgeAbortedError('Forge execution was aborted by user request.');
    keepPartialSummary(error, stoppedSummary());
    throw error;
  };

  function send(
    handler: ForgeHandler,
    id: string,
    type: string,
    payload: unknown,
  ): Promise<boolean> {
    return handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload } as BaseMessage),
    );
  }

  function posted(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);
  }

  async function history(handler: ForgeHandler): Promise<ForgeExecutionResult[]> {
    await send(
      handler,
      `wv-history-${posted('forge:history:list:response').length}`,
      'forge:history:list',
      {},
    );
    return posted('forge:history:list:response').at(-1)?.payload.history as ForgeExecutionResult[];
  }

  /** The run cancelled after its first contact, kept with its journal. */
  async function cancelledRun(): Promise<{ handler: ForgeHandler; stopped: ForgeExecutionResult }> {
    const { handler } = windowRunning(cancelledAfterOne);
    await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
    const stopped = posted('forge:execute:error')[0]?.payload.result as ForgeExecutionResult;
    return { handler, stopped };
  }

  function refusal(id: string): Record<string, unknown> | undefined {
    return posted('forge:execute:error').find((m) => m.correlationId === id)?.payload;
  }

  it('keeps a run a cancel stopped with its journal, and offers it to be taken up wherever it is shown', async () => {
    const { handler, stopped } = await cancelledRun();

    expect(stopped).toMatchObject({ cancelled: true, resumable: true });
    expect(stopped.journalId).toMatch(/^forge-run-/);
    // Listed in the history, it says so; the stored entry never does.
    const listed = await history(handler);
    expect(listed[0]).toMatchObject({ forgeId: stopped.forgeId, resumable: true });
    expect(
      configStore.get<ForgeExecutionResult[]>('forge:history')?.[0]?.resumable,
    ).toBeUndefined();
    // Live Operations offers it while it lists the run.
    expect(tracker.getAll()).toEqual([
      expect.objectContaining({ status: 'cancelled', resumeRun: stopped.forgeId }),
    ]);
  });

  it('keeps a run its journal stopped as partial, not cancelled, with why, and offers it to be taken up', async () => {
    const { handler } = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      store?.beginPart(new Date());
      store?.setMapping('created', CONTACT, NEW_CONTACT, 'Contact');
      const error = new ForgeJournalRefusedError('ENOSPC: no space left on device, write');
      keepPartialSummary(error, stoppedSummary());
      throw error;
    });

    await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

    const said = refusal('wv-execute');
    expect(said).toMatchObject({ code: 'RUN_FILE_UNWRITTEN' });
    expect(said?.message).toContain('ENOSPC');
    const stopped = said?.result as ForgeExecutionResult;
    expect(stopped).toMatchObject({ status: 'partial', resumable: true });
    expect(stopped.cancelled).toBeUndefined();
    expect(stopped.errors?.[0]?.samples?.[0]?.messages[0]).toContain('sent no call after it');
    expect((await history(handler))[0]).toMatchObject({
      forgeId: stopped.forgeId,
      status: 'partial',
      resumable: true,
    });
  });

  it('keeps a run that ended owing a lookup with its journal, and offers to take it up until it is set', async () => {
    const owed = [
      { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: [NEW_CONTACT] },
    ];
    const owing: ForgeExecutionResult = {
      ...DONE,
      forgeId: 'forge-owing',
      status: 'partial',
      errors: [
        {
          objectApiName: '__pass2__',
          stage: 'insert',
          failedCount: 1,
          attemptedCount: 1,
          samples: [],
          lookupsOwed: owed,
        },
      ],
    };
    const { handler } = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      store?.beginPart(new Date());
      store?.setMapping('created', CONTACT, NEW_CONTACT, 'Contact');
      return owing;
    });
    await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

    const answer = posted('forge:execute:response')[0]?.payload.result as ForgeExecutionResult;
    expect(answer).toMatchObject({ forgeId: 'forge-owing', status: 'partial', resumable: true });
    expect((await history(handler))[0]).toMatchObject({ forgeId: 'forge-owing', resumable: true });
    expect(
      configStore.get<ForgeExecutionResult[]>('forge:history')?.[0]?.resumable,
    ).toBeUndefined();
    expect(tracker.getAll()).toEqual([
      expect.objectContaining({ status: 'partial', resumeRun: 'forge-owing' }),
    ]);

    // Taken up, it sets it, and is offered no more.
    const next = windowRunning(async (_graph, _config, options) => {
      expect(options?.stream?.store?.mapping(CONTACT)).toMatchObject({ targetId: NEW_CONTACT });
      return DONE;
    });
    await send(next.handler, 'wv-resume', 'forge:resume-run', { forgeId: 'forge-owing' });
    expect(next.execute).toHaveBeenCalledTimes(1);
    expect((await history(next.handler)).some((entry) => entry.resumable)).toBe(false);
  });

  it('takes the run up from its journal: as it was set up, what it wrote found and linked to', async () => {
    const { stopped } = await cancelledRun();
    const { handler, execute } = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      // What the first part wrote is there, an earlier part's, and where it stood.
      expect(store?.mapping(CONTACT)).toMatchObject({ targetId: NEW_CONTACT });
      expect(store?.checkpoints().get('Contact')).toEqual({ lastId: CONTACT, read: 5 });
      store?.beginPart(new Date());
      expect(store?.mapping(CONTACT)?.earlier).toBe(true);
      return DONE;
    });

    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });

    expect(execute).toHaveBeenCalledTimes(1);
    const [graph, config, options] = execute.mock.calls[0] as Parameters<Execute>;
    expect(graph).toEqual(GRAPH);
    expect(config).toEqual(CONFIG);
    expect(options?.writtenBefore).toBeUndefined();
    const answer = posted('forge:execute:response').find((m) => m.correlationId === 'wv-resume');
    expect(answer?.payload.result).toMatchObject({ retryOf: stopped.forgeId, resumed: true });
    // The run ended: its journal goes, and nothing is left to take up.
    expect(files.size).toBe(0);
    expect((await history(handler)).some((entry) => entry.resumable)).toBe(false);
  });

  it('takes up a run twenty others ended after, whose entry and journal the history kept', async () => {
    const { stopped } = await cancelledRun();
    const [entry] = configStore.get<ForgeExecutionResult[]>('forge:history') ?? [];
    const later = Array.from({ length: 20 }, (_, at): ForgeExecutionResult => ({
      ...(entry as ForgeExecutionResult),
      forgeId: `forge-later-${at}`,
      status: 'success',
      cancelled: undefined,
      journalId: undefined,
      targetOrgId: 'other-org',
    }));
    configStore.set('forge:history', [...later, entry], 'forge');
    // One more ends, and the history lets go what is past its bound.
    const another = windowRunning(async () => DONE);
    await send(another.handler, 'wv-another', 'forge:execute', {
      graph: GRAPH,
      config: { ...CONFIG, soqlQuery: 'SELECT Id FROM Contact LIMIT 1' },
    });

    const { handler, execute } = windowRunning(async () => DONE);
    const listed = await history(handler);
    expect(listed.filter(({ forgeId }) => forgeId !== stopped.forgeId)).toHaveLength(20);
    expect(listed.find(({ forgeId }) => forgeId === stopped.forgeId)).toMatchObject({
      resumable: true,
    });

    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('takes a muted run up muted, from the history or Monitor, which send no choice of their own', async () => {
    const muteOrgCalls: string[] = [];
    const muting = (execute: Execute): ForgeHandler => {
      const { handler } = windowRunning(execute);
      handler.setForgeOrchestrator(
        {
          execute: vi.fn(execute),
          on: vi.fn().mockReturnValue(vi.fn()),
          abort: vi.fn(),
          pause: vi.fn(),
          resume: vi.fn(),
          clearDiscoveryCache: vi.fn(),
        } as unknown as ForgeOrchestrator,
        {
          targetAutomation: reader,
          runJournal: journalOnMemory(files),
          muteOrg: async (orgId) => {
            muteOrgCalls.push(orgId);
            return muteOrgOf(memoryPermissionOrg().connection);
          },
        },
      );
      return handler;
    };
    const first = muting(cancelledAfterOne);
    await send(first, 'wv-execute', 'forge:execute', {
      graph: GRAPH,
      config: CONFIG,
      muteAutomation: true,
    });
    const stopped = posted('forge:execute:error')[0]?.payload.result as ForgeExecutionResult;
    expect(muteOrgCalls).toEqual(['tgt-org']);

    await send(
      muting(async () => DONE),
      'wv-resume',
      'forge:resume-run',
      {
        forgeId: stopped.forgeId,
      },
    );

    // The part taken up read the target for its mute again, and says what it muted.
    expect(muteOrgCalls).toEqual(['tgt-org', 'tgt-org']);
    const answer = posted('forge:execute:response').find((m) => m.correlationId === 'wv-resume');
    expect(answer?.payload.result).toMatchObject({
      resumed: true,
      mutedAutomation: { state: 'nothing' },
    });
  });

  it('says with its end what a run taken up was begun with, which the history never held', async () => {
    const begunWith = {
      anonymizationRules: { phone: 'nullify' as const, name: 'redact' as const },
      files: { maxFileSizeMB: 5, acceptedAsIs: true },
    };
    const first = windowRunning(cancelledAfterOne);
    await send(first.handler, 'wv-execute', 'forge:execute', {
      graph: GRAPH,
      config: CONFIG,
      ...begunWith,
    });
    const started = posted('forge:execute:error')[0];
    expect(started?.payload.choices).toBeUndefined();
    const stopped = started?.payload.result as ForgeExecutionResult;

    // Taken up and stopped again, then taken up to its end.
    const again = windowRunning(cancelledAfterOne);
    await send(again.handler, 'wv-again', 'forge:resume-run', { forgeId: stopped.forgeId });
    const second = refusal('wv-again');
    expect(second?.choices).toEqual({ ...begunWith, muteAutomation: undefined });

    const { handler } = windowRunning(async () => DONE);
    await send(handler, 'wv-resume', 'forge:resume-run', {
      forgeId: (second?.result as ForgeExecutionResult | undefined)?.forgeId ?? stopped.forgeId,
    });
    const answer = posted('forge:execute:response').find((m) => m.correlationId === 'wv-resume');
    expect(answer?.payload.choices).toEqual({ ...begunWith, muteAutomation: undefined });
  });

  it('takes a run that copies files up copying them, from the history or Monitor, which send no choice of files', async () => {
    const FILES = { maxFileSizeMB: 5, acceptedAsIs: false };
    const first = windowRunning(cancelledAfterOne);
    await send(first.handler, 'wv-execute', 'forge:execute', {
      graph: GRAPH,
      config: CONFIG,
      files: FILES,
    });
    expect(first.execute.mock.calls[0]?.[2]).toMatchObject({ files: FILES });
    const stopped = posted('forge:execute:error')[0]?.payload.result as ForgeExecutionResult;
    const { handler, execute } = windowRunning(async () => DONE);

    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });

    // Taken up without them, the records it went on to write had no file.
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]?.[2]).toMatchObject({ files: FILES });
  });

  it('takes it up from its results page too, when the page holds the run as it was set up', async () => {
    const { stopped } = await cancelledRun();
    const { handler, execute } = windowRunning(async () => DONE);

    await send(handler, 'wv-resume', 'forge:resume-run', {
      forgeId: stopped.forgeId,
      graph: {
        ...GRAPH,
        nodes: GRAPH.nodes.map((n) => ({ ...n, status: 'done', successCount: 4 })),
      },
      config: { ...CONFIG, dryRun: false },
    });

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('offers a run a closed window stopped, from its journal, and takes it up', async () => {
    // The window closes while the run writes: its run never ends.
    const first = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      store?.beginPart(new Date());
      store?.setMapping('created', CONTACT, NEW_CONTACT, 'Contact');
      store?.flush();
      return new Promise<ForgeExecutionResult>(() => {});
    });
    void send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
    await vi.waitFor(() => expect(first.execute).toHaveBeenCalled());

    // The next window finds the journal with no end.
    const { handler, execute } = windowRunning(async () => DONE);
    const listed = await history(handler);
    expect(listed).toEqual([
      expect.objectContaining({
        status: 'partial',
        interrupted: true,
        resumable: true,
        createdCount: 1,
        idRemapTable: { [CONTACT]: NEW_CONTACT },
        targetOrgId: 'tgt-org',
      }),
    ]);

    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: listed[0].forgeId });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  /** Rewrite the journal kept, as a version to come could write it; gives its path. */
  function editJournal(edit: (text: string) => string): string {
    const [kept] = [...files].filter(([file]) => file.endsWith('.ndjson'));
    const [path, text] = kept ?? ['', ''];
    const edited = edit(text);
    expect(edited).not.toBe(text);
    files.set(path, edited);
    return path;
  }

  const unreadSetup = (text: string): string => text.replace('"config":{', '"config":7,"was":{');

  const PLANS = path.join('/storage', REMOVAL_PLANS_FILE);

  /** The removal plans, beside the journals of the window. */
  function plansOnMemory(): ForgeRemovalPlanStore {
    return new ForgeRemovalPlanStore({
      storagePath: '/storage',
      readFile: async (file) => {
        const text = files.get(file);
        if (text === undefined) throw Object.assign(new Error('none'), { code: 'ENOENT' });
        return text;
      },
      writeFile: async (file, text) => void files.set(file, text),
      rename: async (from, to) => {
        files.set(to, files.get(from) ?? '');
        files.delete(from);
      },
      mkdir: async () => {},
      listFiles: async () => [...files.keys()].map((file) => path.basename(file)),
    });
  }

  /** A window closed under a run that had created the one contact; gives its journal's path. */
  async function closedUnderARun(edit: (text: string) => string): Promise<string> {
    const first = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      store?.beginPart(new Date());
      store?.setMapping('created', CONTACT, NEW_CONTACT, 'Contact');
      store?.flush();
      return new Promise<ForgeExecutionResult>(() => {});
    });
    void send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
    await vi.waitFor(() => expect(first.execute).toHaveBeenCalled());
    return editJournal(edit);
  }

  const olderRuns = () => posted('forge:history:list:response').at(-1)?.payload.olderRuns;

  it('keeps a run a closed window stopped whose setup it cannot read removable, and its journal as it is', async () => {
    const said = vi.fn();
    sayUnreadThrough(said);
    try {
      const journalPath = await closedUnderARun(unreadSetup);

      const { handler } = windowRunning(async () => DONE, journalOnMemory(files), plansOnMemory());
      await history(handler);
      await history(handler);
      expect(olderRuns()).toEqual([
        expect.objectContaining({
          targetOrgId: 'tgt-org',
          objects: [expect.objectContaining({ objectApiName: 'Contact', ids: [NEW_CONTACT] })],
        }),
      ]);
      expect(files.get(journalPath)).toContain(NEW_CONTACT);
      const words = /was set up is kept, and does not read: run\.resume\.startedWith\.config/;
      expect(said.mock.calls).toEqual([[expect.stringMatching(words)]]);

      // Its records removed, its plan goes, and nothing names the journal any more.
      files.set(PLANS, '{"version":1,"plans":[7]}');
      await history(handler);
      expect(files.has(journalPath)).toBe(true);

      // Nor does the next plan kept, which sets a file that does not read aside.
      files.set(PLANS, '{"version":2,"plans":[]}');
      await plansOnMemory().put({
        forgeId: 'forge-later',
        targetOrgId: 'tgt-org',
        timestamp: '2026-09-20T10:05:00.000Z',
        duration: 1_000,
        status: 'success',
        objects: [{ objectApiName: 'Contact', ids: [NEW_CONTACT] }],
        linked: 0,
      });
      const aside = [...files.keys()].filter((file) => file.startsWith(`${PLANS}.unread-`));
      expect(aside).toHaveLength(1);
      await history(handler);
      expect(files.has(journalPath)).toBe(true);

      files.delete(aside[0] ?? '');
      await history(handler);
      expect(files.has(journalPath)).toBe(false);
    } finally {
      sayUnreadThrough();
    }
  });

  it('lists a run whose journal says nothing of its setup beside a plan of it that does not read, which stays', async () => {
    const said = vi.fn();
    sayUnreadThrough(said);
    try {
      // What the 1.50 journal of a run holds: how it was set up is not in it.
      const journalPath = await closedUnderARun((text) => text.replace('"resume":{', '"before":{'));
      const forgeId = path.basename(journalPath, '.ndjson');
      const unread = { forgeId, targetOrgId: 'tgt-org', status: 'settled' };
      files.set(PLANS, JSON.stringify({ version: 1, plans: [unread] }));

      const { handler } = windowRunning(async () => DONE, journalOnMemory(files), plansOnMemory());
      await history(handler);

      expect(olderRuns()).toEqual([
        expect.objectContaining({
          forgeId,
          objects: [expect.objectContaining({ objectApiName: 'Contact', ids: [NEW_CONTACT] })],
        }),
      ]);
      expect(files.has(journalPath)).toBe(false);
      expect(JSON.parse(files.get(PLANS) ?? '{}')).toMatchObject({
        plans: [{ forgeId, status: 'partial' }, unread],
      });
      expect(said).toHaveBeenCalledWith(
        expect.stringMatching(/^The removal plan of the run .* is kept, and does not read: /),
      );
    } finally {
      sayUnreadThrough();
    }
  });

  it('keeps the journal of a run that says nothing of its setup when a line of it does not read, until its plan goes', async () => {
    const said = vi.fn();
    sayUnreadThrough(said);
    try {
      const later = '{"created":{"Account":2}}\n';
      const journalPath = await closedUnderARun(
        (text) => `${text.replace('"resume":{', '"before":{')}${later}`,
      );
      const { handler } = windowRunning(async () => DONE, journalOnMemory(files), plansOnMemory());
      await history(handler);
      await history(handler);

      expect(olderRuns()).toEqual([
        expect.objectContaining({ forgeId: path.basename(journalPath, '.ndjson') }),
      ]);
      expect(files.get(journalPath)).toContain(later);
      expect(said).toHaveBeenCalledTimes(1);

      files.delete(PLANS);
      await history(handler);
      expect(files.has(journalPath)).toBe(false);
    } finally {
      sayUnreadThrough();
    }
  });

  it('says why a run cannot be taken up from a journal that does not read, never that it was taken up already', async () => {
    const { stopped } = await cancelledRun();
    const { handler, execute } = windowRunning(async () => DONE);
    const refused = async (id: string): Promise<string> => {
      await send(handler, id, 'forge:resume-run', { forgeId: stopped.forgeId });
      expect(refusal(id)).toMatchObject({ code: 'RESUME_UNAVAILABLE' });
      return String(refusal(id)?.message);
    };

    const path = editJournal(unreadSetup);
    expect(await refused('wv-setup')).toMatch(
      /^The journal of this run says how it was set up in a way this version cannot read \(run\.resume\.startedWith\.config: /,
    );
    files.delete(path.replace(/ndjson$/, 'end.json'));
    expect(await refused('wv-end')).toMatch(
      /^The journal of this run does not say how its last part ended: /,
    );
    files.delete(path);
    expect(await refused('wv-gone')).toMatch(
      /^The journal of this run is no longer on this machine, or does not read as one: /,
    );
    expect(execute).not.toHaveBeenCalled();
  });

  describe('what the run names beside its records', () => {
    const USER = '005000000000001AAA';
    const TAKEN: RunCheckpointTaken = {
      state: 'taken',
      checkpointId: 'cp-before-run',
      name: 'Before Forge run',
      takenAt: '2026-10-13T09:59:00.000Z',
      expiresAt: null,
      objects: ['Contact'],
      records: 3,
      bytes: 1_000,
      requests: 4,
      added: [],
      notHeld: [],
    };

    /** The target, whose identity service names the user the session writes as. */
    const sessionOf = (userId: unknown) =>
      vi.mocked(getJsforceConnection).mockImplementation(
        async () =>
          ({
            query: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
            queryMore: vi.fn(),
            request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
            identity: vi.fn(async () => ({ user_id: userId })),
          }) as never,
      );

    /** The journal's id, as the run under way writes it. */
    const journalIdOf = (): string => {
      const [file] = [...files.keys()].filter((name) => name.endsWith('.ndjson'));
      return path.basename(file ?? '').replace(/\.ndjson$/, '');
    };

    it('hands the run the user it writes as, kept in its journal’s head', async () => {
      sessionOf(USER);
      const journal = journalOnMemory(files);
      let head: Awaited<ReturnType<typeof journal.head>>;
      const { handler, execute } = windowRunning(async () => {
        head = await journal.head(journalIdOf());
        return DONE;
      });

      await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

      expect(execute.mock.calls[0]?.[2]).toMatchObject({ runUserId: USER });
      expect(head?.runUserId).toBe(USER);
    });

    it('goes on all the same when the target will not say who the session is', async () => {
      vi.mocked(getJsforceConnection).mockImplementation(async () => {
        throw new Error('the org did not answer');
      });
      const { handler, execute } = windowRunning(async () => DONE);

      await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]?.[2]).not.toHaveProperty('runUserId');
    });

    it('keeps the user on a run stopped part way, whose history entry its removal reads', async () => {
      sessionOf(USER);
      const { handler } = windowRunning(cancelledAfterOne);

      await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

      expect(configStore.get<ForgeExecutionResult[]>('forge:history')?.[0]).toMatchObject({
        cancelled: true,
        runUserId: USER,
      });
    });

    it('names, of a run a closed window stopped, the user it wrote as and the checkpoint it took first', async () => {
      sessionOf(USER);
      const journal = journalOnMemory(files);
      const first = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        store?.setMapping('created', CONTACT, NEW_CONTACT, 'Contact');
        store?.flush();
        await journal.keepCheckpoint(journalIdOf(), TAKEN);
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(async () => {
        expect((await journal.read(journalIdOf()))?.checkpoint).toEqual(TAKEN);
      });

      // The next window finds the journal with no end: the run's entry, rebuilt
      // from it, names what its journal names.
      const { handler } = windowRunning(async () => DONE);
      const listed = await history(handler);
      expect(listed[0]).toMatchObject({
        interrupted: true,
        runUserId: USER,
        checkpoint: expect.objectContaining({ checkpointId: 'cp-before-run' }),
      });

      // Taken up, the run names the checkpoint its first part took.
      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: listed[0].forgeId });
      const [response] = posted('forge:execute:response');
      expect((response?.payload.result as ForgeExecutionResult).checkpoint).toMatchObject({
        checkpointId: 'cp-before-run',
      });
    });
  });

  it('keeps a run a closed window stopped past the bound by its counts, its ids left in the journal', async () => {
    const contacts = HISTORY_IDS_BOUND + 1;
    const first = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      store?.beginPart(new Date());
      for (let n = 1; n <= contacts; n++) {
        store?.setMapping(
          'created',
          `003S${String(n).padStart(11, '0')}AAA`,
          `003T${String(n).padStart(11, '0')}AAA`,
          'Contact',
        );
      }
      store?.flush();
      return new Promise<ForgeExecutionResult>(() => {});
    });
    void send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
    await vi.waitFor(() => expect(first.execute).toHaveBeenCalled());

    // The next window finds the journal with no end, and writes the run to
    // the history as a run that ended would be: its counts, never its ids.
    const { handler } = windowRunning(async () => DONE);
    const listed = await history(handler);
    expect(listed).toEqual([
      expect.objectContaining({
        interrupted: true,
        resumable: true,
        createdCount: contacts,
        remapInJournal: true,
        idRemapTable: {},
        idRemapCreated: [],
        journalId: expect.stringMatching(/^forge-run-/),
      }),
    ]);
    expect(Buffer.byteLength(JSON.stringify(configStore.get('forge:history')))).toBeLessThan(
      10_000,
    );
  });

  it('refuses to take it up in an org refreshed since, or no longer registered', async () => {
    const { stopped } = await cancelledRun();
    const { handler, execute } = windowRunning(async () => DONE);

    targetOrg = REFRESHED_ORG;
    await send(handler, 'wv-refreshed', 'forge:resume-run', { forgeId: stopped.forgeId });
    targetOrg = undefined;
    await send(handler, 'wv-gone', 'forge:resume-run', { forgeId: stopped.forgeId });

    expect(execute).not.toHaveBeenCalled();
    expect(refusal('wv-refreshed')).toMatchObject({ code: 'RESUME_TARGET_CHANGED' });
    expect(refusal('wv-gone')).toMatchObject({ code: 'ORG_NOT_FOUND' });
    // An org only removed from SandForge comes back under the same id: told
    // to run the clone again, the user wrote what the run had written twice.
    expect(refusal('wv-gone')?.message).toContain(
      'add the same org again on Organizations, then resume',
    );
    expect(refusal('wv-refreshed')?.message).toContain(
      'Run the clone again from Review into it as it is now.',
    );
    expect(refusal('wv-refreshed')?.message).not.toContain('add the same org again');
    const audited = new AuditTrailStore(configStore)
      .list()
      .entries.filter((e) => e.outcome === 'stopped')
      .map((e) => e.details?.['code'])
      .filter((code) => code === 'RESUME_TARGET_CHANGED' || code === 'ORG_NOT_FOUND');
    expect(audited.sort()).toEqual(['ORG_NOT_FOUND', 'RESUME_TARGET_CHANGED']);
    // Still there to take up once the org is back.
    targetOrg = TARGET_ORG;
    expect((await history(handler))[0]?.resumable).toBe(true);
  });

  describe('into a sandbox whose registered Id its refresh replaced', () => {
    /** What the panel saw of the refresh: at `detectedAt`, the target answered as another org. */
    const refreshedAt = (detectedAt: string) =>
      ({
        organizationIdOf: (id: string) => (id === 'tgt-org' ? REFRESHED_ORG : undefined),
        refreshesOf: () => [{ detectedAt, organizationId: REFRESHED_ORG }],
      }) as unknown as HandlerDeps['sandboxRefreshes'];

    it('refuses to take up a run of before the refresh, whose records went with it', async () => {
      const { stopped } = await cancelledRun();
      const { handler, execute } = windowRunning(async () => DONE);

      // The registry still names the Id the sandbox was registered with.
      deps.sandboxRefreshes = refreshedAt(new Date(Date.now() + 60_000).toISOString());
      await send(handler, 'wv-refreshed', 'forge:resume-run', { forgeId: stopped.forgeId });

      expect(execute).not.toHaveBeenCalled();
      expect(refusal('wv-refreshed')).toMatchObject({ code: 'RESUME_TARGET_CHANGED' });
    });

    it('takes up a run begun since, whose journal names the Id the sandbox answers with', async () => {
      deps.sandboxRefreshes = refreshedAt('2026-01-01T00:00:00.000Z');
      const { stopped } = await cancelledRun();
      expect([...files.values()].join('')).toContain(`"targetSalesforceOrgId":"${REFRESHED_ORG}"`);
      const { handler, execute } = windowRunning(async () => DONE);

      await send(handler, 'wv-since', 'forge:resume-run', { forgeId: stopped.forgeId });

      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
      expect(refusal('wv-since')).toBeUndefined();
    });

    it('takes up a run begun since whose journal, of an earlier version, names the registered Id', async () => {
      const { stopped } = await cancelledRun();
      const { handler, execute } = windowRunning(async () => DONE);

      deps.sandboxRefreshes = refreshedAt('2026-01-01T00:00:00.000Z');
      await send(handler, 'wv-earlier', 'forge:resume-run', { forgeId: stopped.forgeId });

      expect(refusal('wv-earlier')?.code).not.toBe('RESUME_TARGET_CHANGED');
      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    });
  });

  describe('from a sandbox refreshed since', () => {
    /** What the panel saw of the refresh: at `detectedAt`, the source answered as another org. */
    const refreshedAt = (detectedAt: string) =>
      ({
        organizationIdOf: (id: string) => (id === 'src-org' ? REFRESHED_ORG : undefined),
        refreshesOf: (id: string) =>
          id === 'src-org' ? [{ detectedAt, organizationId: REFRESHED_ORG }] : [],
      }) as unknown as HandlerDeps['sandboxRefreshes'];

    it('refuses to take up the run, which would write on from another org than it read', async () => {
      const { stopped } = await cancelledRun();
      const { handler, execute } = windowRunning(async () => DONE);

      deps.sandboxRefreshes = refreshedAt(new Date(Date.now() + 60_000).toISOString());
      await send(handler, 'wv-source', 'forge:resume-run', { forgeId: stopped.forgeId });

      expect(execute).not.toHaveBeenCalled();
      expect(refusal('wv-source')).toMatchObject({ code: 'RESUME_SOURCE_CHANGED' });
      expect(refusal('wv-source')?.message).toContain('UAT is no longer the org this run read');
      expect(refusal('wv-source')?.message).toContain(
        'delete the records it created (Forge → History), then run the clone again',
      );
    });

    it('takes up a run begun since, whose journal names the Id the source answers with', async () => {
      deps.sandboxRefreshes = refreshedAt('2026-01-01T00:00:00.000Z');
      const { stopped } = await cancelledRun();
      expect([...files.values()].join('')).toContain(`"sourceSalesforceOrgId":"${REFRESHED_ORG}"`);
      const { handler, execute } = windowRunning(async () => DONE);

      await send(handler, 'wv-since', 'forge:resume-run', { forgeId: stopped.forgeId });

      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
      expect(refusal('wv-since')).toBeUndefined();
    });

    it('takes up a run whose journal, of an earlier version, does not say which org it read', async () => {
      const { stopped } = await cancelledRun();
      for (const [file, text] of files) {
        files.set(file, text.replace(/"sourceSalesforceOrgId":"[^"]*",/, ''));
      }
      const { handler, execute } = windowRunning(async () => DONE);

      deps.sandboxRefreshes = refreshedAt(new Date(Date.now() + 60_000).toISOString());
      await send(handler, 'wv-earlier', 'forge:resume-run', { forgeId: stopped.forgeId });

      await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
      expect(refusal('wv-earlier')).toBeUndefined();
    });
  });

  it('refuses to take it up set up otherwise: another read ceiling, or another clone on the page', async () => {
    const { stopped } = await cancelledRun();
    const { handler, execute } = windowRunning(async () => DONE);

    settings['forge.maxRecordsPerObject'] = 20_000;
    await send(handler, 'wv-ceiling', 'forge:resume-run', { forgeId: stopped.forgeId });
    delete settings['forge.maxRecordsPerObject'];
    await send(handler, 'wv-page', 'forge:resume-run', {
      forgeId: stopped.forgeId,
      graph: GRAPH,
      config: { ...CONFIG, objectSoqlFilters: { Contact: "LastName != 'x'" } },
    });

    expect(execute).not.toHaveBeenCalled();
    expect(refusal('wv-ceiling')).toMatchObject({ code: 'RESUME_CHANGED' });
    // The setting is put back for one; the other is taken up from the history as it was.
    expect(refusal('wv-page')).toMatchObject({ code: 'RESUME_PAGE_CHANGED' });
    expect(refusal('wv-page')?.message).toContain('Resume it from its line in Forge → History');
  });

  it('refuses a run whose records were removed, and one taken up already', async () => {
    const { stopped } = await cancelledRun();
    const kept = configStore.get<ForgeExecutionResult[]>('forge:history') ?? [];
    configStore.set(
      'forge:history',
      kept.map((entry) => ({
        ...entry,
        undo: { removedAt: '2026-10-14T01:00:00.000Z', status: 'success', deleted: 1, left: 0 },
      })),
      'forge',
    );
    const { handler, execute } = windowRunning(async () => DONE);
    await send(handler, 'wv-removed', 'forge:resume-run', { forgeId: stopped.forgeId });
    expect(refusal('wv-removed')).toMatchObject({ code: 'RESUME_REMOVED' });

    configStore.set('forge:history', kept, 'forge');
    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });
    await send(handler, 'wv-again', 'forge:resume-run', { forgeId: stopped.forgeId });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(refusal('wv-again')).toMatchObject({ code: 'RESUME_ENDED' });
  });

  /*
   * Sent from the history or Live Operations, which open no run's results,
   * the refusal said to retry it from there.
   */
  it('sends a run with no journal to take it up from to its removal, then to running the clone again', async () => {
    const { stopped } = await cancelledRun();
    const kept = configStore.get<ForgeExecutionResult[]>('forge:history') ?? [];
    configStore.set(
      'forge:history',
      kept.map(({ journalId: _journal, ...entry }) => entry),
      'forge',
    );
    const { handler, execute } = windowRunning(async () => DONE);

    await send(handler, 'wv-unjournaled', 'forge:resume-run', { forgeId: stopped.forgeId });

    expect(execute).not.toHaveBeenCalled();
    expect(refusal('wv-unjournaled')).toMatchObject({ code: 'RESUME_UNAVAILABLE' });
    expect(refusal('wv-unjournaled')?.message).not.toContain('Retry it from its results');
    // What it wrote is linked to by a retry, which the history offers: nothing is deleted first.
    expect(refusal('wv-unjournaled')?.message).toContain(
      'run its failures again from its line in Forge → History, which links to what it wrote',
    );
    expect(refusal('wv-unjournaled')?.message).toContain(
      'delete the records it created (Forge → History), then run the clone again',
    );
  });

  it('keeps the journal of a clone of one record that stopped, and takes it up reading its scope again', async () => {
    const recordConfig: ForgeConfig = {
      ...CONFIG,
      inputMode: 'record',
      recordId: CONTACT,
      soqlQuery: undefined,
    };
    const first = windowRunning(cancelledAfterOne);
    await send(first.handler, 'wv-execute', 'forge:execute', {
      graph: GRAPH,
      config: recordConfig,
    });
    const stopped = posted('forge:execute:error')[0]?.payload.result as ForgeExecutionResult;
    expect(stopped).toMatchObject({ cancelled: true, resumable: true });
    expect(stopped.journalId).toMatch(/^forge-run-/);

    const { handler, execute } = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      store?.beginPart(new Date());
      // What the first part wrote is linked to, never written again.
      expect(store?.mapping(CONTACT)).toMatchObject({ targetId: NEW_CONTACT, earlier: true });
      return DONE;
    });
    expect((await history(handler))[0]).toMatchObject({
      forgeId: stopped.forgeId,
      resumable: true,
    });
    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });

    expect(execute).toHaveBeenCalledTimes(1);
    const [, config] = execute.mock.calls[0] as Parameters<Execute>;
    expect(config).toEqual(recordConfig);
    const answer = posted('forge:execute:response').find((m) => m.correlationId === 'wv-resume');
    expect(answer?.payload.result).toMatchObject({ retryOf: stopped.forgeId, resumed: true });
  });

  it('dates the part a closed window stopped as the run that took it up ends, before the journal that says when it wrote goes', async () => {
    const written = new Date(Date.now() + 60_000).toISOString();
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: vi.fn(async (soql: string) =>
        soql === `SELECT CreatedDate FROM Contact WHERE Id = '${NEW_CONTACT}'`
          ? { records: [{ CreatedDate: written }], done: true, totalSize: 1 }
          : { records: [], done: true, totalSize: 0 },
      ),
      queryMore: vi.fn(),
      request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
    } as never);
    const first = windowRunning(async (_graph, _config, options) => {
      const store = options?.stream?.store;
      store?.beginPart(new Date());
      store?.setMapping('created', CONTACT, NEW_CONTACT, 'Contact');
      store?.flush();
      return new Promise<ForgeExecutionResult>(() => {});
    });
    void send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
    await vi.waitFor(() => expect(first.execute).toHaveBeenCalled());
    const { handler } = windowRunning(async (_graph, _config, options) => {
      options?.stream?.store?.beginPart(new Date());
      return DONE;
    });
    const [stopped] = await history(handler);

    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });

    // Recorded as of when it began, for no length of time: dated by that
    // alone, its removal kept as changed since every record it wrote past
    // its tenth second.
    expect(files.size).toBe(0);
    const kept = (await history(handler)).find((entry) => entry.forgeId === stopped.forgeId);
    expect(kept).toMatchObject({ duration: 0, writtenBetween: { first: written, last: written } });
  });

  describe('what the part taking the run up wrote to the part it took up', () => {
    const NEW_ACCOUNT = '001000000000901AAA';
    const ACCOUNT = '001000000000001AAA';
    const USER = '005000000000001AAA';
    /** How the resume found the contact, a colleague having changed it, and left it. */
    const STAMPED = {
      id: NEW_CONTACT,
      from: '2026-10-13T10:01:00.000+0000',
      by: '005000000000077AAA',
      to: '2026-10-13T10:02:00.000+0000',
    };

    /**
     * The resume: it creates the account, fills in the contact's lookup to it
     * — the contact the first part wrote, which owed it — and its own
     * account's, then ends as `end` says.
     */
    function resumeWriting(end: 'done' | 'cancelled'): Execute {
      return async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        store?.keepStamps(stampsKeptLine(USER));
        const { id, from, by, to } = STAMPED;
        store?.keepStamps(foundBeforeLine(1, [{ id, at: from, by }], new Date()));
        store?.keepStamps(leftAfterLine(1, [{ id, at: to }]));
        store?.setMapping('created', ACCOUNT, NEW_ACCOUNT, 'Account');
        store?.patched(NEW_CONTACT, 'AccountId');
        store?.patched(NEW_ACCOUNT, 'ParentId');
        const created = {
          remapTable: { [CONTACT]: NEW_CONTACT, [ACCOUNT]: NEW_ACCOUNT },
          createdByObject: [{ objectApiName: 'Account', sourceIds: [ACCOUNT] }],
        };
        if (end === 'cancelled') {
          const error = new ForgeAbortedError('Forge execution was aborted by user request.');
          keepPartialSummary(error, {
            ...stoppedSummary(),
            ...created,
            existingSourceIds: [CONTACT],
          });
          throw error;
        }
        return {
          ...DONE,
          idRemapTable: created.remapTable,
          idRemapExisting: [CONTACT],
          idRemapCreated: [{ objectApiName: 'Account', sourceIds: [ACCOUNT] }],
        };
      };
    }

    it('keeps it on the entry of a part that ended, once its journal goes', async () => {
      const { stopped } = await cancelledRun();
      const { handler } = windowRunning(resumeWriting('done'));

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });

      // The contact the first part wrote, not the account the resume created.
      const answer = posted('forge:execute:response').find((m) => m.correlationId === 'wv-resume');
      expect(answer?.payload.result).toMatchObject({ wroteToEarlierParts: [NEW_CONTACT] });
      expect(files.size).toBe(0);
      const kept = (await history(handler)).find((entry) => entry.resumed);
      expect(kept?.wroteToEarlierParts).toEqual([NEW_CONTACT]);
      expect(kept?.stampedAtResume).toEqual([STAMPED]);
    });

    it('keeps it on the entry of a part that stopped too', async () => {
      const { stopped } = await cancelledRun();
      const { handler } = windowRunning(resumeWriting('cancelled'));

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });

      const kept = (await history(handler)).find((entry) => entry.resumed);
      expect(kept).toMatchObject({ cancelled: true, wroteToEarlierParts: [NEW_CONTACT] });
      expect(kept?.stampedAtResume).toEqual([STAMPED]);
    });

    it.each(['done', 'cancelled'] as const)(
      'keeps it on the entry of a retry %s, whose journal goes with its end',
      async (end) => {
        const { stopped } = await cancelledRun();
        const { handler, execute } = windowRunning(resumeWriting(end));

        await send(handler, 'wv-retry', 'forge:execute', {
          graph: GRAPH,
          config: CONFIG,
          retryOf: stopped.forgeId,
        });

        // The clone is told what the run it retries created, by object.
        expect(execute.mock.calls[0]?.[2]).toMatchObject({
          retried: { created: [{ objectApiName: 'Contact', ids: [NEW_CONTACT] }] },
        });
        const kept = (await history(handler)).find((entry) => entry.retryOf === stopped.forgeId);
        expect(kept).not.toHaveProperty('resumed');
        expect(kept?.wroteToEarlierParts).toEqual([NEW_CONTACT]);
        expect(kept?.stampedAtResume).toEqual([STAMPED]);
      },
    );

    it('names, in the journal of a retry a closed window stops, the run it retries', async () => {
      const { stopped } = await cancelledRun();
      const closed = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        store?.setMapping('created', ACCOUNT, NEW_ACCOUNT, 'Account');
        store?.flush();
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send(closed.handler, 'wv-retry', 'forge:execute', {
        graph: GRAPH,
        config: CONFIG,
        retryOf: stopped.forgeId,
      });
      await vi.waitFor(() => expect(closed.execute).toHaveBeenCalled());

      const { handler } = windowRunning(async () => DONE);
      const kept = (await history(handler)).find((entry) => entry.interrupted);
      expect(kept).toMatchObject({ retryOf: stopped.forgeId });
      expect(kept).not.toHaveProperty('resumed');
    });

    it('keeps nothing of a run that took up no other', async () => {
      const { handler } = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        store?.patched(NEW_CONTACT, 'AccountId');
        return DONE;
      });

      await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

      expect((await history(handler))[0]).not.toHaveProperty('wroteToEarlierParts');
    });
  });

  it('leaves the part it resumed the one to take up when the resumed part stops before writing', async () => {
    const { stopped } = await cancelledRun();
    const { handler } = windowRunning(async (_graph, _config, options) => {
      options?.stream?.store?.beginPart(new Date());
      const error = new ForgeAbortedError('Forge execution was aborted by user request.');
      keepPartialSummary(error, { ...stoppedSummary(), successCount: 0, createdByObject: [] });
      throw error;
    });

    await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: stopped.forgeId });

    const listed = await history(handler);
    expect(listed.find((entry) => entry.forgeId === stopped.forgeId)?.resumable).toBe(true);
  });

  describe('a run whose window closed while an insert call was under way', () => {
    /** The contact the call sent, as it sent it and as the target holds it once written. */
    const SENT = { LastName: 'Marked', Email: 'marked@example.com.invalid' };
    const USER = '005000000000001AAA';

    /** Eleven minutes ago: no org is still running a call sent then. */
    const longAgo = (): Date => new Date(Date.now() - 11 * 60_000);
    /** What the target says its time is as a run writes, as the executor has every run ask: this machine's. */
    const CLOCK = async () => ({ at: new Date().toISOString(), ahead: 0 });
    /** When the call went, and its contact as the target created it a second later. */
    let sentAt = longAgo();
    const asCreated = (record: Record<string, unknown>): Record<string, unknown> => ({
      CreatedDate: new Date(sentAt.getTime() + 1_000).toISOString(),
      ...record,
    });
    const describeOf = async () => ({ fields: [{ name: 'LastName', type: 'string' }] });

    /**
     * The first window: the call is kept as sent, at `went`, and the window
     * closes before its answer — the target has the contact, the journal does
     * not.
     */
    async function closedDuringTheCall(went = longAgo()): Promise<ForgeExecutionResult> {
      const first = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        sentAt = went;
        store?.orgClock(CLOCK);
        store?.beginPart(new Date());
        const fields = fingerprintFields([SENT]);
        const row = { sourceId: CONTACT, fingerprint: rowFingerprint(SENT, fields, KEY) };
        store?.sent('Contact', fields, [row], went);
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(first.execute).toHaveBeenCalled());
      const { handler } = windowRunning(async () => DONE);
      const [entry] = await history(handler);
      return entry;
    }

    /** The target, answering the read of what the run's user created with `held`. */
    function targetHolding(held: Array<Record<string, unknown>>): void {
      vi.mocked(getJsforceConnection).mockImplementation(
        async () =>
          ({
            query: vi.fn(async (soql: string) =>
              soql.includes('WHERE CreatedById = ')
                ? { records: held.map(asCreated), done: true, totalSize: held.length }
                : { records: [], done: true, totalSize: 0 },
            ),
            queryMore: vi.fn(),
            identity: vi.fn(async () => ({ user_id: USER })),
            request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
            describe: describeOf,
          }) as never,
      );
    }

    /** A resume that asks its gate before it writes the one contact it counted. */
    const throughTheGate: Execute = async (_graph, _config, options) => {
      options?.stream?.store?.beginPart(new Date());
      await options?.beforeWrite?.({
        objects: [{ objectApiName: 'Contact', rows: [], counted: { rows: 1 } }],
        dryRun: false,
      });
      return DONE;
    };

    /*
     * One sentence said both: the journal could not be opened, or the target
     * could not be read for the calls. Each has its own way past.
     */
    it('says a target it could not read for those calls apart from a journal it could not open, with the way past each', async () => {
      const entry = await closedDuringTheCall();
      // A query refused is a row the run asks about before it writes; a
      // target it cannot reach at all is no question to ask.
      vi.mocked(getJsforceConnection).mockRejectedValue(
        new Error('INVALID_SESSION_ID: Session expired or invalid'),
      );
      const unread = windowRunning(async () => DONE);

      await send(unread.handler, 'wv-unread', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(unread.execute).not.toHaveBeenCalled();
      expect(refusal('wv-unread')).toMatchObject({
        code: 'RESUME_TARGET_UNREAD',
        message: expect.stringContaining('INVALID_SESSION_ID'),
      });
      expect(refusal('wv-unread')?.message).toContain(
        'Reconnect DEV on Organizations if its session expired, then resume the run again.',
      );
      expect(refusal('wv-unread')?.message).not.toContain('journal');

      // The disk refuses the journal its first step: what ended the part goes.
      const refusing = journalOnMemory(files, {
        rm: async (filePath) => {
          if (filePath.endsWith('.end.json')) {
            throw Object.assign(new Error(`EACCES: permission denied, unlink '${filePath}'`), {
              code: 'EACCES',
            });
          }
          files.delete(filePath);
        },
      });
      const locked = windowRunning(async () => DONE, refusing);

      await send(locked.handler, 'wv-locked', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(locked.execute).not.toHaveBeenCalled();
      expect(refusal('wv-locked')).toMatchObject({ code: 'JOURNAL_UNAVAILABLE' });
      expect(refusal('wv-locked')?.message).toContain(path.join('/storage', 'forge-runs'));
      expect(refusal('wv-locked')?.message).toContain('EACCES');
      expect(refusal('wv-locked')?.message).toContain(
        'Let your user write in that folder, then resume it again.',
      );
    });

    it('says the journal it could not add to, not the column an org without person accounts refused before it answered', async () => {
      const entry = await closedDuringTheCall();
      const asked: string[] = [];
      vi.mocked(getJsforceConnection).mockImplementation(
        async () =>
          ({
            query: vi.fn(async (soql: string) => {
              if (!soql.includes('WHERE CreatedById = ')) return { records: [], done: true };
              asked.push(soql);
              if (soql.includes('IsPersonAccount')) {
                throw new Error("No such column 'IsPersonAccount' on entity 'Contact'.");
              }
              const records = [asCreated({ Id: NEW_CONTACT, ...SENT })];
              return { records, done: true, totalSize: 1 };
            }),
            describe: describeOf,
            queryMore: vi.fn(),
            identity: vi.fn(async () => ({ user_id: USER })),
            request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
          }) as never,
      );
      const full = journalOnMemory(files, {
        openRunFile: (filePath) => ({
          size: () => Buffer.byteLength(files.get(filePath) ?? ''),
          append: () => {
            throw Object.assign(new Error('ENOSPC: no space left on device, write'), {
              code: 'ENOSPC',
            });
          },
          read: (offset, length) =>
            Buffer.from(files.get(filePath) ?? '').subarray(offset, offset + length),
          close: () => {},
          key: memoryJournalKey(),
        }),
      });
      const { handler, execute } = windowRunning(async () => DONE, full);

      await send(handler, 'wv-full', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(asked).toHaveLength(2);
      expect(execute).not.toHaveBeenCalled();
      expect(refusal('wv-full')).toMatchObject({ code: 'JOURNAL_UNAVAILABLE' });
      expect(refusal('wv-full')?.message).toContain('ENOSPC');
    });

    it('finds the contact in the target before the run is taken up, and links to it', async () => {
      const entry = await closedDuringTheCall();
      targetHolding([{ Id: NEW_CONTACT, ...SENT }]);
      const { handler, execute } = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        // The first part's, found in the target: linked to, never written again.
        expect(store?.mapping(CONTACT)).toMatchObject({
          kind: 'created',
          targetId: NEW_CONTACT,
          earlier: true,
        });
        return DONE;
      });

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(execute).toHaveBeenCalledTimes(1);
      // Its results say what became of the call: the log alone did.
      expect(
        posted('forge:execute:response').find((m) => m.correlationId === 'wv-resume')?.payload,
      ).toMatchObject({
        result: {
          notices: [
            { code: 'actNotes.calls.lookedFor', params: { count: 1, org: 'DEV' } },
            { code: 'actNotes.calls.foundResume', params: { org: 'DEV', each: '1 Contact' } },
          ],
        },
      });
    });

    it('names in its question the key its rows were printed under, when it is not beside the journal', async () => {
      const entry = await closedDuringTheCall();
      targetHolding([{ Id: NEW_CONTACT, ...SENT }]);
      const questions: unknown[] = [];
      deps.infraServices = {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return true;
          },
        }),
      } as unknown as HandlerDeps['infraServices'];
      const KEY_FILE = '/storage/forge-runs/forge-run-1.key.json';
      const withoutKey = journalOnMemory(files, {
        openRunFile: (filePath) => ({
          size: () => Buffer.byteLength(files.get(filePath) ?? ''),
          append: (text) => void files.set(filePath, (files.get(filePath) ?? '') + text),
          read: (offset, length) =>
            Buffer.from(files.get(filePath) ?? '').subarray(offset, offset + length),
          close: () => {},
          key: { ...memoryJournalKey(), read: () => undefined, path: KEY_FILE },
        }),
      });
      const { handler } = windowRunning(throughTheGate, withoutKey);

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(questions).toEqual([
        expect.objectContaining({
          mayBeInTarget: [{ objectApiName: 'Contact', rows: 1 }],
          keyMissing: KEY_FILE,
        }),
      ]);
      expect(
        posted('forge:execute:response').find((m) => m.correlationId === 'wv-resume')?.payload,
      ).toMatchObject({
        result: {
          notices: [
            { code: 'actNotes.calls.lookedFor' },
            { code: 'actNotes.calls.keyMissingResume', params: { path: KEY_FILE } },
          ],
        },
      });
    });

    it('puts the contact it found among the records of the part that sent it, which its removal takes', async () => {
      const entry = await closedDuringTheCall();
      expect(entry.idRemapCreated).toEqual([]);
      targetHolding([{ Id: NEW_CONTACT, ...SENT }]);
      const { handler } = windowRunning(async (_graph, _config, options) => {
        options?.stream?.store?.beginPart(new Date());
        return DONE;
      });

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

      // The part's entry in the history, and the plan kept of it, name it.
      const part = configStore
        .get<ForgeExecutionResult[]>('forge:history')
        ?.find((e) => e.forgeId === entry.forgeId);
      expect(part).toMatchObject({
        idRemapTable: { [CONTACT]: NEW_CONTACT },
        idRemapCreated: [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
        createdCount: 1,
      });
    });

    /** The entry of the run of the call, as the history keeps it now. */
    const keptOf = ({ forgeId }: ForgeExecutionResult): ForgeExecutionResult | undefined =>
      configStore
        .get<ForgeExecutionResult[]>('forge:history')
        ?.find((entry) => entry.forgeId === forgeId);

    it('counts the contact as one it got no answer for, and asks about it before a clone of the same writes it again', async () => {
      const entry = await closedDuringTheCall();
      expect(entry).toMatchObject({
        interrupted: true,
        createdCount: 0,
        mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
      });
      const questions: unknown[] = [];
      deps.infraServices = {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return false;
          },
        }),
      } as unknown as HandlerDeps['infraServices'];
      targetHolding([]);
      const { handler } = windowRunning(async (_graph, _config, options) => {
        await options?.beforeWrite?.({
          objects: [{ objectApiName: 'Contact', rows: [{ Id: CONTACT, ...SENT }] }],
          dryRun: false,
        });
        return DONE;
      });

      await send(handler, 'wv-again', 'forge:execute', {
        graph: { ...GRAPH, nodes: [node('Contact', 0)], edges: [] },
        config: CONFIG,
      });

      expect(questions).toEqual([
        expect.objectContaining({
          earlierCopies: expect.objectContaining({
            mayHold: [{ objectApiName: 'Contact', count: 1 }],
          }),
        }),
      ]);
      expect(refusal('wv-again')).toMatchObject({ code: 'WRITE_DECLINED' });
    });

    it.each([
      ['found in the target', [{ Id: NEW_CONTACT, ...SENT }], []],
      ['not there', [], []],
      [
        'it could not tell from another like it',
        [
          { Id: NEW_CONTACT, ...SENT },
          { Id: '003000000000902AAA', ...SENT },
        ],
        [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
      ],
    ])(
      'keeps of the run it takes up the rows still without an answer: a contact %s',
      async (_which, held, left) => {
        const entry = await closedDuringTheCall();
        targetHolding(held);
        const { handler } = windowRunning(async () => DONE);

        await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

        expect(keptOf(entry)?.mayHaveBeenWritten).toEqual(left);
      },
    );

    it('takes the run up by what its entry names, where the disk refused the lines of the call and the target changed its record', async () => {
      const first = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        const fields = fingerprintFields([SENT]);
        store?.sent('Contact', fields, [
          { sourceId: CONTACT, fingerprint: rowFingerprint(SENT, fields, KEY) },
        ]);
        const error = new ForgeJournalRefusedError('ENOSPC: no space left on device, write');
        keepPartialSummary(error, stoppedSummary());
        throw error;
      });
      await send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      const [entry] = await history(first.handler);
      targetHolding([{ Id: NEW_CONTACT, ...SENT, LastName: 'Changed' }]);
      const { handler, execute } = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        expect(store?.mapping(CONTACT)).toMatchObject({ kind: 'created', targetId: NEW_CONTACT });
        // Nothing left to ask about before it writes.
        return throughTheGate(_graph, _config, options);
      });

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(execute).toHaveBeenCalledTimes(1);
      expect(refusal('wv-resume')).toBeUndefined();
    });

    describe('while the target may still be running the call', () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it('waits for it, says for how many rows, and links to the contact once it is there', async () => {
        const entry = await closedDuringTheCall(new Date());
        const held: Array<Record<string, unknown>> = [];
        targetHolding(held);
        const { handler, execute } = windowRunning(async (_graph, _config, options) => {
          const store = options?.stream?.store;
          store?.beginPart(new Date());
          expect(store?.mapping(CONTACT)).toMatchObject({ targetId: NEW_CONTACT });
          return DONE;
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        const resumed = send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });
        await vi.waitFor(() => expect(posted('forge:calls-awaited')).toHaveLength(1));
        expect(execute).not.toHaveBeenCalled();
        const [{ correlationId, payload }] = posted('forge:calls-awaited');
        expect(correlationId).toBe('wv-resume');
        expect(payload).toEqual({
          objects: [{ objectApiName: 'Contact', rows: 1 }],
          leftMs: expect.any(Number),
        });
        held.push({ Id: NEW_CONTACT, ...SENT });
        await vi.advanceTimersByTimeAsync(15_000);
        await resumed;

        expect(execute).toHaveBeenCalledTimes(1);
        expect(posted('forge:calls-awaited').at(-1)?.payload).toEqual({ objects: [], leftMs: 0 });
      });

      it('stops the wait when the run is aborted, with nothing written, and is taken up again later', async () => {
        const entry = await closedDuringTheCall(new Date());
        targetHolding([]);
        const { handler, execute } = windowRunning(async () => DONE);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

        const resumed = send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });
        await vi.waitFor(() => expect(posted('forge:calls-awaited')).toHaveLength(1));
        await send(handler, 'wv-abort', 'forge:abort', { requestId: 'wv-resume' });
        await resumed;

        expect(execute).not.toHaveBeenCalled();
        expect(refusal('wv-resume')).toMatchObject({ code: 'ABORTED_BEFORE_START' });
        expect(posted('forge:calls-awaited').at(-1)?.payload).toEqual({ objects: [], leftMs: 0 });
        const listed = (await history(handler)).find((run) => run.forgeId === entry.forgeId);
        expect(listed?.resumable).toBe(true);
      });
    });

    it('asks before it writes a row the target may hold already, and writes nothing when declined', async () => {
      const entry = await closedDuringTheCall();
      // Two records like the one the call sent: which is the call's cannot be told.
      targetHolding([
        { Id: NEW_CONTACT, ...SENT },
        { Id: '003000000000902AAA', ...SENT },
      ]);
      const questions: unknown[] = [];
      deps.infraServices = {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return false;
          },
        }),
      } as unknown as HandlerDeps['infraServices'];
      const { handler } = windowRunning(throughTheGate);

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'write',
          mayBeInTarget: [{ objectApiName: 'Contact', rows: 1 }],
        }),
      ]);
      expect(refusal('wv-resume')).toMatchObject({ code: 'WRITE_DECLINED' });
    });

    it('names in its question the run of a terminal that may have written the record the call sent', async () => {
      const entry = await closedDuringTheCall();
      targetHolding([{ Id: NEW_CONTACT, ...SENT }]);
      const questions: unknown[] = [];
      deps.infraServices = {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return false;
          },
        }),
      } as unknown as HandlerDeps['infraServices'];
      const { handler } = windowRunning(throughTheGate);
      const beside = { from: Date.now() - 12 * 60_000, to: Date.now() - 5 * 60_000 };
      handler.setOtherModuleRuns(async () => [
        { ids: [], idsUntold: true, action: 'forge_execute', ...beside },
      ]);

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

      expect(questions).toEqual([
        expect.objectContaining({
          mayBeInTarget: [
            {
              objectApiName: 'Contact',
              rows: 1,
              runs: [
                {
                  action: 'forge_execute',
                  from: new Date(beside.from).toISOString(),
                  to: new Date(beside.to).toISOString(),
                },
              ],
            },
          ],
        }),
      ]);
    });

    it('names in its question the Bulk API job the closed window left open, what it processed and the minutes left of its hour', async () => {
      // The first window opened a job for the contact and closed before it
      // closed the job: the org holds it `Open`, nothing processed.
      const JOB = '750000000000001AAA';
      const opened = Date.now() - 13 * 60_000;
      const first = windowRunning(async (_graph, _config, options) => {
        const store = options?.stream?.store;
        store?.beginPart(new Date());
        const fields = fingerprintFields([SENT]);
        const callId = store?.sent('Contact', fields, [
          { sourceId: CONTACT, fingerprint: rowFingerprint(SENT, fields, KEY) },
        ]);
        store?.jobOpened(callId ?? '', JOB);
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send(first.handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(first.execute).toHaveBeenCalled());
      const [entry] = await history(windowRunning(async () => DONE).handler);
      const job = {
        check: vi.fn(async () => ({
          state: 'Open',
          numberRecordsProcessed: 0,
          createdDate: new Date(opened).toISOString(),
        })),
        getSuccessfulResults: vi.fn(async () => []),
        getAllResults: vi.fn(async () => ({})),
        abort: vi.fn(async () => undefined),
      };
      vi.mocked(getJsforceConnection).mockImplementation(
        async () =>
          ({
            query: vi.fn(async () => ({ records: [], done: true, totalSize: 0 })),
            queryMore: vi.fn(),
            identity: vi.fn(async () => ({ user_id: USER })),
            request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
            bulk2: { job: vi.fn(() => job) },
          }) as never,
      );
      const questions: unknown[] = [];
      deps.infraServices = {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return false;
          },
        }),
      } as unknown as HandlerDeps['infraServices'];
      const { handler } = windowRunning(throughTheGate);

      await send(handler, 'wv-resume', 'forge:resume-run', { forgeId: entry.forgeId });

      // Within its hour: never aborted, and named with what the org says of it.
      expect(job.abort).not.toHaveBeenCalled();
      expect(questions).toEqual([
        expect.objectContaining({
          stage: 'write',
          mayBeInTarget: [{ objectApiName: 'Contact', rows: 1 }],
          jobsUnderway: [
            {
              objectApiName: 'Contact',
              jobId: JOB,
              rows: 1,
              state: 'Open',
              processed: 0,
              minutesLeft: expect.any(Number),
            },
          ],
        }),
      ]);
      const [asked] = questions as Array<{ jobsUnderway: Array<{ minutesLeft: number }> }>;
      expect(asked.jobsUnderway[0].minutesLeft).toBeGreaterThanOrEqual(46);
      expect(asked.jobsUnderway[0].minutesLeft).toBeLessThanOrEqual(47);
      expect(refusal('wv-resume')).toMatchObject({ code: 'WRITE_DECLINED' });
    });

    describe('or was never answered, in a run that went on to its end and is retried', () => {
      /** The run: its one call threw once it was out, and its contact counted as failed. */
      const PARTIAL: ForgeExecutionResult = {
        ...DONE,
        forgeId: 'forge-partial',
        status: 'partial',
        idRemapCount: 0,
        createdCount: 0,
        idRemapTable: {},
        idRemapCreated: [],
        mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: [CONTACT] }],
      };
      const questions: unknown[] = [];
      let answer = true;

      beforeEach(() => {
        questions.length = 0;
        answer = true;
        deps.infraServices = {
          productionGuard: new ProductionGuard({
            requestRunConfirmation: async (question) => {
              questions.push(question);
              return answer;
            },
          }),
        } as unknown as HandlerDeps['infraServices'];
      });

      /** Run it, its call kept in its journal as it went. */
      async function ranWithACallLost(went = longAgo()): Promise<ForgeExecutionResult> {
        const { handler } = windowRunning(async (_graph, _config, options) => {
          const store = options?.stream?.store;
          sentAt = went;
          store?.orgClock(CLOCK);
          store?.beginPart(new Date());
          const fields = fingerprintFields([SENT]);
          const row = { sourceId: CONTACT, fingerprint: rowFingerprint(SENT, fields, KEY) };
          store?.sent('Contact', fields, [row], went);
          await store?.settleClock();
          return { ...PARTIAL };
        });
        await send(handler, 'wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
        const [entry] = await history(handler);
        questions.length = 0;
        return entry;
      }

      /** Retry it, as its results page asks for it: what the clone was handed. */
      async function retried(id = 'wv-retry'): Promise<ExecuteOptions | undefined> {
        const { handler, execute } = windowRunning(throughTheGate);
        await send(handler, id, 'forge:execute', {
          graph: GRAPH,
          config: CONFIG,
          retryOf: PARTIAL.forgeId,
        });
        return execute.mock.calls[0]?.[2] as ExecuteOptions | undefined;
      }

      it('links to the contact when the target holds it, and asks nothing', async () => {
        await ranWithACallLost();
        targetHolding([{ Id: NEW_CONTACT, ...SENT }]);

        const options = await retried();

        expect(options?.writtenBefore).toEqual({ [CONTACT]: NEW_CONTACT });
        // It went through no second pass: its lookups are looked at.
        expect(options?.retried?.lookupsFilledIn).toBe(false);
        expect(questions).toEqual([]);
        // The run it belongs to takes it back with its records.
        const kept = configStore
          .get<ForgeExecutionResult[]>('forge:history')
          ?.find((run) => run.forgeId === PARTIAL.forgeId);
        expect(kept?.idRemapCreated).toEqual([{ objectApiName: 'Contact', sourceIds: [CONTACT] }]);
      });

      it('writes the contact when the target does not hold it, and asks nothing', async () => {
        await ranWithACallLost();
        targetHolding([]);

        const options = await retried();

        expect(options?.writtenBefore).toEqual({});
        expect(questions).toEqual([]);
      });

      it('writes nothing while the target may still be running the call, and says when to retry', async () => {
        await ranWithACallLost(new Date());
        const held: Array<Record<string, unknown>> = [];
        targetHolding(held);

        expect(await retried()).toBeUndefined();

        expect(refusal('wv-retry')).toMatchObject({
          code: 'RETRY_TOO_SOON',
          callsRunning: [{ objectApiName: 'Contact', rows: 1, until: expect.any(String) }],
        });
        expect(refusal('wv-retry')?.message).toMatch(
          /which DEV may still be running: .+ Nothing was written\. Retry the run from \S+, in about 10 minute\(s\)/,
        );
        // The target ends the call: its contact is linked to at once.
        held.push({ Id: NEW_CONTACT, ...SENT });
        expect((await retried('wv-again'))?.writtenBefore).toEqual({ [CONTACT]: NEW_CONTACT });
      });

      it('asks before it writes a contact the target may hold already, and writes nothing when declined', async () => {
        await ranWithACallLost();
        targetHolding([
          { Id: NEW_CONTACT, ...SENT },
          { Id: '003000000000902AAA', ...SENT },
        ]);
        answer = false;

        await retried();

        expect(questions).toEqual([
          expect.objectContaining({
            stage: 'write',
            mayBeInTarget: [{ objectApiName: 'Contact', rows: 1 }],
          }),
        ]);
        expect(refusal('wv-retry')).toMatchObject({ code: 'WRITE_DECLINED' });
        // Asked again, it asks again.
        answer = true;
        questions.length = 0;
        await retried('wv-again');
        expect(questions).toHaveLength(1);
      });

      it('asks too when the run kept no journal to look for it by', async () => {
        configStore.set('forge:history', [{ ...PARTIAL, targetOrgId: 'tgt-org' }]);
        targetHolding([]);

        await retried();

        expect(questions).toEqual([
          expect.objectContaining({ mayBeInTarget: [{ objectApiName: 'Contact', rows: 1 }] }),
        ]);
      });

      it('waits for a target it cannot read, and goes on once it answers', async () => {
        await ranWithACallLost();
        vi.mocked(getJsforceConnection).mockRejectedValue(
          new Error('INVALID_SESSION_ID: Session expired or invalid'),
        );

        expect(await retried()).toBeUndefined();

        expect(refusal('wv-retry')).toMatchObject({ code: 'RETRY_TARGET_UNREAD' });
        expect(refusal('wv-retry')?.message).toContain(
          'Reconnect DEV on Organizations if its session expired, then retry.',
        );
        targetHolding([{ Id: NEW_CONTACT, ...SENT }]);
        expect((await retried('wv-again'))?.writtenBefore).toEqual({ [CONTACT]: NEW_CONTACT });
      });

      it('waits for the run that still writes its journal, named to the page', async () => {
        await ranWithACallLost();
        vi.spyOn(locks, 'opened').mockReturnValueOnce({
          holder: () => undefined,
          take: () => ({
            busy: {
              pid: 4242,
              host: 'elsewhere',
              hostStartedAt: '2026-11-14T08:00:00.000Z',
              acquiredAt: '2026-11-14T14:02:00.000Z',
              journalId: 'forge-run-kept',
              ranFrom: 'commandLine',
              target: 'DEV',
            },
          }),
        });

        expect(await retried()).toBeUndefined();

        expect(refusal('wv-retry')).toMatchObject({
          code: 'RUN_WRITING',
          message: expect.stringContaining('two runs would write the same records'),
          writing: {
            by: 'commandLine',
            since: '2026-11-14T14:02:00.000Z',
            pid: 4242,
            host: 'elsewhere',
          },
        });
      });
    });
  });
});
