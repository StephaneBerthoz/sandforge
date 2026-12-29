import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage, ForgeRemovalSteps, ForgeTargetAutomation } from '@sandforge/shared';
import { firedOnRemovalStepsOf } from '@sandforge/shared';

import { SeedRemovalHandler } from './SeedRemovalHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  TRIGGERS_SOQL,
  TargetAutomationReader,
} from '../../modules/forge/TargetAutomationReader.js';
import {
  nodeSeedRunCreations,
  type SeedRunCreations,
} from '../../modules/seed/SeedRunCreations.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET_ORG = 'org-dev';

/** An active Apex trigger of the target, as the Tooling API lists it. */
function triggerRow(objectApiName: string, name: string, flags: string[]): Record<string, unknown> {
  const row: Record<string, unknown> = {
    Name: name,
    NamespacePrefix: null,
    TableEnumOrId: objectApiName,
    EntityDefinition: { QualifiedApiName: objectApiName },
  };
  for (const flag of [
    'UsageBeforeInsert',
    'UsageAfterInsert',
    'UsageBeforeUpdate',
    'UsageAfterUpdate',
    'UsageBeforeDelete',
    'UsageAfterDelete',
    'UsageAfterUndelete',
  ]) {
    row[flag] = flags.includes(flag);
  }
  return row;
}

