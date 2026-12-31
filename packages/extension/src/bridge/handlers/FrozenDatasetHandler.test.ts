import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildFrozenManifest,
  FrozenDatasetAnonymizer,
  FrozenDatasetExtractor,
  FrozenDatasetLoader,
  FrozenLoadCancelledError,
  FrozenLoadFailedError,
  LoadConfigError,
  LoadGuardError,
  LoadRecordsExceededError,
  PostLoadVerifier,
  SasPathGuard,
  serializeManifest,
  writeCountingContract,
  writeSelectionToSas,
  type FrozenDataset,
  type FrozenManifest,
} from '../../modules/frozendataset/index.js';
import { SasReferenceIdMappingStore } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import { auditedLoadsOf } from '../../modules/frozendataset/otherSasLoads.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { LoadLineRefusedError } from '../../core/engine/callLines.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { FrozenDatasetHandler, toLoadReportInfo } from './FrozenDatasetHandler.js';
import {
  FROZEN_SALT_SECRET_KEY,
  secretStorageSaltKeeper,
} from '../../modules/frozendataset/FrozenSalt.js';
import { ExecutionHandler } from './ExecutionHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  FrozenLoadReportInfo,
  FrozenProjectConfig,
  FrozenStatusInfo,
} from '@sandforge/shared';
import { inboundRequest } from '../../test/mockFactories.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { forgetRefusedSessions, noteRefusedSession } from '../../core/connection/refusedSession.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { LineageStore } from '../../modules/audit/lineage.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import type { LiveOperation } from '../../modules/monitor/LiveOperationTracker.js';

vi.mock('../../logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * The loader's `load`, which the audit cases script: a load needs an org to
 * write to, and what is tested there is what the bridge records of it. A case
 * that scripts nothing gets the real loader; every other export of the module
 * stays the real one.
 */
const loaderLoad = vi.hoisted(() => vi.fn());
/** The loader's `planLoad`, scripted the same way: unscripted, the real one's. */
const loaderPlan = vi.hoisted(() => vi.fn());
vi.mock('../../modules/frozendataset/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/frozendataset/index.js')>();
  return {
    ...actual,
    // Unscripted, a load is the real loader's: its entry guards are what the
    // cases outside the audit ones test.
    FrozenDatasetLoader: vi.fn().mockImplementation(function (
      loaderDeps: ConstructorParameters<typeof actual.FrozenDatasetLoader>[0],
    ) {
      const real = new actual.FrozenDatasetLoader(loaderDeps);
      return {
        gateLoad: (options: Parameters<typeof real.gateLoad>[0]) => real.gateLoad(options),
        load: (options: Parameters<typeof real.load>[0]) =>
          loaderLoad.getMockImplementation() ? loaderLoad(options) : real.load(options),
        planLoad: (options: Parameters<typeof real.planLoad>[0]) =>
          loaderPlan.getMockImplementation() ? loaderPlan(options) : real.planLoad(options),
      };
    }),
  };
});

