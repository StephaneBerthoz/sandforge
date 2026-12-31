import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BaseMessage,
  CheckpointListEntry,
  ForgeTargetAutomation,
  OrgCheckpoint,
  RunCheckpointTaken,
  SalesforceOrg,
  UUID,
} from '@sandforge/shared';
import {
  checkpointRefusalWords,
  OrgSafetyTier,
  pipelineCheckpointStepConfigSchema,
  pipelineRewindStepConfigSchema,
  rewindGrantDigest,
} from '@sandforge/shared';

import {
  CheckpointHandler,
  CheckpointStepRefused,
  type WindowWriters,
} from './CheckpointHandler.js';
import type { CheckpointFileDialogs, HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
import { OrgManager } from '../../core/connection/OrgManager.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  openCheckpointStore,
  type OrgCheckpointStore,
} from '../../modules/checkpoint/OrgCheckpointStore.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { newArchiveKey, parseArchiveKey } from '../../modules/checkpoint/checkpointArchive.js';
import { markDataChange, type DataChange } from '../../modules/checkpoint/dataChangeMarks.js';
import { appendToRewindLedger, rewindLedgerFileOf } from '../../modules/checkpoint/rewindLedger.js';
import { ReplayStore } from '../../modules/checkpoint/replay/replayStore.js';
import { referenceIdMappingFileName } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import {
  writePathOrderDefects,
  type BeforeRunAsk,
  type BeforeRunTake,
  type WritePathStep,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import { StepCancelledError } from '../../modules/automation/StepExecutor.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { MaskingCheckpointStore } from '../../modules/dataops/MaskingCheckpointStore.js';
import { RunsPutBack } from '../../modules/dataops/restoredRuns.js';
import { BackupSetStore, type BackupSet } from '../../modules/dataops/slices/backupSet.js';
import { RefusedRows } from '../../modules/dataops/slices/refusedRows.js';
import { mutedOfError } from '../../modules/forge/AutomationMuteLease.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { SandboxRefreshDetector } from '../../modules/monitor/SandboxRefreshDetector.js';
import type { SyncRunKept } from '../../modules/sync/SyncRunCreations.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import {
  memoryPermissionOrg,
  type MemoryPermissionOrgSetup,
} from '../../test/memoryPermissionOrg.js';
import {
  MEMORY_ORG_USER,
  type MemoryChild,
  type MemoryOrgRequest,
} from '../../test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { openMasking } from '../../test/openMasking.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { uncountedWritesOf } from '../../modules/forge/storageWritten.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The host of the Checkpoints page, on the memory org the bricks run on,
 * reached through a connection shaped as jsforce's: what each request
 * answers, on which channel, what it keeps on this machine, and what it
 * refuses — with the guard's words, never lifted by Production Guard.
 */

const ORG_ID = '00D000000000001AAA';
const REFRESHED_ORG_ID = '00D000000000009AAA';
const AUTOMATED_PROCESS = '005000000000002AAA';
const COLLEAGUE = '005000000000003AAA';
const REGISTERED = 'org-dev';

/** T0 on the org's clock. */
const T0 = Date.parse('2026-10-22T14:05:12.731Z');

// This machine's clock pinned a minute after T0, going on: what the store
// and the handler date by it — an undo's fifteen days, a checkpoint's expiry —
// reads as the tests' org does, whatever day they run. Left to the real one,
// every undo these tests offer was refused fifteen days after they were written.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 + 60_000, shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

const LONG_AGO = Date.parse('2026-10-01T09:00:00.000Z');
let clock = T0;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const STAMP_FIELDS = [
  { name: 'Id', label: 'Id', type: 'id', permissionable: false },
  { name: 'SystemModstamp', label: 'System Modstamp', type: 'datetime', permissionable: false },
  { name: 'CreatedDate', label: 'Created Date', type: 'datetime', permissionable: false },
  {
    name: 'CreatedById',
    label: 'Created By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  {
    name: 'LastModifiedDate',
    label: 'Last Modified Date',
    type: 'datetime',
    permissionable: false,
  },
  {
    name: 'LastModifiedById',
    label: 'Last Modified By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  { name: 'IsDeleted', label: 'Deleted', type: 'boolean', permissionable: false },
];
// Labelled as the org describes every field: what a rewind's give-back reads them by.
const writable = (name: string) => ({
  name,
  label: name,
  type: 'string',
  createable: true,
  updateable: true,
  nillable: true,
});
const FIELDS: Record<string, unknown[]> = {
  Account: [...STAMP_FIELDS, writable('Name')],
  Case: [...STAMP_FIELDS, writable('Subject')],
};

/**
 * The memory org as the handler reaches it: a global describe, `/limits`, its
 * record and its user; its updates made, as a rewind's give-back sends them.
 */
class HandlerTestOrg extends MemoryRestoreOrg {
  limits = { Max: 5_000_000, Remaining: 4_999_000 };
  /** Its daily email limits, as `/limits` lists them: none unless told. */
  emailLimits: Record<string, { Max: number; Remaining: number }> = {};
  /** Whether each read of its clock moves it a second, as time passes during a rewind. */
  ticking = false;

  constructor(
    says: { sandbox?: boolean; edition?: string } = {},
    children: Readonly<Record<string, readonly MemoryChild[]>> = {},
  ) {
    super(children, { now: () => clock });
    clock = LONG_AGO;
    for (const [name, fields] of Object.entries(FIELDS)) this.changeSchema(name, fields);
    this.add('Organization', {
      Id: ORG_ID,
      IsSandbox: says.sandbox ?? true,
      OrganizationType: says.edition ?? 'Enterprise Edition',
    });
    this.add('UserPermissionAccess', {
      Id: '0Up000000000001AAA',
      PermissionsViewAllData: true,
      PermissionsModifyAllData: true,
      PermissionsViewEncryptedData: false,
      PermissionsEmailSingle: true,
    });
    this.add('User', { Id: AUTOMATED_PROCESS, UserType: 'AutomatedProcess' });
    this.add('Account', { Id: id('001', 1), Name: 'Northwind' });
    this.add('Account', { Id: id('001', 2), Name: 'Contoso' });
    this.add('Case', { Id: id('500', 1), Subject: 'Broken' });
    clock = T0;
  }

  override async describeGlobal(): Promise<unknown> {
    this.requests++;
    return {
      sobjects: Object.keys(FIELDS).map((name) => ({
        name,
        label: name,
        queryable: true,
        createable: true,
        updateable: true,
        deletable: true,
        layoutable: true,
      })),
    };
  }

  override async request(request: MemoryOrgRequest): Promise<unknown> {
    if (request.method === 'GET' && request.url.endsWith('/limits')) {
      this.requests++;
      return { DailyApiRequests: this.limits, ...this.emailLimits };
    }
    return super.request(request);
  }

  override async serverTime(): Promise<string> {
    if (this.ticking) clock += 1_000;
    return super.serverTime();
  }
}

/**
 * The org behind a connection shaped as jsforce's, as every read of the
 * handler and its snapshot takes it, and as a rewind and an undo write through
 * it: updates and deletes by object, undeletes by SOAP.
 */
function connectionOf(org: HandlerTestOrg, onQuery?: (soql: string) => void) {
  return {
    get version() {
      return org.version;
    },
    request: (request: MemoryOrgRequest) => org.request(request),
    query: (soql: string, options?: { scanAll?: boolean }) => {
      onQuery?.(soql);
      return org.query(soql, options);
    },
    queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
    describe: (objectApiName: string) => org.describe(objectApiName),
    describeGlobal: () => org.describeGlobal(),
    tooling: { describeGlobal: () => Promise.resolve({ sobjects: [] }) },
    sobject: (objectApiName: string) => ({
      update: (records: Array<Record<string, unknown>>) => org.update(objectApiName, records),
      create: (records: Array<Record<string, unknown>>) => org.create(objectApiName, records),
      destroy: (ids: string[]) => org.destroy(objectApiName, ids),
    }),
    soap: {
      getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
      getUserInfo: async () => ({ userId: await org.userId() }),
      undelete: (ids: string[]) => org.undelete(ids),
    },
  };
}

function registered(overrides: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id: REGISTERED as UUID,
    alias: 'DEV-SB',
    username: 'tester@example.com',
    instanceUrl: 'https://example.my.salesforce.com',
    orgId: ORG_ID,
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.MEDIUM,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '66.0', edition: 'Enterprise Edition' },
    status: 'connected',
    lastConnected: '2026-10-01T09:00:00.000Z',
    tags: [],
    ...overrides,
  };
}

type Posted = BaseMessage & { payload: Record<string, unknown> };

interface Harness {
  handler: CheckpointHandler;
  org: HandlerTestOrg;
  store: OrgCheckpointStore;
  registry: BackgroundOperationRegistry;
  tracker: LiveOperationTracker;
  detector: SandboxRefreshDetector;
  orgManager: OrgManager;
  posted: Posted[];
  logs: string[];
  /** The audit trail the handler records into, newest first. */
  trail: () => ReturnType<AuditTrailStore['list']>['entries'];
  productionGuard: { check: ReturnType<typeof vi.fn>; confirmIfNeeded: ReturnType<typeof vi.fn> };
  /** Called with every statement the org is sent through the connection. */
  onQuery: (hook: (soql: string) => void) => void;
  send: (id: string, type: string, payload?: unknown) => Promise<boolean>;
  /** The messages answering request `id`, by type. */
  answers: (id: string) => Posted[];
}

const dirs: string[] = [];
const trackers: LiveOperationTracker[] = [];
/** What each harness of the test under way posted. */
const postedByEach: Posted[][] = [];

/**
 * Codes the page words by more than the sentence: what they carry beside it,
 * the words every page has for them, or a Stop the person asked for. A
 * payload the page never sends, and what the disk answered, have none.
 */
const WORDED_ELSEWHERE: ReadonlySet<string> = new Set([
  'EMAILS_DELIVERED',
  'REWIND_PREDATES_ERASURE',
  'MUTE',
  'GUARD_DECLINED',
  'CANCELLED',
  // Why the disk refused the file, and its name.
  'SAVE_REFUSED',
  'INVALID_PAYLOAD',
  'EXPORT_ERROR',
]);

/** The refusals of `posted` the page would show in the words of the extension, each as its code and them. */
function unworded(posted: readonly Posted[]): string[] {
  return posted
    .filter(({ type }) => type === 'checkpoint:error')
    .flatMap(({ payload }) => {
      const {
        code,
        message,
        alone,
        alsoRefused = [],
      } = payload as {
        code: string;
        message: string;
        alone?: string;
        alsoRefused?: Array<{ code: string; message: string }>;
      };
      return [{ code, message: alone ?? message }, ...alsoRefused];
    })
    .filter(
      ({ code, message }) =>
        !WORDED_ELSEWHERE.has(code) && checkpointRefusalWords(message) === undefined,
    )
    .map(({ code, message }) => `${code}: ${message}`);
}

beforeEach(() => {
  clock = T0;
});

afterEach(() => {
  const posted = postedByEach.splice(0).flat();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const tracker of trackers.splice(0)) tracker.dispose();
  vi.mocked(getJsforceConnection).mockReset();
  // Each refusal the page is answered is one it says in its own language.
  expect(unworded(posted)).toEqual([]);
});

function harness(
  options: {
    org?: HandlerTestOrg;
    registered?: SalesforceOrg;
    writers?: WindowWriters;
    self?: { pid: number; startedAt: string };
    /** The window's dialogs the page's Export… and Import… pick their file in. */
    checkpointFiles?: CheckpointFileDialogs;
    /** The window's SandForge settings, by key without its `sandforge.`; none unless told. */
    settings?: Record<string, unknown>;
    /** What the window calls a checkpoint before a run; in English unless told. */
    beforeRunName?: string;
  } = {},
): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-checkpoint-host-'));
  dirs.push(dir);
  const opened = openCheckpointStore({ root: join(dir, 'store'), locksDir: join(dir, 'locks') });
  if ('refusal' in opened) throw new Error(`no store: ${opened.refusal.reason}`);
  const org = options.org ?? new HandlerTestOrg();
  const orgManager = new OrgManager();
  orgManager.addOrg(options.registered ?? registered());
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  const detector = new SandboxRefreshDetector({ configStore, orgManager, now: () => new Date(T0) });
  const registry = new BackgroundOperationRegistry();
  const tracker = new LiveOperationTracker();
  trackers.push(tracker);
  // Lets everything through, an override included: the checkpoint's own
  // guard is what refuses a production org, and nothing asks this one.
  const productionGuard = {
    check: vi.fn(() => ({ allowed: true, requiresConfirmation: false, warnings: [] })),
    confirmIfNeeded: vi.fn(() => Promise.resolve(true)),
    hasOverride: vi.fn(() => true),
  };
  const posted: Posted[] = [];
  postedByEach.push(posted);
  const logs: string[] = [];
  let ids = 0;
  const deps = {
    log: (line: string) => logs.push(line),
    broker: { postToWebview: (message: Posted) => posted.push(message) },
    stateSync: {},
    orgManager,
    orgRegistry: {},
    configStore,
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: {
      backgroundRegistry: registry,
      productionGuard,
      ...(options.checkpointFiles ? { checkpointFiles: options.checkpointFiles } : {}),
    },
    nextId: () => `ext-${++ids}`,
    sandboxRefreshes: detector,
    ...(options.settings || options.beforeRunName
      ? {
          services: {
            getSandforgeSetting: <T>(key: string, fallback: T): T =>
              (options.settings?.[key] as T | undefined) ?? fallback,
            ...(options.beforeRunName ? { beforeRunName: () => options.beforeRunName } : {}),
          },
        }
      : {}),
  } as unknown as HandlerDeps;
  let hook: (soql: string) => void = () => undefined;
  vi.mocked(getJsforceConnection).mockImplementation(
    async () => connectionOf(org, (soql) => hook(soql)) as never,
  );
  const handler = new CheckpointHandler(
    deps,
    options.writers,
    options.self ?? { pid: process.pid, startedAt: new Date().toISOString() },
  );
  handler.setStore(opened.store);
  handler.setLiveOperationTracker(tracker);
  return {
    handler,
    org,
    store: opened.store,
    registry,
    tracker,
    detector,
    orgManager,
    posted,
    logs,
    trail: () => new AuditTrailStore(configStore).list().entries,
    productionGuard,
    onQuery: (next) => {
      hook = next;
    },
    send: (requestId, type, payload) =>
      handler.handle(
        inboundRequest({
          id: requestId,
          type,
          timestamp: Date.now(),
          ...(payload !== undefined ? { payload } : {}),
        } as BaseMessage),
      ),
    answers: (requestId) => posted.filter((message) => message.correlationId === requestId),
  };
}

/** The one answer to `requestId`: its response, or its error. */
function answerOf(h: Harness, requestId: string): Posted {
  const answers = h.answers(requestId);
  expect(answers).toHaveLength(1);
  return answers[0];
}

const TAKE = { orgId: REGISTERED, name: 'Before UAT', mode: 'everything', keepDays: 30 };

/** Take a checkpoint through the handler, and give back its id. */
async function taken(h: Harness, requestId = 'wv-take-1'): Promise<string> {
  await h.send(requestId, 'checkpoint:take', TAKE);
  const answer = answerOf(h, requestId);
  expect(answer.type).toBe('checkpoint:take:response');
  return (answer.payload.checkpoint as { checkpointId: string }).checkpointId;
}

/** A Sync run's file, of the registered org, with no end. */
function syncRun(extra: Partial<SyncRunKept> = {}): SyncRunKept {
  return {
    runId: 'sync-run-1',
    configId: 'config-1',
    configName: 'Accounts',
    sourceOrgId: 'org-source',
    targetOrgId: REGISTERED,
    startedAt: new Date(T0 - 60_000).toISOString(),
    ...extra,
  } as SyncRunKept;
}

describe('CheckpointHandler — the take', () => {
  it('takes a checkpoint under the id of its request: progress on that id, listed in the registry and in Live Operations, answered with the checkpoint it kept', async () => {
    const h = harness();

    await h.send('wv-take-1', 'checkpoint:take', TAKE);

    const answer = answerOf(h, 'wv-take-1');
    expect(answer.type).toBe('checkpoint:take:response');
    expect(answer.payload.operationId).toBe('wv-take-1');
    const checkpoint = answer.payload.checkpoint as {
      checkpointId: string;
      name: string;
      status: string;
    };
    expect(checkpoint).toMatchObject({ name: 'Before UAT', status: 'ready' });
    expect((await h.store.list()).map((entry) => entry.checkpointId)).toEqual([
      checkpoint.checkpointId,
    ]);
    // What it sent, counted on the connection the handler opened, phase by
    // phase beside what it estimated: here the composites, which go through
    // the connection's requests as jsforce's do.
    const requests = answer.payload.requests as { total: number; byPhase: Record<string, number> };
    const estimate = answer.payload.estimate as { requestsByPhase?: Record<string, number> };
    expect(requests.total).toBe(Object.values(requests.byPhase).reduce((a, b) => a + b, 0));
    // The counts, then what the next phases read of the objects holding records.
    expect(requests.byPhase).toMatchObject({ counts: 2, bin: 1 });
    expect(estimate.requestsByPhase).toMatchObject({ counts: 2, bin: 1, stability: 2 });
    const operation = (type: string) =>
      h.posted.filter(
        (message) =>
          message.type === type &&
          (message.payload as { operationId?: unknown }).operationId === 'wv-take-1',
      );
    expect(operation('operation:started')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          module: 'checkpoint',
          action: 'checkpoint_take',
        }) as unknown,
      }),
    ]);
    expect(operation('operation:progress').length).toBeGreaterThan(0);
    expect(operation('operation:completed')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          result: expect.objectContaining({ status: 'success' }),
        }) as unknown,
      }),
    ]);
    await Promise.resolve();
    expect(h.registry.get('wv-take-1')).toMatchObject({
      module: 'checkpoint',
      status: 'completed',
    });
    expect(h.tracker.get('wv-take-1')).toMatchObject({ module: 'checkpoint', status: 'completed' });
  });

  it('refuses a production org with the checkpoint guard’s words, whatever Production Guard would let through, and keeps nothing', async () => {
    const h = harness({
      org: new HandlerTestOrg({ sandbox: false, edition: 'Enterprise Edition' }),
      registered: registered({ orgType: 'Production' }),
    });

    await h.send('wv-take-1', 'checkpoint:take', TAKE);

    const answer = answerOf(h, 'wv-take-1');
    expect(answer).toMatchObject({
      type: 'checkpoint:error',
      payload: {
        code: 'PRODUCTION',
        retryable: false,
        message: expect.stringContaining(
          'SandForge never takes a checkpoint of, or rewinds, a production org',
        ) as unknown,
      },
    });
    expect(h.productionGuard.check).not.toHaveBeenCalled();
    expect(h.productionGuard.confirmIfNeeded).not.toHaveBeenCalled();
    expect(await h.store.list()).toEqual([]);
  });

  it('stops a take from Live Operations’ Cancel between two reads: answered CANCELLED, nothing kept', async () => {
    const h = harness();
    h.onQuery((soql) => {
      if (/^SELECT Id, SystemModstamp, CreatedDate/.test(soql)) h.registry.abort('wv-take-1');
    });

    await h.send('wv-take-1', 'checkpoint:take', TAKE);

    expect(answerOf(h, 'wv-take-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'CANCELLED', retryable: true },
    });
    expect(await h.store.list()).toEqual([]);
    expect(h.registry.get('wv-take-1')?.status).toBe('aborted');
    expect(h.tracker.get('wv-take-1')?.status).toBe('cancelled');
  });

  it('takes a Stop sent while the org is still being reached: the take never starts', async () => {
    const h = harness();
    const conn = connectionOf(h.org);
    vi.mocked(getJsforceConnection).mockImplementation(async () => {
      // The page's Stop: `execution:abort` with the request's id.
      expect(h.registry.cancelBeforeStart('wv-take-1')).toBe(true);
      return conn as never;
    });

    await h.send('wv-take-1', 'checkpoint:take', TAKE);

    expect(answerOf(h, 'wv-take-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'CANCELLED' },
    });
    expect(h.registry.has('wv-take-1')).toBe(false);
    expect(h.posted.some((message) => message.type === 'operation:started')).toBe(false);
    expect(h.org.requests + h.org.soapCalls).toBe(0);
  });

  it('refuses a take while a Sync run of this window writes to the org, and while a run of another process alive does', async () => {
    const ofThisWindow = harness({ writers: { isRunning: (runId) => runId === 'sync-run-1' } });
    ofThisWindow.handler.setRunFiles('sync', { list: () => Promise.resolve([syncRun()]) });

    await ofThisWindow.send('wv-take-1', 'checkpoint:take', TAKE);

    expect(answerOf(ofThisWindow, 'wv-take-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: {
        code: 'RUN_WRITING',
        retryable: true,
        message:
          'A SandForge run is writing to DEV-SB: take the checkpoint once it has ended. No record was read.',
      },
    });
    expect(await ofThisWindow.store.list()).toEqual([]);

    // A Seed run another window writes, its file naming that window's process.
    const elsewhere = harness({
      self: { pid: process.pid + 1, startedAt: new Date().toISOString() },
    });
    elsewhere.handler.setRunFiles('seed', {
      list: () =>
        Promise.resolve([
          syncRun({
            runId: 'seed-run-1',
            targetOrgId: 'another-entry',
            targetOrganizationId: ORG_ID,
            writer: { pid: process.pid, hostStartedAt: new Date().toISOString() },
            lastWriteAt: new Date().toISOString(),
          }),
        ]),
    });
    await elsewhere.send('wv-take-1', 'checkpoint:take', TAKE);
    expect(answerOf(elsewhere, 'wv-take-1').payload.code).toBe('RUN_WRITING');
  });

  it('refuses a take while a run of this window whose handler says it writes to the org does — a Forge clone, a Frozen load, a DataOps restore, an Autopilot run, a Real-Time session — and takes one once runs have ended', async () => {
    let forgeWriting = true;
    const h = harness({
      writers: { writingTo: (orgId) => forgeWriting && orgId === REGISTERED },
    });
    h.handler.setRunFiles('sync', {
      list: () => Promise.resolve([syncRun({ end: { at: new Date(T0).toISOString() } as never })]),
    });

    await h.send('wv-take-1', 'checkpoint:take', TAKE);
    expect(answerOf(h, 'wv-take-1').payload.code).toBe('RUN_WRITING');

    forgeWriting = false;
    await h.send('wv-take-2', 'checkpoint:take', TAKE);
    expect(answerOf(h, 'wv-take-2').type).toBe('checkpoint:take:response');
  });

  it('refuses a malformed take on the domain’s error channel, before anything is asked of the org', async () => {
    const h = harness();

    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, keepDays: -1 });

    expect(answerOf(h, 'wv-take-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('says an expired scratch org is one, as its checkpoints are words', async () => {
    const h = harness();
    vi.mocked(getJsforceConnection).mockRejectedValue(
      new OrgConnectionError('SCRATCH_ORG_EXPIRED', REGISTERED, 'expired on 2026-10-01'),
    );

    await h.send('wv-take-1', 'checkpoint:take', TAKE);

    expect(answerOf(h, 'wv-take-1').payload).toMatchObject({
      code: 'SCRATCH_EXPIRED',
      message:
        'DEV-SB is a scratch org that has expired: its checkpoints no longer rewind it. A ' +
        'checkpoint returns the org it was taken of to a moment; replayed in another org, it ' +
        'sets its records up there again, with new Ids, without its own org.',
    });
  });
});

describe('CheckpointHandler — the scope', () => {
  it('answers what a take would hold and cost, reading no record, with the refusal it would meet', async () => {
    const h = harness({ writers: { isRunning: () => true } });
    h.handler.setRunFiles('sync', { list: () => Promise.resolve([syncRun()]) });
    const asked: string[] = [];
    h.onQuery((soql) => asked.push(soql));

    await h.send('wv-scope-1', 'checkpoint:scope', { orgId: REGISTERED, mode: 'everything' });

    const answer = answerOf(h, 'wv-scope-1');
    expect(answer.type).toBe('checkpoint:scope:response');
    expect(answer.payload).toMatchObject({
      orgId: REGISTERED,
      mode: 'everything',
      estimate: { records: 3, apiRequestsLeft: 4_999_000 },
      refusal: { code: 'RUN_WRITING' },
    });
    // What it would hold of the org's files goes to the page with the rest:
    // the take says the files it keeps, and what it cannot see of them.
    expect(answer.payload.files).toEqual({ held: false, queryAllFiles: false, addedToPicked: [] });
    expect(
      (answer.payload.objects as Array<{ objectApiName: string }>)
        .map((o) => o.objectApiName)
        .sort(),
    ).toEqual(['Account', 'Case']);
    expect(asked.filter((soql) => /SELECT Id, SystemModstamp/.test(soql))).toEqual([]);
    expect(await h.store.list()).toEqual([]);
  });

  it('leaves out the objects the request excludes and holds the take to the limit it names, as the command line asks', async () => {
    const h = harness();

    await h.send('wv-scope-1', 'checkpoint:scope', {
      orgId: REGISTERED,
      mode: 'everything',
      excluded: ['Case'],
      maxTotal: 2,
    });
    await h.send('wv-scope-2', 'checkpoint:scope', {
      orgId: REGISTERED,
      mode: 'everything',
      maxTotal: 2,
    });

    const excluded = answerOf(h, 'wv-scope-1');
    expect(excluded.type).toBe('checkpoint:scope:response');
    expect(excluded.payload.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Account', records: 2 }),
    ]);
    expect(excluded.payload.leftOut).toContainEqual({
      objectApiName: 'Case',
      code: 'excludedByUser',
      reason: 'Left out as asked.',
    });
    expect(excluded.payload.refusal).toBeUndefined();
    // The three records of both objects, past the limit of two.
    expect(answerOf(h, 'wv-scope-2').payload.refusal).toMatchObject({
      code: 'TOO_MANY_RECORDS',
      message: expect.stringContaining('hold 3 records in DEV-SB, past its limit of 2') as unknown,
    });
  });
});

