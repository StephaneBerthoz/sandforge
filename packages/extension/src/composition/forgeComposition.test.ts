import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Connection } from 'jsforce';
import type { ForgeConfig } from '@sandforge/shared';
import { buildSyntheticForgeGraph } from '@sandforge/shared';
import { countingDiscovery } from '../modules/forge/discoveryRequests.js';

/** What VS Code calls when a setting changes, as the listeners registered below gave it. */
type ConfigurationListener = (event: {
  affectsConfiguration: (section: string) => boolean;
}) => void;
const configurationListeners = vi.hoisted((): ConfigurationListener[] => []);

vi.mock('vscode', () => ({
  workspace: {
    workspaceFolders: undefined,
    onDidChangeConfiguration: (listener: ConfigurationListener) => {
      configurationListeners.push(listener);
      return { dispose: () => undefined };
    },
  },
}));
vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
// The real write, unless a test makes one job lost: one read back for ten
// minutes of Forge's waits is too long to sit through.
vi.mock('../modules/forge/forgeBulkWrite.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../modules/forge/forgeBulkWrite.js')>();
  return { ...actual, forgeBulkWrite: vi.fn(actual.forgeBulkWrite) };
});

import { getJsforceConnection } from '../core/connection/ConnectionHelper.js';
import { BulkJobLostError, forgeBulkWrite } from '../modules/forge/forgeBulkWrite.js';
import {
  initForgeComposition,
  registerForgeGraphViewListener,
  toForgeObjectDescribe,
} from './forgeComposition.js';
import type { ForgeCompositionDeps } from './forgeComposition.js';
import type { ForgeOrchestrator } from '../modules/forge/ForgeOrchestrator.js';
import type { ForgeServices } from '../bridge/handlers/ForgeHandler.js';
import { ForgeRemovalPlanStore } from '../modules/forge/ForgeRemovalPlanStore.js';
import { MovedDates } from '../modules/forge/movedDates.js';
import { PIIDetector } from '../core/precheck/PIIDetector.js';
import { SchemaCache } from '../core/metadata/SchemaCache.js';
import { BulkApiManager } from '../core/engine/BulkApiManager.js';
import type { ForgeExecutor, ForgeExecutorDeps } from '../modules/forge/ForgeExecutor.js';
import { MemoryRemovalOrg, type MemoryOrgRequest } from '../test/memoryRemovalOrg.js';

/** A field as jsforce's describe returns it, reduced to what Forge reads. */
function field(name: string, type: string, referenceTo: string[] = []) {
  return {
    name,
    type,
    createable: type !== 'id',
    nillable: type !== 'id',
    referenceTo,
    relationshipName: referenceTo.length > 0 ? name.replace(/Id$/, '') : null,
    cascadeDelete: false,
    picklistValues: [],
    externalId: false,
  };
}

