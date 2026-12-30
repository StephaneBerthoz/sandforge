import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  picklistValuesRewritten,
  type BaseMessage,
  type FrozenManifestInfo,
  type FrozenProjectConfig,
} from '@sandforge/shared';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { FrozenDatasetLoader } from '../../modules/frozendataset/FrozenDatasetLoader.js';
import { readWholeDataset } from '../../modules/frozendataset/FrozenDatasetReader.js';
import { SasPathGuard, findRepoRoot } from '../../modules/frozendataset/SasPathGuard.js';
import { SasReferenceIdMappingStore } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import type { FrozenLoadConfig } from '../../modules/frozendataset/loadTypes.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

type Row = Record<string, unknown>;

/**
 * Two deals, the second at a stage and of a kind the lists no longer hold, as
 * records kept from before a list was tidied up do.
 */
const DEALS: Row[] = [
  { Id: '006000000000001AAA', Name: 'One', StageName: 'Closed Won', Kind__c: 'New' },
  { Id: '006000000000002AAA', Name: 'Two', StageName: 'Negotiation (2019)', Kind__c: 'Swap' },
];
/** Each picklist both orgs require, and what it lists. The stage alone takes any value. */
const LISTS: Record<string, string[]> = {
  StageName: ['Prospecting', 'Closed Won'],
  Kind__c: ['Renewal', 'New'],
};
const RESTRICTED: ReadonlySet<string> = new Set(['Kind__c']);

const picklistsDescribed = () =>
  Object.entries(LISTS).map(([name, values]) => ({
    name,
    type: 'picklist',
    createable: true,
    nillable: false,
    defaultedOnCreate: false,
    restrictedPicklist: RESTRICTED.has(name),
    picklistValues: values.map((value) => ({ value, label: value, active: true })),
  }));

function sourceOrg() {
  const describes: Record<string, unknown> = {
    Opportunity: {
      name: 'Opportunity',
      fields: [
        { name: 'Id', type: 'id' },
        { name: 'Name', type: 'string', nillable: false, createable: true },
        ...picklistsDescribed(),
      ],
      childRelationships: [],
    },
  };
  const answer = (records: Row[], totalSize = records.length) => ({
    records,
    done: true,
    totalSize,
  });
  return {
    describeGlobal: async () => ({ sobjects: [{ name: 'Opportunity', keyPrefix: '006' }] }),
    describe: async (name: string) => describes[name],
    queryMore: async () => answer([]),
    query: async (soql: string) => {
      if (soql.includes('axisValue')) {
        return answer(DEALS.map(({ StageName }) => ({ axisValue: StageName })));
      }
      const among = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map(([, name, list]) => ({
        name,
        values: list.split(',').map((value) => value.trim().replace(/^'|'$/g, '')),
      }));
      const equal = [...soql.matchAll(/(\w+) = '([^']*)'/g)];
      const found = DEALS.filter((row) =>
        among.every(({ name, values }) => values.includes(String(row[name]))),
      ).filter((row) => equal.every(([, name, value]) => String(row[name]) === value));
      return soql.startsWith('SELECT COUNT()') ? answer([], found.length) : answer(found);
    },
  };
}