/** The handler's org with a list custom setting of two rows, and its user's Customize Application. */
class SettingsTestOrg extends HandlerTestOrg {
  constructor() {
    super();
    this.changeSchema('Endpoints__c', [
      ...STAMP_FIELDS,
      { ...writable('Name'), nillable: false },
      writable('Value__c'),
    ]);
    clock = LONG_AGO;
    this.add('Endpoints__c', { Id: id('a0B', 1), Name: 'Billing', Value__c: 'https://a.example' });
    this.add('Endpoints__c', { Id: id('a0B', 2), Name: 'Shipping', Value__c: 'https://b.example' });
    clock = T0;
    this.all('UserPermissionAccess')[0].PermissionsCustomizeApplication = true;
  }

  override async describeGlobal(): Promise<unknown> {
    const global = (await super.describeGlobal()) as { sobjects: unknown[] };
    return {
      sobjects: [
        ...global.sobjects,
        {
          name: 'Endpoints__c',
          label: 'Endpoints',
          queryable: true,
          createable: true,
          updateable: true,
          deletable: true,
          layoutable: true,
          customSetting: true,
        },
      ],
    };
  }
}

describe('CheckpointHandler — custom settings', () => {
  it('offers the org’s custom settings with the scope, and holds those the request names', async () => {
    const h = harness({ org: new SettingsTestOrg() });

    await h.send('wv-scope-1', 'checkpoint:scope', { orgId: REGISTERED, mode: 'everything' });
    await h.send('wv-scope-2', 'checkpoint:scope', {
      orgId: REGISTERED,
      mode: 'everything',
      customSettings: ['Endpoints__c'],
    });

    const offered = [
      { objectApiName: 'Endpoints__c', label: 'Endpoints', kind: 'list', records: 2 },
    ];
    const none = answerOf(h, 'wv-scope-1').payload;
    const one = answerOf(h, 'wv-scope-2').payload;
    expect(none.customSettings).toEqual(offered);
    expect(one.customSettings).toEqual(offered);
    expect(
      (none.objects as Array<{ objectApiName: string }>).map((o) => o.objectApiName),
    ).not.toContain('Endpoints__c');
    expect(one.objects).toContainEqual(
      expect.objectContaining({ objectApiName: 'Endpoints__c', customSetting: 'list', records: 2 }),
    );
  });

  it('takes the custom settings its request names, each kept with its kind', async () => {
    const h = harness({ org: new SettingsTestOrg() });

    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, customSettings: 'all' });

    const answer = answerOf(h, 'wv-take-1');
    expect(answer.type).toBe('checkpoint:take:response');
    const checkpoint = answer.payload.checkpoint as {
      objects: Array<{ objectApiName: string; customSetting?: string }>;
    };
    expect(checkpoint.objects).toContainEqual(
      expect.objectContaining({ objectApiName: 'Endpoints__c', customSetting: 'list' }),
    );
  });

  it('refuses a take that names a custom setting by anything but its API name, before reaching the org', async () => {
    const h = harness({ org: new SettingsTestOrg() });

    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, customSettings: ['Account'] });

    expect(answerOf(h, 'wv-take-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });
});

describe('CheckpointHandler — what a take is asked beside its scope', () => {
  it('refuses a take past the limit its request names before reading a record, and keeps nothing', async () => {
    const h = harness();

    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, maxTotal: 2 });

    expect(answerOf(h, 'wv-take-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'TOO_MANY_RECORDS', retryable: false },
    });
    expect(await h.store.list()).toEqual([]);
  });

  it('takes the objects its request does not exclude, the excluded one named as left out', async () => {
    const h = harness();

    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, excluded: ['Case'], maxTotal: 2 });

    const answer = answerOf(h, 'wv-take-1');
    expect(answer.type).toBe('checkpoint:take:response');
    const checkpoint = answer.payload.checkpoint as {
      objects: Array<{ objectApiName: string }>;
      scope: { leftOut: Array<{ objectApiName: string; reason: string }> };
    };
    expect(checkpoint.objects.map((object) => object.objectApiName)).toEqual(['Account']);
    expect(checkpoint.scope.leftOut).toContainEqual({
      objectApiName: 'Case',
      code: 'excludedByUser',
      reason: 'Left out as asked.',
    });
  });
});

describe('CheckpointHandler — the list', () => {
  it('lists an org’s checkpoints from this machine alone, those of the org before its refresh marked as such', async () => {
    const h = harness();
    const before = await taken(h);
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await h.send('wv-list-1', 'checkpoint:list', { orgId: REGISTERED });
    expect(answerOf(h, 'wv-list-1').payload.checkpoints).toEqual([
      expect.objectContaining({ checkpointId: before, valid: true }),
    ]);

    // The sandbox answers as another org: refreshed.
    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');
    await h.send('wv-list-2', 'checkpoint:list', { orgId: REGISTERED });
    expect(answerOf(h, 'wv-list-2').payload.checkpoints).toEqual([
      expect.objectContaining({
        checkpointId: before,
        valid: false,
        why: 'refreshed',
        refreshedAt: new Date(T0).toISOString(),
      }),
    ]);

    await h.send('wv-list-3', 'checkpoint:list', { orgId: 'another-entry' });
    expect(answerOf(h, 'wv-list-3').payload.checkpoints).toEqual([]);
    await h.send('wv-list-4', 'checkpoint:list');
    expect(answerOf(h, 'wv-list-4').payload.checkpoints).toHaveLength(1);
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
    expect(
      await h.handler.keptBefore({
        orgId: REGISTERED,
        detectedAt: new Date(T0).toISOString(),
        evidence: 'connection',
        previousOrganizationId: ORG_ID.slice(0, 15),
        organizationId: REFRESHED_ORG_ID.slice(0, 15),
      }),
    ).toBe(1);
  });

  it('lists with each checkpoint its replays into other orgs, the registered org each went into and what a removal takes there, read from this machine alone', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    const QA = '00D000000000022EAA';
    h.orgManager.addOrg(
      registered({ id: 'org-qa' as UUID, alias: 'QA', orgId: QA, orgType: 'Scratch' }),
    );
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-checkpoint-replays-'));
    dirs.push(dir);
    const replays = new ReplayStore({ root: join(dir, 'replays') });
    h.handler.setReplayStore(replays);
    const choices = {
      owners: 'same' as const,
      customSettings: false,
      mask: false,
      contactPoints: 'neutralized' as const,
      objects: [],
      excluded: [],
      link: [],
    };
    const folder = await replays.record(
      {
        checkpointId,
        name: 'Before UAT',
        takenAt: new Date(T0).toISOString(),
        org: { organizationId: ORG_ID, alias: 'DEV-SB', tier: 'sandbox' },
      },
      { organizationId: QA, name: 'QA' },
      choices,
    );
    await replays
      .mappingStoreOf(folder, QA, { now: () => new Date('2026-11-12T10:05:00.000Z') })
      .persist(new Map([['Account-1', '001000000000001AAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
        startedAt: new Date('2026-11-12T10:01:00.000Z'),
      });
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await h.send('wv-list-replays', 'checkpoint:list', { orgId: REGISTERED });

    expect(answerOf(h, 'wv-list-replays').payload.checkpoints).toEqual([
      expect.objectContaining({
        checkpointId,
        replays: [
          {
            target: { organizationId: QA, name: 'QA', orgId: 'org-qa' },
            replayedAt: '2026-11-12T10:05:00.000Z',
            inPlace: 1,
            choices,
            records: expect.objectContaining({
              orgId: 'org-qa',
              loadedAt: '2026-11-12T10:05:00.000Z',
              created: [{ objectApiName: 'Account', count: 1 }],
              recorded: true,
            }),
          },
        ],
      }),
    ]);
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);

    // A replay after it, killed as its very first call went: told beside the
    // load before it, whose records a removal takes next.
    const started = '2026-11-12T11:00:00.000Z';
    const at = '2026-11-12T11:00:01.000Z';
    writeFileSync(
      join(
        folder.dir,
        referenceIdMappingFileName(QA).replace(/\.json$/, `.load-${Date.parse(started)}.ndjson`),
      ),
      [
        { journal: { startedAt: started, pid: 2_147_483_646 } },
        { clock: { at: started, ahead: 0 } },
        { at, object: 'Contact', sending: 3 },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );

    await h.send('wv-list-replays-2', 'checkpoint:list', { orgId: REGISTERED });

    expect(answerOf(h, 'wv-list-replays-2').payload.checkpoints).toEqual([
      expect.objectContaining({
        replays: [
          expect.objectContaining({
            records: expect.objectContaining({ loadedAt: '2026-11-12T10:05:00.000Z' }),
            callRecords: expect.objectContaining({
              orgId: 'org-qa',
              loadedAt: at,
              forItsCall: true,
              inFlightCall: { objectApiName: 'Contact', rows: 3, at, datable: true },
            }),
          }),
        ],
      }),
    ]);
  });

  it('lists a checkpoint never replayed without replays, and the list stands when the replays cannot be read', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-checkpoint-replays-'));
    dirs.push(dir);
    h.handler.setReplayStore(new ReplayStore({ root: join(dir, 'replays') }));

    await h.send('wv-list-none', 'checkpoint:list', { orgId: REGISTERED });
    const [entry] = answerOf(h, 'wv-list-none').payload.checkpoints as Array<
      Record<string, unknown>
    >;
    expect(entry.checkpointId).toBe(checkpointId);
    expect(entry).not.toHaveProperty('replays');

    writeFileSync(join(dir, 'replays'), 'not a folder');
    h.handler.setReplayStore({
      list: () => Promise.reject(new Error('unreadable')),
    } as unknown as ReplayStore);
    await h.send('wv-list-unread', 'checkpoint:list', { orgId: REGISTERED });
    expect(answerOf(h, 'wv-list-unread').payload.checkpoints).toEqual([
      expect.objectContaining({ checkpointId, valid: true }),
    ]);
    expect(
      h.logs.some((line) => line.includes('replays of the checkpoints could not be read')),
    ).toBe(true);
  });
});

describe('CheckpointHandler — the rewinds the histories mark runs by', () => {
  /** A rewind of `organizationId` kept in its ledger, under its lock. */
  async function kept(h: Harness, organizationId: string, rewindId: string): Promise<void> {
    const held = h.store.lock(organizationId, 'rewind');
    if (!('lock' in held)) throw new Error('the lock is held');
    try {
      await appendToRewindLedger(rewindLedgerFileOf(h.store.root, organizationId), held.lock, {
        kind: 'rewind',
        rewindId,
        checkpointId: 'ck-20261022-140512-aaaa',
        checkpointName: 'Before UAT',
        organizationId,
        mode: 'everything',
        objects: ['Account'],
        readFrom: '2026-10-22T14:05:12.000Z',
        takenAt: '2026-10-22T14:06:00.000Z',
        startedAt: '2026-10-22T16:00:00.000Z',
        endedAt: '2026-10-22T16:05:00.000Z',
        status: 'success',
        totals: { deleted: 1, restored: 0, undeleted: 0, recreated: 0 },
      });
    } finally {
      held.lock.release();
    }
  }

  it('answers each registered org’s rewinds from this machine alone, each with the orgs it is of', async () => {
    const h = harness();
    await kept(h, ORG_ID, 'rw-20261022-160000-aaaa');
    await kept(h, '00D000000000007AAA', 'rw-20261022-160000-bbbb');

    await h.send('wv-rewinds-1', 'checkpoint:rewinds', { orgIds: [REGISTERED] });
    await h.send('wv-rewinds-2', 'checkpoint:rewinds');

    for (const requestId of ['wv-rewinds-1', 'wv-rewinds-2']) {
      const answer = answerOf(h, requestId);
      expect(answer.type).toBe('checkpoint:rewinds:response');
      expect(answer.payload.rewinds).toEqual([
        expect.objectContaining({ rewindId: 'rw-20261022-160000-aaaa', orgIds: [REGISTERED] }),
      ]);
    }
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('answers a refreshed sandbox’s rewinds of the org before beside those since', async () => {
    const h = harness();
    await kept(h, ORG_ID, 'rw-20261022-160000-aaaa');
    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');
    await kept(h, REFRESHED_ORG_ID, 'rw-20261022-170000-cccc');

    await h.send('wv-rewinds-1', 'checkpoint:rewinds', { orgIds: [REGISTERED] });

    const rewinds = answerOf(h, 'wv-rewinds-1').payload.rewinds as Array<{
      rewindId: string;
      orgIds: string[];
    }>;
    expect(rewinds.map(({ rewindId, orgIds }) => [rewindId, orgIds]).sort()).toEqual([
      ['rw-20261022-160000-aaaa', [REGISTERED]],
      ['rw-20261022-170000-cccc', [REGISTERED]],
    ]);
  });

  it('leaves out a line of a ledger that does not parse, and names it in the log', async () => {
    const h = harness();
    await kept(h, ORG_ID, 'rw-20261022-160000-aaaa');
    const { appendFileSync } = await import('node:fs');
    appendFileSync(rewindLedgerFileOf(h.store.root, ORG_ID), '{"kind":"rewind"}\n');

    await h.send('wv-rewinds-1', 'checkpoint:rewinds', { orgIds: [REGISTERED] });

    expect(answerOf(h, 'wv-rewinds-1').payload).toMatchObject({
      rewinds: [{ rewindId: 'rw-20261022-160000-aaaa' }],
      // The history says so too: a run that rewind undid has no mark there.
      notices: [{ code: 'actNotes.ledgerLinesUnread', params: { count: 1 } }],
    });
    expect(h.logs).toContainEqual(
      expect.stringMatching(
        /^\[WARN\] Line 2 of the rewind ledger of 00D\w+ does not parse: left out$/,
      ),
    );
  });

  it('refuses a request that names no org in its list, one twice, or asks what it does not know', async () => {
    const h = harness();

    for (const [requestId, payload] of [
      ['wv-rewinds-1', { orgIds: [] }],
      ['wv-rewinds-2', { orgIds: [REGISTERED, REGISTERED] }],
      ['wv-rewinds-3', { orgIds: [REGISTERED], since: '2026-01-01' }],
    ] as const) {
      await h.send(requestId, 'checkpoint:rewinds', payload);
      const answer = answerOf(h, requestId);
      expect([answer.type, answer.payload.code]).toEqual(['checkpoint:error', 'INVALID_PAYLOAD']);
    }
  });
});

describe('CheckpointHandler — the preview', () => {
  it('answers what a rewind would do, what the org runs on the objects it writes, and what it costs', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    h.org.add('Case', { Id: id('500', 2), Subject: 'New', LastModifiedById: MEMORY_ORG_USER });
    clock = T0 + 120_000;
    const asked: Array<{ orgId: string; objects: readonly string[] }> = [];
    h.handler.setTargetAutomation({
      read: (orgId, objects) => {
        asked.push({ orgId, objects });
        return Promise.resolve({
          objectsRead: [...objects],
          objects: [],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 3,
        } satisfies ForgeTargetAutomation);
      },
    });

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });

    const answer = answerOf(h, 'wv-preview-1');
    expect(answer.type).toBe('checkpoint:preview:response');
    const diff = answer.payload.diff as {
      checkpointId: string;
      objects: Array<{ objectApiName: string }>;
    };
    expect(diff.checkpointId).toBe(checkpointId);
    expect(diff.objects.map((o) => o.objectApiName).sort()).toEqual(['Account', 'Case']);
    expect(asked).toEqual([
      { orgId: REGISTERED, objects: expect.arrayContaining(['Account', 'Case']) as unknown },
    ]);
    expect(answer.payload).toMatchObject({
      automation: { requests: 3 },
      estimate: { records: 2, apiRequestsLeft: 4_999_000 },
    });
    expect(answer.payload.refusal).toBeUndefined();
    expect(await h.store.list()).toHaveLength(1);
  });

  it('answers the emails the rewind’s writes would make the org send, and the refusal past what it has left today, which a rewind meets again (B11, H1)', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 0 } };
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Account_changed',
                  label: 'Account changed',
                  timing: 'afterSave',
                  startsOn: 'update',
                  condition: 'read',
                  permissions: [],
                  messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });

    const answer = answerOf(h, 'wv-preview-1');
    expect(answer.payload).toMatchObject({
      emails: [{ limit: 'SingleEmail', emails: 1, verdict: 'exceeds', remaining: 0, max: 15 }],
      refusal: { code: 'EMAILS' },
    });
    const previewId = (answer.payload.diff as { previewId: string }).previewId;
    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { acceptAutomation: true }),
    );
    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({
      code: 'EMAILS',
      retryable: true,
    });
  });

  it('answers a preview asked to mute for what still runs: the emails a bypass keeps quiet count against nothing and refuse nothing, the automation as read', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 0 } };
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Account_changed',
                  label: 'Account changed',
                  timing: 'afterSave',
                  startsOn: 'update',
                  condition: 'read',
                  permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
                  messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                },
              ],
              triggers: [],
            },
          ],
          bypassGrants: [
            {
              permission: 'Skip_Flows',
              permissionSets: [{ name: 'Flows_Bypass', label: 'Flows bypass', grants: 1 }],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });
    expect(answerOf(h, 'wv-preview-1').payload).toMatchObject({ refusal: { code: 'EMAILS' } });

    // The harness's user may not assign permission sets: the rewind's mute
    // is refused, and so the preview says.
    await h.send('wv-preview-0', 'checkpoint:preview', { checkpointId, muteAutomation: true });
    expect(answerOf(h, 'wv-preview-0').payload).toMatchObject({
      refusal: {
        code: 'MUTE',
        message: expect.stringContaining('cannot assign permission sets') as unknown,
      },
    });
    Object.assign(h.org.all('UserPermissionAccess')[0] ?? {}, {
      PermissionsAssignPermissionSets: true,
    });

    await h.send('wv-preview-2', 'checkpoint:preview', { checkpointId, muteAutomation: true });
    const muted = answerOf(h, 'wv-preview-2');
    expect(muted.type).toBe('checkpoint:preview:response');
    expect(muted.payload).not.toHaveProperty('refusal');
    expect(muted.payload).not.toHaveProperty('emails');
    expect(muted.payload).toMatchObject({
      automation: { objects: [{ objectApiName: 'Account' }] },
    });
  });

  it('answers whether the org delivers the emails in the preview, refuses the rewind unaccepted whatever its automation’s box says, and writes once the request accepts them', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.anonymousApex = { compiled: true, success: true };
    sendingEmail(h);

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });

    const answer = answerOf(h, 'wv-preview-1');
    expect(answer.payload).toMatchObject({
      deliverability: {
        reading: { level: 'all' },
        senders: [
          { objectApiName: 'Account', kind: 'flow', name: 'Account changed', why: 'email' },
        ],
      },
    });
    expect(answer.payload.refusal).toBeUndefined();
    const previewId = (answer.payload.diff as { previewId: string }).previewId;

    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { acceptAutomation: true }),
    );

    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({ code: 'EMAILS_DELIVERED' });
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'stopped',
      details: { code: 'EMAILS_DELIVERED' },
    });

    h.org.ticking = true;
    await h.send(
      'wv-rewind-2',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { acceptAutomation: true, acceptEmails: true }),
    );

    expect(resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response').status).toBe('success');
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'success',
      details: { deliverability: 'all', confirmed: 'emails' },
    });
  });

  it('names the box to the page that asked and the flag to the command line, which replays its request, for a rewind and an undo', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.anonymousApex = { compiled: true, success: true };
    sendingEmail(h);
    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });
    const previewId = (answerOf(h, 'wv-preview-1').payload.diff as { previewId: string }).previewId;
    const said = (requestId: string): string =>
      (answerOf(h, requestId).payload as { message: string }).message;
    const accepted = { acceptAutomation: true };

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId, accepted));
    await h.send(
      'wv-rewind-2',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { ...accepted, fromPage: true }),
    );

    expect(said('wv-rewind-1')).toContain('Add --accept-emails to rewind all the same');
    expect(said('wv-rewind-2')).toContain(
      'Tick "Let DEV-SB send these emails" in the preview to rewind all the same',
    );
    expect(said('wv-rewind-2')).not.toContain('--accept-emails');

    h.org.ticking = true;
    await h.send(
      'wv-rewind-3',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { ...accepted, acceptEmails: true }),
    );
    const { rewindId } = resultOf(h, 'wv-rewind-3', 'checkpoint:rewind:response');
    const undo = { checkpointId, rewindId, ...accepted };

    await h.send('wv-undo-1', 'checkpoint:undo', undo);
    await h.send('wv-undo-2', 'checkpoint:undo', { ...undo, fromPage: true });

    expect(said('wv-undo-1')).toContain('Add --accept-emails to undo all the same');
    expect(said('wv-undo-2')).toContain(
      "Tick the box for these emails in the undo's confirmation to undo all the same",
    );
    expect(said('wv-undo-2')).not.toContain('--accept-emails');
    // The words change, not the stop: both are refused under the emails' code.
    expect(answerOf(h, 'wv-undo-2').payload).toMatchObject({ code: 'EMAILS_DELIVERED' });
  });

  it('notes, before the first write of a rewind and of its undo, what each brings back, for a storage gate of the same org until it ends', async () => {
    // Two runs into one org at once did not see each other: the second's
    // gate read room the first was about to take.
    const registeredAs = '00D000000000077AAA';
    const h = harness({ registered: registered({ id: registeredAs as UUID }) });
    noAutomation(h);
    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, orgId: registeredAs });
    const take = answerOf(h, 'wv-take-1');
    expect(take.type).toBe('checkpoint:take:response');
    const { checkpointId } = take.payload.checkpoint as { checkpointId: string };
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const sized = (_objectApiName: string, rows: number): number => rows * 2 * 1024;
    const undelete = h.org.undelete.bind(h.org);
    const seen: Array<ReturnType<typeof uncountedWritesOf>> = [];
    h.org.undelete = (ids: string[]) => {
      seen.push(uncountedWritesOf(registeredAs, 100, sized));
      return undelete(ids);
    };

    h.org.ticking = true;
    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    const { rewindId } = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    expect(seen).toEqual([expect.objectContaining({ runs: 1, writing: 1 })]);
    // Ended: no longer taken off as still writing.
    expect(uncountedWritesOf(registeredAs, 100, sized)?.writing).toBeUndefined();

    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId,
      acceptAutomation: false,
    });
    expect(answerOf(h, 'wv-undo-1').type).toBe('checkpoint:undo:response');
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject({ writing: 1 });
    // Ended: no longer taken off as still writing.
    expect(uncountedWritesOf(registeredAs, 100, sized)?.writing).toBeUndefined();
  });

  it('says nothing was confirmed of the emails an org withholds, whatever the request accepts', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    sendingEmail(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');

    h.org.ticking = true;
    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { acceptAutomation: true, acceptEmails: true }),
    );

    expect(resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response').status).toBe('success');
    const [entry] = h.trail();
    expect(entry?.details).toMatchObject({ deliverability: 'withheld' });
    expect(entry?.details).not.toHaveProperty('confirmed');
  });

  it('refuses the preview of a checkpoint of the org before a refresh, without reaching the org', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });

    expect(answerOf(h, 'wv-preview-1').payload).toMatchObject({
      code: 'OTHER_ORG',
      message: expect.stringContaining(
        'This sandbox was refreshed on 2026-10-22 14:05 UTC: ',
      ) as unknown,
    });
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
  });

  it('refuses the preview of a checkpoint of a scratch org past its date, and of one it does not keep or cannot read', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    await h.store.update(checkpointId, (checkpoint) => ({
      ...checkpoint,
      org: { ...checkpoint.org, tier: 'scratch', scratchExpiresAt: '2026-10-01' },
    }));
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });
    expect(answerOf(h, 'wv-preview-1').payload.code).toBe('SCRATCH_EXPIRED');

    await h.send('wv-preview-2', 'checkpoint:preview', { checkpointId: 'ck-20261022-140000-zzzz' });
    expect(answerOf(h, 'wv-preview-2').payload.code).toBe('NOT_FOUND');

    writeFileSync(h.store.folderOf(ORG_ID, checkpointId).checkpointFile, '{ not json');
    await h.send('wv-preview-3', 'checkpoint:preview', { checkpointId });
    expect(answerOf(h, 'wv-preview-3').payload.code).toBe('DAMAGED');
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
  });

  it('gives the guard’s refusal of an org that is another one now as the guard words it', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    // Refreshed and not noticed yet: the org itself says it.
    h.org.edit('Organization', ORG_ID, { Id: REFRESHED_ORG_ID });

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });

    expect(answerOf(h, 'wv-preview-1').payload).toMatchObject({
      code: 'OTHER_ORG',
      retryable: false,
    });
  });
});

