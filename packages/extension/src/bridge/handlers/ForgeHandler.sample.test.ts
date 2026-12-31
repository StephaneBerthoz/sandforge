import path from 'node:path';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refusalWords } from '@sandforge/shared';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeGraphNode,
  ForgeSampleBudget,
  ForgeTargetAutomation,
  WholeOrgSample,
} from '@sandforge/shared';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import type { ForgeOrchestratorDeps } from '../../modules/forge/ForgeOrchestrator.js';
import {
  ForgeExecutor,
  type FieldInfo,
  type ForgeExecutorDeps,
} from '../../modules/forge/ForgeExecutor.js';
import { ForgeRunJournal } from '../../modules/forge/ForgeRunJournal.js';
import { cursorPages } from '../../modules/forge/queryAllPages.js';
import { SamplePlan } from '../../modules/forge/sample/samplePlanStore.js';
import { dryRunRootPlanPathOf, keepRootPlan } from '../../modules/forge/roots/rootPlanStore.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { memoryJournalKey } from '../../modules/forge/journalKey.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { RunConfirmation, WriteConfirmation } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { SampleSourceOrg } from '../../test/sampleSourceOrg.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';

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

const mockGetConn = vi.mocked(getJsforceConnection);

/*
 * A sample of the whole org, from the panel's message to the executor and
 * back: the real handler, orchestrator and executor, over a source in memory
 * that answers a sample's reads as the org does (`test/sampleSourceOrg.ts`),
 * a target that creates what it is sent, and the plans kept on a disk of
 * their own. The Simulate draws and keeps a plan; the run takes it up, or
 * draws its own and says why; the gate holds it to what the target has left.
 */

type Row = Record<string, unknown>;

const MB = 1024 * 1024;

/** A fake id: the object's prefix, a letter for the org, a counter; the length of a real one. */
const fakeId = (prefix: string, org: 'S' | 'T', n: number): string =>
  `${prefix}${org}${String(n).padStart(11, '0')}AAA`;

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  ...overrides,
});

/** Accounts naming a parent account, and contacts that cannot be written without theirs. */
const FIELDS: Record<string, FieldInfo[]> = {
  Account: [
    field('Id'),
    field('Name', { type: 'string' }),
    field('ParentId', {
      isReference: true,
      referenceTo: ['Account'],
      nillable: true,
      type: 'reference',
    }),
    field('CreatedDate', { createable: false, updateable: false, type: 'datetime' }),
  ],
  Contact: [
    field('Id'),
    field('LastName'),
    field('AccountId', { isReference: true, referenceTo: ['Account'], nillable: false }),
    field('CreatedDate', { createable: false, updateable: false, type: 'datetime' }),
  ],
};

const PREFIX: Record<string, string> = { Account: '001', Contact: '003' };

/** Accounts and contacts of the source. */
const RECORDS = 200;

function node(objectApiName: string, recordCount: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

function wholeOrgGraph(records = RECORDS): ForgeGraph {
  return {
    nodes: [node('Account', records), node('Contact', records)],
    edges: [
      {
        sourceObject: 'Account',
        targetObject: 'Contact',
        relationshipName: 'Contacts',
        type: 'lookup',
        required: true,
      },
      {
        sourceObject: 'Account',
        targetObject: 'Account',
        relationshipName: 'ChildAccounts',
        type: 'lookup',
      },
    ],
    totalRecords: 2 * records,
    estimatedSizeMB: 1,
    estimatedDurationSeconds: 4,
  };
}

const EVERY_RECORD: ForgeConfig = {
  inputMode: 'org',
  depth: 'all',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: false,
  skipEmpty: true,
  batchSize: 'auto',
};

const SAMPLE: ForgeConfig = { ...EVERY_RECORD, sample: {} };

/**
 * A source of `records` accounts, each with one contact, made a minute apart
 * over the hours before the test: a window of the last days holds them all.
 */
function sourceOrg(records = RECORDS): SampleSourceOrg {
  const org = new SampleSourceOrg();
  const madeAt = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
  org.columns.set('Account', ['Id', 'Name', 'ParentId', 'CreatedDate', 'IsDeleted']);
  org.columns.set('Contact', ['Id', 'LastName', 'AccountId', 'CreatedDate', 'IsDeleted']);
  for (let n = 1; n <= records; n++) {
    org.add('Account', {
      Id: fakeId('001', 'S', n),
      Name: `A${n}`,
      ParentId: null,
      CreatedDate: madeAt(n),
      IsDeleted: false,
    });
    org.add('Contact', {
      Id: fakeId('003', 'S', n),
      LastName: `C${n}`,
      AccountId: fakeId('001', 'S', n),
      CreatedDate: madeAt(n),
      IsDeleted: false,
    });
  }
  return org;
}

/** A target that runs nothing on the run's objects, all of it read. */
const QUIET: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 1,
  bypassGrants: [],
};

/**
 * A disk in memory under a real journal, the extension's storage named
 * `storagePath`; the plans of samples, kept on the real disk beside it, go
 * with their journal as they do in the extension.
 */
function journalOnMemory(storagePath: string): ForgeRunJournal {
  const files = new Map<string, string>();
  const key = (filePath: string): string => path.normalize(filePath);
  return new ForgeRunJournal({
    storagePath,
    appendFile: async (filePath, content) => {
      files.set(key(filePath), (files.get(key(filePath)) ?? '') + content);
    },
    readLines: (filePath) =>
      (async function* lines(): AsyncGenerator<string> {
        for (const line of (files.get(key(filePath)) ?? '').split('\n')) yield line;
      })(),
    mkdir: async () => {},
    rm: async (filePath) => void files.delete(key(filePath)),
    listFiles: async (dirPath) =>
      [...files.keys()]
        .filter((filePath) => path.dirname(filePath) === key(dirPath))
        .map((filePath) => path.basename(filePath)),
    openRunFile: (filePath) => ({
      size: () => Buffer.byteLength(files.get(key(filePath)) ?? ''),
      append: (text) => void files.set(key(filePath), (files.get(key(filePath)) ?? '') + text),
      read: (offset, length) =>
        Buffer.from(files.get(key(filePath)) ?? '').subarray(offset, offset + length),
      close: () => {},
      key: memoryJournalKey(),
    }),
    rmDir: async (dirPath) => rmSync(dirPath, { recursive: true, force: true }),
  });
}

