/**
 * A seed whose org refuses every call once its first object is in: it ends on
 * its result, object by object, with the run its removal is offered from. And
 * one an error ends after it wrote: its error names that run, where the page
 * was left with the error alone and the records in the org.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage, SeedTemplate } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import { SeedRemovalHandler } from './SeedRemovalHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import {
  SeedOrchestrator,
  type SeedOrchestratorDependencies,
} from '../../modules/seed/SeedOrchestrator.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { nodeSeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';

const OPERATION_ID = 'req-seed-1';
const ENDED = 'INVALID_SESSION_ID: Session expired or invalid';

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

describe('SeedOpsHandler — a seed whose session ends once it has written', () => {
  let storage: string;
  /** Whether the session ended: the org refuses every call from then on. */
  let over: boolean;
  /** Whether the run throws once its objects are done, in place of ending on its result. */
  let throws: boolean;
  let deps: HandlerDeps;

  const answered = <T>(type: string): Promise<T> =>
    vi.waitFor(() => {
      const found = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => message as BaseMessage & { payload: T })
        .find((message) => message.type === type);
      if (!found) throw new Error(`no ${type}`);
      return found.payload;
    });

  beforeEach(() => {
    vi.clearAllMocks();
    over = false;
    throws = false;
    storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-ended-'));
    let made = 0;
    /** What the org answers, until its session ends: the accounts are in by then. */
    const live = async <T>(answer: T): Promise<T> => {
      if (over) throw Object.assign(new Error(ENDED), { errorCode: 'INVALID_SESSION_ID' });
      return answer;
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: async (name: keyof typeof DESCRIBES) => DESCRIBES[name],
      describeGlobal: async () => ({
        sobjects: Object.keys(DESCRIBES).map((name) => ({ name, createable: true })),
      }),
      query: () => live({ done: true, totalSize: 0, records: [] }),
      identity: async () => ({ user_id: '005000000000001AAA' }),
      sobject: (name: keyof typeof DESCRIBES) => ({
        describe: async () => DESCRIBES[name],
        create: async (records: unknown[]) => {
          const answers = await live(
            records.map(() => ({
              success: true,
              id: `001${String(++made).padStart(12, '0')}AAA`,
            })),
          );
          over = true;
          return answers;
        },
      }),
    } as never);
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let id = 0;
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
        seedOrchestrator: (seedDeps: SeedOrchestratorDependencies) => {
          const orchestrator = new SeedOrchestrator(seedDeps);
          return {
            execute: async (...args: Parameters<SeedOrchestrator['execute']>) => {
              const result = await orchestrator.execute(...args);
              if (throws) throw new Error(ENDED);
              return result;
            },
          };
        },
      },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
  });

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  });

  const seeded = async (): Promise<void> => {
    const handler = new SeedOpsHandler(deps);
    handler.setRunCreations(nodeSeedRunCreations(storage));
    await handler.handle(
      inboundRequest({
        id: OPERATION_ID,
        type: 'seed:execute',
        timestamp: Date.now(),
        payload: { orgId: 'org-1', template: TEMPLATE, dryRun: false, locale: 'en_US' },
      }),
    );
  };

  /** What the removal card reads of the run. */
  const removalOf = async (runId: string): Promise<unknown> => {
    const removal = new SeedRemovalHandler(deps);
    removal.setRunCreations(nodeSeedRunCreations(storage));
    await removal.handle(
      inboundRequest({
        id: 'req-info',
        type: 'seed:removal:info',
        timestamp: Date.now(),
        payload: { runId },
      }),
    );
    return (await answered<{ info: unknown }>('seed:removal:info:response')).info;
  };

  it('ends on what each object took, with the run that is deleted', async () => {
    await seeded();

    const result = await answered<{ operationId: string }>('seed:execute:response');
    expect(result).toMatchObject({
      status: 'partial',
      totalRecordsCreated: 2,
      objectResults: [
        { objectApiName: 'Account', recordsCreated: 2, recordsFailed: 0 },
        {
          objectApiName: 'Contact',
          recordsCreated: 0,
          recordsFailed: 2,
          errors: expect.arrayContaining([expect.stringContaining('INVALID_SESSION_ID')]),
        },
      ],
    });
    expect(await removalOf(result.operationId)).toMatchObject({
      left: [{ objectApiName: 'Account', count: 2 }],
    });
  });

  it('names the run on its error when one ends it, and what it created can be deleted', async () => {
    throws = true;
    await seeded();

    const error = await answered<{ message: string; runId?: string }>('seed:error');
    expect(error).toMatchObject({ message: ENDED, runId: expect.any(String) });
    expect(await removalOf(error.runId ?? '')).toMatchObject({
      left: [{ objectApiName: 'Account', count: 2 }],
    });
  });

  it('names no run on the error of one that created nothing', async () => {
    over = true;
    throws = true;
    await seeded();

    expect(await answered('seed:error')).not.toHaveProperty('runId');
  });
});