describe('CheckpointHandler — a checkpoint that no longer rewinds its org', () => {
  it('says of the org before a refresh that it no longer rewinds, and that it replays in another org', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });

    const { message } = answerOf(h, 'wv-preview-1').payload as { message: string };
    expect(message).toContain('which it no longer rewinds');
    expect(message).toContain('replayed in another org, it sets its records up there again');
    expect(message).not.toContain('can only be deleted');
  });

  it('exports it, refreshed or expired, without contacting any org: a teammate replays it in another', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-refreshed-export-'));
    dirs.push(dir);
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    const refreshed = await h.handler.exportCheckpoint({
      checkpointId,
      out: join(dir, 'refreshed.sfcheckpoint'),
      sandforgeVersion: '1.81.0',
    });
    await h.store.update(checkpointId, (checkpoint) => ({
      ...checkpoint,
      org: { ...checkpoint.org, tier: 'scratch', scratchExpiresAt: '2026-10-01' },
    }));
    const expired = await h.handler.exportCheckpoint({
      checkpointId,
      out: join(dir, 'expired.sfcheckpoint'),
      sandforgeVersion: '1.81.0',
    });

    expect(refreshed).toMatchObject({ exported: true, header: { checkpointId } });
    expect(expired).toMatchObject({ exported: true, header: { checkpointId } });
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
  });

  it('keeps it until it is deleted, so the sweep does not take it before it is replayed', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');

    await h.send('wv-keep-1', 'checkpoint:keep', { checkpointId, keep: true });

    expect(answerOf(h, 'wv-keep-1')).toMatchObject({
      type: 'checkpoint:keep:response',
      payload: { checkpoint: { expiresAt: null } },
    });
  });
});

describe('CheckpointHandler — changes on this machine', () => {
  it('renames a checkpoint, keeps it until it is deleted, and stops comparing fields, answering with it as it is now', async () => {
    const h = harness();
    const checkpointId = await taken(h);

    await h.send('wv-rename-1', 'checkpoint:rename', { checkpointId, name: 'Clean baseline' });
    await h.send('wv-keep-1', 'checkpoint:keep', { checkpointId, keep: true });
    await h.send('wv-ignore-1', 'checkpoint:ignore-fields', {
      checkpointId,
      fields: ['Case.Subject'],
    });

    expect(answerOf(h, 'wv-rename-1')).toMatchObject({
      type: 'checkpoint:rename:response',
      payload: { checkpoint: { name: 'Clean baseline' } },
    });
    expect(answerOf(h, 'wv-keep-1')).toMatchObject({
      type: 'checkpoint:keep:response',
      payload: { checkpoint: { expiresAt: null } },
    });
    expect(answerOf(h, 'wv-ignore-1')).toMatchObject({
      type: 'checkpoint:ignore-fields:response',
      payload: { checkpoint: { ignoredFields: ['Case.Subject'] } },
    });
    expect((await h.store.read(checkpointId))?.checkpoint).toMatchObject({
      name: 'Clean baseline',
      expiresAt: null,
      ignoredFields: ['Case.Subject'],
    });
  });

  it('changes nor deletes a checkpoint while a take, a rewind or an undo of its org holds the lock', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    const held = h.store.lock(ORG_ID, 'rewind', checkpointId);
    if (!('lock' in held)) throw new Error('lock not taken');
    try {
      await h.send('wv-rename-1', 'checkpoint:rename', { checkpointId, name: 'Clean baseline' });
      await h.send('wv-delete-1', 'checkpoint:delete', { checkpointIds: [checkpointId] });
    } finally {
      held.lock.release();
    }

    expect(answerOf(h, 'wv-rename-1').payload).toMatchObject({
      code: 'RUN_WRITING',
      message: expect.stringContaining('a rewind is writing') as unknown,
    });
    expect(answerOf(h, 'wv-delete-1').payload.code).toBe('RUN_WRITING');
    expect((await h.store.read(checkpointId))?.checkpoint?.name).toBe('Before UAT');
  });

  it('names the checkpoints a run held apart from those already gone, which nothing keeps', async () => {
    const h = harness();
    const held = await taken(h);
    // One of another org, which no run holds.
    const other = 'ck-20261022-150000-a1b2';
    const organizationId = '00D000000000009AAA';
    const first = (await h.store.read(held))?.checkpoint;
    if (!first) throw new Error('the first checkpoint is not kept');
    await h.store.create(organizationId, other);
    await h.store.write({
      ...first,
      checkpointId: other,
      org: { ...first.org, organizationId },
    });
    const lock = h.store.lock(ORG_ID, 'rewind', held);
    if (!('lock' in lock)) throw new Error('lock not taken');
    try {
      await h.send('wv-delete-1', 'checkpoint:delete', {
        checkpointIds: [held, other, 'ck-20261022-140000-zzzz'],
      });
    } finally {
      lock.lock.release();
    }

    expect(answerOf(h, 'wv-delete-1')).toMatchObject({ type: 'checkpoint:delete:response' });
    expect(answerOf(h, 'wv-delete-1').payload).toEqual({ deleted: [other], busy: [held] });
  });

  it('deletes checkpoints from this machine, the org untouched', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    const sent = h.org.requests + h.org.soapCalls;

    await h.send('wv-delete-1', 'checkpoint:delete', {
      checkpointIds: [checkpointId, 'ck-20261022-140000-zzzz'],
    });

    expect(answerOf(h, 'wv-delete-1')).toMatchObject({
      type: 'checkpoint:delete:response',
      payload: { deleted: [checkpointId] },
    });
    expect(await h.store.list()).toEqual([]);
    expect(h.org.requests + h.org.soapCalls).toBe(sent);
  });

  it('removes the checkpoints past their date as the panels open, naming each in the log', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    await h.store.update(checkpointId, (checkpoint) => ({
      ...checkpoint,
      expiresAt: '2026-10-01T00:00:00.000Z',
    }));

    await h.handler.sweep();

    expect(await h.store.list()).toEqual([]);
    expect(h.logs).toContainEqual(
      expect.stringContaining("Deleted checkpoint 'Before UAT' of DEV-SB"),
    );
  });
});

// ─── The rewind, and its undo ────────────────────────────────────────────────

/** A reader of what the org runs that finds nothing, read without a request. */
function noAutomation(h: Harness): void {
  h.handler.setTargetAutomation({
    read: (_orgId, objects) =>
      Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      } satisfies ForgeTargetAutomation),
  });
}

/** A reader of what the org runs that finds a flow emailing an owner as an account is updated. */
function sendingEmail(h: Harness): void {
  h.handler.setTargetAutomation({
    read: (_orgId, objects) =>
      Promise.resolve({
        objectsRead: [...objects],
        objects: [
          {
            objectApiName: 'Account',
            flows: [
              {
                apiName: 'Account_changed',
                label: 'Account changed',
                timing: 'afterSave',
                startsOn: 'update',
                condition: 'read',
                permissions: [],
                messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
              },
            ],
            triggers: [],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      } satisfies ForgeTargetAutomation),
  });
}

/** What the org holds of what the tests compare, live and in the bin: no stamp. */
function stateOf(org: HandlerTestOrg): Record<string, unknown> {
  const of = (rows: Array<Record<string, unknown>>) =>
    rows
      .map((row) => ({ Id: row.Id, Name: row.Name ?? null, Subject: row.Subject ?? null }))
      .sort((a, b) => String(a.Id).localeCompare(String(b.Id)));
  return {
    live: { Account: of(org.all('Account')), Case: of(org.all('Case')) },
    bin: { Account: of(org.inBin('Account')), Case: of(org.inBin('Case')) },
  };
}

/** A colleague's work since the checkpoint: an account renamed, a case created, another deleted. */
function changedSince(h: Harness): void {
  clock = T0 + 60_000;
  h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
  h.org.add('Case', { Id: id('500', 2), Subject: 'New', LastModifiedById: COLLEAGUE });
  h.org.trash('Case', id('500', 1), COLLEAGUE);
  clock = T0 + 120_000;
}

/** Preview the rewind to `checkpointId`, and give back the preview's id. */
async function previewed(h: Harness, checkpointId: string, requestId: string): Promise<string> {
  await h.send(requestId, 'checkpoint:preview', { checkpointId });
  const answer = answerOf(h, requestId);
  expect(answer.type).toBe('checkpoint:preview:response');
  return (answer.payload.diff as { previewId: string }).previewId;
}

/** A rewind's request: nothing accepted unless said. */
function rewindOf(checkpointId: string, previewId: string, accepted: Record<string, unknown> = {}) {
  return {
    checkpointId,
    previewId,
    acceptAutomation: false,
    acceptNoUndo: false,
    acceptRecreate: false,
    acceptOutside: false,
    acceptUnseen: false,
    ...accepted,
  };
}

/** The result a rewind or an undo answered `requestId` with, or a failed test. */
function resultOf(h: Harness, requestId: string, type: string) {
  const answer = answerOf(h, requestId);
  expect(answer.type, JSON.stringify(answer.payload)).toBe(type);
  return answer.payload.result as {
    rewindId: string;
    status: string;
    residual: unknown[];
    apiRequests: { used: number; beforeWriting?: number; leftToday: number };
    removedJournals?: unknown[];
  };
}

/** The operation messages carrying `operationId`, of `type`. */
function operationMessages(h: Harness, type: string, operationId: string): Posted[] {
  return h.posted.filter(
    (message) =>
      message.type === type &&
      (message.payload as { operationId?: unknown }).operationId === operationId,
  );
}

describe('CheckpointHandler — what an act notes beside its counts', () => {
  it('sends the page what a rewind and its undo could not keep, each as a key and what it holds', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    // A folder stands where the ledger of the org's rewinds is written.
    mkdirSync(rewindLedgerFileOf(h.store.root, ORG_ID));
    h.org.ticking = true;

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    const rewound = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    expect(rewound).toMatchObject({
      status: 'success',
      notices: [
        {
          code: 'actNotes.ledgerUnwritten',
          params: { why: expect.stringMatching(/^E[A-Z]+: /) as string },
          message: expect.stringMatching(
            /^The rewind could not be kept in the org’s rewind ledger/,
          ),
        },
      ],
    });

    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId: rewound.rewindId,
      acceptAutomation: false,
    });
    expect(resultOf(h, 'wv-undo-1', 'checkpoint:undo:response')).toMatchObject({
      notices: [{ code: 'actNotes.undoLedgerUnwritten' }],
    });
    // The log says each too, in the words the command line prints.
    expect(h.logs.filter((line) => /rewind ledger/.test(line))).toHaveLength(2);
  });

  it('sends the page the objects a take could not tell the changes of', async () => {
    const h = harness();
    const { request } = h.org;
    h.org.request = async (asked: MemoryOrgRequest): Promise<unknown> => {
      const answered = (await request.call(h.org, asked)) as {
        compositeResponse?: Array<{ body: unknown; httpStatusCode: number }>;
      };
      const asks = (
        JSON.parse(String(asked.body ?? '{}')) as { compositeRequest?: Array<{ url: string }> }
      ).compositeRequest;
      asks?.forEach(({ url }, at) => {
        const soql = decodeURIComponent(url).replaceAll('+', ' ');
        if (!soql.includes('FROM Account ORDER BY SystemModstamp DESC')) return;
        Object.assign(answered.compositeResponse?.[at] ?? {}, {
          httpStatusCode: 400,
          body: [{ errorCode: 'QUERY_TIMEOUT', message: 'Your query took too long.' }],
        });
      });
      return answered;
    };

    await h.send('wv-take-1', 'checkpoint:take', TAKE);
    expect(answerOf(h, 'wv-take-1').payload).toMatchObject({
      checkpoint: { name: 'Before UAT' },
      notices: [
        {
          code: 'actNotes.movedUntold',
          params: { object: 'Account', why: expect.stringContaining('QUERY_TIMEOUT') as string },
        },
      ],
    });
  });
});

describe('CheckpointHandler — the undo of a rewind DataOps masked or erased after', () => {
  /** Keep what a DataOps run of the org, ended a minute after the rewind, changed. */
  const kept = (h: Harness, change: DataChange): Promise<void> =>
    markDataChange(ORG_ID, change, { root: h.store.root, now: new Date(clock + 60_000) });

  async function rewoundOrg(h: Harness): Promise<{ checkpointId: string; rewindId: string }> {
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    h.org.ticking = true;
    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    const { rewindId } = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    return { checkpointId, rewindId };
  }

  async function listedUndo(h: Harness, requestId: string): Promise<unknown> {
    await h.send(requestId, 'checkpoint:list', {});
    const { checkpoints } = answerOf(h, requestId).payload as {
      checkpoints: CheckpointListEntry[];
    };
    return checkpoints[0]?.undo;
  }

  it('lists what the undo would bring back, for the page to ask about, and refuses the undo until it is accepted', async () => {
    const h = harness();
    const undo = await rewoundOrg(h);
    expect(await listedUndo(h, 'wv-list-1')).toEqual({
      rewindId: undo.rewindId,
      until: expect.any(String) as unknown,
    });

    await kept(h, { kind: 'masked', fields: ['Case.Subject', 'Lead.Email'] });
    await kept(h, { kind: 'erased', objects: ['Contact'] });

    expect(await listedUndo(h, 'wv-list-2')).toMatchObject({
      maskedSince: { fields: ['Case.Subject'], at: expect.any(String) as unknown },
      erasedSince: { objects: ['Contact'], at: expect.any(String) as unknown },
    });
    await h.send('wv-undo-1', 'checkpoint:undo', {
      ...undo,
      acceptAutomation: false,
      acceptUnmask: true,
      fromPage: true,
    });
    expect(answerOf(h, 'wv-undo-1').payload).toMatchObject({
      code: 'REWIND_PREDATES_ERASURE',
      message: expect.stringContaining("DataOps erased a person's records") as unknown,
    });
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_undo',
      operationId: 'wv-undo-1',
      outcome: 'stopped',
    });

    await h.send('wv-undo-2', 'checkpoint:undo', {
      ...undo,
      acceptAutomation: false,
      acceptUnmask: true,
      acceptErased: true,
    });
    expect(resultOf(h, 'wv-undo-2', 'checkpoint:undo:response').status).toBe('success');
  });

  it('refuses the undo for a masking ended after the list the page read, and undoes it on the new list', async () => {
    const h = harness();
    const undo = await rewoundOrg(h);
    const listedAt = async (requestId: string): Promise<string | undefined> =>
      ((await listedUndo(h, requestId)) as CheckpointListEntry['undo'])?.maskedSince?.at;
    await kept(h, { kind: 'masked', fields: ['Case.Subject'] });
    const asked = { ...undo, acceptAutomation: false, acceptUnmask: true, fromPage: true };
    const first = await listedAt('wv-list-1');
    clock += 60_000;
    await kept(h, { kind: 'masked', fields: ['Case.Subject'] });
    const before = stateOf(h.org);

    await h.send('wv-undo-1', 'checkpoint:undo', { ...asked, maskedShownAt: first });

    const next = await listedAt('wv-list-2');
    // The names and the date the page words the refusal with, beside its English.
    expect(answerOf(h, 'wv-undo-1').payload).toMatchObject({
      code: 'REWIND_PREDATES_ERASURE',
      reasons: [{ code: 'maskedSince', names: ['Case.Subject'], at: next, afterList: true }],
    });
    expect(stateOf(h.org)).toEqual(before);

    expect(next).not.toBe(first);
    await h.send('wv-undo-2', 'checkpoint:undo', { ...asked, maskedShownAt: next });
    expect(resultOf(h, 'wv-undo-2', 'checkpoint:undo:response').status).toBe('success');
  });
});

