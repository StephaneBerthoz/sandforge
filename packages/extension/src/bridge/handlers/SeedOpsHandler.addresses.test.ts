import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { SeedExecutionResult, SeedTemplate } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import {
  SeedOrchestrator,
  type SeedOrchestratorDependencies,
} from '../../modules/seed/SeedOrchestrator.js';
import { addressFields, addressRefusal } from '../../modules/seed/addressPicklists.fixtures.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/*
 * The panel's seed hands Seed the address picklists of the describe it reads
 * (`describeAddressPicklists`): without it, a French seed into a Developer
 * Edition with state and country picklists sent "France" with a region the
 * org does not list, and every account was refused.
 */

function createMockDeps(): HandlerDeps {
  let idCounter = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn(() => undefined),
      set: vi.fn(),
      delete: vi.fn(),
      has: vi.fn(() => false),
      getKeysByPrefix: vi.fn(() => []),
      getByCategory: vi.fn(() => ({})),
      getAllKeys: vi.fn(() => []),
      clearCategory: vi.fn(),
      clearAll: vi.fn(),
      initialize: vi.fn(),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    robustness: {
      ...DEFAULT_ROBUSTNESS_CONFIG,
      retry: { ...DEFAULT_ROBUSTNESS_CONFIG.retry, maxRetries: 0 },
    },
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    } as unknown as HandlerDeps['infraServices'],
    nextId: () => String(++idCounter),
  };
}

/** Accounts with an address the faker draws, as the built-in templates write them. */
function seedTemplate(): SeedTemplate {
  return {
    id: 'tpl-addresses',
    name: 'addresses',
    description: 'test',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Account',
        recordCount: 5,
        batchSize: 200,
        insertOrder: 0,
        excludedFields: [],
        fieldRules: [
          { fieldApiName: 'Name', ruleType: 'faker', config: { fakerMethod: 'company' } },
          { fieldApiName: 'BillingCity', ruleType: 'faker', config: { fakerMethod: 'city' } },
          { fieldApiName: 'BillingState', ruleType: 'faker', config: { fakerMethod: 'state' } },
          {
            fieldApiName: 'BillingCountry',
            ruleType: 'faker',
            config: { fakerMethod: 'country' },
          },
        ],
      },
    ],
    tags: [],
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
  };
}

/** Account, as an org with state and country picklists describes it. */
const ACCOUNT = {
  name: 'Account',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 255 },
    { name: 'BillingCity', type: 'string', createable: true, nillable: true, length: 40 },
    ...addressFields('Billing').map((field) => ({ nillable: true, ...field })),
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

function emptySeedResult(): SeedExecutionResult {
  return {
    templateId: 'tpl-addresses',
    operationId: 'op-1',
    status: 'success',
    objectResults: [],
    totalRecordsCreated: 0,
    totalRecordsFailed: 0,
    duration: 1,
    timestamp: '2026-12-05T00:00:00.000Z',
  };
}

/** The dependencies the handler hands the orchestrator, for a French `seed:execute`. */
async function captureDeps(deps: HandlerDeps): Promise<SeedOrchestratorDependencies> {
  let captured: SeedOrchestratorDependencies | undefined;
  deps.services = {
    getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
    isAIEnabled: () => false,
    aiClient: () => ({ chat: () => Promise.reject(new Error('no AI in this test')) }),
    seedOrchestrator: (orchestratorDeps: SeedOrchestratorDependencies) => {
      captured = orchestratorDeps;
      return { execute: () => Promise.resolve(emptySeedResult()) };
    },
  } as unknown as HandlerDeps['services'];
  const msg: InboundRequest = inboundRequest({
    id: 'req-addresses-1',
    type: 'seed:execute',
    timestamp: Date.now(),
    payload: { orgId: 'org-1', template: seedTemplate(), dryRun: false, locale: 'fr_FR' },
  });
  await new SeedOpsHandler(deps).handle(msg);
  if (!captured) throw new Error('seed:execute never reached the orchestrator factory');
  return captured;
}

describe('SeedOpsHandler — an org with state and country picklists', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes every account of a French seed by the codes the org lists, its region left out', async () => {
    const sent: Array<Record<string, unknown>> = [];
    let made = 0;
    const create = vi.fn(async (records: Array<Record<string, unknown>>) => {
      sent.push(...records);
      return records.map((record) => {
        const refusal = addressRefusal(record, 'Billing');
        return refusal
          ? { success: false, errors: refusal.errorDetails }
          : { success: true, id: `001${String(made++).padStart(12, '0')}AAA` };
      });
    });
    const page = (records: unknown[]) => ({ done: true, totalSize: records.length, records });
    mockGetConn.mockResolvedValue({
      describe: async () => ACCOUNT,
      describeGlobal: async () => ({ sobjects: [{ name: 'Account', createable: true }] }),
      query: async () => page([]),
      sobject: () => ({ describe: async () => ACCOUNT, create }),
    } as never);

    const deps = await captureDeps(createMockDeps());
    const result = await new SeedOrchestrator(deps).execute(seedTemplate(), 'org-1');

    expect(sent).toHaveLength(5);
    for (const account of sent) {
      expect(account.BillingCountryCode).toBe('FR');
      expect(account).not.toHaveProperty('BillingCountry');
      expect(account).not.toHaveProperty('BillingState');
    }
    expect(result.objectResults[0]).toMatchObject({ recordsCreated: 5, recordsFailed: 0 });
    expect(result.objectResults[0].errors).toEqual([
      'Drawn without BillingState on 5 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for France (5).',
    ]);
  });
});
