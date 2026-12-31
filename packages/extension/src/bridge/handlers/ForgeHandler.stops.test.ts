import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import type * as vscode from 'vscode';
import { ForgeHandler, type ForgeJournalLocks } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
} from '@sandforge/shared';
import { PROTOCOL_VERSION, forgeRunCountsLeft } from '@sandforge/shared';
import type { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import type { DiscoveryOptions } from '../../modules/forge/GraphDiscoveryService.js';
import { ForgeAbortedError } from '../../modules/forge/ForgeExecutor.js';
import { ForgeFilesRefusedError } from '../../modules/forge/stages/FileCopier.js';
import {
  ForgeRunGateError,
  OWNER_MAP_INACTIVE,
  OWNER_MAP_UNKNOWN,
} from '../../modules/forge/ForgeRunGate.js';
import { INACTIVE_OWNER_PERMISSION_SOQL } from '../../modules/forge/stages/TargetHolds.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import type { ExecutionSummary } from '../../modules/forge/ForgeExecutor.js';
import { keepPartialSummary } from '../../modules/forge/interruptedRun.js';
import { MAX_DISCOVERIES } from '../../modules/forge/ForgeStops.js';
import { ForgeRunJournal } from '../../modules/forge/ForgeRunJournal.js';
import { memoryJournalKey } from '../../modules/forge/journalKey.js';
import { MessageBroker } from '../MessageBroker.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { windowJournalLocks, type WindowJournalLocks } from '../../test/windowJournalLocks.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(async () => ({
    query: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
    queryMore: vi.fn(),
  })),
}));

/*
 * What a Forge stop takes, and what a discovery answers, with two panels on
 * one handler. A stop named nothing and stopped everything — the run of one
 * panel with the discovery of another — and a newer discovery silenced every
 * other, whose page waited for an answer that never came.
 */

function node(objectApiName: string): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 2,
    fieldCount: 2,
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
  };
}