describe('CheckpointHandler — the rewind and its undo', () => {
  it('rewinds the org on the preview it names, under the id of its request: progress on that id, in the registry and in Live Operations, recorded in the audit trail; then undoes it, once', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    const atCheckpoint = stateOf(h.org);
    changedSince(h);
    const beforeRewind = stateOf(h.org);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    h.org.ticking = true;

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    const result = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    expect(answerOf(h, 'wv-rewind-1').payload.operationId).toBe('wv-rewind-1');
    expect(result).toMatchObject({ status: 'success', residual: [] });
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
    expect(operationMessages(h, 'operation:started', 'wv-rewind-1')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          module: 'checkpoint',
          description: "Rewinding DEV-SB to 'Before UAT'",
          action: 'checkpoint_rewind',
        }) as unknown,
      }),
    ]);
    // Each step names its phase, which the page lists the planned ones of.
    const steps = operationMessages(h, 'operation:progress', 'wv-rewind-1').map(
      (message) => (message.payload as { currentStep: string }).currentStep,
    );
    expect(steps).toEqual(
      expect.arrayContaining([
        'Reading DEV-SB again',
        'Bringing back what was deleted since',
        'Giving back what was changed since',
        'Deleting what was created since',
      ]),
    );
    expect(operationMessages(h, 'operation:completed', 'wv-rewind-1')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ result: { status: 'success' } }) as unknown,
      }),
    ]);
    await Promise.resolve();
    expect(h.registry.get('wv-rewind-1')).toMatchObject({
      module: 'checkpoint',
      status: 'completed',
    });
    expect(h.tracker.get('wv-rewind-1')).toMatchObject({
      module: 'checkpoint',
      status: 'completed',
    });
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      module: 'checkpoint',
      orgId: REGISTERED,
      operationId: 'wv-rewind-1',
      outcome: 'success',
      details: { checkpointId, rewindId: result.rewindId, status: 'success', passes: 1 },
    });
    expect(
      Object.fromEntries(
        (h.trail()[0].objects ?? []).map(({ objectApiName, created, updated, deleted }) => [
          objectApiName,
          { created, updated, deleted },
        ]),
      ),
    ).toEqual({
      // The case it brought back is given its checkpoint values as part of
      // coming back: counted brought back, not given back, as the preview says.
      Case: { created: 1, updated: 0, deleted: 1 },
      Account: { created: 0, updated: 1, deleted: 0 },
    });

    // The list offers its undo; the undo takes it back, and is not offered again.
    const [listed] = await h.store.list();
    expect(listed?.undo?.rewindId).toBe(result.rewindId);
    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId: result.rewindId,
      acceptAutomation: false,
    });
    const undo = resultOf(h, 'wv-undo-1', 'checkpoint:undo:response');
    expect(undo).toMatchObject({ rewindId: result.rewindId, status: 'success', residual: [] });
    expect(stateOf(h.org).live).toEqual(beforeRewind.live);
    expect(
      operationMessages(h, 'operation:progress', 'wv-undo-1').map(
        (message) => (message.payload as { currentStep: string }).currentStep,
      ),
    ).toEqual(
      expect.arrayContaining([
        'Reading what the rewind did',
        'Bringing back what the rewind deleted and giving back what it wrote over',
      ]),
    );
    expect(operationMessages(h, 'operation:started', 'wv-undo-1')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          description: "Undoing the rewind of DEV-SB to 'Before UAT'",
          action: 'checkpoint_undo',
        }) as unknown,
      }),
    ]);
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_undo',
      operationId: 'wv-undo-1',
      outcome: 'success',
      details: { checkpointId, rewindId: result.rewindId },
    });
    expect((await h.store.read(checkpointId))?.checkpoint?.lastRewind?.undoneAt).toBeDefined();

    await h.send('wv-undo-2', 'checkpoint:undo', {
      checkpointId,
      rewindId: result.rewindId,
      acceptAutomation: false,
    });
    expect(answerOf(h, 'wv-undo-2').payload).toMatchObject({
      code: 'UNDO_CLOSED',
      message: expect.stringMatching(
        /^This rewind can no longer be undone: it was undone on 20\d\d-\d\d-\d\d \d\d:\d\d UTC, and what anyone changed since the rewind stays as it is\./,
      ) as unknown,
    });
  });

  it('refuses a production org with the checkpoint guard’s words, whatever Production Guard would let through, records the refusal, and writes nothing', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    h.org.edit('Organization', ORG_ID, {
      IsSandbox: false,
      OrganizationType: 'Enterprise Edition',
    });
    const before = stateOf(h.org);

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    expect(answerOf(h, 'wv-rewind-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: {
        code: 'PRODUCTION',
        retryable: false,
        message: expect.stringContaining('a production org') as unknown,
      },
    });
    expect(h.productionGuard.check).not.toHaveBeenCalled();
    expect(h.productionGuard.confirmIfNeeded).not.toHaveBeenCalled();
    expect(stateOf(h.org)).toEqual(before);
    expect(h.org.updates).toEqual([]);
    expect(h.org.deletes).toEqual([]);
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'stopped',
      details: { checkpointId, code: 'PRODUCTION' },
    });
  });

  it('gives a gate’s refusal as the gate gives it, and rewinds once what it asks is accepted', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    changedSince(h);
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [],
          unread: [{ part: 'flows', reason: 'Tooling API timed out' }],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const before = stateOf(h.org);

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({
      code: 'AUTOMATION',
      retryable: false,
      message: expect.stringMatching(
        /^DEV-SB: what runs as the rewind writes could not all be read/,
      ) as unknown,
    });
    expect(stateOf(h.org)).toEqual(before);
    expect(operationMessages(h, 'operation:completed', 'wv-rewind-1')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          result: { status: 'refused', code: 'AUTOMATION' },
        }) as unknown,
      }),
    ]);

    h.org.ticking = true;
    await h.send(
      'wv-rewind-2',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { acceptAutomation: true }),
    );
    expect(resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response').status).toBe('success');
  });

  it('passes on whether the records the recycle bin no longer gives back may be made again with new Ids: refused without it, writing nothing, made with it', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.trash('Case', id('500', 1), COLLEAGUE);
    h.org.purge(id('500', 1));
    clock = T0 + 120_000;
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const before = stateOf(h.org);

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({
      code: 'RECREATE',
      retryable: false,
    });
    expect(stateOf(h.org)).toEqual(before);

    h.org.ticking = true;
    await h.send(
      'wv-rewind-2',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { acceptRecreate: true }),
    );
    const result = resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response');
    expect(result.status).toBe('success');
    expect(h.org.all('Case')).toHaveLength(1);
  });

  it('passes on to the preview whether the rewind may delete the records outside a checkpoint of picked objects: an account it keeps for them counts no email', async () => {
    // The cases go with their account, and the checkpoint holds the accounts alone.
    const h = harness({
      org: new HandlerTestOrg(
        {},
        { Account: [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: true }] },
      ),
    });
    // A flow that emails an account's owner as it is deleted.
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Account_gone',
                  label: 'Account gone',
                  timing: 'beforeSave',
                  startsOn: 'delete',
                  condition: 'read',
                  permissions: [],
                  messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });
    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, mode: 'picked', objects: ['Account'] });
    const checkpointId = (answerOf(h, 'wv-take-1').payload.checkpoint as { checkpointId: string })
      .checkpointId;
    clock = T0 + 60_000;
    h.org.add('Account', { Id: id('001', 3), Name: 'New', LastModifiedById: COLLEAGUE });
    h.org.add('Case', {
      Id: id('500', 3),
      Subject: 'Under it',
      AccountId: id('001', 3),
      LastModifiedById: COLLEAGUE,
    });
    clock = T0 + 120_000;
    h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 15 } };
    const emailsOf = async (requestId: string, asked: Record<string, boolean>) => {
      await h.send(requestId, 'checkpoint:preview', { checkpointId, ...asked });
      const answer = answerOf(h, requestId);
      expect(answer.type).toBe('checkpoint:preview:response');
      return (answer.payload.emails as Array<{ emails: number }> | undefined)?.map(
        (each) => each.emails,
      );
    };

    expect(await emailsOf('wv-preview-1', { acceptOutside: false })).toBeUndefined();
    expect(await emailsOf('wv-preview-2', { acceptOutside: true })).toEqual([1]);
    expect(await emailsOf('wv-preview-3', {})).toEqual([1]);
  });

  it('answers the page, which asks without saying whether the rewind may delete the records outside a checkpoint of picked objects, the emails of the rewind that keeps what they hang from beside those of the one that deletes it, each as the command line counts it', async () => {
    // The page counted every email a rewind sends deleting the account the
    // case hangs from, its box unticked, where that rewind keeps the account
    // and the command line's preview counted none of its emails.
    const h = harness({
      org: new HandlerTestOrg(
        {},
        { Account: [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: true }] },
      ),
    });
    // A flow that emails an account's owner as it is deleted, another as it is changed.
    const sends = (apiName: string, startsOn: 'delete' | 'update') => ({
      apiName,
      label: apiName,
      timing: startsOn === 'delete' ? ('beforeSave' as const) : ('afterSave' as const),
      startsOn,
      condition: 'read' as const,
      permissions: [],
      messages: [{ kind: 'email' as const, name: 'Tell owner', limit: 'SingleEmail' as const }],
    });
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [
            {
              objectApiName: 'Account',
              flows: [sends('Account_gone', 'delete'), sends('Account_changed', 'update')],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });
    await h.send('wv-take-1', 'checkpoint:take', { ...TAKE, mode: 'picked', objects: ['Account'] });
    const checkpointId = (answerOf(h, 'wv-take-1').payload.checkpoint as { checkpointId: string })
      .checkpointId;
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    h.org.add('Account', { Id: id('001', 3), Name: 'New', LastModifiedById: COLLEAGUE });
    h.org.add('Case', {
      Id: id('500', 3),
      Subject: 'Under it',
      AccountId: id('001', 3),
      LastModifiedById: COLLEAGUE,
    });
    clock = T0 + 120_000;
    h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 15 } };
    const previewOf = async (requestId: string, asked: Record<string, boolean>) => {
      await h.send(requestId, 'checkpoint:preview', { checkpointId, ...asked });
      const answer = answerOf(h, requestId);
      expect(answer.type).toBe('checkpoint:preview:response');
      return answer.payload as { emails?: unknown[]; emailsKeepingOutside?: unknown[] };
    };

    const keeps = await previewOf('wv-preview-1', { acceptOutside: false });
    const deletes = await previewOf('wv-preview-2', { acceptOutside: true });
    const page = await previewOf('wv-preview-3', {});

    // The rewind that keeps the account gives the other its name back: one email.
    expect(keeps.emails).toEqual([expect.objectContaining({ limit: 'SingleEmail', emails: 1 })]);
    expect(deletes.emails).toEqual([expect.objectContaining({ limit: 'SingleEmail', emails: 2 })]);
    expect(page.emails).toEqual(deletes.emails);
    expect(page.emailsKeepingOutside).toEqual(keeps.emails);
    // Told which rewind it is of, a preview counts that one alone.
    expect(keeps).not.toHaveProperty('emailsKeepingOutside');
    expect(deletes).not.toHaveProperty('emailsKeepingOutside');
  });

  it('passes on whether a rewind by a user read object by object may delete what takes along records the user is not proven to see: refused without it, writing nothing, rewound with it', async () => {
    // The cases go with their account; the user holds the accounts by Modify
    // All on them, the cases by View All alone.
    const org = new HandlerTestOrg(
      {},
      { Account: [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: true }] },
    );
    clock = LONG_AGO;
    org.all('UserPermissionAccess')[0].PermissionsViewAllData = false;
    org.all('UserPermissionAccess')[0].PermissionsModifyAllData = false;
    org.add('PermissionSetAssignment', {
      Id: '0Pa000000000001AAA',
      AssigneeId: MEMORY_ORG_USER,
      PermissionSetId: '0PS000000000001AAA',
      PermissionSetGroupId: null,
    });
    for (const [n, object, modifyAll] of [
      [1, 'Account', true],
      [2, 'Case', false],
    ] as const) {
      org.add('ObjectPermissions', {
        Id: id('110', n),
        ParentId: '0PS000000000001AAA',
        SobjectType: object,
        PermissionsViewAllRecords: true,
        PermissionsModifyAllRecords: modifyAll,
      });
    }
    clock = T0;
    const h = harness({ org });
    noAutomation(h);
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.add('Account', { Id: id('001', 3), Name: 'New', LastModifiedById: COLLEAGUE });
    clock = T0 + 120_000;
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const before = stateOf(h.org);

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({
      code: 'UNSEEN',
      retryable: false,
      message: expect.stringContaining(
        "Deleting 1 Account record(s) created since also deletes what tester@example.com can't " +
          'see under them in Case',
      ) as unknown,
    });
    expect(stateOf(h.org)).toEqual(before);

    h.org.ticking = true;
    await h.send(
      'wv-rewind-2',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { acceptUnseen: true }),
    );
    const result = resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response');
    expect(result.status).toBe('success');
    expect(h.org.all('Account').map((row) => row.Id)).not.toContain(id('001', 3));
  });

  it('hands the page’s and the command line’s acceptances of what DataOps masked and erased since to the preview and the rewind', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Account.Name'] },
      { root: h.store.root, now: new Date(Date.now() + 60_000) },
    );
    await markDataChange(
      ORG_ID,
      { kind: 'erased', objects: ['Case'] },
      { root: h.store.root, now: new Date(Date.now() + 60_000) },
    );

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });
    const set = answerOf(h, 'wv-preview-1').payload as {
      diff: { previewId: string; maskedSince?: unknown; erasedSince?: unknown };
      refusal?: { code: string };
    };
    expect(set.diff.maskedSince).toMatchObject({ fields: ['Account.Name'] });
    expect(set.diff.erasedSince).toMatchObject({ objects: ['Case'] });
    expect(set.refusal?.code).toBe('REWIND_PREDATES_ERASURE');
    // Accepted, the preview of the rewind says no refusal it would no longer meet.
    await h.send('wv-preview-1b', 'checkpoint:preview', { checkpointId, acceptErased: true });
    expect(answerOf(h, 'wv-preview-1b').payload).toMatchObject({
      diff: { erasedSince: { objects: ['Case'] } },
    });
    expect(answerOf(h, 'wv-preview-1b').payload).not.toHaveProperty('refusal');

    await h.send('wv-preview-2', 'checkpoint:preview', { checkpointId, acceptUnmask: true });
    const unmasked = answerOf(h, 'wv-preview-2').payload as {
      diff: { previewId: string; maskedSince?: unknown };
    };
    expect(unmasked.diff.maskedSince).toMatchObject({ givenBack: true });
    const before = stateOf(h.org);

    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, unmasked.diff.previewId),
    );
    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({ code: 'REWIND_PREDATES_ERASURE' });
    expect(stateOf(h.org)).toEqual(before);

    h.org.ticking = true;
    await h.send(
      'wv-rewind-2',
      'checkpoint:rewind',
      rewindOf(checkpointId, unmasked.diff.previewId, { acceptUnmask: true, acceptErased: true }),
    );
    expect(resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response').status).toBe('success');
    expect(h.org.all('Account').find((row) => row.Id === id('001', 1))?.Name).not.toBe('Renamed');
  });

  it('refuses the rewind for a masking ended after the preview the page read, and rewinds on the new preview', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const maskedAt = (field: string, minutes: number): Promise<void> =>
      markDataChange(
        ORG_ID,
        { kind: 'masked', fields: [field] },
        { root: h.store.root, now: new Date(T0 + minutes * 60_000) },
      );
    await maskedAt('Account.Name', 1);
    const listed = async (
      requestId: string,
    ): Promise<{ previewId: string; maskedShownAt: string | undefined }> => {
      await h.send(requestId, 'checkpoint:preview', { checkpointId, acceptUnmask: true });
      const { diff } = answerOf(h, requestId).payload as {
        diff: { previewId: string; maskedSince?: { at: string } };
      };
      return { previewId: diff.previewId, maskedShownAt: diff.maskedSince?.at };
    };
    const rewind = (id: string, { previewId, ...shown }: Awaited<ReturnType<typeof listed>>) =>
      h.send(
        id,
        'checkpoint:rewind',
        rewindOf(checkpointId, previewId, { acceptUnmask: true, ...shown, fromPage: true }),
      );
    const first = await listed('wv-preview-1');
    await maskedAt('Case.Subject', 2);
    // Read again on the yes said to that first list, the preview gives nothing back.
    await h.send('wv-preview-again', 'checkpoint:preview', {
      checkpointId,
      acceptUnmask: true,
      maskedShownAt: first.maskedShownAt,
    });
    const { diff } = answerOf(h, 'wv-preview-again').payload as {
      diff: { maskedSince?: { givenBack?: true } };
    };
    expect(diff.maskedSince).toMatchObject({ fields: ['Account.Name', 'Case.Subject'] });
    expect(diff.maskedSince).not.toHaveProperty('givenBack');
    const before = stateOf(h.org);

    await rewind('wv-rewind-1', first);

    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({
      code: 'REWIND_PREDATES_ERASURE',
      message: expect.stringMatching(
        /^DataOps masked Case\.Subject in .* preview it again/,
      ) as unknown,
    });
    expect(stateOf(h.org)).toEqual(before);

    h.org.ticking = true;
    await rewind('wv-rewind-2', await listed('wv-preview-2'));
    expect(resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response').status).toBe('success');
  });

  /** A page whose DataOps left a masking in slices of `objectApiName` open, last moved at `activeAt`. */
  function withOpenMasking(
    objectApiName: string,
    masked: string,
    activeAt = T0,
    done = false,
  ): {
    h: Harness;
    set: () => BackupSet;
    listed: () => Promise<string[]>;
    /** Its resume went through its list, and stopped again at `at`. */
    resumed: (at: number) => Promise<void>;
  } {
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-rewind-open-set-'));
    dirs.push(folder);
    const files = new BackupRecordStore(nodeBackupFiles(folder));
    mkdirSync(files.directory, { recursive: true });
    const sets = new BackupSetStore(config);
    const h = harness({
      writers: {
        maskingRuns: (orgId) =>
          new RunsPutBack({
            orgId,
            checkpoints: new MaskingCheckpointStore(config),
            journals: { adopted: () => new MaskingCheckpointStore(config) },
            sets,
            files,
          }),
      },
    });
    noAutomation(h);
    h.org.ticking = true;
    const { set, listed } = openMasking(config, folder, {
      orgId: registered().id,
      objectApiName,
      field: masked,
      lastId: id(objectApiName === 'Account' ? '001' : '500', 9),
      done,
      lastActivityAt: new Date(activeAt).toISOString(),
    });
    return {
      h,
      set,
      listed,
      resumed: async (at) => {
        const now = set();
        await new RefusedRows(files, objectApiName).settle(
          now.objects[0].slices[0],
          await listed(),
          [],
        );
        sets.save({ ...now, lastActivityAt: new Date(at).toISOString() });
      },
    };
  }

  /** Preview the rewind and make it, `accepted` said to both; the notifications it left. */
  async function rewound(
    h: Harness,
    checkpointId: string,
    accepted: Record<string, boolean>,
  ): Promise<unknown[]> {
    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId, ...accepted });
    const { previewId } = (answerOf(h, 'wv-preview-1').payload as { diff: { previewId: string } })
      .diff;
    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { ...accepted, fromPage: true }),
    );
    expect(resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response').status).toBe('success');
    return h.posted.filter((m) => m.type === 'notification').map((m) => m.payload);
  }

  /** Keep that a masking ended at `at` wrote over `field`. */
  async function maskedUntil(h: Harness, field: string, at: number): Promise<void> {
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: [field] },
      { root: h.store.root, now: new Date(at) },
    );
  }

  it.each([
    ['asked to unmask', true],
    // Killed under a version that kept its word only as a masking ended: nothing to ask about.
    ['of a masking whose window closed, which kept no word of what it masked', false],
  ])(
    'has the resume of a masking in slices left open mask again what a rewind puts back: %s',
    async (_, markKept) => {
      const { h, set, listed } = withOpenMasking('Account', 'Name');
      const checkpointId = await taken(h);
      changedSince(h);
      if (markKept) await maskedUntil(h, 'Account.Name', Date.now() + 60_000);

      const notified = await rewound(h, checkpointId, markKept ? { acceptUnmask: true } : {});

      expect(notified).toEqual([
        expect.objectContaining({
          level: 'warning',
          message: expect.stringMatching(
            /^The masking in slices set-1 is still open, and \d+ of the records it had handled hold their values again: Resume, on the Masking tab, masks them/,
          ) as unknown,
          code: 'MASKING_SET_MASKS_AGAIN',
        }),
      ]);
      expect(set().objects[0]?.slices[0]?.putBack).toBeGreaterThan(0);
      expect(await listed()).toContain(id('001', 1));
    },
  );

  it('has the resume of a masking in slices left open read a record a rewind makes again, though it was done with its object', async () => {
    const { h, set, listed } = withOpenMasking('Case', 'Subject', T0, true);
    const checkpointId = await taken(h);
    changedSince(h);
    h.org.purge(id('500', 1));

    const notified = await rewound(h, checkpointId, { acceptRecreate: true });

    expect(set().objects[0]?.done).toBe(false);
    expect(await listed()).toEqual([]);
    expect(notified).toEqual([
      expect.objectContaining({
        level: 'warning',
        message: expect.stringContaining(
          'The masking in slices set-1 is still open, and 1 of the records it had handled hold',
        ) as unknown,
      }),
    ]);
  });

  it.each([
    ['once it went on since the rewind began', 30, true],
    ['noting nothing more for one that did nothing since', 0, false],
  ])(
    'has the resume of a masking in slices left open mask again what the undo of a rewind puts back, %s',
    async (_, minutes, told) => {
      const { h, resumed, listed } = withOpenMasking('Account', 'Name');
      const checkpointId = await taken(h);
      changedSince(h);
      const said = await rewound(h, checkpointId, {});
      expect(said).toHaveLength(1);
      // Its resume masked again what the rewind put back, and stopped again: its list is empty.
      if (minutes > 0) await resumed(T0 + minutes * 60_000);
      const listedBefore = await listed();
      expect(listedBefore).toEqual(minutes > 0 ? [] : [id('001', 1)]);
      const { rewindId } = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');

      await h.send('wv-undo-1', 'checkpoint:undo', {
        checkpointId,
        rewindId,
        acceptAutomation: false,
        fromPage: true,
      });

      expect(resultOf(h, 'wv-undo-1', 'checkpoint:undo:response').status).toBe('success');
      expect(h.org.all('Account').find((row) => row.Id === id('001', 1))?.Name).toBe('Renamed');
      expect(await listed()).toEqual([id('001', 1)]);
      const notified = h.posted.filter((m) => m.type === 'notification').map((m) => m.payload);
      expect(notified.slice(1)).toEqual(
        told
          ? [
              expect.objectContaining({
                level: 'warning',
                title: 'Undo of the rewind',
                message: expect.stringMatching(
                  /^The masking in slices set-1 is still open, and 1 of the records .+: Resume, on the Masking tab, masks them/,
                ) as unknown,
                code: 'MASKING_SET_MASKS_AGAIN',
                params: { set: 'set-1', count: 1, formatted: 1 },
              }),
            ]
          : [],
      );
    },
  );

  it('has the resume of a masking in slices left open mask again what a pipeline’s Rewind step puts back', async () => {
    const { h, listed } = withOpenMasking('Account', 'Name');
    const checkpointId = await taken(h);
    changedSince(h);

    await h.handler.rewindForPipeline(rewindStep(checkpointId));

    expect(await listed()).toContain(id('001', 1));
    expect(h.posted.filter((m) => m.type === 'notification').map((m) => m.payload)).toEqual([
      expect.objectContaining({
        level: 'warning',
        message: expect.stringContaining('Resume on the DataOps panel') as unknown,
      }),
    ]);
  });

  it.each([
    ['notes nothing for the resume of a masking that had ended by then', 4, []],
    // Resumed after the one that kept its word, then killed: what it left is not known.
    ['notes them for the resume of a masking that went on since', 10, [id('500', 1)]],
  ])(
    'brings back masked records deleted since, their masked fields set aside, and %s',
    async (_, minutes, expected) => {
      const { h, listed } = withOpenMasking('Case', 'Subject', T0 + minutes * 60_000);
      const checkpointId = await taken(h);
      await maskedUntil(h, 'Case.Subject', T0 + 5 * 60_000);
      clock = T0 + 30 * 60_000;
      h.org.trash('Case', id('500', 1), COLLEAGUE);
      clock = T0 + 31 * 60_000;

      const notified = await rewound(h, checkpointId, {});

      expect(h.org.all('Case').map((row) => row.Id)).toContain(id('500', 1));
      expect(notified).toHaveLength(expected.length);
      expect(await listed()).toEqual(expected);
    },
  );

  it('names every refusal a rewind’s gate meets once the org is read again: to the page in one message in its words, saying once that nothing was written, to the command line the first beside the others, each whole', async () => {
    // A colleague emptied the bin of a case the rewind brings back, and the
    // org went to All email after the preview. The page said the records to
    // make again alone; its box ticked, the rewind was refused for its
    // automation, then for its emails.
    const h = harness();
    sendingEmail(h);
    const checkpointId = await taken(h);
    changedSince(h);
    h.org.purge(id('500', 1));
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    h.org.anonymousApex = { compiled: true, success: true };
    const before = stateOf(h.org);

    await h.send('wv-rewind-1', 'checkpoint:rewind', {
      ...rewindOf(checkpointId, previewId),
      fromPage: true,
    });

    const page = answerOf(h, 'wv-rewind-1');
    expect(page.type).toBe('checkpoint:error');
    const said = page.payload as {
      code: string;
      message: string;
      alone?: string;
      alsoRefused?: Array<{ code: string; message: string; emails?: { senders: unknown[] } }>;
    };
    expect(said.code).toBe('RECREATE');
    expect(said.alsoRefused?.map(({ code }) => code)).toEqual(['AUTOMATION', 'EMAILS_DELIVERED']);
    // The first refusal alone, and who sends the emails, for the page to say each in its language.
    expect(said.alone).toMatch(/^1 Case record\(s\)[^]*new Ids to rewind all the same\.[^:]*$/);
    expect(said.alsoRefused?.[1]?.emails?.senders).not.toEqual([]);
    // Each in turn, the page's box for the emails named, no flag.
    expect(said.message).toMatch(
      /^1 Case record\(s\) deleted since are no longer in the recycle bin[^]*accept that they get new Ids to rewind all the same\. No record was written\. DEV-SB: [^]*accept that it runs to rewind all the same\. DEV-SB delivers every email[^]*Tick "Let DEV-SB send these emails" in the preview to rewind all the same/,
    );
    expect(said.message.match(/No record was (read or )?written\./g)).toEqual([
      'No record was written.',
    ]);
    expect(said.message).not.toMatch(/--[a-z]/);
    expect(said.alsoRefused?.[1]?.message).toContain(
      'Tick "Let DEV-SB send these emails" in the preview to rewind all the same',
    );
    expect(stateOf(h.org)).toEqual(before);
    expect(operationMessages(h, 'operation:completed', 'wv-rewind-1')).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          result: { status: 'refused', code: 'RECREATE' },
        }) as unknown,
      }),
    ]);

    // The command line's and MCP's request: the first whole, the others beside it.
    await h.send('wv-rewind-2', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    const line = answerOf(h, 'wv-rewind-2').payload as typeof said;
    expect(line.code).toBe('RECREATE');
    expect(line).not.toHaveProperty('alone');
    expect(line.message).toMatch(/to rewind all the same\. No record was written\.$/);
    expect(line.message).not.toContain('DEV-SB delivers every email');
    expect(line.alsoRefused).toEqual([
      { code: 'AUTOMATION', message: expect.stringMatching(/^DEV-SB: /) as unknown },
      expect.objectContaining({
        code: 'EMAILS_DELIVERED',
        message: expect.stringContaining('Add --accept-emails to rewind all the same') as unknown,
      }),
    ]);
    expect(stateOf(h.org)).toEqual(before);
  });

  it('judges every gate after a refused mute as its plan would leave what runs, as the command line’s dry run does, and names them all at once: the rewind’s and the undo’s', async () => {
    // A refused mute ended the list: given what lifts it, the rewind met
    // next the flow no bypass keeps quiet, which its dry run had named.
    const h = harness();
    const quietable = {
      apiName: 'Account_quiet',
      label: 'Account quiet',
      timing: 'afterSave' as const,
      startsOn: 'update' as const,
      condition: 'read' as const,
      permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
    };
    const loud = {
      apiName: 'Account_loud',
      label: 'Account loud',
      timing: 'afterSave' as const,
      startsOn: 'update' as const,
      condition: 'read' as const,
      permissions: [],
    };
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [{ objectApiName: 'Account', flows: [quietable, loud], triggers: [] }],
          bypassGrants: [
            {
              permission: 'Skip_Flows',
              permissionSets: [{ name: 'Flows_Bypass', label: 'Flows bypass', grants: 1 }],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const before = stateOf(h.org);

    // The harness's user may not assign permission sets: the mute is refused.
    await h.send('wv-rewind-1', 'checkpoint:rewind', {
      ...rewindOf(checkpointId, previewId),
      muteAutomation: true,
    });

    const said = answerOf(h, 'wv-rewind-1').payload as {
      code: string;
      message: string;
      alsoRefused?: Array<{ code: string; message: string }>;
    };
    expect(said.code).toBe('MUTE');
    expect(said.alsoRefused?.map(({ code }) => code)).toEqual(['AUTOMATION']);
    // What the plan keeps quiet is not counted; what no bypass keeps quiet is.
    expect(said.alsoRefused?.[0]?.message).toMatch(
      /^DEV-SB: 1 flow\(s\), trigger\(s\) or rule\(s\) of Account run/,
    );
    expect(stateOf(h.org)).toEqual(before);

    // The undo's gate, the same way.
    h.org.ticking = true;
    await h.send('wv-rewind-2', 'checkpoint:rewind', {
      ...rewindOf(checkpointId, previewId),
      acceptAutomation: true,
    });
    const { rewindId } = resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response');
    h.org.ticking = false;
    clock = T0 + 240_000;
    const rewound = stateOf(h.org);

    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId,
      acceptAutomation: false,
      muteAutomation: true,
    });

    const undoSaid = answerOf(h, 'wv-undo-1').payload as typeof said;
    expect(undoSaid.code).toBe('MUTE');
    expect(undoSaid.alsoRefused?.map(({ code }) => code)).toEqual(['AUTOMATION']);
    expect(undoSaid.alsoRefused?.[0]?.message).toMatch(
      /^DEV-SB: 1 flow\(s\), trigger\(s\) or rule\(s\) of Account run/,
    );
    expect(stateOf(h.org)).toEqual(rewound);
  });

  it('names to the page every refusal an undo’s gate meets in one message, in its words, saying once that nothing was written', async () => {
    // Refused on the page for its automation alone, an undo whose box was
    // ticked was refused next for its emails.
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    h.org.ticking = true;
    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    const { rewindId } = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    h.org.ticking = false;
    clock = T0 + 240_000;
    sendingEmail(h);
    h.org.anonymousApex = { compiled: true, success: true };
    const rewound = stateOf(h.org);

    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId,
      acceptAutomation: false,
      fromPage: true,
    });

    const said = answerOf(h, 'wv-undo-1').payload as {
      code: string;
      message: string;
      alsoRefused?: Array<{ code: string; message: string }>;
    };
    expect(said.code).toBe('AUTOMATION');
    expect(said.alsoRefused?.map(({ code }) => code)).toEqual(['EMAILS_DELIVERED']);
    expect(said.message).toMatch(
      /^DEV-SB: [^]*accept that it runs to undo the rewind all the same\. No record was written\. DEV-SB delivers every email[^]*Tick the box for these emails in the undo's confirmation to undo all the same/,
    );
    expect(said.message.match(/No record was (read or )?written\./g)).toEqual([
      'No record was written.',
    ]);
    expect(said.message).not.toMatch(/--[a-z]/);
    expect(stateOf(h.org)).toEqual(rewound);
  });

  it('refuses a rewind and an undo while a run of this window writes to the org, as its handler says, writing nothing; each goes once the run has ended', async () => {
    let writing = false;
    const h = harness({ writers: { writingTo: (orgId) => writing && orgId === REGISTERED } });
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const before = stateOf(h.org);

    writing = true;
    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({
      code: 'RUN_WRITING',
      retryable: true,
      message: expect.stringMatching(/^A SandForge run is writing to DEV-SB: /) as unknown,
    });
    expect(stateOf(h.org)).toEqual(before);

    writing = false;
    h.org.ticking = true;
    await h.send('wv-rewind-2', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    const result = resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response');
    expect(result.status).toBe('success');
    const rewound = stateOf(h.org);

    writing = true;
    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId: result.rewindId,
      acceptAutomation: false,
    });
    expect(answerOf(h, 'wv-undo-1').payload).toMatchObject({ code: 'RUN_WRITING' });
    expect(stateOf(h.org)).toEqual(rewound);

    writing = false;
    await h.send('wv-undo-2', 'checkpoint:undo', {
      checkpointId,
      rewindId: result.rewindId,
      acceptAutomation: false,
    });
    expect(resultOf(h, 'wv-undo-2', 'checkpoint:undo:response').status).toBe('success');
  });

  it('refuses, without reaching the org, a rewind on a preview no longer kept, and a rewind or an undo of a checkpoint of the org before a refresh', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, 'pv-20261022-140000-zzzz'),
    );
    expect(answerOf(h, 'wv-rewind-1').payload).toMatchObject({
      code: 'PREVIEW_GONE',
      message: expect.stringContaining("preview the rewind to 'Before UAT' again") as unknown,
    });

    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');
    await h.send('wv-rewind-2', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    expect(answerOf(h, 'wv-rewind-2').payload.code).toBe('OTHER_ORG');
    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId: 'rw-20261022-141102-e5f6',
      acceptAutomation: false,
    });
    expect(answerOf(h, 'wv-undo-1').payload.code).toBe('OTHER_ORG');
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
    expect(h.trail().filter((entry) => entry.module === 'checkpoint')).toEqual([]);
  });

  it('refuses the undo of a rewind the list does not offer, without reaching the org', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId: 'rw-20261022-141102-e5f6',
      acceptAutomation: false,
    });

    expect(answerOf(h, 'wv-undo-1').payload).toMatchObject({
      code: 'UNDO_CLOSED',
      retryable: false,
      message:
        "This rewind can no longer be undone: the rewind rw-20261022-141102-e5f6 is not the last rewind to 'Before UAT'. No record was read or written.",
    });
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
  });

  it('refuses a malformed rewind and undo on the domain’s error channel, before anything is asked of the org', async () => {
    const h = harness();
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await h.send('wv-rewind-1', 'checkpoint:rewind', {
      checkpointId: 'ck-20261022-140000-aaaa',
      previewId: 'pv-20261022-140000-aaaa',
      acceptAutomation: false,
    });
    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId: 'ck-20261022-140000-aaaa',
      rewindId: '../elsewhere',
      acceptAutomation: false,
    });

    expect(answerOf(h, 'wv-rewind-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
    expect(answerOf(h, 'wv-undo-1').payload.code).toBe('INVALID_PAYLOAD');
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
  });

  it('names in the log, as the sweep names what it deletes, the journal of the rewind before it that a rewind deleted once it ended', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    h.org.ticking = true;
    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, await previewed(h, checkpointId, 'wv-preview-1')),
    );
    const first = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    clock += 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed again' }, COLLEAGUE);

    await h.send(
      'wv-rewind-2',
      'checkpoint:rewind',
      rewindOf(checkpointId, await previewed(h, checkpointId, 'wv-preview-2')),
    );

    const second = resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response');
    expect(second.removedJournals).toEqual([
      { checkpointId, name: 'Before UAT', rewindId: first.rewindId },
    ]);
    expect(h.logs).toContainEqual(
      `[INFO] Deleted the journal of rewind ${first.rewindId} of checkpoint 'Before UAT': Undo ` +
        'reaches the last rewind of the org alone',
    );
  });

  it('stops a rewind from Live Operations’ Cancel: before it writes, answered CANCELLED; part way, answered with its result, its journal taken up by the next rewind', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    const atCheckpoint = stateOf(h.org);
    changedSince(h);
    const before = stateOf(h.org);
    const first = await previewed(h, checkpointId, 'wv-preview-1');
    h.org.ticking = true;
    // As the guard reads the user's permissions: before anything is written.
    h.onQuery((soql) => {
      if (/FROM UserPermissionAccess/.test(soql)) h.registry.abort('wv-rewind-1');
    });

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, first));

    expect(answerOf(h, 'wv-rewind-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'CANCELLED', retryable: true },
    });
    expect(stateOf(h.org)).toEqual(before);
    expect(h.registry.get('wv-rewind-1')?.status).toBe('aborted');
    expect(h.tracker.get('wv-rewind-1')?.status).toBe('cancelled');
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'stopped',
      details: { code: 'CANCELLED' },
    });

    // Stopped once it wrote: as its first delete goes.
    h.onQuery(() => undefined);
    const second = await previewed(h, checkpointId, 'wv-preview-2');
    h.org.beforeDelete = () => {
      h.org.beforeDelete = undefined;
      h.registry.abort('wv-rewind-2');
    };
    await h.send('wv-rewind-2', 'checkpoint:rewind', rewindOf(checkpointId, second));
    const stopped = resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response');
    expect(stopped.status).toBe('cancelled');
    expect(h.registry.get('wv-rewind-2')?.status).toBe('aborted');
    // Its first delete was under way, and answered.
    expect(h.tracker.get('wv-rewind-2')).toMatchObject({
      status: 'cancelled',
      atEnd: { records: 3 },
    });
    expect(h.trail()[0]).toMatchObject({ action: 'checkpoint_rewind', outcome: 'cancelled' });

    const third = await previewed(h, checkpointId, 'wv-preview-3');
    await h.send('wv-rewind-3', 'checkpoint:rewind', rewindOf(checkpointId, third));
    const again = resultOf(h, 'wv-rewind-3', 'checkpoint:rewind:response');
    expect(again).toMatchObject({ status: 'success', rewindId: stopped.rewindId });
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
  });

  it('answers with what it wrote, object by object, and its undo, when the org refuses every call after its first delete', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const preview = await previewed(h, checkpointId, 'wv-preview-1');
    /** The calls the org still answers once a delete is through; none, once they are spent. */
    let left = Number.POSITIVE_INFINITY;
    h.org.beforeDelete = () => {
      h.org.beforeDelete = undefined;
      left = 1;
    };
    const org = h.org as unknown as Record<string, (...sent: unknown[]) => Promise<unknown>>;
    for (const call of ['request', 'query', 'update', 'create', 'destroy', 'undelete']) {
      const answers = org[call].bind(h.org);
      org[call] = async (...sent) => {
        if (left-- <= 0) {
          throw Object.assign(new Error('TotalRequests Limit exceeded.'), {
            errorCode: 'REQUEST_LIMIT_EXCEEDED',
          });
        }
        return answers(...sent);
      };
    }

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, preview));

    const result = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    expect(result).toMatchObject({
      status: 'partial',
      deleted: [{ objectApiName: 'Case', deleted: 1 }],
      unread: expect.arrayContaining([
        expect.objectContaining({
          objectApiName: 'Case',
          reason: expect.stringContaining('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.'),
        }),
      ]),
      undo: { until: expect.any(String) },
    });
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'partial',
      objects: expect.arrayContaining([
        expect.objectContaining({ objectApiName: 'Case', deleted: 1 }),
      ]),
    });
  });

  it('rewinds from the preview it answered, as read, once told to: the org is not read again before the first pass', async () => {
    const run = async (fromPreview: boolean): Promise<number> => {
      const h = harness();
      noAutomation(h);
      if (fromPreview) h.handler.rewindFromPreviewsAnswered();
      const checkpointId = await taken(h);
      const atCheckpoint = stateOf(h.org);
      changedSince(h);
      const previewId = await previewed(h, checkpointId, 'wv-preview-1');
      h.org.ticking = true;
      await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
      const result = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
      expect(result.status).toBe('success');
      expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
      // What it read before its first write is told apart from the rest.
      const { used, beforeWriting } = result.apiRequests;
      expect(beforeWriting).toBeGreaterThan(0);
      expect(beforeWriting).toBeLessThan(used);
      return used;
    };

    const fresh = await run(false);
    const reused = await run(true);

    expect(reused).toBeLessThan(fresh);
  });

  it('prices, once told to, the rewind its preview will be rewound from: the fresh read of the org the panel’s rewind makes is no longer counted, as that rewind never sends it (G-D2)', async () => {
    const run = async (fromPreview: boolean): Promise<{ said: number; sent: number }> => {
      const h = harness();
      noAutomation(h);
      if (fromPreview) h.handler.rewindFromPreviewsAnswered();
      const checkpointId = await taken(h);
      changedSince(h);
      await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId });
      const preview = answerOf(h, 'wv-preview-1').payload as {
        diff: { previewId: string };
        estimate: { apiRequests: number };
      };
      h.org.ticking = true;
      await h.send(
        'wv-rewind-1',
        'checkpoint:rewind',
        rewindOf(checkpointId, preview.diff.previewId),
      );
      const result = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
      expect(result.status).toBe('success');
      return { said: preview.estimate.apiRequests, sent: result.apiRequests.used };
    };

    const panel = await run(false);
    const commandLine = await run(true);

    // What the command line's rewind does not send, its preview does not
    // count: the two figures part by what the two rewinds part by. What the
    // memory org's estimate counts beyond either rewind is the same for both;
    // that each preview says what its rewind sends is held on the org of
    // gate G-D2 (`rewindEstimate.requests.test.ts`).
    expect(commandLine.sent).toBeLessThan(panel.sent);
    expect(panel.said - commandLine.said).toBe(panel.sent - commandLine.sent);
  });
});