/** Account with two children: discovery at depth `direct` finds three objects. */
const DESCRIBES: Record<string, unknown> = {
  Account: {
    name: 'Account',
    createable: true,
    fields: [field('Id', 'id'), field('Name', 'string')],
    childRelationships: [
      { childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' },
      { childSObject: 'Opportunity', field: 'AccountId', relationshipName: 'Opportunities' },
    ],
  },
  Contact: {
    name: 'Contact',
    createable: true,
    fields: [
      field('Id', 'id'),
      field('LastName', 'string'),
      field('AccountId', 'reference', ['Account']),
    ],
    childRelationships: [],
  },
  Opportunity: {
    name: 'Opportunity',
    createable: true,
    fields: [
      field('Id', 'id'),
      field('Name', 'string'),
      field('AccountId', 'reference', ['Account']),
    ],
    childRelationships: [],
  },
};

const PREFIX: Record<string, string> = { Account: '001', Contact: '003', Opportunity: '006' };

/** An 18-character id for `object`, numbered `n`. */
function sfId(object: string, n: number): string {
  return `${PREFIX[object]}${String(n).padStart(12, '0')}AAA`;
}

/** Describe calls per `org::object`, across every connection handed out. */
let describeCalls: Map<string, number>;

/** The statements every connection was sent, as `org: soql`. */
let queriesSent: string[];

/** The headers each create sent, in the order the creates went out. */
let createHeaders: Array<{ objectApiName: string; headers?: Record<string, string> }>;

/** What a query answers: rows of the object asked, or the permissions of the user. */
interface QueryResult {
  totalSize: number;
  done: boolean;
  records: Array<Record<string, unknown>>;
}

/** A connection to `orgId` that counts describes and answers queries and writes. */
function fakeConnection(orgId: string) {
  return {
    describe: vi.fn(async (objectApiName: string) => {
      const key = `${orgId}::${objectApiName}`;
      describeCalls.set(key, (describeCalls.get(key) ?? 0) + 1);
      return DESCRIBES[objectApiName];
    }),
    describeGlobal: vi.fn(async () => ({
      sobjects: Object.keys(PREFIX).map((name) => ({ name, keyPrefix: PREFIX[name] })),
    })),
    query: vi.fn(async (soql: string): Promise<QueryResult> => {
      queriesSent.push(`${orgId}: ${soql}`);
      if (soql === 'SELECT PermissionsModifyAllData FROM UserPermissionAccess') {
        return { totalSize: 1, done: true, records: [{ PermissionsModifyAllData: true }] };
      }
      const object = /\bFROM\s+(\w+)/i.exec(soql)?.[1] ?? '';
      if (/COUNT\(\)/i.test(soql)) return { totalSize: 2, done: true, records: [] };
      const records = [1, 2].map((n) => ({
        Id: sfId(object, n),
        Name: `${object} ${n}`,
        LastName: `${object} ${n}`,
        ...(object === 'Account' ? {} : { AccountId: sfId('Account', n) }),
      }));
      return { totalSize: records.length, done: true, records };
    }),
    queryMore: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
    sobject: (objectApiName: string) => ({
      create: vi.fn(async (records: unknown[], options?: { headers?: Record<string, string> }) => {
        createHeaders.push({ objectApiName, headers: options?.headers });
        return records.map((_, i) => ({
          id: sfId(objectApiName, 900 + i),
          success: true,
          errors: [],
        }));
      }),
    }),
  };
}

/** The PII scan discovery runs, reduced to the part the composition reads. */
type DetectPII = (
  objectName: string,
  fields: Array<{ apiName: string; label: string; type: string }>,
) => { piiFields: Array<{ fieldApiName: string }> };

/** Wire the composition and hand back what it injects into the handlers. */
async function compose(
  detectPII: DetectPII = () => ({ piiFields: [] }),
  extra: Partial<ForgeCompositionDeps> = {},
): Promise<{
  orchestrator: ForgeOrchestrator;
  services: ForgeServices;
  /** The sweep of the plans simulations kept, and when the handlers were handed the module. */
  sweepForgePlans: ReturnType<typeof vi.fn>;
  handedAt: number;
}> {
  const setForgeOrchestrator = vi.fn();
  const sweepForgePlans = vi.fn(async () => undefined);
  const deps = {
    handlers: { setForgeOrchestrator, sweepForgePlans },
    orgRegistry: {},
    orgManager: {},
    piiDetector: { detectPII },
    log: vi.fn(),
    ...extra,
  } as unknown as ForgeCompositionDeps;
  await initForgeComposition(deps);
  await vi.waitFor(() => expect(setForgeOrchestrator).toHaveBeenCalled());
  const [orchestrator, services] = setForgeOrchestrator.mock.calls[0] as [
    ForgeOrchestrator,
    ForgeServices,
  ];
  const [handedAt] = setForgeOrchestrator.mock.invocationCallOrder;
  return { orchestrator, services, sweepForgePlans, handedAt };
}

const SOQL_CONFIG: ForgeConfig = {
  inputMode: 'soql',
  soqlQuery: 'SELECT Id FROM Account',
  depth: 'direct',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

describe('initForgeComposition', () => {
  beforeEach(() => {
    describeCalls = new Map();
    queriesSent = [];
    createHeaders = [];
    vi.mocked(getJsforceConnection).mockReset();
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) => fakeConnection(orgId) as unknown as Connection,
    );
  });

  it('describes each object at most once per org across discovery, the run and the drift check', async () => {
    const { orchestrator, services } = await compose();

    const graph = await orchestrator.discover(SOQL_CONFIG);
    expect(graph.nodes.map((n) => n.objectApiName)).toEqual(['Account', 'Contact', 'Opportunity']);

    const result = await orchestrator.execute(graph, SOQL_CONFIG);
    await services.metadataDiff?.compare('src', 'tgt', ['Account', 'Contact', 'Opportunity']);

    // The run wrote to the target: its describes were needed, not skipped.
    expect(result.idRemapCount).toBeGreaterThan(0);
    expect([...describeCalls.keys()].sort()).toEqual([
      'src::Account',
      'src::Contact',
      'src::Opportunity',
      'tgt::Account',
      'tgt::Contact',
      'tgt::Opportunity',
    ]);
    for (const [key, count] of describeCalls) {
      expect({ key, count }).toEqual({ key, count: 1 });
    }
  });

  it('keeps the dates a run moves on the records of the other runs of its target', async () => {
    const around = vi.spyOn(MovedDates.prototype, 'around');
    try {
      const { orchestrator } = await compose();
      const graph = await orchestrator.discover(SOQL_CONFIG);
      await orchestrator.execute(graph, SOQL_CONFIG);

      expect(around.mock.calls.map(([, { objectApiName, does }]) => [objectApiName, does])).toEqual(
        [
          ['Account', 'write'],
          ['Contact', 'write'],
          ['Opportunity', 'write'],
        ],
      );
    } finally {
      around.mockRestore();
    }
  });

  it('publishes in the target a Knowledge article the source holds published', async () => {
    DESCRIBES['Knowledge__kav'] = {
      name: 'Knowledge__kav',
      createable: true,
      fields: [
        field('Id', 'id'),
        field('Title', 'string'),
        { ...field('PublishStatus', 'picklist'), createable: false },
      ],
      childRelationships: [],
    };
    const inSource = 'ka0S00000000001AAA';
    const inTarget = 'ka0T00000000001AAA';
    const requests: Array<{ orgId: string; request: unknown }> = [];
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        query: async (soql: string): Promise<QueryResult> => {
          if (!soql.includes('FROM Knowledge__kav')) return connection.query(soql);
          if (/COUNT\(\)/i.test(soql)) return { totalSize: 1, done: true, records: [] };
          const article =
            orgId === 'src'
              ? { Id: inSource, Title: 'Reset', PublishStatus: 'Online' }
              : { Id: inTarget, PublishStatus: 'Draft' };
          return { totalSize: 1, done: true, records: [article] };
        },
        request: async (request: unknown) => {
          requests.push({ orgId, request });
        },
        sobject: () => ({
          create: async () => [{ id: inTarget, success: true, errors: [] }],
        }),
      } as unknown as Connection;
    });
    try {
      const { orchestrator } = await compose();
      const result = await orchestrator.execute(buildSyntheticForgeGraph(['Knowledge__kav']), {
        ...SOQL_CONFIG,
        soqlQuery: 'SELECT Id FROM Knowledge__kav',
      });

      expect(requests).toEqual([
        {
          orgId: 'tgt',
          request: {
            method: 'PATCH',
            url: `/knowledgeManagement/articleVersions/masterVersions/${inTarget}`,
            body: '{"publishStatus":"Online"}',
            headers: { 'Content-Type': 'application/json' },
          },
        },
      ]);
      expect(result.articles).toEqual([
        { objectApiName: 'Knowledge__kav', published: 1, asInSource: 0 },
      ]);
    } finally {
      delete DESCRIBES['Knowledge__kav'];
    }
  });

  it('counts for a discovery the requests its reads send each org, and none of what it found held', async () => {
    const { orchestrator } = await compose();

    const first = await countingDiscovery(() => orchestrator.discover(SOQL_CONFIG));
    // Its describes and its counts of the source, as many as the fake
    // source answered: three of each.
    const described = [...describeCalls.values()].reduce((sum, n) => sum + n, 0);
    const counted = queriesSent.filter((q) => /COUNT\(\)/i.test(q)).length;
    expect([described, counted]).toEqual([3, 3]);
    expect(first.sent.get('src')).toBe(described + counted);
    expect(first.sent.has('tgt')).toBe(false);

    // Served from the session's cache: nothing sent, nothing counted.
    const again = await countingDiscovery(() => orchestrator.discover(SOQL_CONFIG));
    expect(again.sent.size).toBe(0);
  });

  it("says a report no user can create in Review's metadata and gaps alike, from one read of who may be given Create", async () => {
    // The Metadata tab and the Gaps tab, read at the same moment, both asked
    // the target's administrator to give a Create no user can be given.
    DESCRIBES['Report'] = {
      name: 'Report',
      createable: false,
      fields: [field('Id', 'id'), field('Name', 'string')],
      childRelationships: [],
    };
    DESCRIBES['ObjectPermissions'] = {
      name: 'ObjectPermissions',
      createable: true,
      fields: [
        field('Id', 'id'),
        {
          ...field('SobjectType', 'picklist'),
          picklistValues: ['Account', 'Contact', 'Opportunity'].map((value) => ({
            value,
            active: true,
          })),
        },
      ],
      childRelationships: [],
    };
    try {
      const { services } = await compose();
      const graph = buildSyntheticForgeGraph(['Account', 'Report']);

      const [diff, gaps] = await Promise.all([
        services.metadataDiff?.compare('src', 'tgt', ['Report']),
        services.targetGaps?.read('src', 'tgt', graph),
      ]);

      expect(diff).toEqual([
        expect.objectContaining({
          objectApiName: 'Report',
          severity: 'info',
          notCreatableBy: 'setup',
        }),
      ]);
      expect(gaps?.gaps.find((gap) => gap.objectApiName === 'Report')).toMatchObject({
        kind: 'object_setup_only',
        severity: 'info',
      });
      expect(describeCalls.get('tgt::ObjectPermissions')).toBe(1);
      expect(queriesSent.filter((sent) => sent.includes('UserPermissionAccess'))).toEqual([
        'tgt: SELECT PermissionsModifyAllData FROM UserPermissionAccess',
      ]);
    } finally {
      delete DESCRIBES['Report'];
      delete DESCRIBES['ObjectPermissions'];
    }
  });

  it('reads the record types of an object it writes again from the org once the lease assigned a set, past the describe it holds', async () => {
    // A contact type besides Master, which a set the lease assigns may open:
    // the describe the window holds from before the assignment says the
    // types as they were.
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => {
          const described = (await connection.describe(objectApiName)) as Record<string, unknown>;
          if (objectApiName !== 'Contact') return described;
          return {
            ...described,
            keyPrefix: '003',
            recordTypeInfos: [
              {
                active: true,
                available: true,
                defaultRecordTypeMapping: true,
                developerName: 'Partner',
                master: false,
                name: 'Partner',
                recordTypeId: '012000000000009AAA',
                urls: {},
              },
            ],
          };
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();
    const graph = await orchestrator.discover(SOQL_CONFIG);
    const before = describeCalls.get('tgt::Contact') ?? 0;

    await orchestrator.execute(graph, SOQL_CONFIG, {
      beforeWrite: async (boundary) =>
        boundary.dryRun ? undefined : { lease: { assigned: 1, giveBack: async () => undefined } },
    });

    // Once for the run, as every describe, and once more from the org under the lease.
    expect((describeCalls.get('tgt::Contact') ?? 0) - before).toBe(2);
  });

  it('gives each node of the graph its object’s label, from the describe discovery read', async () => {
    // The results named the cloned record "Invoice__c": the label the describe
    // gave was dropped on the way to the graph.
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => ({
          ...(DESCRIBES[objectApiName] as Record<string, unknown>),
          label: `${objectApiName} (label)`,
        })),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(SOQL_CONFIG);

    expect(graph.nodes.map((n) => [n.objectApiName, n.label])).toEqual([
      ['Account', 'Account (label)'],
      ['Contact', 'Contact (label)'],
      ['Opportunity', 'Opportunity (label)'],
    ]);
  });

  it('tells the detector which fields of a describe are an External ID or unique', async () => {
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => {
          const described = DESCRIBES[objectApiName] as { fields: unknown[] };
          return objectApiName === 'Contact'
            ? {
                ...described,
                fields: [
                  ...described.fields,
                  { ...field('Customer_SSN__c', 'string'), unique: true },
                  { ...field('Patient_Key__c', 'string'), externalId: true },
                ],
              }
            : described;
        }),
      } as unknown as Connection;
    });
    const told: Array<{ apiName: string; externalId?: boolean; unique?: boolean }> = [];
    const { orchestrator } = await compose((_object, fields) => {
      told.push(...fields);
      return { piiFields: [] };
    });

    await orchestrator.discover({ ...SOQL_CONFIG, anonymizePII: true });

    expect(told.find((f) => f.apiName === 'Customer_SSN__c')).toMatchObject({ unique: true });
    expect(told.find((f) => f.apiName === 'Patient_Key__c')).toMatchObject({ externalId: true });
    expect(told.find((f) => f.apiName === 'LastName')).not.toHaveProperty('unique');
    expect(told.find((f) => f.apiName === 'LastName')).not.toHaveProperty('externalId');
  });

  it('names to anonymize everything a part of an address its compound alone tells, and a checkbox its label alone does', async () => {
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => {
          const described = DESCRIBES[objectApiName] as { fields: unknown[] };
          return objectApiName === 'Contact'
            ? {
                ...described,
                fields: [
                  ...described.fields,
                  { ...field('DropTown', 'string'), compoundFieldName: 'DropAddress' },
                  field('Town', 'string'),
                  { ...field('Flag_3__c', 'boolean'), label: 'Declared disability' },
                  { ...field('Flag_4__c', 'boolean'), label: 'Religion opt-out' },
                ],
              }
            : described;
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover({
      ...SOQL_CONFIG,
      anonymizePII: true,
      anonymizationMode: 'everything',
    });

    const contact = graph.nodes.find((node) => node.objectApiName === 'Contact');
    expect(contact?.anonymizeFields).toContain('DropTown');
    expect(contact?.anonymizeFields).not.toContain('Town');
    expect(contact?.anonymizeFields).toContain('Flag_3__c');
    expect(contact?.anonymizeFields).not.toContain('Flag_4__c');
  });

  it('names to anonymize everything a mobile held as a number by the digits the describe gives it, and no count', async () => {
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => {
          const described = DESCRIBES[objectApiName] as { fields: unknown[] };
          const number = (name: string, precision: number, scale = 0) => ({
            ...field(name, 'double'),
            precision,
            scale,
          });
          return objectApiName === 'Contact'
            ? {
                ...described,
                fields: [
                  ...described.fields,
                  number('Mobile__c', 18),
                  // Five digits dial nobody.
                  number('Portable__c', 5),
                  number('Mobile_Usage__c', 18),
                ],
              }
            : described;
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover({
      ...SOQL_CONFIG,
      anonymizePII: true,
      anonymizationMode: 'everything',
    });

    const contact = graph.nodes.find((node) => node.objectApiName === 'Contact');
    expect(contact?.anonymizeFields).toContain('Mobile__c');
    expect(contact?.anonymizeFields).not.toContain('Portable__c');
    expect(contact?.anonymizeFields).not.toContain('Mobile_Usage__c');
    expect(contact?.piiFieldFacts?.Mobile__c).toEqual({ type: 'double', precision: 18, scale: 0 });
  });

  it('holds an update to the date it is given, on the call sent to the target', async () => {
    const update = vi.fn(async (records: Array<{ Id: string }>, _options?: unknown) =>
      records.map(({ Id }) => ({ id: Id, success: true, errors: [] })),
    );
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) =>
        ({ ...fakeConnection(orgId), sobject: () => ({ update }) }) as unknown as Connection,
    );
    const { orchestrator } = await compose();
    const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
    const deps = (executor as unknown as { deps: ForgeExecutorDeps }).deps;
    const records = [{ Id: '07k000000000801AAA', Roles: 'Decision Maker' }];

    await deps.updateRecords?.('tgt', 'AccountContactRelation', records, {
      unmodifiedSince: Date.parse('2026-11-05T09:00:07.000Z'),
    });

    expect(update).toHaveBeenCalledExactlyOnceWith(
      records,
      expect.objectContaining({
        headers: expect.objectContaining({
          'If-Unmodified-Since': 'Thu, 05 Nov 2026 09:00:07 GMT',
        }) as unknown,
      }),
    );
  });

  it('leaves the task a colleague has written on, of those it deletes a moment after Salesforce wrote them', async () => {
    const [theirs, mine] = ['00T000000000001AAA', '00T000000000002AAA'];
    const by: Record<string, string> = { [theirs]: '005000000000002AAA' };
    const destroy = vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, success: true, errors: [] })),
    );
    const query = vi.fn(async (soql: string) => {
      const records = soql.includes('FROM User')
        ? [{ Id: '005000000000002AAA', UserType: 'Standard' }]
        : [theirs, mine].map((Id) => ({
            Id,
            LastModifiedDate: new Date().toISOString(),
            LastModifiedById: by[Id] ?? '005000000000001AAA',
          }));
      return { totalSize: records.length, done: true, records };
    });
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) =>
        ({
          ...fakeConnection(orgId),
          query,
          soap: { getUserInfo: async () => ({ userId: '005000000000001AAA' }) },
          sobject: () => ({ destroy }),
        }) as unknown as Connection,
    );
    const { orchestrator } = await compose();
    const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
    const deps = (executor as unknown as { deps: ForgeExecutorDeps }).deps;

    const outcomes = await deps.deleteRecords?.('tgt', 'Task', [theirs, mine]);

    expect(destroy).toHaveBeenCalledExactlyOnceWith([mine], { allowRecursive: true });
    expect(outcomes).toEqual([
      expect.objectContaining({
        success: false,
        errors: [expect.stringContaining('Someone changed this record')],
      }),
      expect.objectContaining({ success: true }),
    ]);
  });

  it("keeps the target's assignment rules off on every write of a run, and applies them on the run that asks", async () => {
    // Forge sets the owners: REST applies the target's active assignment
    // rules to a case, a lead or an account written without saying otherwise.
    const { orchestrator } = await compose();
    const graph = await orchestrator.discover(SOQL_CONFIG);

    await orchestrator.execute(graph, SOQL_CONFIG);
    expect(createHeaders.length).toBeGreaterThan(0);
    expect(createHeaders.map(({ headers }) => headers)).toEqual(
      createHeaders.map(() => ({
        'Sforce-Duplicate-Rule-Header': 'allowSave=true; includeRecordDetails=true',
        'Sforce-Auto-Assign': 'FALSE',
      })),
    );

    createHeaders = [];
    await orchestrator.execute(graph, { ...SOQL_CONFIG, applyAssignmentRules: true });
    expect(new Set(createHeaders.map(({ headers }) => headers?.['Sforce-Auto-Assign']))).toEqual(
      new Set(['TRUE']),
    );

    // The next run that does not ask writes with the rules off again.
    createHeaders = [];
    await orchestrator.execute(graph, SOQL_CONFIG);
    expect(new Set(createHeaders.map(({ headers }) => headers?.['Sforce-Auto-Assign']))).toEqual(
      new Set(['FALSE']),
    );
  });

  it('hands the handlers a store of removal plans in the extension storage it is given, and none without one', async () => {
    const kept = await compose(undefined, { storagePath: '/extension-storage' });
    expect(kept.services.removalPlans).toBeInstanceOf(ForgeRemovalPlanStore);

    const none = await compose();
    expect(none.services.removalPlans).toBeUndefined();
  });

  it('has the handlers sweep the plans simulations kept a day or more as it hands them the extension storage, and nothing without one', async () => {
    const kept = await compose(undefined, { storagePath: '/extension-storage' });
    expect(kept.sweepForgePlans).toHaveBeenCalledTimes(1);
    // Once the handlers hold the journal, whose storage the plans are kept in.
    expect(kept.sweepForgePlans.mock.invocationCallOrder[0]).toBeGreaterThan(kept.handedAt);

    const none = await compose();
    expect(none.sweepForgePlans).not.toHaveBeenCalled();
  });

  it('hands the handlers the count a run’s calls are read by, so its progress can say them as it goes', async () => {
    // The run's result counted its calls; nothing counted them while it went,
    // and the execution screen gave discovery's estimate for the whole run.
    const { orchestrator, services } = await compose();
    const graph = await orchestrator.discover(SOQL_CONFIG);
    const before = services.requestsSent?.();

    const result = await orchestrator.execute(graph, SOQL_CONFIG);

    expect(before).toBeTypeOf('number');
    expect(result.apiCalls).toBeGreaterThan(0);
    expect((services.requestsSent?.() ?? 0) - (before ?? 0)).toBe(result.apiCalls);
  });

  it('hands the handlers too what the executor sent each org, which a run’s gate prices what it sent its target by', async () => {
    // One count of both orgs: the source's reads, priced against the
    // target's requests, would refuse runs that fit.
    const { orchestrator, services } = await compose();
    const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
    const deps = (executor as unknown as { deps: ForgeExecutorDeps }).deps;
    const before = {
      all: services.requestsSent?.() ?? 0,
      source: services.requestsSentTo?.('src') ?? 0,
      target: services.requestsSentTo?.('tgt') ?? 0,
    };

    await deps.countRecords?.('src', 'SELECT COUNT() FROM Account');
    await deps.queryRecords('src', 'SELECT Id FROM Account');
    await deps.describeObject?.('tgt', 'Contact');
    await deps.insertRecords('tgt', 'Account', [{ Name: 'Acme' }]);

    expect((services.requestsSentTo?.('src') ?? 0) - before.source).toBe(2);
    expect((services.requestsSentTo?.('tgt') ?? 0) - before.target).toBe(2);
    expect((services.requestsSent?.() ?? 0) - before.all).toBe(4);
  });

  it('tells a run what names a record of an object from the describe it read, with no request of its own', async () => {
    const { orchestrator, services } = await compose();
    const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
    const deps = (executor as unknown as { deps: ForgeExecutorDeps }).deps;
    await deps.describeFields('src', 'Account');
    const before = services.requestsSent?.();

    const children = await deps.childrenOf?.('src', 'Account');

    expect(children?.map(({ childSObject, field: by }) => [childSObject, by])).toEqual([
      ['Contact', 'AccountId'],
      ['Opportunity', 'AccountId'],
    ]);
    expect(children?.[0].isCascadeDelete).toBe(false);
    expect(services.requestsSent?.()).toBe(before);
  });

  it('links the children of an Account the target refused as a duplicate to the record it named', async () => {
    // The target already holds both Accounts: its unique index refuses each,
    // naming the record, the way sObject Collections answers.
    const existing: Record<string, string> = {
      'Account 1': '001000000000771',
      'Account 2': '001000000000772',
    };
    const created = new Map<string, Array<Record<string, unknown>>>();
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => ({
          ...((await connection.describe(objectApiName)) as object),
          keyPrefix: PREFIX[objectApiName],
        })),
        sobject: (objectApiName: string) => ({
          create: vi.fn(async (records: Array<Record<string, unknown>>) => {
            created.set(objectApiName, records);
            return records.map((record, i) =>
              objectApiName === 'Account'
                ? {
                    success: false,
                    errors: [
                      {
                        statusCode: 'DUPLICATE_VALUE',
                        message: `duplicate value found: Name duplicates value on record with id: ${existing[String(record['Name'])]}`,
                        fields: [],
                      },
                    ],
                  }
                : { id: sfId(objectApiName, 900 + i), success: true, errors: [] },
            );
          }),
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(SOQL_CONFIG);
    const result = await orchestrator.execute(graph, SOQL_CONFIG);

    expect(created.get('Contact')?.map((c) => c['AccountId'])).toEqual([
      '001000000000771AAA',
      '001000000000772AAA',
    ]);
    expect(result.linkedExistingCount).toBe(2);
    expect(result.existingRecords).toEqual([
      { objectApiName: 'Account', linked: 2, unidentified: 0 },
    ]);
    expect(result.idRemapExisting).toEqual([sfId('Account', 1), sfId('Account', 2)]);
    expect(result.status).toBe('success');
    // The key prefix came from the describe the run already held.
    for (const [key, count] of describeCalls) {
      expect({ key, count }).toEqual({ key, count: 1 });
    }
  });

  describe('a record type closed to the running user in the target', () => {
    const SOURCE_RT = '012000000000001AAA';
    const TARGET_RT = '012000000000009AAA';
    const MAPPINGS = {
      recordTypeMappings: [{ sourceId: SOURCE_RT, targetId: TARGET_RT, developerName: 'Partner' }],
    };

    /**
     * Account carries a Partner record type in both orgs; the target says
     * whether the running user may use it, as `isOpen` answers at the time.
     */
    function partnerAccounts(isOpen: () => boolean, created: string[]): void {
      vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
        const connection = fakeConnection(orgId);
        return {
          ...connection,
          describe: vi.fn(async (objectApiName: string) => {
            const described = (await connection.describe(objectApiName)) as {
              fields: unknown[];
            };
            if (objectApiName !== 'Account') return described;
            return {
              ...described,
              keyPrefix: '001',
              fields: [...described.fields, field('RecordTypeId', 'reference', ['RecordType'])],
              recordTypeInfos: [
                {
                  active: true,
                  available: isOpen(),
                  defaultRecordTypeMapping: false,
                  developerName: 'Partner',
                  master: false,
                  name: 'Partner',
                  recordTypeId: TARGET_RT,
                  urls: {},
                },
              ],
            };
          }),
          query: vi.fn(async (soql: string) => {
            const page = (await connection.query(soql)) as {
              records: Array<Record<string, unknown>>;
            };
            if (!/\bFROM\s+Account\b/i.test(soql) || /COUNT\(\)/i.test(soql)) return page;
            return {
              ...page,
              records: page.records.map((r) => ({ ...r, RecordTypeId: SOURCE_RT })),
            };
          }),
          sobject: (objectApiName: string) => ({
            create: vi.fn(async (records: unknown[]) => {
              created.push(objectApiName);
              return records.map((_, i) => ({
                id: sfId(objectApiName, 900 + i),
                success: true,
                errors: [],
              }));
            }),
          }),
        } as unknown as Connection;
      });
    }

    it('holds back the object from the describe the run already read', async () => {
      const created: string[] = [];
      partnerAccounts(() => false, created);
      const { orchestrator } = await compose();

      const graph = await orchestrator.discover(SOQL_CONFIG);
      const result = await orchestrator.execute(graph, SOQL_CONFIG, MAPPINGS);

      expect(created).not.toContain('Account');
      const held = result.errors?.find((e) => e.objectApiName === 'Account');
      expect(held?.stage).toBe('scope');
      expect(held?.samples[0].messages[0]).toMatch(
        /^RECORD_TYPE_UNAVAILABLE: 2 Account records use record type Partner, which the running user cannot use/,
      );
      for (const [key, count] of describeCalls) {
        expect({ key, count }).toEqual({ key, count: 1 });
      }
    });

    it('reads the target again on the run after, so access granted in between is seen', async () => {
      let open = false;
      const created: string[] = [];
      partnerAccounts(() => open, created);
      const { orchestrator } = await compose();
      const graph = await orchestrator.discover(SOQL_CONFIG);
      await orchestrator.execute(graph, SOQL_CONFIG, MAPPINGS);
      expect(created).not.toContain('Account');

      // The user does what the run said: the target now lets them use Partner.
      open = true;
      const retry = await orchestrator.execute(graph, SOQL_CONFIG, MAPPINGS);

      expect(created).toContain('Account');
      expect(retry.errors?.find((e) => e.objectApiName === 'Account')).toBeUndefined();
      expect(describeCalls.get('tgt::Account')).toBe(2);
    });
  });

  describe('anonymization', () => {
    /** Contacts carry an email and a phone, and the scan flags both. */
    function contactsWithPersonalData(
      created: Map<string, Array<Record<string, unknown>>>,
    ): DetectPII {
      vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
        const connection = fakeConnection(orgId);
        return {
          ...connection,
          describe: vi.fn(async (objectApiName: string) => {
            const described = (await connection.describe(objectApiName)) as { fields: unknown[] };
            if (objectApiName !== 'Contact') return described;
            return {
              ...described,
              fields: [...described.fields, field('Email', 'email'), field('Phone', 'phone')],
            };
          }),
          query: vi.fn(async (soql: string) => {
            const page = (await connection.query(soql)) as {
              records: Array<Record<string, unknown>>;
            };
            if (!/\bFROM\s+Contact\b/i.test(soql) || /COUNT\(\)/i.test(soql)) return page;
            return {
              ...page,
              records: page.records.map((r, i) => ({
                ...r,
                Email: `person${i + 1}@source.com`,
                Phone: `0102030${i}`,
              })),
            };
          }),
          sobject: (objectApiName: string) => ({
            create: vi.fn(async (records: Array<Record<string, unknown>>) => {
              created.set(objectApiName, records);
              return records.map((_, i) => ({
                id: sfId(objectApiName, 900 + i),
                success: true,
                errors: [],
              }));
            }),
          }),
        } as unknown as Connection;
      });
      return (_objectName, fields) => ({
        piiFields: fields
          .filter((f) => f.type === 'email' || f.type === 'phone')
          .map((f) => ({ fieldApiName: f.apiName })),
      });
    }

    it('writes the fields selected on a node anonymized, with the methods Review sent', async () => {
      const created = new Map<string, Array<Record<string, unknown>>>();
      const { orchestrator } = await compose(contactsWithPersonalData(created));
      const config: ForgeConfig = { ...SOQL_CONFIG, anonymizePII: true };

      const graph = await orchestrator.discover(config);
      expect(graph.nodes.find((n) => n.objectApiName === 'Contact')?.anonymizeFields).toEqual([
        'Email',
        'Phone',
      ]);
      await orchestrator.execute(graph, config, { anonymizationRules: { phone: 'redact' } });

      const contacts = created.get('Contact') ?? [];
      expect(contacts).toHaveLength(2);
      for (const contact of contacts) {
        expect(String(contact['Email'])).not.toMatch(/@source\.test/);
        expect(String(contact['Email'])).toMatch(/@example\.invalid$/);
      }
      expect(contacts.map((c) => c['Phone'])).toEqual(['[REDACTED]', '[REDACTED]']);
    });

    it('leaves a field the user deselected unanonymized, its address only neutralized', async () => {
      const created = new Map<string, Array<Record<string, unknown>>>();
      const { orchestrator } = await compose(contactsWithPersonalData(created));
      const config: ForgeConfig = { ...SOQL_CONFIG, anonymizePII: true };
      const discovered = await orchestrator.discover(config);
      const graph = {
        ...discovered,
        nodes: discovered.nodes.map((n) =>
          n.objectApiName === 'Contact' ? { ...n, anonymizeFields: ['Phone'] } : n,
        ),
      };

      await orchestrator.execute(graph, config);

      const contacts = created.get('Contact') ?? [];
      expect(contacts.map((c) => c['Email'])).toEqual([
        'person1@source.com.invalid',
        'person2@source.com.invalid',
      ]);
      expect(contacts.map((c) => c['Phone'])).not.toContain('01020300');
    });

    describe('with the detector the extension runs', () => {
      const detector = new PIIDetector();
      const detectPII: DetectPII = (objectName, fields) => detector.detectPII(objectName, fields);
      const config: ForgeConfig = { ...SOQL_CONFIG, anonymizePII: true };

      /** The contacts the run wrote: both of those the source holds. */
      function writtenContacts(
        created: Map<string, Array<Record<string, unknown>>>,
      ): Array<Record<string, unknown>> {
        const contacts = created.get('Contact') ?? [];
        expect(contacts).toHaveLength(2);
        return contacts;
      }

      it('writes a contact’s name anonymized, not as the source holds it', async () => {
        const created = new Map<string, Array<Record<string, unknown>>>();
        contactsWithPersonalData(created);
        const { orchestrator } = await compose(detectPII);

        const graph = await orchestrator.discover(config);
        expect(graph.nodes.find((n) => n.objectApiName === 'Contact')?.anonymizeFields).toEqual([
          'LastName',
          'Email',
          'Phone',
        ]);
        await orchestrator.execute(graph, config);

        for (const contact of writtenContacts(created)) {
          expect(contact['LastName']).toEqual(expect.any(String));
          expect(contact['LastName']).not.toMatch(/^Contact \d$/);
        }
      });

      it('names the personal fields of a starter template’s graph for Review', async () => {
        contactsWithPersonalData(new Map());
        const { orchestrator } = await compose(detectPII);

        const graph = await orchestrator.readPersonalFields(
          buildSyntheticForgeGraph(['Account', 'Contact']),
          config,
        );

        expect(graph.nodes.find((n) => n.objectApiName === 'Contact')?.anonymizeFields).toEqual([
          'LastName',
          'Email',
          'Phone',
        ]);
      });

      it('names the texts an API name gives to an address or a number, never a checkbox or a picklist named so', async () => {
        const created = new Map<string, Array<Record<string, unknown>>>();
        vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
          const connection = fakeConnection(orgId);
          return {
            ...connection,
            describe: vi.fn(async (objectApiName: string) => {
              const described = (await connection.describe(objectApiName)) as { fields: unknown[] };
              if (objectApiName !== 'Contact') return described;
              return {
                ...described,
                fields: [
                  ...described.fields,
                  { ...field('Notification_Email__c', 'string'), length: 255 },
                  { ...field('SMS_Number__c', 'string'), length: 10 },
                  field('Email_Opt_Out__c', 'boolean'),
                  field('Phone_Type__c', 'picklist'),
                ],
              };
            }),
            query: vi.fn(async (soql: string) => {
              const page = (await connection.query(soql)) as {
                records: Array<Record<string, unknown>>;
              };
              if (!/\bFROM\s+Contact\b/i.test(soql) || /COUNT\(\)/i.test(soql)) return page;
              return {
                ...page,
                records: page.records.map((r, i) => ({
                  ...r,
                  Notification_Email__c: `person${i + 1}@source.com`,
                  SMS_Number__c: `061234567${i}`,
                  Email_Opt_Out__c: true,
                  Phone_Type__c: 'Mobile',
                })),
              };
            }),
            sobject: (objectApiName: string) => ({
              create: vi.fn(async (records: Array<Record<string, unknown>>) => {
                created.set(objectApiName, records);
                return records.map((_, i) => ({
                  id: sfId(objectApiName, 900 + i),
                  success: true,
                  errors: [],
                }));
              }),
            }),
          } as unknown as Connection;
        });
        const { orchestrator } = await compose(detectPII);

        const graph = await orchestrator.discover(config);
        expect(graph.nodes.find((n) => n.objectApiName === 'Contact')?.piiFields).toEqual([
          'LastName',
          'Notification_Email__c',
          'SMS_Number__c',
        ]);
        await orchestrator.execute(graph, { ...config, anonymizePII: false });

        // Neutralized within the field's length, as the describe gives it: the
        // national form of the fictional number fits ten characters.
        for (const contact of writtenContacts(created)) {
          expect(String(contact['Notification_Email__c'])).toMatch(/@source\.com\.invalid$/);
          expect(String(contact['SMS_Number__c'])).toMatch(/^063998\d{4}$/);
          expect(contact['Email_Opt_Out__c']).toBe(true);
          expect(contact['Phone_Type__c']).toBe('Mobile');
        }
      });

      it('anonymizes a starter template’s contacts though its graph names no personal field', async () => {
        const created = new Map<string, Array<Record<string, unknown>>>();
        contactsWithPersonalData(created);
        const { orchestrator } = await compose(detectPII);

        await orchestrator.execute(buildSyntheticForgeGraph(['Account', 'Contact']), config);

        for (const contact of writtenContacts(created)) {
          expect(String(contact['Email'])).toMatch(/@example\.invalid$/);
          expect(contact['LastName']).not.toMatch(/^Contact \d$/);
          expect(contact['Phone']).not.toMatch(/^0102030\d$/);
        }
      });
    });

    it('anonymizes nothing with the toggle off, and neutralizes every address and number', async () => {
      const created = new Map<string, Array<Record<string, unknown>>>();
      const { orchestrator } = await compose(contactsWithPersonalData(created));
      const discovered = await orchestrator.discover(SOQL_CONFIG);
      // Selections the toggle overrules: nothing is anonymized with it off.
      const graph = {
        ...discovered,
        nodes: discovered.nodes.map((n) =>
          n.objectApiName === 'Contact' ? { ...n, anonymizeFields: ['Email'] } : n,
        ),
      };

      const result = await orchestrator.execute(graph, SOQL_CONFIG);

      const contacts = created.get('Contact') ?? [];
      expect(contacts.map((c) => c['Email'])).toEqual([
        'person1@source.com.invalid',
        'person2@source.com.invalid',
      ]);
      for (const contact of contacts) expect(String(contact['Phone'])).toMatch(/^\+3363998\d{4}$/);
      expect(result.contactPoints).toMatchObject({ neutralized: true, values: 4 });
    });

    it('writes every field as the source holds it with the toggle off and contact points kept', async () => {
      const created = new Map<string, Array<Record<string, unknown>>>();
      const { orchestrator } = await compose(contactsWithPersonalData(created));
      const config: ForgeConfig = { ...SOQL_CONFIG, keepContactPoints: true };
      const graph = await orchestrator.discover(config);

      const result = await orchestrator.execute(graph, config);

      expect(created.get('Contact')?.map((c) => [c['Email'], c['Phone']])).toEqual([
        ['person1@source.com', '01020300'],
        ['person2@source.com', '01020301'],
      ]);
      expect(result.contactPoints).toEqual({ neutralized: false, fields: [], values: 0 });
    });
  });

  it('upserts a contact whose External ID is the number 0 by that 0, with the others of its call', async () => {
    const upserted: unknown[] = [];
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) =>
        ({
          ...fakeConnection(orgId),
          sobject: (objectApiName: string) => ({
            // As jsforce does: a falsy key is taken for none, and the call never leaves.
            upsert: vi.fn(async (records: Array<Record<string, unknown>>, key: string) => {
              if (records.some((record) => !record[key])) {
                throw new Error('External ID is not found in record.');
              }
              upserted.push(...(JSON.parse(JSON.stringify(records)) as unknown[]));
              return records.map((_, i) => ({ id: sfId(objectApiName, 800 + i), success: true }));
            }),
          }),
        }) as unknown as Connection,
    );
    const { orchestrator } = await compose();
    const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
    const deps = (executor as unknown as { deps: ForgeExecutorDeps }).deps;
    const contacts = [
      { LastName: 'Doe', Rank__c: 0 },
      { LastName: 'Roe', Rank__c: 1 },
    ];

    const outcomes = await deps.upsertRecords?.('tgt', 'Contact', 'Rank__c', contacts);

    expect(outcomes?.map((outcome) => outcome.success)).toEqual([true, true]);
    expect(upserted).toEqual(contacts);
  });

  it('hands a simulation the digits a number field holds, as the describe gives them, and writes nothing', async () => {
    const created = new Map<string, Array<Record<string, unknown>>>();
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => {
          const described = (await connection.describe(objectApiName)) as { fields: unknown[] };
          if (objectApiName !== 'Contact') return described;
          return {
            ...described,
            fields: [
              ...described.fields,
              { ...field('Score__c', 'double'), precision: 3, scale: 0 },
            ],
          };
        }),
        query: vi.fn(async (soql: string) => {
          const page = (await connection.query(soql)) as {
            records: Array<Record<string, unknown>>;
          };
          if (!/\bFROM\s+Contact\b/i.test(soql) || /COUNT\(\)/i.test(soql)) return page;
          return { ...page, records: page.records.map((r) => ({ ...r, Score__c: 12345 })) };
        }),
        sobject: (objectApiName: string) => ({
          create: vi.fn(async (records: Array<Record<string, unknown>>) => {
            created.set(objectApiName, records);
            return records.map((_, i) => ({ id: sfId(objectApiName, 900 + i), success: true }));
          }),
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();
    const graph = await orchestrator.discover(SOQL_CONFIG);

    const result = await orchestrator.execute(graph, { ...SOQL_CONFIG, dryRun: true });

    expect(created.size).toBe(0);
    expect(result.dryRun).toBe(true);
    expect(result.gaps).toContainEqual(
      expect.objectContaining({
        kind: 'number_out_of_range',
        objectApiName: 'Contact',
        field: 'Score__c',
        detail: { precision: 3, scale: 0 },
      }),
    );
  });

  it("reads a run of whole tables through the org's cursor, a page written before the next is asked for, and counts its tables first", async () => {
    const steps: string[] = [];
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      if (orgId === 'tgt') {
        return {
          ...connection,
          sobject: (objectApiName: string) => ({
            create: vi.fn(async (records: unknown[]) => {
              steps.push(`write ${objectApiName} ${records.length}`);
              return records.map((_, i) => ({
                id: sfId(objectApiName, 900 + steps.length * 10 + i),
                success: true,
                errors: [],
              }));
            }),
          }),
        } as unknown as Connection;
      }
      const answer = connection.query;
      return {
        ...connection,
        query: vi.fn(async (soql: string) => {
          if (/COUNT\(\)/i.test(soql)) steps.push(`count ${/FROM (\w+)/.exec(soql)?.[1]}`);
          const page = await answer(soql);
          if (!/\bFROM\s+Account\b/i.test(soql) || /COUNT\(\)/i.test(soql)) return page;
          steps.push(`read Account ${soql.endsWith(' ORDER BY Id') ? 'in id order' : soql}`);
          return { ...page, records: page.records.slice(0, 1), done: false, nextRecordsUrl: '/n' };
        }),
        queryMore: vi.fn(async () => {
          steps.push('read Account, next page');
          return {
            totalSize: 2,
            done: true,
            records: [{ Id: sfId('Account', 2), Name: 'Account 2' }],
          };
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();
    const graph = await orchestrator.discover(SOQL_CONFIG);
    const plans: unknown[] = [];

    await orchestrator.execute(graph, SOQL_CONFIG, {
      beforeWrite: async (boundary) => {
        plans.push(boundary.objects.map(({ objectApiName, counted }) => [objectApiName, counted]));
      },
      stream: {},
    });

    expect(plans).toEqual([
      [
        ['Account', { rows: 2 }],
        ['Contact', { rows: 2 }],
        ['Opportunity', { rows: 2 }],
      ],
    ]);
    // Every table counted before the first read; the accounts read a page,
    // written, then the next page read.
    expect(steps.slice(0, 3)).toEqual(['count Account', 'count Contact', 'count Opportunity']);
    expect(steps.filter((step) => /^(read|write) Account/.test(step))).toEqual([
      'read Account in id order',
      'write Account 1',
      'read Account, next page',
      'write Account 1',
    ]);
  });

  it('reads no more rows of an object than the run is set to read, and says the rest was not read', async () => {
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      if (orgId !== 'src') return connection as unknown as Connection;
      const answer = connection.query;
      return {
        ...connection,
        query: vi.fn(async (soql: string) => {
          const page = await answer(soql);
          if (!/\bFROM\s+Account\b/i.test(soql) || /COUNT\(\)/i.test(soql)) return page;
          return { ...page, records: page.records.slice(0, 1), done: false, nextRecordsUrl: '/n' };
        }),
        queryMore: vi.fn(async () => ({
          totalSize: 2,
          done: true,
          records: [{ Id: sfId('Account', 2), Name: 'Account 2' }],
        })),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();
    const graph = await orchestrator.discover(SOQL_CONFIG);

    const result = await orchestrator.execute(graph, SOQL_CONFIG, {
      beforeWrite: async () => {},
      stream: { ceiling: 1 },
    });

    expect(result.truncatedObjects).toEqual(['Account', 'Contact', 'Opportunity']);
    expect(result.idRemapCount).toBe(3);
  });

  it('names an object whose source read a bound stopped in the run result', async () => {
    // The source keeps a Contact cursor open forever: the page bound is what
    // ends the read, and only the composition sees that it did.
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      if (orgId !== 'src') return connection as unknown as Connection;
      const answer = connection.query;
      return {
        ...connection,
        query: vi.fn(async (soql: string) => {
          const page = await answer(soql);
          if (!/\bFROM\s+Contact\b/i.test(soql) || /COUNT\(\)/i.test(soql)) return page;
          return { ...page, done: false, nextRecordsUrl: '/next' };
        }),
        queryMore: vi.fn(async () => ({
          totalSize: 0,
          done: false,
          nextRecordsUrl: '/next',
          records: [],
        })),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(SOQL_CONFIG);
    const result = await orchestrator.execute(graph, SOQL_CONFIG);

    expect(result.truncatedObjects).toEqual(['Contact']);
  });

  it('counts the calls a run makes, its reads and their pages, describes, writes, second pass and files, and none of discovery', async () => {
    // The results added up discovery's estimate of each node instead: a guess
    // at the writes of whole tables, 0 for every object of a starter template.
    const DOCUMENT = '069000000000001AAA';
    const VERSION = '068000000000001AAA';
    /** Every request the fake orgs answered, as Salesforce counts them. */
    let requests = 0;
    const pagesAfter = vi.fn();
    const updates = vi.fn();
    const page = (records: unknown[], more = false) => ({
      totalSize: records.length,
      done: !more,
      records,
      ...(more ? { nextRecordsUrl: '/services/data/v66.0/query/01g-2000' } : {}),
    });
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        describeGlobal: connection.describeGlobal,
        describe: vi.fn(async (objectApiName: string) => {
          requests++;
          const described = (await connection.describe(objectApiName)) as { fields: unknown[] };
          // Accounts under an account: a lookup the second pass fills in.
          return objectApiName === 'Account'
            ? {
                ...described,
                fields: [...described.fields, field('ParentId', 'reference', ['Account'])],
              }
            : described;
        }),
        query: vi.fn(async (soql: string) => {
          requests++;
          if (/FROM ContentDocumentLink/.test(soql)) {
            return page(
              soql.includes(sfId('Account', 1))
                ? [
                    {
                      ContentDocumentId: DOCUMENT,
                      LinkedEntityId: sfId('Account', 1),
                      ShareType: 'V',
                      Visibility: 'AllUsers',
                    },
                  ]
                : [],
            );
          }
          if (/FROM ContentVersion WHERE ContentDocumentId/.test(soql)) {
            return page([
              {
                Id: VERSION,
                ContentDocumentId: DOCUMENT,
                Title: 'Scan',
                PathOnClient: 'scan.png',
                ContentSize: 4,
                ContentLocation: 'S',
                SharingPrivacy: 'N',
              },
            ]);
          }
          if (/FROM ContentVersion WHERE Id/.test(soql)) {
            return page([{ ContentDocumentId: '069000000000901AAA' }]);
          }
          if (/FROM Attachment/.test(soql)) return page([]);
          const answered = await connection.query(soql);
          if (/COUNT\(\)/.test(soql)) return answered;
          if (/\bFROM Account\b/.test(soql)) {
            return page(
              answered.records.map((row) => ({
                ...row,
                ParentId: row.Id === sfId('Account', 2) ? sfId('Account', 1) : null,
              })),
            );
          }
          // The contacts come on two pages.
          return /\bFROM Contact\b/.test(soql) ? page(answered.records, true) : answered;
        }),
        queryMore: vi.fn(async () => {
          requests++;
          pagesAfter();
          return page([]);
        }),
        soap: {
          getServerTimestamp: async () => {
            requests++;
            return { timestamp: '2026-10-14T08:00:00.000Z' };
          },
        },
        sobject: (objectApiName: string) => ({
          // An empty write sends nothing, as jsforce sends none.
          create: vi.fn(async (records: unknown[]) => {
            if (records.length > 0) requests++;
            return connection.sobject(objectApiName).create(records);
          }),
          update: vi.fn(async (records: Array<{ Id: string }>) => {
            if (records.length > 0) requests++;
            updates(objectApiName, records);
            return records.map((record) => ({ id: record.Id, success: true, errors: [] }));
          }),
        }),
        request: vi.fn(async (request: { method: string; url: string }) => {
          requests++;
          if (request.url === '/limits') return { FileStorageMB: { Max: 200, Remaining: 200 } };
          if (request.method === 'GET') return Buffer.from('scan').toString('base64');
          return { id: '068000000000901AAA', success: true, errors: [] };
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(SOQL_CONFIG);
    const byDiscovery = requests;
    const result = await orchestrator.execute(graph, SOQL_CONFIG, {
      files: { maxFileSizeMB: 10, acceptedAsIs: false },
    });

    // Each kind of call was made: a page after a read, the second pass, a file.
    expect(pagesAfter).toHaveBeenCalled();
    expect(updates).toHaveBeenCalledWith('Account', expect.any(Array));
    expect(result.files?.objects[0]?.copied).toBe(1);
    expect(result.apiCalls).toBe(requests - byDiscovery);
  });

  it("writes a record type's default in place of a value it does not keep, read once from the target's UI API as one of the run's calls", async () => {
    // Active in the target, "Hot" is not kept by the record type the accounts
    // go in with there: written as read, every account would be refused.
    const SOURCE_RETAIL = '012000000000001AAA';
    const TARGET_RETAIL = '012000000000101AAA';
    let requests = 0;
    const asked: string[] = [];
    const written: Array<Record<string, unknown>> = [];
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        version: '66.0',
        describeGlobal: connection.describeGlobal,
        describe: vi.fn(async (objectApiName: string) => {
          requests++;
          const described = (await connection.describe(objectApiName)) as { fields: unknown[] };
          if (objectApiName !== 'Account') return described;
          return {
            ...described,
            fields: [
              ...described.fields,
              field('RecordTypeId', 'reference', ['RecordType']),
              {
                ...field('Rating__c', 'picklist'),
                restrictedPicklist: true,
                picklistValues: [
                  { value: 'Hot', active: true },
                  { value: 'Cold', active: true },
                ],
              },
            ],
          };
        }),
        query: vi.fn(async (soql: string) => {
          requests++;
          const answered = await connection.query(soql);
          if (!/\bFROM Account\b/.test(soql) || /COUNT\(\)/.test(soql)) return answered;
          return {
            ...answered,
            records: answered.records.map((row) => ({
              ...row,
              RecordTypeId: SOURCE_RETAIL,
              Rating__c: 'Hot',
            })),
          };
        }),
        queryMore: connection.queryMore,
        sobject: (objectApiName: string) => ({
          create: vi.fn(async (records: Array<Record<string, unknown>>) => {
            if (records.length > 0) requests++;
            if (objectApiName === 'Account') written.push(...records);
            return connection.sobject(objectApiName).create(records);
          }),
        }),
        request: vi.fn(async (url: string) => {
          requests++;
          asked.push(`${orgId} ${url}`);
          return {
            picklistFieldValues: {
              Rating__c: {
                controllerValues: {},
                defaultValue: { value: 'Cold', validFor: [] },
                values: [{ value: 'Cold', validFor: [] }],
              },
            },
          };
        }),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(SOQL_CONFIG);
    const byDiscovery = requests;
    const result = await orchestrator.execute(graph, SOQL_CONFIG, {
      recordTypeMappings: [
        { sourceId: SOURCE_RETAIL, targetId: TARGET_RETAIL, developerName: 'Retail' },
      ],
    });

    expect(asked).toEqual([
      `tgt /services/data/v66.0/ui-api/object-info/Account/picklist-values/${TARGET_RETAIL}`,
    ]);
    expect(written.map((row) => [row['RecordTypeId'], row['Rating__c']])).toEqual([
      [TARGET_RETAIL, 'Cold'],
      [TARGET_RETAIL, 'Cold'],
    ]);
    expect(result.picklistValuesChanged).toEqual([
      {
        objectApiName: 'Account',
        field: 'Rating__c',
        reason: 'record-type',
        values: ['Hot'],
        rows: 2,
        recordType: 'Retail',
        replacedBy: 'Cold',
        replacement: 'default',
      },
    ]);
    expect(result.apiCalls).toBe(requests - byDiscovery);
  });

  it('joins a describe already under way instead of sending a second one', async () => {
    const { services } = await compose();

    await Promise.all([
      services.metadataDiff?.compare('src', 'tgt', ['Account']),
      services.metadataDiff?.compare('src', 'tgt', ['Account']),
    ]);

    expect(describeCalls.get('src::Account')).toBe(1);
    expect(describeCalls.get('tgt::Account')).toBe(1);
  });

  it('lets its describes go once they are five minutes old, read or not', async () => {
    // Kept until read, the describes of a run stayed on the extension host's
    // heap, which every extension shares, for the life of the window.
    const { services } = await compose();
    const set = vi.spyOn(SchemaCache.prototype, 'set');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await services.metadataDiff?.compare('src', 'tgt', ['Account']);
      const holders = set.mock.contexts.filter(
        (_cache, call) => set.mock.calls[call][0] === 'tgt::Account',
      ) as SchemaCache<unknown>[];
      expect(holders).toHaveLength(1);
      expect(holders[0].size).toBeGreaterThan(0);

      vi.advanceTimersByTime(5 * 60_000 + 1_000);

      expect(holders[0].size).toBe(0);
    } finally {
      vi.useRealTimers();
      set.mockRestore();
    }
  });

  it('describes an object again once the caller re-discovers', async () => {
    const { orchestrator, services } = await compose();

    await services.metadataDiff?.compare('src', 'tgt', ['Account']);
    expect(describeCalls.get('tgt::Account')).toBe(1);

    orchestrator.clearDiscoveryCache();
    await services.metadataDiff?.compare('src', 'tgt', ['Account']);

    expect(describeCalls.get('tgt::Account')).toBe(2);
  });

  it('drops the describes of the orgs a caller names and leaves the others warm', async () => {
    const { orchestrator, services } = await compose();

    await services.metadataDiff?.compare('src', 'tgt', ['Account']);
    expect(describeCalls.get('src::Account')).toBe(1);
    expect(describeCalls.get('tgt::Account')).toBe(1);

    // Re-reading one org's schema is no reason to make every other org pay for
    // its describes again.
    orchestrator.clearDiscoveryCache(['tgt']);
    await services.metadataDiff?.compare('src', 'tgt', ['Account']);

    expect(describeCalls.get('src::Account')).toBe(1);
    expect(describeCalls.get('tgt::Account')).toBe(2);
  });

  it('shows a field deployed on the target once the caller re-discovers', async () => {
    // The source always has Industry; the target gains it partway through, the
    // way a deployment lands between two drift checks.
    let targetHasIndustry = false;
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      const hasIndustry = orgId === 'src' ? () => true : () => targetHasIndustry;
      return {
        ...connection,
        describe: vi.fn(async (objectApiName: string) => {
          const described = (await connection.describe(objectApiName)) as {
            fields: unknown[];
          };
          if (objectApiName !== 'Account' || !hasIndustry()) return described;
          return { ...described, fields: [...described.fields, field('Industry', 'string')] };
        }),
      } as unknown as Connection;
    });
    const { orchestrator, services } = await compose();

    const drift = await services.metadataDiff?.compare('src', 'tgt', ['Account']);
    expect(drift?.map((d) => d.fieldApiName)).toEqual(['Industry']);

    targetHasIndustry = true;
    // Still the cached describes: the drift is reported exactly as before.
    expect(await services.metadataDiff?.compare('src', 'tgt', ['Account'])).toEqual(drift);

    orchestrator.clearDiscoveryCache();
    expect(await services.metadataDiff?.compare('src', 'tgt', ['Account'])).toEqual([]);
  });

  it('sends no describe once discovery was cancelled while the connection was opening', async () => {
    // Discovery opens one connection per request, the query's object described
    // first; the pending one is held so that it is opened after the cancel.
    const pendingOpens: Array<() => void> = [];
    const connection = fakeConnection('src');
    vi.mocked(getJsforceConnection).mockImplementation(
      () =>
        new Promise<Connection>((resolve) => {
          pendingOpens.push(() => resolve(connection as unknown as Connection));
        }),
    );
    const { orchestrator } = await compose();
    const controller = new AbortController();

    const discovery = orchestrator.discover(SOQL_CONFIG, { signal: controller.signal });
    await vi.waitFor(() => expect(getJsforceConnection).toHaveBeenCalledTimes(1));
    controller.abort();
    const graph = await discovery;
    for (const open of pendingOpens) open();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(graph.nodes).toEqual([]);
    expect(connection.describe).not.toHaveBeenCalled();
    expect(connection.query).not.toHaveBeenCalled();
  });

  it('sends no describeGlobal once a record-mode discovery was cancelled while the connection was opening', async () => {
    // Record mode starts by reading the org's key prefixes, so describeGlobal
    // is the request the cancel has to reach.
    const pendingOpens: Array<() => void> = [];
    const connection = fakeConnection('src');
    vi.mocked(getJsforceConnection).mockImplementation(
      () =>
        new Promise<Connection>((resolve) => {
          pendingOpens.push(() => resolve(connection as unknown as Connection));
        }),
    );
    const { orchestrator } = await compose();
    const controller = new AbortController();

    const discovery = orchestrator.discover(
      { ...SOQL_CONFIG, inputMode: 'record', soqlQuery: undefined, recordId: sfId('Account', 1) },
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(getJsforceConnection).toHaveBeenCalled());
    controller.abort();
    const graph = await discovery;
    for (const open of pendingOpens) open();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(graph.nodes).toEqual([]);
    expect(connection.describeGlobal).not.toHaveBeenCalled();
    expect(connection.describe).not.toHaveBeenCalled();
  });

  it("reads the target's flows and rules over its regular API and its triggers, workflow rules and start conditions over its Tooling API", async () => {
    const VERSION = '301000000000001AAA';
    const METADATA = { start: { filterFormula: 'NOT({!$Permission.Load_Data})' } };
    const asked: Array<{ org: string; api: 'regular' | 'tooling'; soql: string }> = [];
    /** The Tooling composites sent, each with the paths its subrequests were sent to. */
    const composites: string[][] = [];
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
      const tooling = {
        query: vi.fn(async (soql: string) => {
          asked.push({ org: orgId, api: 'tooling', soql });
          if (/FROM (ApexTrigger|WorkflowRule)/.test(soql)) return page([]);
          return page([{ Metadata: METADATA }]);
        }),
        queryMore: vi.fn(async () => page([])),
      };
      /** A flow version retrieved by id, as the Tooling API gives it. */
      const retrieved = (url: string) => {
        const id = /\/tooling\/sobjects\/Flow\/(\w+)$/.exec(url)?.[1];
        return id === VERSION ? { Id: id, Metadata: METADATA } : undefined;
      };
      return {
        ...fakeConnection(orgId),
        version: '66.0',
        query: vi.fn(async (soql: string) => {
          asked.push({ org: orgId, api: 'regular', soql });
          if (!/FROM FlowDefinitionView/.test(soql) || /ProcessType/.test(soql)) return page([]);
          return page([
            {
              ApiName: 'Contact_Welcome',
              Label: 'Contact welcome',
              TriggerType: 'RecordAfterSave',
              RecordTriggerType: 'Create',
              TriggerObjectOrEvent: { QualifiedApiName: 'Contact' },
              ActiveVersionId: VERSION,
            },
          ]);
        }),
        tooling,
        // A Tooling composite, each of its subrequests answered as the Tooling
        // API answers it alone: a retrieve with its record, a query with its rows.
        request: vi.fn(async ({ url, body }: { url: string; body: string }) => {
          if (url !== '/tooling/composite') return {};
          const { compositeRequest } = JSON.parse(body) as {
            compositeRequest: Array<{ url: string; referenceId: string }>;
          };
          composites.push(compositeRequest.map((sub) => sub.url.split('?')[0]));
          return {
            compositeResponse: await Promise.all(
              compositeRequest.map(async (sub) => {
                const record = retrieved(sub.url);
                if (sub.url.includes('/tooling/sobjects/')) {
                  return record
                    ? { referenceId: sub.referenceId, httpStatusCode: 200, body: record }
                    : {
                        referenceId: sub.referenceId,
                        httpStatusCode: 404,
                        body: [{ errorCode: 'NOT_FOUND', message: 'not found' }],
                      };
                }
                return {
                  referenceId: sub.referenceId,
                  httpStatusCode: 200,
                  body: await tooling.query(
                    new URL(sub.url, 'https://org.example').searchParams.get('q') ?? '',
                  ),
                };
              }),
            ),
          };
        }),
      } as unknown as Connection;
    });
    const { services } = await compose();

    const automation = await services.targetAutomation?.readForGraph(
      'tgt',
      buildSyntheticForgeGraph(['Account', 'Contact']),
    );

    expect(asked.map(({ org, api, soql }) => [org, api, /FROM (\w+)/.exec(soql)?.[1]])).toEqual([
      ['tgt', 'regular', 'FlowDefinitionView'],
      ['tgt', 'tooling', 'ApexTrigger'],
      ['tgt', 'regular', 'FlowDefinitionView'],
      ['tgt', 'tooling', 'WorkflowRule'],
      ['tgt', 'regular', 'DuplicateRule'],
      // Which of them Change Data Capture publishes, over the Tooling API.
      ['tgt', 'tooling', 'PlatformEventChannelMember'],
      ['tgt', 'regular', 'UserSetupEntityAccess'],
      // The bypass the user does not hold: what would give it, over the regular API too.
      ['tgt', 'regular', 'CustomPermission'],
    ]);
    // The flow version was retrieved by id in a Tooling composite, to the API
    // version of the org: no query of it was sent.
    expect(composites).toEqual([[`/services/data/v66.0/tooling/sobjects/Flow/${VERSION}`]]);
    expect(automation?.objects).toEqual([
      {
        objectApiName: 'Contact',
        flows: [
          {
            apiName: 'Contact_Welcome',
            label: 'Contact welcome',
            timing: 'afterSave',
            startsOn: 'create',
            condition: 'read',
            permissions: [{ name: 'Load_Data', bypass: true, held: false }],
            paths: [],
            messages: [],
            switches: [],
          },
        ],
        triggers: [],
        processes: [],
        workflowRules: [],
        assignmentRules: [],
        duplicateRules: [],
      },
    ]);
    // The lists, what Change Data Capture publishes, the composite, the
    // user's permissions and the custom permission it does not hold; the four
    // of the Tooling API count twice.
    expect(automation?.requests).toBe(9 + 4);
  });

  it('copies the file of a cloned record through the connection, one request each way', async () => {
    const DOCUMENT = '069000000000001AAA';
    const VERSION = '068000000000001AAA';
    const COPIED = '068000000000901AAA';
    const requests: Array<{ org: string; method: string; url: string; body?: string }> = [];
    const readOptions: unknown[] = [];
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
      return {
        ...connection,
        query: vi.fn(async (soql: string) => {
          if (/FROM ContentDocumentLink/.test(soql)) {
            return page(
              soql.includes(sfId('Account', 1))
                ? [
                    {
                      ContentDocumentId: DOCUMENT,
                      LinkedEntityId: sfId('Account', 1),
                      ShareType: 'V',
                      Visibility: 'AllUsers',
                    },
                  ]
                : [],
            );
          }
          if (/FROM ContentVersion WHERE ContentDocumentId/.test(soql)) {
            return page([
              {
                Id: VERSION,
                ContentDocumentId: DOCUMENT,
                Title: 'Scan',
                PathOnClient: 'scan.png',
                ContentSize: 4,
                ContentLocation: 'S',
                SharingPrivacy: 'N',
              },
            ]);
          }
          if (/FROM ContentVersion WHERE Id/.test(soql)) {
            return page([{ ContentDocumentId: '069000000000901AAA' }]);
          }
          if (/FROM Attachment/.test(soql)) return page([]);
          return connection.query(soql);
        }),
        request: vi.fn(
          async (request: { method: string; url: string; body?: string }, options?: object) => {
            requests.push({ org: orgId, ...request });
            if (request.url === '/limits') return { FileStorageMB: { Max: 200, Remaining: 200 } };
            if (request.method === 'GET') {
              readOptions.push(options);
              return Buffer.from('scan').toString('base64');
            }
            return { id: COPIED, success: true, errors: [] };
          },
        ),
      } as unknown as Connection;
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(SOQL_CONFIG);
    const result = await orchestrator.execute(graph, SOQL_CONFIG, {
      files: { maxFileSizeMB: 10, acceptedAsIs: false },
    });

    expect(requests.map((r) => [r.org, r.method, r.url])).toEqual([
      ['tgt', 'GET', '/limits'],
      ['src', 'GET', `/sobjects/ContentVersion/${VERSION}/VersionData`],
      ['tgt', 'POST', '/sobjects/ContentVersion'],
    ]);
    expect(readOptions).toEqual([{ encoding: 'base64', responseType: 'application/octet-stream' }]);
    expect(JSON.parse(requests[2].body ?? '{}')).toEqual({
      Title: 'Scan',
      PathOnClient: 'scan.png',
      VersionData: Buffer.from('scan').toString('base64'),
      // The first account the run created, as the fake target names it.
      FirstPublishLocationId: sfId('Account', 900),
    });
    expect(result.files?.objects).toEqual([
      { objectApiName: 'ContentDocument', planned: 1, plannedBytes: 4, copied: 1, failed: 0 },
    ]);
    expect(result.idRemapCreated).toContainEqual({
      objectApiName: 'ContentDocument',
      sourceIds: [DOCUMENT],
    });
  });

  it("reads and counts the archived activities through the org's queryAll when asked, each call counted, and any other read through query", async () => {
    const sent: Array<{ soql: string; scanAll: boolean }> = [];
    vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
          sent.push({ soql, scanAll: options?.scanAll === true });
          if (/COUNT\(\)/i.test(soql)) return { totalSize: 7, done: true, records: [] };
          return {
            totalSize: 2,
            done: false,
            // As jsforce 3 gives it, whatever opened the cursor.
            nextRecordsUrl: '/services/data/v62.0/query/01g-2000',
            records: [{ Id: '00T000000000001AAA' }],
          };
        }),
        queryMore: vi.fn(async (url: string) => {
          sent.push({ soql: url, scanAll: false });
          return { totalSize: 2, done: true, records: [{ Id: '00T000000000002AAA' }] };
        }),
      } as unknown as Connection;
    });
    const { orchestrator, services } = await compose();
    const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
    const deps = (executor as unknown as { deps: ForgeExecutorDeps }).deps;
    const before = services.requestsSent?.() ?? 0;
    const statement = 'SELECT Id FROM Task WHERE IsDeleted = false ORDER BY Id';

    const pages: unknown[][] = [];
    for await (const page of deps.queryPages?.('src', statement, { all: true }) ?? []) {
      pages.push(page);
    }
    const counted = await deps.countRecords?.('src', 'SELECT COUNT() FROM Task', { all: true });
    await deps.countRecords?.('src', 'SELECT COUNT() FROM Account');

    expect(pages).toEqual([[{ Id: '00T000000000001AAA' }], [{ Id: '00T000000000002AAA' }]]);
    expect(counted).toBe(7);
    expect(sent).toEqual([
      { soql: statement, scanAll: true },
      { soql: '/services/data/v62.0/query/01g-2000', scanAll: false },
      { soql: 'SELECT COUNT() FROM Task', scanAll: true },
      { soql: 'SELECT COUNT() FROM Account', scanAll: false },
    ]);
    expect((services.requestsSent?.() ?? 0) - before).toBe(4);
  });

  it('asks the target its time for a run to keep in its journal, the call counted', async () => {
    const getServerTimestamp = vi.fn(async () => ({ timestamp: '2026-10-13T10:00:00.000Z' }));
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) =>
        ({ ...fakeConnection(orgId), soap: { getServerTimestamp } }) as unknown as Connection,
    );
    const { orchestrator, services } = await compose();
    const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
    const deps = (executor as unknown as { deps: ForgeExecutorDeps }).deps;
    const before = services.requestsSent?.() ?? 0;

    expect(await deps.orgTime?.('tgt')).toBe('2026-10-13T10:00:00.000Z');
    expect((services.requestsSent?.() ?? 0) - before).toBe(1);
  });

  describe('the writes a run may send as Bulk API jobs', () => {
    /** The deps the composition wired the orchestrator's executor with. */
    function executorDepsOf(orchestrator: ForgeOrchestrator): ForgeExecutorDeps {
      const { executor } = (orchestrator as unknown as { deps: { executor: ForgeExecutor } }).deps;
      return (executor as unknown as { deps: ForgeExecutorDeps }).deps;
    }

    /** The jobs the fake org was sent, and every call each sent. */
    let jobs: Array<{ options: Record<string, unknown>; calls: string[] }>;

    /**
     * A connection whose Bulk API writes every job, answering as jsforce does:
     * a job with no id until the org opened it, its state the org's JSON, its
     * results read three ways in one call of jsforce's.
     */
    function bulkConnection(orgId: string) {
      const connection = fakeConnection(orgId);
      return {
        ...connection,
        query: vi.fn(async (soql: string) => {
          if (/FROM DuplicateRule/.test(soql)) {
            return { totalSize: 1, done: true, records: [{ SobjectType: 'Account' }] };
          }
          return connection.query(soql);
        }),
        bulk2: {
          createJob: (options: Record<string, unknown>) => {
            const job = { options: { ...options }, calls: [] as string[] };
            jobs.push(job);
            let uploaded = '';
            let opened = false;
            return {
              get id() {
                return opened ? '750000000000001AAA' : undefined;
              },
              open: async () => {
                job.calls.push('open');
                opened = true;
                return { id: '750000000000001AAA', state: 'Open' };
              },
              uploadData: async (csv: string) => {
                job.calls.push('upload');
                uploaded = csv;
              },
              close: async () => {
                job.calls.push('close');
              },
              abort: async () => {
                job.calls.push('abort');
              },
              check: async () => {
                job.calls.push('check');
                return {
                  id: '750000000000001AAA',
                  state: 'JobComplete',
                  numberRecordsProcessed: 2,
                };
              },
              getAllResults: async () => {
                job.calls.push('results');
                const [header, ...lines] = uploaded.trimEnd().split('\n');
                const columns = header.split(',');
                return {
                  successfulResults: lines.map((line, i) => ({
                    sf__Id: sfId('Contact', 900 + i),
                    sf__Created: 'true',
                    ...Object.fromEntries(columns.map((c, at) => [c, line.split(',')[at] ?? ''])),
                  })),
                  failedResults: [],
                  unprocessedRecords: [],
                };
              },
            };
          },
          job: () => ({
            check: async () => ({ state: 'JobComplete' }),
            getSuccessfulResults: async () => [],
            getAllResults: async () => ({ successfulResults: [] }),
            abort: async () => undefined,
          }),
        },
      };
    }

    beforeEach(() => {
      jobs = [];
      vi.mocked(getJsforceConnection).mockImplementation(
        async (orgId: string) => bulkConnection(orgId) as unknown as Connection,
      );
    });

    it("sends a write as one job through the target's Bulk API, naming no assignment rule, each of its calls counted with the run's", async () => {
      const { orchestrator, services } = await compose();
      const deps = executorDepsOf(orchestrator);
      const before = services.requestsSent?.() ?? 0;

      const answer = await deps.bulkWriteRecords?.(
        'tgt',
        'Contact',
        'insert',
        [{ LastName: 'A' }, { LastName: 'B' }],
        { bulkManager: new BulkApiManager(1) },
      );

      expect(jobs.map(({ options }) => options)).toEqual([
        { operation: 'insert', object: 'Contact' },
      ]);
      expect(jobs[0].calls).toEqual(['open', 'upload', 'close', 'check', 'results']);
      expect(answer?.rows).toEqual(['answered', 'answered']);
      expect(answer?.answers.map((a) => a.id)).toEqual([
        sfId('Contact', 900),
        sfId('Contact', 901),
      ]);
      // Opened, sent, closed, its state read once, its results three ways.
      expect(answer?.requests).toBe(3 + 1 + 3);
      expect((services.requestsSent?.() ?? 0) - before).toBe(answer?.requests);
    });

    it('sends no job of a lead or a case while the run applies the target’s assignment rules', async () => {
      const { orchestrator } = await compose();
      const graph = await orchestrator.discover(SOQL_CONFIG);
      // The orchestrator says what the run asks of the target's rules before it runs.
      await orchestrator.execute(graph, { ...SOQL_CONFIG, applyAssignmentRules: true });
      const deps = executorDepsOf(orchestrator);

      for (const objectName of ['Lead', 'Case']) {
        const answer = await deps.bulkWriteRecords?.(
          'tgt',
          objectName,
          'insert',
          [{ LastName: 'x' }],
          {
            bulkManager: new BulkApiManager(1),
          },
        );
        expect(answer?.untouched).toMatchObject({ unsupported: true });
        expect(answer?.requests).toBe(0);
      }
      expect(jobs).toEqual([]);
    });

    it('notes a job closed and lost, which reads its state again by its id through the target’s connection', async () => {
      // A job the org may be writing still: noted nowhere, nothing could wait
      // for it before the mute of the target's automation is given back.
      const LOST = '750000000000LOSTAA';
      const reads: Array<{ orgId: string; type: string; id: unknown }> = [];
      vi.mocked(getJsforceConnection).mockImplementation(async (orgId: string) => {
        const connection = bulkConnection(orgId);
        return {
          ...connection,
          bulk2: {
            ...connection.bulk2,
            job: (type: string, options: { id?: string }) => {
              reads.push({ orgId, type, id: options.id });
              return { check: async () => ({ id: options.id, state: 'JobComplete' }) };
            },
          },
        } as unknown as Connection;
      });
      const { orchestrator, services } = await compose();
      const deps = executorDepsOf(orchestrator);
      const lost = services.lostBulkJobs;
      const mark = lost?.count ?? 0;
      vi.mocked(forgeBulkWrite).mockRejectedValueOnce(
        new BulkJobLostError(LOST, 'the org did not answer'),
      );

      await expect(
        deps.bulkWriteRecords?.('tgt', 'Contact', 'insert', [{ LastName: 'x' }], {
          bulkManager: new BulkApiManager(1),
        }),
      ).rejects.toBeInstanceOf(BulkJobLostError);

      const noted = lost?.since(mark, 'tgt') ?? [];
      expect(noted).toEqual([{ orgId: 'tgt', objectApiName: 'Contact', jobId: LOST }]);
      expect(lost?.since(mark, 'src')).toEqual([]);
      let sent = 0;
      expect(await lost?.stillRunning(noted, () => sent++)).toEqual([]);
      expect(reads).toEqual([{ orgId: 'tgt', type: 'ingest', id: LOST }]);
      expect(sent).toBe(1);
    });

    it('notes no job of a write that failed before its job was closed', async () => {
      const { orchestrator, services } = await compose();
      const deps = executorDepsOf(orchestrator);
      const mark = services.lostBulkJobs?.count ?? 0;
      vi.mocked(forgeBulkWrite).mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));

      await expect(
        deps.bulkWriteRecords?.('tgt', 'Contact', 'insert', [{ LastName: 'x' }], {
          bulkManager: new BulkApiManager(1),
        }),
      ).rejects.toThrow('INVALID_SESSION_ID');

      expect(services.lostBulkJobs?.count).toBe(mark);
    });

    it('reads which objects the target’s duplicate rules watch, and says nothing when it will not say', async () => {
      const { orchestrator } = await compose();
      const deps = executorDepsOf(orchestrator);

      expect(await deps.duplicateRuleObjects?.('tgt')).toEqual(new Set(['Account']));

      vi.mocked(getJsforceConnection).mockImplementation(
        async (orgId: string) =>
          ({
            ...bulkConnection(orgId),
            query: vi.fn(async () => {
              throw new Error('INVALID_TYPE: sObject type DuplicateRule is not supported');
            }),
          }) as unknown as Connection,
      );
      expect(await deps.duplicateRuleObjects?.('tgt')).toBeUndefined();
    });
  });
});

