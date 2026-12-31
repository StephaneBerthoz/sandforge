import { rmSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
  ForgeRemovalPlan,
  ForgeRunVerification,
  ForgeSweepListing,
  ForgeTargetAutomation,
  ForgeUndoResult,
} from '@sandforge/shared';
import {
  forgeRunCountsCreated,
  forgeRunCountsLeft,
  forgeRunLinkedKeptCount,
} from '@sandforge/shared';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import type { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import { ForgeAbortedError, ForgeJournalRefusedError } from '../../modules/forge/forgeAborted.js';
import type { ExecuteOptions, ExecutionSummary } from '../../modules/forge/ForgeExecutor.js';
import { ForgeRunJournal, HISTORY_IDS_BOUND } from '../../modules/forge/ForgeRunJournal.js';
import { memoryRunFile, type ForgeRunStore } from '../../modules/forge/ForgeRunStore.js';
import { runsNotedIn, storageWrittenDirOf } from '../../modules/forge/storageWritten.js';
import { JOBS_SETTLED_FOLDER } from '../../modules/sync/settledJobs.js';
import {
  externalIdKey,
  fingerprintFields,
  jobRowKeys,
  rowFingerprint,
} from '../../modules/forge/ForgeInFlight.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ForgeRemovalPlanStore } from '../../modules/forge/ForgeRemovalPlanStore.js';
import { keepPartialSummary } from '../../modules/forge/interruptedRun.js';
import { forgeRunResult } from '../../modules/forge/runResult.js';
import type {
  RunRecords,
  RunRemovalOptions,
  RunRemovalOutcome,
} from '../../modules/forge/ForgeRunRemoval.js';
import type { SweepInput } from '../../modules/forge/ForgeRunSweep.js';
import type { RunToVerify } from '../../modules/forge/RunVerifier.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { memoryJournalKey } from '../../modules/forge/journalKey.js';
import type { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { windowJournalLocks, type WindowJournalLocks } from '../../test/windowJournalLocks.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(async () => ({
    query: vi.fn(async () => ({ records: [], done: true, totalSize: 0 })),
    queryMore: vi.fn(),
    request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
  })),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

/** What each removal was handed to delete, how, and what it answers. */
const removals: Array<Array<{ objectApiName: string; ids: string[] }>> = [];
const removalOptions: RunRemovalOptions[] = [];
let removalAnswer: (plan: Array<{ objectApiName: string; ids: string[] }>) => RunRemovalOutcome;
vi.mock('../../modules/forge/ForgeRunRemoval.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/forge/ForgeRunRemoval.js')>();
  return {
    ...actual,
    removalOrg: () => ({}),
    removeRunRecords: vi.fn(
      async (
        _org: unknown,
        handed: Array<{ objectApiName: string; ids: string[] }> | RunRecords,
        options: RunRemovalOptions,
      ) => {
        removalOptions.push(options);
        // Read a page at a time, as a removal of a run past the bound is handed them.
        const plan: Array<{ objectApiName: string; ids: string[] }> = [];
        if (actual.isRunRecords(handed)) {
          for (const { objectApiName } of handed.objects) {
            const ids: string[] = [];
            for await (const page of handed.pages(objectApiName)) ids.push(...page);
            plan.push({ objectApiName, ids });
          }
        } else plan.push(...handed);
        removals.push(plan.map(({ objectApiName, ids }) => ({ objectApiName, ids: [...ids] })));
        return removalAnswer(plan);
      },
    ),
  };
});

/** What a removal of `plan` that took `gone` leaves, a page at a time, as a removal says it. */
function leftAfter(
  plan: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  gone: readonly string[],
): RunRemovalOutcome['left'] {
  const taken = new Set(gone);
  return async function* left() {
    for (const { objectApiName, ids } of plan) {
      const still = ids.filter((id) => !taken.has(id));
      if (still.length > 0) yield { objectApiName, ids: still };
    }
  };
}

/** What each verification was asked. */
const verified: RunToVerify[] = [];
vi.mock('../../modules/forge/RunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/forge/RunVerifier.js')>();
  return {
    ...actual,
    verifiedOrg: () => ({}),
    RunVerifier: class {
      verify(run: RunToVerify): Promise<ForgeRunVerification> {
        verified.push(run);
        return Promise.resolve({
          verdict: 'verified',
          verifiedAt: '2026-10-14T12:00:00.000Z',
          attempts: 1,
          objects: [],
        });
      }
    },
  };
});

/** What each list of what a sweep would take was told of its run. */
const sweepsTold: SweepInput[] = [];
vi.mock('../../modules/forge/ForgeRunSweep.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/forge/ForgeRunSweep.js')>();
  return {
    ...actual,
    listSweep: vi.fn(async (_org: unknown, told: SweepInput): Promise<ForgeSweepListing> => {
      sweepsTold.push(told);
      return { looked: [], found: [], unread: [], handWork: [] };
    }),
  };
});

/*
 * A run that maps more records than the history keeps the ids of keeps them
 * in its journal: its summary, its history entry and its removal plan carry
 * its counts, and every reader of its ids — the removal and its
 * confirmation, Verify, a retry, the Id map saved, the record opened — reads
 * them from the journal. One whose journal is gone says so, and offers
 * nothing that needs them.
 */

/** The key of the journals held in memory: what a run of this version prints its rows under. */
const KEY = memoryJournalKey().read();
const TARGET_ORG = '00D000000000001AAA';
/** Records mapped, one past the bound. */
const PAST_THE_BOUND = HISTORY_IDS_BOUND + 1;

/**
 * The most an entry of the history takes once its ids are in the journal, in
 * bytes of JSON: VS Code's global state rewrites the whole history at every
 * change, and is not made for megabytes.
 */
const ENTRY_BYTES = 10_000;

/** A source id and its target id, the `n`-th, of an object's prefix. */
const sourceOf = (prefix: string, n: number): string =>
  `${prefix}S${String(n).padStart(11, '0')}AAA`;
const targetOf = (prefix: string, n: number): string =>
  `${prefix}T${String(n).padStart(11, '0')}AAA`;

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

/** A file name as the platform writes it. */
const at = (filePath: string): string => path.normalize(filePath);

/** A disk in memory under a real journal: each file a journal file the store can write and read. */
function memoryDisk() {
  const files = new Map<string, ReturnType<typeof memoryRunFile>>();
  const fileAt = (filePath: string): ReturnType<typeof memoryRunFile> => {
    let file = files.get(at(filePath));
    if (!file) {
      file = memoryRunFile();
      files.set(at(filePath), file);
    }
    return file;
  };
  const journal = new ForgeRunJournal({
    storagePath: '/storage',
    appendFile: async (filePath, content) => fileAt(filePath).append(content),
    readLines: (filePath) =>
      (async function* lines(): AsyncGenerator<string> {
        for (const line of (files.get(at(filePath))?.text() ?? '').split('\n')) yield line;
      })(),
    mkdir: async () => {},
    rm: async (filePath) => void files.delete(at(filePath)),
    listFiles: async (dirPath) =>
      [...files.keys()]
        .filter((filePath) => path.dirname(filePath) === at(dirPath))
        .map((filePath) => path.basename(filePath)),
    openRunFile: (filePath) => fileAt(filePath),
  });
  return { journal, files };
}

