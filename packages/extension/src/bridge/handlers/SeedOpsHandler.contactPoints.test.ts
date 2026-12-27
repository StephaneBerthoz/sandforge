import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SeedOpsHandler } from './SeedOpsHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import type { SeedExecutionResult, SeedTemplate } from '@sandforge/shared';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import {
  SeedOrchestrator,
  type SeedOrchestratorDependencies,
} from '../../modules/seed/SeedOrchestrator.js';
import { isReservedPhone } from '../../modules/seed/LocaleData.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { inboundRequest } from '../../test/mockFactories.js';

const mockGetConn = vi.mocked(getJsforceConnection);

/*
 * The panel's seed hands Seed the type of each field it describes
 * (`describeFieldTypes`): a phone field no name gives away, `Reach__c`, was
 * otherwise filled with the number the template sets, as typed.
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

/** Contacts who all have the number of one person, in a field only its type says is a phone. */
function seedTemplate(keepContactPoints?: true): SeedTemplate {
  return {
    id: 'tpl-contacts',
    name: 'contacts',
    description: 'test',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Contact',
        recordCount: 2,
        batchSize: 200,
        insertOrder: 0,
        excludedFields: [],
        fieldRules: [
          { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'Doe' } },
          { fieldApiName: 'Reach__c', ruleType: 'static', config: { staticValue: '+33612345678' } },
        ],
      },
    ],
    ...(keepContactPoints ? { keepContactPoints } : {}),
    tags: [],
    createdAt: '2026-12-27T00:00:00Z',
    updatedAt: '2026-12-27T00:00:00Z',
  };
}

const CONTACT = {
  name: 'Contact',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'LastName', type: 'string', createable: true, nillable: false, length: 80 },
    { name: 'Reach__c', type: 'phone', createable: true, nillable: true, length: 40 },
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

/** Runs `seed:execute` of the template through the handler, on an org that takes every contact. */
async function seeded(template: SeedTemplate) {
  const sent: Array<Record<string, unknown>> = [];
  let made = 0;
  const create = vi.fn(async (records: Array<Record<string, unknown>>) => {
    sent.push(...records);
    return records.map(() => ({ success: true, id: `003${String(made++).padStart(12, '0')}AAA` }));
  });
  const page = (records: unknown[]) => ({ done: true, totalSize: records.length, records });
  mockGetConn.mockResolvedValue({
    describe: async () => CONTACT,
    describeGlobal: async () => ({ sobjects: [{ name: 'Contact', createable: true }] }),
    query: async () => page([]),
    sobject: () => ({ describe: async () => CONTACT, create }),
  } as never);
  const deps = createMockDeps();
  let result: SeedExecutionResult | undefined;
  deps.services = {
    getSandforgeSetting: <T>(_key: string, fallback: T): T => fallback,
    isAIEnabled: () => false,
    aiClient: () => ({ chat: () => Promise.reject(new Error('no AI in this test')) }),
    seedOrchestrator: (orchestratorDeps: SeedOrchestratorDependencies) => {
      const orchestrator = new SeedOrchestrator(orchestratorDeps);
      return {
        execute: async (...args: Parameters<SeedOrchestrator['execute']>) => {
          result = await orchestrator.execute(...args);
          return result;
        },
      };
    },
  } as unknown as HandlerDeps['services'];
  const msg: InboundRequest = inboundRequest({
    id: 'req-contact-points-1',
    type: 'seed:execute',
    timestamp: Date.now(),
    payload: { orgId: 'org-1', template, dryRun: false, locale: 'en_US' },
  });
  await new SeedOpsHandler(deps).handle(msg);
  if (!result) throw new Error('seed:execute never reached the orchestrator');
  return { sent, result };
}

describe('SeedOpsHandler — a template that sets a phone number itself', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes one that reaches nobody in a field its describe types as a phone, and names it', async () => {
    const { sent, result } = await seeded(seedTemplate());

    expect(sent).toHaveLength(2);
    expect(sent.every((contact) => isReservedPhone(String(contact.Reach__c), 'fr_FR'))).toBe(true);
    expect(result.objectResults[0]?.contactPointsReplaced).toEqual([
      { field: 'Reach__c', kind: 'phone' },
    ]);
    // The page words it from the fields above, in its own language.
    expect(result.objectResults[0]).not.toHaveProperty('notes');
  });

  it('writes the number as typed when the template says to keep it', async () => {
    const { sent, result } = await seeded(seedTemplate(true));

    expect(sent.map((contact) => contact.Reach__c)).toEqual(['+33612345678', '+33612345678']);
    expect(result.objectResults[0]).not.toHaveProperty('contactPointsReplaced');
  });
});