describe('the discovery of a clone of the whole org, through the composition', () => {
  /** An object as the global describe lists it: one the user may query, create, edit and delete. */
  function listed(name: string, extra: Record<string, unknown> = {}) {
    return {
      name,
      keyPrefix: null,
      queryable: true,
      createable: true,
      updateable: true,
      deletable: true,
      customSetting: false,
      layoutable: true,
      ...extra,
    };
  }

  /** A field as jsforce's describe gives it. */
  function described(name: string, type: string, referenceTo: string[] = []) {
    return {
      name,
      type,
      createable: type !== 'id',
      updateable: type !== 'id',
      nillable: true,
      referenceTo,
      relationshipName: referenceTo.length > 0 ? name.replace(/Id$/, '') : null,
      cascadeDelete: false,
    };
  }

  /**
   * An org as a clone of the whole org reads it: its rows behind `query` and
   * `queryAll` as the memory org keeps them — an archived task only through
   * `queryAll`, a deleted one there too unless the statement says
   * `IsDeleted = false` — its global describes, and its figures of
   * `/limits/recordCount`, `{ sObjects: [{ count, name }] }`.
   */
  class WholeOrg extends MemoryRemovalOrg {
    /** The reads of `/limits/recordCount` it answered. */
    recordCountReads = 0;
    /** The statements it was asked to count, and whether through `queryAll`. */
    readonly counted: Array<{ soql: string; all: boolean }> = [];
    readonly tooling = {
      describeGlobal: async () => ({ sobjects: [{ name: 'FlowDefinitionView' }] }),
    };

    constructor(
      private readonly globals: Array<Record<string, unknown>>,
      private readonly figures: Record<string, number> = {},
    ) {
      super();
    }

    override async describeGlobal(): Promise<unknown> {
      this.requests++;
      return { sobjects: this.globals };
    }

    override async query(soql: string, options?: { scanAll?: boolean }) {
      if (/^SELECT COUNT\(\)/.test(soql))
        this.counted.push({ soql, all: options?.scanAll === true });
      return super.query(soql, options);
    }

    override async request(request: MemoryOrgRequest | string): Promise<unknown> {
      const asked = typeof request === 'string' ? { method: 'GET', url: request } : request;
      if (/^\/services\/data\/v\d+\.\d+\/limits\/recordCount$/.test(asked.url)) {
        this.recordCountReads++;
        this.requests++;
        return {
          sObjects: Object.entries(this.figures).map(([name, count]) => ({ count, name })),
        };
      }
      return super.request(asked);
    }
  }

  const WHOLE_ORG_CONFIG: ForgeConfig = {
    inputMode: 'org',
    depth: 'all',
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  };

  let source: WholeOrg;
  let target: WholeOrg;

  beforeEach(() => {
    source = new WholeOrg(
      [
        listed('Account'),
        listed('Contact'),
        listed('Task'),
        listed('AccountHistory'),
        listed('Endpoints__c', { customSetting: true }),
        listed('Empty__c'),
        listed('Report__c'),
        listed('Legacy__c'),
        listed('FlowDefinitionView'),
      ],
      { Account: 2, Contact: 1, Task: 1 },
    );
    target = new WholeOrg([
      listed('Account'),
      listed('Contact'),
      listed('Task'),
      listed('AccountHistory'),
      listed('Endpoints__c', { customSetting: true }),
      listed('Empty__c'),
      listed('Report__c', { createable: false }),
      listed('FlowDefinitionView', { createable: false }),
      listed('ObjectPermissions'),
    ]);
    source.changeSchema('Account', [described('Id', 'id'), described('Name', 'string')]);
    source.changeSchema('Contact', [
      described('Id', 'id'),
      described('LastName', 'string'),
      described('AccountId', 'reference', ['Account']),
    ]);
    source.changeSchema('Task', [
      described('Id', 'id'),
      described('Subject', 'string'),
      described('WhatId', 'reference', ['Account']),
    ]);
    source.add('Account', { Id: '001000000000001AAA', Name: 'One' });
    source.add('Account', { Id: '001000000000002AAA', Name: 'Two' });
    source.add('Contact', {
      Id: '003000000000001AAA',
      LastName: 'Who',
      AccountId: '001000000000001AAA',
    });
    // Three tasks: one live, one the org archived a year on, one in the bin.
    source.add('Task', { Id: '00T000000000001AAA', Subject: 'Live' });
    source.add('Task', { Id: '00T000000000002AAA', Subject: 'Archived' });
    source.archive('Task', '00T000000000002AAA');
    source.add('Task', { Id: '00T000000000003AAA', Subject: 'Deleted' });
    source.trash('Task', '00T000000000003AAA');
    source.add('Report__c', { Id: 'a01000000000001AAA' });
    source.add('Endpoints__c', { Id: 'a02000000000001AAA' });
    // What a permission set can give Create on, and Modify All Data held:
    // no user can create a report as data.
    target.changeSchema('ObjectPermissions', [
      {
        ...described('SobjectType', 'picklist'),
        picklistValues: ['Account', 'Contact', 'Task'].map((value) => ({ value, active: true })),
      },
    ]);
    target.add('UserPermissionAccess', {
      Id: '0XA000000000001AAA',
      PermissionsModifyAllData: true,
    });
    vi.mocked(getJsforceConnection).mockReset();
    vi.mocked(getJsforceConnection).mockImplementation(
      async (orgId: string) => (orgId === 'src' ? source : target) as unknown as Connection,
    );
  });

  it('counts each object as the org does, the archived tasks through queryAll and none in the bin, and says why it leaves each other out', async () => {
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(WHOLE_ORG_CONFIG);

    expect(graph.nodes.map((n) => [n.objectApiName, n.recordCount])).toEqual([
      ['Account', 2],
      ['Contact', 1],
      ['Task', 2],
    ]);
    expect(graph.edges.map((e) => `${e.sourceObject}>${e.targetObject}`).sort()).toEqual([
      'Account>Contact',
      'Account>Task',
    ]);
    expect(graph.leftOut).toEqual([
      { objectApiName: 'AccountHistory', reason: 'history' },
      { objectApiName: 'Empty__c', reason: 'empty' },
      { objectApiName: 'Endpoints__c', reason: 'customSetting' },
      { objectApiName: 'FlowDefinitionView', reason: 'metadata' },
      { objectApiName: 'Legacy__c', reason: 'missingInTarget' },
      { objectApiName: 'Report__c', reason: 'setup' },
    ]);
    expect(source.counted).toEqual([
      { soql: 'SELECT COUNT() FROM Account', all: false },
      { soql: 'SELECT COUNT() FROM Contact', all: false },
      { soql: 'SELECT COUNT() FROM Empty__c', all: false },
      { soql: 'SELECT COUNT() FROM Task WHERE IsDeleted = false', all: true },
    ]);
    expect(source.recordCountReads).toBe(1);
    expect(target.recordCountReads).toBe(0);
  });

  it("keeps an object whose count does not answer at the org's own figure of it", async () => {
    vi.spyOn(source, 'query').mockImplementation(async (soql: string) => {
      if (soql.includes('FROM Contact')) throw new Error('socket hang up');
      return MemoryRemovalOrg.prototype.query.call(source, soql);
    });
    const { orchestrator } = await compose();

    const graph = await orchestrator.discover(WHOLE_ORG_CONFIG);

    const contact = graph.nodes.find((n) => n.objectApiName === 'Contact');
    expect(contact).toMatchObject({ recordCount: 1, recordCountApproximate: true });
  });
});