// ─── A sandbox marked Staging ────────────────────────────────────────────────

describe('CheckpointHandler — the rewind and the undo of a sandbox marked Staging', () => {
  /** A harness of a sandbox marked Staging, whose guard is the real one, answered `answers` in turn. */
  function staging(answers: boolean[], marked = true): { h: Harness; asked: string[] } {
    const h = harness({ registered: registered({ staging: marked }) });
    noAutomation(h);
    const asked: string[] = [];
    const guard = new ProductionGuard({
      orgNameOf: () => 'DEV-SB',
      requestConfirmation: (_summary, _tier, question) => {
        asked.push(question ?? '');
        return Promise.resolve(answers.shift() ?? false);
      },
    });
    h.productionGuard.check.mockImplementation((request) => guard.check(request) as never);
    h.productionGuard.confirmIfNeeded.mockImplementation((check, tier) =>
      guard.confirmIfNeeded(check, tier),
    );
    Object.assign(h.productionGuard, { canAskForConfirmation: true });
    return { h, asked };
  }

  it('asks Production Guard’s question before it rewinds, and writes nothing when it is answered no', async () => {
    const { h, asked } = staging([false, true]);
    const checkpointId = await taken(h);
    changedSince(h);
    const before = stateOf(h.org);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    const sent = h.org.requests;

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    expect(asked).toEqual([
      'Delete at most 1 records (Case), plus the records it gives back or brings back, in the ' +
        'staging org "DEV-SB".',
    ]);
    expect(answerOf(h, 'wv-rewind-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: {
        code: 'GUARD_DECLINED',
        message:
          'The question asked before the rewind of DEV-SB, a sandbox marked Staging, was ' +
          'answered no. No record was read or written.',
      },
    });
    expect(h.org.requests).toBe(sent);
    expect(stateOf(h.org)).toEqual(before);
    expect(h.trail()[0]).toMatchObject({ outcome: 'stopped', guard: 'declined' });

    // Asked again, and answered yes: the same preview rewinds.
    await h.send('wv-rewind-2', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    expect(resultOf(h, 'wv-rewind-2', 'checkpoint:rewind:response').status).toBe('success');
    expect(asked).toHaveLength(2);
    expect(h.trail()[0]).toMatchObject({ outcome: 'success', guard: 'confirmed' });
  });

  it('asks before the undo too, of what the rewind’s journal says it sends to the recycle bin', async () => {
    const { h, asked } = staging([true, false, true]);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');
    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
    const { rewindId } = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    const rewoundTo = stateOf(h.org);

    await h.send('wv-undo-1', 'checkpoint:undo', {
      checkpointId,
      rewindId,
      acceptAutomation: false,
    });
    expect(asked[1]).toBe(
      'Delete at most 1 records (Case), plus the records it gives back or brings back, in the ' +
        'staging org "DEV-SB".',
    );
    expect(answerOf(h, 'wv-undo-1').payload).toMatchObject({ code: 'GUARD_DECLINED' });
    expect(stateOf(h.org)).toEqual(rewoundTo);

    await h.send('wv-undo-2', 'checkpoint:undo', {
      checkpointId,
      rewindId,
      acceptAutomation: false,
    });
    expect(resultOf(h, 'wv-undo-2', 'checkpoint:undo:response').status).toBe('success');
    expect(h.trail()[0]).toMatchObject({ guard: 'confirmed' });
  });

  it('counts the objects ticked alone, and asks nothing of a rewind that deletes none of them', async () => {
    const { h, asked } = staging([]);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');

    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, previewId, { objects: ['Account'] }),
    );

    expect(resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response').status).toBe('success');
    expect(asked).toEqual([]);
  });

  it('asks nothing in a sandbox that is not marked, as no other write there does', async () => {
    const { h, asked } = staging([], false);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');

    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));

    expect(resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response').status).toBe('success');
    expect(asked).toEqual([]);
    expect(h.productionGuard.check).not.toHaveBeenCalled();
  });
});

// ─── A rewind of some objects ────────────────────────────────────────────────

describe('CheckpointHandler — a rewind of some objects', () => {
  it('previews a rewind of the objects named, the diff whole, its automation read on those it writes alone, and refuses one the checkpoint does not hold', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    changedSince(h);
    const asked: Array<readonly string[]> = [];
    h.handler.setTargetAutomation({
      read: (_orgId, objects) => {
        asked.push(objects);
        return Promise.resolve({
          objectsRead: [...objects],
          objects: [],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation);
      },
    });

    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId, objects: ['case'] });

    const answer = answerOf(h, 'wv-preview-1');
    expect(answer.type).toBe('checkpoint:preview:response');
    const diff = answer.payload.diff as { objects: Array<{ objectApiName: string }> };
    expect(diff.objects.map((o) => o.objectApiName).sort()).toEqual(['Account', 'Case']);
    expect(asked).toEqual([['Case']]);
    // The case created since and the case deleted since: not the account renamed.
    expect(answer.payload).toMatchObject({ estimate: { records: 2 } });

    const sent = h.org.requests;
    await h.send('wv-preview-2', 'checkpoint:preview', { checkpointId, objects: ['Lead'] });
    expect(answerOf(h, 'wv-preview-2')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'NOT_HELD' },
    });
    expect(h.org.requests).toBe(sent);
  });

  it('plans the selection from the preview without reading the org, and the rewind that follows does what it planned, to the objects picked alone', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const previewId = await previewed(h, checkpointId, 'wv-preview-1');

    const sent = h.org.requests + h.org.soapCalls;
    await h.send('wv-plan-1', 'checkpoint:plan-selection', {
      checkpointId,
      previewId,
      objects: ['Case'],
      acceptOutside: false,
    });
    expect(h.org.requests + h.org.soapCalls).toBe(sent);
    const answer = answerOf(h, 'wv-plan-1');
    expect(answer.type).toBe('checkpoint:plan-selection:response');
    expect(answer.payload).toEqual({
      checkpointId,
      previewId,
      plan: {
        objects: ['Case'],
        acts: [
          {
            objectApiName: 'Case',
            picked: true,
            toDelete: 1,
            toGiveBack: 0,
            toBringBack: 1,
            toRecreate: 0,
          },
        ],
        left: [],
        needs: [],
        undoCannot: [],
      },
    });
    // Nothing kept of the plan beside the preview it was read from.
    const folder = (await h.store.read(checkpointId))?.folder;
    expect(
      readdirSync(join(folder?.dir ?? '', 'previews', previewId)).filter((name) =>
        name.startsWith('selection-'),
      ),
    ).toEqual([]);

    h.org.ticking = true;
    await h.send('wv-rewind-1', 'checkpoint:rewind', {
      ...rewindOf(checkpointId, previewId),
      objects: ['Case'],
    });
    const result = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response') as ReturnType<
      typeof resultOf
    > & {
      deleted: Array<{ objectApiName: string; deleted: number }>;
      undeleted: Array<{ objectApiName: string; undeleted: number }>;
      restored: unknown[];
      scope?: unknown;
    };
    expect(result.status).toBe('success');
    expect(result.deleted.map(({ objectApiName, deleted }) => [objectApiName, deleted])).toEqual([
      ['Case', 1],
    ]);
    expect(
      result.undeleted.map(({ objectApiName, undeleted }) => [objectApiName, undeleted]),
    ).toEqual([['Case', 1]]);
    expect(result.restored).toEqual([]);
    expect(result.scope).toEqual({
      objects: ['Case'],
      notRewound: { objects: ['Account'], records: 1 },
    });
    expect(h.org.all('Account').find((row) => row.Id === id('001', 1))).toMatchObject({
      Name: 'Renamed',
    });
    expect(h.trail()[0]?.details).toMatchObject({ limitedTo: 'Case' });
  });

  it('refuses to plan a selection from a preview it did not answer, and a malformed one, on the domain’s error channel', async () => {
    const h = harness();
    const checkpointId = await taken(h);

    await h.send('wv-plan-1', 'checkpoint:plan-selection', {
      checkpointId,
      previewId: 'pv-20261022-140512-a1b2',
      objects: ['Case'],
      acceptOutside: false,
    });
    expect(answerOf(h, 'wv-plan-1')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'PREVIEW_GONE' },
    });

    await h.send('wv-plan-2', 'checkpoint:plan-selection', {
      checkpointId,
      previewId: 'pv-20261022-140512-a1b2',
      objects: [],
      acceptOutside: false,
    });
    expect(answerOf(h, 'wv-plan-2')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
  });
});

// ─── The side bar's line under Checkpoints ───────────────────────────────────

/** A later id than any take of these tests makes: the list names it first. */
const LATER_ID = 'ck-20991231-235959-zzzz';

/** Keep beside `checkpointId` another checkpoint of its org, its file as `changes` makes it. */
async function keptBeside(
  h: Harness,
  checkpointId: string,
  changes: Partial<OrgCheckpoint>,
): Promise<void> {
  const first = (await h.store.read(checkpointId))?.checkpoint;
  if (!first) throw new Error('the first checkpoint is not kept');
  await h.store.create(ORG_ID, LATER_ID);
  await h.store.write({ ...first, checkpointId: LATER_ID, ...changes });
}

describe('CheckpointHandler — the side bar’s line', () => {
  it('names the registered org’s latest checkpoint that can be rewound to, read from this machine alone', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    const takenAt = (await h.store.read(checkpointId))?.checkpoint?.takenAt;
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;
    const sent = h.org.requests + h.org.soapCalls;
    // A later take that failed: it can only be deleted.
    await keptBeside(h, checkpointId, { name: 'After UAT', status: 'failed' });

    expect(await h.handler.latestUsableOf(REGISTERED)).toEqual({
      checkpointId,
      name: 'Before UAT',
      takenAt,
    });

    await h.store.update(LATER_ID, (checkpoint) => ({
      ...checkpoint,
      status: 'ready',
      takenAt: '2026-10-22T15:00:00.000Z',
    }));
    expect(await h.handler.latestUsableOf(REGISTERED)).toEqual({
      checkpointId: LATER_ID,
      name: 'After UAT',
      takenAt: '2026-10-22T15:00:00.000Z',
    });
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
    expect(h.org.requests + h.org.soapCalls).toBe(sent);
  });

  it('names nothing for an org with none, a production org, an org it does not know, nor a sandbox refreshed since', async () => {
    const h = harness();
    expect(await h.handler.latestUsableOf(REGISTERED)).toBeUndefined();
    await taken(h);
    // The same Organization Id, registered as a production org: the type alone differs.
    h.orgManager.addOrg(
      registered({
        id: 'org-prod' as UUID,
        alias: 'PROD',
        orgType: 'Production',
        safetyTier: OrgSafetyTier.CRITICAL,
      }),
    );

    expect(await h.handler.latestUsableOf('org-prod')).toBeUndefined();
    // Control: the sandbox's entry names it.
    expect(await h.handler.latestUsableOf(REGISTERED)).toMatchObject({ name: 'Before UAT' });
    expect(await h.handler.latestUsableOf('org-unknown')).toBeUndefined();

    h.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');
    expect(await h.handler.latestUsableOf(REGISTERED)).toBeUndefined();
  });

  it('tells its listeners each time a take is kept, a checkpoint is changed or deleted, or the sweep removes one, and not when nothing changed', async () => {
    const h = harness();
    const told = vi.fn();
    const stop = h.handler.onCheckpointsChanged(told);

    const checkpointId = await taken(h);
    expect(told).toHaveBeenCalledTimes(1);

    await h.send('wv-rename-1', 'checkpoint:rename', { checkpointId, name: 'Clean baseline' });
    expect(told).toHaveBeenCalledTimes(2);
    expect(await h.handler.latestUsableOf(REGISTERED)).toMatchObject({ name: 'Clean baseline' });

    // Nothing deleted, nothing swept: nothing to tell.
    await h.send('wv-delete-0', 'checkpoint:delete', {
      checkpointIds: ['ck-20261022-140000-zzzz'],
    });
    await h.handler.sweep();
    expect(told).toHaveBeenCalledTimes(2);

    await h.send('wv-delete-1', 'checkpoint:delete', { checkpointIds: [checkpointId] });
    expect(told).toHaveBeenCalledTimes(3);
    expect(await h.handler.latestUsableOf(REGISTERED)).toBeUndefined();

    const second = await taken(h, 'wv-take-2');
    expect(told).toHaveBeenCalledTimes(4);
    await h.store.update(second, (checkpoint) => ({
      ...checkpoint,
      expiresAt: '2026-10-01T00:00:00.000Z',
    }));
    await h.handler.sweep();
    expect(told).toHaveBeenCalledTimes(5);

    stop();
    await taken(h, 'wv-take-3');
    expect(told).toHaveBeenCalledTimes(5);
  });

  it('tells nothing of a take refused, and a listener that throws stops neither the others nor the take', async () => {
    const refused = harness({
      org: new HandlerTestOrg({ sandbox: false, edition: 'Enterprise Edition' }),
      registered: registered({ orgType: 'Production' }),
    });
    const toldOfRefused = vi.fn();
    refused.handler.onCheckpointsChanged(toldOfRefused);
    await refused.send('wv-take-1', 'checkpoint:take', TAKE);
    expect(answerOf(refused, 'wv-take-1').type).toBe('checkpoint:error');
    expect(toldOfRefused).not.toHaveBeenCalled();

    const h = harness();
    const told = vi.fn();
    h.handler.onCheckpointsChanged(() => {
      throw new Error('the side bar is gone');
    });
    h.handler.onCheckpointsChanged(told);
    await taken(h);
    expect(told).toHaveBeenCalledTimes(1);
    expect(h.logs).toContainEqual(
      expect.stringContaining('A listener of the checkpoints failed: the side bar is gone'),
    );
  });
});

describe('CheckpointHandler — a checkpoint to another machine, and from one', () => {
  /** This machine, a checkpoint of the org taken; a teammate's, a store of its own, the same org. */
  async function twoMachines(there: { org?: HandlerTestOrg; registered?: SalesforceOrg } = {}) {
    const here = harness();
    const checkpointId = await taken(here);
    const away = harness({
      org: there.org ?? here.org,
      ...(there.registered ? { registered: there.registered } : {}),
    });
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-transfer-'));
    dirs.push(dir);
    return { here, there: away, checkpointId, file: join(dir, 'before-uat.sfcheckpoint') };
  }

  /** The folders a store keeps of any org: none, for an import refused. */
  function foldersOf(h: Harness): string[] {
    return readdirSync(h.store.root).flatMap((org) => readdirSync(join(h.store.root, org)));
  }

  it('exports a checkpoint to the file the host names, under a key drawn once, and keeps it on another machine as a checkpoint of the org, listed and previewed there', async () => {
    const { here, there, checkpointId, file } = await twoMachines();
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    const exported = await here.handler.exportCheckpoint({
      checkpointId,
      out: file,
      sandforgeVersion: '1.70.0',
    });

    if (!exported.exported) throw new Error(exported.refusal.message);
    // The org is not contacted by an export.
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
    expect(exported.header).toMatchObject({ checkpointId, records: 3, objects: 2 });
    const key = parseArchiveKey(exported.key ?? '');
    expect(key).toBeDefined();

    const check = await there.handler.readImport({ orgId: REGISTERED, file });
    expect(check).toMatchObject({ allowed: true, header: { checkpointId } });
    const done = await there.handler.importCheckpoint({
      orgId: REGISTERED,
      file,
      key: key as Buffer,
    });

    expect(done).toMatchObject({
      imported: true,
      outcome: 'imported',
      checkpoint: { checkpointId, org: { alias: 'DEV-SB' } },
      warnings: [
        expect.stringContaining('the lock is per machine'),
        expect.stringContaining('A field your user cannot see'),
        expect.stringContaining('their Undo, stayed there'),
      ],
    });
    await there.send('wv-list-1', 'checkpoint:list', { orgId: REGISTERED });
    expect(answerOf(there, 'wv-list-1').payload.checkpoints).toEqual([
      expect.objectContaining({ checkpointId, valid: true }),
    ]);
    await there.send('wv-preview-1', 'checkpoint:preview', { checkpointId });
    expect(answerOf(there, 'wv-preview-1').type).toBe('checkpoint:preview:response');
  });

  it('records the export and the import in the audit trail, counts and org, and never the file’s path nor the key, which no log line names either', async () => {
    const { here, there, checkpointId, file } = await twoMachines();
    const given = newArchiveKey();

    const exported = await here.handler.exportCheckpoint({
      checkpointId,
      out: file,
      key: given,
      sandforgeVersion: '1.70.0',
    });
    expect(exported).toMatchObject({ exported: true });
    // A key given is never handed back.
    expect(exported).not.toHaveProperty('key');
    const drawn = await here.handler.exportCheckpoint({
      checkpointId,
      out: `${file}.second`,
      sandforgeVersion: '1.70.0',
    });
    const drawnText = drawn.exported ? (drawn.key ?? '') : '';
    expect(drawnText).not.toBe('');
    await there.handler.importCheckpoint({ orgId: REGISTERED, file, key: given });

    expect(here.trail()[0]).toMatchObject({
      action: 'checkpoint_export',
      module: 'checkpoint',
      orgId: REGISTERED,
      outcome: 'success',
      details: { checkpointId, records: 3, objects: 2 },
    });
    expect(there.trail()[0]).toMatchObject({
      action: 'checkpoint_import',
      orgId: REGISTERED,
      outcome: 'success',
      details: { checkpointId, records: 3, objects: 2 },
    });
    const keys = [
      given.toString('hex'),
      given.toString('base64'),
      drawnText,
      drawnText.replaceAll('-', ''),
    ];
    const said = JSON.stringify([
      here.trail(),
      there.trail(),
      here.logs,
      there.logs,
      here.posted,
      there.posted,
    ]);
    for (const secret of [...keys, file, 'before-uat.sfcheckpoint']) {
      expect(said.includes(secret), secret).toBe(false);
    }
  });

  it('refuses, before the key is read, a file of another org, a production org and a user without View All Data — a wrong key given does not reach the refusal — and keeps nothing', async () => {
    const wrongKey = newArchiveKey();
    const cases: Array<{
      code: string;
      says: string;
      prepare: (org: HandlerTestOrg) => void;
      production?: boolean;
    }> = [
      {
        code: 'OTHER_ORG',
        says: 'another org than the one this file holds a checkpoint of',
        prepare: (org) => org.edit('Organization', ORG_ID, { Id: REFRESHED_ORG_ID }),
      },
      {
        code: 'PRODUCTION',
        says: 'is a production org, or cannot be told from one',
        prepare: (org) =>
          org.edit('Organization', ORG_ID, {
            IsSandbox: false,
            OrganizationType: 'Enterprise Edition',
          }),
      },
      {
        code: 'PERMISSIONS',
        says: 'An import needs a user with View All Data and Modify All Data',
        prepare: (org) =>
          org.edit('UserPermissionAccess', '0Up000000000001AAA', { PermissionsViewAllData: false }),
      },
    ];
    for (const { code, says, prepare } of cases) {
      const { here, checkpointId, file } = await twoMachines();
      const exported = await here.handler.exportCheckpoint({
        checkpointId,
        out: file,
        sandforgeVersion: '1.70.0',
      });
      expect(exported.exported).toBe(true);
      const elsewhere = new HandlerTestOrg();
      prepare(elsewhere);
      const there = harness({ org: elsewhere });

      const check = await there.handler.readImport({ orgId: REGISTERED, file });
      const done = await there.handler.importCheckpoint({ orgId: REGISTERED, file, key: wrongKey });

      expect(check, code).toMatchObject({
        allowed: false,
        header: { checkpointId },
        refusal: { code, message: expect.stringContaining(says) },
      });
      expect(done, code).toMatchObject({ imported: false, refusal: { code } });
      expect(foldersOf(there), code).toEqual([]);
      expect(there.trail()[0], code).toMatchObject({
        action: 'checkpoint_import',
        outcome: 'stopped',
        details: { code },
      });
    }
  });

  it('says a file of the org a sandbox was before its refresh is of the org before, nothing imported', async () => {
    const { here, checkpointId, file } = await twoMachines();
    await here.handler.exportCheckpoint({ checkpointId, out: file, sandforgeVersion: '1.70.0' });
    const refreshed = new HandlerTestOrg();
    refreshed.edit('Organization', ORG_ID, { Id: REFRESHED_ORG_ID });
    const there = harness({ org: refreshed });
    there.detector.observe(REGISTERED, { organizationId: ORG_ID }, 'connection');
    there.detector.observe(REGISTERED, { organizationId: REFRESHED_ORG_ID }, 'connection');

    const check = await there.handler.readImport({ orgId: REGISTERED, file });

    expect(check).toMatchObject({
      allowed: false,
      refusal: {
        code: 'OTHER_ORG',
        message: expect.stringContaining(
          'was refreshed on 2026-10-22 14:05 UTC: DEV-SB is another org now',
        ),
      },
    });
  });

  it('refuses a wrong key and a file that is no checkpoint file, keeping nothing', async () => {
    const { here, there, checkpointId, file } = await twoMachines();
    await here.handler.exportCheckpoint({ checkpointId, out: file, sandforgeVersion: '1.70.0' });

    expect(
      await there.handler.importCheckpoint({ orgId: REGISTERED, file, key: newArchiveKey() }),
    ).toMatchObject({ imported: false, header: { checkpointId }, refusal: { code: 'IMPORT_KEY' } });
    writeFileSync(`${file}.txt`, 'name,value\n');
    expect(
      await there.handler.importCheckpoint({
        orgId: REGISTERED,
        file: `${file}.txt`,
        key: newArchiveKey(),
      }),
    ).toMatchObject({ imported: false, refusal: { code: 'IMPORT_NOT_ARCHIVE' } });
    expect(foldersOf(there)).toEqual([]);
  });

  it('refuses the export of a checkpoint whose take never ended, and over a file there already, writing nothing', async () => {
    const { here, checkpointId, file } = await twoMachines();
    writeFileSync(file, 'kept');

    expect(
      await here.handler.exportCheckpoint({ checkpointId, out: file, sandforgeVersion: '1.70.0' }),
    ).toMatchObject({ exported: false, refusal: { code: 'EXPORT_EXISTS' } });

    await here.store.update(checkpointId, (checkpoint) => ({ ...checkpoint, status: 'taking' }));
    expect(
      await here.handler.exportCheckpoint({
        checkpointId,
        out: `${file}.other`,
        sandforgeVersion: '1.70.0',
      }),
    ).toMatchObject({
      exported: false,
      refusal: {
        code: 'TAKING',
        message: expect.stringContaining('it can be exported once taken'),
      },
    });
    expect(existsSync(`${file}.other`)).toBe(false);
    expect(here.trail().filter((entry) => entry.action === 'checkpoint_export')).toEqual([]);
  });
});