describe('forge:execute of a sample of the whole org', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  let store: ConfigStore;
  let questions: RunConfirmation[];
  /** What each org's `/limits` answer, by org; an error refuses the request. */
  let limits: Record<string, unknown>;
  let source: SampleSourceOrg;
  /** What the target holds, by object: each record with the source id it was written for. */
  let written: Map<string, Row[]>;
  let storage: string;
  /** The runs' journals, kept across the windows a test opens over the same storage. */
  let journal: ForgeRunJournal;
  /** Stop the run once the target has taken this many records; none when undefined. */
  let stopAfter: number | undefined;
  /** Whether the user declines the questions asked. */
  let declining: boolean;
  /** The contacts the target refuses, the first ones it is sent. */
  let contactsRefused: number;

  beforeEach(() => {
    stopAfter = undefined;
    declining = false;
    contactsRefused = 0;
    mockGetConn.mockReset();
    questions = [];
    written = new Map();
    limits = {
      'tgt-org': {
        DataStorageMB: { Max: 5, Remaining: 1 },
        DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
        DailyBulkApiBatches: { Max: 15_000, Remaining: 14_000 },
        FileStorageMB: { Max: 20, Remaining: 20 },
      },
      'src-org': {
        DataStorageMB: { Max: 2_000, Remaining: 1_000 },
        DailyApiRequests: { Max: 100_000, Remaining: 80_000 },
      },
    };
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn((id: string) => ({
          orgType: 'Sandbox',
          alias: id === 'tgt-org' ? 'DEV' : 'SRC',
        })),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      services: {
        getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
      } as unknown as HandlerDeps['services'],
      infraServices: {
        productionGuard: new ProductionGuard({
          requestRunConfirmation: async (question) => {
            questions.push(question);
            return !declining;
          },
        }),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    // Both orgs answer their limits, and no record type; any other request
    // fails: a fake org that refuses what the run did not ask of it.
    mockGetConn.mockImplementation(async (orgId: string) => {
      return {
        query: vi.fn().mockResolvedValue({ records: [], done: true, totalSize: 0 }),
        queryMore: vi.fn(),
        request: vi.fn(async ({ method, url }: { method: string; url: string }) => {
          if (method !== 'GET' || url !== '/limits') throw new Error(`unexpected ${url}`);
          const answer = limits[orgId];
          if (answer instanceof Error) throw answer;
          return answer;
        }),
      } as never;
    });
    source = sourceOrg();
    storage = mkdtempSync(path.join(tmpdir(), 'forge-sample-handler-'));
    journal = journalOnMemory(storage);
    openWindow();
  });

  /**
   * A window over the storage, the journals and the history: a new one holds
   * nothing in memory of what the one before it simulated.
   */
  function openWindow(): void {
    handler = new ForgeHandler(deps);
    handler.setForgeOrchestrator(orchestratorOver(source), {
      targetAutomation: {
        readForGraph: vi.fn(async () => QUIET),
      } as unknown as TargetAutomationReader,
      runJournal: journal,
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    rmSync(storage, { recursive: true, force: true });
  });

  /**
   * The real orchestrator and executor, reading `org` as the source and
   * writing to a target in memory; its drawing holding `maxRows` records at
   * once, when given, in place of a million.
   */
  function orchestratorOver(org: SampleSourceOrg, maxRows?: number): ForgeOrchestrator {
    let created = 0;
    const holder: { executor?: ForgeExecutor } = {};
    const gather = async (soql: string): Promise<Row[]> => {
      const rows: Row[] = [];
      for await (const page of cursorPages(org, soql)) rows.push(...page);
      return rows;
    };
    const executorDeps = {
      describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
      queryRecords: vi.fn(async (orgId: string, soql: string) =>
        orgId === 'src-org' ? gather(soql) : [],
      ),
      queryPages: (orgId: string, soql: string, read?: { all?: true }) =>
        orgId === 'src-org'
          ? cursorPages(org, soql, read)
          : (async function* none(): AsyncGenerator<Row[]> {
              yield [];
            })(),
      countRecords: vi.fn(async (orgId: string, soql: string) =>
        orgId === 'src-org' ? (await org.query(soql)).totalSize : 0,
      ),
      insertRecords: vi.fn(async (_org: string, object: string, rows: Row[]) => {
        const answers = rows.map((row) => {
          if (object === 'Contact' && contactsRefused > 0) {
            contactsRefused--;
            return { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] };
          }
          written.set(object, [...(written.get(object) ?? []), row]);
          return { id: fakeId(PREFIX[object] ?? 'a00', 'T', ++created), success: true, errors: [] };
        });
        // A Stop taken as a call is answered: the window closed, the user stopped.
        if (stopAfter !== undefined && rowsWritten() >= stopAfter) holder.executor?.abort();
        return answers;
      }),
      updateRecords: vi.fn(async (_org: string, _object: string, rows: Row[]) =>
        rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
      ),
      isObjectCreatable: async () => true,
      duplicateRuleObjects: async () => new Set<string>(),
    } satisfies ForgeExecutorDeps;
    holder.executor = new ForgeExecutor(executorDeps);
    if (maxRows !== undefined) {
      const execute = holder.executor.execute.bind(holder.executor);
      holder.executor.execute = (graph, sourceOrgId, targetOrgId, onProgress, options) => {
        const sample = options?.stream?.sample;
        return execute(
          graph,
          sourceOrgId,
          targetOrgId,
          onProgress,
          sample
            ? { ...options, stream: { ...options.stream, sample: { ...sample, maxRows } } }
            : options,
        );
      };
    }
    return new ForgeOrchestrator({
      discoveryService: {
        personalFields: () => [],
      } as unknown as ForgeOrchestratorDeps['discoveryService'],
      executor: holder.executor,
    });
  }

  function resumeRun(forgeId: string): Promise<boolean> {
    return handler.handle(
      inboundRequest({
        id: 'wv-resume',
        type: 'forge:resume-run',
        timestamp: Date.now(),
        payload: { forgeId },
      } as BaseMessage),
    );
  }

  /** The plans kept beside the runs' journals. */
  const runPlans = (): string[] =>
    existsSync(path.join(storage, 'forge-runs'))
      ? readdirSync(path.join(storage, 'forge-runs')).filter((name) => name.endsWith('.sample'))
      : [];

  function execute(payload: Record<string, unknown> = {}): Promise<boolean> {
    return handler.handle(
      inboundRequest({
        id: 'wv-execute',
        type: 'forge:execute',
        timestamp: Date.now(),
        payload: { graph: wholeOrgGraph(), config: SAMPLE, ...payload },
      } as BaseMessage),
    );
  }

  const simulate = (config: ForgeConfig = SAMPLE): Promise<boolean> =>
    execute({ config: { ...config, dryRun: true } });

  function posted(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
    return vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type);
  }

  /** The last answer of a run, its result and what its dry run said. */
  function lastAnswer(): {
    result: ForgeExecutionResult;
    wholeOrgDryRun?: { sample?: WholeOrgSample };
    sampleOffer?: unknown;
  } {
    const answers = posted('forge:execute:response');
    expect(answers.length).toBeGreaterThan(0);
    return answers[answers.length - 1].payload as never;
  }

  function lastError(): Record<string, unknown> {
    const errors = posted('forge:execute:error');
    expect(errors.length).toBeGreaterThan(0);
    return errors[errors.length - 1].payload;
  }

  const writeQuestions = (): WriteConfirmation[] =>
    questions.filter((q): q is WriteConfirmation => q.stage === 'write');
  const runs = () =>
    new AuditTrailStore(store).list().entries.filter((e) => e.action === 'forge_execute');
  const rowsWritten = (): number =>
    [...written.values()].reduce((sum, rows) => sum + rows.length, 0);
  /** The statements sent the source that count or read the roots: what drawing a plan sends. */
  const draws = (): number =>
    source.sent.filter(({ soql }) => /^SELECT COUNT\(\)/.test(soql)).length;

  describe('what the page sends', () => {
    it('refuses a plan named by the page, before anything is read', async () => {
      await execute({ config: { ...SAMPLE, sample: { plan: '/home/someone/plans' } } });

      expect(lastError()).toMatchObject({ code: 'INVALID_PAYLOAD' });
      expect(String(lastError().message)).toMatch(/plan must be left out/);
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(source.requests).toBe(0);
    });

    it('refuses a bound on the records of a sample, the command line’s', async () => {
      await execute({ config: { ...SAMPLE, sample: { maxTotal: 500 } } });

      expect(lastError()).toMatchObject({ code: 'INVALID_PAYLOAD' });
      expect(String(lastError().message)).toMatch(/maxTotal must be left out/);
      expect(source.requests).toBe(0);
    });

    it('refuses a sample with a config walked from a record, as the whole org’s rules say', async () => {
      // Parsed past, the run walked the record's graph and said a sample.
      await execute({
        config: {
          ...EVERY_RECORD,
          inputMode: 'record',
          depth: 'direct',
          recordId: fakeId('001', 'S', 1),
          sample: { seed: 2 },
        },
      });

      expect(lastError()).toMatchObject({ code: 'INVALID_PAYLOAD' });
      expect(String(lastError().message)).toMatch(/sample must be left out/);
      expect(source.requests).toBe(0);
    });

    it('refuses the files of the records with a sample, which copies none yet', async () => {
      await execute({ files: { maxFileSizeMB: 10, acceptedAsIs: false } });

      expect(lastError()).toMatchObject({ code: 'INVALID_PAYLOAD' });
      expect(String(lastError().message)).toMatch(/copies no files yet/);
      expect(source.requests).toBe(0);
    });
  });

  describe('a simulation', () => {
    it('draws the plan, keeps it on disk, says it and writes nothing', async () => {
      await simulate();

      const { wholeOrgDryRun } = lastAnswer();
      const sample = wholeOrgDryRun?.sample;
      expect(sample?.plan.drawnBy).toBe('dryRun');
      expect(sample?.plan.path.startsWith(path.join(storage, 'forge-samples'))).toBe(true);
      // About half the org fits: 0.4 MB of 2 KB records.
      expect(sample?.rows).toBeGreaterThan(150);
      expect(sample?.rows).toBeLessThan(2 * RECORDS);
      const plan = await SamplePlan.open(sample?.plan.path ?? '', { sourceOrgId: 'src-org' });
      expect(plan.sha256).toBe(sample?.plan.sha256);
      expect(rowsWritten()).toBe(0);
      expect(runs()).toEqual([]);
    });

    it('tells the page where the drawing stands, under the request it answers', async () => {
      await simulate();

      const progress = posted('forge:sampling:progress');
      expect(progress.length).toBeGreaterThan(0);
      expect(progress.every((m) => m.correlationId === 'wv-execute')).toBe(true);
      expect(progress[0].payload).toMatchObject({
        step: expect.any(String),
        rows: expect.any(Number),
      });
      // Said before the answer, never after it.
      const all = vi.mocked(deps.broker.postToWebview).mock.calls.map(([m]) => m.type);
      expect(all.lastIndexOf('forge:sampling:progress')).toBeLessThan(
        all.indexOf('forge:execute:response'),
      );
    });

    it('refuses a sample whose target would not say its storage, with no MB asked, under its code', async () => {
      limits['tgt-org'] = new Error('INSUFFICIENT_ACCESS: no limits');

      await simulate();

      const error = lastError();
      expect(error).toMatchObject({
        code: 'SAMPLE_STORAGE_UNREAD',
        gate: { code: 'SAMPLE_STORAGE_UNREAD' },
      });
      // The page has no flag to set: it sets the MB under Sample settings.
      const message = String(error.message);
      expect(message).toMatch(/INSUFFICIENT_ACCESS: no limits/);
      expect(message).not.toMatch(/--[a-z]/);
      expect(message).toContain('Set the MB it may take under Sample settings, on Review,');
      expect(posted('forge:execute:response')).toEqual([]);
    });

    it('refuses a sample whose drawing reads more records than it holds at once, saying how many, naming no flag of the command line', async () => {
      handler.setForgeOrchestrator(orchestratorOver(source, 50), {
        targetAutomation: {
          readForGraph: vi.fn(async () => QUIET),
        } as unknown as TargetAutomationReader,
        runJournal: journal,
      });

      await simulate();

      const error = lastError();
      expect(error).toMatchObject({
        code: 'SAMPLE_TOO_LARGE',
        gate: { code: 'SAMPLE_TOO_LARGE', sample: { rows: expect.any(Number), most: 50 } },
      });
      const message = String(error.message);
      expect(message).toMatch(/^Drawing the sample read \d+ records, more than the 50 /);
      // The page sets the MB, leaves objects out and filters them on Review,
      // and chooses the roots under Which roots.
      expect(message).not.toMatch(/--[a-z]/);
      expect(message).toContain('under Sample settings');
      expect(message).toContain('Review → Controls');
      expect(message).toContain('under Which roots');
      expect(posted('forge:execute:response')).toEqual([]);
      expect(rowsWritten()).toBe(0);
    });

    it('refuses a sample that cannot fit, naming the heaviest, under its code', async () => {
      // 2 KB asked: an account the floor keeps, and the contact that comes
      // with it, take 4. The target's room, 0.4 MB, sets no root aside as too
      // heavy for it.
      await simulate({ ...SAMPLE, sample: { withinMB: 2 / 1024 } });

      const error = lastError();
      expect(error).toMatchObject({
        code: 'SAMPLE_CANNOT_FIT',
        gate: { code: 'SAMPLE_CANNOT_FIT' },
      });
      expect((error.gate as { sample?: { heaviest?: string[] } }).sample?.heaviest).toContain(
        'Account',
      );
    });
  });

  describe('the run after it', () => {
    it('takes the simulation’s plan up — the same ids — and says so in its question, its result and its audit', async () => {
      await simulate();
      const simulated = lastAnswer().wholeOrgDryRun?.sample;
      const counted = draws();

      await execute();

      // No root counted again: the run read the plan's ids alone.
      expect(draws()).toBe(counted);
      const [question] = writeQuestions();
      expect(question.wholeOrg?.sample).toMatchObject({
        drawnBy: 'dryRun',
        rows: simulated?.rows,
        minutesBefore: 1,
      });
      expect(question.wholeOrg?.sample).not.toHaveProperty('drawnAgain');
      const { result } = lastAnswer();
      expect(result.status).toBe('success');
      expect(result.sample?.sha256).toBe(simulated?.plan.sha256);
      // Its results say whose plan it wrote, as its question did.
      expect(result.sample).toMatchObject({ drawnBy: 'dryRun' });
      expect(result.sample).not.toHaveProperty('drawnAgain');
      expect(rowsWritten()).toBe(simulated?.rows);
      // Taken up, the plan left the simulation's folder for the run's.
      expect(existsSync(simulated?.plan.path ?? '')).toBe(false);
      const [entry] = runs();
      expect(entry.fit).toMatchObject({
        module: 'forge',
        seed: 1,
        draw: 'uniform',
        kept: simulated?.rows,
        inSource: 2 * RECORDS,
      });
    });

    it('draws its own when the simulation’s plan is a day old, and says why', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-14T08:00:00.000Z'));
      await simulate();
      vi.setSystemTime(new Date('2026-11-15T08:30:00.000Z'));

      await execute();

      expect(writeQuestions()[0].wholeOrg?.sample).toMatchObject({
        drawnBy: 'run',
        drawnAgain: 'tooOld',
      });
      expect(lastAnswer().result.status).toBe('success');
    });

    it('draws its own when the simulation was set up otherwise, and says why', async () => {
      await simulate({ ...SAMPLE, sample: { seed: 1 } });

      await execute({ config: { ...SAMPLE, sample: { seed: 2 } } });

      expect(writeQuestions()[0].wholeOrg?.sample).toMatchObject({
        drawnBy: 'run',
        seed: 2,
        drawnAgain: 'setUpOtherwise',
      });
    });

    it('takes the simulation’s plan up when a table was emptied since, and counts its records gone', async () => {
      await simulate();
      const simulated = lastAnswer().wholeOrgDryRun?.sample;
      const contacts = simulated?.objects.find((o) => o.objectApiName === 'Contact');
      const graph = wholeOrgGraph();
      source.rows.set('Contact', []);

      await execute({
        graph: {
          ...graph,
          nodes: graph.nodes.filter((n) => n.objectApiName !== 'Contact'),
          edges: graph.edges.filter((e) => e.targetObject !== 'Contact'),
          leftOut: [{ objectApiName: 'Contact', reason: 'empty' }],
        },
      });

      expect(writeQuestions()[0].wholeOrg?.sample).toMatchObject({ drawnBy: 'dryRun' });
      const { result } = lastAnswer();
      expect(result.sample?.sha256).toBe(simulated?.plan.sha256);
      expect(contacts?.kept).toBeGreaterThan(0);
      expect(result.sample?.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        written: 0,
        goneSinceTheSample: contacts?.kept,
      });
    });

    /** A target with room for every contact beside the accounts drawn. */
    const roomForEveryContact = (): void => {
      Object.assign(limits['tgt-org'] as object, { DataStorageMB: { Max: 10, Remaining: 8 } });
    };

    it.each([
      ['emptied', 0],
      ['left with fewer', 150],
    ])(
      'counts gone the records of a table copied whole and %s since, and none short',
      async (_since, left) => {
        roomForEveryContact();
        const wholeContacts = { ...SAMPLE, sample: { whole: ['Contact'] } };
        await simulate(wholeContacts);
        const graph = wholeOrgGraph();
        const contacts = source.rows.get('Contact') ?? [];
        source.rows.set('Contact', contacts.slice(0, left));

        await execute({
          config: wholeContacts,
          graph:
            left > 0
              ? graph
              : {
                  ...graph,
                  nodes: graph.nodes.filter((n) => n.objectApiName !== 'Contact'),
                  edges: graph.edges.filter((e) => e.targetObject !== 'Contact'),
                  leftOut: [{ objectApiName: 'Contact', reason: 'empty' }],
                },
        });

        // Its results said 200 were not written, "the errors below say why", and held none.
        const { result } = lastAnswer();
        expect(result.sample).toMatchObject({ drawnBy: 'dryRun' });
        expect(result).toMatchObject({ status: 'success', errors: [] });
        expect(result.sample?.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
          whole: true,
          kept: RECORDS,
          written: left,
          goneSinceTheSample: RECORDS - left,
        });
      },
    );

    it('counts gone none of a table copied whole whose records the target refused', async () => {
      roomForEveryContact();
      const wholeContacts = { ...SAMPLE, sample: { whole: ['Contact'] } };
      await simulate(wholeContacts);
      contactsRefused = 3;

      await execute({ config: wholeContacts });

      const { result } = lastAnswer();
      expect(result.sample?.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
        kept: RECORDS,
        written: RECORDS - 3,
        goneSinceTheSample: 0,
      });
    });

    it('draws its own when the simulation’s plan holds an object the run no longer reaches, and says why', async () => {
      await simulate();
      const graph = wholeOrgGraph();

      await execute({
        graph: {
          ...graph,
          nodes: graph.nodes.filter((n) => n.objectApiName !== 'Contact'),
          edges: graph.edges.filter((e) => e.targetObject !== 'Contact'),
        },
      });

      expect(writeQuestions()[0].wholeOrg?.sample).toMatchObject({
        drawnBy: 'run',
        drawnAgain: 'objectsNotReached',
      });
    });

    it('draws its own once a run took the simulation’s plan up, and says why', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-14T08:00:00.000Z'));
      await simulate();
      await execute();
      written.clear();
      // Past the minute an identical run that wrote is refused for.
      vi.setSystemTime(new Date('2026-11-14T08:05:00.000Z'));

      await execute();

      expect(writeQuestions()[1].wholeOrg?.sample).toMatchObject({
        drawnBy: 'run',
        drawnAgain: 'planTaken',
      });
      // And its results, and the history, why it drew its own.
      expect(lastAnswer().result.sample).toMatchObject({ drawnBy: 'run', drawnAgain: 'planTaken' });
      const ran = lastAnswer().result.forgeId;
      const kept = (store.get<ForgeExecutionResult[]>('forge:history') ?? []).find(
        (entry) => entry.forgeId === ran,
      );
      expect(kept?.sample).toMatchObject({ drawnBy: 'run', drawnAgain: 'planTaken' });
    });

    it('takes the simulation’s plan up after a run refused at its gate wrote nothing with it', async () => {
      await simulate();
      const simulated = lastAnswer().wholeOrgDryRun?.sample;
      const counted = draws();
      const room = limits['tgt-org'];
      limits['tgt-org'] = { ...(room as object), DataStorageMB: { Max: 5, Remaining: 0.7 } };
      await execute();
      expect(lastError().code).toBe('STORAGE_EXCEEDED');
      expect(rowsWritten()).toBe(0);
      // Put back where the simulation drew it.
      expect(existsSync(simulated?.plan.path ?? '')).toBe(true);
      limits['tgt-org'] = room;

      await execute();

      expect(draws()).toBe(counted);
      expect(writeQuestions()[0].wholeOrg?.sample).toMatchObject({ drawnBy: 'dryRun' });
      expect(writeQuestions()[0].wholeOrg?.sample).not.toHaveProperty('drawnAgain');
      expect(lastAnswer().result.sample?.sha256).toBe(simulated?.plan.sha256);
      expect(rowsWritten()).toBe(simulated?.rows);
    });

    it('takes the simulation’s plan up after a run declined at its question', async () => {
      await simulate();
      const simulated = lastAnswer().wholeOrgDryRun?.sample;
      declining = true;
      await execute();
      expect(lastError().code).toBe('WRITE_DECLINED');
      expect(rowsWritten()).toBe(0);
      declining = false;

      await execute();

      expect(writeQuestions()[1].wholeOrg?.sample).toMatchObject({ drawnBy: 'dryRun' });
      expect(writeQuestions()[1].wholeOrg?.sample).not.toHaveProperty('drawnAgain');
      expect(lastAnswer().result.sample?.sha256).toBe(simulated?.plan.sha256);
    });

    it('is refused, nothing written, when the target has less room than its plan was fitted to, and the page is told by how much', async () => {
      await simulate();
      const simulated = lastAnswer().wholeOrgDryRun?.sample;
      // Another load took most of what was left meanwhile.
      limits['tgt-org'] = {
        ...(limits['tgt-org'] as object),
        DataStorageMB: { Max: 5, Remaining: 0.7 },
      };

      await execute();

      const error = lastError();
      expect(error.code).toBe('STORAGE_EXCEEDED');
      expect(String(error.message)).toMatch(/Simulate again/);
      expect(error.gate).toMatchObject({
        code: 'STORAGE_EXCEEDED',
        sample: { fittedMB: expect.any(Number), holdsMB: expect.any(Number) },
      });
      const said = (error.gate as { sample: { fittedMB: number; holdsMB: number } }).sample;
      expect(said.holdsMB).toBeLessThan(said.fittedMB);
      expect(simulated?.storageBytes).toBeGreaterThan(said.holdsMB * MB);
      expect(rowsWritten()).toBe(0);
      expect(writeQuestions()).toEqual([]);
      // Stopped, its entry keeps the sample it would have written.
      const [entry] = runs();
      expect(entry).toMatchObject({ outcome: 'stopped', details: { code: 'STORAGE_EXCEEDED' } });
      expect(entry.fit).toMatchObject({ module: 'forge', kept: simulated?.rows });
    });
  });

  describe('the roots it draws among, as Review sets them', () => {
    /** A sample of the whole org with `sample` as its options. */
    const drawn = (sample: NonNullable<ForgeConfig['sample']>): ForgeConfig => ({
      ...SAMPLE,
      sample,
    });

    it('takes the window, the filters of the roots and the strata the page sends', async () => {
      await simulate(
        drawn({
          window: { field: 'CreatedDate', lastDays: 30 },
          rootWhere: { Account: "Name IN ('A1', 'A2', 'A3')" },
          draw: 'oldest',
        }),
      );

      const sample = lastAnswer().wholeOrgDryRun?.sample;
      expect(sample?.draw).toBe('oldest');
      expect(sample?.roots?.window).toMatchObject({ field: 'CreatedDate', lastDays: 30 });
      expect(sample?.roots?.where).toEqual([
        { objectApiName: 'Account', where: "Name IN ('A1', 'A2', 'A3')" },
      ]);
      // The roots counted under the condition, and the source's beside them.
      const sent = source.sent.map(({ soql }) => soql).join('\n');
      expect(sent).toContain("Name IN ('A1', 'A2', 'A3')");
      expect(rowsWritten()).toBe(0);
    });

    it('is refused at its gate, nothing written, for a field no stratum is drawn by, in words the page can follow', async () => {
      await simulate(drawn({ strata: ['Account.Name'] }));

      const error = lastError();
      expect(error).toMatchObject({
        code: 'SAMPLE_DRAW_INVALID',
        gate: { code: 'SAMPLE_DRAW_INVALID', sample: { requests: 0 } },
      });
      expect(String(error.message)).toMatch(/Account\.Name/);
      expect(refusalWords(String(error.message))).toBeDefined();
      expect(posted('forge:execute:response')).toEqual([]);
      expect(rowsWritten()).toBe(0);
    });

    it('is refused at its gate in the source’s words for a condition of the roots it cannot read, naming no flag of the command line', async () => {
      await simulate(drawn({ rootWhere: { Account: "Nope__c = 'x'" } }));

      const error = lastError();
      expect(error).toMatchObject({
        code: 'SAMPLE_DRAW_INVALID',
        gate: { code: 'SAMPLE_DRAW_INVALID' },
      });
      const message = String(error.message);
      expect(message).toMatch(/Nope__c/);
      // The page has no flag to set: it sets the roots under Which roots.
      expect(message).not.toMatch(/--[a-z]/);
      expect(message).toMatch(/Which roots/);
      expect(refusalWords(message)).toBeDefined();
      expect(rowsWritten()).toBe(0);
    });

    it('says of a condition the source cannot read beside a stratum the way out of the condition alone, and is not retryable as it is', async () => {
      // Run for real, the refusal of an unknown field in the condition also
      // said "Stratify Account by a field of few values…", and retryable: true.
      await simulate(
        drawn({ rootWhere: { Account: "Nope__c = 'x'" }, strata: ['Account.ParentId'] }),
      );

      const error = lastError();
      expect(error).toMatchObject({ code: 'SAMPLE_DRAW_INVALID', retryable: false });
      const message = String(error.message);
      expect(message).toMatch(/Nope__c/);
      expect(message).toMatch(/The source reads the condition of its roots/);
      expect(message).not.toMatch(/Stratify Account/);
      expect(rowsWritten()).toBe(0);
    });

    it('is refused before a request for a filter of an object with no root, offering the filter of the object above where the page sets it', async () => {
      await simulate(drawn({ rootWhere: { Contact: "LastName = 'C1'" } }));

      const error = lastError();
      expect(error).toMatchObject({
        code: 'SAMPLE_DRAW_INVALID',
        gate: { sample: { requests: 0 } },
      });
      expect(String(error.message)).toContain(
        'Filter the roots of Account instead, under Which roots: Id IN (SELECT AccountId FROM Contact WHERE …).',
      );
      expect(String(error.message)).not.toMatch(/--[a-z]/);
      expect(refusalWords(String(error.message))).toBeDefined();
      expect(source.requests).toBe(0);
    });

    it('is refused once counted when its window holds no root, the counts said, naming no flag of the command line', async () => {
      await simulate(
        drawn({
          window: {
            field: 'CreatedDate',
            from: '2001-01-01T00:00:00Z',
            to: '2001-02-01T00:00:00Z',
          },
        }),
      );

      const error = lastError();
      expect(error).toMatchObject({
        code: 'SAMPLE_DRAW_EMPTY',
        gate: { code: 'SAMPLE_DRAW_EMPTY', sample: { requests: expect.any(Number) } },
      });
      const message = String(error.message);
      expect(message).toMatch(/No object has a root in the draw/);
      expect(message).not.toMatch(/--[a-z]/);
      expect(message).toMatch(/Which roots/);
      expect(refusalWords(message)).toBeDefined();
      expect(rowsWritten()).toBe(0);
    });

    /*
     * A draw refused stops the run at its gate: listed stopped in the recent
     * operations and in Live Operations, never failed under the command line's
     * words, and never handed to the fix suggestion, which has nothing to add
     * to a refusal SandForge wrote.
     */
    it.each([
      ['a condition the source cannot read', drawn({ rootWhere: { Account: "Nope__c = 'x'" } })],
      ['a filter of an object with no root', drawn({ rootWhere: { Contact: "LastName = 'C1'" } })],
    ])(
      'lists a run whose draw was refused for %s stopped, its flags said nowhere',
      async (_what, config) => {
        const tracker = new LiveOperationTracker();
        handler.setLiveOperationTracker(tracker);

        await simulate(config);

        expect(lastError()).toMatchObject({ code: 'SAMPLE_DRAW_INVALID' });
        expect(posted('operation:failed')).toEqual([]);
        expect(posted('operation:completed').at(-1)?.payload).toMatchObject({
          result: { aborted: true },
        });
        const [listed] = tracker.getAll();
        expect(listed?.status).toBe('cancelled');
        expect(listed?.error ?? '').not.toMatch(/--[a-z]/);
        tracker.dispose();
      },
    );

    it('draws its own when the simulation drew among other roots, and says why', async () => {
      await simulate(drawn({ window: { field: 'CreatedDate', lastDays: 30 } }));

      await execute({ config: drawn({ window: { field: 'CreatedDate', lastDays: 90 } }) });

      expect(writeQuestions()[0].wholeOrg?.sample).toMatchObject({
        drawnBy: 'run',
        drawnAgain: 'setUpOtherwise',
      });
    });
  });

  describe('a run stopped part way', () => {
    /** A simulation, then its run stopped once it wrote some of the plan: the run's entry. */
    async function stoppedRun(): Promise<{ forgeId: string; planned: number }> {
      await simulate();
      const planned = lastAnswer().wholeOrgDryRun?.sample?.rows ?? 0;
      stopAfter = 20;
      await execute();
      stopAfter = undefined;
      const stopped = lastError().result as ForgeExecutionResult & { resumable?: true };
      expect(stopped).toMatchObject({ resumable: true });
      expect(rowsWritten()).toBeGreaterThan(0);
      expect(rowsWritten()).toBeLessThan(planned);
      return { forgeId: stopped.forgeId, planned };
    }

    it('is taken up with the plan its journal names, drawing none, until every record of it is written', async () => {
      const { forgeId, planned } = await stoppedRun();
      const counted = draws();
      expect(runPlans()).toHaveLength(1);

      await resumeRun(forgeId);

      expect(draws()).toBe(counted);
      expect(lastAnswer().result).toMatchObject({ status: 'success', resumed: true });
      expect(rowsWritten()).toBe(planned);
    });

    it('is taken up where the target has room for what is left of the plan, and no more for all of it', async () => {
      const { forgeId, planned } = await stoppedRun();
      // The whole sample was fitted to 0.4 MB of the 1 MB left; 0.95 holds 0.36.
      limits['tgt-org'] = {
        ...(limits['tgt-org'] as object),
        DataStorageMB: { Max: 5, Remaining: 0.95 },
      };

      await resumeRun(forgeId);

      expect(lastAnswer().result).toMatchObject({ status: 'success', resumed: true });
      expect(rowsWritten()).toBe(planned);
    });

    it('is refused, nothing more written, where the target has no room for what is left, and says to free storage and take it up again', async () => {
      const { forgeId } = await stoppedRun();
      const before = rowsWritten();
      limits['tgt-org'] = {
        ...(limits['tgt-org'] as object),
        DataStorageMB: { Max: 5, Remaining: 0.3 },
      };

      await resumeRun(forgeId);

      expect(lastError()).toMatchObject({
        code: 'STORAGE_EXCEEDED',
        gate: { code: 'STORAGE_EXCEEDED', storage: { takenUp: true } },
      });
      expect(String(lastError().message)).toContain('then take the run up again');
      expect(rowsWritten()).toBe(before);
    });

    it('is retried with the plan of the run it retries, drawing none, and says so', async () => {
      const { forgeId, planned } = await stoppedRun();
      const counted = draws();

      await execute({ retryOf: forgeId });

      expect(draws()).toBe(counted);
      const retried = writeQuestions().at(-1)?.wholeOrg?.sample;
      expect(retried).toMatchObject({ ofTheRunRetried: true });
      expect(retried).not.toHaveProperty('drawnAgain');
      expect(lastAnswer().result).toMatchObject({
        status: 'success',
        retryOf: forgeId,
        sample: { drawnBy: 'dryRun', ofTheRunRetried: true },
      });
      expect(rowsWritten()).toBe(planned);
      // The run retried keeps its own beside its journal; the retry, which
      // wrote every record of it, keeps none.
      expect(runPlans()).toHaveLength(1);
    });

    it('is retried with a plan of its own, said, once the plan of the run it retries is gone', async () => {
      const { forgeId } = await stoppedRun();
      for (const name of runPlans()) {
        rmSync(path.join(storage, 'forge-runs', name), { recursive: true, force: true });
      }

      await execute({ retryOf: forgeId });

      expect(writeQuestions().at(-1)?.wholeOrg?.sample).toMatchObject({
        drawnBy: 'run',
        drawnAgain: 'planGone',
      });
      expect(writeQuestions().at(-1)?.wholeOrg?.sample).not.toHaveProperty('ofTheRunRetried');
    });

    it('is refused, nothing more written, when the plan its journal names is gone', async () => {
      const { forgeId } = await stoppedRun();
      const before = rowsWritten();
      for (const name of runPlans()) {
        rmSync(path.join(storage, 'forge-runs', name), { recursive: true, force: true });
      }

      await resumeRun(forgeId);

      expect(lastError()).toMatchObject({
        code: 'SAMPLE_PLAN_GONE',
        gate: { code: 'SAMPLE_PLAN_GONE' },
      });
      expect(rowsWritten()).toBe(before);
    });
  });

  describe('a run that ended with records refused', () => {
    /** A simulation, then its run, which the target refused two contacts of: the run's entry. */
    async function runWithContactsRefused(): Promise<ForgeExecutionResult> {
      await simulate();
      contactsRefused = 2;
      await execute();
      contactsRefused = 0;
      const { result } = lastAnswer();
      expect(result.status).toBe('partial');
      expect(result.remapInJournal).toBeUndefined();
      return result;
    }

    it('is retried with the plan of the run it retries, drawing none, and says so', async () => {
      const ended = await runWithContactsRefused();
      const counted = draws();

      await execute({ retryOf: ended.forgeId });

      expect(draws()).toBe(counted);
      const retried = writeQuestions().at(-1)?.wholeOrg?.sample;
      expect(retried).toMatchObject({ ofTheRunRetried: true });
      expect(retried).not.toHaveProperty('drawnAgain');
      expect(lastAnswer().result).toMatchObject({
        status: 'success',
        retryOf: ended.forgeId,
        sample: { drawnBy: 'dryRun', ofTheRunRetried: true },
      });
    });

    it('keeps its plan, beside its journal, for as long as the history keeps the run', async () => {
      const ended = await runWithContactsRefused();

      expect(ended.journalId).toBeDefined();
      expect(runPlans()).toHaveLength(1);
    });

    it('keeps no plan once every record of it is written', async () => {
      await simulate();
      await execute();

      expect(lastAnswer().result).toMatchObject({ status: 'success' });
      expect(lastAnswer().result.journalId).toBeUndefined();
      expect(runPlans()).toHaveLength(0);
    });
  });

  describe('as the panels open', () => {
    it('removes the plans of samples and the roots simulations kept a day or more before, and keeps the others', async () => {
      const now = new Date('2026-11-15T08:30:00.000Z');
      const oldRoots = dryRunRootPlanPathOf(storage, 'old-setup');
      const newRoots = dryRunRootPlanPathOf(storage, 'new-setup');
      const roots = (readAt: Date) => ({
        sourceOrgId: 'src-org',
        fingerprint: '',
        objectApiName: 'Account',
        from: 'records' as const,
        readAt: readAt.toISOString(),
        ids: [fakeId('001', 'S', 1)],
      });
      await keepRootPlan(oldRoots, roots(new Date('2026-11-14T08:00:00.000Z')));
      await keepRootPlan(newRoots, roots(new Date('2026-11-15T08:00:00.000Z')));
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-14T08:00:00.000Z'));
      await simulate();
      const old = lastAnswer().wholeOrgDryRun?.sample?.plan.path ?? '';
      vi.setSystemTime(new Date('2026-11-15T08:00:00.000Z'));
      await simulate({ ...SAMPLE, sample: { seed: 2 } });
      const recent = lastAnswer().wholeOrgDryRun?.sample?.plan.path ?? '';
      vi.setSystemTime(now);

      openWindow();
      await handler.sweepSimulationPlans();

      expect(existsSync(old)).toBe(false);
      expect(existsSync(recent)).toBe(true);
      expect(existsSync(oldRoots)).toBe(false);
      expect(existsSync(newRoots)).toBe(true);
    });

    it('has the run of a setup whose plan went say the plan was a day old, in a window that never simulated it', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-14T08:00:00.000Z'));
      await simulate();
      vi.setSystemTime(new Date('2026-11-15T08:30:00.000Z'));
      openWindow();
      await handler.sweepSimulationPlans();

      await execute();

      expect(writeQuestions()[0].wholeOrg?.sample).toMatchObject({
        drawnBy: 'run',
        drawnAgain: 'tooOld',
      });
      expect(lastAnswer().result.sample).toMatchObject({ drawnBy: 'run', drawnAgain: 'tooOld' });
    });

    // Windows keeps no POSIX modes, and the owner of every file is root's to remove.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'has the run of a setup whose plan went say so, when a plan beside it could not be removed',
      async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-14T08:00:00.000Z'));
        await simulate();
        // Past its day too, and its files cannot be unlinked: another user's run made it.
        const stuck = path.join(storage, 'forge-samples', 'stuck');
        mkdirSync(stuck, { recursive: true });
        writeFileSync(path.join(stuck, 'sample.json'), '{}');
        const drawn = new Date('2026-11-13T08:00:00.000Z');
        utimesSync(stuck, drawn, drawn);
        chmodSync(stuck, 0o500);
        try {
          vi.setSystemTime(new Date('2026-11-15T08:30:00.000Z'));
          openWindow();
          await handler.sweepSimulationPlans();

          expect(readdirSync(path.join(storage, 'forge-samples'))).toEqual(['stuck']);
          await execute();

          expect(lastAnswer().result.sample).toMatchObject({
            drawnBy: 'run',
            drawnAgain: 'tooOld',
          });
        } finally {
          chmodSync(stuck, 0o700);
        }
      },
    );

    it('keeps the plan of a run that ended with records refused, days after it, for its Retry to write', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-14T08:00:00.000Z'));
      await simulate();
      contactsRefused = 2;
      await execute();
      contactsRefused = 0;
      const ended = lastAnswer().result;
      expect(ended.status).toBe('partial');
      const counted = draws();
      vi.setSystemTime(new Date('2026-11-17T08:00:00.000Z'));
      openWindow();
      await handler.sweepSimulationPlans();

      expect(runPlans()).toHaveLength(1);
      await execute({ retryOf: ended.forgeId });

      expect(draws()).toBe(counted);
      expect(writeQuestions().at(-1)?.wholeOrg?.sample).toMatchObject({ ofTheRunRetried: true });
      expect(lastAnswer().result).toMatchObject({
        status: 'success',
        retryOf: ended.forgeId,
        sample: { ofTheRunRetried: true },
      });
    });
  });

  describe('a sample the target’s daily API requests hold', () => {
    /** 1 000 accounts and their contacts, room to spare for them, and `remaining` of 20 daily API requests. */
    function requestsLeft(remaining: number): void {
      limits['tgt-org'] = {
        ...(limits['tgt-org'] as object),
        DataStorageMB: { Max: 200, Remaining: 100 },
        DailyApiRequests: { Max: 20, Remaining: remaining },
      };
      source = sourceOrg(1_000);
      handler.setForgeOrchestrator(orchestratorOver(source), {
        targetAutomation: {
          readForGraph: vi.fn(async () => QUIET),
        } as unknown as TargetAutomationReader,
        runJournal: journalOnMemory(storage),
      });
    }

    // Every record fits the storage, not the 22 requests the target has
    // left: 23 to write them, the parents of the accounts filled in by a
    // second pass, and to read the target, and 2 to read whether it delivers
    // its emails. Drawn against the storage alone, the simulation said every
    // record fits, and the gate it said it would meet refused it for the
    // requests.
    it('is cut to what the requests leave, and says so, its gate letting it through', async () => {
      requestsLeft(22);

      await execute({ graph: wholeOrgGraph(1_000), config: { ...SAMPLE, dryRun: true } });

      const dry = (
        lastAnswer() as ReturnType<typeof lastAnswer> & {
          wholeOrgDryRun?: {
            sample?: WholeOrgSample;
            targetRequests: { estimate: number };
            wouldBeRefused: Array<{ code: string }>;
          };
        }
      ).wholeOrgDryRun;
      expect(dry?.sample?.budget.limitedBy).toBe('targetRequests');
      expect(dry?.sample?.rows).toBeGreaterThan(0);
      expect(dry?.sample?.rows).toBeLessThan(2_000);
      expect(dry?.targetRequests.estimate).toBeLessThanOrEqual(22);
      expect(dry?.wouldBeRefused).toEqual([]);

      await execute({ graph: wholeOrgGraph(1_000) });

      expect(lastAnswer().result).toMatchObject({ status: 'success' });
      expect(rowsWritten()).toBe(dry?.sample?.rows);
    });
  });

  describe('every record of a whole org past the target’s storage', () => {
    // 400 records of 2 KB take 0.8 MB; 0.6 MB left.
    const tight = (): void => {
      limits['tgt-org'] = {
        ...(limits['tgt-org'] as object),
        DataStorageMB: { Max: 5, Remaining: 0.6 },
      };
    };

    it('is refused with the offer of a sample that fits', async () => {
      tight();

      await execute({ config: EVERY_RECORD });

      const error = lastError();
      expect(error.code).toBe('STORAGE_EXCEEDED');
      expect(error.sampleOffer).toEqual({
        bytes: Math.floor(0.8 * 0.1 * MB),
        remainingMB: 0.6,
        maxMB: 5,
        share: 0.8,
        roundingMB: 0.5,
        limitedBy: 'storage',
      });
      expect(rowsWritten()).toBe(0);
    });

    it('is simulated with the same offer beside the refusal its run would meet', async () => {
      tight();

      await simulate(EVERY_RECORD);

      const answer = lastAnswer();
      expect(answer.sampleOffer).toMatchObject({ remainingMB: 0.6, limitedBy: 'storage' });
    });

    it('is offered nothing when it fits', async () => {
      // What the gate counts of the 2 MB said, the half MB of its rounding
      // set aside, holds every record.
      limits['tgt-org'] = {
        ...(limits['tgt-org'] as object),
        DataStorageMB: { Max: 5, Remaining: 2 },
      };
      await execute({ config: EVERY_RECORD });

      expect(lastAnswer()).not.toHaveProperty('sampleOffer');
    });

    // Run for real on a whole org into a Developer Edition with 5 MB left,
    // the gate counted the records alone and let them through, while a flow
    // no mute reaches opens a task under each contact: 2.34 MB more, past
    // what the target had, and no sample was offered.
    describe('with a flow of the target that creates a task under each contact', () => {
      /** The records fit, 0.8 MB of the 1 MB left; a task under each of the 200 contacts does not. */
      const withAFlow = (): void => {
        limits['tgt-org'] = {
          ...(limits['tgt-org'] as object),
          DataStorageMB: { Max: 5, Remaining: 1 },
        };
        handler.setForgeOrchestrator(orchestratorOver(source), {
          targetAutomation: {
            readForGraph: vi.fn(async (): Promise<ForgeTargetAutomation> => ({
              ...QUIET,
              objects: [
                {
                  objectApiName: 'Contact',
                  flows: [
                    {
                      apiName: 'Contact_Follow_Up_Task',
                      label: 'Contact follow-up task',
                      timing: 'afterSave',
                      startsOn: 'create',
                      condition: 'read',
                      permissions: [],
                      creates: ['Task'],
                    },
                  ],
                  triggers: [],
                },
              ],
            })),
          } as unknown as TargetAutomationReader,
          runJournal: journalOnMemory(storage),
        });
      };

      it('is simulated with what the flow creates counted against the storage, and the offer of a sample that fits', async () => {
        withAFlow();

        await simulate(EVERY_RECORD);

        const answer = lastAnswer() as ReturnType<typeof lastAnswer> & {
          wholeOrgDryRun?: { storage: { verdict: string; automationMB?: number } };
        };
        expect(answer.wholeOrgDryRun?.storage).toMatchObject({ verdict: 'exceeds' });
        expect(answer.wholeOrgDryRun?.storage.automationMB).toBeCloseTo((RECORDS * 2_048) / MB);
        expect(answer.sampleOffer).toMatchObject({ remainingMB: 1, limitedBy: 'storage' });
      });

      it('is refused for its storage, nothing written, with the offer of a sample that fits', async () => {
        withAFlow();

        await execute({ config: EVERY_RECORD });

        const error = lastError();
        expect(error.code).toBe('STORAGE_EXCEEDED');
        expect(error.message).toContain(
          "of it for what the target's automation creates under them",
        );
        expect(error.sampleOffer).toMatchObject({ remainingMB: 1, limitedBy: 'storage' });
        expect(rowsWritten()).toBe(0);
      });
    });
  });
});