describe('a required picklist one record of a Frozen dataset holds no value of', () => {
  let sasDir: string;
  let manifest: FrozenManifestInfo;

  beforeEach(async () => {
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
    vi.mocked(getJsforceConnection).mockResolvedValue(sourceOrg() as never);
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-required-'));
    fs.writeFileSync(
      path.join(sasDir, 'rules.json'),
      JSON.stringify({
        rulesVersion: '1.0.0',
        rules: { 'Opportunity.Name': { generator: 'companyName' } },
      }),
    );
    const config: FrozenProjectConfig = {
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
      sasDir,
    };
    const store = new Map<string, unknown>([['frozen:config', config]]);
    const postToWebview = vi.fn();
    let id = 0;
    const handler = new FrozenDatasetHandler({
      log: vi.fn(),
      broker: { postToWebview },
      stateSync: {},
      orgManager: { getOrg: vi.fn() },
      orgRegistry: {},
      configStore: {
        get: (key: string) => store.get(key),
        set: (key: string, value: unknown) => store.set(key, value),
      },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: { piiDetector: new PIIDetector() },
      nextId: () => String(++id),
    } as unknown as HandlerDeps);
    for (const type of ['frozen:select', 'frozen:extract']) {
      await handler.handle(
        inboundRequest({
          id: type,
          type,
          timestamp: Date.now(),
          payload: { sourceOrgId: 'org-1' },
        } as BaseMessage),
      );
    }
    const messages = postToWebview.mock.calls.map(
      ([message]) => message as { type: string; payload: { manifest: FrozenManifestInfo } },
    );
    expect(messages.filter(({ type }) => type.endsWith(':error'))).toEqual([]);
    manifest = messages.find(({ type }) => type === 'frozen:extract:response')!.payload.manifest;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  /** Loads the dataset on disk into an org that refuses a record as Salesforce does. */
  async function load(config: FrozenLoadConfig = {}) {
    const sent: Row[] = [];
    const guard = new SasPathGuard(findRepoRoot(process.cwd()));
    const refusal = (statusCode: string, message: string, field: string) => ({
      id: '',
      success: false,
      errors: [`${statusCode}: ${message}`],
      errorDetails: [{ statusCode, message, fields: [field] }],
    });
    const loader = new FrozenDatasetLoader({
      orgAccess: {
        query: async () => [],
        describe: async () => ({
          name: 'Opportunity',
          fields: [
            {
              name: 'Name',
              type: 'string',
              createable: true,
              nillable: false,
              defaultedOnCreate: false,
            },
            ...picklistsDescribed(),
          ],
        }),
        picklistValues: async () => [],
      },
      writer: {
        insert: async (_org, _object, rows) => {
          sent.push(...rows);
          return rows.map((row, n) => {
            for (const [field, values] of Object.entries(LISTS)) {
              if (row[field] === undefined) {
                const missing = `Required fields are missing: [${field}]`;
                return refusal('REQUIRED_FIELD_MISSING', missing, field);
              }
              if (RESTRICTED.has(field) && !values.includes(String(row[field]))) {
                const bad = `bad value for restricted picklist field: ${field}`;
                return refusal('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST', bad, field);
              }
            }
            return { id: `006XX000000000${n}AAA`, success: true, errors: [] };
          });
        },
        update: async (_org, _object, rows) =>
          rows.map(({ Id }) => ({ id: String(Id), success: true, errors: [] })),
        delete: async (_org, _object, ids) => ids.map((id) => ({ id, success: true, errors: [] })),
      },
      guard: new ProductionGuard(),
      mockDetector: { areCalloutsMocked: async () => true },
      recordTypeResolver: { resolveByDeveloperName: async () => null },
      mappingStore: new SasReferenceIdMappingStore(sasDir, { guard }),
      config,
      sasGuard: guard,
    });
    const { dataset } = await readWholeDataset(path.join(sasDir, 'dataset'), guard);
    const options = { orgId: '00D-target', orgTier: 'development' as const, dataset, sasDir };
    const plan = await loader.planLoad(options);
    return { plan, report: await loader.load(options), sent };
  }

  const filled = (field: string, replacedWith: string) => ({
    objectApiName: 'Opportunity',
    field,
    scope: 'empty',
    records: 1,
    replacedWith,
  });

  it('is written with the first value its list holds, which the preview and the result say, where the record was refused', async () => {
    expect(manifest.coverage?.requiredLeftEmpty).toEqual([
      'Opportunity.Kind__c',
      'Opportunity.StageName',
    ]);

    const { plan, report, sent } = await load();

    expect(sent.map(({ StageName, Kind__c }) => [StageName, Kind__c])).toEqual([
      ['Closed Won', 'New'],
      ['Prospecting', 'Renewal'],
    ]);
    expect(report).toMatchObject({
      status: 'completed',
      perObject: [{ inserted: 2, failed: [] }],
      requiredDefaults: [],
    });
    const said = [filled('StageName', 'Prospecting'), filled('Kind__c', 'Renewal')];
    expect(plan.picklistValuesRewritten).toEqual(said);
    expect(picklistValuesRewritten(report.alignment.adjustments)).toEqual(said);
  });

  it('is written with the value declared for it, and with the first of a list that does not take that one', async () => {
    const { plan, report, sent } = await load({
      requiredFieldDefaults: {
        'Opportunity.StageName': 'Closed Won',
        'Opportunity.Kind__c': 'Swap',
      },
    });

    expect(sent.map(({ StageName, Kind__c }) => [StageName, Kind__c])).toEqual([
      ['Closed Won', 'New'],
      ['Closed Won', 'Renewal'],
    ]);
    expect(report.status).toBe('completed');
    const declared = { objectApiName: 'Opportunity', field: 'StageName', affectedRecords: 1 };
    expect(plan.requiredDefaults).toEqual([declared]);
    expect(report.requiredDefaults).toEqual([{ ...declared, value: 'Closed Won' }]);
    expect(plan.picklistValuesRewritten).toEqual([filled('Kind__c', 'Renewal')]);
  });
});