describe('CheckpointHandler — Export… and Import… on the page', () => {
  /** A key as an export shows it: thirteen groups of four letters and digits. */
  const KEY_SHOWN = /^(?:[A-Z2-7]{4}-){12}[A-Z2-7]{4}$/;

  /**
   * The window's dialogs, in a folder of the test's own: the save dialog
   * answers `saveAs` there, the open dialog `open`, each undefined when it
   * is closed.
   */
  function dialogs(picks: { saveAs?: string; open?: string } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-page-transfer-'));
    dirs.push(dir);
    const files: CheckpointFileDialogs & {
      pickExportFile: ReturnType<typeof vi.fn>;
      pickImportFile: ReturnType<typeof vi.fn>;
    } = {
      sandforgeVersion: '1.71.0',
      pickExportFile: vi.fn(async () =>
        picks.saveAs === undefined ? undefined : join(dir, picks.saveAs),
      ),
      pickImportFile: vi.fn(async () =>
        picks.open === undefined ? undefined : join(dir, picks.open),
      ),
    };
    return { dir, files };
  }

  /** This machine, a checkpoint of the org taken, its export saved as `before-uat.sfcheckpoint`. */
  async function exportedHere() {
    const { dir, files } = dialogs({ saveAs: 'before-uat.sfcheckpoint' });
    const here = harness({ checkpointFiles: files });
    const checkpointId = await taken(here);
    await here.send('wv-export-1', 'checkpoint:export', { checkpointId });
    const answer = answerOf(here, 'wv-export-1');
    expect(answer.type, JSON.stringify(answer.payload)).toBe('checkpoint:export:response');
    return {
      here,
      dir,
      files,
      checkpointId,
      file: join(dir, 'before-uat.sfcheckpoint'),
      key: String(answer.payload.key),
    };
  }

  /** A teammate's machine, with a store of its own, whose open dialog picks `file`. */
  function teammate(
    file: string,
    there: { org?: HandlerTestOrg; registered?: SalesforceOrg } = {},
  ) {
    const files: CheckpointFileDialogs = {
      sandforgeVersion: '1.71.0',
      pickExportFile: vi.fn(async () => undefined),
      pickImportFile: vi.fn(async () => file),
    };
    return harness({ ...there, checkpointFiles: files });
  }

  /** The folders a store keeps of any org: none, for an import refused. */
  function foldersOf(h: Harness): string[] {
    return existsSync(h.store.root)
      ? readdirSync(h.store.root).flatMap((org) => readdirSync(join(h.store.root, org)))
      : [];
  }

  it('asks where to save once the checkpoint is checked, suggests its id, writes the file its owner’s alone, and answers the key once with the file’s name alone', async () => {
    const { here, dir, files, checkpointId, file, key } = await exportedHere();

    expect(files.pickExportFile).toHaveBeenCalledWith(`${checkpointId}.sfcheckpoint`);
    expect(answerOf(here, 'wv-export-1').payload).toEqual({
      status: 'saved',
      checkpointId,
      fileName: 'before-uat.sfcheckpoint',
      key: expect.stringMatching(KEY_SHOWN),
      records: 3,
      objects: 2,
      bytes: statSync(file).size,
    });
    expect(readFileSync(file, 'utf8').startsWith('{"format":"sandforge-checkpoint"')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['before-uat.sfcheckpoint']);
    const said = JSON.stringify([here.posted, here.logs, here.trail()]);
    expect(said.includes(dir), 'a path reached the page, the log or the trail').toBe(false);
    // The key once: in the answer that shows it, and nowhere else.
    expect(said.split(key).length - 1).toBe(1);
    expect(here.trail()[0]).toMatchObject({
      action: 'checkpoint_export',
      outcome: 'success',
      details: { checkpointId, records: 3, objects: 2 },
    });
  });

  it('refuses the export of a checkpoint whose take never ended, failed, or whose file cannot be read, before the save dialog asks anything, writing nothing', async () => {
    const { dir, files } = dialogs({ saveAs: 'before-uat.sfcheckpoint' });
    const h = harness({ checkpointFiles: files });
    const checkpointId = await taken(h);
    const cases = [
      { status: 'taking', code: 'TAKING', says: 'it can be exported once taken, or deleted' },
      { status: 'failed', code: 'FAILED', says: 'failed: it can only be deleted' },
    ] as const;
    for (const { status, code, says } of cases) {
      await h.store.update(checkpointId, (checkpoint) => ({ ...checkpoint, status }));
      await h.send(`wv-export-${status}`, 'checkpoint:export', { checkpointId });
      expect(answerOf(h, `wv-export-${status}`), status).toMatchObject({
        type: 'checkpoint:error',
        payload: { code, message: expect.stringContaining(says) },
      });
    }
    writeFileSync(h.store.folderOf(ORG_ID, checkpointId).checkpointFile, '{ not json');
    await h.send('wv-export-damaged', 'checkpoint:export', { checkpointId });
    expect(answerOf(h, 'wv-export-damaged')).toMatchObject({
      type: 'checkpoint:error',
      payload: { code: 'DAMAGED', message: expect.stringContaining('cannot be read') },
    });

    expect(files.pickExportFile).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
    expect(h.trail().filter((entry) => entry.action === 'checkpoint_export')).toEqual([]);
  });

  it('says a save dialog closed, writing nothing', async () => {
    const { dir, files } = dialogs();
    const h = harness({ checkpointFiles: files });
    const checkpointId = await taken(h);

    await h.send('wv-export-1', 'checkpoint:export', { checkpointId });

    expect(answerOf(h, 'wv-export-1')).toMatchObject({
      type: 'checkpoint:export:response',
      payload: { status: 'cancelled', checkpointId },
    });
    expect(readdirSync(dir)).toEqual([]);
    expect(h.trail().filter((entry) => entry.action === 'checkpoint_export')).toEqual([]);
  });

  it('replaces a file the person confirmed to replace in the save dialog once the new one is whole, leaving nothing beside it', async () => {
    const { dir, files } = dialogs({ saveAs: 'before-uat.sfcheckpoint' });
    const h = harness({ checkpointFiles: files });
    const checkpointId = await taken(h);
    writeFileSync(join(dir, 'before-uat.sfcheckpoint'), 'an older export');

    await h.send('wv-export-1', 'checkpoint:export', { checkpointId });

    expect(answerOf(h, 'wv-export-1').payload).toMatchObject({
      status: 'saved',
      fileName: 'before-uat.sfcheckpoint',
    });
    const written = readFileSync(join(dir, 'before-uat.sfcheckpoint'), 'utf8');
    expect(written.startsWith('{"format":"sandforge-checkpoint"')).toBe(true);
    expect(readdirSync(dir)).toEqual(['before-uat.sfcheckpoint']);
  });

  it('tells the page a failure of the disk without the folders it happened in', async () => {
    const { dir, files } = dialogs({ saveAs: join('gone', 'before-uat.sfcheckpoint') });
    const h = harness({ checkpointFiles: files });
    const checkpointId = await taken(h);

    await h.send('wv-export-1', 'checkpoint:export', { checkpointId });

    const answer = answerOf(h, 'wv-export-1');
    expect(answer.type).toBe('checkpoint:error');
    expect(answer.payload).toMatchObject({
      code: 'SAVE_REFUSED',
      message: expect.stringContaining('ENOENT'),
      why: 'missing',
      path: 'before-uat.sfcheckpoint',
    });
    expect(JSON.stringify(h.posted).includes(dir)).toBe(false);
    expect(JSON.stringify(h.logs).includes(dir)).toBe(false);
  });

  it('reads the file’s header and the orgs it can be imported for, the org asked before any key, and names the file by a token, never by its path', async () => {
    const { here, dir, checkpointId, file } = await exportedHere();
    const there = teammate(file, { org: here.org });

    await there.send('wv-read-1', 'checkpoint:import-read');

    const answer = answerOf(there, 'wv-read-1');
    expect(answer.type).toBe('checkpoint:import-read:response');
    expect(answer.payload).toEqual({
      status: 'read',
      token: expect.any(String),
      fileName: 'before-uat.sfcheckpoint',
      summary: {
        // It carries the replay annex its take kept.
        formatVersion: 2,
        checkpointFormat: 1,
        sandforgeVersion: '1.71.0',
        // In its 18-character form, its last three letters the org's own checksum.
        organizationId: expect.stringMatching(new RegExp(`^${ORG_ID.slice(0, 15)}[A-Z0-9]{3}$`)),
        orgTier: expect.any(String),
        checkpointId,
        takenAt: expect.any(String),
        records: 3,
        objects: 2,
        files: expect.any(Number),
        bytes: expect.any(Number),
      },
      orgIds: [REGISTERED],
    });
    // The org's guard was asked: its connection was opened.
    expect(vi.mocked(getJsforceConnection)).toHaveBeenCalled();
    expect(JSON.stringify(there.posted).includes(dir)).toBe(false);
    expect(foldersOf(there)).toEqual([]);
  });

  it('refuses, before any key, a file the org does not let in — its user without View All Data, a production org — and one that is no checkpoint file, each with its words, keeping nothing', async () => {
    const { here, dir, file } = await exportedHere();
    const cases: Array<{ code: string; says: string; prepare: (org: HandlerTestOrg) => void }> = [
      {
        code: 'PERMISSIONS',
        says: 'An import needs a user with View All Data and Modify All Data',
        prepare: (org) =>
          org.edit('UserPermissionAccess', '0Up000000000001AAA', { PermissionsViewAllData: false }),
      },
      {
        code: 'PRODUCTION',
        says: 'is a production org, or cannot be told from one',
        prepare: (org) =>
          org.edit('Organization', ORG_ID, {
            IsSandbox: false,
            OrganizationType: 'Enterprise Edition',
          }),
      },
    ];
    for (const { code, says, prepare } of cases) {
      const elsewhere = new HandlerTestOrg();
      prepare(elsewhere);
      const there = teammate(file, { org: elsewhere });
      await there.send('wv-read-1', 'checkpoint:import-read');
      expect(answerOf(there, 'wv-read-1'), code).toMatchObject({
        type: 'checkpoint:error',
        payload: { code, message: expect.stringContaining(says) },
      });
      expect(foldersOf(there), code).toEqual([]);
    }
    writeFileSync(join(dir, 'notes.txt'), 'name,value\n');
    const there = teammate(join(dir, 'notes.txt'), { org: here.org });
    await there.send('wv-read-2', 'checkpoint:import-read');
    expect(answerOf(there, 'wv-read-2')).toMatchObject({
      type: 'checkpoint:error',
      payload: {
        code: 'IMPORT_NOT_ARCHIVE',
        message: expect.stringContaining('This is not a checkpoint file SandForge exported'),
      },
    });
    expect(JSON.stringify(there.posted).includes(dir)).toBe(false);
  });

  it('answers no org to import into for a file of an org not connected here, and never asks one', async () => {
    const { here, file } = await exportedHere();
    const there = teammate(file, {
      org: here.org,
      registered: registered({ orgId: '00D000000000007AAA' }),
    });
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    await there.send('wv-read-1', 'checkpoint:import-read');

    expect(answerOf(there, 'wv-read-1').payload).toMatchObject({ status: 'read', orgIds: [] });
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
  });

  it('says an open dialog closed, and that a checkpoint of the file’s id is kept here already', async () => {
    const { here, file } = await exportedHere();
    const closed = harness({ checkpointFiles: dialogs().files });
    await closed.send('wv-read-1', 'checkpoint:import-read');
    expect(answerOf(closed, 'wv-read-1').payload).toEqual({ status: 'cancelled' });

    const self = teammate(file, { org: here.org });
    self.handler.setStore(here.store);
    await self.send('wv-read-2', 'checkpoint:import-read');
    expect(answerOf(self, 'wv-read-2').payload).toMatchObject({ status: 'read', keptHere: true });
  });

  it('keeps the checkpoint the page confirms with the key shown, after refusing a wrong key, a key that is none and a token the window does not know, each with its words and nothing kept', async () => {
    const { here, dir, checkpointId, file, key } = await exportedHere();
    const there = teammate(file, { org: here.org });
    await there.send('wv-read-1', 'checkpoint:import-read');
    const token = String(answerOf(there, 'wv-read-1').payload.token);
    const asked = (id: string, given: { token?: string; key: string }) =>
      there.send(id, 'checkpoint:import', {
        token: given.token ?? token,
        orgId: REGISTERED,
        key: given.key,
        keepDays: 30,
      });

    await asked('wv-import-1', { key: 'AAAA-'.repeat(12) + 'AAAA' });
    expect(answerOf(there, 'wv-import-1').payload).toMatchObject({
      code: 'IMPORT_KEY',
      message: expect.stringContaining('This key is not the one the file was exported with.'),
    });
    await asked('wv-import-2', { key: 'not a key' });
    expect(answerOf(there, 'wv-import-2').payload).toMatchObject({
      code: 'IMPORT_KEY',
      message: expect.stringContaining('That is not a key SandForge draws'),
    });
    await asked('wv-import-3', { token: 'a-token-of-another-window', key });
    expect(answerOf(there, 'wv-import-3').payload).toMatchObject({
      code: 'IMPORT_FILE_GONE',
      message: expect.stringContaining('click Import… and choose it again.'),
    });
    expect(foldersOf(there)).toEqual([]);

    // Typed in lower case, without its dashes: the key all the same.
    await asked('wv-import-4', { key: key.replaceAll('-', '').toLowerCase() });
    expect(answerOf(there, 'wv-import-4')).toMatchObject({
      type: 'checkpoint:import:response',
      payload: { outcome: 'imported', checkpoint: { checkpointId, org: { alias: 'DEV-SB' } } },
    });
    expect(foldersOf(there)).toEqual([checkpointId]);
    // The token named the file until it was imported, and no longer.
    await asked('wv-import-5', { key });
    expect(answerOf(there, 'wv-import-5').payload).toMatchObject({ code: 'IMPORT_FILE_GONE' });
    // Read again and imported again: the same checkpoint, left as it is.
    await there.send('wv-read-2', 'checkpoint:import-read');
    const again = String(answerOf(there, 'wv-read-2').payload.token);
    await asked('wv-import-6', { token: again, key });
    expect(answerOf(there, 'wv-import-6').payload).toMatchObject({ outcome: 'alreadyKept' });

    const said = JSON.stringify([there.posted, there.logs, there.trail()]);
    expect(said.includes(dir)).toBe(false);
    expect(said.includes(key)).toBe(false);
    expect(said.includes(key.replaceAll('-', '').toLowerCase())).toBe(false);
  });

  it('refuses a key that is none with what the org refuses first, as a key given is', async () => {
    const { file } = await exportedHere();
    const production = new HandlerTestOrg();
    const there = teammate(file, { org: production });
    await there.send('wv-read-1', 'checkpoint:import-read');
    const token = String(answerOf(there, 'wv-read-1').payload.token);
    // The org becomes a production org between the read and the import.
    production.edit('Organization', ORG_ID, {
      IsSandbox: false,
      OrganizationType: 'Enterprise Edition',
    });

    await there.send('wv-import-1', 'checkpoint:import', {
      token,
      orgId: REGISTERED,
      key: 'not a key',
      keepDays: 30,
    });

    expect(answerOf(there, 'wv-import-1').payload).toMatchObject({ code: 'PRODUCTION' });
  });

  it('refuses Export… and Import… in a window without dialogs, writing nothing', async () => {
    const h = harness();
    const checkpointId = await taken(h);

    await h.send('wv-export-1', 'checkpoint:export', { checkpointId });
    await h.send('wv-read-1', 'checkpoint:import-read');

    expect(answerOf(h, 'wv-export-1').payload).toMatchObject({
      code: 'NO_FILE_DIALOG',
      message: expect.stringContaining(
        'with npx sandforge checkpoint export. Nothing was written.',
      ),
    });
    expect(answerOf(h, 'wv-read-1').payload).toMatchObject({
      code: 'NO_FILE_DIALOG',
      message: expect.stringContaining(
        'with npx sandforge checkpoint import. Nothing was imported.',
      ),
    });
  });
});

// ─── A pipeline's Checkpoint and Rewind steps ────────────────────────────────

/** The pipeline step that runs the take or the rewind: a nightly reset on a schedule. */
const ORIGIN = {
  pipeline: 'Nightly reset',
  step: 'Rewind the sandbox',
  trigger: 'schedule',
} as const;

/** When the Rewind step was confirmed, as the Automation side read it. */
const GRANTED_AT = '2026-10-21T09:00:00.000Z';

/**
 * A Rewind step of the registered org to `checkpointId`, confirmed for its
 * configuration: nothing accepted, ten records at most, the people at work
 * not looked at, unless said.
 */
function rewindStep(checkpointId: string, config: Record<string, unknown> = {}) {
  const read = pipelineRewindStepConfigSchema.parse({
    orgId: REGISTERED,
    checkpointId,
    maxRecords: 10,
    refuseWhenActive: false,
    ...config,
  });
  return {
    config: read,
    grant: {
      organizationId: ORG_ID,
      checkpointId,
      digest: rewindGrantDigest(read),
      grantedAt: GRANTED_AT,
    },
    origin: ORIGIN,
  };
}

/** What a step was refused with, or a failed test. */
async function stepRefusal(step: Promise<unknown>): Promise<CheckpointStepRefused> {
  try {
    await step;
  } catch (err: unknown) {
    if (err instanceof CheckpointStepRefused) return err;
    throw err;
  }
  throw new Error('The step was not refused.');
}

/** What the org was sent that writes: updates and deletes, and what its records hold. */
function writesOf(org: HandlerTestOrg) {
  return { updates: org.updates.length, deletes: org.deletes.length, state: stateOf(org) };
}

describe('CheckpointHandler — a pipeline’s Checkpoint step', () => {
  it('takes a checkpoint named as the step says, {date} put in the place of T0, listed in the registry and in Live Operations, and answers what it kept to no page', async () => {
    const h = harness();

    const kept = await h.handler.takeForPipeline({
      config: pipelineCheckpointStepConfigSchema.parse({
        orgId: REGISTERED,
        mode: 'everything',
        name: 'Nightly {date}',
      }),
      origin: ORIGIN,
    });

    expect(kept).toMatchObject({
      name: 'Nightly 2026-10-22 14:05 UTC',
      records: 3,
      objects: 2,
      movedWhileTaken: { changed: 0, deleted: 0, created: 0 },
    });
    expect(kept.bytes).toBeGreaterThan(0);
    const read = await h.store.read(kept.checkpointId);
    expect(read?.checkpoint).toMatchObject({ name: kept.name, status: 'ready' });
    expect(read?.checkpoint?.expiresAt).not.toBeNull();
    await Promise.resolve();
    expect(h.registry.get(kept.operationId)).toMatchObject({
      module: 'checkpoint',
      status: 'completed',
    });
    expect(h.tracker.get(kept.operationId)).toMatchObject({
      status: 'completed',
      description: "Pipeline 'Nightly reset': taking a checkpoint of DEV-SB",
    });
    expect(h.posted.filter((message) => message.type === 'checkpoint:take:response')).toEqual([]);
  });

  it('fails with the take’s refusal, its code and its words, keeping nothing: the day’s requests, a production org whatever the registry says', async () => {
    const h = harness();
    h.org.limits = { Max: 5_000_000, Remaining: 3 };

    const budget = await stepRefusal(
      h.handler.takeForPipeline({
        config: pipelineCheckpointStepConfigSchema.parse({ orgId: REGISTERED, mode: 'everything' }),
        origin: ORIGIN,
      }),
    );
    expect(budget.code).toBe('API_BUDGET');
    expect(budget.message).toContain('DEV-SB');
    h.org.limits = { Max: 5_000_000, Remaining: 4_999_000 };

    h.org.edit('Organization', ORG_ID, {
      IsSandbox: false,
      OrganizationType: 'Enterprise Edition',
    });
    const production = await stepRefusal(
      h.handler.takeForPipeline({
        config: pipelineCheckpointStepConfigSchema.parse({ orgId: REGISTERED, mode: 'everything' }),
        origin: ORIGIN,
      }),
    );
    expect(production.code).toBe('PRODUCTION');
    expect(production.message).toContain(
      'SandForge never takes a checkpoint of, or rewinds, a production org',
    );
    expect(await h.store.list()).toEqual([]);
  });

  it('is stopped by the step’s Stop, before the take and between two reads, keeping nothing', async () => {
    const h = harness();
    const before = new AbortController();
    before.abort();
    const step = {
      config: pipelineCheckpointStepConfigSchema.parse({ orgId: REGISTERED, mode: 'everything' }),
      origin: ORIGIN,
    };

    await expect(h.handler.takeForPipeline(step, before.signal)).rejects.toBeInstanceOf(
      StepCancelledError,
    );

    const during = new AbortController();
    h.onQuery((soql) => {
      if (/^SELECT Id, SystemModstamp, CreatedDate/.test(soql)) during.abort();
    });
    await expect(h.handler.takeForPipeline(step, during.signal)).rejects.toBeInstanceOf(
      StepCancelledError,
    );
    expect(await h.store.list()).toEqual([]);
  });
});

