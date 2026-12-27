import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, ForgeConfig, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { ForgePlanGenerator } from '../../modules/forge/ForgePlanGenerator.js';
import type { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Review's plan says how the run gets through each cycle. A clone of whole
 * tables writes the accounts before the contacts of their relations, and
 * fills in the account's lookup at its contact: read from the graph alone,
 * the plan said the contacts' lookup to their account was left empty.
 */

function node(objectApiName: string): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 3,
    fieldCount: 4,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 3,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

/** Contacts first, an account naming one of them, and the relations between them. */
const CYCLE: ForgeGraph = {
  nodes: ['Contact', 'Account', 'AccountContactRelation'].map(node),
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
    {
      sourceObject: 'Contact',
      targetObject: 'Account',
      relationshipName: 'Primary_Accounts__r',
      type: 'lookup',
    },
    {
      sourceObject: 'Account',
      targetObject: 'AccountContactRelation',
      relationshipName: 'AccountContactRelations',
      type: 'lookup',
      required: true,
    },
    {
      sourceObject: 'Contact',
      targetObject: 'AccountContactRelation',
      relationshipName: 'AccountContactRelations',
      type: 'lookup',
      required: true,
    },
  ],
  totalRecords: 8,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const BASE = {
  depth: 'direct',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
} as const;
/** A query that chooses no roots: the clone copies its tables whole. */
const WHOLE_TABLES: ForgeConfig = {
  ...BASE,
  inputMode: 'soql',
  soqlQuery: 'SELECT Id FROM Contact',
};
const FROM_A_RECORD: ForgeConfig = { ...BASE, inputMode: 'record', recordId: '003000000000001AAA' };

describe('forge:plan, the order of a cycle', () => {
  let deps: HandlerDeps;
  let handler: ForgeHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {} as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
      configStore: { get: vi.fn(), set: vi.fn() } as unknown as HandlerDeps['configStore'],
      secretVault: {} as unknown as HandlerDeps['secretVault'],
      authProvider: {} as unknown as HandlerDeps['authProvider'],
      sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
      nextId: () => 'ext-1',
    };
    handler = new ForgeHandler(deps);
    const orchestrator = {
      readPersonalFields: vi.fn(async (graph: ForgeGraph) => graph),
    } as unknown as ForgeOrchestrator;
    handler.setForgeOrchestrator(orchestrator, { planGenerator: new ForgePlanGenerator() });
  });

  async function cyclesOf(config: ForgeConfig, files?: boolean) {
    await handler.handle(
      inboundRequest({
        id: 'wv-plan',
        type: 'forge:plan:request',
        timestamp: Date.now(),
        payload: { graph: CYCLE, config, ...(files !== undefined ? { files } : {}) },
      } as BaseMessage),
    );
    const answer = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'forge:plan:response')
      .at(-1);
    const plan = answer?.payload['plan'] as {
      cycleResolutions: Array<{ objects: string[]; description: string }>;
    };
    return plan.cycleResolutions;
  }

  it('names the lookup a clone of whole tables fills in: the account’s, the accounts written first', async () => {
    expect(await cyclesOf(WHOLE_TABLES)).toEqual([
      expect.objectContaining({
        objects: ['Account', 'Contact'],
        description:
          "Written in this order, with Account's lookup to Contact left empty at insert and " +
          'filled in by the second pass.',
      }),
    ]);
  });

  it('keeps the order of the graph for a clone of whole tables that copies files, which reads every row first', async () => {
    // Said of it as of one read page by page, its plan wrote the accounts
    // first and its run the contacts.
    expect(await cyclesOf(WHOLE_TABLES, true)).toEqual([
      expect.objectContaining({ objects: ['Contact', 'Account'] }),
    ]);
    expect(await cyclesOf(WHOLE_TABLES, false)).toEqual([
      expect.objectContaining({ objects: ['Account', 'Contact'] }),
    ]);
  });

  it('keeps the order of the graph for a clone from a record, which reads every object first', async () => {
    expect(await cyclesOf(FROM_A_RECORD)).toEqual([
      expect.objectContaining({ objects: ['Contact', 'Account'] }),
    ]);
  });
});