describe('the describe a run of Forge reads its fields from', () => {
  it('keeps whether the org follows the object in a feed, and says nothing it was not told', () => {
    const described = (feedEnabled?: boolean) =>
      toForgeObjectDescribe({
        name: 'Case',
        keyPrefix: '500',
        recordTypeInfos: [],
        childRelationships: [],
        fields: [],
        ...(feedEnabled === undefined ? {} : { feedEnabled }),
      } as unknown as Parameters<typeof toForgeObjectDescribe>[0]);

    expect(described(true).feedEnabled).toBe(true);
    expect(described(false).feedEnabled).toBe(false);
    expect('feedEnabled' in described()).toBe(false);
  });

  it('keeps whether the org groups, orders and aggregates by a field, and says nothing it was not told', () => {
    const described = toForgeObjectDescribe({
      name: 'FeedItem',
      createable: true,
      keyPrefix: '0D5',
      recordTypeInfos: [],
      childRelationships: [],
      fields: [
        { name: 'Id', type: 'id', aggregatable: false, groupable: false, sortable: true },
        { name: 'ParentId', type: 'reference', referenceTo: ['Case'], groupable: true },
        { name: 'Body', type: 'textarea' },
      ],
    } as unknown as Parameters<typeof toForgeObjectDescribe>[0]);

    expect(
      described.fields.map(({ name, groupable, sortable, aggregatable }) => ({
        name,
        groupable,
        sortable,
        aggregatable,
      })),
    ).toEqual([
      { name: 'Id', groupable: false, sortable: true, aggregatable: false },
      { name: 'ParentId', groupable: true, sortable: undefined, aggregatable: undefined },
      { name: 'Body', groupable: undefined, sortable: undefined, aggregatable: undefined },
    ]);
    expect(described.fields.map((f) => 'groupable' in f)).toEqual([true, true, false]);
  });
});

