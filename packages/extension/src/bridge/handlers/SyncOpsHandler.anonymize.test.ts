/**
 * A Sync run from the panel, a schedule or a pipeline, in the mode the
 * editor's `sandforge.anonymization.mode` says: through the real
 * orchestrator and writer, over a source of three contacts and a sandbox
 * target. What the target is sent, and the salt kept for the next run.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AnonymizationModeSetting,
  BaseMessage,
  SyncConfig,
  SyncExecutionResult,
} from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { FROZEN_SALT_SECRET_KEY, fingerprintOf } from '../../modules/frozendataset/FrozenSalt.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { answeringDeliverability } from '../../test/deliverabilityOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const SALT = 'a-team-salt-of-sixteen-characters';

/** An in-memory config store, enough for the audit trail and the history. */
function memoryConfigStore(): HandlerDeps['configStore'] {
  const data = new Map<string, unknown>();
  return {
    get: (key: string) => data.get(key),
    set: (key: string, value: unknown) => {
      data.set(key, JSON.parse(JSON.stringify(value)));
    },
    delete: (key: string) => data.delete(key),
    has: (key: string) => data.has(key),
    getByCategory: () => ({}),
    getAllKeys: () => [...data.keys()],
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  } as unknown as HandlerDeps['configStore'];
}

/** Two sandboxes, the editor's setting, and the secret storage the salt is kept in. */
function createDeps(setting: AnonymizationModeSetting, secrets: Map<string, string>): HandlerDeps {
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {
      getOrg: vi.fn(() => ({ orgType: 'Sandbox' })),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: memoryConfigStore(),
    secretVault: {
      getSecret: async (key: string) => secrets.get(key),
      storeSecret: async (key: string, value: string) => {
        secrets.set(key, value);
      },
    } as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    services: {
      getSandforgeSetting: (key: string, fallback: unknown) =>
        key === 'anonymization.mode' ? setting : fallback,
      syncOrchestrator: (d: SyncOrchestratorDeps) => new SyncOrchestrator(d),
    } as unknown as HandlerDeps['services'],
    nextId: () => `out-${++id}`,
  };
}

/** A target whose automation runs nothing on the objects written. */
const QUIET_TARGET = {
  read: async () => ({
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  }),
};

const CONTACT_FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false },
  { name: 'LastName', type: 'string', createable: true, updateable: true, length: 80 },
  { name: 'Email', type: 'email', createable: true, updateable: true, length: 80 },
];

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A source of three contacts and a target that creates each record it is sent. */
function mockOrgs() {
  const rows = Array.from({ length: 3 }, (_, n) => ({
    attributes: { type: 'Contact' },
    Id: fakeId('003', n + 1),
    LastName: `Doe ${n}`,
    Email: `doe${n}@acme.com`,
  }));
  const sent: Array<Record<string, unknown>> = [];
  const create = vi.fn(async (batch: Array<Record<string, unknown>>) => {
    sent.push(...batch);
    return batch.map((_, n) => ({ id: fakeId('003', 900 + n), success: true, errors: [] }));
  });
  vi.mocked(getJsforceConnection).mockImplementation(
    async (orgId: string) =>
      ({
        query: vi.fn(async (soql: string) => {
          if (soql.startsWith('SELECT COUNT()')) {
            return { done: true, totalSize: soql.includes('IsPersonAccount') ? 0 : rows.length };
          }
          if (orgId === 'src-org' && /FROM Contact/.test(soql)) {
            return { done: true, totalSize: rows.length, records: rows };
          }
          return { done: true, totalSize: 0, records: [] };
        }),
        queryMore: vi.fn(),
        tooling: {
          query: vi.fn(async () => ({ done: true, totalSize: 0, records: [] })),
          queryMore: vi.fn(),
        },
        describe: vi.fn(async (name: string) => ({
          name,
          fields: name === 'Contact' ? CONTACT_FIELDS : [],
        })),
        sobject: vi.fn(() => ({ create, upsert: vi.fn(), update: vi.fn(), destroy: vi.fn() })),
        request: vi.fn(
          answeringDeliverability('withheld', async () =>
            orgId === 'tgt-org' ? { DataStorageMB: { Max: 500, Remaining: 400 } } : {},
          ).request,
        ),
        limitInfo: undefined,
      }) as never,
  );
  return { sent };
}

