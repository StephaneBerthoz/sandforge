import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BaseMessage,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeTargetAutomation,
} from '@sandforge/shared';
import { withForgeClassification } from '@sandforge/shared';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ForgeExecutor, type FieldInfo } from '../../modules/forge/ForgeExecutor.js';
import { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import { ForgePlanGenerator } from '../../modules/forge/ForgePlanGenerator.js';
import { GraphDiscoveryService } from '../../modules/forge/GraphDiscoveryService.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { cursorPages } from '../../modules/forge/queryAllPages.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { SampleSourceOrg } from '../../test/sampleSourceOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';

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

/*
 * A graph read under one anonymization and run under another, from the
 * panel's messages to the records the target is sent: the real handler,
 * discovery, orchestrator, executor and detector over an account and its
 * contact. What the target is sent is read, not what the run says of it.
 */

type Row = Record<string, unknown>;

const field = (name: string, type: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  type,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: type === 'reference',
  nillable: true,
  ...(name === 'Id' || type === 'reference' ? {} : { length: type === 'textarea' ? 32000 : 255 }),
  ...more,
});

const FIELDS: Readonly<Record<string, FieldInfo[]>> = {
  Account: [
    field('Id', 'id'),
    field('Name', 'string'),
    field('Industry', 'string'),
    field('Description', 'textarea'),
  ],
  Contact: [
    field('Id', 'id'),
    field('FirstName', 'string'),
    field('LastName', 'string'),
    field('Badge__c', 'string'),
    field('Description', 'textarea'),
    field('AccountId', 'reference', { referenceTo: ['Account'] }),
  ],
};
const PREFIX: Readonly<Record<string, string>> = { Account: '001', Contact: '003' };

const ACCOUNT = '001S00000000001AAA';
const CONTACT = '003S00000000001AAA';

/** What names someone in the source, none of it in a copy that anonymizes everything. */
const NAMES = /Harborline|Lindqvist/;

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

/** The clone of the account, as the form sends it. */
const config = (extra: Partial<ForgeConfig>): ForgeConfig => ({
  inputMode: 'record',
  recordId: ACCOUNT,
  depth: 'direct',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  anonymizePII: true,
  skipEmpty: false,
  batchSize: 'auto',
  ...extra,
});

const EVERYTHING = config({ anonymizationMode: 'everything' });

