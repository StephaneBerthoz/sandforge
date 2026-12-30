/**
 * A seed whose own file refused the line of a call (`RUN_FILE_UNWRITTEN`)
 * stopped with nobody having cancelled it: the page is told so, with what the
 * disk said. It was told of a cancelled seed, the reason among the refusals
 * of one object.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, SeedExecutionResult, SeedTemplate } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { withTheWayOut } from './stoppedRunEnd.js';
import {
  SeedOrchestrator,
  type SeedOrchestratorDependencies,
} from '../../modules/seed/SeedOrchestrator.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { SEED_RUNS_DIR, SeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
import { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';

const DISK_FULL = 'ENOSPC: no space left on device, write';
const OPERATION_ID = 'req-seed-1';

const described = (name: string, required: string) => ({
  name,
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: required, type: 'string', createable: true, nillable: false, length: 80 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
});
const DESCRIBES = {
  Account: described('Account', 'Name'),
  Contact: described('Contact', 'LastName'),
};

/** Two accounts, then two contacts. */
const TEMPLATE: SeedTemplate = {
  id: 'tpl-1',
  name: 'accounts and contacts',
  description: 'test',
  version: 1,
  strategy: 'faker',
  objects: (['Account', 'Contact'] as const).map((objectApiName, insertOrder) => ({
    objectApiName,
    recordCount: 2,
    batchSize: 200,
    insertOrder,
    excludedFields: [],
    fieldRules: [
      {
        fieldApiName: DESCRIBES[objectApiName].fields[1]?.name ?? '',
        ruleType: 'static',
        config: { staticValue: 'Doe' },
      },
    ],
  })),
  tags: [],
  createdAt: '2026-12-27T00:00:00Z',
  updatedAt: '2026-12-27T00:00:00Z',
};

/** A run store on a disk that takes the lines holding none of `refused`. */
function runsOnADiskRefusing(refused: string): SeedRunCreations {
  return new SeedRunCreations(
    new SyncRunCreations({
      storagePath: '/storage',
      runsDir: SEED_RUNS_DIR,
      readFile: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      writeFile: async () => undefined,
      appendFile: async (_path: string, line: string) => {
        if (line.includes(refused)) throw new Error(DISK_FULL);
      },
      rename: async () => undefined,
      mkdir: async () => undefined,
      rm: async () => undefined,
      listFiles: async () => [],
    }),
  );
}

/** Runs the seed through the handler on that disk; `onCreate` is told of each create call. */
async function seeded(
  refused: string,
  onCreate?: (registry: BackgroundOperationRegistry) => void,
  orgs: Partial<Pick<HandlerDeps, 'orgManager' | 'sandboxRefreshes'>> = {},
) {
  const registry = new BackgroundOperationRegistry();
  const created: string[] = [];
  const page = (records: unknown[]) => ({ done: true, totalSize: records.length, records });
  let made = 0;
  vi.mocked(getJsforceConnection).mockResolvedValue({
    describe: async (name: keyof typeof DESCRIBES) => DESCRIBES[name],
    describeGlobal: async () => ({
      sobjects: Object.keys(DESCRIBES).map((name) => ({ name, createable: true })),
    }),
    query: async () => page([]),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    sobject: (name: keyof typeof DESCRIBES) => ({
      describe: async () => DESCRIBES[name],
      create: async (records: unknown[]) => {
        created.push(name);
        onCreate?.(registry);
        return records.map(() => ({
          success: true,
          id: `001${String(made++).padStart(12, '0')}AAA`,
        }));
      },
    }),
  } as never);
  const store = new ConfigStore(new InMemoryConfigStoreBackend());
  store.initialize();
  let idCounter = 0;
  const postToWebview = vi.fn<(message: BaseMessage) => void>();
  const deps = {
    log: vi.fn(),
    broker: { postToWebview },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: store,
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    robustness: {
      ...DEFAULT_ROBUSTNESS_CONFIG,
      retry: { ...DEFAULT_ROBUSTNESS_CONFIG.retry, maxRetries: 0 },
    },
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    },
    services: {
      getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
      isAIEnabled: () => false,
      seedOrchestrator: (seedDeps: SeedOrchestratorDependencies) => new SeedOrchestrator(seedDeps),
    },
    nextId: () => String(++idCounter),
    ...orgs,
  } as unknown as HandlerDeps;
  const handler = new SeedOpsHandler(deps);
  handler.setRegistry(registry);
  const tracker = new LiveOperationTracker();
  handler.setLiveOperationTracker(tracker);
  const runs = runsOnADiskRefusing(refused);
  const recorder = vi.spyOn(runs, 'recorder');
  handler.setRunCreations(runs);
  await handler.handle(
    inboundRequest({
      id: OPERATION_ID,
      type: 'seed:execute',
      timestamp: Date.now(),
      payload: { orgId: 'org-1', template: TEMPLATE, dryRun: false, locale: 'en_US' },
    }),
  );
  const answer = await vi.waitFor(() => {
    const found = postToWebview.mock.calls
      .map(([message]) => message as BaseMessage & { payload: SeedExecutionResult })
      .find((message) => message.type === 'seed:execute:response');
    if (!found) throw new Error('the seed never answered');
    return found.payload;
  });
  const listed = await vi.waitFor(() => {
    const status = registry.get(OPERATION_ID)?.status;
    if (status === 'running') throw new Error('the seed never ended');
    return status;
  });
  const live = tracker.get(OPERATION_ID);
  tracker.dispose();
  const ends = postToWebview.mock.calls
    .map(([message]) => message as BaseMessage & { payload: { result?: unknown } })
    .filter((message) => message.type === 'operation:completed')
    .map((message) => message.payload.result);
  return {
    answer,
    created,
    audited: new AuditTrailStore(store).list().entries,
    listed,
    live,
    ends,
    started: recorder.mock.calls.map(([start]) => start),
  };
}