/** The removal plans in memory, as the extension's storage keeps them. */
function memoryPlans(): ForgeRemovalPlanStore {
  let text = '';
  return new ForgeRemovalPlanStore({
    storagePath: '/storage',
    readFile: async () => {
      if (!text) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (_filePath, content) => {
      text = content;
    },
    rename: async () => {},
    mkdir: async () => {},
    listFiles: async () => [],
  });
}

/**
 * What the executor returns of a run that wrote through `store`: past
 * `bound`, the counts and none of the ids, as `ForgeExecutor.summaryOf` does.
 */
function summaryOf(store: ForgeRunStore, bound: number | undefined): ExecutionSummary {
  const created = store.countsByObject().reduce((sum, object) => sum + object.created, 0);
  const counts = {
    successCount: created,
    updatedCount: 0,
    linkedCount: store.countsByObject().reduce((sum, object) => sum + object.linked, 0),
    wouldInsertCount: 0,
    failedCount: 0,
    skippedCount: 0,
    remapCount: store.mappedSize,
    errors: [],
    truncatedObjects: [],
    existingRecords: [],
    remapByObject: store.countsByObject(),
    readByObject: [],
    failedReads: [],
  };
  if (bound !== undefined && store.mappedSize > bound) {
    return {
      ...counts,
      remapTable: {},
      existingSourceIds: [],
      updatedSourceIds: [],
      createdByObject: [],
      remapInJournal: true,
    };
  }
  const remapTable: Record<string, string> = {};
  const byObject = new Map<string, string[]>();
  const existing: string[] = [];
  for (const mapping of store.mappings()) {
    remapTable[mapping.sourceId] = mapping.targetId;
    if (mapping.kind !== 'created') {
      existing.push(mapping.sourceId);
      continue;
    }
    const ids = byObject.get(mapping.objectApiName ?? '') ?? [];
    ids.push(mapping.sourceId);
    byObject.set(mapping.objectApiName ?? '', ids);
  }
  return {
    ...counts,
    remapTable,
    existingSourceIds: existing,
    updatedSourceIds: [],
    createdByObject: [...byObject].map(([objectApiName, sourceIds]) => ({
      objectApiName,
      sourceIds,
    })),
  };
}

/**
 * Write a run through `store`: an account it linked to, an account it
 * created, and `contacts` contacts it created — past the bound unless told
 * fewer.
 */
function writeTheRun(store: ForgeRunStore | undefined, contacts = PAST_THE_BOUND - 1): void {
  if (!store) throw new Error('no store');
  // As the executor has every run keep it: the target's clock, which this machine's agrees with.
  store.orgClock(async () => ({ at: new Date().toISOString(), ahead: 0 }));
  store.beginPart(new Date());
  store.setMapping('existing', sourceOf('001', 0), targetOf('001', 0), 'Account');
  store.setMapping('created', sourceOf('001', 1), targetOf('001', 1), 'Account');
  for (let n = 1; n <= contacts; n++) {
    store.setMapping('created', sourceOf('003', n), targetOf('003', n), 'Contact');
  }
}

type Execute = (
  graph: ForgeGraph,
  config: ForgeConfig,
  options?: Pick<ExecuteOptions, 'beforeWrite' | 'stream' | 'writtenBefore'>,
) => Promise<ForgeExecutionResult>;

/** A run that writes `contacts` contacts and ends, its result built as the orchestrator builds it. */
const endsAfter =
  (contacts?: number): Execute =>
  async (graph, _config, options) => {
    const store = options?.stream?.store;
    writeTheRun(store, contacts);
    if (!store) throw new Error('no store');
    return forgeRunResult(summaryOf(store, options?.stream?.summaryBound), graph, {
      startedAt: Date.now(),
      status: 'success',
    });
  };

/** A run that writes past the bound and ends. */
const endsPastTheBound: Execute = endsAfter();

describe('a run whose ids are in its journal', () => {
  let deps: HandlerDeps;
  let configStore: ConfigStore;
  let disk: ReturnType<typeof memoryDisk>;
  let plans: ForgeRemovalPlanStore;
  let saved: string[];
  let execute: ReturnType<typeof vi.fn>;
  let handler: ForgeHandler;
  /** A window of the editor opened on the same storage: a handler of its own. */
  let windowOpened: () => ForgeHandler;
  /** The journals' locks, each window a process of its own, gone once the next one opens. */
  let locks: WindowJournalLocks;
  /** What reads the target's automation on the objects it is given. */
  const readAutomation = vi.fn(async (_orgId: string, _objects: string[]) => QUIET);

  beforeEach(() => {
    locks = windowJournalLocks();
    removals.length = 0;
    removalOptions.length = 0;
    verified.length = 0;
    sweepsTold.length = 0;
    readAutomation.mockClear();
    removalAnswer = (plan) => ({
      objects: plan.map(({ objectApiName, ids }) => ({
        objectApiName,
        planned: ids.length,
        deleted: ids.length,
        alreadyGone: 0,
        keptChanged: 0,
        keptDependents: 0,
        refused: 0,
        heldBy: [],
        unchecked: [],
        reasons: [],
      })),
      cancelled: false,
      gone: plan.flatMap(({ ids }) => ids),
      left: leftAfter(
        plan,
        plan.flatMap(({ ids }) => ids),
      ),
      stamps: {},
    });
    disk = memoryDisk();
    plans = memoryPlans();
    saved = [];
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
            ? { orgType: 'Sandbox', alias: 'DEV', orgId: TARGET_ORG }
            : { orgType: 'Sandbox', alias: 'UAT', orgId: '00D000000000009AAA' },
        ),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      services: {
        getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
      } as unknown as HandlerDeps['services'],
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    const saveDialog = {
      saveStream: async <T>(
        _name: string,
        write: (append: (text: string) => Promise<void>) => Promise<T>,
      ) => {
        const pieces: string[] = [];
        const result = await write(async (text) => void pieces.push(text));
        saved.push(pieces.join(''));
        return { status: 'saved' as const, path: '/picked/id-map.csv', result };
      },
    } as unknown as SaveDialogAdapter;
    execute = vi.fn(endsPastTheBound);
    windowOpened = (): ForgeHandler => {
      const opened = new ForgeHandler(deps, undefined, saveDialog);
      opened.setForgeOrchestrator(
        {
          execute,
          on: vi.fn().mockReturnValue(vi.fn()),
          abort: vi.fn(),
          pause: vi.fn(),
          resume: vi.fn(),
          clearDiscoveryCache: vi.fn(),
        } as unknown as ForgeOrchestrator,
        {
          targetAutomation: {
            readForGraph: vi.fn(async () => QUIET),
            read: readAutomation,
          } as unknown as TargetAutomationReader,
          runJournal: disk.journal,
          removalPlans: plans,
          journalLocks: locks.opened(),
        },
      );
      return opened;
    };
    handler = windowOpened();
  });
  afterEach(() => locks.dispose());

  function send(id: string, type: string, payload: unknown): Promise<boolean> {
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

  function answerTo(id: string, type: string): Record<string, unknown> | undefined {
    return posted(type).find((m) => m.correlationId === id)?.payload;
  }

  const stored = (): ForgeExecutionResult[] =>
    configStore.get<ForgeExecutionResult[]>('forge:history') ?? [];

  async function listed(): Promise<{
    history: ForgeExecutionResult[];
    olderRuns?: ForgeRemovalPlan[];
  }> {
    const id = `wv-history-${posted('forge:history:list:response').length}`;
    await send(id, 'forge:history:list', {});
    return answerTo(id, 'forge:history:list:response') as {
      history: ForgeExecutionResult[];
      olderRuns?: ForgeRemovalPlan[];
    };
  }

  /** The run past the bound, ended: its entry in the history. */
  async function runPastTheBound(): Promise<ForgeExecutionResult> {
    await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
    const entry = stored()[0];
    if (!entry) throw new Error('no entry');
    return entry;
  }

  /** Remove the journal and what lies beside it, as a user clearing the extension's storage would. */
  function dropTheJournal(): void {
    for (const file of [...disk.files.keys()]) {
      if (file.includes('forge-runs')) disk.files.delete(file);
    }
  }

  it('keeps the counts in the history and the ids in the journal, which it names and keeps', async () => {
    const entry = await runPastTheBound();

    const [, , options] = execute.mock.calls[0] as Parameters<Execute>;
    expect(options?.stream?.summaryBound).toBe(HISTORY_IDS_BOUND);
    expect(entry).toMatchObject({
      remapInJournal: true,
      journalId: expect.stringMatching(/^forge-run-/),
      journalPart: 0,
      idRemapCount: PAST_THE_BOUND + 1,
      createdCount: PAST_THE_BOUND,
      idRemapTable: {},
      idRemapCreated: [],
    });
    // A few KB, what globalState rewrites, whatever the run's size.
    expect(Buffer.byteLength(JSON.stringify(configStore.get('forge:history')))).toBeLessThan(
      ENTRY_BYTES,
    );
    // The journal stays, ended: its run is not one to take up.
    expect(await disk.journal.lastEnd(entry.journalId ?? '')).toMatchObject({ status: 'success' });
    const { history } = await listed();
    expect(history[0]).not.toHaveProperty('journalGone');
    expect(history[0]).not.toHaveProperty('resumable');
  });

  it('notes, as it begins to write, the journal a removal from a terminal knows it by', async () => {
    const target = '00D000000000061AAA';
    vi.mocked(deps.orgManager.getOrg).mockImplementation(
      (id) => ({ orgType: 'Sandbox', alias: id, orgId: id }) as never,
    );
    const ends = endsAfter(1);
    execute.mockImplementationOnce(async (graph, config, options) => {
      await options?.beforeWrite?.({
        objects: [{ objectApiName: 'Account', rows: [{ Id: sourceOf('001', 1), Name: 'Acme' }] }],
        dryRun: false,
      });
      return ends(graph, config, options);
    });

    await send('wv-noted', 'forge:execute', {
      graph: GRAPH,
      config: { ...CONFIG, targetOrgId: target },
    });

    const [, , options] = execute.mock.calls[0] as Parameters<Execute>;
    expect(options?.stream?.store).toBeDefined();
    expect(runsNotedIn(target)).toEqual([
      expect.objectContaining({
        action: 'forge_execute',
        id: expect.stringMatching(/^forge-run-\d+$/) as string,
      }),
    ]);
  });

  it('keeps a run of 200 000 records in the history by its counts alone, and its removal still finds every record it created, read from the journal', async () => {
    const contacts = 200_000 - 2;
    execute.mockImplementation(endsAfter(contacts));

    const entry = await runPastTheBound();

    expect(entry).toMatchObject({
      remapInJournal: true,
      idRemapCount: 200_000,
      createdCount: contacts + 1,
      idRemapTable: {},
      idRemapExisting: [],
      idRemapCreated: [],
    });
    expect(Buffer.byteLength(JSON.stringify(stored()[0]))).toBeLessThan(ENTRY_BYTES);

    await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

    const plan = removals[0] ?? [];
    expect(plan.map((object) => object.objectApiName)).toEqual(['Contact', 'Account']);
    expect(plan[0]?.ids).toHaveLength(contacts);
    expect(new Set(plan[0]?.ids).size).toBe(contacts);
    expect(plan[0]?.ids[0]).toBe(targetOf('003', contacts));
    expect(plan[0]?.ids[contacts - 1]).toBe(targetOf('003', 1));
    // The account it linked to is never the run's to remove.
    expect(plan[1]?.ids).toEqual([targetOf('001', 1)]);
  });

  it('keeps in its journal, not in the history, the ids of a run of a few thousand records', async () => {
    // Under the command line's bound of 50 000, a run of 20 000 records put
    // more than a MB of ids into its entry, and the history keeps twenty.
    execute.mockImplementation(endsAfter(20_000));

    const entry = await runPastTheBound();

    expect(entry).toMatchObject({
      remapInJournal: true,
      journalId: expect.stringMatching(/^forge-run-/),
      idRemapCount: 20_002,
      idRemapTable: {},
    });
    expect(Buffer.byteLength(JSON.stringify(configStore.get('forge:history')))).toBeLessThan(
      ENTRY_BYTES,
    );
    expect(await disk.journal.lastEnd(entry.journalId ?? '')).toMatchObject({ status: 'success' });
  });

  it('keeps a small run as it was: its ids in the history, its journal gone, its removal read from the entry', async () => {
    execute.mockImplementation(endsAfter(3));

    const entry = await runPastTheBound();

    expect(entry).not.toHaveProperty('remapInJournal');
    expect(entry).not.toHaveProperty('journalId');
    expect(Object.keys(entry.idRemapTable ?? {})).toHaveLength(5);
    expect(entry.idRemapExisting).toEqual([sourceOf('001', 0)]);
    expect(entry.idRemapCreated).toEqual([
      { objectApiName: 'Account', sourceIds: [sourceOf('001', 1)] },
      {
        objectApiName: 'Contact',
        sourceIds: [sourceOf('003', 1), sourceOf('003', 2), sourceOf('003', 3)],
      },
    ]);
    expect([...disk.files.keys()].filter((file) => file.includes('forge-runs'))).toEqual([]);

    await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

    expect(removals).toEqual([
      [
        {
          objectApiName: 'Contact',
          ids: [targetOf('003', 3), targetOf('003', 2), targetOf('003', 1)],
        },
        { objectApiName: 'Account', ids: [targetOf('001', 1)] },
      ],
    ]);
  });

  it('removes what the run created, read from its journal', async () => {
    const entry = await runPastTheBound();

    await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

    expect(removals).toHaveLength(1);
    const plan = removals[0] ?? [];
    expect(plan.map((object) => object.objectApiName)).toEqual(['Contact', 'Account']);
    expect(plan[0]?.ids).toHaveLength(PAST_THE_BOUND - 1);
    expect(plan[0]?.ids[0]).toBe(targetOf('003', PAST_THE_BOUND - 1));
    // The account it linked to is never the run's to remove.
    expect(plan[1]?.ids).toEqual([targetOf('001', 1)]);
    expect(answerTo('wv-undo', 'forge:undo:response')).toMatchObject({
      result: { status: 'success' },
    });
  });

  it('keeps what a removal left beside the journal, counts it on the entry, and takes that alone next', async () => {
    const entry = await runPastTheBound();
    // The org refuses three of the contacts.
    const refused = new Set([targetOf('003', 1), targetOf('003', 2), targetOf('003', 3)]);
    removalAnswer = (plan) => ({
      objects: plan.map(({ objectApiName, ids }) => ({
        objectApiName,
        planned: ids.length,
        deleted: ids.filter((id) => !refused.has(id)).length,
        alreadyGone: 0,
        keptChanged: 0,
        keptDependents: 0,
        refused: ids.filter((id) => refused.has(id)).length,
        heldBy: [],
        unchecked: [],
        reasons: [],
      })),
      cancelled: false,
      gone: plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
      left: leftAfter(
        plan,
        plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
      ),
      stamps: {},
    });

    await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

    const marked = stored()[0];
    expect(marked?.removalLeft).toBeUndefined();
    expect(marked?.removalLeftByObject).toEqual([{ objectApiName: 'Contact', count: 3 }]);
    expect(JSON.stringify(configStore.get('forge:history')).length).toBeLessThan(10_000);

    refused.clear();
    await send('wv-undo-again', 'forge:undo', { forgeId: entry.forgeId });
    expect(removals[1]).toEqual([
      {
        objectApiName: 'Contact',
        ids: [targetOf('003', 3), targetOf('003', 2), targetOf('003', 1)],
      },
    ]);
  });

  it('keeps what a removal stamped beside the journal, not on the entry, and tells the next removal and Verify', async () => {
    const entry = await runPastTheBound();
    const stamped = { [targetOf('001', 1)]: '2026-10-14T12:00:05.000+0000' };
    const refused = new Set([targetOf('001', 1)]);
    removalAnswer = (plan) => ({
      objects: plan.map(({ objectApiName, ids }) => ({
        objectApiName,
        planned: ids.length,
        deleted: ids.filter((id) => !refused.has(id)).length,
        alreadyGone: 0,
        keptChanged: 0,
        keptDependents: 0,
        refused: ids.filter((id) => refused.has(id)).length,
        heldBy: [],
        unchecked: [],
        reasons: [],
      })),
      cancelled: false,
      gone: plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
      left: leftAfter(
        plan,
        plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
      ),
      stamps: stamped,
    });

    await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

    expect(stored()[0]).not.toHaveProperty('removalStamps');
    expect(await disk.journal.stampsOf(entry.journalId ?? '', 0)).toEqual(stamped);

    await send('wv-verify', 'forge:verify:request', { forgeId: entry.forgeId });
    expect(verified[0]?.removalStamps).toEqual(stamped);

    refused.clear();
    await send('wv-undo-again', 'forge:undo', { forgeId: entry.forgeId });
    expect(removalOptions[1]?.removalStamps).toEqual(stamped);
    expect(removals[1]).toEqual([{ objectApiName: 'Account', ids: [targetOf('001', 1)] }]);
  });

  it('verifies what the run created, its lookups read against every id the journal holds', async () => {
    const entry = await runPastTheBound();

    await send('wv-verify', 'forge:verify:request', { forgeId: entry.forgeId });

    expect(verified).toHaveLength(1);
    const run = verified[0];
    expect(run?.records.map((object) => [object.objectApiName, object.ids.length])).toEqual([
      ['Contact', PAST_THE_BOUND - 1],
      ['Account', 1],
    ]);
    expect(Object.keys(run?.remapTable ?? {})).toHaveLength(PAST_THE_BOUND + 1);
    expect(answerTo('wv-verify', 'forge:verify:response')).toBeDefined();
  });

  it('verifies a run past the bound with the records the platform wrote with its own, read from its journal', async () => {
    // The contact the platform wrote with a person account the run created,
    // which the run links to: counted as one more created during the run, a
    // clone of the whole org of ten such contacts was verified partial.
    execute.mockImplementation(async (graph: ForgeGraph, _config: ForgeConfig, options) => {
      const stream = (options as ExecuteOptions | undefined)?.stream;
      const store = stream?.store;
      writeTheRun(store);
      if (!store) throw new Error('no store');
      const contact = sourceOf('003', PAST_THE_BOUND);
      store.setMapping('existing', contact, targetOf('003', PAST_THE_BOUND), 'Contact');
      store.withTheirRecord(contact);
      return forgeRunResult(summaryOf(store, stream?.summaryBound), graph, {
        startedAt: Date.now(),
        status: 'success',
      });
    });
    const entry = await runPastTheBound();
    expect(entry).toMatchObject({ remapInJournal: true });
    expect(entry.idRemapWithTheirRecord).toBeUndefined();

    await send('wv-verify', 'forge:verify:request', { forgeId: entry.forgeId });

    const run = verified[0];
    expect(run?.withTheirRecord).toEqual([sourceOf('003', PAST_THE_BOUND)]);
    expect(run?.remapTable[sourceOf('003', PAST_THE_BOUND)]).toBe(targetOf('003', PAST_THE_BOUND));
    // Never among the records the run created.
    expect(run?.records.flatMap((object) => object.ids)).not.toContain(
      targetOf('003', PAST_THE_BOUND),
    );
  });

  it('retries against what the journal says the run wrote', async () => {
    const entry = await runPastTheBound();
    execute.mockImplementation(async () => ({ ...entry, forgeId: 'forge-retry' }));

    await send('wv-retry', 'forge:execute', {
      graph: GRAPH,
      config: CONFIG,
      retryOf: entry.forgeId,
    });

    const [, , options] = execute.mock.calls[1] as Parameters<Execute>;
    expect(Object.keys(options?.writtenBefore ?? {})).toHaveLength(PAST_THE_BOUND + 1);
    expect(options?.writtenBefore?.[sourceOf('003', 7)]).toBe(targetOf('003', 7));
  });

  it('hands the retry the rows its journal says the run was to write and did not', async () => {
    const wrote = endsAfter();
    execute.mockImplementation(async (graph, config, options) => {
      options?.stream?.store?.owesRows('Case', [sourceOf('500', 1), sourceOf('500', 2)]);
      return wrote(graph, config, options);
    });
    const entry = await runPastTheBound();
    expect(entry).not.toHaveProperty('rowsLeft');
    execute.mockImplementation(async () => ({ ...entry, forgeId: 'forge-retry' }));

    await send('wv-retry', 'forge:execute', {
      graph: GRAPH,
      config: CONFIG,
      retryOf: entry.forgeId,
    });

    const [, , options] = execute.mock.calls[1] as unknown as [
      unknown,
      unknown,
      Pick<ExecuteOptions, 'retried'>,
    ];
    expect(options.retried?.rowsLeft).toEqual([
      { objectApiName: 'Case', sourceIds: [sourceOf('500', 1), sourceOf('500', 2)] },
    ]);
  });

  it('saves its Id map from the journal, a line per record, as the results page writes one', async () => {
    const entry = await runPastTheBound();

    await send('wv-export', 'forge:export-ids:request', { forgeId: entry.forgeId });

    expect(answerTo('wv-export', 'forge:export-ids:response')).toEqual({
      status: 'saved',
      path: '/picked/id-map.csv',
      rows: PAST_THE_BOUND + 1,
    });
    const lines = (saved[0] ?? '').split('\n');
    expect(lines[0]).toBe('"Object","Source Id","Target Id","Outcome"');
    expect(lines).toHaveLength(PAST_THE_BOUND + 2);
    expect(lines).toContain(
      `"Account","${sourceOf('001', 0)}","${targetOf('001', 0)}","linked to existing"`,
    );
    expect(lines).toContain(`"Contact","${sourceOf('003', 5)}","${targetOf('003', 5)}","created"`);
  });

  it('keeps a run past the bound that stopped, with its journal, to remove and take up', async () => {
    execute.mockImplementation(async (graph: ForgeGraph, _config: ForgeConfig, options) => {
      const store = (options as ExecuteOptions | undefined)?.stream?.store;
      writeTheRun(store);
      if (!store) throw new Error('no store');
      const error = new ForgeAbortedError('Forge execution was aborted by user request.');
      keepPartialSummary(error, summaryOf(store, (options as ExecuteOptions).stream?.summaryBound));
      void graph;
      throw error;
    });

    await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

    const entry = stored()[0];
    expect(entry).toMatchObject({ cancelled: true, remapInJournal: true, journalPart: 0 });
    expect((await listed()).history[0]).toMatchObject({ resumable: true });
    await send('wv-undo', 'forge:undo', { forgeId: entry?.forgeId });
    expect(removals[0]?.[0]?.ids).toHaveLength(PAST_THE_BOUND - 1);
  });

  it('keeps it removable once the history drops it, from a plan that names the journal and holds no id', async () => {
    const entry = await runPastTheBound();
    // The history let it go: it keeps the last twenty runs.
    configStore.set('forge:history', [], 'forge');
    const kept = await plans.get(entry.forgeId);
    expect(kept).toMatchObject({
      objects: [],
      inJournal: {
        journalId: entry.journalId,
        part: 0,
        left: [
          { objectApiName: 'Contact', count: PAST_THE_BOUND - 1 },
          { objectApiName: 'Account', count: 1 },
        ],
      },
    });
    expect(JSON.stringify(kept).length).toBeLessThan(2_000);
    expect((await listed()).olderRuns?.map((plan) => plan.forgeId)).toEqual([entry.forgeId]);

    await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

    expect(removals[0]?.map((object) => object.ids.length)).toEqual([PAST_THE_BOUND - 1, 1]);
  });

  it('says its journal is gone, and offers nothing that needs its ids', async () => {
    const entry = await runPastTheBound();
    dropTheJournal();

    const { history } = await listed();
    expect(history[0]).toMatchObject({ forgeId: entry.forgeId, journalGone: true });
    expect(stored()[0]).not.toHaveProperty('journalGone');

    await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });
    await send('wv-verify', 'forge:verify:request', { forgeId: entry.forgeId });
    await send('wv-export', 'forge:export-ids:request', { forgeId: entry.forgeId });
    await send('wv-retry', 'forge:execute', {
      graph: GRAPH,
      config: CONFIG,
      retryOf: entry.forgeId,
    });

    expect(removals).toEqual([]);
    expect(verified).toEqual([]);
    expect(saved).toEqual([]);
    // What still takes its records back is named: no removal from here does.
    expect(answerTo('wv-undo', 'forge:undo:error')).toMatchObject({
      code: 'JOURNAL_GONE',
      message: expect.stringMatching(
        /checkpoint taken before the run .*Checkpoints → Rewind….*DataOps → Emptying → Empty objects deletes every record of its objects/,
      ),
    });
    expect(answerTo('wv-verify', 'forge:verify:error')).toMatchObject({
      code: 'VERIFY_JOURNAL_GONE',
    });
    expect(answerTo('wv-export', 'forge:export-ids:error')).toMatchObject({ code: 'JOURNAL_GONE' });
    expect(answerTo('wv-retry', 'forge:execute:error')).toMatchObject({
      code: 'JOURNAL_GONE',
      message: expect.stringContaining('journal, which is gone'),
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('drops the journal of a run that ended once neither the history nor a plan names it', async () => {
    const entry = await runPastTheBound();
    const file = at(`/storage/forge-runs/${entry.journalId ?? ''}.ndjson`);
    expect(disk.files.has(file)).toBe(true);

    configStore.set('forge:history', [], 'forge');
    await plans.update(entry.forgeId, () => undefined);
    await listed();

    expect(disk.files.has(file)).toBe(false);
  });

  describe('a window closed as the run answered', () => {
    /**
     * What a window opened on the same storage lists, read as the run's
     * answer is posted: closed then, the window that answered ends nothing
     * after it.
     */
    function listedWhenAnswered(type: string): () => Promise<ForgeExecutionResult[]> {
      let journals: Array<[string, string]> = [];
      vi.mocked(deps.broker.postToWebview).mockImplementation((message) => {
        if ((message as BaseMessage).type !== type) return;
        journals = [...disk.files]
          .filter(([file]) => file.includes('forge-runs'))
          .map(([file, content]) => [file, content.text()]);
      });
      return async () => {
        // Only what was on disk when the answer went: the rest never happened.
        disk.files.clear();
        for (const [file, text] of journals) disk.files.set(file, memoryRunFile(text));
        handler = windowOpened();
        return (await listed()).history;
      };
    }

    it('lists the run once, as it ended, not a second time as interrupted', async () => {
      // Seen live: a run's entry, and beside it an entry "-1", interrupted,
      // created 1 200, for the records the first already held.
      execute.mockImplementation(endsAfter(3));
      const nextWindow = listedWhenAnswered('forge:execute:response');

      await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

      const history = await nextWindow();
      expect(history).toHaveLength(1);
      expect(history[0]).not.toHaveProperty('interrupted');
    });

    it('counts on the entry of a run past the bound it stopped the rows linked to an account the run created, which go with it', async () => {
      // Refused as a copy of the account the run had just written, and linked
      // to it: said to stay as a record the target held, it went with the run.
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store);
        store?.setMapping('existing', sourceOf('001', 2), targetOf('001', 1), 'Account');
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();

      const entry = (await listed()).history[0];
      expect(entry).toMatchObject({
        interrupted: true,
        remapInJournal: true,
        linkedExistingCount: 2,
        linkedToCreatedCount: 1,
      });
      // The account the target held stays; the run's own goes.
      expect(forgeRunLinkedKeptCount(entry)).toBe(1);
    });

    it('counts on the entry of a run past the bound it stopped the rows the platform wrote with a record the run created, which go with it, as the command line does', async () => {
      // The contact of a person account the run created, written by the
      // platform with it and linked to: the entry said it would stay.
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store);
        store?.setMapping(
          'existing',
          sourceOf('003', PAST_THE_BOUND),
          targetOf('003', 0),
          'Contact',
        );
        store?.withTheirRecord(sourceOf('003', PAST_THE_BOUND));
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();

      const entry = (await listed()).history[0];
      expect(entry).toMatchObject({
        interrupted: true,
        remapInJournal: true,
        linkedExistingCount: 2,
        withTheirRecordCount: 1,
      });
      // The account the target held stays; the contact goes with its account.
      expect(forgeRunLinkedKeptCount(entry)).toBe(1);
    });

    it('counts on the entry of a run it stopped the rows the platform wrote with a record the run created apart from those the target held, as the entry of a run that ended does', async () => {
      // The relation the platform wrote for the who of an event the run had
      // inserted, linked to: Results said it on "Linked to existing", with
      // the records the target held, where a run that ended has a card of
      // its own for them.
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store, 2);
        store?.setMapping('existing', sourceOf('0RE', 1), targetOf('0RE', 1), 'EventRelation');
        store?.writtenByThePlatform('EventRelation', 1);
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();

      const entry = (await listed()).history[0];
      expect(entry).toMatchObject({
        interrupted: true,
        linkedExistingCount: 2,
        writtenByThePlatformCount: 1,
      });
    });

    it('names on the entry of a run under the bound it stopped the rows the platform wrote with a record the run created, which go with it', async () => {
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store, 2);
        store?.setMapping('existing', sourceOf('003', 9), targetOf('003', 0), 'Contact');
        store?.withTheirRecord(sourceOf('003', 9));
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();

      const entry = (await listed()).history[0];
      expect(entry).toMatchObject({
        interrupted: true,
        idRemapWithTheirRecord: [sourceOf('003', 9)],
      });
      expect(entry).not.toHaveProperty('remapInJournal');
      expect(forgeRunLinkedKeptCount(entry)).toBe(1);
    });

    it('counts on the entry of a part that took the run up the rows linked to an account an earlier part created, as the run counts them', async () => {
      // The first part created the account; the part that took the run up
      // had a row refused as its copy, linked to it. Counted on the last
      // part's creations alone, the entry said the run's own account was a
      // record the target held before the run.
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store, 2);
        store?.beginPart(new Date());
        store?.setMapping('created', sourceOf('003', 3), targetOf('003', 3), 'Contact');
        store?.setMapping('existing', sourceOf('001', 2), targetOf('001', 1), 'Account');
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();

      const entry = (await listed()).history[0];
      expect(entry).toMatchObject({
        interrupted: true,
        linkedExistingCount: 1,
        linkedToCreatedCount: 1,
      });
    });

    it('lists a run that stopped once, to take up, not a second time as interrupted', async () => {
      execute.mockImplementation(async (graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store, 3);
        if (!store) throw new Error('no store');
        const error = new ForgeAbortedError('Forge execution was aborted by user request.');
        keepPartialSummary(error, summaryOf(store, undefined));
        void graph;
        throw error;
      });
      const nextWindow = listedWhenAnswered('forge:execute:error');

      await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

      const history = await nextWindow();
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ cancelled: true, resumable: true });
      expect(history[0]).not.toHaveProperty('interrupted');
    });
  });

  it('lists a run its disk stopped once while the disk stays full, and to take up once it has room', async () => {
    const full = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    const noRoom = vi.spyOn(disk.journal, 'stop').mockRejectedValue(full);
    execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
      const store = (options as ExecuteOptions | undefined)?.stream?.store;
      writeTheRun(store, 3);
      const error = new ForgeJournalRefusedError('ENOSPC: no space left on device, write');
      keepPartialSummary(error, summaryOf(store!, undefined));
      throw error;
    });
    await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });

    // Each listing added it once more, as a run a closed window had stopped.
    for (let listing = 0; listing < 2; listing++) {
      const { history } = await listed();
      expect(history).toHaveLength(1);
      expect(history[0]).not.toHaveProperty('interrupted');
      expect(history[0]).not.toHaveProperty('resumable');
    }

    noRoom.mockRestore();
    const { history } = await listed();
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ status: 'partial', resumable: true });
  });

  describe('removed once its window closed while an insert call was under way', () => {
    /** The contact the call sent, as it sent it and as the target holds it once written. */
    const SENT = { LastName: 'Marked', Email: 'marked@example.com.invalid' };
    const USER = '005000000000001AAA';
    const IN_FLIGHT = sourceOf('003', 900_001);
    const FOUND = targetOf('003', 900_001);
    /** What the target answers the read of the records the run's user created. */
    let held: Array<Record<string, unknown>>;
    /** Why the target cannot be reached, when it cannot. */
    let unreachable: string | undefined;
    /** When the target created each record, by its id. */
    const [FIRST, LAST_ANSWERED, LAST] = [1_000, 180_000, 270_000].map(
      (after) => new Date(Date.now() + after),
    ) as [Date, Date, Date];
    const createdAt = new Map([
      [targetOf('001', 1), FIRST.toISOString()],
      [targetOf('003', 3), LAST_ANSWERED.toISOString()],
      [FOUND, LAST.toISOString()],
    ]);

    beforeEach(() => {
      held = [];
      sentAt = longAgo();
      unreachable = undefined;
      vi.mocked(getJsforceConnection).mockImplementation(async () => {
        if (unreachable) throw new Error(unreachable);
        return {
          query: vi.fn(async (soql: string) => {
            if (soql.includes('WHERE CreatedById = ')) {
              // Created as the call that sent them went, unless said otherwise.
              const saved = new Date(sentAt.getTime() + 1_000).toISOString();
              return {
                records: held.map((record) => ({ CreatedDate: saved, ...record })),
                done: true,
                totalSize: held.length,
              };
            }
            const dated = /^SELECT CreatedDate FROM \w+ WHERE Id = '(\w+)'$/.exec(soql);
            const at = dated ? createdAt.get(dated[1]) : undefined;
            return at
              ? { records: [{ CreatedDate: at }], done: true, totalSize: 1 }
              : { records: [], done: true, totalSize: 0 };
          }),
          queryMore: vi.fn(),
          identity: vi.fn(async () => ({ user_id: USER })),
          request: vi.fn(async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } })),
          describe: vi.fn(async () => ({ fields: [{ name: 'LastName', type: 'string' }] })),
        } as never;
      });
    });

    /** When the call the window closed during went. */
    let sentAt: Date;
    const MINUTE = 60_000;
    /** Eleven minutes ago: no org is still running a call sent then. */
    const longAgo = (): Date => new Date(Date.now() - 11 * 60_000);

    /**
     * The run writes `contacts` contacts, keeps the call of one more as it
     * goes, and its window closes before the call's answer; the window opened
     * again lists it, interrupted. The call went at `went`.
     */
    async function closedDuringTheCall(
      contacts: number,
      went = longAgo(),
    ): Promise<ForgeExecutionResult> {
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store, contacts);
        const fields = fingerprintFields([SENT]);
        const row = { sourceId: IN_FLIGHT, fingerprint: rowFingerprint(SENT, fields, KEY) };
        sentAt = went;
        store?.sent('Contact', fields, [row], sentAt);
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();
      const { history } = await listed();
      const entry = history[0];
      expect(entry).toMatchObject({ interrupted: true });
      return entry;
    }

    it('keeps a run its window closed on that had only filled relations the target held, for its removal to empty', async () => {
      const relation = { id: sourceOf('07k', 1), fields: ['Roles'] };
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        store?.filled([relation]);
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();

      const { history } = await listed();

      expect(history[0]).toMatchObject({
        interrupted: true,
        createdCount: 0,
        directRelations: { filled: { records: 1, relations: [relation] } },
      });
    });

    it('removes with the run the record the target holds of the call, which its journal did not name', async () => {
      const entry = await closedDuringTheCall(3);
      expect(entry.remapInJournal).toBeUndefined();
      held = [{ Id: FOUND, ...SENT }];

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      const contacts = removals[0]?.find((object) => object.objectApiName === 'Contact')?.ids;
      expect(contacts).toHaveLength(4);
      expect(contacts).toContain(FOUND);
      const result = answerTo('wv-undo', 'forge:undo:response')?.result as ForgeUndoResult;
      expect(result).not.toHaveProperty('mayHaveBeenWritten');
      // The page says what became of the call: the log alone did.
      expect(result.notices).toMatchObject([
        { code: 'actNotes.calls.lookedFor', params: { count: 1 } },
        { code: 'actNotes.calls.foundRemoval', params: { each: '1 Contact' } },
      ]);
      // The history takes it in, and the plan kept of the run too.
      expect(stored()[0]).toMatchObject({ createdCount: 5 });
      expect(stored()[0]?.idRemapTable?.[IN_FLIGHT]).toBe(FOUND);
    });

    it('removes with the run the record an upsert call under way created, found by its external id, and leaves the one it wrote over', async () => {
      const created = { ...SENT, Ext__c: 'EXT-1' };
      const wroteOver = { ...SENT, LastName: 'Held', Ext__c: 'EXT-2' };
      const OVER = sourceOf('003', 900_002);
      execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store, 3);
        const fields = fingerprintFields([created, wroteOver]);
        store?.sent(
          'Contact',
          fields,
          [
            {
              sourceId: IN_FLIGHT,
              fingerprint: rowFingerprint(created, fields, KEY),
              externalKey: externalIdKey(created, 'Ext__c', KEY),
            },
            {
              sourceId: OVER,
              fingerprint: rowFingerprint(wroteOver, fields, KEY),
              externalKey: externalIdKey(wroteOver, 'Ext__c', KEY),
            },
          ],
          longAgo(),
          'Ext__c',
        );
        return new Promise<ForgeExecutionResult>(() => {});
      });
      void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      await vi.waitFor(() => expect(execute).toHaveBeenCalled());
      handler = windowOpened();
      const entry = (await listed()).history[0];
      // The upsert created one contact in the window; the other it wrote over
      // was the target's before the run, and is not among its records.
      held = [{ Id: FOUND, ...created, Ext__c: 'ext-1' }];

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      const contacts = removals[0]?.find((object) => object.objectApiName === 'Contact')?.ids;
      expect(contacts).toHaveLength(4);
      expect(contacts).toContain(FOUND);
      const result = answerTo('wv-undo', 'forge:undo:response')?.result;
      expect(result).not.toHaveProperty('mayHaveBeenWritten');
      expect(result).not.toHaveProperty('notLookedFor');
      expect(stored()[0]?.idRemapTable?.[IN_FLIGHT]).toBe(FOUND);
      expect(stored()[0]?.idRemapTable?.[OVER]).toBeUndefined();
    });

    it('leaves the record another clone of the history created meanwhile, the call having written nothing', async () => {
      const entry = await closedDuringTheCall(3);
      held = [{ Id: FOUND, ...SENT }];
      const other = {
        ...entry,
        forgeId: 'forge-again',
        journalId: 'journal-again',
        status: 'success',
        idRemapTable: { [IN_FLIGHT]: FOUND },
        idRemapExisting: [],
        idRemapCreated: [{ objectApiName: 'Contact', sourceIds: [IN_FLIGHT] }],
        writtenBetween: {
          first: new Date(sentAt.getTime() + MINUTE).toISOString(),
          last: new Date(sentAt.getTime() + 2 * MINUTE).toISOString(),
        },
      };
      configStore.set('forge:history', [other, ...stored()], 'forge');

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      const contacts = removals[0]?.find((object) => object.objectApiName === 'Contact')?.ids;
      expect(contacts).toHaveLength(3);
      expect(contacts).not.toContain(FOUND);
      expect(answerTo('wv-undo', 'forge:undo:response')?.result).not.toHaveProperty(
        'mayHaveBeenWritten',
      );
    });

    it('leaves the record a clone of a terminal may have written meanwhile, and names that run in its answer', async () => {
      const entry = await closedDuringTheCall(3);
      held = [{ Id: FOUND, ...SENT }];
      const from = sentAt.getTime() + MINUTE;
      handler.setOtherModuleRuns(async () => [
        { ids: [], idsUntold: true, action: 'forge_execute', from, to: from + MINUTE },
      ]);

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      const contacts = removals[0]?.find((object) => object.objectApiName === 'Contact')?.ids;
      expect(contacts).toHaveLength(3);
      expect(answerTo('wv-undo', 'forge:undo:response')?.result).toMatchObject({
        mayHaveBeenWritten: 1,
        callsBeside: [
          {
            objectApiName: 'Contact',
            count: 1,
            runs: [
              {
                action: 'forge_execute',
                from: new Date(from).toISOString(),
                to: new Date(from + MINUTE).toISOString(),
              },
            ],
          },
        ],
      });
    });

    it('leaves the record a run that cannot be read may have written meanwhile, the plans of the runs the history dropped among them', async () => {
      const entry = await closedDuringTheCall(3);
      held = [{ Id: FOUND, ...SENT }];
      const plans = handler as unknown as { removalPlans: { list: () => Promise<unknown[]> } };
      vi.spyOn(plans.removalPlans, 'list').mockRejectedValue(new Error('EACCES'));

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      const contacts = removals[0]?.find((object) => object.objectApiName === 'Contact')?.ids;
      expect(contacts).toHaveLength(3);
      expect(contacts).not.toContain(FOUND);
      expect(answerTo('wv-undo', 'forge:undo:response')?.result).toMatchObject({
        mayHaveBeenWritten: 1,
        callsBeside: [{ objectApiName: 'Contact', count: 1, runs: [{}] }],
      });
    });

    it('dates the removal by when the target created the first and the last record its journal names, the one found last', async () => {
      const entry = await closedDuringTheCall(3);
      // Recorded as of when its part began, for no length of time: a record
      // written ten seconds later would read as changed since the run.
      expect(entry).toMatchObject({ duration: 0 });
      held = [{ Id: FOUND, ...SENT }];

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      expect(removalOptions[0]).toMatchObject({
        runStartedAt: FIRST,
        runEndedAt: LAST,
        // When its last call went, for what someone changed before it landed to stay.
        runStoppedAt: sentAt,
      });
      expect(removalOptions[0]).not.toHaveProperty('runRecordedAt');
    });

    it('verifies the run dated from its journal as well', async () => {
      const entry = await closedDuringTheCall(3);

      await send('wv-verify', 'forge:verify:request', { forgeId: entry.forgeId });

      expect(verified[0]).toMatchObject({
        runStartedAt: FIRST,
        runEndedAt: LAST_ANSWERED,
      });
      expect(verified[0]).not.toHaveProperty('runRecordedAt');
    });

    it('removes it with a run whose ids are in its journal, counted with the rest', async () => {
      const entry = await closedDuringTheCall(PAST_THE_BOUND - 1);
      expect(entry.remapInJournal).toBe(true);
      held = [{ Id: FOUND, ...SENT }];

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      const contacts = removals[0]?.find((object) => object.objectApiName === 'Contact')?.ids;
      expect(contacts).toHaveLength(PAST_THE_BOUND);
      expect(contacts).toContain(FOUND);
    });

    it.each([
      ['its ids', 3],
      ['its counts', PAST_THE_BOUND - 1],
    ])(
      'removes what the run wrote as the disk refused its journal, by the word of its entry, which keeps %s',
      async (_what, contacts) => {
        const OTHER = sourceOf('003', 900_002);
        sentAt = new Date();
        execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
          const { store, summaryBound } = (options as ExecuteOptions).stream ?? {};
          writeTheRun(store, contacts);
          const fields = fingerprintFields([SENT]);
          for (const sourceId of [IN_FLIGHT, OTHER]) {
            store?.sent('Contact', fields, [
              { sourceId, fingerprint: rowFingerprint(SENT, fields, KEY) },
            ]);
          }
          // The answer of the first came as the disk was full, the other's never did.
          const error = new ForgeJournalRefusedError('ENOSPC: no space left on device, write');
          const kept = summaryOf(store!, summaryBound);
          keepPartialSummary(error, {
            ...kept,
            remapTable: { ...kept.remapTable, [IN_FLIGHT]: FOUND },
            remapCount: kept.remapCount + 1,
            successCount: kept.successCount + 1,
            remapByObject: kept.remapByObject.map((object) =>
              object.objectApiName === 'Contact'
                ? { ...object, created: object.created + 1 }
                : object,
            ),
            createdByObject: [
              ...kept.createdByObject.filter(({ objectApiName }) => objectApiName !== 'Contact'),
              {
                objectApiName: 'Contact',
                sourceIds: [
                  ...kept.createdByObject.flatMap(({ objectApiName, sourceIds }) =>
                    objectApiName === 'Contact' ? sourceIds : [],
                  ),
                  IN_FLIGHT,
                ],
              },
            ],
          });
          throw error;
        });
        await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
        const entry = stored()[0];
        // The org changed the first as it saved it: no value tells it.
        const LATER = targetOf('003', 900_002);
        held = [
          { Id: FOUND, ...SENT, LastName: 'Changed' },
          { Id: LATER, ...SENT },
        ];

        await send('wv-undo', 'forge:undo', { forgeId: entry?.forgeId });

        const taken = removals[0]?.find((object) => object.objectApiName === 'Contact')?.ids;
        expect(taken).toHaveLength(contacts + 2);
        expect(taken).toEqual(expect.arrayContaining([FOUND, LATER]));
        expect(answerTo('wv-undo', 'forge:undo:response')?.result).not.toHaveProperty(
          'mayHaveBeenWritten',
        );
        expect(stored()[0]?.createdCount).toBe(contacts + 3);
      },
    );

    it('removes nothing while the target may still be running the call, says until when, and takes its record then', async () => {
      const entry = await closedDuringTheCall(3, new Date());

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      expect(removals).toEqual([]);
      const refused = answerTo('wv-undo', 'forge:undo:error');
      expect(refused).toMatchObject({
        code: 'CALL_UNDERWAY',
        callsRunning: [{ objectApiName: 'Contact', rows: 1, until: expect.any(String) }],
      });
      expect(refused?.message).toMatch(
        /^1 Contact row\(s\) went in a call sent at \S+, which .+ may still be running: run the removal again from \S+, in about 10 minute\(s\), which deletes what it wrote\. Nothing was deleted\.$/,
      );

      // The target ends the call, and the ten minutes pass.
      held = [{ Id: FOUND, ...SENT }];
      await send('wv-undo-again', 'forge:undo', { forgeId: entry.forgeId });

      expect(removals[0]?.flatMap((object) => object.ids)).toContain(FOUND);
      expect(answerTo('wv-undo-again', 'forge:undo:response')?.result).not.toHaveProperty(
        'mayHaveBeenWritten',
      );
    });

    it('takes nothing of what the target may hold of the call, and says how many rows may be there', async () => {
      const entry = await closedDuringTheCall(3);
      // Two records like the one the call sent: which is the call's cannot be told.
      held = [
        { Id: FOUND, ...SENT },
        { Id: targetOf('003', 900_002), ...SENT },
      ];

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      const removed = removals[0]?.flatMap((object) => object.ids) ?? [];
      expect(removed).toHaveLength(4);
      expect(removed).not.toContain(FOUND);
      expect(answerTo('wv-undo', 'forge:undo:response')?.result).toMatchObject({
        mayHaveBeenWritten: 1,
      });
    });

    describe('of a run that created nothing, whose only call lost its answer', () => {
      /** The run sends one contact, the connection breaks, and it ends having created nothing. */
      async function lostItsOnlyCall(): Promise<ForgeExecutionResult> {
        sentAt = longAgo();
        execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
          const store = (options as ExecuteOptions | undefined)?.stream?.store;
          if (!store) throw new Error('no store');
          store.orgClock(async () => ({ at: new Date().toISOString(), ahead: 0 }));
          store.beginPart(sentAt);
          const fields = fingerprintFields([SENT]);
          const row = { sourceId: IN_FLIGHT, fingerprint: rowFingerprint(SENT, fields, KEY) };
          store.sent('Contact', fields, [row], sentAt);
          const error = new ForgeAbortedError('socket hang up');
          keepPartialSummary(error, {
            ...summaryOf(store, undefined),
            mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: [IN_FLIGHT] }],
          });
          throw error;
        });
        await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
        const entry = stored()[0];
        expect(entry).toMatchObject({ createdCount: 0, idRemapCreated: [] });
        return entry as ForgeExecutionResult;
      }

      it('reads the call back and removes the record the target holds of it', async () => {
        const entry = await lostItsOnlyCall();
        held = [{ Id: FOUND, ...SENT }];

        await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

        expect(removals[0]).toEqual([{ objectApiName: 'Contact', ids: [FOUND] }]);
        expect(answerTo('wv-undo', 'forge:undo:response')?.result).not.toHaveProperty(
          'mayHaveBeenWritten',
        );
        expect(stored()[0]?.undo).toMatchObject({ deleted: 1 });
      });

      it('keeps that the target holds nothing of the call: no row of it is lost any more', async () => {
        const entry = await lostItsOnlyCall();

        await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

        expect(answerTo('wv-undo', 'forge:undo:error')).toMatchObject({
          code: 'NOTHING_TO_REMOVE',
        });
        expect(removals).toEqual([]);
        expect(stored()[0]?.mayHaveBeenWritten).toEqual([]);
        expect(stored()[0]?.undo).toBeUndefined();
      });

      it('keeps the rows it could not tell, for the sweep to look for', async () => {
        const entry = await lostItsOnlyCall();
        held = [
          { Id: FOUND, ...SENT },
          { Id: targetOf('003', 900_002), ...SENT },
        ];

        await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

        expect(answerTo('wv-undo', 'forge:undo:error')).toMatchObject({
          code: 'NOTHING_TO_REMOVE',
        });
        expect(stored()[0]?.mayHaveBeenWritten).toEqual(entry.mayHaveBeenWritten);
      });

      it('lists what a sweep would take, from when the journal says the call went', async () => {
        const entry = await lostItsOnlyCall();

        await send('wv-list', 'forge:undo-sweep:request', { forgeId: entry.forgeId });

        const told = sweepsTold.at(-1)?.writtenBetween;
        expect(told?.first).toBe(sentAt.toISOString());
        expect(Date.parse(told?.last ?? '')).toBeGreaterThanOrEqual(Date.parse(told?.first ?? ''));
        expect(sweepsTold.at(-1)).toMatchObject({ calledObjects: ['Contact'] });
      });
    });

    it('says, on a removal after one that marked the run, the call still open it did not look for again', async () => {
      const entry = await closedDuringTheCall(3);
      // Which of two like records is the call's cannot be told: it stays open.
      held = [
        { Id: FOUND, ...SENT },
        { Id: targetOf('003', 900_002), ...SENT },
      ];
      // The org refuses one contact: the first removal leaves it, and marks the run.
      const refused = new Set([targetOf('003', 1)]);
      removalAnswer = (plan) => ({
        objects: plan.map(({ objectApiName, ids }) => ({
          objectApiName,
          planned: ids.length,
          deleted: ids.filter((id) => !refused.has(id)).length,
          alreadyGone: 0,
          keptChanged: 0,
          keptDependents: 0,
          refused: ids.filter((id) => refused.has(id)).length,
          heldBy: [],
          unchecked: [],
          reasons: [],
        })),
        cancelled: false,
        gone: plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
        left: leftAfter(
          plan,
          plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
        ),
        stamps: {},
      });

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });
      refused.clear();
      await send('wv-undo-again', 'forge:undo', { forgeId: entry.forgeId });

      expect(answerTo('wv-undo', 'forge:undo:response')?.result).not.toHaveProperty('notLookedFor');
      // Silent before: the second removal read as one that had looked for everything.
      expect(answerTo('wv-undo-again', 'forge:undo:response')?.result).toMatchObject({
        notLookedFor: { callsAfterRemoval: 1 },
      });
    });

    it('says which of the rows a call may have written went by upsert, which no call of its journal names', async () => {
      const UPSERTED = sourceOf('003', 900_003);
      execute.mockImplementation(async (graph: ForgeGraph, _config: ForgeConfig, options) => {
        const store = (options as ExecuteOptions | undefined)?.stream?.store;
        writeTheRun(store, 3);
        if (!store) throw new Error('no store');
        const fields = fingerprintFields([SENT]);
        const row = { sourceId: IN_FLIGHT, fingerprint: rowFingerprint(SENT, fields, KEY) };
        store.sent('Contact', fields, [row], longAgo());
        const error = new ForgeAbortedError('Forge execution was aborted by user request.');
        keepPartialSummary(error, {
          ...summaryOf(store, undefined),
          // The insert's row is in a call its journal holds open; the upsert's in none.
          mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: [IN_FLIGHT, UPSERTED] }],
        });
        void graph;
        throw error;
      });
      await send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
      const entry = stored()[0];
      expect(entry?.mayHaveBeenWritten).toHaveLength(1);
      // The org refuses one contact: the removal leaves it, and marks the run.
      const refused = new Set([targetOf('003', 1)]);
      removalAnswer = (plan) => ({
        objects: plan.map(({ objectApiName, ids }) => ({
          objectApiName,
          planned: ids.length,
          deleted: ids.filter((id) => !refused.has(id)).length,
          alreadyGone: 0,
          keptChanged: 0,
          keptDependents: 0,
          refused: ids.filter((id) => refused.has(id)).length,
          heldBy: [],
          unchecked: [],
          reasons: [],
        })),
        cancelled: false,
        gone: plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
        left: leftAfter(
          plan,
          plan.flatMap(({ ids }) => ids.filter((id) => !refused.has(id))),
        ),
        stamps: {},
      });

      await send('wv-undo', 'forge:undo', { forgeId: entry?.forgeId });
      refused.clear();
      await send('wv-undo-again', 'forge:undo', { forgeId: entry?.forgeId });

      // The insert's row was looked for, and is not there; the upsert's was not.
      expect(answerTo('wv-undo', 'forge:undo:response')?.result).toMatchObject({
        mayHaveBeenWritten: 1,
        notLookedFor: { notJournaled: 1 },
      });
      // Of a run a removal marked, what it looked for is not known: no row is called an upsert's.
      expect(answerTo('wv-undo-again', 'forge:undo:response')?.result).not.toHaveProperty(
        'notLookedFor',
      );
    });

    describe.each([
      ['whose ids the history holds', 3],
      ['whose ids are in its journal', PAST_THE_BOUND - 1],
    ])('a Bulk API job of rows alike, of a run %s', (_which, contacts) => {
      const JOB = '750000000000001AAA';
      /** Two contacts the job wrote of two rows alike: no one can say which is whose. */
      const ALIKE = [targetOf('003', 900_011), targetOf('003', 900_012)];
      const contactsOf = (
        objects: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }> = [],
      ) => objects.find(({ objectApiName }) => objectApiName === 'Contact')?.ids ?? [];
      const countOf = (counts: ReadonlyArray<{ objectApiName: string; count: number }>) =>
        counts.find(({ objectApiName }) => objectApiName === 'Contact')?.count;

      /** The run's window closes while the job of its two rows, alike unless told, is under way. */
      async function closedDuringTheJob(
        rows: Array<Record<string, unknown>> = [SENT, { ...SENT }],
      ): Promise<ForgeExecutionResult> {
        execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
          const store = (options as ExecuteOptions | undefined)?.stream?.store;
          writeTheRun(store, contacts);
          const fields = fingerprintFields(rows);
          const keys = jobRowKeys(rows, KEY);
          const callId = store?.sent(
            'Contact',
            fields,
            rows.map((row, i) => ({
              sourceId: sourceOf('003', 900_011 + i),
              fingerprint: rowFingerprint(row, fields, KEY),
              jobKey: keys[i],
            })),
          );
          store?.jobOpened(callId ?? '', JOB);
          return new Promise<ForgeExecutionResult>(() => {});
        });
        void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
        await vi.waitFor(() => expect(execute).toHaveBeenCalled());
        handler = windowOpened();
        return (await listed()).history[0];
      }

      /** The state the org gives of the job. */
      let jobState = 'JobComplete';

      beforeEach(() => {
        jobState = 'JobComplete';
        const job = {
          check: vi.fn(async () => ({ id: JOB, state: jobState, numberRecordsProcessed: 2 })),
          getAllResults: vi.fn(async () => ({
            successfulResults: ALIKE.map((id) => ({ sf__Id: id, sf__Created: 'true', ...SENT })),
            failedResults: [],
            unprocessedRecords: [],
          })),
        };
        vi.mocked(getJsforceConnection).mockImplementation(
          async () =>
            ({
              query: vi.fn(async () => ({ records: [], done: true, totalSize: 0 })),
              queryMore: vi.fn(),
              identity: vi.fn(async () => ({ user_id: USER })),
              bulk2: { job: vi.fn(() => job) },
            }) as never,
        );
      });

      it('removes with the run the records the job wrote, matched to no row, and keeps them on its entry', async () => {
        const entry = await closedDuringTheJob();
        expect(countOf(forgeRunCountsLeft(entry))).toBe(contacts);

        await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

        expect(contactsOf(removals[0])).toHaveLength(contacts + 2);
        expect(contactsOf(removals[0])).toEqual(expect.arrayContaining(ALIKE));
        // What a removal asked to take them all again counts.
        expect(countOf(forgeRunCountsCreated(stored()[0]))).toBe(contacts + 2);
        expect(stored()[0]?.undo).toMatchObject({ deleted: contacts + 3 });
      });

      it('removes nothing while the job is still writing, names it, and takes what it wrote once it has ended', async () => {
        const entry = await closedDuringTheJob();
        jobState = 'InProgress';

        await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

        expect(removals).toEqual([]);
        expect(answerTo('wv-undo', 'forge:undo:response')).toBeUndefined();
        expect(answerTo('wv-undo', 'forge:undo:error')).toMatchObject({
          code: 'JOB_UNDERWAY',
          message: expect.stringMatching(
            new RegExp(
              `^Bulk API job ${JOB} is still writing \\d+ Contact row\\(s\\), 2 processed so far: ` +
                'run the removal again once it has ended, which deletes what it wrote\\. Nothing was deleted\\.$',
            ),
          ),
          // For the page, which says it in its language.
          jobsRunning: [
            expect.objectContaining({ jobId: JOB, objectApiName: 'Contact', state: 'InProgress' }),
          ],
        });
        // Unmarked, the run is still one to remove.
        expect(stored()[0]?.undo).toBeUndefined();

        jobState = 'JobComplete';
        await send('wv-undo-again', 'forge:undo', { forgeId: entry.forgeId });

        expect(contactsOf(removals[0])).toHaveLength(contacts + 2);
        expect(contactsOf(removals[0])).toEqual(expect.arrayContaining(ALIKE));
      });

      it('removes nothing while the org will not let the job be read, names it, and at the word that it has ended takes the rest, saying what the job may have left', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 60 * 60_000 });
        const entry = await closedDuringTheJob([SENT, { ...SENT, LastName: 'Other' }]);
        vi.useRealTimers();
        vi.mocked(getJsforceConnection).mockImplementation(
          async () =>
            ({
              query: vi.fn(async () => ({ records: [], done: true, totalSize: 0 })),
              queryMore: vi.fn(),
              identity: vi.fn(async () => ({ user_id: USER })),
              bulk2: {
                job: () => ({ check: () => Promise.reject(new Error('INSUFFICIENT_ACCESS')) }),
              },
            }) as never,
        );

        await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

        expect(removals).toEqual([]);
        expect(answerTo('wv-undo', 'forge:undo:error')).toMatchObject({
          code: 'JOB_UNDERWAY',
          message: expect.stringMatching(
            new RegExp(
              `^Bulk API job ${JOB}, sent with 2 Contact row\\(s\\), could not be read back .* Nothing was deleted\\.$`,
            ),
          ),
          unreadJobs: [JOB],
          // Told apart from a job the org says is running, whose rows a later removal takes.
          jobsUnread: [
            expect.objectContaining({ jobId: JOB, rows: 2, retryAt: expect.any(String) }),
          ],
        });
        expect(answerTo('wv-undo', 'forge:undo:error')).not.toHaveProperty('jobsRunning');
        expect(stored()[0]?.undo).toBeUndefined();

        await send('wv-undo-again', 'forge:undo', {
          forgeId: entry.forgeId,
          acceptUnreadJobs: [JOB],
        });
        rmSync(path.join(path.dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER), {
          recursive: true,
          force: true,
        });

        expect(answerTo('wv-undo-again', 'forge:undo:error')).toBeUndefined();
        expect(contactsOf(removals[0])).toHaveLength(contacts);
        // Neither deleted nor passed over: the two rows of the job, which no id names.
        expect(answerTo('wv-undo-again', 'forge:undo:response')?.result).toMatchObject({
          mayHaveBeenWritten: 2,
        });
      });

      it('tells the sweep those records are the run’s, never its automation’s, and keeps nothing', async () => {
        const entry = await closedDuringTheJob();
        const before = stored();

        await send('wv-sweep', 'forge:undo-sweep:request', { forgeId: entry.forgeId });

        expect(contactsOf(sweepsTold[0]?.created)).toHaveLength(contacts + 2);
        expect(contactsOf(sweepsTold[0]?.created)).toEqual(expect.arrayContaining(ALIKE));
        expect(stored()).toEqual(before);
      });

      it('counts and removes those a job named before the window closed', async () => {
        execute.mockImplementation(async (_graph: ForgeGraph, _config: ForgeConfig, options) => {
          const store = (options as ExecuteOptions | undefined)?.stream?.store;
          writeTheRun(store, contacts);
          store?.createdUnattributed('Contact', ALIKE);
          store?.flush();
          return new Promise<ForgeExecutionResult>(() => {});
        });
        void send('wv-execute', 'forge:execute', { graph: GRAPH, config: CONFIG });
        await vi.waitFor(() => expect(execute).toHaveBeenCalled());
        handler = windowOpened();
        const entry = (await listed()).history[0];

        expect(countOf(forgeRunCountsLeft(entry))).toBe(contacts + 2);
        await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

        expect(contactsOf(removals[0])).toHaveLength(contacts + 2);
        expect(contactsOf(removals[0])).toEqual(expect.arrayContaining(ALIKE));
      });
    });

    describe.each([
      ['whose ids the history holds', 3],
      ['whose ids are in its journal', PAST_THE_BOUND - 1],
    ])('listed before its removal, of a run %s', (_which, contacts) => {
      /** The history and the files kept of the runs, as they are. */
      const kept = () => [
        stored(),
        [...disk.files].map(([name, file]): [string, string] => [name, file.text()]),
      ];
      /** The contacts a list of what a sweep would take was told are the run's. */
      const contactsTold = () =>
        sweepsTold[0]?.created.find(({ objectApiName }) => objectApiName === 'Contact')?.ids;

      it('tells the sweep the records of the call are the run’s, as its removal does, and keeps nothing', async () => {
        const entry = await closedDuringTheCall(contacts);
        held = [{ Id: FOUND, ...SENT }];
        const before = kept();

        await send('wv-sweep', 'forge:undo-sweep:request', { forgeId: entry.forgeId });

        expect(answerTo('wv-sweep', 'forge:undo-sweep:response')).toBeDefined();
        expect(contactsTold()).toHaveLength(contacts + 1);
        expect(contactsTold()).toContain(FOUND);
        expect(sweepsTold[0]?.remap.has(FOUND.slice(0, 15))).toBe(true);
        expect(kept()).toEqual(before);
      });

      it('tells the sweep nothing of what the target may hold of the call', async () => {
        const entry = await closedDuringTheCall(contacts);
        held = [
          { Id: FOUND, ...SENT },
          { Id: targetOf('003', 900_002), ...SENT },
        ];

        await send('wv-sweep', 'forge:undo-sweep:request', { forgeId: entry.forgeId });

        expect(contactsTold()).toHaveLength(contacts);
      });

      it('has the sweep look at the object of the call, for the records it may have written', async () => {
        const entry = await closedDuringTheCall(contacts);

        await send('wv-sweep', 'forge:undo-sweep:request', { forgeId: entry.forgeId });

        expect(sweepsTold[0]).toMatchObject({
          calledObjects: ['Contact'],
          unansweredRows: [{ objectApiName: 'Contact', rows: 1 }],
        });
      });

      it('counts no row of the call its record was found of as still unknown', async () => {
        const entry = await closedDuringTheCall(contacts);
        held = [{ Id: FOUND, ...SENT }];

        await send('wv-sweep', 'forge:undo-sweep:request', { forgeId: entry.forgeId });

        expect(sweepsTold[0]?.unansweredRows).toEqual([]);
      });
    });

    it('reads what the target runs on the object of the call, the first of it the run wrote', async () => {
      const entry = await closedDuringTheCall(0);
      held = [{ Id: FOUND, ...SENT }];
      const before = stored();

      await send('wv-automation', 'forge:undo-automation:request', { forgeId: entry.forgeId });

      expect(answerTo('wv-automation', 'forge:undo-automation:response')).toBeDefined();
      expect(readAutomation.mock.calls[0]?.[1]).toEqual(
        expect.arrayContaining(['Account', 'Contact']),
      );
      expect(stored()).toEqual(before);
    });

    it('lists nothing before its removal when the target cannot be read for the call', async () => {
      const entry = await closedDuringTheCall(3);
      unreachable = 'ECONNREFUSED';

      await send('wv-sweep', 'forge:undo-sweep:request', { forgeId: entry.forgeId });
      await send('wv-automation', 'forge:undo-automation:request', { forgeId: entry.forgeId });

      expect(sweepsTold).toEqual([]);
      expect(answerTo('wv-sweep', 'forge:undo-sweep:error')).toBeDefined();
      expect(answerTo('wv-automation', 'forge:undo-automation:error')).toBeDefined();
    });

    it('removes nothing when the target cannot be read for the call', async () => {
      const entry = await closedDuringTheCall(3);
      unreachable = 'ECONNREFUSED';

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      expect(removals).toEqual([]);
      expect(answerTo('wv-undo', 'forge:undo:error')).toMatchObject({
        code: 'IN_FLIGHT_UNREAD',
        message: expect.stringContaining('Nothing was deleted'),
        reason: expect.stringContaining('ECONNREFUSED'),
      });
      // And the way past it: the session of the org is the common cause.
      expect(answerTo('wv-undo', 'forge:undo:error')?.message).toMatch(
        /Reconnect .* on Organizations if its session expired, then run the removal again\./,
      );
    });

    it('reads nothing of the target for a run whose calls were all answered', async () => {
      const entry = await runPastTheBound();
      vi.mocked(getJsforceConnection).mockClear();

      await send('wv-undo', 'forge:undo', { forgeId: entry.forgeId });

      expect(removals[0]?.[0]?.ids).toHaveLength(PAST_THE_BOUND - 1);
      // The removal reaches the org once, to remove; no read before it.
      expect(vi.mocked(getJsforceConnection)).toHaveBeenCalledTimes(1);
    });
  });
});