function graphOf(objectApiName: string): ForgeGraph {
  return {
    nodes: [node(objectApiName)],
    edges: [],
    totalRecords: 2,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000123',
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

const RESULT: ForgeExecutionResult = {
  forgeId: 'forge-run-a',
  status: 'success',
  graph: graphOf('Account'),
  duration: 10,
  timestamp: '2026-10-16T00:00:00.000Z',
  idRemapCount: 2,
};

/** Two source accounts, and the copies a run created of them. */
const SOURCE_IDS = ['001000000000001AAA', '001000000000002AAA'] as const;
const TARGET_IDS = ['001000000000011AAA', '001000000000012AAA'] as const;

/** What a run held that stopped before the target took a record. */
const NOTHING_CREATED: ExecutionSummary = {
  successCount: 0,
  updatedCount: 0,
  linkedCount: 0,
  wouldInsertCount: 0,
  failedCount: 0,
  skippedCount: 0,
  remapCount: 0,
  errors: [],
  truncatedObjects: [],
  remapTable: {},
  existingRecords: [],
  existingSourceIds: [],
  updatedSourceIds: [],
  remapByObject: [],
  createdByObject: [],
  readByObject: [{ objectApiName: 'Account', read: 2 }],
  failedReads: [],
};

/** What a run held when a cancel stopped it: two accounts created. */
function cancelledAfterTwoAccounts(): ForgeAbortedError {
  const cancel = new ForgeAbortedError('Forge execution was aborted by user request.');
  const summary: ExecutionSummary = {
    ...NOTHING_CREATED,
    successCount: 2,
    remapCount: 2,
    remapTable: { [SOURCE_IDS[0]]: TARGET_IDS[0], [SOURCE_IDS[1]]: TARGET_IDS[1] },
    remapByObject: [{ objectApiName: 'Account', created: 2, linked: 0 }],
    createdByObject: [{ objectApiName: 'Account', sourceIds: [...SOURCE_IDS] }],
  };
  keepPartialSummary(cancel, summary);
  return cancel;
}

/** A webview at the far end of the broker: it records every message it is posted. */
interface FakePanel {
  /** Every message posted to the panel, its own and every other panel's. */
  readonly posted: BaseMessage[];
  /** The requests this panel sent. */
  readonly sent: Set<string>;
}

/**
 * What a page takes of what its panel is posted: only the messages correlated
 * to a request it sent, as the discovery screen and the run's store take them.
 */
function taken(
  panel: FakePanel,
  type: string,
): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return panel.posted.filter(
    (m): m is BaseMessage & { payload: Record<string, unknown> } =>
      m.type === type && typeof m.correlationId === 'string' && panel.sent.has(m.correlationId),
  );
}

describe('ForgeHandler stops and discoveries, with two panels', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  let broker: MessageBroker;
  let registry: BackgroundOperationRegistry;
  let store: ConfigStore;
  let panelA: FakePanel;
  let panelB: FakePanel;
  /** Each discovery's options, in the order they were asked for. */
  let walks: DiscoveryOptions[];
  /** Settles each discovery, in the order they were asked for. */
  let answerWalk: Array<(graph: ForgeGraph) => void>;
  /** Fails each discovery, in the order they were asked for. */
  let failWalk: Array<(error: Error) => void>;
  /** Settles the run the executor holds. */
  let finishRun: (result: ForgeExecutionResult) => void;
  /** Fails the run the executor holds. */
  let stopRun: (error: Error) => void;
  /** Whether Production Guard's next question waits on a person. */
  let holdTheNextQuestion: boolean;
  /** Answers each question that waits, in order. */
  let answerQuestion: Array<(confirmed: boolean) => void>;
  let orchestrator: ForgeOrchestrator & {
    discover: ReturnType<typeof vi.fn>;
    execute: ReturnType<typeof vi.fn>;
    abort: ReturnType<typeof vi.fn>;
  };
  /** The journals' locks, in a folder of the test's own: a window's, as the editor holds them. */
  let locks: WindowJournalLocks;
  let windowLocks: ForgeJournalLocks;

  function panel(): FakePanel {
    const fake: FakePanel = { posted: [], sent: new Set() };
    broker.registerPanel(
      {
        webview: {
          postMessage: (message: BaseMessage) => {
            fake.posted.push(message);
            return Promise.resolve(true);
          },
          onDidReceiveMessage: () => ({ dispose: () => {} }),
        },
      } as unknown as vscode.WebviewPanel,
      { inbound: false },
    );
    return fake;
  }

  /** Send a request from `from`, as its page builds one: an id no other panel has. */
  function send(from: FakePanel, id: string, type: string, payload?: unknown): Promise<boolean> {
    from.sent.add(id);
    return handler.handle(
      inboundRequest({
        id,
        type,
        timestamp: Date.now(),
        ...(payload !== undefined ? { payload } : {}),
      } as BaseMessage),
    );
  }

  beforeEach(() => {
    broker = new MessageBroker();
    panelA = panel();
    panelB = panel();
    registry = new BackgroundOperationRegistry();
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    walks = [];
    answerWalk = [];
    failWalk = [];
    finishRun = () => {};
    stopRun = () => {};
    holdTheNextQuestion = false;
    answerQuestion = [];
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker,
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn(() => ({ orgType: 'Sandbox' })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as unknown as HandlerDeps['secretVault'],
      authProvider: {} as unknown as HandlerDeps['authProvider'],
      sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
      infraServices: {
        backgroundRegistry: registry,
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: 'INSERT 2 Account record(s) on tgt-org [module: forge]',
          }),
          confirmIfNeeded: vi.fn(() => {
            if (!holdTheNextQuestion) return Promise.resolve(true);
            holdTheNextQuestion = false;
            return new Promise<boolean>((resolve) => answerQuestion.push(resolve));
          }),
          canAskForConfirmation: true,
          confirmRun: vi.fn().mockResolvedValue('confirmed'),
        },
      } as unknown as NonNullable<HandlerDeps['infraServices']>,
      nextId: () => `ext-${++ids}`,
    };
    handler = new ForgeHandler(deps);
    locks = windowJournalLocks();
    windowLocks = locks.opened();
    handler.setJournalLocks(windowLocks);
    orchestrator = {
      discover: vi.fn(
        (_config: ForgeConfig, options: DiscoveryOptions) =>
          new Promise<ForgeGraph>((resolve, reject) => {
            walks.push(options);
            answerWalk.push(resolve);
            failWalk.push(reject);
          }),
      ),
      execute: vi.fn(
        () =>
          new Promise<ForgeExecutionResult>((resolve, reject) => {
            finishRun = resolve;
            stopRun = reject;
          }),
      ),
      on: vi.fn().mockReturnValue(vi.fn()),
      abort: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      clearDiscoveryCache: vi.fn(),
      readPersonalFields: vi.fn(async (graph: ForgeGraph) => graph),
    } as unknown as typeof orchestrator;
    handler.setForgeOrchestrator(orchestrator);
  });

  afterEach(() => {
    registry.dispose();
    broker.dispose();
    locks.dispose();
  });

  describe('discoveries', () => {
    it('answers the discoveries of two panels, each to its own page, the first left walking', async () => {
      const first = send(panelA, 'wv-discover-a', 'forge:discover', { config: CONFIG });
      const second = send(panelB, 'wv-discover-b', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(2));

      // The second did not stop the first, which went on walking.
      expect(walks[0].signal?.aborted).toBe(false);
      answerWalk[0](graphOf('Account'));
      answerWalk[1](graphOf('Contact'));
      await Promise.all([first, second]);

      expect(taken(panelA, 'forge:discover:response').map((m) => m.payload.graph)).toEqual([
        graphOf('Account'),
      ]);
      expect(taken(panelB, 'forge:discover:response').map((m) => m.payload.graph)).toEqual([
        graphOf('Contact'),
      ]);
      expect(taken(panelA, 'forge:discover:error')).toEqual([]);
      expect(taken(panelB, 'forge:discover:error')).toEqual([]);
    });

    it('sends the graph of a discovery to the page that asked, and to no other', async () => {
      // Broadcast, a large org's graph was copied to every open panel and the
      // sidebar, each deserializing it to find it was not theirs.
      const asking: FakePanel = { posted: [], sent: new Set(['wv-discover-c']) };
      let deliver: (raw: unknown) => void = () => undefined;
      broker.registerPanel({
        webview: {
          postMessage: (message: BaseMessage) => {
            asking.posted.push(message);
            return Promise.resolve(true);
          },
          onDidReceiveMessage: (listener: (raw: unknown) => void) => {
            deliver = listener;
            return { dispose: () => {} };
          },
        },
      } as unknown as vscode.WebviewPanel);
      broker.on('forge:discover', async (message) => {
        await handler.handle(inboundRequest(message));
      });

      deliver({
        protocolVersion: PROTOCOL_VERSION,
        payload: {
          id: 'wv-discover-c',
          type: 'forge:discover',
          timestamp: Date.now(),
          payload: { config: CONFIG },
        },
      });
      await vi.waitFor(() => expect(walks).toHaveLength(1));
      answerWalk[0](graphOf('Account'));

      await vi.waitFor(() => expect(taken(asking, 'forge:discover:response')).toHaveLength(1));
      for (const other of [panelA, panelB]) {
        expect(other.posted.filter((m) => m.type === 'forge:discover:response')).toEqual([]);
      }
    });

    it('correlates the progress of each discovery to its own request, which only its page takes', async () => {
      const first = send(panelA, 'wv-discover-a', 'forge:discover', { config: CONFIG });
      const second = send(panelB, 'wv-discover-b', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(2));

      walks[0].onProgress?.({ phase: 'object', discoveredCount: 1, queueRemaining: 4 });
      walks[1].onProgress?.({ phase: 'object', discoveredCount: 7, queueRemaining: 9 });
      answerWalk[0](graphOf('Account'));
      answerWalk[1](graphOf('Contact'));
      await Promise.all([first, second]);

      // Both panels are posted both walks' progress; each page takes its own.
      expect(panelA.posted.filter((m) => m.type === 'forge:discover:progress')).toHaveLength(2);
      expect(
        taken(panelA, 'forge:discover:progress').map((m) => m.payload.discoveredCount),
      ).toEqual([1]);
      expect(
        taken(panelB, 'forge:discover:progress').map((m) => m.payload.discoveredCount),
      ).toEqual([7]);
    });

    it('answers a discovery superseded past the number walked at once as stopped, under its own request', async () => {
      const oldest = send(panelA, 'wv-discover-a', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(1));
      const [supersededId] = registry.getRunning().map((o) => o.operationId);
      const newer = Array.from({ length: MAX_DISCOVERIES }, (_unused, i) =>
        send(panelB, `wv-discover-b${i}`, 'forge:discover', { config: CONFIG }),
      );
      await vi.waitFor(() => expect(walks).toHaveLength(MAX_DISCOVERIES + 1));

      expect(walks[0].signal?.aborted).toBe(true);
      expect(walks.slice(1).every((walk) => walk.signal?.aborted === false)).toBe(true);
      // The walk hands back what it had reached, which is no answer.
      answerWalk[0]({ ...graphOf('Account'), nodes: [] });
      await oldest;

      expect(taken(panelA, 'forge:discover:response')).toEqual([]);
      expect(taken(panelA, 'forge:discover:error')).toEqual([
        expect.objectContaining({
          correlationId: 'wv-discover-a',
          payload: expect.objectContaining({ code: 'DISCOVERY_SUPERSEDED', retryable: true }),
        }),
      ]);
      // Listed stopped in Live Operations, not as completed.
      expect(registry.get(supersededId)?.status).toBe('aborted');

      for (const answer of answerWalk.slice(1)) answer(graphOf('Contact'));
      await Promise.all(newer);
      expect(taken(panelB, 'forge:discover:response')).toHaveLength(MAX_DISCOVERIES);
    });

    it('answers a discovery cancelled from Live Operations as stopped, so its page stops waiting', async () => {
      const walking = send(panelA, 'wv-discover-a', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(1));
      const [operationId] = registry.getRunning().map((o) => o.operationId);

      // What execution:abort does with the id Live Operations lists it under.
      registry.abort(operationId);
      // A walk cut short can still throw on its way out.
      failWalk[0](new Error('describeGlobal failed'));
      await walking;

      expect(taken(panelA, 'forge:discover:error')).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ code: 'DISCOVERY_STOPPED', retryable: true }),
        }),
      ]);
    });
  });

  describe('a stop that names what it stops', () => {
    it('stops the discovery it names alone, the run of another panel writing on', async () => {
      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      const walking = send(panelB, 'wv-discover-b', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(1));

      await send(panelB, 'wv-stop-b', 'forge:abort', { requestId: 'wv-discover-b' });

      expect(walks[0].signal?.aborted).toBe(true);
      expect(orchestrator.abort).not.toHaveBeenCalled();
      answerWalk[0]({ ...graphOf('Contact'), nodes: [] });
      await walking;
      finishRun(RESULT);
      await run;

      expect(taken(panelB, 'forge:discover:error')).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ code: 'DISCOVERY_STOPPED' }),
        }),
      ]);
      expect(taken(panelA, 'forge:execute:response')).toHaveLength(1);
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({ action: 'forge_execute', outcome: 'success' }),
      ]);
    });

    it('stops the run it names alone: recorded cancelled with what it wrote, offered for removal, the discovery of another panel walking on', async () => {
      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      const walking = send(panelB, 'wv-discover-b', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(1));
      orchestrator.abort.mockImplementation(() => stopRun(cancelledAfterTwoAccounts()));

      await send(panelA, 'wv-stop-a', 'forge:abort', { requestId: 'wv-run-a' });
      await run;

      expect(orchestrator.abort).toHaveBeenCalled();
      expect(walks[0].signal?.aborted).toBe(false);
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          outcome: 'cancelled',
          objects: [{ objectApiName: 'Account', created: 2, updated: 0, deleted: 0, failed: 0 }],
        }),
      ]);
      // The page is told what the run wrote, kept in the history, whose
      // removal takes it back.
      const [stopped] = taken(panelA, 'forge:execute:error');
      const kept = stopped.payload.result as ForgeExecutionResult;
      expect(kept).toMatchObject({ status: 'partial', cancelled: true });
      expect(forgeRunCountsLeft(kept)).toEqual([{ objectApiName: 'Account', count: 2 }]);

      answerWalk[0](graphOf('Contact'));
      await walking;
      expect(taken(panelB, 'forge:discover:response')).toHaveLength(1);
    });

    it('stops the run it names while Production Guard asks: nothing written, recorded stopped before it started, the run of another panel writing on', async () => {
      const writing = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      holdTheNextQuestion = true;
      const asking = send(panelB, 'wv-run-b', 'forge:execute', {
        graph: graphOf('Contact'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(answerQuestion).toHaveLength(1));

      await send(panelB, 'wv-stop-b', 'forge:abort', { requestId: 'wv-run-b' });
      answerQuestion[0](true);
      await asking;

      expect(orchestrator.execute).toHaveBeenCalledTimes(1);
      expect(orchestrator.abort).not.toHaveBeenCalled();
      expect(taken(panelB, 'forge:execute:error')).toEqual([
        expect.objectContaining({
          correlationId: 'wv-run-b',
          payload: expect.objectContaining({ code: 'ABORTED_BEFORE_START' }),
        }),
      ]);
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          operationId: 'wv-run-b',
          outcome: 'stopped',
          details: { code: 'ABORTED_BEFORE_START' },
        }),
      ]);

      finishRun(RESULT);
      await writing;
      expect(taken(panelA, 'forge:execute:response')).toHaveLength(1);
    });

    it('stops nothing for a request no operation answers any more', async () => {
      const walking = send(panelA, 'wv-discover-a', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(1));

      await send(panelB, 'wv-stop-b', 'forge:abort', { requestId: 'wv-discover-ended' });

      expect(walks[0].signal?.aborted).toBe(false);
      expect(taken(panelB, 'forge:abort:error')).toEqual([]);
      answerWalk[0](graphOf('Account'));
      await walking;
    });
  });

  describe('a stop that names nothing', () => {
    it('stops the one operation under way', async () => {
      const walking = send(panelA, 'wv-discover-a', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(1));

      await send(panelA, 'wv-stop-a', 'forge:abort');

      expect(walks[0].signal?.aborted).toBe(true);
      answerWalk[0]({ ...graphOf('Account'), nodes: [] });
      await walking;
      expect(taken(panelA, 'forge:discover:error')).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({ code: 'DISCOVERY_STOPPED' }),
        }),
      ]);
    });

    it('is refused with a message, and stops nothing, while several operations are under way', async () => {
      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      const walking = send(panelB, 'wv-discover-b', 'forge:discover', { config: CONFIG });
      await vi.waitFor(() => expect(walks).toHaveLength(1));

      await send(panelB, 'wv-stop-b', 'forge:abort', {});

      expect(walks[0].signal?.aborted).toBe(false);
      expect(orchestrator.abort).not.toHaveBeenCalled();
      expect(registry.getRunning()).toHaveLength(2);
      expect(taken(panelB, 'forge:abort:error')).toEqual([
        expect.objectContaining({
          correlationId: 'wv-stop-b',
          payload: expect.objectContaining({
            code: 'FORGE_STOP_AMBIGUOUS',
            message: expect.stringContaining('2 Forge operations are under way'),
          }),
        }),
      ]);

      answerWalk[0](graphOf('Contact'));
      finishRun(RESULT);
      await Promise.all([walking, run]);
      expect(taken(panelB, 'forge:discover:response')).toHaveLength(1);
      expect(taken(panelA, 'forge:execute:response')).toHaveLength(1);
    });

    it('stops nothing, and tells the executor nothing, when nothing is under way', async () => {
      await send(panelA, 'wv-stop-a', 'forge:abort');

      expect(orchestrator.abort).not.toHaveBeenCalled();
      expect(taken(panelA, 'forge:abort:error')).toEqual([]);
    });
  });

  describe('a run its owner mapping stops before it reads anything', () => {
    it('tells the page the code it was refused under and the words naming the user, records it stopped, and keeps no run', async () => {
      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      const words =
        'Owners given to users the target holds inactive: Former Admin (005000000000002AAA), ' +
        'given the records of 005000000000001AAA. Nothing was read or written.';

      stopRun(new ForgeRunGateError(OWNER_MAP_INACTIVE, words));
      await run;

      const [refused] = taken(panelA, 'forge:execute:error');
      expect(refused?.payload).toMatchObject({ code: OWNER_MAP_INACTIVE, message: words });
      // No stop of the page's gate, which goes back to Review: a hint says it.
      expect(refused?.payload).not.toHaveProperty('gate');
      expect(refused?.payload).not.toHaveProperty('result');
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          outcome: 'stopped',
          details: expect.objectContaining({ code: OWNER_MAP_INACTIVE }),
        }),
      ]);
    });

    /** The target answering a statement of users with `users`, each with its name and whether it is active. */
    function targetUsers(users: Array<{ Id: string; Name: string; IsActive: boolean }>) {
      const asked: string[] = [];
      vi.mocked(getJsforceConnection).mockResolvedValueOnce({
        query: vi.fn(async (soql: string) => {
          asked.push(soql);
          const records = users.filter(({ Id }) => soql.includes(`'${Id}'`));
          return { records, done: true, totalSize: records.length };
        }),
        queryMore: vi.fn(),
      } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
      return asked;
    }

    it('refuses a mapping to an inactive user before the guard is asked or the target read, the executor never handed the run', async () => {
      // Refused by the executor alone, the run had read the target's
      // automation and put its questions to the user first, then said that
      // nothing had been read.
      const asked = targetUsers([
        { Id: '005000000000002AAA', Name: 'Former Admin', IsActive: false },
      ]);

      await send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: { ...CONFIG, ownerMappings: { '005000000000001AAA': '005000000000002AAA' } },
      });

      const [refused] = taken(panelA, 'forge:execute:error');
      expect(refused?.payload).toMatchObject({
        code: OWNER_MAP_INACTIVE,
        message:
          'Owners given to users the target holds inactive: Former Admin (005000000000002AAA), ' +
          'given the records of 005000000000001AAA. The target refuses a record owned by an ' +
          'inactive user, unless the user the run writes as has the Update Records with Inactive ' +
          'Owners permission: that user does not have it. The run will not give those records to ' +
          'the user it writes as instead of the one chosen. Give them to an active user under ' +
          'Owners (Review → Controls, or --owner-map on the command line), reactivate the user in ' +
          'the target, or give the user the run writes as that permission. Nothing was read or ' +
          'written.',
      });
      expect(asked).toEqual([
        "SELECT Id, Name, IsActive FROM User WHERE Id IN ('005000000000002AAA')",
        INACTIVE_OWNER_PERMISSION_SOQL,
      ]);
      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(deps.infraServices?.productionGuard?.check).not.toHaveBeenCalled();
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          outcome: 'stopped',
          details: expect.objectContaining({ code: OWNER_MAP_INACTIVE }),
        }),
      ]);
    });

    it('refuses a mapping to a user the target holds no user of under its own code, and a simulation of it records nothing', async () => {
      targetUsers([]);

      await send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: {
          ...CONFIG,
          dryRun: true,
          ownerMappings: { '005000000000001AAA': '005000000000004AAA' },
        },
      });

      const [refused] = taken(panelA, 'forge:execute:error');
      expect(refused?.payload).toMatchObject({ code: OWNER_MAP_UNKNOWN });
      expect(String(refused?.payload['message'])).toContain(
        'Owners given to users the target does not hold: 005000000000004AAA, given the records ' +
          'of 005000000000001AAA.',
      );
      expect(orchestrator.execute).not.toHaveBeenCalled();
      expect(new AuditTrailStore(store).list().entries).toEqual([]);
    });

    it('hands the executor a mapping to an active user', async () => {
      targetUsers([{ Id: '005000000000003AAA', Name: 'Current Admin', IsActive: true }]);

      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: { ...CONFIG, ownerMappings: { '005000000000001AAA': '005000000000003AAA' } },
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      finishRun(RESULT);
      await run;

      expect(taken(panelA, 'forge:execute:error')).toEqual([]);
    });
  });

  describe('a run whose files its file copier refuses before the first write', () => {
    /*
     * Thrown by the executor of a run that clones no whole org. Told the page
     * as a run that failed, under EXECUTE_ERROR, the refusal was said in
     * English with no hint, on the execution screen, away from the Review
     * where the copy of files is turned off; and the trail recorded a failure
     * the command line records as stopped. The words are the executor's: what
     * a source answers to a lookup it refuses is yet to be read on a real org.
     */
    const REFUSALS = [
      {
        code: 'FILES_UNREAD',
        message:
          'The files of the records to clone could not all be looked up in the source ' +
          '(INVALID_TYPE: sObject type ContentDocumentLink is not supported.). Run it again, or ' +
          'leave the files out. Nothing was written.',
      },
      {
        code: 'FILE_STORAGE_UNREAD',
        message:
          'The file storage the target has left could not be read (Request timed out), so the ' +
          'files could not be checked against it. Nothing was written.',
      },
    ] as const;

    for (const { code, message } of REFUSALS) {
      it(`takes ${code} back to Review as the gate's stop, recorded stopped, and keeps no run`, async () => {
        const run = send(panelA, `wv-run-${code}`, 'forge:execute', {
          graph: graphOf('Account'),
          config: CONFIG,
        });
        await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));

        stopRun(new ForgeFilesRefusedError(message, code));
        await run;

        const [refused] = taken(panelA, 'forge:execute:error');
        expect(refused?.payload).toMatchObject({ code, message, gate: { code } });
        expect(refused?.payload).not.toHaveProperty('result');
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            action: 'forge_execute',
            outcome: 'stopped',
            details: expect.objectContaining({ code }),
          }),
        ]);
      });
    }

    it('takes files that do not fit in the target back to Review with what they take and what is left, in megabytes', async () => {
      // Told the page as a run that failed, the refusal was said in English
      // on the execution screen, with no number the panel could word.
      const run = send(panelA, 'wv-run-exceeded', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));

      const message =
        'The files to copy take 12.5 MB and the target has 3 MB of file storage left. Lower ' +
        'the largest file copied, or leave the files out. Nothing was written.';
      stopRun(
        new ForgeFilesRefusedError(message, 'FILE_STORAGE_EXCEEDED', {
          neededBytes: 12.5 * 1_048_576,
          remainingBytes: 3 * 1_048_576,
        }),
      );
      await run;

      const [refused] = taken(panelA, 'forge:execute:error');
      expect(refused?.payload).toMatchObject({
        code: 'FILE_STORAGE_EXCEEDED',
        message,
        gate: {
          code: 'FILE_STORAGE_EXCEEDED',
          storage: { estimateMB: 12.5, remainingMB: 3, kind: 'files' },
        },
      });
      expect(refused?.payload).not.toHaveProperty('result');
      // Under the code the command line records it with.
      expect(new AuditTrailStore(store).list().entries).toEqual([
        expect.objectContaining({
          action: 'forge_execute',
          outcome: 'stopped',
          details: expect.objectContaining({ code: 'FILE_STORAGE_EXCEEDED' }),
        }),
      ]);
    });
  });

  describe('a stopped run that kept a journal', () => {
    /**
     * A journal on a disk in memory whose run file refuses a second close, as
     * a file on disk does (`closeSync` of a closed descriptor: EBADF).
     */
    function journalRefusingASecondClose(files: Map<string, string>): ForgeRunJournal {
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
        openRunFile: (filePath) => {
          let open = true;
          return {
            size: () => Buffer.byteLength(files.get(filePath) ?? ''),
            append: (text) => void files.set(filePath, (files.get(filePath) ?? '') + text),
            read: (offset, length) =>
              Buffer.from(files.get(filePath) ?? '').subarray(offset, offset + length),
            key: memoryJournalKey(),
            close: () => {
              if (!open) throw new Error('EBADF: bad file descriptor, close');
              open = false;
            },
          };
        },
      });
    }

    it.each([
      [
        'whose only call lost its answer',
        {
          failedCount: 2,
          mayHaveBeenWritten: [{ objectApiName: 'Account', sourceIds: [...SOURCE_IDS] }],
        },
      ],
      [
        'that left an order it set back to Draft so',
        {
          errors: [
            {
              objectApiName: 'Order',
              stage: 'insert' as const,
              failedCount: 1,
              attemptedCount: 1,
              samples: [],
              leftDraft: true,
            },
          ],
        },
      ],
    ])('keeps a run %s, and offers to resume it, though it created nothing', async (_how, left) => {
      const files = new Map<string, string>();
      const journal = journalRefusingASecondClose(files);
      const stop = vi.spyOn(journal, 'stop');
      handler.setForgeOrchestrator(orchestrator, { runJournal: journal });
      const lost = new Error('The target could no longer be written to.');
      keepPartialSummary(lost, { ...NOTHING_CREATED, ...left });

      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      stopRun(lost);
      await run;

      expect(stop).toHaveBeenCalledWith(expect.any(String), 'failure', expect.any(String));
      const [error] = taken(panelA, 'forge:execute:error');
      expect(error.payload.result).toMatchObject({ status: 'failure', resumable: true });
      await send(panelA, 'wv-history', 'forge:history:list', {});
      const [listed] = taken(panelA, 'forge:history:list:response');
      expect(listed.payload.history).toEqual([expect.objectContaining({ resumable: true })]);
    });

    it('keeps no run that left nothing in the target, nor its journal', async () => {
      const files = new Map<string, string>();
      const journal = journalRefusingASecondClose(files);
      handler.setForgeOrchestrator(orchestrator, { runJournal: journal });
      const failed = new Error('The target could no longer be written to.');
      keepPartialSummary(failed, { ...NOTHING_CREATED, failedCount: 2 });

      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      stopRun(failed);
      await run;

      expect(taken(panelA, 'forge:execute:error')[0].payload).not.toHaveProperty('result');
      expect([...files.keys()]).toEqual([]);
    });

    it('ends the run the user stopped, its journal told so, and lets the next run start', async () => {
      // The journal's file was closed as the executor settled, and again as
      // the run ended: on disk the second close threw, and the end of the run
      // stopped there — its journal never told how it ended, and the window
      // kept it as under way, refusing the next run with FORGE_RUNNING.
      const files = new Map<string, string>();
      const journal = journalRefusingASecondClose(files);
      const stop = vi.spyOn(journal, 'stop');
      handler.setForgeOrchestrator(orchestrator, { runJournal: journal });
      orchestrator.abort.mockImplementation(() => stopRun(cancelledAfterTwoAccounts()));

      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));
      // Its journal's lock is held while it writes, as a window holds it, in
      // the test's own folder: never beside a storage path the disk has not.
      const [journalPath = ''] = [...files.keys()];
      expect(windowLocks.holder(journalPath)).toMatchObject({ ranFrom: 'editor' });
      await send(panelA, 'wv-stop-a', 'forge:abort', { requestId: 'wv-run-a' });

      await expect(run).resolves.toBe(true);
      expect(stop).toHaveBeenCalledWith(expect.any(String), 'cancelled', expect.any(String));
      expect(windowLocks.holder(journalPath)).toBeUndefined();

      const next = send(panelA, 'wv-run-b', 'forge:execute', {
        graph: graphOf('Contact'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(2));
      finishRun(RESULT);
      await next;
      expect(taken(panelA, 'forge:execute:error').map((m) => m.payload.code)).not.toContain(
        'FORGE_RUNNING',
      );
      expect(taken(panelA, 'forge:execute:response')).toHaveLength(1);
    });
  });

  describe('the org a run writes to, as a checkpoint of it asks', () => {
    it('says a run writes to its target while it runs and no longer once it ended; a simulation writes to none', async () => {
      expect(handler.isWritingTo('tgt-org')).toBe(false);
      const run = send(panelA, 'wv-run-a', 'forge:execute', {
        graph: graphOf('Account'),
        config: CONFIG,
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(1));

      expect(handler.isWritingTo('tgt-org')).toBe(true);
      expect(handler.isWritingTo('src-org')).toBe(false);
      finishRun(RESULT);
      await run;
      expect(handler.isWritingTo('tgt-org')).toBe(false);

      const simulation = send(panelA, 'wv-run-b', 'forge:execute', {
        graph: graphOf('Contact'),
        config: { ...CONFIG, dryRun: true },
      });
      await vi.waitFor(() => expect(orchestrator.execute).toHaveBeenCalledTimes(2));
      expect(handler.isWritingTo('tgt-org')).toBe(false);
      finishRun(RESULT);
      await simulation;
    });
  });
});