describe('registerForgeGraphViewListener', () => {
  /** A change of the settings `changed` names, as VS Code reports it. */
  const change = (...changed: string[]) => ({
    affectsConfiguration: (section: string) =>
      changed.some((key) => key === section || key.startsWith(`${section}.`)),
  });

  beforeEach(() => {
    configurationListeners.length = 0;
  });

  it('tells the panels the settings again when the Forge graph view changes', () => {
    const postSettings = vi.fn();
    registerForgeGraphViewListener({ postSettings });

    configurationListeners.forEach((listener) => listener(change('sandforge.forge.graphView')));

    expect(postSettings).toHaveBeenCalledTimes(1);
  });

  it('tells the panels the settings again when the anonymization mode changes', () => {
    const postSettings = vi.fn();
    registerForgeGraphViewListener({ postSettings });

    configurationListeners.forEach((listener) => listener(change('sandforge.anonymization.mode')));

    expect(postSettings).toHaveBeenCalledTimes(1);
  });

  it('says nothing when Grappe is turned on or off: no page lists it any more', () => {
    const postSettings = vi.fn();
    registerForgeGraphViewListener({ postSettings });

    configurationListeners.forEach((listener) => listener(change('sandforge.grappe.enabled')));

    expect(postSettings).not.toHaveBeenCalled();
  });

  it('says nothing when another setting changes', () => {
    const postSettings = vi.fn();
    registerForgeGraphViewListener({ postSettings });

    configurationListeners.forEach((listener) =>
      listener(change('sandforge.seed.defaultBatchSize', 'editor.fontSize')),
    );

    expect(postSettings).not.toHaveBeenCalled();
  });
});
