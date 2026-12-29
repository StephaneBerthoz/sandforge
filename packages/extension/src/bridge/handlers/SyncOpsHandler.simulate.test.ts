import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { panelWayOut } from '../../modules/sync/earlierRunOpen.js';
import type { BaseMessage, ForgeTargetAutomation, SyncSimulationResult } from '@sandforge/shared';
import { SyncOpsHandler } from './SyncOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { SyncOrchestrator } from '../../modules/sync/SyncOrchestrator.js';
import type { SyncOrchestratorDeps } from '../../modules/sync/SyncOrchestrator.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** An in-memory config store, enough for the audit trail and the history. */
function memoryConfigStore(): HandlerDeps['configStore'] {
  const data = new Map<string, { value: unknown; category: string }>();
  return {
    get: (key: string) => data.get(key)?.value,
    set: (key: string, value: unknown, category = 'default') => {
      data.set(key, { value: JSON.parse(JSON.stringify(value)), category });
    },
    delete: (key: string) => data.delete(key),
    has: (key: string) => data.has(key),
    getByCategory: (category: string) =>
      Object.fromEntries(
        [...data].filter(([, e]) => e.category === category).map(([k, e]) => [k, e.value]),
      ),
    getAllKeys: () => [...data.keys()],
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  } as unknown as HandlerDeps['configStore'];
}

function createDeps(): HandlerDeps {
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
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    infraServices: {
      productionGuard: new ProductionGuard(),
    } as unknown as HandlerDeps['infraServices'],
    services: {
      getSandforgeSetting: (_key: string, fallback: unknown) => fallback,
      syncOrchestrator: (d: SyncOrchestratorDeps) => new SyncOrchestrator(d),
    } as unknown as HandlerDeps['services'],
    nextId: () => `out-${++id}`,
  };
}

/** A config of one Account upsert on an External ID both orgs carry. */
function upsertConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'cfg-sim',
    name: 'sim',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [
      {
        objectApiName: 'Account',
        operation: 'upsert',
        externalIdField: 'Ext_Id__c',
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
    ...extra,
  };
}

const ACCOUNT_FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false },
  { name: 'Name', type: 'string', createable: true, updateable: true },
  { name: 'Ext_Id__c', type: 'string', createable: true, updateable: true },
];

/** The writes a connection would make: none may happen in a simulation. */
interface Writes {
  create: ReturnType<typeof vi.fn>;
  upsert: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

/**
 * Both orgs: the source holds two accounts, the target the first of them by
 * its External ID. Every query each org is asked is recorded.
 */
function mockOrgs(
  validationRules: Array<Record<string, unknown>> = [],
  fieldLabels: Array<Record<string, unknown>> = [],
  /** Each rule's formula by its id, which a Tooling composite reads. */
  formulas: Record<string, string> = {},
  /** The custom permissions the target's user holds. */
  held: string[] = [],
  /** Whether that user may assign permission sets. */
  mayAssign = true,
): {
  queries: Record<string, string[]>;
  writes: Writes;
  tooling: string[];
} {
  const queries: Record<string, string[]> = { 'src-org': [], 'tgt-org': [] };
  const tooling: string[] = [];
  const writes: Writes = {
    create: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
    destroy: vi.fn(),
  };
  vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
    const query = vi.fn(async (soql: string) => {
      queries[orgId].push(soql);
      if (orgId === 'src-org') {
        return {
          done: true,
          totalSize: 2,
          records: [
            { attributes: { type: 'Account' }, Id: '001S1', Name: 'Acme', Ext_Id__c: 'A-1' },
            { attributes: { type: 'Account' }, Id: '001S2', Name: 'Globex', Ext_Id__c: 'A-2' },
          ],
        };
      }
      if (soql.includes('FROM UserSetupEntityAccess')) {
        const records = held.map((DeveloperName) => ({ DeveloperName, NamespacePrefix: null }));
        return { done: true, totalSize: records.length, records };
      }
      if (soql.includes('FROM Organization')) {
        const records = [{ Id: '00D000000000002AAA', IsSandbox: true }];
        return { done: true, totalSize: 1, records };
      }
      if (soql.includes('FROM UserPermissionAccess')) {
        const records = [{ PermissionsAssignPermissionSets: mayAssign }];
        return { done: true, totalSize: 1, records };
      }
      return { done: true, totalSize: 1, records: [{ Ext_Id__c: 'A-1' }] };
    });
    return {
      query,
      queryMore: vi.fn(),
      describe: vi.fn(async () => ({ fields: ACCOUNT_FIELDS })),
      sobject: vi.fn(() => writes),
      // The target's validation rules, as its Tooling API lists them.
      tooling: {
        query: vi.fn(async (soql: string) => {
          tooling.push(`${orgId} ${soql}`);
          // The fields of an object with their labels, which a rule's field
          // is named by on a French org.
          const records = soql.includes('FROM FieldDefinition') ? fieldLabels : validationRules;
          return { done: true, totalSize: records.length, records };
        }),
        queryMore: vi.fn(),
      },
      // The rules' formulas, five a Tooling composite.
      version: '66.0',
      request: vi.fn(async (request: { url: string; body: string }) => {
        // The limits the run's gate reads: room for every record.
        if (request.url === '/limits') return { DataStorageMB: { Max: 5, Remaining: 4 } };
        tooling.push(`${orgId} ${request.url}`);
        const asked = (JSON.parse(request.body) as { compositeRequest: Array<{ url: string }> })
          .compositeRequest;
        return {
          compositeResponse: asked.map((sub, index) => {
            const id = /Id%20%3D%20'([^']+)'/.exec(sub.url)?.[1] ?? '';
            const formula = formulas[id];
            return {
              referenceId: `q${index}`,
              httpStatusCode: 200,
              body: {
                records: formula ? [{ Metadata: { errorConditionFormula: formula } }] : [],
              },
            };
          }),
        };
      }),
      limitInfo: undefined,
    } as never;
  });
  return { queries, writes, tooling };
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

