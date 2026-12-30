/**
 * A record a validation rule of the target refuses for its email address, the
 * rule's error at the top of the page, through each of the panel's writes: the
 * handler, the writer it builds and the module behind it, over an org that
 * refuses every form of an address (`ruledContactsOrg.ts`). Nothing in the
 * refusal names a field: a write whose handler does not hand its module the
 * reads of the target leaves the record out.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  SeedTemplate,
  SyncConfig,
} from '@sandforge/shared';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
  connectionAnnouncing: vi.fn(),
  sessionRefusedOn: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import {
  connectionAnnouncing,
  getJsforceConnection,
} from '../../core/connection/ConnectionHelper.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { BackupRecordStore } from '../../modules/dataops/BackupRecordStore.js';
import { buildFrozenManifest } from '../../modules/frozendataset/index.js';
import type { CometdTransport } from '../../modules/realtime/cometdTransport.js';
import {
  SeedOrchestrator,
  type SeedOrchestratorDependencies,
} from '../../modules/seed/SeedOrchestrator.js';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import {
  SyncOrchestrator,
  type SyncOrchestratorDeps,
} from '../../modules/sync/SyncOrchestrator.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { RuledContactsOrg } from '../../test/ruledContactsOrg.js';
import { SlicedOrg } from '../../test/slicedOrg.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import { DataOpsHandler } from './DataOpsHandler.js';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { liveOrgAccess, RealtimeHandler } from './RealtimeHandler.js';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import { SyncOpsHandler } from './SyncOpsHandler.js';

const JANE = {
  Id: '003000000000001AAA',
  Key__c: 'K-1',
  LastName: 'Doe',
  Email: 'jane@acme.com',
  LastModifiedDate: '2026-09-23T10:00:00.000+0000',
};

/** What the target runs as records go: nothing. */
const QUIET = {
  read: async (_orgId: string, objects: readonly string[]): Promise<ForgeTargetAutomation> => ({
    objectsRead: [...objects],
    objects: [],
    bypassGrants: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  }),
};