describe('CheckpointHandler — a pipeline’s Rewind step', () => {
  it('rewinds from a preview it reads itself, under an operation of its own, recorded with its pipeline, its step, its trigger and when it was confirmed', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    const atCheckpoint = stateOf(h.org);
    changedSince(h);
    h.org.ticking = true;

    const rewound = await h.handler.rewindForPipeline(rewindStep(checkpointId));

    expect(rewound.result).toMatchObject({ status: 'success', residual: [] });
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
    expect(rewound.estimate.records).toBe(3);
    await Promise.resolve();
    expect(h.registry.get(rewound.operationId)?.status).toBe('completed');
    expect(h.tracker.get(rewound.operationId)).toMatchObject({
      status: 'completed',
      description: "Pipeline 'Nightly reset': rewinding DEV-SB to 'Before UAT'",
    });
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      operationId: rewound.operationId,
      orgId: REGISTERED,
      outcome: 'success',
      details: {
        checkpointId,
        rewindId: rewound.result.rewindId,
        status: 'success',
        pipeline: 'Nightly reset',
        step: 'Rewind the sandbox',
        trigger: 'schedule',
        grantedAt: GRANTED_AT,
      },
    });
    expect(h.posted.filter((message) => message.type === 'checkpoint:rewind:response')).toEqual([]);
  });

  it('leaves masked what a rewind of the panel stopped part way was giving back, though it takes that one up', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Account.Name'] },
      { root: h.store.root, now: new Date(T0 + 60_000) },
    );
    await h.send('wv-preview-1', 'checkpoint:preview', { checkpointId, acceptUnmask: true });
    const { diff } = answerOf(h, 'wv-preview-1').payload as { diff: { previewId: string } };
    h.org.ticking = true;
    h.org.beforeDelete = () => {
      h.org.beforeDelete = undefined;
      h.registry.abort('wv-rewind-1');
    };
    await h.send(
      'wv-rewind-1',
      'checkpoint:rewind',
      rewindOf(checkpointId, diff.previewId, { acceptUnmask: true }),
    );
    const stopped = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    expect(stopped.status).toBe('cancelled');
    const name = (): unknown => h.org.all('Account').find((row) => row.Id === id('001', 1))?.Name;
    h.org.edit('Account', id('001', 1), { Name: 'Masked' });

    const { result } = await h.handler.rewindForPipeline(rewindStep(checkpointId));

    expect(result.rewindId).toBe(stopped.rewindId);
    expect(name()).toBe('Masked');
  });

  it('lists a rewind the org refused part of as partial in Live Operations, never completed', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    // A validation rule on the account: its name is not given back, the cases are.
    h.org.refuseUpdate.set(id('001', 1), {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'Name is locked',
    });
    h.org.ticking = true;

    const rewound = await h.handler.rewindForPipeline(rewindStep(checkpointId));

    expect(rewound.result.status).toBe('partial');
    expect(operationMessages(h, 'operation:completed', rewound.operationId)).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ result: { status: 'partial' } }) as unknown,
      }),
    ]);
    expect(h.tracker.get(rewound.operationId)?.status).toBe('partial');
  });

  it('leaves the panel’s preview as it was: the panel’s rewind confirmed on it goes after the step’s, reading the org again', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    const atCheckpoint = stateOf(h.org);
    changedSince(h);
    const panelPreview = await previewed(h, checkpointId, 'wv-preview-1');
    h.org.ticking = true;

    const rewound = await h.handler.rewindForPipeline(rewindStep(checkpointId));

    expect(rewound.result.status).toBe('success');
    // Its own preview, which the rewind removes once it went through; the
    // panel's is kept as it was.
    const kept = await h.store.read(checkpointId);
    expect(readdirSync(kept?.folder.previewsDir ?? '')).toEqual([panelPreview]);
    await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, panelPreview));
    const panel = resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response');
    // Nothing of what the panel confirmed still differs: the step put it back.
    expect(panel).toMatchObject({ status: 'success', residual: [] });
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
  });

  it('rewinds from its own preview as that preview read the org, not reading it again before the first pass, as the panel’s rewind does', async () => {
    const run = async (step: boolean): Promise<number> => {
      const h = harness();
      noAutomation(h);
      const checkpointId = await taken(h);
      changedSince(h);
      if (step) {
        h.org.ticking = true;
        return (await h.handler.rewindForPipeline(rewindStep(checkpointId))).result.apiRequests
          .used;
      }
      const previewId = await previewed(h, checkpointId, 'wv-preview-1');
      h.org.ticking = true;
      await h.send('wv-rewind-1', 'checkpoint:rewind', rewindOf(checkpointId, previewId));
      return resultOf(h, 'wv-rewind-1', 'checkpoint:rewind:response').apiRequests.used;
    };

    const panel = await run(false);
    const step = await run(true);

    expect(step).toBeLessThan(panel);
  });

  it('refuses a rewind of more records than its limit before it writes, with both numbers, and rewinds one at its limit', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    const atCheckpoint = stateOf(h.org);
    changedSince(h);
    const before = writesOf(h.org);

    const refused = await stepRefusal(
      h.handler.rewindForPipeline(rewindStep(checkpointId, { maxRecords: 2 })),
    );

    expect(refused.code).toBe('TOO_MANY_TO_REWIND');
    expect(refused.message).toBe(
      'The rewind of DEV-SB would rewind 3 records (1 to delete, 1 to give back, 1 to bring ' +
        "back), past this step's limit of 2. Rewind refused; preview the rewind, then raise the " +
        "step's maxRecords to what it rewinds and confirm it again. No record was written.",
    );
    expect(writesOf(h.org)).toEqual(before);
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'stopped',
      details: { checkpointId, code: 'TOO_MANY_TO_REWIND', pipeline: 'Nightly reset' },
    });

    h.org.ticking = true;
    const rewound = await h.handler.rewindForPipeline(rewindStep(checkpointId, { maxRecords: 3 }));
    expect(rewound.result.status).toBe('success');
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
  });

  it('refuses before it writes while someone else was at work in the org in the hour before, saying how many people, and rewinds when told not to look', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const before = writesOf(h.org);

    const refused = await stepRefusal(
      h.handler.rewindForPipeline(rewindStep(checkpointId, { refuseWhenActive: true })),
    );

    expect(refused.code).toBe('PEOPLE_ACTIVE');
    expect(refused.message).toMatch(
      /^1 person other than the user the rewind writes as changed records of the checkpoint's objects in DEV-SB in the hour before the rewind read it/,
    );
    expect(writesOf(h.org)).toEqual(before);

    h.org.ticking = true;
    const rewound = await h.handler.rewindForPipeline(
      rewindStep(checkpointId, { refuseWhenActive: false }),
    );
    expect(rewound.result.status).toBe('success');
  });

  it('lets through, when told to look, a rewind whose own user alone was at work in the hour before', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, MEMORY_ORG_USER);
    clock = T0 + 120_000;
    h.org.ticking = true;

    const rewound = await h.handler.rewindForPipeline(
      rewindStep(checkpointId, { refuseWhenActive: true }),
    );

    expect(rewound.result.status).toBe('success');
    expect(h.org.all('Account').find((row) => row.Id === id('001', 1))?.Name).toBe('Northwind');
  });

  it('refuses for want of an acceptance its configuration does not give, naming the setting, before it writes', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    changedSince(h);
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [],
          unread: [{ part: 'flows', reason: 'Tooling API timed out' }],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });
    const before = writesOf(h.org);

    const refused = await stepRefusal(h.handler.rewindForPipeline(rewindStep(checkpointId)));

    expect(refused.code).toBe('AUTOMATION');
    expect(refused.message).toMatch(
      /Rewind refused; turn on muteAutomation in the step for what a bypass keeps quiet, or acceptAutomation to let it run, and confirm it again to rewind all the same\. No record was written\.$/,
    );
    expect(writesOf(h.org)).toEqual(before);

    h.org.ticking = true;
    const rewound = await h.handler.rewindForPipeline(
      rewindStep(checkpointId, { acceptAutomation: true }),
    );
    expect(rewound.result.status).toBe('success');
  });

  it('names every bound and acceptance it is refused for before it writes, the first as its code, saying once that nothing was written', async () => {
    // Refused past its limit alone, a step whose limit was raised and
    // confirmed again was refused next for the people at work, then for its
    // automation, where its own check had read all three.
    const h = harness();
    const checkpointId = await taken(h);
    changedSince(h);
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [],
          unread: [{ part: 'flows', reason: 'Tooling API timed out' }],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });
    const before = writesOf(h.org);

    const refused = await stepRefusal(
      h.handler.rewindForPipeline(
        rewindStep(checkpointId, { maxRecords: 2, refuseWhenActive: true }),
      ),
    );

    expect(refused.code).toBe('TOO_MANY_TO_REWIND');
    expect(refused.alsoRefused.map(({ code }) => code)).toEqual(['PEOPLE_ACTIVE', 'AUTOMATION']);
    expect(refused.message).toMatch(
      /^The rewind of DEV-SB would rewind 3 records [^]*past this step's limit of 2\. Rewind refused; [^]*No record was written\. 1 person other than the user the rewind writes as [^]*Rewind refused; [^]*turn on muteAutomation in the step [^]*to rewind all the same\.$/,
    );
    expect(refused.message.match(/No record was (read or )?written\./g)).toEqual([
      'No record was written.',
    ]);
    expect(refused.alsoRefused[1]?.message).toMatch(/No record was written\.$/);
    expect(writesOf(h.org)).toEqual(before);
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'stopped',
      details: { checkpointId, code: 'TOO_MANY_TO_REWIND', pipeline: 'Nightly reset' },
    });
  });

  it('names every refusal of the rewind’s own gate once it read the org again, the first as its code', async () => {
    // What the org runs, read again by the rewind after the step's own check:
    // a flow emailing an account's owner, read in part, with no single email
    // left today.
    const h = harness();
    const checkpointId = await taken(h);
    changedSince(h);
    let reads = 0;
    h.handler.setTargetAutomation({
      read: (_orgId, objects) => {
        reads++;
        return Promise.resolve({
          objectsRead: [...objects],
          objects:
            reads === 1
              ? []
              : [
                  {
                    objectApiName: 'Account',
                    flows: [
                      {
                        apiName: 'Account_changed',
                        label: 'Account changed',
                        timing: 'afterSave',
                        startsOn: 'update',
                        condition: 'read',
                        permissions: [],
                        messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                      },
                    ],
                    triggers: [],
                  },
                ],
          unread: reads === 1 ? [] : [{ part: 'flows', reason: 'Tooling API timed out' }],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation);
      },
    });
    h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 0 } };
    const before = writesOf(h.org);

    const refused = await stepRefusal(h.handler.rewindForPipeline(rewindStep(checkpointId)));

    expect(reads).toBe(2);
    expect(refused.code).toBe('EMAILS');
    expect(refused.alsoRefused.map(({ code }) => code)).toEqual(['AUTOMATION']);
    expect(refused.message).toMatch(
      /^This rewind would make DEV-SB send about 1 single email, 0 of 15 left today[^]*No record was written\. DEV-SB: 1 flow\(s\), trigger\(s\) or rule\(s\) of Account run [^]*Rewind refused; accept that it runs to rewind all the same\.$/,
    );
    expect(refused.alsoRefused[0]?.message).toMatch(/No record was written\.$/);
    expect(writesOf(h.org)).toEqual(before);
  });

  describe('a Rewind step that mutes', () => {
    /** What the org runs as accounts are updated: a flow a bypass keeps quiet that emails the owner, and what is said beside. */
    const quietable = (
      rest: ForgeTargetAutomation['objects'][number]['flows'] = [],
    ): { read: (orgId: string, objects: readonly string[]) => Promise<ForgeTargetAutomation> } => ({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Account_changed',
                  label: 'Account changed',
                  timing: 'afterSave',
                  startsOn: 'update',
                  condition: 'read',
                  permissions: [{ name: 'Skip_Account', bypass: true, held: false }],
                  messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                },
                ...rest,
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
          bypassGrants: [
            {
              permission: 'Skip_Account',
              permissionSets: [{ name: 'Skip_Account_Set', label: 'Skip', grants: 1 }],
            },
          ],
        } satisfies ForgeTargetAutomation),
    });

    /** The org's permission sets, reached through the connection its records are read by. */
    function withPermissionSets(
      h: Harness,
      setup: Pick<MemoryPermissionOrgSetup, 'refuseDeleting'> = {},
    ): ReturnType<typeof memoryPermissionOrg> {
      const permissions = memoryPermissionOrg({
        organizationId: ORG_ID,
        userId: MEMORY_ORG_USER,
        sets: [{ id: '0PS000000000001AAA', name: 'Skip_Account_Set' }],
        ...setup,
      });
      const base = connectionOf(h.org);
      vi.mocked(getJsforceConnection).mockImplementation(
        async () =>
          ({
            ...base,
            identity: () => permissions.connection.identity(),
            query: (soql: string, options?: { scanAll?: boolean }) =>
              /PermissionSet|PermissionsAssign/.test(soql)
                ? permissions.connection.query(soql)
                : base.query(soql, options),
            sobject: (objectApiName: string) =>
              objectApiName === 'PermissionSetAssignment'
                ? permissions.connection.sobject(objectApiName)
                : base.sobject(objectApiName),
          }) as never,
      );
      h.handler.setMuteLeases({ dir: dirs[dirs.length - 1] ?? tmpdir(), renewEveryMs: 0 });
      return permissions;
    }

    it('rewinds through the bypass, with neither acceptance, what it would have sent left unsent, the set assigned for the rewind and taken back', async () => {
      const h = harness();
      const checkpointId = await taken(h);
      changedSince(h);
      h.handler.setTargetAutomation(quietable());
      // An org on All email, with one email left today: the flow would be refused twice.
      h.org.anonymousApex = { compiled: true, success: true };
      h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 0 } };
      const permissions = withPermissionSets(h);

      const without = await stepRefusal(h.handler.rewindForPipeline(rewindStep(checkpointId)));
      expect(without.code).toBe('EMAILS');
      expect(permissions.writes).toEqual([]);

      h.org.ticking = true;
      const rewound = await h.handler.rewindForPipeline(
        rewindStep(checkpointId, { muteAutomation: true }),
      );

      expect(rewound.result.status).toBe('success');
      expect(rewound.result.mutedAutomation).toMatchObject({
        state: 'muted',
        assigned: ['Skip_Account_Set'],
        released: true,
      });
      expect(permissions.writes.map((write) => write.kind)).toEqual(['insert', 'delete']);
    });

    it('is still refused for what no bypass keeps quiet, naming the one setting that lifts it, nothing assigned', async () => {
      const h = harness();
      const checkpointId = await taken(h);
      changedSince(h);
      h.handler.setTargetAutomation(
        quietable([
          {
            apiName: 'Account_noted',
            label: 'Account noted',
            timing: 'afterSave',
            startsOn: 'update',
            condition: 'read',
            permissions: [],
          },
        ]),
      );
      const permissions = withPermissionSets(h);
      const before = writesOf(h.org);

      const refused = await stepRefusal(
        h.handler.rewindForPipeline(rewindStep(checkpointId, { muteAutomation: true })),
      );

      expect(refused.code).toBe('AUTOMATION');
      expect(refused.message).toContain('1 flow(s), trigger(s) or rule(s) of Account run');
      // The step mutes already: what it lists is what no bypass keeps quiet,
      // which only acceptAutomation lets through.
      expect(refused.message).toMatch(
        /Rewind refused; turn on acceptAutomation in the step to let what no bypass keeps quiet run, and confirm it again to rewind all the same\. No record was written\.$/,
      );
      expect(refused.message).not.toContain('muteAutomation');
      expect(permissions.writes).toEqual([]);
      expect(writesOf(h.org)).toEqual(before);
    });

    it('says what it assigned and that the org would not take it back of a rewind that throws once it wrote: in the error, the audit trail and the log', async () => {
      const h = harness();
      const checkpointId = await taken(h);
      changedSince(h);
      h.handler.setTargetAutomation(quietable());
      // The session expires once the first pass wrote: the read again after
      // it fails, and so does the delete of the assignment.
      withPermissionSets(h, { refuseDeleting: { '0Paxx0000000001AAA': 'INVALID_SESSION_ID' } });
      const serverTime = h.org.serverTime.bind(h.org);
      h.org.serverTime = async () => {
        if (h.org.updates.length + h.org.deletes.length > 0) {
          throw new Error('INVALID_SESSION_ID: Session expired or invalid');
        }
        return serverTime();
      };
      h.org.ticking = true;

      const thrown = await h.handler
        .rewindForPipeline(rewindStep(checkpointId, { muteAutomation: true }))
        .catch((err: unknown) => err);

      expect((thrown as Error).message).toBe('INVALID_SESSION_ID: Session expired or invalid');
      expect(mutedOfError(thrown)).toMatchObject({
        state: 'muted',
        assigned: ['Skip_Account_Set'],
        released: false,
      });
      expect(h.trail()[0]).toMatchObject({
        action: 'checkpoint_rewind',
        outcome: 'failure',
        muted: { assigned: ['Skip_Account_Set'], released: false },
      });
      expect(h.logs).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^\[WARN\] checkpoint:rewind .*mute: assigned Skip_Account_Set .*not taken back: .*INVALID_SESSION_ID/,
          ),
        ]),
      );
    });
  });

  it('refuses a rewind whose writes would send more emails than the org has left today, whatever it accepts', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 0 } };
    h.handler.setTargetAutomation({
      read: (_orgId, objects) =>
        Promise.resolve({
          objectsRead: [...objects],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Account_changed',
                  label: 'Account changed',
                  timing: 'afterSave',
                  startsOn: 'update',
                  condition: 'read',
                  permissions: [],
                  messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        } satisfies ForgeTargetAutomation),
    });
    const before = writesOf(h.org);

    const refused = await stepRefusal(
      h.handler.rewindForPipeline(
        rewindStep(checkpointId, {
          acceptAutomation: true,
          acceptNoUndo: true,
          acceptRecreate: true,
          acceptUnseen: true,
        }),
      ),
    );

    expect(refused.code).toBe('EMAILS');
    expect(writesOf(h.org)).toEqual(before);
  });

  describe('of a checkpoint of picked objects whose records outside it hang from what it deletes', () => {
    /**
     * A checkpoint of the accounts alone, the cases going with their account;
     * since, an account renamed, and a new one with a case under it. A flow
     * emails an account's owner as it is deleted, and the org has no single
     * email left today.
     */
    async function outsideHangs(h: Harness): Promise<string> {
      h.handler.setTargetAutomation({
        read: (_orgId, objects) =>
          Promise.resolve({
            objectsRead: [...objects],
            objects: [
              {
                objectApiName: 'Account',
                flows: [
                  {
                    apiName: 'Account_gone',
                    label: 'Account gone',
                    timing: 'beforeSave',
                    startsOn: 'delete',
                    condition: 'read',
                    permissions: [],
                    messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                  },
                ],
                triggers: [],
              },
            ],
            unread: [],
            conditionsNotRead: 0,
            conditionsBound: 0,
            requests: 0,
          } satisfies ForgeTargetAutomation),
      });
      await h.send('wv-take-1', 'checkpoint:take', {
        ...TAKE,
        mode: 'picked',
        objects: ['Account'],
      });
      const checkpointId = (answerOf(h, 'wv-take-1').payload.checkpoint as { checkpointId: string })
        .checkpointId;
      clock = T0 + 60_000;
      h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
      h.org.add('Account', { Id: id('001', 3), Name: 'New', LastModifiedById: COLLEAGUE });
      h.org.add('Case', {
        Id: id('500', 3),
        Subject: 'Under it',
        AccountId: id('001', 3),
        LastModifiedById: COLLEAGUE,
      });
      clock = T0 + 120_000;
      h.org.emailLimits = { SingleEmail: { Max: 15, Remaining: 0 } };
      return checkpointId;
    }

    const cascading = () =>
      new HandlerTestOrg(
        {},
        { Account: [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: true }] },
      );

    const ACCEPTED = {
      acceptAutomation: true,
      acceptNoUndo: true,
      acceptRecreate: true,
      acceptUnseen: true,
    };

    it('rewinds, its emails counted as its own rewind keeps the account the case hangs from: none', async () => {
      // Its check before the rewind counted the account's delete, which the
      // rewind without acceptOutside never makes, and refused the step for
      // an email it would not have sent.
      const h = harness({ org: cascading() });
      const checkpointId = await outsideHangs(h);
      h.org.ticking = true;

      const rewound = await h.handler.rewindForPipeline(rewindStep(checkpointId, ACCEPTED));

      expect(rewound.result.status).not.toBe('failure');
      expect(h.org.all('Account').map((row) => [row.Id, row.Name])).toEqual([
        [id('001', 1), 'Northwind'],
        [id('001', 2), 'Contoso'],
        [id('001', 3), 'New'],
      ]);
      expect(h.org.all('Case').map((row) => row.Id)).toContain(id('500', 3));
    });

    it('refuses, by its own count before the rewind starts, one of its objects that deletes the account along', async () => {
      // Of some objects with acceptOutside, its check counted the rewind that
      // keeps the account, and let the step through to a rewind that read
      // the org again and refused it for the email.
      const h = harness({ org: cascading() });
      const checkpointId = await outsideHangs(h);
      const before = writesOf(h.org);

      const refused = await stepRefusal(
        h.handler.rewindForPipeline(
          rewindStep(checkpointId, { ...ACCEPTED, objects: ['Account'], acceptOutside: true }),
        ),
      );

      expect(refused.code).toBe('EMAILS');
      expect(refused.message).toContain('0 of 15 left today');
      expect(
        h.posted.filter(
          (message) =>
            message.type === 'operation:started' &&
            String((message.payload as { operationId?: unknown }).operationId).startsWith(
              'checkpoint:pipeline:',
            ),
        ),
      ).toEqual([]);
      expect(writesOf(h.org)).toEqual(before);
    });
  });

  it('refuses a rewind the org delivers the emails of, naming the step’s setting and no flag of a command line, before it writes; acceptEmails lets it through', async () => {
    const h = harness();
    const checkpointId = await taken(h);
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.anonymousApex = { compiled: true, success: true };
    sendingEmail(h);
    const accepted = {
      acceptAutomation: true,
      acceptNoUndo: true,
      acceptRecreate: true,
      acceptUnseen: true,
    };
    const before = writesOf(h.org);

    const refused = await stepRefusal(
      h.handler.rewindForPipeline(rewindStep(checkpointId, accepted)),
    );

    expect(refused.code).toBe('EMAILS_DELIVERED');
    expect(refused.message).toContain(
      'Turn on acceptEmails in the step and confirm it again to rewind all the same',
    );
    expect(refused.message).not.toContain('--accept-emails');
    expect(refused.message).not.toContain('--mute-automation');
    expect(writesOf(h.org)).toEqual(before);

    h.org.ticking = true;
    const rewound = await h.handler.rewindForPipeline(
      rewindStep(checkpointId, { ...accepted, acceptEmails: true }),
    );

    expect(rewound.result.status).toBe('success');
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      details: { deliverability: 'all', confirmed: 'emails' },
    });
  });

  it('answers no, with nobody to ask, to deleting the rest when its user may not delete some of it: nothing written, the step failing with the objects named', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    h.org.undeletable.add('Case');
    const before = writesOf(h.org);
    h.org.ticking = true;

    const refused = await stepRefusal(h.handler.rewindForPipeline(rewindStep(checkpointId)));

    expect(refused.code).toBe('UNDELETABLE_UNATTENDED');
    expect(refused.message).toBe(
      'The user SandForge connects to DEV-SB as may not delete the Case (1) record(s) this ' +
        'rewind deletes. With nobody to ask whether to delete the rest, the deletion was left ' +
        'untouched. Give the user Delete on those objects, or rewind from the Checkpoints page, ' +
        'which asks. No record was written.',
    );
    expect(refused.result?.status).toBe('cancelled');
    expect(writesOf(h.org)).toEqual(before);
    const [entry] = h.trail();
    expect(entry).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'stopped',
      details: { code: 'UNDELETABLE_UNATTENDED', pipeline: 'Nightly reset' },
    });
    expect(h.tracker.get(entry?.operationId ?? '')?.status).toBe('failed');
  });

  it('is stopped by the step’s Stop: before it writes, as the step’s cancellation with nothing written; once it wrote, with its result', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const before = writesOf(h.org);
    const already = new AbortController();
    already.abort();

    await expect(
      h.handler.rewindForPipeline(rewindStep(checkpointId), already.signal),
    ).rejects.toBeInstanceOf(StepCancelledError);
    expect(writesOf(h.org)).toEqual(before);
    expect(h.trail()[0]).toMatchObject({
      outcome: 'stopped',
      details: { code: 'ABORTED_BEFORE_START' },
    });

    // While its own preview reads the org.
    const reading = new AbortController();
    h.onQuery((soql) => {
      if (/FROM UserPermissionAccess/.test(soql)) reading.abort();
    });
    await expect(
      h.handler.rewindForPipeline(rewindStep(checkpointId), reading.signal),
    ).rejects.toBeInstanceOf(StepCancelledError);
    expect(writesOf(h.org)).toEqual(before);
    h.onQuery(() => undefined);

    // As its first delete goes.
    const writing = new AbortController();
    h.org.ticking = true;
    h.org.beforeDelete = () => {
      h.org.beforeDelete = undefined;
      writing.abort();
    };
    const stopped = await h.handler.rewindForPipeline(rewindStep(checkpointId), writing.signal);
    expect(stopped.result.status).toBe('cancelled');
    expect(h.registry.get(stopped.operationId)?.status).toBe('aborted');
    expect(h.tracker.get(stopped.operationId)?.status).toBe('cancelled');
  });

  it('refuses, before it reaches the org, a configuration that does not read and a confirmation given for another one', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const connected = vi.mocked(getJsforceConnection).mock.calls.length;

    const latest = rewindStep(checkpointId);
    const invalid = await stepRefusal(
      h.handler.rewindForPipeline({
        ...latest,
        config: { ...latest.config, checkpointId: 'latest' },
      }),
    );
    expect(invalid.code).toBe('CONFIG_INVALID');
    expect(invalid.message).toContain('never latest');

    const confirmed = rewindStep(checkpointId, { maxRecords: 10 });
    const changed = await stepRefusal(
      h.handler.rewindForPipeline({
        ...confirmed,
        config: { ...confirmed.config, maxRecords: 500 },
      }),
    );
    expect(changed.code).toBe('NOT_CONFIRMED');
    expect(changed.message).toBe(
      'Rewind step "Rewind the sandbox" has not been confirmed since it was changed: open it ' +
        "and type the org's alias, or, for an org that has none, its name or Organization Id. No record was written.",
    );
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connected);
  });

  it('refuses a production org with the checkpoint guard’s words, whatever the confirmation, recording the refusal, writing nothing', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    h.org.edit('Organization', ORG_ID, {
      IsSandbox: false,
      OrganizationType: 'Enterprise Edition',
    });
    const before = writesOf(h.org);

    const refused = await stepRefusal(h.handler.rewindForPipeline(rewindStep(checkpointId)));

    expect(refused.code).toBe('PRODUCTION');
    expect(writesOf(h.org)).toEqual(before);
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_rewind',
      outcome: 'stopped',
      details: { code: 'PRODUCTION', trigger: 'schedule' },
    });
  });
});