/** Every message the handler posted, of one type. */
function posted(
  deps: HandlerDeps,
  type: string,
): Array<BaseMessage & { payload: Record<string, unknown>; correlationId?: string }> {
  return vi
    .mocked(deps.broker.postToWebview)
    .mock.calls.map(
      ([m]) => m as BaseMessage & { payload: Record<string, unknown>; correlationId?: string },
    )
    .filter((m) => m.type === type);
}

function simulate(handler: SyncOpsHandler, id: string, config: Record<string, unknown>) {
  return handler.handle(
    inboundRequest({
      id,
      type: 'sync:simulate',
      timestamp: Date.now(),
      payload: { config },
    } as BaseMessage),
  );
}

describe('sync:simulate', () => {
  let deps: HandlerDeps;
  let handler: SyncOpsHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    deps = createDeps();
    handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET_TARGET);
  });

  it('says per object what the run would insert and update, and writes nothing', async () => {
    const { queries, writes } = mockOrgs();

    await simulate(handler, 'sim-1', upsertConfig());

    const [answer] = posted(deps, 'sync:simulate:response');
    expect(answer.correlationId).toBe('sim-1');
    const result = answer.payload as unknown as SyncSimulationResult;
    expect(result.operationId).toBe('sim-1');
    expect(result.objects).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        operation: 'upsert',
        read: 2,
        insert: 1,
        update: 1,
        refused: 0,
      }),
    ]);
    // The target was asked for the keys, not written to.
    expect(queries['tgt-org']).toEqual([
      "SELECT Ext_Id__c FROM Account WHERE Ext_Id__c IN ('A-1', 'A-2')",
    ]);
    expect(writes.create).not.toHaveBeenCalled();
    expect(writes.upsert).not.toHaveBeenCalled();
    expect(writes.update).not.toHaveBeenCalled();
    expect(writes.destroy).not.toHaveBeenCalled();
  });

  it('says the bound each object is read to, and the objects whose read it cut, which the toast alone said', async () => {
    mockOrgs();

    await simulate(handler, 'sim-bound-default', upsertConfig());

    const whole = posted(deps, 'sync:simulate:response')[0]?.payload as unknown as
      | SyncSimulationResult
      | undefined;
    expect(whole?.readCap).toBe(50_000);
    expect(whole?.cutAtReadCap).toBeUndefined();

    // Set to one record: the source's two accounts are read to the first.
    deps.services = {
      ...deps.services,
      getSandforgeSetting: (key: string, fallback: unknown) =>
        key === 'sync.maxRecordsPerObject' ? 1 : fallback,
    } as unknown as HandlerDeps['services'];
    handler = new SyncOpsHandler(deps);
    handler.setTargetAutomation(QUIET_TARGET);
    mockOrgs();

    await simulate(handler, 'sim-bound-one', upsertConfig());

    const cut = posted(deps, 'sync:simulate:response').find(
      (message) => message.correlationId === 'sim-bound-one',
    )?.payload as unknown as SyncSimulationResult | undefined;
    expect(cut?.objects[0]).toMatchObject({ objectApiName: 'Account', read: 1 });
    expect(cut?.readCap).toBe(1);
    expect(cut?.cutAtReadCap).toEqual(['Account']);
  });

  it("lists the target's active validation rules on the object it would write", async () => {
    const { tooling } = mockOrgs([
      {
        Id: '03d000000000001AAA',
        ValidationName: 'Siret_Format',
        NamespacePrefix: null,
        ErrorDisplayField: 'Siret__c',
        ErrorMessage: 'SIRET: 14 digits',
        EntityDefinition: { QualifiedApiName: 'Account' },
      },
    ]);

    await simulate(handler, 'sim-rules', upsertConfig());

    const result = posted(deps, 'sync:simulate:response')[0]
      .payload as unknown as SyncSimulationResult;
    expect(result.objects[0].validationRules).toEqual([
      { name: 'Siret_Format', message: 'SIRET: 14 digits', field: 'Siret__c' },
    ]);
    // Read from the target, the org the run writes to.
    expect(tooling[0]).toMatch(/^tgt-org SELECT .* FROM ValidationRule WHERE Active = true/);
  });

  it('reads each rule formula on the target, and leaves out of an insert a rule that refuses only a change', async () => {
    const rule = (n: number, name: string) => ({
      Id: `03d00000000000${n}AAA`,
      ValidationName: name,
      NamespacePrefix: null,
      ErrorDisplayField: null,
      ErrorMessage: `${name} message`,
      EntityDefinition: { QualifiedApiName: 'Account' },
    });
    const { tooling } = mockOrgs(
      [rule(1, 'Siret_Format'), rule(2, 'NoChangeFromStatusApproved')],
      [],
      {
        '03d000000000001AAA': 'NOT(REGEX(Siret__c, "[0-9]{14}"))',
        '03d000000000002AAA':
          'AND(ISCHANGED(Status__c), ISPICKVAL(PRIORVALUE(Status__c), "Approved"))',
      },
    );
    const config = upsertConfig();
    const [account] = config.objects as Array<Record<string, unknown>>;

    await simulate(handler, 'sim-insert-rules', {
      ...config,
      objects: [{ ...account, operation: 'insert', externalIdField: undefined }],
    });

    const result = posted(deps, 'sync:simulate:response')[0]
      .payload as unknown as SyncSimulationResult;
    expect(result.objects[0].validationRules).toEqual([
      { name: 'Siret_Format', message: 'Siret_Format message' },
    ]);
    expect(result.objects[0].notes.join('\n')).toContain('NoChangeFromStatusApproved');
    expect(tooling).toContain('tgt-org /tooling/composite');
  });

  it('lists no rule a custom permission of the user the run writes as lifts', async () => {
    const rule = (n: number, name: string) => ({
      Id: `03d00000000000${n}AAA`,
      ValidationName: name,
      NamespacePrefix: null,
      ErrorDisplayField: null,
      ErrorMessage: `${name} message`,
      EntityDefinition: { QualifiedApiName: 'Account' },
    });
    const listed = async (held: string[]) => {
      vi.mocked(deps.broker.postToWebview).mockClear();
      mockOrgs(
        [rule(1, 'Siret_Format'), rule(2, 'Name_Format')],
        [],
        {
          '03d000000000001AAA': 'AND(NOT($Permission.Skip_Rules), ISBLANK(Siret__c))',
          '03d000000000002AAA': 'ISBLANK(Name)',
        },
        held,
      );
      await simulate(handler, 'sim-rules-held', upsertConfig());
      const result = posted(deps, 'sync:simulate:response')[0]
        .payload as unknown as SyncSimulationResult;
      return result.objects[0].validationRules;
    };

    expect(await listed(['Skip_Rules'])).toEqual([
      { name: 'Name_Format', message: 'Name_Format message' },
    ]);
    // Without the permission it may refuse a record, and what lifts it is not handed over.
    expect(await listed([])).toEqual([
      { name: 'Name_Format', message: 'Name_Format message' },
      { name: 'Siret_Format', message: 'Siret_Format message' },
    ]);
  });

  describe('asked with the mute its run would take', () => {
    const rule = (n: number, name: string) => ({
      Id: `03d00000000000${n}AAA`,
      ValidationName: name,
      NamespacePrefix: null,
      ErrorDisplayField: null,
      ErrorMessage: `${name} message`,
      EntityDefinition: { QualifiedApiName: 'Account' },
    });
    /** A flow of the accounts a holder of Skip_Flows keeps quiet, whose set grants the rule's bypass too. */
    const BYPASSED = {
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
              permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
              messages: [{ kind: 'email', name: 'Welcome email', limit: 'SingleEmail' }],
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
      validationRuleBypasses: [
        { objectApiName: 'Account', name: 'Siret_Format', permissions: ['Skip_Rules'] },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    } as unknown as ForgeTargetAutomation;

    let leases: string;
    beforeEach(() => {
      leases = mkdtempSync(join(tmpdir(), 'sync-simulate-mute-'));
      handler.setTargetAutomation({ read: async () => BYPASSED });
      handler.setMuteLeases({ dir: leases });
    });
    afterEach(() => rmSync(leases, { recursive: true, force: true }));

    const simulated = async (
      muteAutomation: boolean,
      mayAssign = true,
    ): Promise<{ result: SyncSimulationResult; writes: Writes }> => {
      const { writes } = mockOrgs(
        [rule(1, 'Siret_Format'), rule(2, 'Name_Format')],
        [],
        {
          '03d000000000001AAA': 'AND(NOT($Permission.Skip_Rules), ISBLANK(Siret__c))',
          '03d000000000002AAA': 'ISBLANK(Name)',
        },
        [],
        mayAssign,
      );
      await handler.handle(
        inboundRequest({
          id: 'sim-muted',
          type: 'sync:simulate',
          timestamp: Date.now(),
          payload: { config: upsertConfig(), ...(muteAutomation ? { muteAutomation } : {}) },
        } as BaseMessage),
      );
      return {
        result: posted(deps, 'sync:simulate:response')[0]
          .payload as unknown as SyncSimulationResult,
        writes,
      };
    };
    const rulesOf = (result: SyncSimulationResult): string[] | undefined =>
      result.objects[0].validationRules?.map(({ name }) => name);

    it('lists no rule that mute lifts, says what it would do, and assigns nothing', async () => {
      const { result, writes } = await simulated(true);

      expect(rulesOf(result)).toEqual(['Name_Format']);
      expect(result.mutedAutomation).toMatchObject({
        state: 'planned',
        permissions: ['Skip_Flows'],
        alsoLifted: [{ kind: 'validationRule', name: 'Siret_Format', permissionSet: 'PS_Skip' }],
      });
      expect(result.muteRefused).toBeUndefined();
      // Measured on what still runs once it is muted, the mute's own requests counted.
      expect(result.writeCheck?.emails).toEqual([]);
      expect(result.writeCheck?.apiRequests?.parts?.mute).toBeGreaterThan(0);
      expect(writes.create).not.toHaveBeenCalled();
    });

    it('lists it, and says of no mute, when it is not asked', async () => {
      const { result } = await simulated(false);

      expect(rulesOf(result)).toEqual(['Name_Format', 'Siret_Format']);
      expect(result.mutedAutomation).toBeUndefined();
      expect(result.writeCheck?.emails).toMatchObject([{ limit: 'SingleEmail', emails: 2 }]);
      expect(result.writeCheck?.apiRequests?.parts?.mute).toBeUndefined();
    });

    it('lists it, and says why the run would be refused, when its user cannot assign the set', async () => {
      const { result } = await simulated(true, false);

      expect(rulesOf(result)).toEqual(['Name_Format', 'Siret_Format']);
      expect(result.muteRefused).toContain('cannot assign permission sets');
      expect(result.mutedAutomation).toBeUndefined();
    });
  });

  it("names the field of a rule a French target answers by its label, as Frozen's preview does", async () => {
    const { tooling } = mockOrgs(
      [
        {
          Id: '03d000000000001AAA',
          ValidationName: 'Siret_Format',
          NamespacePrefix: null,
          // As a French org answers it: the field's label.
          ErrorDisplayField: 'Numéro SIRET',
          ErrorMessage: 'SIRET : 14 chiffres',
          EntityDefinition: { QualifiedApiName: 'Account' },
        },
      ],
      [
        { QualifiedApiName: 'Name', Label: 'Nom du compte' },
        { QualifiedApiName: 'Siret__c', Label: 'Numéro SIRET' },
      ],
    );

    await simulate(handler, 'sim-rules-fr', upsertConfig());

    const result = posted(deps, 'sync:simulate:response')[0]
      .payload as unknown as SyncSimulationResult;
    expect(result.objects[0].validationRules).toEqual([
      { name: 'Siret_Format', message: 'SIRET : 14 chiffres', field: 'Siret__c' },
    ]);
    expect(tooling).toContain(
      "tgt-org SELECT QualifiedApiName, Label FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account'",
    );
  });

  it('leaves no trace of a write: no audit entry, a completion that says it was simulated', async () => {
    mockOrgs();
    const tracker = new LiveOperationTracker();
    handler.setLiveOperationTracker(tracker);

    await simulate(handler, 'sim-2', upsertConfig());

    expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([]);
    expect(posted(deps, 'operation:completed')).toEqual([
      expect.objectContaining({
        payload: { operationId: 'sim-2', result: { status: 'success', simulated: true } },
      }),
    ]);
    expect(tracker.get('sim-2')?.status).toBe('completed');
    // Listed with a Cancel and no Pause: a simulation has no pause to hold.
    expect(tracker.get('sim-2')?.pausable).toBeUndefined();
    tracker.dispose();
  });

  it('refuses what a run would refuse before reading anything', async () => {
    mockOrgs();

    await simulate(handler, 'sim-3', upsertConfig({ conflictStrategy: 'manual' }));

    const [error] = posted(deps, 'sync:error');
    expect(error.correlationId).toBe('sim-3');
    expect(String(error.payload.message)).toContain('Manual conflict review is not available');
    expect(getJsforceConnection).not.toHaveBeenCalled();
    expect(posted(deps, 'sync:simulate:response')).toEqual([]);
  });

  it('reads the runs this window keeps, as the run it stands for reads them', async () => {
    mockOrgs();
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-simulate-runs-'));
    const runs = nodeSyncRunCreations(dir);
    handler.setRunCreations(runs);
    let given: SyncOrchestratorDeps['earlierRuns'];
    deps.services = {
      getSandforgeSetting: (_key: string, fallback: unknown) => fallback,
      syncOrchestrator: (d: SyncOrchestratorDeps) => {
        given = d.earlierRuns;
        return new SyncOrchestrator(d);
      },
    } as unknown as HandlerDeps['services'];

    try {
      await simulate(handler, 'sim-runs', upsertConfig());
      await vi.waitFor(() => expect(posted(deps, 'sync:simulate:response')).toHaveLength(1));

      expect(given?.target).toMatchObject({ targetOrgId: upsertConfig().targetOrgId });
      expect(given?.pathOf('run-1')).toBe(runs.pathOf('run-1'));
      expect(given?.wayOut).toBe(panelWayOut);
      expect(await given?.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is listed in the registry, where a cancel stops it as aborted', async () => {
    mockOrgs();
    const registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    deps.services = {
      getSandforgeSetting: (_key: string, fallback: unknown) => fallback,
      syncOrchestrator: (d: SyncOrchestratorDeps) => {
        const real = new SyncOrchestrator(d);
        return {
          simulate: async (config: Parameters<SyncOrchestrator['simulate']>[0]) => {
            await held;
            return real.simulate(config);
          },
        };
      },
    } as unknown as HandlerDeps['services'];

    await simulate(handler, 'sim-4', upsertConfig());
    expect(registry.get('sim-4')?.status).toBe('running');

    registry.abort('sim-4');
    release();

    await vi.waitFor(() => expect(posted(deps, 'sync:simulate:response')).toHaveLength(1));
    const result = posted(deps, 'sync:simulate:response')[0]
      .payload as unknown as SyncSimulationResult;
    expect(result.cancelled).toBe(true);
    expect(result.objects).toEqual([]);
    expect(posted(deps, 'operation:completed')).toEqual([
      expect.objectContaining({ payload: { operationId: 'sim-4', result: { aborted: true } } }),
    ]);
  });
});

describe('sync:pause and sync:resume', () => {
  let deps: HandlerDeps;
  let handler: SyncOpsHandler;
  let tracker: LiveOperationTracker;

  beforeEach(() => {
    vi.clearAllMocks();
    clearDescribeCache();
    deps = createDeps();
    handler = new SyncOpsHandler(deps);
    tracker = new LiveOperationTracker();
    handler.setLiveOperationTracker(tracker);
    handler.setRegistry(new BackgroundOperationRegistry());
  });

  afterEach(() => {
    tracker.dispose();
  });

  function control(type: 'sync:pause' | 'sync:resume', id: string, operationId: string) {
    return handler.handle(
      inboundRequest({ id, type, timestamp: Date.now(), payload: { operationId } } as BaseMessage),
    );
  }

  it('hold a running sync and let it go on, through the pause its engine waits on', async () => {
    mockOrgs();
    let gate: SyncOrchestratorDeps['pauseGate'];
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    deps.services = {
      getSandforgeSetting: (_key: string, fallback: unknown) => fallback,
      syncOrchestrator: (d: SyncOrchestratorDeps) => {
        gate = d.pauseGate;
        return {
          execute: async () => {
            await finished;
            await d.pauseGate?.whilePaused(d.signal);
            return {
              configId: 'cfg-sim',
              operationId: 'run',
              status: 'success',
              objectResults: [],
              totalProcessed: 0,
              totalSuccess: 0,
              totalFailed: 0,
              totalSkipped: 0,
              duration: 1,
              timestamp: '2026-10-06T00:00:00.000Z',
            };
          },
        };
      },
    } as unknown as HandlerDeps['services'];

    await handler.handle(
      inboundRequest({
        id: 'run-1',
        type: 'sync:execute',
        timestamp: Date.now(),
        payload: { config: upsertConfig() },
      } as BaseMessage),
    );
    await vi.waitFor(() => expect(gate).toBeDefined());
    // Live Operations offers its Pause on the run, which reaches this gate.
    expect(tracker.get('run-1')?.pausable).toBe(true);

    await control('sync:pause', 'pause-1', 'run-1');
    expect(posted(deps, 'sync:pause:response')[0].payload).toEqual({
      success: true,
      operationId: 'run-1',
      paused: true,
    });
    expect(gate?.isPaused).toBe(true);
    expect(tracker.get('run-1')?.status).toBe('paused');

    // Held where the engine waits: no answer while paused.
    finish();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(posted(deps, 'sync:execute:response')).toEqual([]);

    await control('sync:resume', 'resume-1', 'run-1');
    expect(posted(deps, 'sync:resume:response')[0].payload).toEqual({
      success: true,
      operationId: 'run-1',
      paused: false,
    });
    await vi.waitFor(() => expect(posted(deps, 'sync:execute:response')).toHaveLength(1));
    expect(tracker.get('run-1')?.status).toBe('completed');

    // Over, the run has no pause left to set.
    await control('sync:pause', 'pause-2', 'run-1');
    expect(posted(deps, 'sync:pause:response')[1].payload).toMatchObject({
      success: false,
      operationId: 'run-1',
      paused: false,
    });
  });

  it('say so, and do nothing, for a run that is not under way', async () => {
    await control('sync:resume', 'resume-x', 'no-such-run');

    const [answer] = posted(deps, 'sync:resume:response');
    expect(answer.correlationId).toBe('resume-x');
    expect(answer.payload).toMatchObject({ success: false, paused: false });
    expect(String(answer.payload.error)).toContain('No sync with this id is running');
  });

  it('refuse a request that names no run', async () => {
    await handler.handle(
      inboundRequest({
        id: 'pause-bad',
        type: 'sync:pause',
        timestamp: Date.now(),
        payload: {},
      } as BaseMessage),
    );

    expect(posted(deps, 'sync:error')).toHaveLength(1);
    expect(posted(deps, 'sync:pause:response')).toEqual([]);
  });
});