describe('a graph read under one anonymization and run under another, from the Forge panel', () => {
  let handler: ForgeHandler;
  let deps: HandlerDeps;
  /** The records the target was sent, by object, in the order they were. */
  let sent: Array<{ object: string; row: Row }>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-29T09:00:00.000Z'));
    sent = [];
    const source = new SampleSourceOrg();
    for (const [object, fields] of Object.entries(FIELDS)) {
      source.columns.set(object, ['IsDeleted', ...fields.map(({ name }) => name)]);
    }
    source.add('Account', {
      Id: ACCOUNT,
      IsDeleted: false,
      Name: 'Harborline Freight',
      Industry: 'Shipping',
      Description: 'Ask for Ingrid Lindqvist.',
    });
    source.add('Contact', {
      Id: CONTACT,
      IsDeleted: false,
      FirstName: 'Ingrid',
      LastName: 'Lindqvist',
      Badge__c: 'B-7741',
      Description: 'Ingrid Lindqvist signs.',
      AccountId: ACCOUNT,
    });
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    const broker = { postToWebview: vi.fn() };
    deps = {
      log: vi.fn(),
      broker: { ...broker, replyToRequester: broker.postToWebview },
      stateSync: {},
      orgManager: {
        getOrg: (id: string) => ({ orgType: 'Sandbox', alias: id === 'tgt' ? 'TGT' : 'SRC' }),
      },
      orgRegistry: {},
      configStore: store,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: { getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      nextId: () => String(++n),
    } as unknown as HandlerDeps;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: async () => ({ records: [], done: true, totalSize: 0 }),
      request: async () => ({
        DataStorageMB: { Max: 200, Remaining: 150 },
        DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      }),
    } as never);

    const detector = new PIIDetector();
    const discoveryService = new GraphDiscoveryService({
      describeObject: async (_org, object) => ({
        name: object,
        fields: (FIELDS[object] ?? []).map((f) => ({
          name: f.name,
          type: f.type ?? 'string',
          referenceTo: [...(f.referenceTo ?? [])],
          relationshipName: f.isReference ? f.name.replace(/Id$/, '') : null,
          isMasterDetail: false,
          nillable: true,
          createable: f.createable,
          updateable: f.updateable,
        })),
        childRelationships:
          object === 'Account'
            ? [
                {
                  childSObject: 'Contact',
                  field: 'AccountId',
                  relationshipName: 'Contacts',
                  isCascadeDelete: false,
                },
              ]
            : [],
      }),
      queryCount: async (_org, soql) => (await source.query(soql)).totalSize,
      detectPII: (fields) => personalFieldsByApiName(detector, fields),
      describeGlobal: async () =>
        Object.entries(PREFIX).map(([name, keyPrefix]) => ({ name, keyPrefix })),
    });
    const executor = new ForgeExecutor({
      describeFields: async (_org, object) => FIELDS[object] ?? [],
      queryRecords: async (org, soql) => {
        const rows: Row[] = [];
        if (org !== 'src') return rows;
        for await (const page of cursorPages(source, soql)) rows.push(...page);
        return rows;
      },
      countRecords: async (_org, soql) => (await source.query(soql)).totalSize,
      insertRecords: async (_org, object, rows) =>
        rows.map((row) => {
          sent.push({ object, row: { ...row } });
          const id = `${PREFIX[object]}T${String(sent.length).padStart(11, '0')}AAA`;
          return { id, success: true, errors: [] };
        }),
      updateRecords: async (_org, _object, rows) =>
        rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
      isObjectCreatable: async () => true,
    });
    handler = new ForgeHandler(deps);
    handler.setForgeOrchestrator(new ForgeOrchestrator({ discoveryService, executor }), {
      planGenerator: new ForgePlanGenerator(),
      targetAutomation: { readForGraph: async () => QUIET } as unknown as TargetAutomationReader,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Send a message of the panel and read the payload of its answer. */
  async function ask<T>(type: string, payload: unknown, answer: string): Promise<T> {
    const post = vi.mocked(deps.broker.postToWebview);
    post.mockClear();
    await handler.handle(
      inboundRequest({ id: `wv-${type}`, type, timestamp: Date.now(), payload } as BaseMessage),
    );
    const answers = post.mock.calls.map(([m]) => m as BaseMessage & { payload: T });
    const said = answers.find((m) => m.type === answer);
    if (!said) throw new Error(`${type}: ${JSON.stringify(answers.map((m) => m))}`);
    return said.payload;
  }

  const discover = async (asked: ForgeConfig): Promise<ForgeGraph> =>
    (
      await ask<{ graph: ForgeGraph }>(
        'forge:discover',
        { config: asked },
        'forge:discover:response',
      )
    ).graph;

  /** Run the graph, and read the records the target was sent, by object. */
  const run = async (graph: ForgeGraph, asked: ForgeConfig): Promise<Record<string, Row>> => {
    sent = [];
    const { result } = await ask<{ result: ForgeExecutionResult }>(
      'forge:execute',
      { graph, config: asked },
      'forge:execute:response',
    );
    expect(result.status).toBe('success');
    return Object.fromEntries(sent.map(({ object, row }) => [object, row]));
  };

  /** The graph once its plan was asked for, as the page puts it back in the store. */
  const planned = async (graph: ForgeGraph, asked: ForgeConfig): Promise<ForgeGraph> =>
    (
      await ask<{ graph?: ForgeGraph }>(
        'forge:plan:request',
        { graph, config: asked },
        'forge:plan:response',
      )
    ).graph ?? graph;

  /** The objects and relations of a graph, nothing said of their fields: a starter template's. */
  const unread = (graph: ForgeGraph): ForgeGraph => ({
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      fieldCount: 0,
      piiFields: [],
      piiFieldFacts: undefined,
      anonymizeFields: [],
    })),
  });

  it('copies no account name nor text as the source holds it when everything is asked for five minutes after a standard clone of the same record', async () => {
    const standard = await run(await discover(config({})), config({}));
    // What the standard mode writes, and goes on writing.
    expect(standard['Account']).toMatchObject({ Name: 'Harborline Freight' });
    expect(standard['Contact']?.['LastName']).not.toBe('Lindqvist');

    vi.setSystemTime(new Date('2026-12-29T09:05:00.000Z'));
    const copies = await run(await discover(EVERYTHING), EVERYTHING);

    expect(JSON.stringify(copies)).not.toMatch(NAMES);
    expect(copies['Account']).toMatchObject({ Industry: 'Shipping' });
  });

  it('names the fields everything covers in the graph it answers with, which Review lists, and serves a standard clone its own', async () => {
    const personal = async (asked: ForgeConfig): Promise<string[] | undefined> =>
      (await discover(asked)).nodes.find((n) => n.objectApiName === 'Account')?.anonymizeFields;

    expect(await personal(config({}))).toEqual([]);
    expect(await personal(EVERYTHING)).toEqual(['Name', 'Description']);
    expect(await personal(config({}))).toEqual([]);
  });

  it('replaces the personal fields of a graph whose objects say nothing of theirs, read as its plan is made', async () => {
    const graph = unread(await discover(config({ anonymizePII: false })));

    const standard = await run(await planned(graph, config({})), config({}));
    expect(standard['Contact']?.['LastName']).not.toBe('Lindqvist');

    vi.setSystemTime(new Date('2026-12-29T09:05:00.000Z'));
    const copies = await run(await planned(graph, EVERYTHING), EVERYTHING);
    expect(JSON.stringify(copies)).not.toMatch(NAMES);
  });

  it('replaces them too when how the org classifies its fields was read first, and the plan answered after the run', async () => {
    const graph = withForgeClassification(
      unread(await discover(config({ anonymizePII: false }))),
      {
        objects: [
          {
            objectApiName: 'Contact',
            fields: { Badge__c: { complianceGroups: ['GDPR'], classification: 'PII' } },
          },
        ],
        requests: 1,
        refused: [],
      },
      true,
    );

    const standard = await run(graph, config({}));
    expect(standard['Contact']?.['LastName']).not.toBe('Lindqvist');
    expect(standard['Contact']?.['Badge__c']).not.toBe('B-7741');

    vi.setSystemTime(new Date('2026-12-29T09:05:00.000Z'));
    const copies = await run(graph, EVERYTHING);
    expect(JSON.stringify(copies)).not.toMatch(NAMES);
    expect(copies['Contact']?.['Badge__c']).not.toBe('B-7741');
  });

  it('replaces them in the run after a simulation that counted the fields of its objects before the plan had read them', async () => {
    // The page keeps the counts a run reports on the graph, for the next run.
    const graph = unread(await discover(config({ anonymizePII: false })));
    const counted = { ...graph, nodes: graph.nodes.map((n) => ({ ...n, fieldCount: 6 })) };

    const standard = await run(counted, config({}));
    expect(standard['Contact']?.['LastName']).not.toBe('Lindqvist');

    vi.setSystemTime(new Date('2026-12-29T09:05:00.000Z'));
    const copies = await run(counted, EVERYTHING);
    expect(JSON.stringify(copies)).not.toMatch(NAMES);
  });
});