/** The target's automation, read as Forge reads it: the triggers given, no flow, process or rule. */
function readerOf(triggers: Array<Record<string, unknown>>): {
  reader: TargetAutomationReader;
  objects: string[][];
} {
  const objects: string[][] = [];
  const reader = new TargetAutomationReader({
    query: async () => ({ records: [], requests: 1 }),
    toolingQuery: async (_orgId, soql) => ({
      records: soql === TRIGGERS_SOQL ? triggers : [],
      requests: 1,
    }),
  });
  const read = reader.read.bind(reader);
  reader.read = async (orgId, names, options) => {
    objects.push([...names]);
    return read(orgId, names, options);
  };
  return { reader, objects };
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

/** What `seed:remove:automation:response` carries. */
interface AutomationAnswer {
  runId: string;
  automation: ForgeTargetAutomation;
  steps: ForgeRemovalSteps;
}

describe('what the target runs as the removal of a Seed run takes it back, read for its confirmation', () => {
  let storage: string;
  let deps: HandlerDeps;
  let creations: SeedRunCreations;
  let handler: SeedRemovalHandler;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const answer = (): AutomationAnswer | undefined =>
    posted<BaseMessage & { payload: AutomationAnswer }>('seed:remove:automation:response')[0]
      ?.payload;
  const errors = () =>
    posted<BaseMessage & { payload: { code: string; message: string } }>(
      'seed:remove:automation:error',
    );
  /** What fires, as the page lists it: the step, the object, the name and when. */
  const fired = (): string[] =>
    firedOnRemovalStepsOf(answer()!.automation, answer()!.steps).map(
      (f) => `${f.step} ${f.objectApiName} ${f.name} ${f.when}`,
    );

  /** A seed of an account, an activated order under it and a contact, kept as the panel keeps it. */
  async function seeded(runUserId?: string): Promise<void> {
    await creations.record({
      runId: 'run-seed',
      targetOrgId: TARGET_ORG,
      startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
      finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      status: 'success',
      objectResults: [
        { objectApiName: 'Account', createdIds: [id('001', 1)] },
        { objectApiName: 'Order', createdIds: [id('801', 1)] },
        { objectApiName: 'Contact', createdIds: [id('003', 1)] },
      ],
      ...(runUserId ? { runUserId } : {}),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // The target, reached, whose duplicate rules reported none of the run's records.
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: async () => ({ totalSize: 0, done: true, records: [] }),
    } as never);
    storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-automation-'));
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox', alias: 'DEV' }),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    creations = nodeSeedRunCreations(storage);
    handler = new SeedRemovalHandler(deps, undefined, () => false);
    handler.setRunCreations(creations);
  });

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('names what fires as the removal sets an activated order back to Draft and as it deletes the run’s records, before the org’s name is typed', async () => {
    // The confirmation read nothing of it: a trigger on the orders the
    // removal deleted ran unannounced, and the mute was offered blind.
    await seeded();
    const { reader, objects } = readerOf([
      triggerRow('Order', 'OrderGuard', ['UsageBeforeDelete', 'UsageBeforeUpdate']),
      triggerRow('Lead', 'LeadAudit', ['UsageBeforeDelete']),
    ]);
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('seed:remove:automation', { runId: 'run-seed' }));

    expect(errors()).toEqual([]);
    expect(answer()?.runId).toBe('run-seed');
    expect(answer()?.steps).toEqual({
      setToDraft: ['Order'],
      delete: ['Contact', 'Order', 'Account'],
    });
    expect(objects).toEqual([['Order', 'Contact', 'Account']]);
    expect(fired()).toEqual([
      'setToDraft Order OrderGuard before',
      'delete Order OrderGuard before',
    ]);
  });

  it('names what fires on the duplicate record sets its deletes leave empty, of a run that kept no user, and with the run’s user', async () => {
    const SET = id('0GK', 1);
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: async (soql: string) =>
        soql.startsWith('SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem WHERE RecordId')
          ? { totalSize: 1, done: true, records: [{ DuplicateRecordSetId: SET }] }
          : { totalSize: 0, done: true, records: [] },
    } as never);
    await seeded();
    handler.setTargetAutomation(
      readerOf([triggerRow('DuplicateRecordSet', 'SetAudit', ['UsageBeforeDelete'])]).reader,
    );

    await handler.handle(buildMsg('seed:remove:automation', { runId: 'run-seed' }));

    expect(answer()?.steps.delete).toEqual(['Contact', 'Order', 'Account', 'DuplicateRecordSet']);
    expect(fired()).toEqual(['delete DuplicateRecordSet SetAudit before']);
  });

  it('reads the sets as some when the org does not say them, as the removal reads them again', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: async () => {
        throw new Error('INVALID_TYPE: sObject type DuplicateRecordItem is not supported.');
      },
    } as never);
    await seeded();
    handler.setTargetAutomation(readerOf([]).reader);

    await handler.handle(buildMsg('seed:remove:automation', { runId: 'run-seed' }));

    expect(errors()).toEqual([]);
    expect(answer()?.steps.delete).toEqual(['Contact', 'Order', 'Account', 'DuplicateRecordSet']);
  });

  it('counts what a sweep ticked with the removal deletes among its deletes, and sets none of it back to Draft', async () => {
    await seeded();
    const { reader, objects } = readerOf([]);
    handler.setTargetAutomation(reader);

    await handler.handle(
      buildMsg('seed:remove:automation', { runId: 'run-seed', sweptObjects: ['Task', 'Order'] }),
    );

    expect(answer()?.steps).toEqual({
      setToDraft: ['Order'],
      delete: ['Contact', 'Order', 'Account', 'Task'],
    });
    expect(objects).toEqual([['Order', 'Contact', 'Account', 'Task']]);
  });

  it('refuses a run it keeps nothing of, and one whose org is gone, reading nothing', async () => {
    const { reader, objects } = readerOf([]);
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('seed:remove:automation', { runId: 'run-unknown' }));
    await seeded();
    vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined);
    await handler.handle(buildMsg('seed:remove:automation', { runId: 'run-seed' }));

    expect(errors().map((e) => e.payload.code)).toEqual(['NOT_KEPT', 'ORG_GONE']);
    expect(objects).toEqual([]);
  });

  it('says why when the read fails, to be asked again', async () => {
    await seeded();
    handler.setTargetAutomation({
      read: vi.fn(async () => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      }),
    });

    await handler.handle(buildMsg('seed:remove:automation', { runId: 'run-seed' }));

    expect(errors()[0]?.payload).toMatchObject({
      code: 'AUTOMATION_ERROR',
      retryable: true,
      message: expect.stringContaining('INVALID_SESSION_ID') as unknown,
    });
  });

  it('refuses a request that names no run, before anything is read', async () => {
    const { reader, objects } = readerOf([]);
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('seed:remove:automation', {}));

    expect(errors()[0]?.payload.code).toBe('INVALID_PAYLOAD');
    expect(objects).toEqual([]);
  });
});