// ─── A checkpoint before a run (Checkpoint first) ────────────────────────────

/** The operation of the Forge run a checkpoint is taken before. */
const OWN_RUN = 'wv-forge-execute-1';

/** A flow of the target that still runs as the run inserts Accounts, opening a Case for each. */
const OPENS_A_CASE = {
  objectApiName: 'Account',
  kind: 'flow' as const,
  name: 'Open a case',
  write: 'insert' as const,
  flow: {
    apiName: 'Open_A_Case',
    label: 'Open a case',
    timing: 'afterSave' as const,
    startsOn: 'create' as const,
    condition: 'read' as const,
    permissions: [],
    creates: ['Case'],
  },
};

/** What a Forge run writing Accounts asks of the checkpoint before it. */
function beforeRun(extra: Partial<BeforeRunAsk> = {}): BeforeRunAsk {
  return {
    orgId: REGISTERED,
    module: 'forge',
    operationId: OWN_RUN,
    written: ['Account'],
    running: { firing: [OPENS_A_CASE] },
    request: {},
    ...extra,
  };
}

/** The take's answer, kept: its checkpoint as the run's result names it. */
function takenFirst(outcome: BeforeRunTake): RunCheckpointTaken {
  if (!outcome.taken) {
    throw new Error(
      'refusal' in outcome ? `refused: ${outcome.refusal.message}` : 'stopped while it read',
    );
  }
  return outcome.checkpoint;
}

/** Days between now and an instant, rounded to the hour's tenth: a take's expiry from this machine's clock. */
function daysFromNow(at: string | null): number | null {
  return at === null ? null : Math.round(((Date.parse(at) - Date.now()) / 86_400_000) * 10) / 10;
}

describe('CheckpointHandler — a checkpoint before a run', () => {
  it('says at the run’s gate what it would hold and cost — the objects the run writes, then what a flow that still runs creates, with why — reading no record and keeping nothing', async () => {
    const h = harness();
    const asked: string[] = [];
    h.onQuery((soql) => asked.push(soql));

    const estimate = await h.handler.scopeBeforeRun(beforeRun(), { operationId: OWN_RUN });

    expect(estimate).toMatchObject({
      state: 'planned',
      objects: ['Account', 'Case'],
      added: [
        {
          objectApiName: 'Case',
          reason: "The target's flow 'Open a case' creates Case records as Account records go in.",
        },
      ],
      notHeld: [],
      keepDays: 7,
      estimate: { records: 3, apiRequestsLeft: 4_999_000 },
    });
    expect(estimate.estimate.apiRequests).toBeGreaterThan(0);
    expect(estimate.refusal).toBeUndefined();
    expect(asked.filter((soql) => /SELECT Id, SystemModstamp/.test(soql))).toEqual([]);
    expect(await h.store.list()).toEqual([]);
  });

  it("names it in the editor's language, its moment as every checkpoint writes one", async () => {
    const h = harness({ beforeRunName: "Avant l'exécution Forge {date}" });

    const checkpoint = takenFirst(
      await h.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN }),
    );

    expect(checkpoint.name).toBe("Avant l'exécution Forge 2026-10-22 14:05 UTC");
  });

  it('takes it once asked, named after the run, the run written into its file, kept seven days unless the request or the setting says otherwise, and records the take with the run', async () => {
    const h = harness();
    const changed = vi.fn();
    h.handler.onCheckpointsChanged(changed);

    const checkpoint = takenFirst(
      await h.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN }),
    );

    expect(checkpoint).toMatchObject({
      state: 'taken',
      name: 'Before Forge run 2026-10-22 14:05 UTC',
      objects: ['Account', 'Case'],
      records: 3,
      notHeld: [],
    });
    expect(checkpoint.added.map(({ objectApiName }) => objectApiName)).toEqual(['Case']);
    expect(daysFromNow(checkpoint.expiresAt)).toBe(7);
    expect(checkpoint.requests).toBeGreaterThan(0);
    const read = await h.store.read(checkpoint.checkpointId);
    expect(read?.checkpoint).toMatchObject({
      status: 'ready',
      beforeRun: { module: 'forge', operationId: OWN_RUN, tool: 'panel' },
      scope: { mode: 'picked' },
    });
    expect(changed).toHaveBeenCalled();
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_take',
      module: 'checkpoint',
      outcome: 'success',
      beforeRun: { module: 'forge', operationId: OWN_RUN },
      details: { checkpointId: checkpoint.checkpointId, records: 3, objects: 2 },
    });
    // Listed in Live Operations under an operation of its own, complete.
    const operationId = h.trail()[0].operationId ?? '';
    expect(operationId).toMatch(/^checkpoint:before-run:/);
    expect(h.tracker.get(operationId)).toMatchObject({ module: 'checkpoint', status: 'completed' });

    const set = harness({ settings: { 'checkpoint.beforeRunKeepDays': 30 } });
    const bySetting = takenFirst(
      await set.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN }),
    );
    expect(daysFromNow(bySetting.expiresAt)).toBe(30);
    clock += 60_000;
    const asked = takenFirst(
      await set.handler.takeBeforeRun(beforeRun({ request: { keepDays: 2 } }), {
        operationId: OWN_RUN,
      }),
    );
    expect(daysFromNow(asked.expiresAt)).toBe(2);
    clock += 60_000;
    const kept = takenFirst(
      await set.handler.takeBeforeRun(beforeRun({ request: { keepDays: 0 } }), {
        operationId: OWN_RUN,
      }),
    );
    expect(kept.expiresAt).toBeNull();
  });

  it('leaves out an object the run’s request leaves out by name, naming it so', async () => {
    const h = harness();

    const checkpoint = takenFirst(
      await h.handler.takeBeforeRun(beforeRun({ request: { excluded: ['Case'] } }), {
        operationId: OWN_RUN,
      }),
    );

    expect(checkpoint.objects).toEqual(['Account']);
    expect(checkpoint.added).toEqual([]);
    expect(checkpoint.notHeld).toEqual([
      {
        objectApiName: 'Case',
        code: 'excludedByUser',
        reason: 'Left out as asked. A rewind leaves its records as they are.',
      },
    ]);
  });

  it('is not refused by the run’s own mark alone: its operation, and its run file this process writes', async () => {
    // The window's Forge handler writes for its own run, and names it.
    const writing = new Set([OWN_RUN]);
    const h = harness({
      writers: {
        writingTo: (orgId, except) =>
          orgId === REGISTERED && [...writing].some((operation) => operation !== except),
        isRunning: (runId) => runId === 'sync-run-1',
      },
    });
    const self = (h.handler as unknown as { self: { pid: number; startedAt: string } }).self;
    h.handler.setRunFiles('sync', {
      list: () =>
        Promise.resolve([
          syncRun({ writer: { pid: self.pid, hostStartedAt: self.startedAt } } as never),
        ]),
    });

    takenFirst(
      await h.handler.takeBeforeRun(beforeRun({ module: 'sync' }), {
        operationId: OWN_RUN,
        runId: 'sync-run-1',
      }),
    );
  });

  it('is refused by any other run writing to the org — another run of the window, another run file, its own run file another process writes — and by another take, keeping nothing', async () => {
    const refusedBy = async (
      options: Parameters<typeof harness>[0],
      runs: SyncRunKept[] = [],
      own: { operationId?: string; runId?: string } = { operationId: OWN_RUN },
    ): Promise<string> => {
      const h = harness(options);
      h.handler.setRunFiles('sync', { list: () => Promise.resolve(runs) });
      const outcome = await h.handler.takeBeforeRun(beforeRun(), own);
      expect(await h.store.list()).toEqual([]);
      expect(h.trail()[0]).toMatchObject({ action: 'checkpoint_take', outcome: 'stopped' });
      if (outcome.taken || !('refusal' in outcome)) throw new Error('not refused');
      return `${outcome.refusal.code}: ${outcome.refusal.message}`;
    };
    const otherRun = 'wv-forge-execute-2';

    expect(
      await refusedBy({
        writers: { writingTo: (orgId, except) => orgId === REGISTERED && except !== otherRun },
      }),
    ).toBe(
      'RUN_WRITING: A SandForge run is writing to DEV-SB: start this run once it has ended. ' +
        'No record was read.',
    );
    // A run file of another id this window writes.
    expect(
      await refusedBy(
        { writers: { isRunning: (runId) => runId === 'sync-run-2' } },
        [syncRun({ runId: 'sync-run-2' })],
        { operationId: OWN_RUN, runId: 'sync-run-1' },
      ),
    ).toMatch(/^RUN_WRITING: /);
    // Its own id, in a file another process alive writes.
    expect(
      await refusedBy(
        { self: { pid: process.pid + 1, startedAt: new Date().toISOString() } },
        [
          syncRun({
            writer: { pid: process.pid, hostStartedAt: new Date().toISOString() },
            lastWriteAt: new Date().toISOString(),
          } as never),
        ],
        { operationId: OWN_RUN, runId: 'sync-run-1' },
      ),
    ).toMatch(/^RUN_WRITING: /);

    // A take of the org another process holds the lock of.
    const h = harness();
    const held = h.store.lock(ORG_ID, 'take');
    if (!('lock' in held)) throw new Error('lock not taken');
    try {
      const outcome = await h.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN });
      expect(outcome).toMatchObject({ taken: false, refusal: { code: 'RUN_WRITING' } });
      expect(outcome.taken === false && 'refusal' in outcome && outcome.refusal.message).toContain(
        'A checkpoint of DEV-SB is being taken',
      );
    } finally {
      held.lock.release();
    }
  });

  it('holds what a user without View All Data and Modify All Data is proven to hold, names the rest, and refuses one that would hold none of the objects the run writes, writing nothing', async () => {
    const h = harness();
    clock = LONG_AGO;
    h.org.edit('UserPermissionAccess', '0Up000000000001AAA', { PermissionsModifyAllData: false });
    h.org.add('PermissionSetAssignment', {
      Id: '0Pa000000000001AAA',
      AssigneeId: MEMORY_ORG_USER,
      PermissionSetId: '0PS000000000001AAA',
      PermissionSetGroupId: null,
    });
    h.org.add('ObjectPermissions', {
      Id: '110000000000001AAA',
      ParentId: '0PS000000000001AAA',
      SobjectType: 'Account',
      PermissionsViewAllRecords: true,
      PermissionsModifyAllRecords: true,
    });
    // View All on the cases, not Modify All: they are seen, not put back whole.
    h.org.add('ObjectPermissions', {
      Id: '110000000000002AAA',
      ParentId: '0PS000000000001AAA',
      SobjectType: 'Case',
      PermissionsViewAllRecords: true,
      PermissionsModifyAllRecords: false,
    });
    clock = T0;
    const noCase =
      'Without View All Data and Modify All Data, an object is held only with View All and ' +
      'Modify All on it, and the user SandForge connects as has View All on this one, not ' +
      'Modify All: a rewind could not put back what others changed. A rewind leaves its ' +
      'records as they are.';

    const estimate = await h.handler.scopeBeforeRun(beforeRun(), { operationId: OWN_RUN });
    expect(estimate).toMatchObject({
      objects: ['Account'],
      added: [],
      notHeld: [{ objectApiName: 'Case', reason: noCase }],
    });
    expect(estimate.refusal).toBeUndefined();
    const checkpoint = takenFirst(
      await h.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN }),
    );
    expect(checkpoint.objects).toEqual(['Account']);
    expect(checkpoint.notHeld).toEqual([
      { objectApiName: 'Case', code: 'noModifyAll', reason: noCase },
    ]);

    // A run that writes only what the user cannot be proven to hold.
    const cases = beforeRun({ written: ['Case'], running: { firing: [] } });
    const refused = await h.handler.scopeBeforeRun(cases, { operationId: OWN_RUN });
    expect(refused.refusal).toEqual({
      code: 'NOTHING_HELD',
      message:
        'The checkpoint before the run would hold none of the objects the run writes, so a ' +
        'rewind to it could undo nothing of the run. Case: ' +
        `${noCase.replace(' A rewind leaves its records as they are.', '')} ` +
        'No record was read.',
    });
    expect(writesOf(h.org)).toMatchObject({ updates: 0, deletes: 0 });
    expect(h.org.creates).toEqual([]);
  });

  it('is refused when the store’s disk has less free than its bytes and a tenth more, at the gate and again before the take reads anything', async () => {
    const h = harness();
    const estimate = await h.handler.scopeBeforeRun(beforeRun(), { operationId: OWN_RUN });
    h.handler.setFreeBytes(async () => Math.ceil(estimate.estimate.bytes * 1.1) - 1);

    const atGate = await h.handler.scopeBeforeRun(beforeRun(), { operationId: OWN_RUN });
    expect(atGate.refusal?.code).toBe('DISK');

    const sent = h.org.requests + h.org.soapCalls;
    const outcome = await h.handler.takeBeforeRun(
      beforeRun(),
      { operationId: OWN_RUN },
      { planned: estimate },
    );
    expect(outcome).toMatchObject({ taken: false, refusal: { code: 'DISK' } });
    expect(h.org.requests + h.org.soapCalls).toBe(sent);
    expect(await h.store.list()).toEqual([]);
    expect(h.trail()[0]).toMatchObject({
      action: 'checkpoint_take',
      outcome: 'stopped',
      details: { code: 'DISK' },
    });

    // With room for it, the same take goes through.
    h.handler.setFreeBytes(async () => Math.ceil(estimate.estimate.bytes * 1.1));
    takenFirst(
      await h.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN }, { planned: estimate }),
    );
  });

  it('is stopped by the run’s Stop, before the take and between two reads, keeping nothing and answering that it was stopped', async () => {
    const h = harness();
    const before = new AbortController();
    before.abort();

    expect(
      await h.handler.takeBeforeRun(
        beforeRun(),
        { operationId: OWN_RUN },
        { signal: before.signal },
      ),
    ).toEqual({ taken: false, stopped: true });
    expect(h.org.requests + h.org.soapCalls).toBe(0);

    const during = new AbortController();
    const progress: number[] = [];
    h.onQuery((soql) => {
      if (/^SELECT Id, SystemModstamp, CreatedDate/.test(soql)) during.abort();
    });
    expect(
      await h.handler.takeBeforeRun(
        beforeRun(),
        { operationId: OWN_RUN },
        { signal: during.signal, onProgress: (p) => progress.push(p.percentage) },
      ),
    ).toEqual({ taken: false, stopped: true });
    expect(progress.length).toBeGreaterThan(0);
    expect(await h.store.list()).toEqual([]);
    expect(h.trail()[0]).toMatchObject({ action: 'checkpoint_take', outcome: 'cancelled' });
  });

  it('refuses a production org with the checkpoint guard’s words, the registry’s or the org’s, before any record is read', async () => {
    const byRegistry = harness({
      org: new HandlerTestOrg({ sandbox: false, edition: 'Enterprise Edition' }),
      registered: registered({ orgType: 'Production' }),
    });
    const asked: string[] = [];
    byRegistry.onQuery((soql) => asked.push(soql));
    expect(
      (await byRegistry.handler.scopeBeforeRun(beforeRun(), { operationId: OWN_RUN })).refusal
        ?.code,
    ).toBe('PRODUCTION');

    const byOrg = harness({
      org: new HandlerTestOrg({ sandbox: false, edition: 'Enterprise Edition' }),
    });
    byOrg.onQuery((soql) => asked.push(soql));
    const outcome = await byOrg.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN });
    expect(outcome).toMatchObject({ taken: false, refusal: { code: 'PRODUCTION' } });
    expect(asked.filter((soql) => /SELECT Id, SystemModstamp/.test(soql))).toEqual([]);
    expect(await byOrg.store.list()).toEqual([]);
  });

  it('keeps the checkpoint of a run that wrote a record, and deletes that of a run that wrote none', async () => {
    const h = harness();
    const changed = vi.fn();
    const first = takenFirst(await h.handler.takeBeforeRun(beforeRun(), { operationId: OWN_RUN }));
    clock += 60_000;
    const second = takenFirst(
      await h.handler.takeBeforeRun(beforeRun({ operationId: 'wv-forge-execute-2' }), {
        operationId: 'wv-forge-execute-2',
      }),
    );
    h.handler.onCheckpointsChanged(changed);

    expect(await h.handler.settleBeforeRun(first, true)).toBe(first);
    expect(await h.handler.settleBeforeRun(second, false)).toEqual({
      state: 'deleted',
      deleted: 'nothingWritten',
    });

    expect((await h.store.list()).map((entry) => entry.checkpointId)).toEqual([first.checkpointId]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(h.logs).toContain(
      "[INFO] Deleted checkpoint 'Before Forge run 2026-10-22 14:06 UTC', taken before a run " +
        'that wrote nothing',
    );
  });

  it('takes it after the run’s question and before its lease and first write, writing nothing and assigning nothing itself; refused, the run writes and assigns nothing', async () => {
    /** A run as its host keeps the write path's order, the lease a permission set assignment. */
    const run = async (
      h: Harness,
      own: { operationId: string },
    ): Promise<{ steps: WritePathStep[]; answeredAt: number; outcome: BeforeRunTake }> => {
      const steps: WritePathStep[] = ['reads', 'leasePlan', 'stillRunning'];
      const planned = await h.handler.scopeBeforeRun(beforeRun(), own);
      steps.push('question');
      // The person answers a minute later.
      clock += 60_000;
      const answeredAt = clock;
      const outcome = await h.handler.takeBeforeRun(beforeRun(), own, { planned });
      if (!outcome.taken) return { steps: [...steps, 'result'], answeredAt, outcome };
      steps.push('checkpointTake');
      expect(h.org.creates).toEqual([]);
      expect(writesOf(h.org)).toMatchObject({ updates: 0, deletes: 0 });
      await h.org.create('PermissionSetAssignment', [
        { AssigneeId: MEMORY_ORG_USER, PermissionSetId: '0PS000000000009AAA' },
      ]);
      steps.push('leaseAcquire', 'afterLeaseCheck');
      await h.org.create('Account', [{ Name: 'Written by the run' }]);
      steps.push('write', 'leaseRelease', 'result');
      return { steps, answeredAt, outcome };
    };

    const h = harness();
    const ran = await run(h, { operationId: OWN_RUN });
    expect(writePathOrderDefects(ran.steps)).toEqual([]);
    const checkpoint = takenFirst(ran.outcome);
    const read = await h.store.read(checkpoint.checkpointId);
    // T0 is read by the take, once the question is answered.
    expect(Date.parse(read?.checkpoint?.readFrom ?? '')).toBeGreaterThanOrEqual(ran.answeredAt);

    // Another run of the window writes to the org: nothing is assigned, nothing written.
    const refused = harness({ writers: { writingTo: (orgId) => orgId === REGISTERED } });
    const stopped = await run(refused, { operationId: OWN_RUN });
    expect(stopped.outcome).toMatchObject({ taken: false, refusal: { code: 'RUN_WRITING' } });
    expect(refused.org.creates).toEqual([]);
    expect(writePathOrderDefects(stopped.steps)).toEqual([]);
  });
});

describe('CheckpointHandler — the dry run of a pipeline’s Checkpoint and Rewind steps', () => {
  const takeStep = {
    config: pipelineCheckpointStepConfigSchema.parse({ orgId: REGISTERED, mode: 'everything' }),
    origin: ORIGIN,
  };

  it('scopes the take as the page’s Checkpoint does, its estimate the same, reading no record and keeping nothing', async () => {
    const h = harness();
    const asked: string[] = [];
    h.onQuery((soql) => asked.push(soql));

    const scoped = await h.handler.estimateTakeForPipeline(takeStep);

    expect(scoped).toMatchObject({ objects: 2, records: 3, leftOut: expect.any(Number) });
    expect(asked.filter((soql) => /SELECT Id, SystemModstamp/.test(soql))).toEqual([]);
    expect(await h.store.list()).toEqual([]);
    expect(h.trail()).toEqual([]);
    // Its requests phase by phase — the reads of what a replay in another org
    // keeps among them — are those the take then held itself to.
    await taken(h);
    const take = answerOf(h, 'wv-take-1').payload as {
      estimate: { requestsByPhase?: Record<string, number> };
    };
    expect(take.estimate.requestsByPhase?.['snapshot']).toBeGreaterThan(0);
    expect(scoped.estimate.requestsByPhase).toEqual(take.estimate.requestsByPhase);
  });

  it('is refused with the take’s refusal, its code and its words: the day’s requests, a production org', async () => {
    const h = harness();
    h.org.limits = { Max: 5_000_000, Remaining: 3 };
    const dryBudget = await stepRefusal(h.handler.estimateTakeForPipeline(takeStep));
    const runBudget = await stepRefusal(h.handler.takeForPipeline(takeStep));
    expect(dryBudget.code).toBe('API_BUDGET');
    expect(dryBudget.code).toBe(runBudget.code);
    h.org.limits = { Max: 5_000_000, Remaining: 4_999_000 };

    h.org.edit('Organization', ORG_ID, {
      IsSandbox: false,
      OrganizationType: 'Enterprise Edition',
    });
    const production = await stepRefusal(h.handler.estimateTakeForPipeline(takeStep));
    expect(production.code).toBe('PRODUCTION');
    expect(await h.store.list()).toEqual([]);
  });

  it('says what the step’s rewind would do from a preview of its own, and writes nothing to the org or the audit trail', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const before = writesOf(h.org);
    const trailBefore = h.trail().length;

    const previewed = await h.handler.previewRewindForPipeline(rewindStep(checkpointId));

    expect(previewed).toMatchObject({
      checkpointId,
      toDelete: 1,
      toGiveBack: 1,
      toBringBack: 1,
      toRecreate: 0,
      estimate: { records: 3 },
    });
    expect(writesOf(h.org)).toEqual(before);
    expect(h.trail()).toHaveLength(trailBefore);
  });

  it('is refused as the step’s rewind is, in the same words, past its limit, recording nothing', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    changedSince(h);
    const trailBefore = h.trail().length;

    const dry = await stepRefusal(
      h.handler.previewRewindForPipeline(rewindStep(checkpointId, { maxRecords: 2 })),
    );
    expect(h.trail()).toHaveLength(trailBefore);
    const run = await stepRefusal(
      h.handler.rewindForPipeline(rewindStep(checkpointId, { maxRecords: 2 })),
    );

    expect(dry.code).toBe('TOO_MANY_TO_REWIND');
    expect({ code: dry.code, message: dry.message }).toEqual({
      code: run.code,
      message: run.message,
    });
  });

  it('is refused before reading the org when the confirmation is not the one given for the step', async () => {
    const h = harness();
    noAutomation(h);
    const checkpointId = await taken(h);
    const step = rewindStep(checkpointId);
    const asked: string[] = [];
    h.onQuery((soql) => asked.push(soql));

    const refused = await stepRefusal(
      h.handler.previewRewindForPipeline({ ...step, grant: { ...step.grant, digest: 'other' } }),
    );

    expect(refused.code).toBe('NOT_CONFIRMED');
    expect(asked).toEqual([]);
  });
});