describe('forge:sample-budget:request', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;

  beforeEach(() => {
    mockGetConn.mockReset();
    mockGetConn.mockImplementation(async (orgId: string) => {
      return {
        request: vi.fn(async () =>
          orgId === 'tgt-org'
            ? {
                DataStorageMB: { Max: 5, Remaining: 4.5 },
                DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
              }
            : { DailyApiRequests: { Max: 100_000, Remaining: 80_000 } },
        ),
      } as never;
    });
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
      orgRegistry: {},
      services: { getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback },
      nextId: () => String(++n),
    } as unknown as HandlerDeps;
    handler = new ForgeHandler(deps);
  });

  function ask(config: ForgeConfig): Promise<boolean> {
    return handler.handle(
      inboundRequest({
        id: 'wv-budget',
        type: 'forge:sample-budget:request',
        timestamp: Date.now(),
        payload: { graph: wholeOrgGraph(), config },
      } as BaseMessage),
    );
  }

  const answers = () =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> });

  it('says what every record takes, what a sample may take and what drawing it reads, for the target it was asked of', async () => {
    expect(await ask(EVERY_RECORD)).toBe(true);

    const [answer] = answers();
    expect(answer).toMatchObject({
      type: 'forge:sample-budget:response',
      correlationId: 'wv-budget',
    });
    const { targetOrgId, budget } = answer.payload as {
      targetOrgId: string;
      budget: ForgeSampleBudget;
    };
    expect(targetOrgId).toBe('tgt-org');
    expect(budget.wholeOrg).toMatchObject({ verdict: 'fits', remainingMB: 4.5 });
    expect(budget.budget).toMatchObject({ bytes: Math.floor(0.8 * 4 * MB), limitedBy: 'storage' });
    // A count of each object's roots, and a page of the accounts' ids; a
    // contact cannot go without its account, and none is a root.
    expect(budget.planReads.source).toMatchObject({
      verdict: 'fits',
      estimate: 3,
      remaining: 80_000,
    });
  });

  it('holds the sample to the MB asked', async () => {
    await ask({ ...SAMPLE, sample: { withinMB: 1 } });

    const { budget } = answers()[0].payload as { budget: ForgeSampleBudget };
    expect(budget.budget).toMatchObject({ bytes: MB, withinMB: 1, limitedBy: 'within' });
  });

  it('prices a draw held to a filter of the roots, the source’s roots counted beside, as at most', async () => {
    await ask(EVERY_RECORD);
    const every = (answers()[0].payload as { budget: ForgeSampleBudget }).budget;

    await ask({ ...SAMPLE, sample: { rootWhere: { Account: "BillingCountry = 'France'" } } });

    const held = (answers()[1].payload as { budget: ForgeSampleBudget }).budget;
    // The accounts counted a second time, without their filter.
    expect(held.planReads.source.estimate).toBe(every.planReads.source.estimate + 1);
    expect(held.planReads).toMatchObject({ atMost: true });
    expect(every.planReads).not.toHaveProperty('atMost');
  });

  it('prices a draw held to a window, with strata, as at most', async () => {
    await ask({
      ...SAMPLE,
      sample: {
        window: { field: 'CreatedDate', lastDays: 90 },
        strata: ['Account.RecordTypeId'],
      },
    });

    const { budget } = answers()[0].payload as { budget: ForgeSampleBudget };
    expect(budget.planReads).toMatchObject({ atMost: true });
  });

  it('is refused of a config walked from a record', async () => {
    await ask({
      ...EVERY_RECORD,
      inputMode: 'record',
      depth: 'direct',
      recordId: fakeId('001', 'S', 1),
    });

    expect(answers()[0]).toMatchObject({
      type: 'forge:sample-budget:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
  });
});