describe('SeedOpsHandler — a seed its own file stopped', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('answers why it stopped, with what the disk said, and sends nothing after the call refused its line', async () => {
    const { answer, created, audited } = await seeded('"Contact"');

    expect(created).toEqual(['Account']);
    expect(answer).toMatchObject({ status: 'partial', totalRecordsCreated: 2 });
    expect(answer.stoppedByFile).toBe(
      `The run's file could not take the line of a call of Contact (${DISK_FULL}): the call was ` +
        'not sent, nor any after it, and the run stopped there.',
    );
    expect(audited).toEqual([
      expect.objectContaining({
        outcome: 'partial',
        details: expect.objectContaining({ code: 'RUN_FILE_UNWRITTEN' }),
      }),
    ]);
  });

  it('is listed partial once it wrote, failed when it wrote nothing, and never cancelled', async () => {
    const partly = await seeded('"Contact"');
    expect(partly.ends).toEqual([{ status: 'partial', totalRecords: 2 }]);
    expect(partly.live?.status).toBe('partial');
    expect(partly.listed).toBe('completed');

    const nothing = await seeded('"Account"');
    expect(nothing.created).toEqual([]);
    expect(nothing.ends).toEqual([{ status: 'failure', totalRecords: 0 }]);
    expect(nothing.answer.status).toBe('failure');
    expect(nothing.live).toMatchObject({
      status: 'failed',
      error: withTheWayOut(nothing.answer.stoppedByFile ?? ''),
    });
    expect(nothing.live?.error).toContain(DISK_FULL);
    expect(nothing.listed).toBe('failed');
  });

  it('names no file for a seed the person stopped, listed cancelled', async () => {
    const { answer, listed, live } = await seeded('"Contact"', (registry) =>
      registry.abort(OPERATION_ID),
    );

    expect(answer).toMatchObject({ cancelled: true, totalRecordsCreated: 2 });
    expect(answer).not.toHaveProperty('stoppedByFile');
    expect(listed).toBe('aborted');
    expect(live?.status).toBe('cancelled');
  });

  it('names its org by the Id it answers with, beside the one it was registered with', async () => {
    const orgManager = {
      getOrg: () => ({ orgType: 'Sandbox', orgId: '00D000000000001AAA' }),
    } as unknown as HandlerDeps['orgManager'];
    const refreshed = {
      organizationIdOf: () => '00D000000000002AAA',
      refreshesOf: () => [],
    } as unknown as HandlerDeps['sandboxRefreshes'];

    const since = await seeded('"None"', undefined, { orgManager, sandboxRefreshes: refreshed });
    expect(since.started).toEqual([
      expect.objectContaining({
        targetOrgId: 'org-1',
        targetOrganizationId: '00D000000000002AAA',
      }),
    ]);

    // One never seen refreshed answers with the Id it was registered with.
    const never = await seeded('"None"', undefined, { orgManager });
    expect(never.started).toEqual([
      expect.objectContaining({ targetOrganizationId: '00D000000000001AAA' }),
    ]);
  });
});