function config(): SyncConfig {
  return {
    id: 'cfg-anonymize',
    name: 'contacts',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [
      {
        objectApiName: 'Contact',
        operation: 'insert',
        batchSize: 200,
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        insertOrder: 0,
      },
    ],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

/** Every message the handler posted, of one type. */
function posted(deps: HandlerDeps, type: string): Array<BaseMessage & { payload: unknown }> {
  return vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map(([m]) => m as BaseMessage & { payload: unknown })
    .filter((m) => m.type === type);
}

describe('a Sync run in the mode the editor’s setting says', () => {
  let dir: string;

  /** The handler over the setting and the secret storage. */
  function wire(setting: AnonymizationModeSetting, secrets = new Map<string, string>()) {
    const deps = createDeps(setting, secrets);
    const handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET_TARGET);
    handler.setRunCreations(nodeSyncRunCreations(dir));
    return { deps, handler };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-anonymize-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('anonymizes a run from the page in the mode everything, keyed by the salt kept in the editor', async () => {
    const secrets = new Map([[FROZEN_SALT_SECRET_KEY, SALT]]);
    const { deps, handler } = wire('everything', secrets);
    const { sent } = mockOrgs();

    await handler.handle(
      inboundRequest({
        id: 'run-everything',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: config() },
      } as BaseMessage),
    );
    await vi.waitFor(() => expect(posted(deps, 'sync:execute:response')).toHaveLength(1));
    const result = posted(deps, 'sync:execute:response')[0]?.payload as SyncExecutionResult;

    expect(sent).toHaveLength(3);
    expect(sent.map((row) => row.LastName)).not.toContain('Doe 0');
    expect(sent.every((row) => /@example\.invalid$/.test(String(row.Email)))).toBe(true);
    expect(result.anonymization).toMatchObject({
      fields: { Contact: ['Email', 'LastName'] },
      values: 6,
      saltFingerprint: fingerprintOf(SALT),
      saltSource: 'secretStorage',
    });
  });

  it('makes the salt on the first run that asks for one, and keeps it for the next', async () => {
    const secrets = new Map<string, string>();
    const { handler } = wire('everything', secrets);
    const first = mockOrgs();

    const ran = await handler.executeScheduled(config(), 'schedule');
    const again = mockOrgs();
    await handler.executeScheduled(config(), 'schedule');

    expect(secrets.get(FROZEN_SALT_SECRET_KEY)).toBeDefined();
    expect(ran.anonymization?.saltSource).toBe('secretStorage');
    expect(again.sent).toEqual(first.sent);
  });

  it('copies as read in the mode standard, and in a pipeline, which reads no editor setting', async () => {
    const standard = wire('standard').handler;
    const asRead = mockOrgs();
    const ran = await standard.executeScheduled(config(), 'schedule');

    const pipeline = wire('everything').handler;
    const piped = mockOrgs();
    await pipeline.executeScheduled(config(), 'pipeline');

    expect(asRead.sent.map((row) => row.LastName)).toEqual(['Doe 0', 'Doe 1', 'Doe 2']);
    expect(ran.anonymization).toBeUndefined();
    expect(piped.sent.map((row) => row.LastName)).toEqual(['Doe 0', 'Doe 1', 'Doe 2']);
  });

  it('anonymizes a pipeline’s run whose configuration says so', async () => {
    const { handler } = wire('standard');
    const { sent } = mockOrgs();

    await handler.executeScheduled({ ...config(), anonymize: true }, 'pipeline');

    expect(sent.map((row) => row.LastName)).not.toContain('Doe 0');
  });
});
