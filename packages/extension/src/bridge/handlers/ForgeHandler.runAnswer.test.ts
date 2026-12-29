import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, ForgeConfig, ForgeExecutionResult, ForgeGraph } from '@sandforge/shared';
import { ForgeHandler } from './ForgeHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What the page is answered at the end of a run that anonymized. The answer
 * is kept in a file the page's own test draws its results from
 * (packages/webview/src/pages/Forge/ForgePage.runAnswer.test.tsx): the page's
 * tests gave a config by hand that the extension never sent, and the
 * verification of the values, offered there, was offered to nobody.
 */

/** The answer, as the page's test reads it. */
const KEPT_ANSWER = join(__dirname, 'testing', 'anonymizedRunAnswer.json');

const GRAPH: ForgeGraph = {
  nodes: [
    {
      objectApiName: 'Contact',
      recordCount: 1,
      fieldCount: 60,
      status: 'done',
      progress: 100,
      included: true,
      piiFields: ['Email', 'LastName'],
      anonymizeFields: ['Email', 'LastName'],
      errors: [],
      level: 0,
      successCount: 1,
      failureCount: 0,
      createableFieldCount: 40,
      estimatedSizeMB: 0,
      estimatedApiCalls: 1,
      batchStrategy: 'auto',
    },
  ],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: '003000000000001SRC',
  depth: 'direct',
  sourceOrgId: 'org-source',
  targetOrgId: 'org-target',
  anonymizePII: true,
  anonymizationMode: 'everything',
  skipEmpty: false,
  batchSize: 'auto',
};

/** What the run came to: a contact created, three of its fields anonymized. */
const CAME_TO: ForgeExecutionResult = {
  forgeId: 'forge-anonymized',
  status: 'success',
  graph: GRAPH,
  duration: 9_000,
  timestamp: '2026-12-01T08:00:00.000Z',
  idRemapCount: 1,
  idRemapTable: { '003000000000001SRC': '003000000000001TGT' },
  idRemapCreated: [{ objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] }],
  createdCount: 1,
  linkedExistingCount: 0,
  readByObject: [{ objectApiName: 'Contact', read: 1 }],
  failedReads: [],
  anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['Email', 'LastName', 'Description'] }],
};

describe('the answer of a run that anonymized', () => {
  let stored: Map<string, unknown>;
  let deps: HandlerDeps;
  let handler: ForgeHandler;

  beforeEach(() => {
    stored = new Map();
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: {
        get: (key: string) => stored.get(key),
        set: (key: string, value: unknown) => void stored.set(key, value),
      },
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: {
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new ForgeHandler(deps);
  });

  /** The result the page is answered for `config`, the run coming to `cameTo`. */
  async function answered(
    cameTo: ForgeExecutionResult,
    config: ForgeConfig = CONFIG,
  ): Promise<ForgeExecutionResult | undefined> {
    handler.setForgeOrchestrator({
      discover: vi.fn(),
      execute: vi.fn().mockResolvedValue(cameTo),
      on: vi.fn(() => vi.fn()),
      abort: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    } as unknown as ForgeOrchestrator);
    await handler.handle(
      inboundRequest({
        id: 'run-1',
        type: 'forge:execute',
        timestamp: 0,
        payload: { graph: GRAPH, config },
      } as BaseMessage),
    );
    const sent = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(
        ([message]) => message as BaseMessage & { payload: { result?: ForgeExecutionResult } },
      )
      .find((message) => message.type === 'forge:execute:response');
    // As it leaves for the page: a value the message cannot carry is not in it.
    return sent && (JSON.parse(JSON.stringify(sent.payload.result)) as ForgeExecutionResult);
  }

  it('says what the run ran with, as its entry in the history does', async () => {
    const answer = await answered(CAME_TO);

    expect(answer?.config).toMatchObject({ anonymizePII: true, anonymizationMode: 'everything' });
    expect(answer?.config).not.toHaveProperty('sourceOrgId');
    expect(answer?.config).not.toHaveProperty('targetOrgId');
    expect(answer).toMatchObject({ sourceOrgId: 'org-source', targetOrgId: 'org-target' });
    const [entry] = stored.get('forge:history') as ForgeExecutionResult[];
    expect(answer?.config).toEqual(entry?.config);
  });

  it('is the one the results page is tested with', async () => {
    // A change of the answer is to be made in the file too: what the page
    // draws from it is then read again.
    expect(await answered(CAME_TO)).toEqual(JSON.parse(readFileSync(KEPT_ANSWER, 'utf8')));
  });

  it('says it of a simulation too, which the report is copied from as well', async () => {
    const answer = await answered(
      { ...CAME_TO, dryRun: true, idRemapCreated: undefined, createdCount: 0 },
      { ...CONFIG, dryRun: true },
    );

    expect(answer).toMatchObject({ dryRun: true, config: { anonymizePII: true, dryRun: true } });
    expect(stored.get('forge:history')).toBeUndefined();
  });
});