/** Build a BaseMessage with optional payload. */
function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `test-${type}-${Date.now()}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

/** Minimal valid project config (sas redirected to a temp dir — outside any repo). */
function createMockConfig(): FrozenProjectConfig {
  return {
    rootObject: 'Case',
    axes: [
      {
        name: 'type',
        label: 'Type',
        filterField: 'Type',
        valuesSoql: 'SELECT Type axisValue FROM Case GROUP BY Type',
      },
    ],
    edgeCases: [],
    budgetMaxRecords: 2500,
    sasDir: path.join(os.tmpdir(), `sandforge-frozen-test-${process.pid}`),
  };
}

/** Creates standard mock deps following the HandlerDeps pattern. */
function createMockDeps(config?: FrozenProjectConfig): HandlerDeps {
  let idCounter = 0;
  const store = new Map<string, unknown>();
  if (config) store.set('frozen:config', config);
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn((key: string) => store.get(key)),
      set: vi.fn((key: string, value: unknown) => {
        store.set(key, value);
      }),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    nextId: () => String(++idCounter),
  };
}

/** Extract all posted messages of a given type. */
function posted(
  deps: HandlerDeps,
  type: string,
): Array<BaseMessage & { payload: Record<string, unknown> }> {
  const mock = deps.broker.postToWebview as unknown as {
    mock: { calls: unknown[][] };
  };
  return mock.mock.calls
    .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
    .filter((m) => m.type === type);
}

/**
 * A small org that answers what discovery, the extractor and the selector
 * ask: two opportunities of one stage, one of them with a line item — and,
 * `withFeed`, a post and a tracked change on its feed.
 *
 * Discovery here behaves as the real one does — the record id only picks the
 * root object, counts are org-wide — which is the property the first health
 * check was built without.
 */
/**
 * @param withFeed - The full opportunity has a post and a tracked change.
 * @param restrictedStage - The org holds `StageName` to its own values, as a
 *   real org does.
 * @param viewAllData - Whether the user the source is read as holds View All
 *   Data, as `UserPermissionAccess` answers it.
 */
function fakeOrg(
  withFeed = false,
  restrictedStage = false,
  encryptedCode = false,
  viewAllData = true,
): { conn: unknown; soqls: string[] } {
  const created = '2026-01-01T00:00:00.000Z';
  // An encrypted field the user the source is read as reads masked: the org
  // answers no View Encrypted Data for it.
  const code = encryptedCode ? { Code__c: '****1234' } : {};
  const rows: Record<string, Array<Record<string, unknown>>> = {
    UserPermissionAccess: [{ PermissionsViewAllData: viewAllData }],
    Opportunity: [
      { Id: '006000000000001AAA', Name: 'Bare', StageName: 'Won', CreatedDate: created, ...code },
      { Id: '006000000000002AAA', Name: 'Full', StageName: 'Won', CreatedDate: created, ...code },
    ],
    OpportunityLineItem: [
      {
        Id: '00k000000000001AAA',
        OpportunityId: '006000000000002AAA',
        Quantity: 2,
        CreatedDate: created,
      },
    ],
    FeedItem: withFeed
      ? [
          {
            Id: '0D5000000000001AAA',
            Type: 'TextPost',
            ParentId: '006000000000002AAA',
            CreatedDate: created,
          },
          {
            Id: '0D5000000000002AAA',
            Type: 'TrackedChange',
            ParentId: '006000000000002AAA',
            CreatedDate: created,
          },
        ]
      : [],
  };
  const describes: Record<string, unknown> = {
    Opportunity: {
      name: 'Opportunity',
      fields: [
        { name: 'Id', type: 'id', nillable: false },
        { name: 'Name', type: 'string', nillable: false },
        {
          name: 'StageName',
          type: 'picklist',
          nillable: false,
          restrictedPicklist: restrictedStage,
          picklistValues: [{ value: 'Won', label: 'Won', active: true }],
        },
        { name: 'CreatedDate', type: 'datetime', nillable: false, createable: false },
        ...(encryptedCode ? [{ name: 'Code__c', type: 'encryptedstring', nillable: true }] : []),
      ],
      childRelationships: [
        {
          childSObject: 'OpportunityLineItem',
          field: 'OpportunityId',
          relationshipName: 'OpportunityLineItems',
          cascadeDelete: true,
        },
        ...(withFeed
          ? [
              {
                childSObject: 'FeedItem',
                field: 'ParentId',
                relationshipName: null,
                cascadeDelete: true,
              },
            ]
          : []),
      ],
    },
    FeedItem: {
      name: 'FeedItem',
      fields: [
        { name: 'Id', type: 'id', nillable: false },
        { name: 'Type', type: 'picklist', nillable: true },
        {
          name: 'ParentId',
          type: 'reference',
          referenceTo: ['Opportunity'],
          relationshipName: 'Parent',
          nillable: false,
          cascadeDelete: true,
        },
        { name: 'CreatedDate', type: 'datetime', nillable: false, createable: false },
      ],
      childRelationships: [],
    },
    OpportunityLineItem: {
      name: 'OpportunityLineItem',
      fields: [
        { name: 'Id', type: 'id', nillable: false },
        {
          name: 'OpportunityId',
          type: 'reference',
          referenceTo: ['Opportunity'],
          relationshipName: 'Opportunity',
          nillable: false,
          cascadeDelete: true,
        },
        { name: 'Quantity', type: 'double', nillable: false },
        { name: 'CreatedDate', type: 'datetime', nillable: false, createable: false },
      ],
      childRelationships: [],
    },
  };
  const soqls: string[] = [];
  const answer = (records: Array<Record<string, unknown>>, totalSize = records.length) => ({
    records,
    done: true,
    totalSize,
  });
  const conn = {
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Opportunity', keyPrefix: '006' },
        { name: 'OpportunityLineItem', keyPrefix: '00k' },
        ...(withFeed ? [{ name: 'FeedItem', keyPrefix: '0D5' }] : []),
      ],
    }),
    describe: async (name: string) => describes[name],
    queryMore: async () => answer([]),
    query: async (soql: string) => {
      soqls.push(soql);
      const count = /^SELECT COUNT\(\) FROM (\w+)/.exec(soql);
      if (count) return answer([], (rows[count[1]] ?? []).length);
      if (soql.includes('axisValue')) return answer([{ axisValue: 'Won' }]);
      if (soql.includes('Id = NULL') || soql.includes('FROM RecordType')) return answer([]);
      const table = rows[/FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? [];
      const inClauses = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map((m) => ({
        field: m[1],
        values: m[2].split(',').map((v) => v.trim().replace(/^'|'$/g, '')),
      }));
      const equals = [...soql.matchAll(/(\w+) = '([^']*)'/g)].map((m) => ({
        field: m[1],
        value: m[2],
      }));
      const matched = table
        .filter((r) => inClauses.every((c) => c.values.includes(String(r[c.field]))))
        .filter((r) => equals.every((e) => String(r[e.field]) === e.value))
        .sort((a, b) => String(a.Id).localeCompare(String(b.Id)));
      return answer(matched);
    },
  };
  return { conn, soqls };
}

describe('FrozenDatasetHandler', () => {
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  const tmpDirs: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    // Unless a case scripts it, the target runs nothing as a load writes:
    // what the cases test is not the gate on its emails, which reads it.
    vi.spyOn(TargetAutomationReader.prototype, 'read').mockImplementation(
      async (_orgId, objects) =>
        ({
          objectsRead: [...objects],
          objects: [],
          bypassGrants: [],
          unread: [],
        }) as unknown as ForgeTargetAutomation,
    );
    deps = createMockDeps();
    handler = new FrozenDatasetHandler(deps);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('message routing', () => {
    it('returns false for unhandled message types', async () => {
      expect(await handler.handle(buildMsg('forge:discover'))).toBe(false);
      expect(await handler.handle(buildMsg('unknown:type'))).toBe(false);
    });

    it('handles every frozen:* request type', async () => {
      // No config saved → data-bearing flows fail with CONFIG_MISSING/NO_LOAD,
      // but every type is claimed by the handler.
      expect(await handler.handle(buildMsg('frozen:config:get'))).toBe(true);
      expect(await handler.handle(buildMsg('frozen:status'))).toBe(true);
      expect(await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }))).toBe(true);
      expect(await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }))).toBe(true);
      expect(await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }))).toBe(true);
      expect(await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-2' }))).toBe(true);
      expect(
        await handler.handle(
          buildMsg('frozen:remove', { targetOrgId: 'org-2', loadedAt: '2026-09-24T10:05:00.000Z' }),
        ),
      ).toBe(true);
    });
  });

  describe("discovery's personal fields", () => {
    it('names the text fields an API name gives to an email address or a phone number, as Forge does', () => {
      // The detector reads the words of a label, and was handed the API name
      // as one: `Notification_Email__c` and `SMS_Number__c` went unnamed.
      deps.infraServices = {
        piiDetector: new PIIDetector(),
      } as unknown as HandlerDeps['infraServices'];
      handler = new FrozenDatasetHandler(deps);

      const discovery = handler['buildDiscoveryService']();

      expect(
        discovery.personalFields([
          { name: 'Subject', type: 'string' },
          { name: 'Notification_Email__c', type: 'string' },
          { name: 'SMS_Number__c', type: 'string' },
          { name: 'Email_Opt_Out__c', type: 'boolean' },
        ]),
      ).toEqual(['Notification_Email__c', 'SMS_Number__c']);
    });
  });

  describe('frozen:config:get', () => {
    it('responds with null config when nothing is saved', async () => {
      await handler.handle(buildMsg('frozen:config:get'));
      const responses = posted(deps, 'frozen:config:get:response');
      expect(responses).toHaveLength(1);
      expect(responses[0].payload.config).toBeNull();
      expect(typeof responses[0].payload.sasDir).toBe('string');
    });

    it('returns the saved config with resolved paths', async () => {
      deps = createMockDeps(createMockConfig());
      handler = new FrozenDatasetHandler(deps);
      await handler.handle(buildMsg('frozen:config:get'));
      const responses = posted(deps, 'frozen:config:get:response');
      expect(responses[0].payload.config).toMatchObject({ rootObject: 'Case' });
      expect(String(responses[0].payload.datasetDir)).toContain('dataset');
    });
  });

  describe('frozen:config:save', () => {
    it('persists a valid config to ConfigStore under the frozen category', async () => {
      const config = createMockConfig();
      await handler.handle(buildMsg('frozen:config:save', { config }));
      expect(deps.configStore.set).toHaveBeenCalledWith('frozen:config', config, 'frozen');
      const responses = posted(deps, 'frozen:config:save:response');
      expect(responses).toHaveLength(1);
      expect(responses[0].payload.success).toBe(true);
    });

    it('rejects an invalid payload with INVALID_PAYLOAD', async () => {
      await handler.handle(buildMsg('frozen:config:save', { config: { rootObject: '1nvalid!' } }));
      const errors = posted(deps, 'frozen:config:save:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('INVALID_PAYLOAD');
      expect(deps.configStore.set).not.toHaveBeenCalled();
    });
  });

  describe('frozen:select', () => {
    it('fails with CONFIG_MISSING when no config is saved', async () => {
      await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));
      const errors = posted(deps, 'frozen:select:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('CONFIG_MISSING');
    });

    it('rejects an invalid payload with INVALID_PAYLOAD', async () => {
      await handler.handle(buildMsg('frozen:select', { sourceOrgId: '' }));
      const errors = posted(deps, 'frozen:select:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('INVALID_PAYLOAD');
    });
  });

  describe('frozen:extract', () => {
    it('fails with CONFIG_MISSING when no config is saved', async () => {
      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
      const errors = posted(deps, 'frozen:extract:error');
      expect(errors[0].payload.code).toBe('CONFIG_MISSING');
    });

    it('fails with SALT_MISSING when SANDFORGE_FROZEN_SALT is not set', async () => {
      deps = createMockDeps(createMockConfig());
      handler = new FrozenDatasetHandler(deps);
      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
      const errors = posted(deps, 'frozen:extract:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('SALT_MISSING');
      expect(String(errors[0].payload.message)).toContain('SANDFORGE_FROZEN_SALT');
    });

    it('makes the salt on the first extraction in the editor, keeps it, and says so once', async () => {
      // Required as SANDFORGE_FROZEN_SALT before VS Code started, its absence
      // refused every extraction with SALT_MISSING and a bash export line.
      vi.stubEnv('SANDFORGE_FROZEN_SALT', '');
      const kept = new Map<string, string>();
      const secrets = {
        getSecret: async (key: string) => kept.get(key),
        storeSecret: async (key: string, value: string) => {
          kept.set(key, value);
        },
      };
      deps = createMockDeps(createMockConfig());
      handler = new FrozenDatasetHandler(deps);
      handler.setSaltKeeper(secretStorageSaltKeeper(secrets));

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      // Past the salt: what stops these two is the missing selection.
      expect(posted(deps, 'frozen:extract:error').map((m) => m.payload.code)).toEqual([
        'SELECTION_MISSING',
        'SELECTION_MISSING',
      ]);
      expect(kept.get(FROZEN_SALT_SECRET_KEY)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const said = posted(deps, 'notification').filter(
        (m) => m.payload.code === 'FROZEN_SALT_CREATED',
      );
      expect(said).toHaveLength(1);
      expect(String(said[0].payload.message)).toContain('SandForge: Copy Frozen Dataset Salt');
      expect(String(said[0].payload.message)).not.toContain(kept.get(FROZEN_SALT_SECRET_KEY));

      await handler.handle(buildMsg('frozen:status'));
      const status = posted(deps, 'frozen:status:response')[0].payload.status as {
        salt: { present: boolean; fingerprint?: string; source?: string };
      };
      expect(status.salt).toMatchObject({ present: true, source: 'secretStorage' });
      expect(status.salt.fingerprint).toMatch(/^[0-9a-f]{12}$/);
    });

    it('fails with SELECTION_MISSING when the salt is set but no selection exists', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      deps = createMockDeps(createMockConfig());
      handler = new FrozenDatasetHandler(deps);
      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
      const errors = posted(deps, 'frozen:extract:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('SELECTION_MISSING');
    });
  });

  describe('frozen:load', () => {
    it('fails with CONFIG_MISSING when no config is saved', async () => {
      await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));
      const errors = posted(deps, 'frozen:load:error');
      expect(errors[0].payload.code).toBe('CONFIG_MISSING');
    });

    it('fails with NOT_INITIALIZED when the Production Guard is missing', async () => {
      deps = createMockDeps(createMockConfig());
      handler = new FrozenDatasetHandler(deps);
      await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));
      const errors = posted(deps, 'frozen:load:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('NOT_INITIALIZED');
      // Recorded as the guard's own refusals are, with the code that says why.
      expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
        expect.objectContaining({
          action: 'frozen_load',
          orgId: 'org-2',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    it('refuses to load into an org stored with a type outside OrgType, before touching it', async () => {
      // The connection only opens for an org the registry holds, and the
      // registry hands back whatever type was stored: it loads orgs without a
      // shape check. A type outside OrgType shows nothing of a sandbox, and a
      // frozen dataset only goes into one. It was classed as development, and
      // the load went ahead.
      const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-load-'));
      tmpDirs.push(sasDir);
      const datasetDir = path.join(sasDir, 'dataset');
      fs.mkdirSync(path.join(datasetDir, 'data'), { recursive: true });
      // Every other entry guard would let this load through: the dataset holds
      // a record, no callout detection is configured, and the source is
      // another org. Only the tier can refuse it.
      fs.writeFileSync(
        path.join(datasetDir, 'manifest.json'),
        serializeManifest(
          buildFrozenManifest({
            version: '1.0.0',
            source: { orgId: '00D000000000001AAA', decisionDate: '2026-09-01' },
            saltFingerprint: '0123456789ab',
            rulesVersion: '1.0.0',
            volumetry: {
              budgetMax: 2500,
              measured: { Account: 1 },
              measuredAt: '2026-09-01T08:00:00.000Z',
            },
            nonReidentification: {
              passed: true,
              checks: [],
              author: 'test',
              checkedAt: '2026-09-01T08:00:00.000Z',
            },
            author: 'test',
          }),
        ),
      );
      fs.writeFileSync(
        path.join(datasetDir, 'data', 'Account.json'),
        JSON.stringify({
          objectApiName: 'Account',
          records: [{ referenceId: 'ACC-0001', fields: { Name: 'Acme' } }],
        }),
      );
      const conn = { query: vi.fn(), describe: vi.fn(), sobject: vi.fn(), request: vi.fn() };
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      deps = createMockDeps({ ...createMockConfig(), sasDir });
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Unknown',
        alias: 'ProdOrg',
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);
      deps.infraServices = {
        productionGuard: new ProductionGuard(),
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

      const errors = posted(deps, 'frozen:load:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('GUARD_REFUSED');
      // By its alias, as the panel and the command line name it elsewhere,
      // never by the id it is registered under.
      expect(String(errors[0].payload.message)).toContain(
        'Refusing frozen-dataset load on production org ProdOrg: loads go into sandboxes and ' +
          'Developer Edition orgs only.',
      );
      // Which guard, and what it refused, beside the English: the panel words it.
      expect(errors[0].payload).toMatchObject({
        guard: 'non-sandbox',
        orgId: 'org-2',
        tier: 'production',
      });
      expect(posted(deps, 'frozen:load:response')).toEqual([]);
      expect(conn.query).not.toHaveBeenCalled();
      expect(conn.describe).not.toHaveBeenCalled();
      expect(conn.sobject).not.toHaveBeenCalled();
    });

    /** A frozen dataset of two accounts and one contact, in a sas outside any repo. */
    function writeDataset(): { config: FrozenProjectConfig; sasDir: string } {
      const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-audit-'));
      tmpDirs.push(sasDir);
      const datasetDir = path.join(sasDir, 'dataset');
      fs.mkdirSync(path.join(datasetDir, 'data'), { recursive: true });
      const manifest = buildFrozenManifest({
        version: '1.2.0',
        source: { orgId: '00D000000000002AAA', decisionDate: '2026-09-01' },
        saltFingerprint: 'abcdef012345',
        rulesVersion: '1.0.0',
        volumetry: { budgetMax: 100, measured: {}, measuredAt: '2026-09-01T00:00:00.000Z' },
        nonReidentification: {
          passed: true,
          checks: [],
          author: 'qa',
          checkedAt: '2026-09-01T00:00:00.000Z',
        },
        author: 'qa',
      });
      fs.writeFileSync(path.join(datasetDir, 'manifest.json'), JSON.stringify(manifest));
      const data = (objectApiName: string, ids: string[]) =>
        JSON.stringify({
          objectApiName,
          records: ids.map((referenceId) => ({ referenceId, fields: { Name: referenceId } })),
        });
      fs.writeFileSync(
        path.join(datasetDir, 'data', 'Account.json'),
        data('Account', ['A1', 'A2']),
      );
      fs.writeFileSync(path.join(datasetDir, 'data', 'Contact.json'), data('Contact', ['C1']));
      return { config: { ...createMockConfig(), sasDir }, sasDir };
    }

    /** A report that inserted one account, reused one, and lost the contact. */
    function report(): Record<string, unknown> {
      return {
        status: 'completed-with-errors',
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        startedAt: '2026-09-02T00:00:00.000Z',
        durationMs: 10,
        alignment: {
          objectResults: [],
          excludedObjects: [],
          removals: [],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [
          {
            objectApiName: 'Account',
            fromFiles: 2,
            inserted: 1,
            reused: 1,
            skippedDuplicates: [],
            failed: [],
          },
          {
            objectApiName: 'Contact',
            fromFiles: 1,
            inserted: 0,
            reused: 0,
            skippedDuplicates: [],
            failed: [
              { objectApiName: 'Contact', referenceId: 'C1', errors: ['REQUIRED_FIELD_MISSING'] },
            ],
          },
        ],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, sent: [], unresolved: [] },
        statuses: { restored: 0, refused: [] },
        purge: { deleted: { Case: 3 }, deactivated: {}, failures: [] },
        mappingPath: '',
        contractPath: path.join(os.tmpdir(), 'no-such-contract.json'),
      };
    }

    function wire(config: FrozenProjectConfig): ConfigStore {
      const store = new ConfigStore(new InMemoryConfigStoreBackend());
      store.initialize();
      store.set('frozen:config', config, 'frozen');
      deps = { ...createMockDeps(), configStore: store };
      deps.infraServices = {
        productionGuard: new ProductionGuard(),
      } as unknown as NonNullable<HandlerDeps['infraServices']>;
      // A sandbox: the entry guards stand before the load, whatever a case scripts of it.
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({ orgType: 'Sandbox' } as never);
      vi.mocked(getJsforceConnection).mockResolvedValue({} as never);
      handler = new FrozenDatasetHandler(deps);
      return store;
    }

    describe('its preview', () => {
      const PLAN = {
        orgId: 'org-2',
        mode: { pilot: false, reload: true },
        plannedAt: '2026-10-09T10:00:00.000Z',
        perObject: [
          {
            objectApiName: 'Account',
            fromFiles: 2,
            toInsert: 1,
            reusedByKeys: 1,
            reusedFromCatalog: 0,
            fieldsDropped: 0,
            picklistsRewritten: 0,
            notSent: 0,
            toPurge: 3,
            toDeactivate: 0,
          },
        ],
        excludedObjects: [],
        removals: [],
        placeholders: [],
        requiredDefaults: [],
        recordTypeIssues: 0,
        personContacts: 0,
        earlierLoads: 1,
      };

      it('answers with what the load would do, starting no run and recording nothing', async () => {
        const { config, sasDir } = writeDataset();
        const store = wire(config);
        const registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
        loaderPlan.mockResolvedValueOnce(PLAN);

        await handler.handle(
          buildMsg('frozen:load:preview', { targetOrgId: 'org-2', reload: true }),
        );

        // With the API requests a load would take, which a target that
        // does not answer its limits leaves unread.
        expect(posted(deps, 'frozen:load:preview:response').map((m) => m.payload)).toEqual([
          { plan: { ...PLAN, apiRequests: expect.objectContaining({ verdict: 'unread' }) } },
        ]);
        expect(loaderPlan).toHaveBeenCalledWith(
          expect.objectContaining({ orgId: 'org-2', reload: true, sasDir }),
        );
        expect(posted(deps, 'frozen:load:preview:error')).toEqual([]);
        expect(posted(deps, 'operation:started')).toEqual([]);
        expect(registry.getRunning()).toEqual([]);
        expect(new AuditTrailStore(store).list().entries).toEqual([]);
        expect(deps.configStore.get('frozen:lastRun')).toBeUndefined();
      });

      it('hands the loader, for the preview and for the load, the choice to write the fields the target encrypts as the dataset holds them', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderPlan.mockResolvedValueOnce(PLAN).mockResolvedValueOnce(PLAN);
        loaderLoad.mockResolvedValueOnce(report());
        const before = loaderPlan.mock.calls.length;

        await handler.handle(
          buildMsg('frozen:load:preview', { targetOrgId: 'org-2', writeEncrypted: true }),
        );
        await handler.handle(
          buildMsg('frozen:load', { targetOrgId: 'org-2', writeEncrypted: true }),
        );
        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        const [asked, unasked] = loaderPlan.mock.calls.slice(before).map(([options]) => options);
        expect(asked).toMatchObject({ writeEncrypted: true });
        expect(unasked).not.toHaveProperty('writeEncrypted');
        expect(loaderLoad).toHaveBeenCalledWith(expect.objectContaining({ writeEncrypted: true }));
      });

      it('says, as its load does, the real addresses a dataset an earlier version froze holds', async () => {
        const { config, sasDir } = writeDataset();
        wire(config);
        const sender = 'jane.doe@customer.example';
        const files = path.join(sasDir, 'dataset', 'data');
        fs.writeFileSync(
          path.join(files, 'EmailMessage.json'),
          JSON.stringify({
            objectApiName: 'EmailMessage',
            records: [
              {
                referenceId: 'E1',
                fields: { FromAddress: 'c1a2@example.invalid', ValidatedFromAddress: sender },
              },
            ],
          }),
        );
        const contactPointsKept = [
          { field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 1 },
        ];
        loaderPlan.mockResolvedValueOnce(PLAN);
        loaderLoad.mockResolvedValueOnce(report());

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        const [previewed] = posted(deps, 'frozen:load:preview:response').map((m) => m.payload);
        const [loaded] = posted(deps, 'frozen:load:response').map((m) => m.payload);
        expect(previewed.plan).toMatchObject({ contactPointsKept });
        expect(loaded.report).toMatchObject({ contactPointsKept });
        expect(JSON.stringify([previewed, loaded])).not.toContain(sender);
      });

      it('refuses, as its load does, a dataset missing an object its manifest counts', async () => {
        // An extraction stopped between two files, or a copy cut short, left a
        // manifest over fewer files: the object went missing from the load,
        // which said nothing of it.
        const { config, sasDir } = writeDataset();
        wire(config);
        const datasetDir = path.join(sasDir, 'dataset');
        const manifestPath = path.join(datasetDir, 'manifest.json');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as FrozenManifest;
        manifest.volumetry.measured = { Account: 2, Contact: 1 };
        fs.writeFileSync(manifestPath, serializeManifest(manifest));
        const contacts = path.join(datasetDir, 'data', 'Contact.json');
        const held = fs.readFileSync(contacts, 'utf8');
        fs.rmSync(contacts);
        const [plans, loads] = [loaderPlan.mock.calls.length, loaderLoad.mock.calls.length];

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        for (const type of ['frozen:load:preview:error', 'frozen:load:error']) {
          expect(posted(deps, type).map((m) => m.payload)).toEqual([
            expect.objectContaining({
              code: 'DATASET_INCOMPLETE',
              objects: 'Contact 0/1',
              message: expect.stringContaining('Put back the files it lost'),
            }),
          ]);
        }
        expect(loaderPlan.mock.calls).toHaveLength(plans);
        expect(loaderLoad.mock.calls).toHaveLength(loads);

        // The way out it names: the file back, the preview goes through.
        fs.writeFileSync(contacts, held);
        loaderPlan.mockResolvedValueOnce(PLAN);
        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));
        expect(posted(deps, 'frozen:load:preview:response')).toHaveLength(1);
      });

      it('hands the loader the most records it may insert, and says a load past it refused under its own code', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderLoad.mockImplementationOnce(async () => {
          throw new LoadRecordsExceededError(
            'This load would insert 3 record(s), more than the 2 it may',
          );
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2', maxRecords: 2 }));

        expect(loaderLoad).toHaveBeenCalledWith(expect.objectContaining({ maxRecords: 2 }));
        expect(posted(deps, 'frozen:load:error').map((m) => m.payload.code)).toEqual([
          'MAX_RECORDS',
        ]);
      });

      it('hands the loader a writer that refuses every write', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderPlan.mockResolvedValueOnce(PLAN);

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        const [loaderDeps] = vi.mocked(FrozenDatasetLoader).mock.calls.at(-1) ?? [];
        await expect(loaderDeps?.writer.insert('org-2', 'Account', [{}])).rejects.toThrow(
          'A preview writes nothing.',
        );
        await expect(loaderDeps?.writer.update('org-2', 'Account', [{}])).rejects.toThrow(
          'A preview writes nothing.',
        );
        await expect(loaderDeps?.writer.delete('org-2', 'Account', ['x'])).rejects.toThrow(
          'A preview writes nothing.',
        );
      });

      it("hands the loader the target's active validation rules, read on its Tooling API every page of it", async () => {
        const { config } = writeDataset();
        wire(config);
        const toolingQuery = vi.fn(async (soql: string) =>
          soql.includes('FROM FieldDefinition')
            ? {
                done: true,
                totalSize: 2,
                records: [
                  { QualifiedApiName: 'Email', Label: 'Adresse e-mail' },
                  { QualifiedApiName: 'Phone', Label: 'Téléphone' },
                ],
              }
            : {
                done: false,
                totalSize: 2,
                nextRecordsUrl: '/next',
                records: [
                  {
                    ValidationName: 'Trap_Email_Required',
                    ErrorMessage: 'An email is required.',
                    // As a French org answers it: the field's label.
                    ErrorDisplayField: 'Adresse e-mail',
                    EntityDefinition: { QualifiedApiName: 'Contact' },
                  },
                ],
              },
        );
        const toolingQueryMore = vi.fn(async () => ({
          done: true,
          totalSize: 2,
          records: [
            {
              ValidationName: 'Trap_Phone_Format',
              ErrorMessage: 'Phone format.',
              EntityDefinition: { QualifiedApiName: 'Contact' },
            },
          ],
        }));
        vi.mocked(getJsforceConnection).mockResolvedValue({
          tooling: { query: toolingQuery, queryMore: toolingQueryMore },
        } as never);
        loaderPlan.mockResolvedValueOnce(PLAN);

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        const [loaderDeps] = vi.mocked(FrozenDatasetLoader).mock.calls.at(-1) ?? [];
        await expect(loaderDeps?.readValidationRules?.(['Contact'])).resolves.toEqual([
          {
            objectApiName: 'Contact',
            name: 'Trap_Email_Required',
            message: 'An email is required.',
            field: 'Email',
          },
          { objectApiName: 'Contact', name: 'Trap_Phone_Format', message: 'Phone format.' },
        ]);
        expect(toolingQuery).toHaveBeenCalledWith(
          expect.stringContaining('FROM ValidationRule WHERE Active = true'),
        );
        expect(toolingQuery).toHaveBeenCalledWith(
          "SELECT QualifiedApiName, Label FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Contact'",
        );
        expect(toolingQueryMore).toHaveBeenCalledWith('/next');
      });

      it('reads each rule formula in Tooling composites, and marks a rule that refuses only a change', async () => {
        const { config } = writeDataset();
        wire(config);
        const rule = (n: number, name: string) => ({
          Id: `03d00000000000${n}AAA`,
          ValidationName: name,
          ErrorMessage: `${name}.`,
          EntityDefinition: { QualifiedApiName: 'Invoice__c' },
        });
        const request = vi.fn(async () => ({
          compositeResponse: [
            {
              referenceId: 'q0',
              httpStatusCode: 200,
              body: { records: [{ Metadata: { errorConditionFormula: 'ISBLANK(Amount__c)' } }] },
            },
            {
              referenceId: 'q1',
              httpStatusCode: 200,
              body: {
                records: [
                  {
                    Metadata: {
                      errorConditionFormula:
                        'AND(ISCHANGED(Status__c), ISPICKVAL(PRIORVALUE(Status__c), "Approved"))',
                    },
                  },
                ],
              },
            },
          ],
        }));
        vi.mocked(getJsforceConnection).mockResolvedValue({
          version: '66.0',
          request,
          tooling: {
            query: vi.fn(async (soql: string) => ({
              done: true,
              totalSize: 2,
              records: soql.includes('FROM FieldDefinition')
                ? []
                : [rule(1, 'Amount_Required'), rule(2, 'NoChangeFromStatusApproved')],
            })),
            queryMore: vi.fn(),
          },
        } as never);
        loaderPlan.mockResolvedValueOnce(PLAN);

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        const [loaderDeps] = vi.mocked(FrozenDatasetLoader).mock.calls.at(-1) ?? [];
        await expect(loaderDeps?.readValidationRules?.(['Invoice__c'])).resolves.toEqual([
          { objectApiName: 'Invoice__c', name: 'Amount_Required', message: 'Amount_Required.' },
          {
            objectApiName: 'Invoice__c',
            name: 'NoChangeFromStatusApproved',
            message: 'NoChangeFromStatusApproved.',
            onChangeOnly: true,
          },
        ]);
        expect(request).toHaveBeenCalledWith(
          expect.objectContaining({ method: 'POST', url: '/tooling/composite' }),
        );
      });

      it('lists no rule a custom permission of the user the load writes as lifts', async () => {
        const { config } = writeDataset();
        wire(config);
        const rule = (n: number, name: string) => ({
          Id: `03d00000000000${n}AAA`,
          ValidationName: name,
          ErrorMessage: `${name}.`,
          EntityDefinition: { QualifiedApiName: 'Invoice__c' },
        });
        const formulas = [
          'AND(NOT($Permission.Skip_Rules), ISBLANK(Amount__c))',
          'ISBLANK(Status__c)',
        ];
        vi.mocked(getJsforceConnection).mockResolvedValue({
          version: '66.0',
          query: vi.fn(async () => ({
            done: true,
            totalSize: 1,
            records: [{ DeveloperName: 'Skip_Rules', NamespacePrefix: null }],
          })),
          queryMore: vi.fn(),
          request: vi.fn(async () => ({
            compositeResponse: formulas.map((errorConditionFormula, at) => ({
              referenceId: `q${at}`,
              httpStatusCode: 200,
              body: { records: [{ Metadata: { errorConditionFormula } }] },
            })),
          })),
          tooling: {
            query: vi.fn(async (soql: string) => ({
              done: true,
              totalSize: 2,
              records: soql.includes('FROM FieldDefinition')
                ? []
                : [rule(1, 'Amount_Required'), rule(2, 'Status_Required')],
            })),
            queryMore: vi.fn(),
          },
        } as never);
        loaderPlan.mockResolvedValueOnce(PLAN);

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        const [loaderDeps] = vi.mocked(FrozenDatasetLoader).mock.calls.at(-1) ?? [];
        await expect(loaderDeps?.readValidationRules?.(['Invoice__c'])).resolves.toEqual([
          { objectApiName: 'Invoice__c', name: 'Status_Required', message: 'Status_Required.' },
        ]);
      });

      it('lists no rule the mute asked of the load lifts, on one read of what the target runs, and lists it of a load that does not mute', async () => {
        const { config } = writeDataset();
        const permissions = [{ name: 'Skip_Flows', bypass: true, held: false }];
        const read = vi.fn(async () => ({
          objectsRead: ['Account'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Welcome',
                  label: 'Welcome',
                  timing: 'afterSave',
                  startsOn: 'createAndUpdate',
                  condition: 'read',
                  permissions,
                  messages: [],
                },
              ],
              triggers: [],
            },
          ],
          bypassGrants: [
            {
              permission: 'Skip_Flows',
              permissionSets: [
                {
                  name: 'PS_Skip',
                  label: 'Skip',
                  grants: 2,
                  customPermissions: ['Skip_Flows', 'Skip_Rules'],
                },
              ],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 25,
          requests: 4,
        }));
        const answers: Array<[from: string, row: Record<string, unknown>]> = [
          ['FROM Organization', { Id: '00D000000000002AAA', IsSandbox: true }],
          ['FROM UserPermissionAccess', { PermissionsAssignPermissionSets: true }],
        ];
        const conn = {
          version: '66.0',
          query: vi.fn(async (soql: string) => {
            const records = answers.filter(([from]) => soql.includes(from)).map(([, row]) => row);
            return { done: true, totalSize: records.length, records };
          }),
          queryMore: vi.fn(),
          request: vi.fn(async () => ({
            compositeResponse: [
              {
                referenceId: 'q0',
                httpStatusCode: 200,
                body: {
                  records: [
                    {
                      Metadata: {
                        errorConditionFormula:
                          'AND(NOT($Permission.Skip_Rules), ISBLANK(Amount__c))',
                      },
                    },
                  ],
                },
              },
            ],
          })),
          tooling: {
            query: vi.fn(async (soql: string) => ({
              done: true,
              totalSize: 1,
              records: soql.includes('FROM FieldDefinition')
                ? []
                : [
                    {
                      Id: '03d000000000001AAA',
                      ValidationName: 'Amount_Required',
                      ErrorMessage: 'Amount_Required.',
                      // On an object that receives a placeholder: none the load's mute was planned on.
                      EntityDefinition: { QualifiedApiName: 'Invoice__c' },
                    },
                  ],
            })),
            queryMore: vi.fn(),
          },
        };

        const listed = async (payload: Record<string, unknown>) => {
          wire(config);
          vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
          handler.setTargetAutomation({ read: read as never });
          loaderPlan.mockResolvedValueOnce(PLAN);
          await handler.handle(
            buildMsg('frozen:load:preview', { targetOrgId: 'org-2', ...payload }),
          );
          const [loaderDeps] = vi.mocked(FrozenDatasetLoader).mock.calls.at(-1) ?? [];
          return loaderDeps?.readValidationRules?.(['Invoice__c']);
        };

        await expect(listed({ muteAutomation: true })).resolves.toEqual([]);
        expect(read).toHaveBeenCalledTimes(1);
        await expect(listed({})).resolves.toEqual([
          { objectApiName: 'Invoice__c', name: 'Amount_Required', message: 'Amount_Required.' },
        ]);
      });

      it('is refused, saying why, by the entry guard that would refuse the load', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderPlan.mockReset();
        vi.mocked(deps.orgManager.getOrg).mockReturnValue({ orgType: 'Production' } as never);

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        const errors = posted(deps, 'frozen:load:preview:error');
        expect(errors.map((error) => error.payload.code)).toEqual(['GUARD_REFUSED']);
        expect(posted(deps, 'frozen:load:preview:response')).toEqual([]);
      });

      // Refused in English alone, the first load the Load tab offered — into
      // the org just extracted from — read "manifest source.orgId" in every
      // locale: the guard and the org go beside it, for the panel to word.
      it("names the guard and the org beside a refusal of the dataset's own source", async () => {
        const { config } = writeDataset();
        wire(config);
        loaderPlan.mockReset();
        vi.mocked(deps.orgManager.getOrg).mockReturnValue({ orgType: 'Sandbox' } as never);

        await handler.handle(
          buildMsg('frozen:load:preview', { targetOrgId: '00D000000000002AAA' }),
        );

        expect(posted(deps, 'frozen:load:preview:error').map((error) => error.payload)).toEqual([
          expect.objectContaining({
            code: 'GUARD_REFUSED',
            guard: 'source-is-target',
            orgId: '00D000000000002AAA',
          }),
        ]);
      });

      it('names what the configuration has to declare beside a refusal of the required fields', async () => {
        const { config } = writeDataset();
        wire(config);
        const gaps = ['requiredFieldDefaults["OpportunityLineItem.UnitPrice"]: a value'];
        loaderPlan.mockRejectedValueOnce(new LoadConfigError('Declare them all', gaps));

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        expect(posted(deps, 'frozen:load:preview:error').map((error) => error.payload)).toEqual([
          expect.objectContaining({ code: 'LOAD_CONFIG', gaps }),
        ]);
      });

      it('names the identity key no statement compares beside its refusal', async () => {
        const { config } = writeDataset();
        wire(config);
        const uncomparableKey = {
          objectApiName: 'Contact',
          field: 'LastSeen__c',
          type: 'datetime',
        };
        loaderPlan.mockRejectedValueOnce(
          new LoadConfigError('Not a key', undefined, undefined, uncomparableKey),
        );

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        expect(posted(deps, 'frozen:load:preview:error').map((error) => error.payload)).toEqual([
          expect.objectContaining({ code: 'LOAD_CONFIG', uncomparableKey }),
        ]);
      });

      it('validates its payload as a load does', async () => {
        const { config } = writeDataset();
        wire(config);

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: '' }));

        expect(posted(deps, 'frozen:load:preview:error')).toHaveLength(1);
        expect(loaderPlan).not.toHaveBeenCalled();
      });
    });

    describe('into a Developer Edition org', () => {
      // Registered as a production org — it says IsSandbox false — a
      // Developer Edition org holds nobody's business: Forge clones into one,
      // and the load and its preview refused it as production.
      const developerEdition = {
        orgType: 'Production',
        metadata: { edition: 'Developer Edition' },
      };
      const enterpriseEdition = {
        orgType: 'Production',
        metadata: { edition: 'Enterprise Edition' },
      };

      it('loads into it, taken for the development org it is', async () => {
        const { config } = writeDataset();
        wire(config);
        vi.mocked(deps.orgManager.getOrg).mockReturnValue(developerEdition as never);
        loaderLoad.mockImplementationOnce(async () => report());

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(loaderLoad).toHaveBeenCalledWith(
          expect.objectContaining({ orgId: 'org-2', orgTier: 'development' }),
        );
        expect(posted(deps, 'frozen:load:error')).toEqual([]);
        expect(posted(deps, 'frozen:load:response')).toHaveLength(1);
      });

      it('says it writes to the org while it loads, and no longer once it ended, failed or not: a checkpoint of the org is refused meanwhile', async () => {
        const { config } = writeDataset();
        wire(config);
        vi.mocked(deps.orgManager.getOrg).mockReturnValue(developerEdition as never);
        let during: boolean[] = [];
        loaderLoad.mockImplementationOnce(async () => {
          during = [handler.isWritingTo('org-2'), handler.isWritingTo('org-1')];
          return report();
        });
        expect(handler.isWritingTo('org-2')).toBe(false);

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));
        expect(during).toEqual([true, false]);
        expect(handler.isWritingTo('org-2')).toBe(false);

        loaderLoad.mockImplementationOnce(async () => {
          throw new Error('the org refused the batch');
        });
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));
        expect(posted(deps, 'frozen:load:error')).toHaveLength(1);
        expect(handler.isWritingTo('org-2')).toBe(false);
      });

      it('previews a load into it, taken for the development org it is', async () => {
        const { config } = writeDataset();
        wire(config);
        vi.mocked(deps.orgManager.getOrg).mockReturnValue(developerEdition as never);
        loaderPlan.mockImplementationOnce(async () => ({ orgId: 'org-2' }));

        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        expect(loaderPlan).toHaveBeenCalledWith(
          expect.objectContaining({ orgId: 'org-2', orgTier: 'development' }),
        );
        expect(posted(deps, 'frozen:load:preview:error')).toEqual([]);
      });

      it('still refuses a production org of any other edition, the load and its preview alike', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderLoad.mockReset();
        loaderPlan.mockReset();
        vi.mocked(deps.orgManager.getOrg).mockReturnValue(enterpriseEdition as never);

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));
        await handler.handle(buildMsg('frozen:load:preview', { targetOrgId: 'org-2' }));

        for (const type of ['frozen:load:error', 'frozen:load:preview:error']) {
          const errors = posted(deps, type);
          expect(errors.map((error) => error.payload.code)).toEqual(['GUARD_REFUSED']);
          expect(String(errors[0].payload.message)).toContain(
            'Refusing frozen-dataset load on production org org-2',
          );
        }
        expect(posted(deps, 'frozen:load:response')).toEqual([]);
        expect(posted(deps, 'frozen:load:preview:response')).toEqual([]);
      });

      it('refuses it before anything is read of it, what it runs included', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderLoad.mockReset();
        vi.mocked(deps.orgManager.getOrg).mockReturnValue(enterpriseEdition as never);
        const read = vi.fn();
        handler.setTargetAutomation({ read });
        vi.mocked(getJsforceConnection).mockClear();

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(posted(deps, 'frozen:load:error').map((error) => error.payload.code)).toEqual([
          'GUARD_REFUSED',
        ]);
        expect(read).not.toHaveBeenCalled();
        expect(getJsforceConnection).not.toHaveBeenCalled();
      });
    });

    describe('into two orgs', () => {
      // Kept for the last load alone, the pointers of a load into the first
      // org were replaced by the second org's, whose contract the
      // verification of the first then read.
      const STARTED_A = '2026-09-02T10:00:00.000Z';
      const STARTED_B = '2026-09-02T11:00:00.000Z';

      /** A load into `orgId` as the loader writes it: its mapping and its contract, both that org's. */
      function loadWritesInto(
        sasDir: string,
        orgId: string,
        started: string,
        account: string,
        personContacts?: Record<string, string>,
      ) {
        loaderLoad.mockImplementationOnce(
          async (options: { onGuardDecision?: (d: string) => void }) => {
            options.onGuardDecision?.('allowed');
            await new SasReferenceIdMappingStore(sasDir, { orgId }).persist(
              new Map([
                ['A1', account],
                ...Object.keys(personContacts ?? {}).map((contact): [string, string] => [
                  contact,
                  '003000000000001AAA',
                ]),
              ]),
              {
                created: [{ objectApiName: 'Account', referenceIds: ['A1'] }],
                startedAt: new Date(started),
                earlier: { settled: [] },
                ...(personContacts ? { personContacts } : {}),
              },
            );
            const contractPath = writeCountingContract(new SasPathGuard(), sasDir, {
              version: 1,
              orgId,
              datasetVersion: '1.2.0',
              writtenAt: started,
              loadStartedAt: started,
              objects: {
                Account: { fromFiles: 2, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
              },
            });
            return { ...report(), orgId, startedAt: started, contractPath };
          },
        );
      }

      it('verifies the load into the first org after a load into the second, by its own contract and mapping', async () => {
        const { config, sasDir } = writeDataset();
        wire(config);
        loadWritesInto(sasDir, 'org-a', STARTED_A, '001000000000001AAA');
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-a' }));
        loadWritesInto(sasDir, 'org-b', STARTED_B, '001000000000009AAA');
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-b' }));
        const verify = vi.spyOn(PostLoadVerifier.prototype, 'verify').mockResolvedValue({
          status: 'passed',
          checks: [],
          attempts: 2,
          objects: [],
          measuredAt: '2026-09-02T12:00:00.000Z',
        });
        onTestFinished(() => verify.mockRestore());
        vi.mocked(deps.broker.postToWebview).mockClear();

        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));

        expect(posted(deps, 'frozen:verify:error')).toEqual([]);
        expect(verify).toHaveBeenCalledTimes(1);
        const [args] = verify.mock.calls[0];
        expect(args.orgId).toBe('org-a');
        expect(args.contractPath).toBe(path.join(sasDir, 'counting-contract.org-a.json'));
        expect(args.mapping).toEqual(new Map([['A1', '001000000000001AAA']]));
        expect(posted(deps, 'frozen:verify:result')).toHaveLength(1);
      });

      it('verifies a load recorded when the pointers were kept for the last load alone, once a load went into another org', async () => {
        const { config, sasDir } = writeDataset();
        const store = wire(config);
        // What the last load into the first org left: its mapping and contract,
        // and the pointers kept as the last load's.
        await new SasReferenceIdMappingStore(sasDir, { orgId: 'org-a' }).persist(
          new Map([['A1', '001000000000001AAA']]),
          {
            created: [{ objectApiName: 'Account', referenceIds: ['A1'] }],
            startedAt: new Date(STARTED_A),
          },
        );
        store.set(
          'frozen:lastRun',
          {
            contractPath: writeCountingContract(new SasPathGuard(), sasDir, {
              version: 1,
              orgId: 'org-a',
              datasetVersion: '1.2.0',
              writtenAt: STARTED_A,
              loadStartedAt: STARTED_A,
              objects: {},
            }),
            datasetDir: path.join(sasDir, 'dataset'),
            manifestPath: path.join(sasDir, 'dataset', 'manifest.json'),
            targetOrgId: 'org-a',
            status: 'completed',
            at: STARTED_A,
          },
          'frozen',
        );
        loadWritesInto(sasDir, 'org-b', STARTED_B, '001000000000009AAA');
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-b' }));
        const verify = vi.spyOn(PostLoadVerifier.prototype, 'verify').mockResolvedValue({
          status: 'passed',
          checks: [],
          attempts: 2,
          objects: [],
          measuredAt: '2026-09-02T12:00:00.000Z',
        });
        onTestFinished(() => verify.mockRestore());
        vi.mocked(deps.broker.postToWebview).mockClear();

        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));

        expect(posted(deps, 'frozen:verify:error')).toEqual([]);
        expect(verify.mock.calls[0]?.[0].contractPath).toBe(
          path.join(sasDir, 'counting-contract.org-a.json'),
        );
      });

      it('judges a load whose dataset was extracted again since by its counting contract alone, and says so', async () => {
        // Judged by the new dataset, the load was failed for presence keys it
        // never had, or passed into the manifest of a dataset never loaded.
        const { config, sasDir } = writeDataset();
        wire(config);
        loadWritesInto(sasDir, 'org-a', STARTED_A, '001000000000001AAA');
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-a' }));
        const verify = vi.spyOn(PostLoadVerifier.prototype, 'verify').mockResolvedValue({
          status: 'passed',
          checks: [],
          attempts: 2,
          objects: [],
          measuredAt: '2026-09-02T12:00:00.000Z',
        });
        onTestFinished(() => verify.mockRestore());

        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));
        fs.writeFileSync(
          path.join(sasDir, 'dataset', 'data', 'Account.json'),
          JSON.stringify({
            objectApiName: 'Account',
            records: [{ referenceId: 'A9', fields: {} }],
          }),
        );
        vi.mocked(deps.broker.postToWebview).mockClear();
        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));

        const [asLoaded, extractedSince] = verify.mock.calls.map(([args]) => args);
        expect(asLoaded.dataset).toBeDefined();
        expect(asLoaded.manifestPath).toBe(path.join(sasDir, 'dataset', 'manifest.json'));
        expect(extractedSince.dataset).toBeUndefined();
        expect(extractedSince.manifestPath).toBeUndefined();
        // Said in the verdict too, which the command line prints and --json
        // carries: on a progress line alone, it reached neither.
        expect(asLoaded.datasetNotChecked).toBeUndefined();
        expect(extractedSince.datasetNotChecked).toEqual({
          presence:
            'Not checked: the dataset was extracted again since this load, so its presence keys ' +
            'cannot be checked. Load the new dataset to verify it.',
        });
        expect(extractedSince.contractPath).toBe(path.join(sasDir, 'counting-contract.org-a.json'));
        expect(
          posted(deps, 'frozen:load:progress').map(
            (line) => (line.payload as { message: string }).message,
          ),
        ).toContain(
          'The dataset was extracted again since this load: the load is verified by its counting ' +
            'contract alone, its presence keys and person accounts are not checked, and the new ' +
            "dataset's manifest is left as it is. Load the new dataset to verify it.",
        );
        expect(posted(deps, 'frozen:verify:result')).toHaveLength(1);
      });

      it('judges a load by its counting contract alone when an extraction started since did not end', async () => {
        // The extraction takes the manifest away first and writes it last:
        // the load, done and counted, answered that no dataset was found.
        const { config, sasDir } = writeDataset();
        wire(config);
        // Its account is a person account, whose contact the load linked.
        loadWritesInto(sasDir, 'org-a', STARTED_A, '001000000000001AAA', { C1: 'A1' });
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-a' }));
        const verify = vi.spyOn(PostLoadVerifier.prototype, 'verify').mockResolvedValue({
          status: 'passed',
          checks: [],
          attempts: 2,
          objects: [],
          measuredAt: '2026-09-02T12:00:00.000Z',
        });
        onTestFinished(() => verify.mockRestore());
        fs.rmSync(path.join(sasDir, 'dataset', 'manifest.json'));
        // The verification the load chained posted its own result.
        vi.mocked(deps.broker.postToWebview).mockClear();

        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));

        expect(posted(deps, 'frozen:verify:error')).toEqual([]);
        const [args] = verify.mock.calls[0];
        expect(args.dataset).toBeUndefined();
        expect(args.manifestPath).toBeUndefined();
        for (const why of ['presence', 'personAccounts'] as const) {
          expect(args.datasetNotChecked?.[why]).toContain(
            'an extraction started there since did not end',
          );
        }
        expect(posted(deps, 'frozen:verify:result')).toHaveLength(1);
      });

      it('names the sas a repository holds when it refuses to verify, as a load does', async () => {
        const { config, sasDir } = writeDataset();
        const store = wire(config);
        loadWritesInto(sasDir, 'org-a', STARTED_A, '001000000000001AAA');
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-a' }));
        store.set(
          'frozen:config',
          { ...config, sasDir: path.join(process.cwd(), 'sas') },
          'frozen',
        );

        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));

        expect(posted(deps, 'frozen:verify:error').map((error) => error.payload)).toEqual([
          expect.objectContaining({
            code: 'SAS_PATH_REFUSED',
            path: path.join(process.cwd(), 'sas'),
          }),
        ]);
      });

      it('refuses to verify an org no load went into', async () => {
        const { config, sasDir } = writeDataset();
        wire(config);
        loadWritesInto(sasDir, 'org-b', STARTED_B, '001000000000009AAA');
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-b' }));
        vi.mocked(deps.broker.postToWebview).mockClear();

        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));

        expect(posted(deps, 'frozen:verify:error').map((error) => error.payload.code)).toEqual([
          'NO_LOAD',
        ]);
      });

      it('tells the page which orgs a load went into, the verification refusing the others', async () => {
        // Told the last load alone, the page offered Verify for an org no
        // load went into, and the click ended in NO_LOAD.
        const { config, sasDir } = writeDataset();
        const store = wire(config);
        // The last load into the first org, recorded when the pointers were
        // kept for the last load alone.
        store.set(
          'frozen:lastRun',
          {
            contractPath: path.join(sasDir, 'counting-contract.org-a.json'),
            datasetDir: path.join(sasDir, 'dataset'),
            manifestPath: path.join(sasDir, 'dataset', 'manifest.json'),
            targetOrgId: 'org-a',
            status: 'completed',
            at: STARTED_A,
          },
          'frozen',
        );
        loadWritesInto(sasDir, 'org-b', STARTED_B, '001000000000009AAA');
        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-b' }));
        vi.mocked(deps.broker.postToWebview).mockClear();

        await handler.handle(buildMsg('frozen:status'));

        const [response] = posted(deps, 'frozen:status:response');
        const status = response.payload.status as FrozenStatusInfo;
        expect(status.lastLoads.map((load) => load.orgId).sort()).toEqual(['org-a', 'org-b']);
        expect(status.lastLoads.find((load) => load.orgId === 'org-a')).toEqual({
          status: 'completed',
          orgId: 'org-a',
          at: STARTED_A,
        });
        expect(status.lastLoad?.orgId).toBe('org-b');

        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-c' }));
        expect(posted(deps, 'frozen:verify:error').map((error) => error.payload.code)).toEqual([
          'NO_LOAD',
        ]);
      });

      describe('the last verification of each', () => {
        // Kept as one verdict whichever org was verified, the status strip
        // showed the second org's verdict with the first selected as target.

        /** What a verification found, measured at `measuredAt`. */
        const verdict = (status: 'passed' | 'failed', measuredAt: string) => ({
          status,
          checks: [],
          attempts: 2,
          objects: [],
          measuredAt,
        });

        /** The last verification of each org, as the status reports it. */
        async function lastVerifies(): Promise<FrozenStatusInfo['lastVerifies']> {
          vi.mocked(deps.broker.postToWebview).mockClear();
          await handler.handle(buildMsg('frozen:status'));
          const [response] = posted(deps, 'frozen:status:response');
          return (response.payload.status as FrozenStatusInfo).lastVerifies;
        }

        /** The pointers a load into `orgId` recorded, as `recordLastRun` keeps them. */
        const pointers = (sasDir: string, orgId: string, at: string) => ({
          contractPath: path.join(sasDir, `counting-contract.${orgId}.json`),
          datasetDir: path.join(sasDir, 'dataset'),
          manifestPath: path.join(sasDir, 'dataset', 'manifest.json'),
          targetOrgId: orgId,
          status: 'completed',
          at,
        });

        it('keeps each org its own, and reports each under its org', async () => {
          const { config, sasDir } = writeDataset();
          wire(config);
          const verify = vi
            .spyOn(PostLoadVerifier.prototype, 'verify')
            .mockResolvedValueOnce(verdict('passed', '2026-09-02T10:30:00.000Z'))
            .mockResolvedValueOnce(verdict('failed', '2026-09-02T11:30:00.000Z'))
            .mockResolvedValueOnce(verdict('passed', '2026-09-02T12:00:00.000Z'));
          onTestFinished(() => verify.mockRestore());
          loadWritesInto(sasDir, 'org-a', STARTED_A, '001000000000001AAA');
          await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-a' }));
          loadWritesInto(sasDir, 'org-b', STARTED_B, '001000000000009AAA');
          await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-b' }));

          expect(verify).toHaveBeenCalledTimes(2);
          expect(await lastVerifies()).toEqual([
            { orgId: 'org-a', status: 'passed', measuredAt: '2026-09-02T10:30:00.000Z' },
            { orgId: 'org-b', status: 'failed', measuredAt: '2026-09-02T11:30:00.000Z' },
          ]);

          // Verified again, the first org's verdict changes; the second's stays.
          await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));
          expect(await lastVerifies()).toEqual([
            { orgId: 'org-a', status: 'passed', measuredAt: '2026-09-02T12:00:00.000Z' },
            { orgId: 'org-b', status: 'failed', measuredAt: '2026-09-02T11:30:00.000Z' },
          ]);
        });

        it('keeps with a verdict that a check of it was not made, until one that makes them all', async () => {
          const { config, sasDir } = writeDataset();
          wire(config);
          loadWritesInto(sasDir, 'org-a', STARTED_A, '001000000000001AAA');
          await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-a' }));
          const measuredAt = '2026-09-02T12:00:00.000Z';
          const verify = vi
            .spyOn(PostLoadVerifier.prototype, 'verify')
            .mockResolvedValueOnce({
              ...verdict('passed', measuredAt),
              checks: [{ name: 'presence', passed: true, notChecked: true, detail: 'Not checked' }],
            })
            .mockResolvedValueOnce(verdict('passed', measuredAt));
          onTestFinished(() => verify.mockRestore());

          await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));
          expect(await lastVerifies()).toEqual([
            { orgId: 'org-a', status: 'passed', measuredAt, notChecked: true },
          ]);

          await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-a' }));
          expect(await lastVerifies()).toEqual([{ orgId: 'org-a', status: 'passed', measuredAt }]);
        });

        it('gives the verdict kept for every org at once to the org of the load it followed, where a load into another org leaves it', async () => {
          const { config, sasDir } = writeDataset();
          const store = wire(config);
          store.set('frozen:lastRun', pointers(sasDir, 'org-a', STARTED_A), 'frozen');
          store.set(
            'frozen:lastVerify',
            { status: 'passed', measuredAt: '2026-09-02T10:30:00.000Z' },
            'frozen',
          );

          expect(await lastVerifies()).toEqual([
            { orgId: 'org-a', status: 'passed', measuredAt: '2026-09-02T10:30:00.000Z' },
          ]);

          const verify = vi
            .spyOn(PostLoadVerifier.prototype, 'verify')
            .mockResolvedValueOnce(verdict('failed', '2026-09-02T11:30:00.000Z'));
          onTestFinished(() => verify.mockRestore());
          loadWritesInto(sasDir, 'org-b', STARTED_B, '001000000000009AAA');
          await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-b' }));

          expect(await lastVerifies()).toEqual([
            { orgId: 'org-a', status: 'passed', measuredAt: '2026-09-02T10:30:00.000Z' },
            { orgId: 'org-b', status: 'failed', measuredAt: '2026-09-02T11:30:00.000Z' },
          ]);
          expect(store.get('frozen:lastVerify')).toBeUndefined();
        });

        it('gives the verdict kept for every org at once to no org when it may be of another load', async () => {
          const { config, sasDir } = writeDataset();
          const store = wire(config);
          store.set('frozen:lastRun', pointers(sasDir, 'org-a', STARTED_A), 'frozen');

          // Measured before the last load into the org: of a load before it.
          store.set(
            'frozen:lastVerify',
            { status: 'passed', measuredAt: '2026-09-02T09:00:00.000Z' },
            'frozen',
          );
          expect(await lastVerifies()).toEqual([]);

          // Measured after it, with a load into another org recorded too: of either.
          store.set(
            'frozen:lastRuns',
            {
              'org-a': pointers(sasDir, 'org-a', STARTED_A),
              'org-b': pointers(sasDir, 'org-b', '2026-09-02T09:30:00.000Z'),
            },
            'frozen',
          );
          store.set(
            'frozen:lastVerify',
            { status: 'passed', measuredAt: '2026-09-02T10:30:00.000Z' },
            'frozen',
          );
          expect(await lastVerifies()).toEqual([]);
        });
      });
    });

    describe('audit trail', () => {
      it('records a load once, counted per object from the mapping it persisted', async () => {
        const { config, sasDir } = writeDataset();
        const store = wire(config);
        loaderLoad.mockImplementation(
          async (options: { onGuardDecision?: (d: string) => void }) => {
            options.onGuardDecision?.('allowed');
            // What the loader persists: this run's reference ids, and their real ids.
            fs.writeFileSync(
              path.join(sasDir, 'referenceid-mapping.org-2.json'),
              JSON.stringify({
                version: 1,
                orgId: 'org-2',
                updatedAt: '2026-09-02T00:00:00.000Z',
                mapping: { A1: '001000000000001AAA', A2: '001000000000002AAA' },
              }),
            );
            return report();
          },
        );

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2', reload: true }));

        const { entries } = new AuditTrailStore(store).list();
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
          action: 'frozen_load',
          module: 'frozen',
          orgId: 'org-2',
          outcome: 'partial',
          guard: 'allowed',
          objects: [
            { objectApiName: 'Account', created: 1, updated: 0, deleted: 0, failed: 0 },
            { objectApiName: 'Contact', created: 0, updated: 0, deleted: 0, failed: 1 },
            { objectApiName: 'Case', created: 0, updated: 0, deleted: 3, failed: 0 },
          ],
        });
        const lineage = new LineageStore(store).get(entries[0].operationId);
        expect(lineage?.nodes[0]).toMatchObject({ origin: 'dataset', label: '1.2.0' });
        // Inserted and reused alike, as the mapping holds them; the contact has none.
        expect(
          lineage?.nodes.filter((n) => n.type === 'object').map((n) => [n.label, n.recordCount]),
        ).toEqual([['Account', 2]]);
        const stored = JSON.stringify([store.get('audit:trail'), store.get('lineage:runs')]);
        expect(stored).not.toContain('001000000000001AAA');
      });

      it('records a load the guard refused before any batch as stopped', async () => {
        const { config } = writeDataset();
        const store = wire(config);
        loaderLoad.mockImplementation(
          async (options: { onGuardDecision?: (d: string) => void }) => {
            options.onGuardDecision?.('refused');
            throw new Error('Production guard refused delete on Case: delete is not allowed');
          },
        );

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({ outcome: 'stopped', guard: 'refused', objects: [] }),
        ]);
      });

      it('records a load its configuration refused before it wrote as stopped, no run of any window, and says it wrote nothing', async () => {
        // Recorded failed, it was a load that wrote for the sweep of another
        // sas's load into the org, which then refused --sweep-untied for it.
        const { config } = writeDataset();
        const store = wire(config);
        loaderLoad.mockRejectedValue(
          new LoadConfigError(
            'The dataset leaves 1 required field(s) empty that the configuration does not ' +
              'cover. Nothing was written.',
            ['requiredFieldDefaults["Account.Name"]: a value for this required field'],
          ),
        );

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        const entries = new AuditTrailStore(store).list().entries;
        expect(entries).toEqual([
          expect.objectContaining({
            outcome: 'stopped',
            objects: [],
            // Unmarked with its sas and its span: no sweep reads it as a run of its window.
            details: { code: 'LOAD_CONFIG' },
          }),
        ]);
        expect(auditedLoadsOf(entries)).toEqual([]);
        expect(posted(deps, 'frozen:load:error')[0]?.payload).toMatchObject({
          code: 'LOAD_CONFIG',
          written: 0,
        });
      });

      it('records a load refused after a batch went through as failed', async () => {
        const { config } = writeDataset();
        const store = wire(config);
        loaderLoad.mockImplementation(
          async (options: { onGuardDecision?: (d: string) => void }) => {
            options.onGuardDecision?.('confirmed');
            options.onGuardDecision?.('declined');
            throw new Error('Production guard refused insert on Contact: confirmation declined');
          },
        );

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({ outcome: 'failure', guard: 'declined' }),
        ]);
      });

      it('records a load that failed after writing with what it wrote, and says why and what it left', async () => {
        // Recorded with nothing, the trail said such a load wrote nothing,
        // and the page heard the code of an unknown load error.
        const { config } = writeDataset();
        const store = wire(config);
        loaderLoad.mockImplementation(
          async (options: { onGuardDecision?: (d: string) => void }) => {
            options.onGuardDecision?.('allowed');
            options.onGuardDecision?.('refused');
            throw new FrozenLoadFailedError(
              new LoadGuardError(
                'guard-refused',
                'Production guard refused insert on Contact: not on this org',
              ),
              {
                perObject: [
                  {
                    objectApiName: 'Account',
                    fromFiles: 2,
                    inserted: 2,
                    reused: 0,
                    skippedDuplicates: [],
                    failed: [],
                  },
                ],
                placeholders: [],
                purge: { deleted: {}, deactivated: {}, failures: [] },
              },
            );
          },
        );

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'failure',
            guard: 'refused',
            objects: [expect.objectContaining({ objectApiName: 'Account', created: 2 })],
          }),
        ]);
        const [error] = posted(deps, 'frozen:load:error');
        expect(error.payload.code).toBe('GUARD_REFUSED');
        expect(String(error.payload.message)).toContain(
          'The load failed after it had created 2 record(s) (Account: 2).',
        );
      });

      it('records a load its own journal stopped under the code that names why, and says so on its error', async () => {
        const { config } = writeDataset();
        const store = wire(config);
        loaderLoad.mockImplementation(
          async (options: { onGuardDecision?: (d: string) => void }) => {
            options.onGuardDecision?.('allowed');
            throw new FrozenLoadFailedError(
              new LoadLineRefusedError('Contact', 200, 'ENOSPC: no space left on device, write'),
              {
                perObject: [
                  {
                    objectApiName: 'Account',
                    fromFiles: 2,
                    inserted: 2,
                    reused: 0,
                    skippedDuplicates: [],
                    failed: [],
                  },
                ],
                placeholders: [],
                purge: { deleted: {}, deactivated: {}, failures: [] },
              },
            );
          },
        );

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        const [entry] = new AuditTrailStore(store).list().entries;
        expect(entry).toMatchObject({
          outcome: 'failure',
          details: { code: 'RUN_FILE_UNWRITTEN', startedAt: expect.any(String) },
        });
        expect(posted(deps, 'frozen:load:error')[0]?.payload).toMatchObject({
          code: 'RUN_FILE_UNWRITTEN',
          message: expect.stringContaining('(ENOSPC: no space left on device, write)'),
        });
      });

      it('says what a load left unnamed in the target, then whose session it was, when the org ends the session part way', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderLoad.mockImplementation(async () => {
          noteRefusedSession({ org: 'org-2', alias: 'DEV', renewal: 'Reconnect it.' });
          throw new FrozenLoadFailedError(
            Object.assign(new Error('Session expired or invalid'), {
              name: 'INVALID_SESSION_ID',
              errorCode: 'INVALID_SESSION_ID',
            }),
            {
              perObject: [
                {
                  objectApiName: 'Account',
                  fromFiles: 2,
                  inserted: 2,
                  reused: 0,
                  skippedDuplicates: [],
                  failed: [],
                },
              ],
              placeholders: [],
              purge: { deleted: {}, deactivated: {}, failures: [] },
            },
            'ENOSPC: no space left on device',
          );
        });

        try {
          await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));
        } finally {
          forgetRefusedSessions();
        }

        expect(posted(deps, 'frozen:load:error')[0]?.payload).toMatchObject({
          code: 'LOAD_ERROR',
          orgId: 'org-2',
          sessionEnded: true,
          message:
            'INVALID_SESSION_ID: Session expired or invalid\nThe load failed after it had ' +
            'created 2 record(s) (Account: 2). The mapping could not be written, and nothing ' +
            'names what it created — no removal or reload will find it: ENOSPC: no space left ' +
            'on device. The session with "DEV" expired while it was used. Reconnect it.',
        });
      });

      it('ends a load the cancel stopped as aborted, recorded with what it wrote', async () => {
        // The load was handed no cancel: once started, it ran to its end.
        const { config } = writeDataset();
        const store = wire(config);
        const registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
        let handed: AbortSignal | undefined;
        loaderLoad.mockImplementation(async (options: { signal?: AbortSignal }) => {
          handed = options.signal;
          // What execution:abort does with the id the load is listed under.
          registry.abort(registry.getRunning()[0].operationId);
          throw new FrozenLoadCancelledError({
            perObject: [
              {
                objectApiName: 'Account',
                fromFiles: 2,
                inserted: 2,
                reused: 0,
                skippedDuplicates: [],
                failed: [],
              },
            ],
            placeholders: [],
            purge: { deleted: {}, deactivated: {}, failures: [] },
          });
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(handed?.aborted).toBe(true);
        const [ended] = posted(deps, 'operation:completed');
        expect(ended.payload.result).toEqual({ aborted: true });
        expect(registry.get(String(ended.payload.operationId))?.status).toBe('aborted');
        // The page's request is settled, with a code it shows as it is, and
        // words the panel and the command line both print: what the load
        // left, and that a removal takes it back without loading again.
        // With the records it wrote, which the panel says in its own words.
        expect(posted(deps, 'frozen:load:error')[0].payload).toMatchObject({
          code: 'LOAD_CANCELLED',
          message:
            'The load was cancelled after it had created 2 record(s) (Account: 2). What it ' +
            'created is kept in the mapping: a removal deletes it, and a reload deletes it or ' +
            'finds it again.',
          written: 2,
        });
        expect(posted(deps, 'frozen:load:response')).toEqual([]);
        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'cancelled',
            objects: [expect.objectContaining({ objectApiName: 'Account', created: 2 })],
          }),
        ]);
      });

      it('hands the panel, with the error of a load a cancel or a failure stopped, what it sent again for a lock before it', async () => {
        // No report follows such a load: what met the lock before it stopped
        // was in the writer's log alone.
        const { config } = writeDataset();
        wire(config);
        const written = {
          perObject: [
            {
              objectApiName: 'Contact',
              fromFiles: 4,
              inserted: 4,
              reused: 0,
              skippedDuplicates: [],
              failed: [],
              sentAgainForALock: { rows: 2, written: 2, stillLocked: 0 },
            },
          ],
          placeholders: [],
          purge: { deleted: {}, deactivated: {}, failures: [] },
          sentAgainForALock: [
            {
              objectApiName: 'Account',
              write: 'placeholder' as const,
              rows: 1,
              written: 1,
              stillLocked: 0,
            },
            {
              objectApiName: 'Order',
              write: 'update' as const,
              rows: 1,
              written: 0,
              stillLocked: 1,
            },
          ],
        };
        loaderLoad.mockImplementationOnce(async () => {
          throw new FrozenLoadCancelledError(written);
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        const said = [
          { objectApiName: 'Contact', write: 'insert', rows: 2, written: 2, stillLocked: 0 },
          ...written.sentAgainForALock,
        ];
        expect(posted(deps, 'frozen:load:error')[0].payload).toMatchObject({
          code: 'LOAD_CANCELLED',
          sentAgainForALock: said,
        });

        vi.mocked(deps.broker.postToWebview).mockClear();
        loaderLoad.mockImplementationOnce(async () => {
          throw new FrozenLoadFailedError(new Error('the target went away'), written);
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(posted(deps, 'frozen:load:error')[0].payload.sentAgainForALock).toEqual(said);
      });

      it('hands the panel, with the error of a load a cancel or a failure stopped, what it wrote per object before it', async () => {
        // No report follows such a load: what it created per object was in
        // its English message alone, and the panel said its count.
        const { config } = writeDataset();
        wire(config);
        const written = {
          perObject: [
            {
              objectApiName: 'Account',
              fromFiles: 3,
              inserted: 2,
              reused: 0,
              skippedDuplicates: [],
              failed: [{ referenceId: 'A3', errors: ['REQUIRED_FIELD_MISSING: Name'] }],
            },
            {
              objectApiName: 'Contact',
              fromFiles: 1,
              inserted: 0,
              reused: 1,
              skippedDuplicates: [],
              failed: [],
            },
          ],
          placeholders: [
            {
              objectApiName: 'Case',
              field: 'AccountId',
              placeholderObjectApiName: 'Account',
              placeholderId: '001000000000001AAA',
              affectedRecords: 1,
            },
          ],
          purge: { deleted: { Opportunity: 3 }, deactivated: { Product2: 1 }, failures: [] },
        } as unknown as ConstructorParameters<typeof FrozenLoadCancelledError>[0];
        const said = [
          {
            objectApiName: 'Account',
            inserted: 2,
            placeholders: 1,
            failed: 1,
            deleted: 0,
            deactivated: 0,
          },
          {
            objectApiName: 'Opportunity',
            inserted: 0,
            placeholders: 0,
            failed: 0,
            deleted: 3,
            deactivated: 0,
          },
          {
            objectApiName: 'Product2',
            inserted: 0,
            placeholders: 0,
            failed: 0,
            deleted: 0,
            deactivated: 1,
          },
        ];
        loaderLoad.mockImplementationOnce(async () => {
          throw new FrozenLoadCancelledError(written);
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(posted(deps, 'frozen:load:error')[0].payload).toMatchObject({
          code: 'LOAD_CANCELLED',
          writtenPerObject: said,
        });

        vi.mocked(deps.broker.postToWebview).mockClear();
        loaderLoad.mockImplementationOnce(async () => {
          throw new FrozenLoadFailedError(new Error('the target went away'), written);
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(posted(deps, 'frozen:load:error')[0].payload.writtenPerObject).toEqual(said);
      });

      it('hands the panel nothing sent again for a lock when nothing met it', async () => {
        const { config } = writeDataset();
        wire(config);
        loaderLoad.mockImplementation(async () => {
          throw new FrozenLoadCancelledError({
            perObject: [],
            placeholders: [],
            purge: { deleted: {}, deactivated: {}, failures: [] },
          });
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(posted(deps, 'frozen:load:error')[0].payload).not.toHaveProperty(
          'sentAgainForALock',
        );
      });

      it('records, of an object the cancel cut short, what it wrote, what failed and what the cancel kept back', async () => {
        // Recorded with what it inserted and what failed alone, the entry
        // said nothing of the rows the cancel kept from the target.
        const { config } = writeDataset();
        const store = wire(config);
        loaderLoad.mockImplementation(async () => {
          throw new FrozenLoadCancelledError({
            perObject: [
              {
                objectApiName: 'Account',
                fromFiles: 2,
                inserted: 1,
                reused: 0,
                skippedDuplicates: [],
                failed: [],
                notInserted: 1,
              },
            ],
            placeholders: [],
            purge: { deleted: {}, deactivated: {}, failures: [] },
          });
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'cancelled',
            objects: [
              {
                objectApiName: 'Account',
                created: 1,
                updated: 0,
                deleted: 0,
                failed: 0,
                notSent: 1,
              },
            ],
          }),
        ]);
      });

      it('counts apart, among the records it inserted, those written again without a field the org refused', async () => {
        // In the target, each short of a value the dataset held: counted as
        // created alone, the trail could not tell them from the others.
        const { config } = writeDataset();
        const store = wire(config);
        loaderLoad.mockImplementation(async () => ({
          ...report(),
          status: 'completed',
          perObject: [
            {
              objectApiName: 'Account',
              fromFiles: 2,
              inserted: 2,
              reused: 0,
              skippedDuplicates: [],
              failed: [],
              writtenWithoutFields: {
                rows: 1,
                fields: [
                  {
                    field: 'Tier__c',
                    refusedBy: 'restricted-picklist',
                    reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value',
                    rows: 1,
                  },
                ],
              },
            },
          ],
          purge: { deleted: {}, deactivated: {}, failures: [] },
        }));

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        expect(new AuditTrailStore(store).list().entries).toEqual([
          expect.objectContaining({
            outcome: 'success',
            objects: [
              {
                objectApiName: 'Account',
                created: 2,
                updated: 0,
                deleted: 0,
                failed: 0,
                writtenWithoutFields: 1,
              },
            ],
          }),
        ]);
        // And the Load tab hears which field, what refused it, and how many.
        expect(
          (posted(deps, 'frozen:load:response')[0].payload.report as FrozenLoadReportInfo)
            .perObject[0].writtenWithoutFields,
        ).toEqual({
          rows: 1,
          fields: [
            {
              field: 'Tier__c',
              refusedBy: 'restricted-picklist',
              reason: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value',
              rows: 1,
            },
          ],
        });
      });

      describe('a load the cancel stopped before it wrote', () => {
        /** A reload the cancel stops as the loader stops it, with what it had done by then. */
        async function cancelledReload(
          written: ConstructorParameters<typeof FrozenLoadCancelledError>[0],
          auditLogging = true,
        ): Promise<ConfigStore> {
          const { config } = writeDataset();
          const store = wire(config);
          deps.services = {
            getSandforgeSetting: <T>(key: string, fallback: T): T =>
              key === 'safety.auditLogging' ? (auditLogging as T) : fallback,
          } as unknown as HandlerDeps['services'];
          const registry = new BackgroundOperationRegistry();
          handler.setRegistry(registry);
          loaderLoad.mockImplementation(async () => {
            registry.abort(registry.getRunning()[0].operationId);
            throw new FrozenLoadCancelledError(written, false);
          });
          await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2', reload: true }));
          return store;
        }

        const nothing = { deleted: {}, deactivated: {}, failures: [] };

        it('is recorded as stopped, under the code the page heard', async () => {
          // Recorded as partial, the trail said a load that wrote nothing had
          // put part of the dataset in the target.
          const store = await cancelledReload({ perObject: [], placeholders: [], purge: nothing });

          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({
              action: 'frozen_load',
              outcome: 'stopped',
              objects: [],
              details: { code: 'LOAD_CANCELLED' },
            }),
          ]);
          expect(posted(deps, 'frozen:load:error')[0].payload).toMatchObject({
            code: 'LOAD_CANCELLED',
          });
        });

        it('is recorded as stopped when it had only found records the target already held', async () => {
          // What a reload finds again is linked, not written, and a load that
          // wrote nothing keeps no mapping of its own: nothing of it stays.
          const store = await cancelledReload({
            perObject: [
              {
                objectApiName: 'Account',
                fromFiles: 2,
                inserted: 0,
                reused: 2,
                skippedDuplicates: [],
                failed: [],
              },
            ],
            placeholders: [],
            purge: nothing,
          });

          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({ outcome: 'stopped', details: { code: 'LOAD_CANCELLED' } }),
          ]);
        });

        it('is recorded even when Production Guard decisions are not kept: the cancel is no decision of the guard', async () => {
          const store = await cancelledReload(
            { perObject: [], placeholders: [], purge: nothing },
            false,
          );

          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({ outcome: 'stopped', details: { code: 'LOAD_CANCELLED' } }),
          ]);
        });

        it('is recorded as cancelled, not failed, when the target refused every record its purge sent', async () => {
          // The purge's deletes are writes too: refused, they left nothing
          // purged. The user stopped the load: its counts say what was refused.
          const store = await cancelledReload({
            perObject: [],
            placeholders: [],
            purge: {
              deleted: {},
              deactivated: {},
              failures: [
                {
                  objectApiName: 'Case',
                  recordId: '500000000000001AAA',
                  errors: ['DELETE_FAILED: Your attempt to delete this record failed'],
                },
              ],
            },
          });

          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({
              outcome: 'cancelled',
              objects: [expect.objectContaining({ objectApiName: 'Case', deleted: 0, failed: 1 })],
              // No code of a stop: the mark of its sas alone, a run of the window.
              details: { sas: expect.stringMatching(/^sha256:/), startedAt: expect.any(String) },
            }),
          ]);
        });

        it('is recorded as cancelled once its purge deleted a record', async () => {
          const store = await cancelledReload({
            perObject: [],
            placeholders: [],
            purge: { deleted: { Case: 2 }, deactivated: {}, failures: [] },
          });

          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({
              outcome: 'cancelled',
              objects: [expect.objectContaining({ objectApiName: 'Case', deleted: 2 })],
              details: { sas: expect.stringMatching(/^sha256:/), startedAt: expect.any(String) },
            }),
          ]);
        });
      });

      describe('its end, in Live Operations and the recent operations', () => {
        let tracker: LiveOperationTracker;
        let registry: BackgroundOperationRegistry;

        /** Wire a load into a dataset, with the tracker and the registry the extension injects. */
        function wireListed(): void {
          const { config } = writeDataset();
          wire(config);
          tracker = new LiveOperationTracker();
          handler.setLiveOperationTracker(tracker);
          registry = new BackgroundOperationRegistry();
          handler.setRegistry(registry);
        }

        afterEach(() => {
          tracker.dispose();
        });

        const load = (): Promise<boolean> =>
          handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2', reload: true }));

        it('lists a load while it runs, under the id its Cancel reaches it by, and ends it completed', async () => {
          wireListed();
          let listed: LiveOperation[] = [];
          let running: string[] = [];
          loaderLoad.mockImplementation(
            async (options: { onProgress?: (e: Record<string, unknown>) => void }) => {
              options.onProgress?.({ phase: 'insert', progress: 40, message: 'Inserting Account' });
              listed = tracker.getAll().map((op) => ({ ...op }));
              running = registry.getRunning().map((op) => op.operationId);
              return { ...report(), status: 'completed' };
            },
          );

          await load();

          expect(listed).toEqual([
            expect.objectContaining({
              module: 'frozen',
              status: 'running',
              percentage: 40,
              currentStep: 'Inserting Account',
            }),
          ]);
          expect(running).toEqual([listed[0].operationId]);
          expect(tracker.get(listed[0].operationId)?.status).toBe('completed');
          // One end, the completion: the verification chained after it posts none.
          expect(posted(deps, 'operation:completed')).toHaveLength(1);
          expect(posted(deps, 'operation:failed')).toEqual([]);
        });

        it('ends a load the org refused records of as partial, not completed', async () => {
          // Listed completed, Live Operations drew a green success over a
          // load whose report said the contact had been refused.
          wireListed();
          loaderLoad.mockResolvedValue(report());

          await load();

          expect(tracker.getAll()).toEqual([
            expect.objectContaining({ status: 'partial', atEnd: { records: 6 } }),
          ]);
          expect(posted(deps, 'operation:completed').at(-1)?.payload).toMatchObject({
            result: { status: 'completed-with-errors' },
          });
        });

        it('ends partial a load that wrote all it was to and that its verification failed, then posts the verdict', async () => {
          // Run for real, the platform deleted two products the load had just
          // written: the load said completed, exit 0, and only the verdict
          // posted after it said FAILED.
          wireListed();
          const store = deps.configStore as ConfigStore;
          loaderLoad.mockResolvedValue({ ...report(), status: 'completed' });
          const verify = vi.spyOn(PostLoadVerifier.prototype, 'verify').mockResolvedValue({
            status: 'failed',
            checks: [
              {
                name: 'counts',
                passed: false,
                detail: 'Count mismatches — OpportunityLineItem: expected 2, got 0',
              },
            ],
            attempts: 2,
            objects: [],
            measuredAt: '2026-09-02T12:00:00.000Z',
          });
          onTestFinished(() => verify.mockRestore());

          await load();

          const types = vi
            .mocked(deps.broker.postToWebview)
            .mock.calls.map(([m]) => (m as { type: string }).type)
            .filter((type) => type !== 'frozen:load:progress');
          expect(types.slice(-3)).toEqual([
            'frozen:load:response',
            'operation:completed',
            'frozen:verify:result',
          ]);
          expect(posted(deps, 'frozen:load:response')[0]?.payload.report).toMatchObject({
            status: 'partial',
            verification: 'failed',
          });
          expect(posted(deps, 'operation:completed').at(-1)?.payload).toMatchObject({
            result: { status: 'partial' },
          });
          expect(tracker.getAll()).toEqual([expect.objectContaining({ status: 'partial' })]);
          expect(new AuditTrailStore(store).list().entries).toEqual([
            expect.objectContaining({ action: 'frozen_load', outcome: 'partial' }),
          ]);
          expect(store.get<{ status: string }>('frozen:lastRun')?.status).toBe('partial');
        });

        it('keeps a load completed that its verification passed', async () => {
          wireListed();
          loaderLoad.mockResolvedValue({ ...report(), status: 'completed' });
          const verify = vi.spyOn(PostLoadVerifier.prototype, 'verify').mockResolvedValue({
            status: 'passed',
            checks: [],
            attempts: 2,
            objects: [],
            measuredAt: '2026-09-02T12:00:00.000Z',
          });
          onTestFinished(() => verify.mockRestore());

          await load();

          const answer = posted(deps, 'frozen:load:response')[0]?.payload.report;
          expect(answer).toMatchObject({ status: 'completed' });
          expect(answer).not.toHaveProperty('verification');
          expect(tracker.getAll()).toEqual([expect.objectContaining({ status: 'completed' })]);
        });

        it('ends a load that failed as failed, and still shows its one error', async () => {
          wireListed();
          loaderLoad.mockRejectedValue(new Error('INVALID_SESSION_ID: Session expired or invalid'));

          await load();

          const [started] = posted(deps, 'operation:started');
          expect(posted(deps, 'operation:failed')).toEqual([
            expect.objectContaining({
              payload: expect.objectContaining({
                operationId: started.payload.operationId,
                error: 'INVALID_SESSION_ID: Session expired or invalid',
              }),
            }),
          ]);
          expect(posted(deps, 'operation:completed')).toEqual([]);
          expect(posted(deps, 'frozen:load:error')).toHaveLength(1);
          expect(tracker.getAll()).toEqual([
            expect.objectContaining({
              status: 'failed',
              error: 'INVALID_SESSION_ID: Session expired or invalid',
            }),
          ]);
        });

        it('runs under the id of the request that started it, which the Load tab cancels it by', async () => {
          // Minted by the handler, the id was one the page never saw: the
          // Load tab could not stop the load it had started.
          wireListed();
          const msg = buildMsg('frozen:load', { targetOrgId: 'org-2', reload: true });
          let running: string[] = [];
          let signal: AbortSignal | undefined;
          loaderLoad.mockImplementation(async (options: { signal?: AbortSignal }) => {
            running = registry.getRunning().map((op) => op.operationId);
            signal = options.signal;
            // What the page's Cancel sends: execution:abort with the request's id.
            await new ExecutionHandler(deps, registry).handle(
              buildMsg('execution:abort', { operationId: msg.id }),
            );
            throw new FrozenLoadCancelledError({
              perObject: [],
              placeholders: [],
              purge: { deleted: {}, deactivated: {}, failures: [] },
            });
          });

          await handler.handle(msg);

          expect(running).toEqual([msg.id]);
          expect(signal?.aborted).toBe(true);
          expect(posted(deps, 'execution:abort:response')[0]?.payload).toMatchObject({
            success: true,
            operationId: msg.id,
          });
          expect(posted(deps, 'operation:started')[0]?.payload.operationId).toBe(msg.id);
          expect(tracker.get(msg.id)?.status).toBe('cancelled');
        });

        it('takes a cancel sent before the load is listed — while a reload reads what it replaces — and writes nothing', async () => {
          // The page's Cancel, or the command line's Ctrl-C, came while the
          // reload read what a removal of the loads before it would do, before
          // the load was listed: answered "Operation not found", the load
          // then wrote all the same.
          wireListed();
          const msg = buildMsg('frozen:load', { targetOrgId: 'org-2', reload: true });
          type Replaces = { replaceRefusal: (...args: unknown[]) => Promise<unknown> };
          const replaces = (FrozenDatasetHandler.prototype as unknown as Replaces).replaceRefusal;
          vi.spyOn(
            FrozenDatasetHandler.prototype as unknown as Replaces,
            'replaceRefusal',
          ).mockImplementation(async function (this: unknown, ...args: unknown[]) {
            await new ExecutionHandler(deps, registry).handle(
              buildMsg('execution:abort', { operationId: msg.id }),
            );
            return replaces.apply(this, args);
          });

          loaderLoad.mockImplementation(async () => report());

          await handler.handle(msg);

          expect(loaderLoad).not.toHaveBeenCalled();
          expect(posted(deps, 'execution:abort:response')[0]?.payload).toMatchObject({
            success: true,
            operationId: msg.id,
          });
          expect(posted(deps, 'frozen:load:error')[0]?.payload).toMatchObject({
            code: 'LOAD_CANCELLED',
            written: 0,
            message:
              'The load was cancelled before it created or deleted a record: the mapping is left ' +
              'as it was.',
          });
          expect(tracker.get(msg.id)?.status).toBe('cancelled');
          expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([
            expect.objectContaining({
              outcome: 'stopped',
              details: expect.objectContaining({ code: 'LOAD_CANCELLED' }),
            }),
          ]);
        });

        it('takes a cancel sent as it reads the target, before its first write, and hands the loader nothing', async () => {
          // Listed, a load its Cancel reached while it read what the target
          // runs went on through its gates and was handed to the loader.
          wireListed();
          loaderLoad.mockImplementation(async () => report());
          handler.setTargetAutomation({
            read: vi.fn(async () => {
              registry.abort(registry.getRunning()[0].operationId);
              return {
                objectsRead: [],
                objects: [],
                bypassGrants: [],
                unread: [],
                conditionsNotRead: 0,
                conditionsBound: 25,
                requests: 0,
              };
            }),
          });

          await load();

          expect(loaderLoad).not.toHaveBeenCalled();
          expect(posted(deps, 'frozen:load:error')[0]?.payload).toMatchObject({
            code: 'LOAD_CANCELLED',
            written: 0,
          });
          expect(tracker.getAll()).toEqual([expect.objectContaining({ status: 'cancelled' })]);
        });

        it('ends a load a cancel stopped as cancelled', async () => {
          wireListed();
          loaderLoad.mockImplementation(async () => {
            registry.abort(registry.getRunning()[0].operationId);
            throw new FrozenLoadCancelledError({
              perObject: [
                {
                  objectApiName: 'Account',
                  fromFiles: 5,
                  inserted: 3,
                  reused: 0,
                  skippedDuplicates: [],
                  failed: [],
                },
              ],
              placeholders: [],
              purge: { deleted: {}, deactivated: {}, failures: [] },
            });
          });

          await load();

          expect(tracker.getAll()).toEqual([
            expect.objectContaining({ status: 'cancelled', atEnd: { records: 3 } }),
          ]);
        });
      });
    });

    describe('its progress, as the Load tab lists it', () => {
      it("posts every object's closing line, however soon the next one follows", async () => {
        // Posted at most ten times a second, the throttle kept only the last
        // event it held: an object's closing line was dropped whenever the
        // next came within the interval, and the Load tab never listed it.
        const { config } = writeDataset();
        wire(config);
        loaderLoad.mockImplementation(
          async (options: { onProgress?: (e: Record<string, unknown>) => void }) => {
            const emit = (phase: string, status: string, message: string, objectName?: string) =>
              options.onProgress?.({ phase, status, progress: 50, message, objectName });
            emit('insert', 'started', 'Inserting records');
            emit('insert', 'done', 'Account: 2 inserted, 0 failed', 'Account');
            emit('insert', 'error', 'Contact: 0 inserted, 1 failed', 'Contact');
            emit('insert', 'done', 'Case: 3 inserted, 0 failed', 'Case');
            emit('pass2', 'started', 'Patching cycle FKs');
            emit('pass2', 'done', 'Pass 2: 1 resolved, 0 unresolved');
            return report();
          },
        );

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        // The start the throttle held back goes before the line that ends its step.
        expect(
          posted(deps, 'frozen:load:progress')
            .map((m) => m.payload as { phase: string; message: string })
            .filter((e) => e.phase !== 'verify')
            .map((e) => e.message),
        ).toEqual([
          'Inserting records',
          'Account: 2 inserted, 0 failed',
          'Contact: 0 inserted, 1 failed',
          'Case: 3 inserted, 0 failed',
          'Patching cycle FKs',
          'Pass 2: 1 resolved, 0 unresolved',
        ]);
      });
    });

    describe('the target, as the loader reads it', () => {
      it('says which objects the target takes no insert of', async () => {
        // The loader leaves such an object out by its describe. Dropped on the
        // way, it read every object as insertable, and sent a quote's error
        // log for the target to refuse.
        const { config } = writeDataset();
        wire(config);
        vi.mocked(getJsforceConnection).mockResolvedValue({
          describe: async (name: string) => ({
            name,
            createable: name !== 'RevenueTransactionErrorLog',
            fields: [],
            recordTypeInfos: [],
          }),
        } as never);
        loaderLoad.mockImplementation(async () => report());

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        const [{ orgAccess }] = vi.mocked(FrozenDatasetLoader).mock.calls[0];
        await expect(orgAccess.describe('org-2', 'RevenueTransactionErrorLog')).resolves.toEqual(
          expect.objectContaining({ createable: false }),
        );
        await expect(orgAccess.describe('org-2', 'Account')).resolves.toEqual(
          expect.objectContaining({ createable: true }),
        );
      });

      it('says which fields no update can set', async () => {
        // The loader gives a relation it linked to a flag its row carried only
        // where the target lets an update set it.
        const { config } = writeDataset();
        wire(config);
        vi.mocked(getJsforceConnection).mockResolvedValue({
          describe: async (name: string) => ({
            name,
            createable: true,
            fields: [
              { name: 'IsWhat', type: 'boolean', createable: true, updateable: false },
              { name: 'IsInvitee', type: 'boolean', createable: true, updateable: true },
            ],
            recordTypeInfos: [],
          }),
        } as never);
        loaderLoad.mockImplementation(async () => report());

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        const [{ orgAccess }] = vi.mocked(FrozenDatasetLoader).mock.calls[0];
        const described = await orgAccess.describe('org-2', 'EventRelation');
        expect(described.fields.map((f) => [f.name, f.updateable])).toEqual([
          ['IsWhat', false],
          ['IsInvitee', true],
        ]);
      });

      it("says which fields the target keeps unique, and which is the object's name", async () => {
        // What tells a declared default to give each record a value of its own.
        const { config } = writeDataset();
        wire(config);
        vi.mocked(getJsforceConnection).mockResolvedValue({
          describe: async (name: string) => ({
            name,
            createable: true,
            fields: [
              { name: 'Code__c', type: 'string', createable: true, unique: true },
              { name: 'Name', type: 'string', createable: true, nameField: true },
              { name: 'Rating__c', type: 'string', createable: true },
            ],
            recordTypeInfos: [],
          }),
        } as never);
        loaderLoad.mockImplementation(async () => report());

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2' }));

        const [{ orgAccess }] = vi.mocked(FrozenDatasetLoader).mock.calls[0];
        const described = await orgAccess.describe('org-2', 'ServiceTerritory');
        expect(described.fields.map((f) => [f.name, f.unique, f.nameField])).toEqual([
          ['Code__c', true, false],
          ['Name', false, true],
          ['Rating__c', false, false],
        ]);
      });

      it('says which lookups the target filters, as its describe answers them', async () => {
        // What a preview names and cannot check: the trap org's filter on the
        // contacts' preferred account refused six records a dry run counted.
        // A field with no filter is answered `filteredLookupInfo: null`.
        const { config } = writeDataset();
        wire(config);
        vi.mocked(getJsforceConnection).mockResolvedValue({
          describe: async (name: string) => ({
            name,
            createable: true,
            fields: [
              {
                name: 'Preferred_Account__c',
                type: 'reference',
                createable: true,
                referenceTo: ['Account'],
                filteredLookupInfo: {
                  controllingFields: ['Type'],
                  dependent: false,
                  optionalFilter: false,
                },
              },
              {
                name: 'AccountId',
                type: 'reference',
                createable: true,
                referenceTo: ['Account'],
                filteredLookupInfo: null,
              },
            ],
            recordTypeInfos: [],
          }),
        } as never);
        loaderLoad.mockImplementation(async () => report());

        await handler.handle(
          buildMsg('frozen:load', { targetOrgId: 'org-2', acceptAutomation: true }),
        );

        const [{ orgAccess }] = vi.mocked(FrozenDatasetLoader).mock.calls[0];
        const described = await orgAccess.describe('org-2', 'Contact');
        expect(described.fields.map((f) => [f.name, f.lookupFilter])).toEqual([
          ['Preferred_Account__c', { optional: false }],
          ['AccountId', undefined],
        ]);
      });
    });

    describe('what a reload gives back as it stops', () => {
      it('is written through a writer the cancel does not stop, where the load writes through one it does', async () => {
        // The statuses a stopped reload's purge set to Draft are given back as
        // it stops. Through the load's own writer, the cancel that stopped the
        // reload stops that write too: none of it goes.
        const { config } = writeDataset();
        wire(config);
        // Sent in batches of two hundred, as a write under the Bulk API threshold is.
        deps.robustness = {
          ...DEFAULT_ROBUSTNESS_CONFIG,
          bulk: { ...DEFAULT_ROBUSTNESS_CONFIG.bulk, threshold: 10_000 },
        };
        const registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
        vi.mocked(getJsforceConnection).mockResolvedValue({
          sobject: () => ({
            update: async (batch: Array<{ Id: string }>) =>
              batch.map((record) => ({ id: record.Id, success: true, errors: [] })),
          }),
        } as never);
        const orders = Array.from({ length: 250 }, (_, i) => ({
          Id: `801${String(i).padStart(15, '0')}`,
          Status: 'ST002',
        }));
        let written: { writer: number; restoringWriter: number } | undefined;
        loaderLoad.mockImplementation(async () => {
          registry.abort(registry.getRunning()[0].operationId);
          const loaderDeps = vi.mocked(FrozenDatasetLoader).mock.calls.at(-1)?.[0];
          if (!loaderDeps?.restoringWriter) throw new Error('no writer to give statuses back');
          written = {
            writer: (await loaderDeps.writer.update('org-2', 'Order', orders)).length,
            restoringWriter: (await loaderDeps.restoringWriter.update('org-2', 'Order', orders))
              .length,
          };
          throw new FrozenLoadCancelledError({
            perObject: [],
            placeholders: [],
            purge: { deleted: {}, deactivated: {}, failures: [] },
          });
        });

        await handler.handle(buildMsg('frozen:load', { targetOrgId: 'org-2', reload: true }));

        expect(written).toEqual({ writer: 0, restoringWriter: 250 });
      });
    });
  });

  describe('frozen:verify', () => {
    it('fails with NO_LOAD when no load run was recorded', async () => {
      deps = createMockDeps(createMockConfig());
      handler = new FrozenDatasetHandler(deps);
      await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-2' }));
      const errors = posted(deps, 'frozen:verify:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('NO_LOAD');
    });

    describe('after the target was refreshed', () => {
      // `Organization.Id` as a sandbox answers it: before the refresh, when
      // the load wrote its records, and after it.
      const LOADED_INTO = '00DXX00000AbCdE2A1';
      const REFRESHED_TO = '00Dxx00000FgHiJ3B2';

      /** A config whose sas holds the mapping a load into `LOADED_INTO` wrote. */
      async function loadedConfig(): Promise<FrozenProjectConfig> {
        const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-refresh-'));
        tmpDirs.push(sasDir);
        await new SasReferenceIdMappingStore(sasDir, {
          orgId: 'org-2',
          organizationId: LOADED_INTO,
        }).persist(new Map([['Account-000001', '001XX00000AbCdEAAA']]));
        return { ...createMockConfig(), sasDir };
      }

      /** The target, answering its Organization row with `organizationId`. */
      function targetAnswering(organizationId: string): void {
        vi.mocked(getJsforceConnection).mockResolvedValue({
          query: async () => ({
            records: [{ attributes: { type: 'Organization' }, Id: organizationId }],
            done: true,
            totalSize: 1,
          }),
        } as never);
      }

      async function verifyAfterLoad(): Promise<Array<Record<string, unknown>>> {
        const config = await loadedConfig();
        deps = createMockDeps(config);
        deps.configStore.set('frozen:lastRun', {
          // The contract the load wrote beside its mapping, in the sas the
          // configuration names.
          contractPath: writeCountingContract(new SasPathGuard(), config.sasDir ?? '', {
            version: 1,
            orgId: 'org-2',
            datasetVersion: '1.0.0',
            writtenAt: '2026-09-01T08:00:00.000Z',
            objects: {},
          }),
          datasetDir: path.join(os.tmpdir(), 'sandforge-frozen-no-dataset'),
          manifestPath: '/nowhere/manifest.json',
          targetOrgId: 'org-2',
          status: 'success',
          at: '2026-09-01T08:00:00.000Z',
        });
        handler = new FrozenDatasetHandler(deps);
        await handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-2' }));
        return posted(deps, 'frozen:verify:error').map((error) => error.payload);
      }

      it('refuses to verify, and says why, instead of calling every record missing', async () => {
        targetAnswering(REFRESHED_TO);

        const [error] = await verifyAfterLoad();

        expect(error.code).toBe('TARGET_REFRESHED');
        expect(String(error.message)).toContain('refreshed after the last load');
      });

      it('goes on to verify a target that is still the org it was loaded into', async () => {
        targetAnswering(LOADED_INTO);

        const errors = await verifyAfterLoad();

        // Past the check, the verification reads what the load left in the
        // sas, which holds only its mapping: that is the failure, not a refresh.
        expect(errors.map((error) => error.code)).not.toContain('TARGET_REFRESHED');
      });
    });

    describe('after a load that stopped part way', () => {
      // Every load keeps its mapping, a cancelled or failed one included, and
      // only a load that ended writes a counting contract. Verified after a
      // cancel, the stopped load's records were counted against the contract
      // of the load before it, and the verdict written into the manifest.
      const ENDED_STARTED = '2026-09-24T10:00:00.000Z';
      const STOPPED_STARTED = '2026-09-24T11:00:00.000Z';

      /**
       * A sas holding what a load that ended wrote — its mapping, its
       * counting contract and the manifest of its dataset, verified once —
       * and the pointers the bridge kept of it.
       */
      async function endedLoad(): Promise<{ sasDir: string; manifestPath: string }> {
        const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-stopped-'));
        tmpDirs.push(sasDir);
        await new SasReferenceIdMappingStore(sasDir, { orgId: 'org-2' }).persist(
          new Map([['Account-000001', '001XX00000AbCdEAAA']]),
          {
            created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
            startedAt: new Date(ENDED_STARTED),
          },
        );
        const contractPath = writeCountingContract(new SasPathGuard(), sasDir, {
          version: 1,
          orgId: 'org-2',
          datasetVersion: '1.0.0',
          writtenAt: '2026-09-24T10:05:01.000Z',
          loadStartedAt: ENDED_STARTED,
          objects: {
            Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
          },
        });
        const datasetDir = path.join(sasDir, 'dataset');
        fs.mkdirSync(datasetDir, { recursive: true });
        const manifestPath = path.join(datasetDir, 'manifest.json');
        const manifest = buildFrozenManifest({
          version: '1.0.0',
          source: { orgId: '00D000000000001AAA', decisionDate: '2026-09-01' },
          saltFingerprint: '0123456789ab',
          rulesVersion: '1.0.0',
          volumetry: { budgetMax: 2500, measured: { Account: 1 }, measuredAt: ENDED_STARTED },
          nonReidentification: { passed: true, checks: [], author: 'qa', checkedAt: ENDED_STARTED },
          author: 'qa',
        });
        manifest.controls.dryRunLoad = {
          status: 'passed',
          at: '2026-09-24T10:06:00.000Z',
          detail: 'post-load check by sandforge: verdict=passed',
        };
        fs.writeFileSync(manifestPath, serializeManifest(manifest));
        deps = createMockDeps({ ...createMockConfig(), sasDir });
        deps.configStore.set('frozen:lastRun', {
          contractPath,
          datasetDir,
          manifestPath,
          targetOrgId: 'org-2',
          status: 'completed',
          at: '2026-09-24T10:05:02.000Z',
        });
        handler = new FrozenDatasetHandler(deps);
        return { sasDir, manifestPath };
      }

      /** A load cancelled after it wrote an account: its mapping, and no contract. */
      async function stoppedLoad(sasDir: string): Promise<void> {
        await new SasReferenceIdMappingStore(sasDir, { orgId: 'org-2' }).persist(
          new Map([['Account-000001', '001XX00000FgHiJAAA']]),
          {
            created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
            startedAt: new Date(STOPPED_STARTED),
            earlier: { settled: [] },
          },
        );
      }

      const verify = () => handler.handle(buildMsg('frozen:verify', { targetOrgId: 'org-2' }));

      it('refuses to judge its records by the contract of the load before, and says why', async () => {
        const { sasDir, manifestPath } = await endedLoad();
        await stoppedLoad(sasDir);
        const before = fs.readFileSync(manifestPath, 'utf8');
        // The org holds the stopped load's account: counted against the
        // contract of the load before, it passed.
        vi.mocked(getJsforceConnection).mockResolvedValue({
          query: async () => ({ records: [], done: true, totalSize: 1 }),
        } as never);

        await verify();

        const errors = posted(deps, 'frozen:verify:error');
        expect(errors.map((error) => error.payload.code)).toEqual(['LOAD_STOPPED']);
        // What to do, in words the panel and the command line both answer:
        // the reload, or the removal first. It said to load the dataset again,
        // and a load that is not a reload writes it beside what the stopped
        // load wrote.
        expect(String(errors[0].payload.message)).toBe(
          'The last load stopped part way — it was cancelled, or failed once it had written — ' +
            'and wrote no counting contract: the one in the sas counts an earlier load, and ' +
            'would judge this one by it. Reload the dataset, which deletes or finds again what ' +
            'the stopped load wrote, or delete what that load created before loading the dataset ' +
            'again; then verify. Loaded again without a reload, the dataset would go in beside ' +
            'what the stopped load wrote.',
        );
        expect(posted(deps, 'frozen:verify:result')).toEqual([]);
        // No verdict written anywhere.
        expect(fs.readFileSync(manifestPath, 'utf8')).toBe(before);
        expect(deps.configStore.get('frozen:lastVerifies')).toBeUndefined();
      });

      it('judges a load of the command line by the contract it wrote, which names a refreshed sandbox by the Id it answers with', async () => {
        const { sasDir } = await endedLoad();
        await stoppedLoad(sasDir);
        writeCountingContract(new SasPathGuard(), sasDir, {
          version: 1,
          orgId: '00D000000000002AAA',
          datasetVersion: '1.0.0',
          writtenAt: '2026-09-24T11:05:01.000Z',
          loadStartedAt: STOPPED_STARTED,
          objects: {
            Account: { fromFiles: 1, exclusionReasons: {}, excluded: 0, added: 0, expected: 1 },
          },
        });
        vi.mocked(getJsforceConnection).mockResolvedValue({
          query: async () => ({ records: [], done: true, totalSize: 1 }),
        } as never);

        await verify();

        expect(posted(deps, 'frozen:verify:error')).toEqual([]);
        expect(posted(deps, 'frozen:verify:result')).toHaveLength(1);
      });

      it('says the sas changed since the last load, not that the load stopped, when it did', async () => {
        // Pointed at another sas since, the verification read that sas's
        // mapping against the last load's contract, which is where the load's
        // sas was, and said the last load had stopped part way.
        const { sasDir } = await endedLoad();
        const other = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-other-'));
        tmpDirs.push(other);
        await stoppedLoad(other);
        deps.configStore.set('frozen:config', { ...createMockConfig(), sasDir: other });
        vi.mocked(getJsforceConnection).mockResolvedValue({
          query: async () => ({ records: [], done: true, totalSize: 1 }),
        } as never);

        await verify();

        const errors = posted(deps, 'frozen:verify:error');
        expect(errors.map((error) => error.payload.code)).toEqual(['SAS_CHANGED']);
        expect(String(errors[0].payload.message)).toContain(
          `The sas directory changed since the last load: its counting contract is in ${sasDir}, ` +
            `and the mapping read is the one in ${other}`,
        );
        // The folders, for the panel to say the same in its words.
        expect(errors[0].payload).toMatchObject({
          sasDir: other,
          loadSas: sasDir,
          sasMoved: true,
          contractThere: true,
        });
        expect(posted(deps, 'frozen:verify:result')).toEqual([]);
      });

      describe('with sasDir set to another sas since', () => {
        /** A new sas, which `sasDir` now names. */
        function pointedAtAnotherSas(): string {
          const other = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-other-'));
          tmpDirs.push(other);
          deps.configStore.set('frozen:config', { ...createMockConfig(), sasDir: other });
          return other;
        }

        /** The verification's one refusal, and whether it asked the target anything first. */
        async function refusal(): Promise<{ code: unknown; message: string; askedOrg: boolean }> {
          await verify();
          const errors = posted(deps, 'frozen:verify:error');
          expect(errors).toHaveLength(1);
          expect(posted(deps, 'frozen:verify:result')).toEqual([]);
          return {
            code: errors[0].payload.code,
            message: String(errors[0].payload.message),
            askedOrg: vi.mocked(getJsforceConnection).mock.calls.length > 0,
          };
        }

        it('says so before the other sas says its target was refreshed', async () => {
          // The other sas's mapping was written into an org the target no
          // longer is: the refusal blamed a refresh for what a folder change did.
          const { sasDir } = await endedLoad();
          const other = pointedAtAnotherSas();
          await new SasReferenceIdMappingStore(other, {
            orgId: 'org-2',
            organizationId: '00DXX00000AbCdE2A1',
          }).persist(new Map([['Account-000001', '001XX00000FgHiJAAA']]));
          vi.mocked(getJsforceConnection).mockResolvedValue({
            query: async () => ({
              records: [{ attributes: { type: 'Organization' }, Id: '00Dxx00000FgHiJ3B2' }],
              done: true,
              totalSize: 1,
            }),
          } as never);

          const { code, message, askedOrg } = await refusal();

          expect(code).toBe('SAS_CHANGED');
          expect(message).toContain(`its counting contract is in ${sasDir}`);
          expect(askedOrg).toBe(false);
        });

        it('says so before the other sas says its last load was removed', async () => {
          await endedLoad();
          const other = pointedAtAnotherSas();
          const store = new SasReferenceIdMappingStore(other, { orgId: 'org-2' });
          await store.persist(new Map([['Account-000001', '001XX00000FgHiJAAA']]), {
            created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
            startedAt: new Date(STOPPED_STARTED),
          });
          const endedAt = (await store.recorded())?.endedAt ?? '';
          await store.recordRemoval(endedAt, {
            gone: ['001XX00000FgHiJAAA'],
            stamps: {},
            mark: {
              removedAt: '2026-09-24T12:00:00.000Z',
              deleted: 1,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
            },
          });

          const { code, message } = await refusal();

          expect(code).toBe('SAS_CHANGED');
          expect(message).toContain(`the mapping read is the one in ${other}`);
        });

        it('says so before saying the other sas holds no mapping', async () => {
          await endedLoad();
          pointedAtAnotherSas();

          const { code } = await refusal();

          expect(code).toBe('SAS_CHANGED');
        });

        it('says the sas the load wrote to no longer holds its contract when the sas was moved there', async () => {
          // Moved rather than copied, the sas took the load's contract with it:
          // read where the load had written it, the contract was a file that
          // could not be found, and the verification failed on it.
          const { sasDir } = await endedLoad();
          const moved = path.join(
            fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-moved-')),
            'sas',
          );
          tmpDirs.push(path.dirname(moved));
          fs.renameSync(sasDir, moved);
          deps.configStore.set('frozen:config', { ...createMockConfig(), sasDir: moved });

          const { code, message, askedOrg } = await refusal();

          expect(code).toBe('SAS_CHANGED');
          expect(message).toContain(
            `The sas directory changed since the last load: the load wrote to ${sasDir}, which ` +
              `no longer holds its counting contract, and the mapping read is the one in ${moved}.`,
          );
          expect(message).not.toContain('ENOENT');
          expect(askedOrg).toBe(false);
        });
      });

      it('reads a contract gone from the sas the load wrote to as the sas having changed, not as a file error', async () => {
        const { sasDir } = await endedLoad();
        fs.rmSync(path.join(sasDir, 'counting-contract.org-2.json'));
        vi.mocked(getJsforceConnection).mockResolvedValue({
          query: async () => ({ records: [], done: true, totalSize: 1 }),
        } as never);

        await verify();

        const errors = posted(deps, 'frozen:verify:error');
        expect(errors.map((error) => error.payload.code)).toEqual(['SAS_CHANGED']);
        expect(String(errors[0].payload.message)).toContain(
          `${sasDir} no longer holds the counting contract the last load wrote there`,
        );
        expect(String(errors[0].payload.message)).not.toContain('ENOENT');
        expect(posted(deps, 'frozen:verify:result')).toEqual([]);
        // Told before the mapping of what the sas holds now is read against the target.
        expect(getJsforceConnection).not.toHaveBeenCalled();
      });

      it('goes on to verify the load its contract counts', async () => {
        await endedLoad();
        vi.mocked(getJsforceConnection).mockRejectedValue(
          new Error('the verification reached the org'),
        );

        await verify();

        // Past the check, the verification counts the load's records in the
        // org, which this test does not answer: that is the failure.
        const errors = posted(deps, 'frozen:verify:error');
        expect(errors.map((error) => error.payload.code)).toEqual(['VERIFY_ERROR']);
        expect(String(errors[0].payload.message)).toContain('the verification reached the org');
      });

      it('refuses when the sas holds no mapping to say which records to count', async () => {
        const { sasDir } = await endedLoad();
        fs.rmSync(path.join(sasDir, 'referenceid-mapping.org-2.json'));

        await verify();

        expect(posted(deps, 'frozen:verify:error').map((error) => error.payload.code)).toEqual([
          'NO_LOAD',
        ]);
      });
    });
  });

  describe('frozen:status', () => {
    it('reports an unconfigured module without salt', async () => {
      await handler.handle(buildMsg('frozen:status'));
      const responses = posted(deps, 'frozen:status:response');
      expect(responses).toHaveLength(1);
      const status = responses[0].payload.status as Record<string, unknown>;
      expect(status.configured).toBe(false);
      expect(status.salt).toEqual({ present: false });
      expect(status.selection).toBeNull();
      expect(status.manifest).toBeNull();
      expect(status.lastLoad).toBeNull();
      expect(status.lastLoads).toEqual([]);
      expect(status.lastVerifies).toEqual([]);
    });

    it('reports the selection lying in the sas', async () => {
      const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-status-'));
      tmpDirs.push(sasDir);
      await writeSelectionToSas(sasDir, {
        roots: [
          {
            rootRecordId: '500SOURCEID000001',
            combinationKey: 'type=Problem',
            axisValues: { type: 'Problem' },
          },
        ],
        uncovered: [],
        volumetry: { measured: { Case: 1 }, total: 1, budgetMax: 2500 },
        selectedAt: '2026-09-01T08:00:00.000Z',
      });
      deps = createMockDeps({ ...createMockConfig(), sasDir });
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:status'));

      const responses = posted(deps, 'frozen:status:response');
      expect(responses).toHaveLength(1);
      const status = responses[0].payload.status as Record<string, unknown>;
      expect(status.selection).toEqual({
        selectedAt: '2026-09-01T08:00:00.000Z',
        rootCount: 1,
        total: 1,
        budgetMax: 2500,
      });
    });

    // Seen in VS Code opened again after it was killed during a load: the page
    // showed Passed, of a load removed since, and nothing of the one cut short.
    it('says when the load a verification was of was removed, and which load stopped before its end', async () => {
      const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-status-'));
      tmpDirs.push(sasDir);
      const account = '001XX00000AbCdEAAA';
      const loadedAt = '2026-09-24T10:02:00.000Z';
      const removedAt = '2026-09-24T10:30:00.000Z';
      const mapping = new SasReferenceIdMappingStore(sasDir, {
        guard: new SasPathGuard(path.join(os.tmpdir(), 'no-repository-here')),
        orgId: 'org-dev',
        now: () => new Date(loadedAt),
      });
      await mapping.persist(new Map([['Account-1', account]]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
        startedAt: new Date('2026-09-24T10:00:00.000Z'),
        earlier: { settled: [] },
      });
      await mapping.recordRemoval(loadedAt, {
        gone: [account],
        stamps: {},
        mark: { removedAt, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 },
      });
      const startedAt = '2026-09-24T11:00:00.000Z';
      fs.writeFileSync(
        path.join(sasDir, `referenceid-mapping.org-dev.load-${Date.parse(startedAt)}.ndjson`),
        [
          { journal: { startedAt, pid: 2_147_483_646 } },
          { at: '2026-09-24T11:00:01.000Z', object: 'Contact', sending: 150 },
        ]
          .map((line) => `${JSON.stringify(line)}\n`)
          .join(''),
      );
      deps = createMockDeps({ ...createMockConfig(), sasDir });
      const measuredAt = '2026-09-24T10:02:30.000Z';
      deps.configStore.set('frozen:lastVerifies', {
        'org-dev': { status: 'passed', measuredAt },
        'org-qa': { status: 'passed', measuredAt },
      });
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:status'));

      const [{ payload }] = posted(deps, 'frozen:status:response');
      expect(payload.status).toMatchObject({
        lastVerifies: [
          { orgId: 'org-dev', status: 'passed', measuredAt, loadRemovedAt: removedAt },
          { orgId: 'org-qa', status: 'passed', measuredAt },
        ],
        loadsCutShort: [
          { orgId: 'org-dev', startedAt, call: { objectApiName: 'Contact', rows: 150 } },
        ],
      });
      expect((payload.status as FrozenStatusInfo).lastVerifies[1]).not.toHaveProperty(
        'loadRemovedAt',
      );
    });

    it('reports the salt fingerprint (12 hex) when the env var is set', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      deps = createMockDeps(createMockConfig());
      handler = new FrozenDatasetHandler(deps);
      await handler.handle(buildMsg('frozen:status'));
      const responses = posted(deps, 'frozen:status:response');
      const status = responses[0].payload.status as {
        configured: boolean;
        salt: { present: boolean; fingerprint?: string };
      };
      expect(status.configured).toBe(true);
      expect(status.salt.present).toBe(true);
      expect(status.salt.fingerprint).toMatch(/^[0-9a-f]{12}$/);
    });
  });

  describe('against an org shaped like a real one', () => {
    /** A config over the fake org, in a sas of its own. */
    function realConfig(extra: Partial<FrozenProjectConfig> = {}): FrozenProjectConfig {
      const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-real-'));
      tmpDirs.push(sasDir);
      return {
        rootObject: 'Opportunity',
        axes: [
          {
            name: 'stage',
            label: 'Stage',
            filterField: 'StageName',
            valuesSoql: 'SELECT StageName axisValue FROM Opportunity GROUP BY StageName',
          },
        ],
        edgeCases: [],
        expectedObjects: ['OpportunityLineItem'],
        sasDir,
        ...extra,
      };
    }

    it('keeps the candidate whose own records hold the expected object', async () => {
      // Both candidates share one schema graph. The first check judged that
      // graph, so it could not tell them apart; judged on their records, the
      // one without a line item is turned away and the other kept.
      const { conn } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      deps = createMockDeps(realConfig());
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:select:error')).toEqual([]);
      const selection = posted(deps, 'frozen:select:response')[0].payload.selection as {
        combinations: Array<{ combinationKey: string }>;
        uncovered: unknown[];
        volumetry: { measured: Record<string, number>; total: number };
        graph: unknown;
      };
      expect(selection.combinations.map((c) => c.combinationKey)).toEqual(['stage=Won']);
      expect(selection.uncovered).toEqual([]);
      expect(selection.volumetry.measured).toEqual({ Opportunity: 1, OpportunityLineItem: 1 });
      expect(selection.graph).toEqual({ objects: 2, truncated: false, maxNodes: 50 });
    });

    it('says why every combination went uncovered instead of failing', async () => {
      const { conn } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      deps = createMockDeps(realConfig({ expectedObjects: ['Quote'] }));
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));

      // Before: the empty list reached the extraction, which had no root to
      // start from, and the selection died with a discovery error.
      expect(posted(deps, 'frozen:select:error')).toEqual([]);
      const selection = posted(deps, 'frozen:select:response')[0].payload.selection as {
        combinations: unknown[];
        uncovered: Array<{ reason: string }>;
      };
      expect(selection.combinations).toEqual([]);
      expect(selection.uncovered[0].reason).toContain('no Quote record in this dossier');
    });

    it('describes the org again once told to forget it', async () => {
      // A refreshed sandbox takes production's schema as of the refresh: the
      // describes of the org it was would serve five more minutes.
      const org = fakeOrg().conn as { describe: (name: string) => Promise<unknown> };
      const describe = vi.fn(org.describe);
      vi.mocked(getJsforceConnection).mockResolvedValue({ ...org, describe } as never);
      deps = createMockDeps(realConfig());
      handler = new FrozenDatasetHandler(deps);
      const select = () => handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));

      const asked = (): number => describe.mock.calls.length;

      await select();
      const firstRun = asked();
      await select();
      const cachedRun = asked() - firstRun;
      handler.forgetOrg('org-1');
      await select();
      const forgottenRun = asked() - firstRun - cachedRun;

      // The cache serves the discovery describes of a second run; once the
      // org is forgotten, the run asks for everything the first one did.
      expect(cachedRun).toBeLessThan(firstRun);
      expect(forgottenRun).toBe(firstRun);
    });

    it('lets the describes of a discovery go once they are five minutes old, read or not', async () => {
      // Kept until read, the describes of a large org's discovery stayed on
      // the extension host's heap for the life of the window.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const { conn } = fakeOrg();
        vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
        deps = createMockDeps(realConfig());
        handler = new FrozenDatasetHandler(deps);
        const held = (): number =>
          (handler as unknown as { describeCache: { size: number } }).describeCache.size;

        await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));
        expect(held()).toBeGreaterThan(0);

        vi.advanceTimersByTime(5 * 60_000 + 1_000);
        expect(held()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('discovers the graph once for the whole run', async () => {
      const { conn, soqls } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      deps = createMockDeps(realConfig());
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));

      // One count per object of the graph: two candidates and the volumetry
      // measurement all read the same one.
      expect(soqls.filter((q) => q.startsWith('SELECT COUNT()'))).toHaveLength(2);
    });

    it('holds a line to the dossier through its required opportunity', async () => {
      // The dossier's edge: a required lookup to anything but the catalog
      // keeps only rows whose parent was read. It needs each field's
      // `nillable`, which this adapter once dropped while Forge's passed it.
      const { conn, soqls } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      deps = createMockDeps(realConfig());
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));

      const lineReads = soqls.filter((q) => /FROM OpportunityLineItem WHERE/.test(q));
      expect(lineReads.length).toBeGreaterThan(0);
      for (const q of lineReads) expect(q).toContain('AND (OpportunityId IN (');
    });
    it('leaves out the objects the configuration names', async () => {
      const { conn, soqls } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      deps = createMockDeps(
        realConfig({ expectedObjects: [], excludedObjects: ['OpportunityLineItem'] }),
      );
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));

      expect(soqls.some((q) => /FROM OpportunityLineItem WHERE/.test(q))).toBe(false);
      const selection = posted(deps, 'frozen:select:response')[0].payload.selection as {
        volumetry: { measured: Record<string, number> };
      };
      expect(selection.volumetry.measured).toEqual({ Opportunity: 1 });
    });

    /** A selection of the full opportunity, and rules, in the sas of `config`. */
    async function readyToExtract(config: FrozenProjectConfig): Promise<void> {
      const sasDir = config.sasDir as string;
      await writeSelectionToSas(sasDir, {
        roots: [
          {
            rootRecordId: '006000000000002AAA',
            combinationKey: 'stage=Won',
            axisValues: { stage: 'Won' },
          },
        ],
        uncovered: [],
        volumetry: { measured: { Opportunity: 1 }, total: 1, budgetMax: 2500 },
        selectedAt: '2026-09-01T08:00:00.000Z',
      });
      fs.writeFileSync(
        path.join(sasDir, 'rules.json'),
        JSON.stringify({
          rulesVersion: '1.0.0',
          rules: { 'Opportunity.Name': { generator: 'companyName' } },
        }),
      );
    }

    it('records in the manifest the encrypted fields it did not keep, read masked, and holds none of their masks', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const real = FrozenDatasetAnonymizer.prototype.anonymizing;
      let frozen: FrozenDataset | undefined;
      const anonymize = vi
        .spyOn(FrozenDatasetAnonymizer.prototype, 'anonymizing')
        .mockImplementation(function* (this: FrozenDatasetAnonymizer, options) {
          frozen = yield* real.call(this, options);
          return frozen;
        });
      onTestFinished(() => anonymize.mockRestore());
      const { conn, soqls } = fakeOrg(false, false, true);
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig();
      await readyToExtract(config);
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      expect(soqls).toContain('SELECT PermissionsViewEncryptedData FROM UserPermissionAccess');
      const opportunity = frozen?.objects.find((o) => o.objectApiName === 'Opportunity');
      expect(opportunity?.records[0].fields).not.toHaveProperty('Code__c');
      const manifest = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
        coverage: { encryptedNotKept?: string[]; keptWithoutARule?: string[] };
      };
      expect(manifest.coverage.encryptedNotKept).toEqual(['Opportunity.Code__c']);
      expect(manifest.coverage.keptWithoutARule ?? []).not.toContain('Opportunity.Code__c');
    });

    it('records in the manifest why it left them out when the source would not tell whether its user views them', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const org = fakeOrg(false, false, true).conn as {
        query: (soql: string) => Promise<unknown>;
      };
      const query = async (soql: string): Promise<unknown> => {
        if (soql.includes('PermissionsViewEncryptedData')) throw new Error('ECONNRESET');
        return org.query(soql);
      };
      vi.mocked(getJsforceConnection).mockResolvedValue({ ...org, query } as never);
      const config = realConfig();
      await readyToExtract(config);
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      expect(posted(deps, 'frozen:extract:response')[0].payload.manifest).toMatchObject({
        coverage: { encryptedNotKept: ['Opportunity.Code__c'], encryptedUnread: 'ECONNRESET' },
      });
    });

    it('records in the manifest that it left out no encrypted field when it left out none: a manifest without the list is one written before, which a load asks about', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const { conn } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig();
      await readyToExtract(config);
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      const manifest = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
        coverage: { encryptedNotKept?: string[] };
      };
      expect(manifest.coverage.encryptedNotKept).toEqual([]);
    });

    describe('who the source is read as', () => {
      /** What the handler logged, line by line. */
      const logged = (): string[] => vi.mocked(deps.log).mock.calls.map(([line]) => String(line));

      /** An extraction of a source whose user holds View All Data or not, as `query` answers. */
      async function extractFrom(conn: unknown): Promise<void> {
        vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
        vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
        const config = realConfig();
        await readyToExtract(config);
        deps = createMockDeps(config);
        handler = new FrozenDatasetHandler(deps);
        await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
      }

      it('says the source was read as a user without View All Data, once, and writes the dataset all the same', async () => {
        const { conn, soqls } = fakeOrg(false, false, false, false);

        await extractFrom(conn);

        expect(posted(deps, 'frozen:extract:error')).toEqual([]);
        expect(posted(deps, 'frozen:extract:response')[0]?.payload).toMatchObject({
          recordCount: expect.any(Number),
          readAs: { viewAllData: false },
        });
        expect(logged()).toContain(
          '[INFO] frozen: the user SandForge reads org-1 as has no View All Data: what that ' +
            'user cannot see is neither counted nor copied',
        );
        expect(
          soqls.filter((q) => q === 'SELECT PermissionsViewAllData FROM UserPermissionAccess'),
        ).toHaveLength(1);
      });

      it('answers that a user with View All Data read it whole, and says nothing of it', async () => {
        await extractFrom(fakeOrg().conn);

        expect(posted(deps, 'frozen:extract:response')[0]?.payload).toMatchObject({
          readAs: { viewAllData: true },
        });
        expect(logged().filter((line) => line.includes('View All Data'))).toEqual([]);
      });

      it('says the permissions were not read when the org refuses the statement, and writes the dataset all the same', async () => {
        const { conn } = fakeOrg() as { conn: { query: (soql: string) => Promise<unknown> } };
        const query = conn.query;
        conn.query = async (soql) => {
          if (soql.includes('PermissionsViewAllData')) throw new Error('REQUEST_LIMIT_EXCEEDED');
          return query(soql);
        };

        await extractFrom(conn);

        expect(posted(deps, 'frozen:extract:error')).toEqual([]);
        expect(posted(deps, 'frozen:extract:response')[0]?.payload).toMatchObject({
          readAs: { unread: 'REQUEST_LIMIT_EXCEEDED' },
        });
        expect(logged()).toContain(
          '[INFO] frozen: permissions not read: whether the user SandForge reads org-1 as has ' +
            'View All Data is not known (REQUEST_LIMIT_EXCEEDED); without it, what that user ' +
            'cannot see is neither counted nor copied',
        );
      });
    });

    it('hands the extraction the objects the configuration excludes by name, reached or not', async () => {
      // Marked on the graph's nodes alone, an object discovery never reached
      // was no exclusion: past the cap, the extraction fetched the prices of
      // a configuration that excluded them.
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const extract = vi.spyOn(FrozenDatasetExtractor.prototype, 'extract');
      onTestFinished(() => extract.mockRestore());
      const { conn } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig({
        expectedObjects: [],
        excludedObjects: ['PricebookEntry', 'OrderItem'],
      });
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));
      await readyToExtract(config);
      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      // The measure of each candidate at selection, and the extraction.
      expect(extract.mock.calls.length).toBeGreaterThanOrEqual(2);
      for (const [options] of extract.mock.calls) {
        expect(options.excludedObjects).toEqual(['PricebookEntry', 'OrderItem']);
      }
    });

    it('records in the manifest what the objects it excludes cost the records it holds, and the rows of the drafts it left', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const exclusionCosts = [
        {
          objectApiName: 'OpportunityLineItem',
          excludedObject: 'PricebookEntry',
          count: 1,
          note:
            '1 OpportunityLineItem record cannot be loaded without the PricebookEntry named by ' +
            'PricebookEntryId, which excludedObjects leaves out',
        },
      ];
      const rowsOfDrafts = [{ objectApiName: 'OrderItem', parent: 'Order', count: 2 }];
      const real = FrozenDatasetExtractor.prototype.extract;
      const extract = vi
        .spyOn(FrozenDatasetExtractor.prototype, 'extract')
        .mockImplementation(async function (this: FrozenDatasetExtractor, options) {
          return { ...(await real.call(this, options)), exclusionCosts, rowsOfDrafts };
        });
      onTestFinished(() => extract.mockRestore());
      const { conn } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig({ excludedObjects: ['PricebookEntry'] });
      await readyToExtract(config);
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      const manifest = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
        coverage: { exclusionCosts?: unknown; rowsOfDrafts?: unknown };
      };
      expect(manifest.coverage.exclusionCosts).toEqual(exclusionCosts);
      expect(manifest.coverage.rowsOfDrafts).toEqual(rowsOfDrafts);
    });

    it('records in the manifest the names of people the user the source is read as does not see', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const real = FrozenDatasetExtractor.prototype.extract;
      const extract = vi
        .spyOn(FrozenDatasetExtractor.prototype, 'extract')
        .mockImplementation(async function (this: FrozenDatasetExtractor, options) {
          return { ...(await real.call(this, options)), hiddenNames: ['Contact.FirstName'] };
        });
      onTestFinished(() => extract.mockRestore());
      vi.mocked(getJsforceConnection).mockResolvedValue(fakeOrg().conn as never);
      const config = realConfig();
      await readyToExtract(config);
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      expect(posted(deps, 'frozen:extract:response')[0].payload.manifest).toMatchObject({
        coverage: { hiddenNames: ['Contact.FirstName'] },
      });
    });

    describe('the source a selection was made of', () => {
      /** The sas of a configuration once its selection was made in org-1 and extracted there. */
      async function extractedFromOrg1(): Promise<{ config: FrozenProjectConfig; data: string }> {
        vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
        vi.mocked(getJsforceConnection).mockResolvedValue(fakeOrg().conn as never);
        const config = realConfig();
        await readyToExtract(config);
        deps = createMockDeps(config);
        handler = new FrozenDatasetHandler(deps);
        await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-1' }));
        await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
        expect(posted(deps, 'frozen:extract:error')).toEqual([]);
        const data = path.join(config.sasDir as string, 'dataset', 'data', 'Opportunity.json');
        expect(JSON.parse(fs.readFileSync(data, 'utf8')).records).toHaveLength(1);
        return { config, data };
      }

      it.each(['frozen:extract', 'frozen:rules:draft'])(
        'refuses %s from another org, names the org of the selection and leaves the dataset and the rules',
        async (type) => {
          const { config, data } = await extractedFromOrg1();
          const rules = path.join(config.sasDir as string, 'rules.json');
          const before = [data, rules].map((file) => fs.readFileSync(file, 'utf8'));

          await handler.handle(buildMsg(type, { sourceOrgId: 'org-2' }));

          const [error] = posted(deps, `${type}:error`);
          expect(error?.payload).toMatchObject({
            code: 'SELECTION_OF_ANOTHER_SOURCE',
            selectionOrgId: 'org-1',
          });
          expect(String(error?.payload.message)).toContain(
            'made in another org (Organization Id org-1), not in org-2',
          );
          expect([data, rules].map((file) => fs.readFileSync(file, 'utf8'))).toEqual(before);

          // The way out it names: a selection of that org, or the first org again.
          await handler.handle(buildMsg('frozen:select', { sourceOrgId: 'org-2' }));
          await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-2' }));
          expect(posted(deps, 'frozen:extract:response')).toHaveLength(2);
        },
      );

      it('refuses the selection of another root object than the configuration now names', async () => {
        const { config, data } = await extractedFromOrg1();
        const before = fs.readFileSync(data, 'utf8');
        deps = createMockDeps({ ...config, rootObject: 'OpportunityLineItem' });
        handler = new FrozenDatasetHandler(deps);

        await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

        expect(posted(deps, 'frozen:extract:error')[0]?.payload).toMatchObject({
          code: 'SELECTION_OF_ANOTHER_SOURCE',
          selectionObject: 'Opportunity',
          rootObject: 'OpportunityLineItem',
        });
        expect(fs.readFileSync(data, 'utf8')).toBe(before);
      });

      /** Extract a selection written before its source was kept, of these roots. */
      async function extractRoots(rootRecordIds: string[]): Promise<FrozenProjectConfig> {
        const { config } = await extractedFromOrg1();
        await writeSelectionToSas(config.sasDir as string, {
          roots: rootRecordIds.map((rootRecordId, index) => ({
            rootRecordId,
            combinationKey: `stage=${index}`,
            axisValues: {},
          })),
          uncovered: [],
          volumetry: { measured: { Opportunity: 2 }, total: 2, budgetMax: 2500 },
          selectedAt: '2026-09-01T08:00:00.000Z',
        });
        vi.mocked(deps.broker.postToWebview).mockClear();
        await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
        return config;
      }

      it('refuses a selection none of whose roots is there, and keeps the dataset frozen before', async () => {
        const config = await extractRoots(['006000000000098AAA', '006000000000099AAA']);

        expect(posted(deps, 'frozen:extract:response')).toEqual([]);
        expect(posted(deps, 'frozen:extract:error')[0]?.payload).toMatchObject({
          code: 'SELECTION_ROOTS_GONE',
          roots: 2,
        });
        const data = path.join(config.sasDir as string, 'dataset', 'data', 'Opportunity.json');
        expect(JSON.parse(fs.readFileSync(data, 'utf8')).records).toHaveLength(1);
      });

      it('says how many of its roots the dataset goes without', async () => {
        await extractRoots(['006000000000002AAA', '006000000000099AAA']);

        expect(posted(deps, 'frozen:extract:error')).toEqual([]);
        const [response] = posted(deps, 'frozen:extract:response');
        expect(response?.payload.manifest).toMatchObject({
          coverage: { rootsNotRead: { missing: 1, of: 2 } },
        });
      });
    });

    it('refuses to extract from a selection that kept no root', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const config = realConfig();
      await writeSelectionToSas(config.sasDir as string, {
        roots: [],
        uncovered: [{ combinationKey: 'stage=Won', reason: 'no candidate record' }],
        volumetry: { measured: {}, total: 0, budgetMax: 2500 },
        selectedAt: '2026-09-01T08:00:00.000Z',
      });
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      const errors = posted(deps, 'frozen:extract:error');
      expect(errors).toHaveLength(1);
      expect(errors[0].payload.code).toBe('SELECTION_EMPTY');
    });

    it('records in the manifest how far the extraction reached', async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const { conn } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig({ maxNodes: 10 });
      const sasDir = config.sasDir as string;
      await writeSelectionToSas(sasDir, {
        roots: [
          {
            rootRecordId: '006000000000002AAA',
            combinationKey: 'stage=Won',
            axisValues: { stage: 'Won' },
          },
        ],
        uncovered: [],
        volumetry: {
          measured: { Opportunity: 1, OpportunityLineItem: 1 },
          total: 2,
          budgetMax: 2500,
        },
        selectedAt: '2026-09-01T08:00:00.000Z',
      });
      fs.writeFileSync(
        path.join(sasDir, 'rules.json'),
        JSON.stringify({
          rulesVersion: '1.0.0',
          rules: { 'Opportunity.Name': { generator: 'companyName' } },
        }),
      );
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      const manifest = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
        coverage: unknown;
      };
      expect(manifest.coverage).toEqual({
        objects: 2,
        truncated: false,
        maxNodes: 10,
        unboundedObjects: [],
        filesLeftOut: [],
        // Said as the dataset is frozen, not at the load that would ask.
        requiredLeftEmpty: ['OpportunityLineItem.Quantity'],
        // A required picklist holds the schema's words, restricted or not.
        keptWithoutARule: ['Opportunity.StageName'],
        // Every value of it is one the source lists, and said so.
        valuesNotKept: [],
        // None read masked, and said so: a load asks about a manifest without it.
        encryptedNotKept: [],
        // No rule says what to put there: emptied, and how many times.
        clearedWithoutARule: [{ field: 'OpportunityLineItem.Quantity', values: 1 }],
      });
    });

    it("keeps a restricted picklist's value with no rule, says so, and no longer asks a value for it", async () => {
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const real = FrozenDatasetAnonymizer.prototype.anonymizing;
      let frozen: FrozenDataset | undefined;
      const anonymize = vi
        .spyOn(FrozenDatasetAnonymizer.prototype, 'anonymizing')
        .mockImplementation(function* (this: FrozenDatasetAnonymizer, options) {
          frozen = yield* real.call(this, options);
          return frozen;
        });
      onTestFinished(() => anonymize.mockRestore());
      const { conn } = fakeOrg(false, true);
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig();
      await readyToExtract(config);
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      const opportunity = frozen?.objects.find((o) => o.objectApiName === 'Opportunity');
      expect(opportunity?.records[0].fields.StageName).toBe('Won');
      expect(posted(deps, 'frozen:control:result')[0].payload.report).toMatchObject({
        passed: true,
      });
      const manifest = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
        coverage: { requiredLeftEmpty?: string[]; keptWithoutARule?: string[] };
      };
      expect(manifest.coverage.requiredLeftEmpty).toEqual(['OpportunityLineItem.Quantity']);
      expect(manifest.coverage.keptWithoutARule).toEqual(['Opportunity.StageName']);
    });

    it('clears on the next extraction what "clear these" wrote a rule for, the rules file kept and versioned on', async () => {
      // The panel showed what a dataset kept without a rule nowhere: only the
      // manifest and the command line said it, and clearing one meant
      // editing the rules file by hand.
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const real = FrozenDatasetAnonymizer.prototype.anonymizing;
      let frozen: FrozenDataset | undefined;
      const anonymize = vi
        .spyOn(FrozenDatasetAnonymizer.prototype, 'anonymizing')
        .mockImplementation(function* (this: FrozenDatasetAnonymizer, options) {
          frozen = yield* real.call(this, options);
          return frozen;
        });
      onTestFinished(() => anonymize.mockRestore());
      const { conn } = fakeOrg(false, true);
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig();
      await readyToExtract(config);
      const rulesPath = path.join(config.sasDir as string, 'rules.json');
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);
      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
      const first = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
        coverage: { keptWithoutARule?: string[] };
      };
      expect(first.coverage.keptWithoutARule).toEqual(['Opportunity.StageName']);

      await handler.handle(
        buildMsg('frozen:rules:clear', { fields: first.coverage.keptWithoutARule }),
      );

      expect(posted(deps, 'frozen:rules:clear:error')).toEqual([]);
      expect(posted(deps, 'frozen:rules:clear:response')[0].payload).toEqual({
        rulesPath,
        rulesVersion: '1.1.0',
        cleared: ['Opportunity.StageName'],
        alreadyRuled: [],
      });
      const written = JSON.parse(fs.readFileSync(rulesPath, 'utf8')) as {
        rulesVersion: string;
        rules: Record<string, { generator: string }>;
      };
      expect(written.rulesVersion).toBe('1.1.0');
      expect(written.rules['Opportunity.Name'].generator).toBe('companyName');
      expect(written.rules['Opportunity.StageName'].generator).toBe('clear');
      expect(fs.readdirSync(config.sasDir as string).filter((f) => f.endsWith('.writing'))).toEqual(
        [],
      );

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      const second = posted(deps, 'frozen:extract:response')[1].payload.manifest as {
        rulesVersion: string;
        coverage: { keptWithoutARule?: string[]; requiredLeftEmpty?: string[] };
      };
      const opportunity = frozen?.objects.find((o) => o.objectApiName === 'Opportunity');
      expect(opportunity?.records[0].fields.StageName).not.toBe('Won');
      expect(second.rulesVersion).toBe('1.1.0');
      expect(second.coverage.keptWithoutARule).toBeUndefined();
      // Required, the stage cleared is a value a load gives each record: said now.
      expect(second.coverage.requiredLeftEmpty).toContain('Opportunity.StageName');
    });

    it('writes no rule and says why when the rules file is missing, or a field is not Object.Field', async () => {
      const config = realConfig();
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:rules:clear', { fields: ['Case.Status'] }));
      await handler.handle(buildMsg('frozen:rules:clear', { fields: ['Status'] }));
      await handler.handle(buildMsg('frozen:rules:clear', { fields: [] }));

      expect(posted(deps, 'frozen:rules:clear:error').map((m) => m.payload.code)).toEqual([
        'RULES_MISSING',
        'INVALID_PAYLOAD',
        'INVALID_PAYLOAD',
      ]);
      expect(posted(deps, 'frozen:rules:clear:error')[0].payload.rulesPath).toBe(
        path.join(config.sasDir as string, 'rules.json'),
      );
      expect(posted(deps, 'frozen:rules:clear:response')).toEqual([]);
      expect(fs.existsSync(path.join(config.sasDir as string, 'rules.json'))).toBe(false);
    });

    // An extraction is refused without the rules file, and nothing in the
    // panel made one: a first-time user was stuck after the selection.
    describe('the rules file the panel writes', () => {
      /** The handler with `config` saved and its editor recorded. */
      function withEditor(config: FrozenProjectConfig, open = vi.fn(async () => undefined)) {
        deps = createMockDeps(config);
        handler = new FrozenDatasetHandler(deps);
        handler.setRulesEditor(open);
        return open;
      }

      it('says the file is missing where the extraction reads it, refuses the extraction for it, and names the path', async () => {
        vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
        const config = realConfig();
        await readyToExtract(config);
        const rulesPath = path.join(config.sasDir as string, 'rules.json');
        fs.rmSync(rulesPath);
        withEditor(config);

        await handler.handle(buildMsg('frozen:status'));
        await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

        expect(posted(deps, 'frozen:status:response')[0].payload.status).toMatchObject({
          rules: { path: rulesPath, found: false },
        });
        expect(posted(deps, 'frozen:extract:error').map((m) => m.payload)).toEqual([
          expect.objectContaining({ code: 'RULES_MISSING', rulesPath }),
        ]);
      });

      it('shows, in the words the command line prints, the smallest file there is and what it does', async () => {
        // Run for real from the command line, the refusal named the file and
        // no form of it: what to write was found by trial.
        vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
        const config = realConfig();
        await readyToExtract(config);
        fs.rmSync(path.join(config.sasDir as string, 'rules.json'));
        withEditor(config);

        await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

        const message = String(posted(deps, 'frozen:extract:error')[0]?.payload.message);
        expect(message).toContain('{"rulesVersion":"1.0.0","rules":{}}');
        expect(message).toContain(
          "with no rule, the extraction clears every field, the platform's own words aside",
        );
        expect(message).toContain(
          'the required fields it left empty, which a load asks a value for',
        );
      });

      it('writes the empty file there, opens it, and the extraction it was refused for then runs past it', async () => {
        vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
        const { conn } = fakeOrg(false, true);
        vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
        const config = realConfig();
        await readyToExtract(config);
        const rulesPath = path.join(config.sasDir as string, 'rules.json');
        fs.rmSync(rulesPath);
        const open = withEditor(config);

        await handler.handle(buildMsg('frozen:rules:create'));

        expect(posted(deps, 'frozen:rules:create:response')[0].payload).toEqual({
          rulesPath,
          created: true,
          opened: true,
        });
        expect(JSON.parse(fs.readFileSync(rulesPath, 'utf8'))).toEqual({
          rulesVersion: '1.0.0',
          rules: {},
        });
        expect(open).toHaveBeenCalledWith(rulesPath);

        await handler.handle(buildMsg('frozen:status'));
        expect(posted(deps, 'frozen:status:response')[0].payload.status).toMatchObject({
          rules: { path: rulesPath, found: true, rulesVersion: '1.0.0', ruleCount: 0 },
        });
        await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
        expect(posted(deps, 'frozen:extract:error')).toEqual([]);
        expect(posted(deps, 'frozen:extract:response')).toHaveLength(1);
      });

      it('never writes over a file already there, whatever it holds, and opens it as it is', async () => {
        const config = realConfig();
        const rulesPath = path.join(config.sasDir as string, 'rules.json');
        fs.writeFileSync(rulesPath, '{ "half written');
        const open = withEditor(config);

        await handler.handle(buildMsg('frozen:rules:create'));
        await handler.handle(buildMsg('frozen:status'));

        expect(fs.readFileSync(rulesPath, 'utf8')).toBe('{ "half written');
        expect(posted(deps, 'frozen:rules:create:response')[0].payload).toEqual({
          rulesPath,
          created: false,
          opened: true,
        });
        expect(open).toHaveBeenCalledWith(rulesPath);
        const { rules } = posted(deps, 'frozen:status:response')[0].payload.status as {
          rules: { found: boolean; invalid?: string };
        };
        expect(rules.found).toBe(true);
        expect(rules.invalid).toBeTruthy();
      });

      it('writes where rulesFilePath points, its folder made, before any configuration is saved too', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-rules-'));
        tmpDirs.push(root);
        const rulesPath = path.join(root, 'nested', 'pseudonyms.json');
        withEditor({ ...realConfig(), rulesFilePath: rulesPath });

        await handler.handle(buildMsg('frozen:rules:create'));
        expect(posted(deps, 'frozen:rules:create:response')[0].payload).toMatchObject({
          rulesPath,
          created: true,
        });

        // No configuration: the default, `rules.json` in the sas under the home folder.
        deps = createMockDeps();
        handler = new FrozenDatasetHandler(deps);
        await handler.handle(buildMsg('frozen:status'));
        expect(posted(deps, 'frozen:status:response')[0].payload.status).toMatchObject({
          rules: { path: path.join(os.homedir(), '.sandforge-sas', 'rules.json') },
        });
      });

      // A rules file kept in the workspace: its folder is the project's, made
      // as the umask makes one; in a sas not there yet, the sas is made its
      // owner's alone.
      it.skipIf(process.platform === 'win32')(
        'makes the folder of a rules file outside the sas as the umask makes one, and a sas not there its owner’s alone',
        async () => {
          const modeOf = (target: string): number => fs.statSync(target).mode & 0o777;
          const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-rules-'));
          tmpDirs.push(root);
          const reference = path.join(root, 'reference');
          fs.mkdirSync(reference);
          const rulesPath = path.join(root, 'project', 'rules', 'pseudonyms.json');
          withEditor({ ...realConfig(), rulesFilePath: rulesPath });

          await handler.handle(buildMsg('frozen:rules:create'));
          const sasDir = path.join(root, 'new-sas');
          withEditor({ ...realConfig(), sasDir });
          await handler.handle(buildMsg('frozen:rules:create'));

          expect(fs.existsSync(rulesPath)).toBe(true);
          expect(modeOf(path.join(root, 'project'))).toBe(modeOf(reference));
          expect(modeOf(path.join(root, 'project', 'rules'))).toBe(modeOf(reference));
          expect(fs.existsSync(path.join(sasDir, 'rules.json'))).toBe(true);
          expect(modeOf(sasDir)).toBe(0o700);
        },
      );

      it('answers written and not opened when no editor opens it, and an error when the file cannot be written', async () => {
        const config = realConfig();
        withEditor(
          config,
          vi.fn(async () => {
            throw new Error('no editor');
          }),
        );
        await handler.handle(buildMsg('frozen:rules:create'));
        expect(posted(deps, 'frozen:rules:create:response')[0].payload).toMatchObject({
          created: true,
          opened: false,
        });

        // A folder where the file goes: the write is refused, nothing is opened.
        const blocked = realConfig();
        fs.mkdirSync(path.join(blocked.sasDir as string, 'rules.json'));
        const open = withEditor(blocked);
        await handler.handle(buildMsg('frozen:rules:create'));
        expect(posted(deps, 'frozen:rules:create:error').map((m) => m.payload.code)).toEqual([
          'RULES_CREATE_ERROR',
        ]);
        expect(open).not.toHaveBeenCalled();
      });
    });

    it('records in the manifest the tracked change it left out, which no load could write', async () => {
      // Loaded, the platform refuses a tracked change from a copy: "Cannot
      // directly insert FeedItem with type TrackedChange".
      vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
      const { conn } = fakeOrg(true);
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = realConfig();
      const sasDir = config.sasDir as string;
      await writeSelectionToSas(sasDir, {
        roots: [
          {
            rootRecordId: '006000000000002AAA',
            combinationKey: 'stage=Won',
            axisValues: { stage: 'Won' },
          },
        ],
        uncovered: [],
        volumetry: { measured: { Opportunity: 1 }, total: 1, budgetMax: 2500 },
        selectedAt: '2026-09-01T08:00:00.000Z',
      });
      fs.writeFileSync(
        path.join(sasDir, 'rules.json'),
        JSON.stringify({
          rulesVersion: '1.0.0',
          rules: { 'Opportunity.Name': { generator: 'companyName' } },
        }),
      );
      deps = createMockDeps(config);
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:extract:error')).toEqual([]);
      const manifest = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
        coverage: { leftToThePlatform?: unknown };
        volumetry: { measured: Record<string, number> };
      };
      expect(manifest.volumetry.measured['FeedItem']).toBe(1);
      expect(manifest.coverage.leftToThePlatform).toEqual([
        {
          objectApiName: 'FeedItem',
          count: 1,
          note: '1 tracked change left out: the platform writes them itself',
        },
      ]);
    });
  });
});

describe('toLoadReportInfo', () => {
  const report = {
    status: 'completed' as const,
    orgId: 'org-2',
    mode: { pilot: false, reload: false },
    startedAt: '2026-09-01T08:00:00.000Z',
    durationMs: 1,
    alignment: {
      objectResults: [],
      excludedObjects: [],
      removals: [],
      adjustments: [],
      recordTypeIssues: [],
    },
    placeholders: [],
    requiredDefaults: [],
    perObject: [],
    pass2: { resolved: 0, unresolved: [] },
    personContact: { restored: 0, sent: [], unresolved: [] },
    statuses: { restored: 0, refused: [] },
    purge: { deleted: {}, deactivated: {}, failures: [] },
    mappingPath: '/sas/mapping.json',
    contractPath: '/sas/contract.json',
  };

  it('hands the panel the records the load left to the platform', () => {
    const leftToThePlatform = [
      {
        objectApiName: 'FeedItem',
        count: 1,
        note: '1 tracked change left out: the platform writes them itself',
      },
    ];

    expect(toLoadReportInfo({ ...report, leftToThePlatform }).leftToThePlatform).toEqual(
      leftToThePlatform,
    );
    expect(toLoadReportInfo(report)).not.toHaveProperty('leftToThePlatform');
  });

  it('hands the panel the feed items the load left out for a type the dataset does not carry', () => {
    const untypedFeedItems = [
      {
        objectApiName: 'FeedItem',
        count: 1,
        note: '1 feed item left out: the dataset does not carry its type',
      },
    ];

    expect(toLoadReportInfo({ ...report, untypedFeedItems }).untypedFeedItems).toEqual(
      untypedFeedItems,
    );
    expect(toLoadReportInfo(report)).not.toHaveProperty('untypedFeedItems');
  });

  it('hands the panel the records no identity key was looked up for, their key left empty', () => {
    const keysLeftEmpty = [
      {
        objectApiName: 'Quote',
        fields: ['Description'],
        count: 1,
        note: '1 not looked up by its identity keys: Description stayed empty in what the load wrote',
      },
    ];

    expect(toLoadReportInfo({ ...report, keysLeftEmpty }).keysLeftEmpty).toEqual(keysLeftEmpty);
    expect(toLoadReportInfo(report)).not.toHaveProperty('keysLeftEmpty');
  });

  it('hands the panel the records sharing an identity key the target held fewer of', () => {
    // Said by the simulation alone: the report of the load dropped them.
    const keysShared = [{ objectApiName: 'Account', count: 2, inserted: 1, note: '1 inserted' }];

    expect(toLoadReportInfo({ ...report, keysShared }).keysShared).toEqual(keysShared);
    expect(toLoadReportInfo(report)).not.toHaveProperty('keysShared');
  });

  it('hands the panel the prices a target of one currency does not take', () => {
    const pricesStoodFor = [
      {
        objectApiName: 'PricebookEntry',
        count: 2,
        note: '2 not sent',
        leftOutIn: ['EUR'],
        keptIn: ['GBP'],
        writtenAs: 'USD',
      },
    ];

    expect(toLoadReportInfo({ ...report, pricesStoodFor }).pricesStoodFor).toEqual(pricesStoodFor);
    expect(toLoadReportInfo(report)).not.toHaveProperty('pricesStoodFor');
  });

  it('hands the panel per object the updates and the purge deletes sent again for a record lock', () => {
    const sentAgainForALock = [
      { objectApiName: 'Order', write: 'update' as const, rows: 2, written: 1, stillLocked: 1 },
      { objectApiName: 'Account', write: 'delete' as const, rows: 3, written: 3, stillLocked: 0 },
    ];

    expect(toLoadReportInfo({ ...report, sentAgainForALock }).sentAgainForALock).toEqual(
      sentAgainForALock,
    );
    expect(toLoadReportInfo(report)).not.toHaveProperty('sentAgainForALock');
  });
});