describe('a record a rule refuses for its address with its error at the top of the page', () => {
  let dir: string;
  let deps: HandlerDeps;
  let source: RuledContactsOrg;
  let target: RuledContactsOrg;

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-refusal-on-no-field-'));
    source = new RuledContactsOrg([JANE]);
    target = new RuledContactsOrg();
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) =>
        (orgId === 'src-org' ? source.connection : target.connection) as never,
    );
    vi.mocked(connectionAnnouncing).mockImplementation(async () => target.connection as never);
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'DEV' })) },
      orgRegistry: {},
      configStore,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      services: {
        getSandforgeSetting: (_key: string, fallback: unknown) => fallback,
        isAIEnabled: () => false,
        aiClient: () => ({ chat: () => Promise.reject(new Error('no AI in this test')) }),
        syncOrchestrator: (d: SyncOrchestratorDeps) => new SyncOrchestrator(d),
        seedOrchestrator: (d: SeedOrchestratorDependencies) => new SeedOrchestrator(d),
      },
      nextId: () => `out-${++n}`,
    } as unknown as HandlerDeps;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const request = (type: string, payload: Record<string, unknown>) =>
    inboundRequest({ id: `req-${type}`, type, timestamp: Date.now(), payload } as BaseMessage);
  /** The payload of the last message of `type` posted to the panel. */
  const posted = (type: string): Record<string, unknown> | undefined =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === type)
      .at(-1)?.payload;

  /** The contact went under two addresses no one has, then without one, once the rule was read. */
  const wentInWithoutItsAddress = (): void => {
    expect(target.sent.map((row) => row['Email'])).toEqual([
      expect.stringMatching(/\.(?:invalid|example)$/),
      expect.stringMatching(/\.test$/),
      undefined,
    ]);
    expect(target.contacts).toHaveLength(1);
    expect(target.contacts[0]?.['Email'] ?? null).toBeNull();
    const ofRules = target.rules.asked.filter((soql) => soql.includes('FROM ValidationRule'));
    expect(ofRules).toEqual([
      expect.stringContaining("EntityDefinition.QualifiedApiName IN ('Contact')"),
      expect.stringMatching(/^SELECT Metadata FROM ValidationRule WHERE Id = /),
    ]);
  };

  it('goes in without it by a Sync run', async () => {
    const handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET);
    handler.setRunCreations(nodeSyncRunCreations(dir));

    await handler.executeScheduled(
      {
        id: 'cfg-contacts',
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
      } satisfies SyncConfig,
      'schedule',
    );

    wentInWithoutItsAddress();
  });

  it('goes in without it by a Real-Time session', async () => {
    const handlers = new Map<string, (message: unknown) => void>();
    const transport: CometdTransport = {
      subscribe: async (channel, _from, onMessage) => {
        handlers.set(channel, onMessage);
      },
      onDown: () => undefined,
      onNetwork: () => undefined,
      heardAt: () => undefined,
      disconnect: vi.fn(),
    };
    const handler = new RealtimeHandler(deps, {
      ...liveOrgAccess(deps),
      openTransport: async () => transport,
    });
    await handler.handle(
      request('realtime:start', {
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        watchedObjects: ['Contact'],
        apply: [
          {
            objectApiName: 'Contact',
            match: { kind: 'externalId', field: 'Key__c' },
            applyDeletes: false,
          },
        ],
        conflictStrategy: 'source_wins',
        flushIntervalMs: 150,
        maxBatchSize: 100,
      }),
    );
    const { Id, Key__c, LastName, Email } = JANE;
    handlers.get('/data/ContactChangeEvent')?.({
      event: { replayId: 7 },
      payload: {
        ChangeEventHeader: {
          entityName: 'Contact',
          changeType: 'CREATE',
          recordIds: [Id],
          commitTimestamp: Date.parse(JANE.LastModifiedDate),
          changedFields: [],
        },
        Key__c,
        LastName,
        Email,
      },
    });
    await vi.waitFor(() => expect(target.contacts).toHaveLength(1));
    await handler.handle(
      request('realtime:stop', { sessionId: posted('realtime:started')?.['sessionId'] }),
    );

    expect(posted('realtime:stopped')).toBeDefined();
    wentInWithoutItsAddress();
  });

  it('goes in without it by a seed from a template', async () => {
    const template: SeedTemplate = {
      id: 'tpl-contacts',
      name: 'contacts',
      description: '',
      version: 1,
      strategy: 'faker',
      objects: [
        {
          objectApiName: 'Contact',
          recordCount: 1,
          batchSize: 200,
          insertOrder: 0,
          excludedFields: ['Key__c'],
          fieldRules: [
            { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
            { fieldApiName: 'Email', ruleType: 'static', config: { staticValue: JANE.Email } },
          ],
        },
      ],
      tags: [],
      createdAt: '2026-12-27T00:00:00Z',
      updatedAt: '2026-12-27T00:00:00Z',
    };
    await new SeedOpsHandler(deps).handle(
      request('seed:execute', { orgId: 'tgt-org', template, dryRun: false, locale: 'en_US' }),
    );

    wentInWithoutItsAddress();
  });

  it('goes in without it by an import of a CSV file', async () => {
    const handler = new SeedCsvHandler(deps);
    handler.setTargetAutomation(QUIET);

    await handler.handle(
      request('seed:csv:execute', {
        orgId: 'tgt-org',
        objectApiName: 'Contact',
        records: [{ last: 'Doe', mail: JANE.Email }],
        columnMappings: [
          {
            csvHeader: 'last',
            sfFieldApiName: 'LastName',
            sfFieldType: 'string',
            sfFieldLength: 80,
          },
          { csvHeader: 'mail', sfFieldApiName: 'Email', sfFieldType: 'email', sfFieldLength: 80 },
        ],
      }),
    );

    wentInWithoutItsAddress();
  });

  it('goes in without it by a copy of records from another org', async () => {
    const handler = new SeedCloneHandler(deps);
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: [{ objectApiName: 'Contact' }],
    };
    await handler.handle(request('seed:clone:preview', payload));
    await handler.handle(
      request('seed:clone:execute', { ...payload, previewId: 'req-seed:clone:preview' }),
    );

    wentInWithoutItsAddress();
  });

  describe('loaded from a frozen dataset', () => {
    /** Loads the contacts of `addresses`, unreachable as a dataset holds them, by the panel. */
    async function loaded(...addresses: string[]): Promise<void> {
      const datasetDir = path.join(dir, 'dataset');
      fs.mkdirSync(path.join(datasetDir, 'data'), { recursive: true });
      const on = '2026-09-01T00:00:00.000Z';
      fs.writeFileSync(
        path.join(datasetDir, 'manifest.json'),
        JSON.stringify(
          buildFrozenManifest({
            version: '1.0.0',
            source: { orgId: '00D000000000002AAA', decisionDate: '2026-09-01' },
            saltFingerprint: 'abcdef012345',
            rulesVersion: '1.0.0',
            volumetry: { budgetMax: 100, measured: {}, measuredAt: on },
            nonReidentification: { passed: true, checks: [], author: 'qa', checkedAt: on },
            author: 'qa',
          }),
        ),
      );
      fs.writeFileSync(
        path.join(datasetDir, 'data', 'Contact.json'),
        JSON.stringify({
          objectApiName: 'Contact',
          records: addresses.map((Email, i) => ({
            referenceId: `C${i}`,
            fields: { LastName: `Doe ${i}`, Email: `${Email}.invalid` },
          })),
        }),
      );
      deps.configStore.set(
        'frozen:config',
        { rootObject: 'Contact', axes: [], edgeCases: [], sasDir: dir },
        'frozen',
      );
      const handler = new FrozenDatasetHandler(deps);
      handler.setTargetAutomation(QUIET);

      await handler.handle(request('frozen:load', { targetOrgId: 'tgt-org' }));

      expect(posted('frozen:load:error')).toBeUndefined();
    }

    const entry = () => new AuditTrailStore(deps.configStore).list().entries[0];

    it('goes in without it', async () => {
      await loaded(JANE.Email);

      wentInWithoutItsAddress();
    });

    it('is counted short of a field in the audit trail when it went without it, and not when it holds another form', async () => {
      target = new RuledContactsOrg([], (email) => email !== 'jane@acme.com.test');

      await loaded(JANE.Email, 'john@acme.com');

      expect(target.contacts.map((row) => row['Email'])).toEqual(['jane@acme.com.test', undefined]);
      expect(entry()).toMatchObject({
        action: 'frozen_load',
        objects: [{ objectApiName: 'Contact', created: 2, writtenWithoutFields: 1 }],
        details: { contactPointOtherForm: 1, contactPointWithoutField: 1 },
      });
    });

    it('is not counted short of a field at all when each holds another form of its address', async () => {
      target = new RuledContactsOrg([], (email) => !email.endsWith('.test'));

      await loaded(JANE.Email);

      const [contacts] = entry()?.objects ?? [];
      expect(contacts).toMatchObject({ created: 1 });
      expect(contacts).not.toHaveProperty('writtenWithoutFields');
      expect(entry()?.details).toMatchObject({
        contactPointOtherForm: 1,
        contactPointWithoutField: 0,
      });
    });
  });

  describe('masked in place', () => {
    const ORG_ID = '00D000000000001AAA';
    const MAILING = {
      MailingStreet: '1 rue Example',
      MailingCity: 'Paris',
      MailingPostalCode: '75001',
    };
    const MESSAGE = 'This contact cannot be saved as it is';

    /** Masks one contact in an org whose rule, of `formula`, refuses `refuses`; what it holds then. */
    async function masked(formula: string, refuses: (sent: Record<string, unknown>) => boolean) {
      const rules = new ValidationRulesOrg([
        { object: 'Contact', name: 'No_Reach', message: MESSAGE, formula },
      ]);
      const org = new SlicedOrg(
        [
          {
            Id: JANE.Id,
            FirstName: 'Jane',
            LastName: 'Doe',
            Email: JANE.Email,
            Phone: '+33 1 42 68 53 00',
            Reach__c: 'Morning',
            ...MAILING,
            CreatedDate: '2020-01-01T00:00:00.000Z',
          },
        ],
        {
          types: { Email: 'email', Phone: 'phone' },
          rule: (sent) => (refuses(sent) ? MESSAGE : undefined),
        },
      );
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...org.connection,
        tooling: {
          query: async (soql: string) => {
            const records = await rules.tooling(soql);
            return { done: true, totalSize: records.length, records };
          },
        },
      } as never);
      const files = new Map<string, string>();
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        alias: 'uat',
        orgType: 'Sandbox',
        orgId: ORG_ID,
      } as never);
      const handler = new DataOpsHandler(deps);
      handler.setTargetAutomation(QUIET);
      handler.setDuplicatesSettle(0);
      handler.setBackupRecordStore(
        new BackupRecordStore({
          storagePath: '/storage',
          readFile: async (p) => files.get(p) ?? '',
          writeFile: async (p, content) => void files.set(p, content),
          appendFile: async (p, content) => void files.set(p, (files.get(p) ?? '') + content),
          exists: async (p) => files.has(p),
          readLines: async function* (p) {
            yield* (files.get(p) ?? '').split('\n');
          },
          mkdir: async () => undefined,
          rm: async (p) => void files.delete(p),
          listFiles: async () => [],
        }),
      );
      await handler.handle(
        request('dataops:anonymize', {
          orgId: 'uat',
          templateId: 'tpl-gdpr-standard',
          objects: ['Contact'],
          snapshot: true,
        }),
      );
      expect(posted('dataops:error')).toBeUndefined();
      expect(rules.asked).toHaveLength(2);
      return {
        held: org.row(JANE.Id),
        updates: org.journal.filter((call) => call.kind === 'update').length,
      };
    }

    it('keeps its first masked email when the rule reads the phone alone, which is emptied last', async () => {
      const { held, updates } = await masked(
        'NOT(ISBLANK(Phone))',
        (sent) => sent['Phone'] != null,
      );

      expect(updates).toBeGreaterThan(2);
      expect(held?.['Phone']).toBeNull();
      expect(held?.['Email']).not.toBe(JANE.Email);
      expect(held?.['Email']).not.toMatch(/\.test$/);
      expect(held?.['FirstName']).not.toBe('Jane');
    });

    it('is masked but for its first name when the rule reads that alone and lets it not change', async () => {
      const { held } = await masked('ISCHANGED(FirstName)', (sent) => 'FirstName' in sent);

      expect(held).toMatchObject({ FirstName: 'Jane' });
      expect(held?.['LastName']).not.toBe('Doe');
      expect(held?.['Email']).not.toBe(JANE.Email);
      expect(held?.['Phone']).not.toBe('+33 1 42 68 53 00');
    });

    it('is sent once, and stays as it was, when the rule reads a plain field of it and neither', async () => {
      const { held, updates } = await masked('ISPICKVAL(Reach__c, "Morning")', () => true);

      expect(updates).toBe(1);
      expect(held).toMatchObject({ FirstName: 'Jane', Email: JANE.Email });
    });
  });
});
