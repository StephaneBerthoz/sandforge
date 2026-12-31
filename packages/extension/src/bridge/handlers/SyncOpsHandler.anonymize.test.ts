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
import { noFieldClassified } from '../../test/noFieldClassified.js';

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

/** The countries the contacts live in, and which of them the target's record type takes. */
interface Countries {
  read: string;
  listed: readonly string[];
  taken: readonly string[];
}

/** What a target of such countries says of them: a list it requires, and what its type takes of it. */
const countriesOf = ({ listed, taken }: Countries) => ({
  field: {
    name: 'Home_Country__c',
    type: 'picklist',
    createable: true,
    updateable: true,
    nillable: false,
    restrictedPicklist: true,
    picklistValues: listed.map((value) => ({ value, active: true })),
  },
  recordTypeInfos: [
    { recordTypeId: '012000000000000AAA', name: 'Master', available: true, master: true },
  ],
  taken: {
    picklistFieldValues: {
      Home_Country__c: {
        defaultValue: null,
        controllerValues: {},
        values: taken.map((value) => ({ value, label: value, validFor: [] })),
      },
    },
  },
});

/**
 * A source of three contacts and a target that creates each record it is
 * sent: what it was sent, and every call either org answered, in order.
 */
function mockOrgs(countries?: Countries) {
  const asked: string[] = [];
  const rows = Array.from({ length: 3 }, (_, n) => ({
    attributes: { type: 'Contact' },
    Id: fakeId('003', n + 1),
    LastName: `Doe ${n}`,
    Email: `doe${n}@acme.com`,
    ...(countries ? { Home_Country__c: countries.read } : {}),
  }));
  const said = countries && countriesOf(countries);
  const contact = {
    name: 'Contact',
    fields: said ? [...CONTACT_FIELDS, said.field] : CONTACT_FIELDS,
    ...(said ? { recordTypeInfos: said.recordTypeInfos } : {}),
  };
  const sent: Array<Record<string, unknown>> = [];
  const create = vi.fn(async (batch: Array<Record<string, unknown>>) => {
    asked.push(`create ${JSON.stringify(batch)}`);
    sent.push(...batch);
    return batch.map((_, n) => ({ id: fakeId('003', 900 + n), success: true, errors: [] }));
  });
  vi.mocked(getJsforceConnection).mockImplementation(
    async (orgId: string) =>
      ({
        query: vi.fn(async (soql: string) => {
          asked.push(`${orgId} query ${soql}`);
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
          query: vi.fn(async (soql: string) => {
            asked.push(`${orgId} tooling ${soql}`);
            return noFieldClassified(soql);
          }),
          queryMore: vi.fn(),
        },
        describe: vi.fn(async (name: string) => {
          asked.push(`${orgId} describe ${name}`);
          return name === 'Contact' ? contact : { name, fields: [] };
        }),
        sobject: vi.fn(() => ({ create, upsert: vi.fn(), update: vi.fn(), destroy: vi.fn() })),
        request: vi.fn(
          answeringDeliverability('withheld', async (...call: unknown[]) => {
            asked.push(`${orgId} request ${JSON.stringify(call)}`);
            if (said && String(call[0]).includes('/picklist-values/')) return said.taken;
            return orgId === 'tgt-org' ? { DataStorageMB: { Max: 500, Remaining: 400 } } : {};
          }).request,
        ),
        limitInfo: undefined,
        ...(countries ? { version: '66.0' } : {}),
      }) as never,
  );
  return { sent, asked };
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

  it('anonymizes a pipeline’s run, and its simulation, as a schedule’s: the same pseudonyms, keyed by the same salt', async () => {
    const secrets = new Map([[FROZEN_SALT_SECRET_KEY, SALT]]);
    const { handler } = wire('everything', secrets);
    const scheduled = mockOrgs();
    await handler.executeScheduled(config(), 'schedule');

    const simulating = mockOrgs();
    const simulated = await handler.simulateForPipeline(config());
    const piped = mockOrgs();
    const ran = await handler.executeScheduled(config(), 'pipeline');

    expect(piped.sent).toHaveLength(3);
    expect(piped.sent.map((row) => row.LastName)).not.toContain('Doe 0');
    expect(piped.sent).toEqual(scheduled.sent);
    expect(ran.anonymization).toMatchObject({
      fields: { Contact: ['Email', 'LastName'] },
      saltFingerprint: fingerprintOf(SALT),
    });
    expect(simulating.sent).toEqual([]);
    expect(simulated.anonymization).toMatchObject({ fields: { Contact: ['Email', 'LastName'] } });
  });

  describe('of a picklist the target requires, whose record type does not take the first value of it', () => {
    const listed = ['Italy', 'Spain', 'France'];
    const taken = ['Spain', 'France'];

    it('puts the first value that type takes where it empties the one read, as its simulation counts it written', async () => {
      const secrets = new Map([[FROZEN_SALT_SECRET_KEY, SALT]]);
      const { handler } = wire('everything', secrets);
      const { sent } = mockOrgs({ read: 'France', listed, taken });

      const simulated = await handler.simulateForPipeline(config());
      await handler.executeScheduled(config(), 'schedule');

      expect(simulated.objects[0]).toMatchObject({ insert: 3, refused: 0 });
      expect(sent.map((row) => row.Home_Country__c)).toEqual(['Spain', 'Spain', 'Spain']);
    });

    it('names in its simulation the value its write puts in place of one the list does not hold', async () => {
      const { handler } = wire('standard');
      mockOrgs({ read: 'Atlantis', listed, taken });

      const { objects } = await handler.simulateForPipeline(config());

      expect(objects[0].notes?.join('\n')).toContain('the run writes "Spain" there');
    });
  });

  it('copies as read a schedule’s run in the mode standard', async () => {
    const { handler } = wire('standard');
    const { sent } = mockOrgs();

    const ran = await handler.executeScheduled(config(), 'schedule');

    expect(sent.map((row) => row.LastName)).toEqual(['Doe 0', 'Doe 1', 'Doe 2']);
    expect(ran.anonymization).toBeUndefined();
  });

  it('leaves as it is, in a pipeline as in a schedule, a configuration that says it does not anonymize', async () => {
    const { handler } = wire('everything');
    const { sent } = mockOrgs();

    const ran = await handler.executeScheduled({ ...config(), anonymize: false }, 'pipeline');

    expect(sent.map((row) => row.LastName)).toEqual(['Doe 0', 'Doe 1', 'Doe 2']);
    expect(ran.anonymization).toBeUndefined();
  });

  it('asks the orgs the same and writes them the same in the mode standard, a question unanswered or no setting at all', async () => {
    /** Every call a pipeline's simulation and run make of the orgs, and what else they leave. */
    const played = async (setting: AnonymizationModeSetting | undefined) => {
      clearDescribeCache();
      const secrets = new Map<string, string>();
      const { handler } = wire(setting as AnonymizationModeSetting, secrets);
      const { sent, asked } = mockOrgs();
      const simulated = await handler.simulateForPipeline(config());
      const ran = await handler.executeScheduled(config(), 'pipeline');
      return { sent, asked, secrets: [...secrets], said: [simulated, ran].map(anonymizationOf) };
    };
    const anonymizationOf = (result: { anonymization?: unknown }): unknown => result.anonymization;

    const standard = await played('standard');

    expect(standard.sent.map((row) => [row.LastName, row.Email])).toEqual([
      ['Doe 0', 'doe0@acme.com.invalid'],
      ['Doe 1', 'doe1@acme.com.invalid'],
      ['Doe 2', 'doe2@acme.com.invalid'],
    ]);
    // No salt made, no classification read.
    expect(standard.secrets).toEqual([]);
    expect(standard.asked.filter((call) => /FieldDefinition/.test(call))).toEqual([]);
    expect(standard.said).toEqual([undefined, undefined]);
    expect(await played('ask')).toEqual(standard);
    expect(await played(undefined)).toEqual(standard);
  });

  it('anonymizes a pipeline’s run whose configuration says so', async () => {
    const { handler } = wire('standard');
    const { sent } = mockOrgs();

    await handler.executeScheduled({ ...config(), anonymize: true }, 'pipeline');

    expect(sent.map((row) => row.LastName)).not.toContain('Doe 0');
  });
});
