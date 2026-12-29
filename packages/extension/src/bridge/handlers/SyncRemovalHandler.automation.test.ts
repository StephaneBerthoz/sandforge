import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseMessage, ForgeRemovalSteps, ForgeTargetAutomation } from '@sandforge/shared';
import { firedOnRemovalStepsOf } from '@sandforge/shared';

import { SyncRemovalHandler } from './SyncRemovalHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  TRIGGERS_SOQL,
  TargetAutomationReader,
  type QueryAnswer,
} from '../../modules/forge/TargetAutomationReader.js';
import {
  nodeSyncRunCreations,
  type SyncRunCreations,
} from '../../modules/sync/SyncRunCreations.js';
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
const BACKUP = 'sync-before-run-all';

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

/**
 * The target's automation, read as Forge reads it: a trigger on cases that
 * runs after an undelete alone, one on contacts that runs as they are
 * updated, and one on orders as they are deleted; no flow, process or rule.
 */
function targetReader(): { reader: TargetAutomationReader; asked: string[] } {
  const asked: string[] = [];
  const answer = (records: Array<Record<string, unknown>>): QueryAnswer => ({
    records,
    requests: 1,
  });
  const reader = new TargetAutomationReader({
    query: async (_orgId, soql) => {
      asked.push(soql);
      return answer([]);
    },
    toolingQuery: async (_orgId, soql) => {
      asked.push(soql);
      return answer(
        soql === TRIGGERS_SOQL
          ? [
              triggerRow('Case', 'CaseRestore', ['UsageAfterUndelete']),
              triggerRow('Contact', 'ContactAudit', ['UsageAfterUpdate']),
              triggerRow('Order', 'OrderGuard', ['UsageBeforeDelete']),
            ]
          : [],
      );
    },
  });
  return { reader, asked };
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

/** What `sync:remove:automation:response` carries. */
interface AutomationAnswer {
  runId: string;
  automation: ForgeTargetAutomation;
  steps: ForgeRemovalSteps;
}

describe('what the target runs as the removal of a Sync run takes it back', () => {
  let storage: string;
  let deps: HandlerDeps;
  let store: ConfigStore;
  let creations: SyncRunCreations;
  let handler: SyncRemovalHandler;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const answer = (): AutomationAnswer | undefined =>
    posted<BaseMessage & { payload: AutomationAnswer }>('sync:remove:automation:response')[0]
      ?.payload;
  const errors = () =>
    posted<BaseMessage & { payload: { code: string; message: string } }>(
      'sync:remove:automation:error',
    );

  beforeEach(async () => {
    vi.clearAllMocks();
    // The target, reached, whose duplicate rules reported none of the run's
    // records: a test that reads sets says so.
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: async () => ({ totalSize: 0, done: true, records: [] }),
    } as never);
    storage = mkdtempSync(join(tmpdir(), 'sandforge-sync-automation-'));
    store = new ConfigStore(new InMemoryConfigStoreBackend());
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
    creations = nodeSyncRunCreations(storage);
    // A delta run that created an account and an order, wrote over a contact
    // the target held — its values kept first — and deleted a case the
    // source had deleted.
    const recorder = creations.recorder({
      runId: 'run-all',
      configId: 'cfg-1',
      configName: 'Everything',
      sourceOrgId: 'org-source',
      targetOrgId: TARGET_ORG,
      startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    });
    recorder.note('Account', [id('001', 1)]);
    recorder.note('Order', [id('801', 1)]);
    recorder.overwriting?.('Contact', BACKUP, [id('003', 1)]);
    recorder.overwrote?.('Contact', []);
    recorder.deleted?.('Case', [id('500', 1)]);
    await recorder.end({ status: 'success' });
    store.set(
      `backup:${BACKUP}`,
      { operationId: BACKUP, timestamp: new Date(Date.now() - 12 * 60_000).toISOString() },
      'backups',
    );
    handler = new SyncRemovalHandler(deps, { list: () => [] }, () => false);
    handler.setRunCreations(creations);
  });

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('names the trigger that runs after the undelete of what the run deleted, beside what its updates and deletes fire', async () => {
    handler.setTargetAutomation(targetReader().reader);

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(errors()).toEqual([]);
    const response = answer();
    expect(response?.runId).toBe('run-all');
    expect(response?.steps).toEqual({
      bringBack: ['Case'],
      giveBack: ['Contact'],
      setToDraft: ['Order'],
      delete: ['Order', 'Account'],
    });
    const fired = firedOnRemovalStepsOf(response!.automation, response!.steps);
    expect(fired.map((f) => `${f.step} ${f.objectApiName} ${f.name} ${f.when}`)).toEqual([
      'bringBack Case CaseRestore after',
      'giveBack Contact ContactAudit after',
      'delete Order OrderGuard before',
    ]);
  });

  it('names what fires on the quote lines the platform copied from the line items the run wrote, none of the quote’s lines in its file', async () => {
    const recorder = creations.recorder({
      runId: 'run-deal',
      configId: 'cfg-2',
      configName: 'Deals',
      sourceOrgId: 'org-source',
      targetOrgId: TARGET_ORG,
      startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    });
    recorder.note('Opportunity', [id('006', 1)]);
    recorder.note('Quote', [id('0Q0', 1)]);
    recorder.note('OpportunityLineItem', [id('00k', 1)]);
    await recorder.end({ status: 'success' });
    const reader = new TargetAutomationReader({
      query: async () => ({ records: [], requests: 1 }),
      toolingQuery: async (_orgId, soql) => ({
        records:
          soql === TRIGGERS_SOQL
            ? [triggerRow('QuoteLineItem', 'QuoteLineGuard', ['UsageBeforeDelete'])]
            : [],
        requests: 1,
      }),
    });
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-deal' }));

    expect(errors()).toEqual([]);
    const response = answer();
    expect(response?.steps.delete).toContain('QuoteLineItem');
    expect(response?.steps.setToDraft).toEqual([]);
    const fired = firedOnRemovalStepsOf(response!.automation, response!.steps);
    expect(fired.map((f) => `${f.step} ${f.objectApiName} ${f.name} ${f.when}`)).toEqual([
      'delete QuoteLineItem QuoteLineGuard before',
    ]);
  });

  it('names what fires on the duplicate record sets the removal takes with the records of a run that kept the user it wrote as', async () => {
    // The removal of such a run deletes the sets the target's duplicate
    // rules made of its records; read on its objects alone, a trigger on the
    // sets fired unannounced, and the mute asked of the removal left it on.
    const recorder = creations.recorder({
      runId: 'run-user',
      configId: 'cfg-3',
      configName: 'Leads',
      sourceOrgId: 'org-source',
      targetOrgId: TARGET_ORG,
      startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    });
    recorder.runUser?.(id('005', 1));
    recorder.note('Lead', [id('00Q', 1)]);
    await recorder.end({ status: 'success' });
    const reader = new TargetAutomationReader({
      query: async () => ({ records: [], requests: 1 }),
      toolingQuery: async (_orgId, soql) => ({
        records:
          soql === TRIGGERS_SOQL
            ? [triggerRow('DuplicateRecordSet', 'SetAudit', ['UsageBeforeDelete'])]
            : [],
        requests: 1,
      }),
    });
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-user' }));
    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(errors()).toEqual([]);
    const [kept, unkept] = posted<BaseMessage & { payload: AutomationAnswer }>(
      'sync:remove:automation:response',
    ).map((m) => m.payload);
    expect(kept?.steps.delete).toEqual(['Lead', 'DuplicateRecordSet']);
    const fired = firedOnRemovalStepsOf(kept!.automation, kept!.steps);
    expect(fired.map((f) => `${f.step} ${f.objectApiName} ${f.name} ${f.when}`)).toEqual([
      'delete DuplicateRecordSet SetAudit before',
    ]);
    // A run kept before its file named its user: its removal takes no set.
    expect(unkept?.steps.delete).not.toContain('DuplicateRecordSet');
  });

  it('names what fires on the duplicate record sets its deletes leave empty, of a run whose file names no user, read by the items that name its records', async () => {
    // The pass after the deletes takes the sets they left empty, whoever the
    // run wrote as: read on the run's objects alone, a trigger on the sets
    // ran unannounced.
    const SET = id('0GK', 1);
    const asked: string[] = [];
    vi.mocked(getJsforceConnection).mockResolvedValueOnce({
      query: async (soql: string) => {
        asked.push(soql);
        return soql.startsWith('SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem')
          ? { totalSize: 1, done: true, records: [{ DuplicateRecordSetId: SET }] }
          : { totalSize: 0, done: true, records: [] };
      },
    } as never);
    const reader = new TargetAutomationReader({
      query: async () => ({ records: [], requests: 1 }),
      toolingQuery: async (_orgId, soql) => ({
        records:
          soql === TRIGGERS_SOQL
            ? [triggerRow('DuplicateRecordSet', 'SetAudit', ['UsageBeforeDelete'])]
            : [],
        requests: 1,
      }),
    });
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(errors()).toEqual([]);
    expect(asked).toEqual([
      `SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem WHERE RecordId IN ('${id('001', 1)}')`,
      `SELECT Id, DuplicateRecordSetId FROM DuplicateRecordItem WHERE RecordId IN ('${id('801', 1)}')`,
    ]);
    const steps = answer()!.steps;
    expect(steps.delete).toEqual(['Order', 'Account', 'DuplicateRecordSet']);
    expect(
      firedOnRemovalStepsOf(answer()!.automation, steps).map(
        (f) => `${f.step} ${f.objectApiName} ${f.name} ${f.when}`,
      ),
    ).toEqual(['delete DuplicateRecordSet SetAudit before']);
  });

  it('names no set of a run whose file names no user when no item names its records', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValueOnce({
      query: async () => ({ totalSize: 0, done: true, records: [] }),
    } as never);
    handler.setTargetAutomation({
      read: vi.fn(async () => ({ objectsRead: [], objects: [], unread: [] }) as never),
    });

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(errors()).toEqual([]);
    expect(answer()?.steps.delete).toEqual(['Order', 'Account']);
  });

  it.each([
    [
      'the org cannot be reached for them',
      () => Promise.reject(new Error('The org is not connected.')),
    ],
    [
      'the org refuses the read of their items',
      () =>
        Promise.resolve({
          query: async () => {
            throw new Error('INVALID_TYPE: sObject type DuplicateRecordItem is not supported.');
          },
        }),
    ],
  ])(
    'names what fires on the duplicate record sets of a run whose file names no user when %s, as its removal reads them again and may delete them',
    async (_case, connection) => {
      // Unread, the sets were taken for none: the removal read them again
      // before its deletes and took those left empty, and what fires on them
      // was never listed before the org's name was typed.
      vi.mocked(getJsforceConnection).mockImplementationOnce(connection as never);
      const reader = new TargetAutomationReader({
        query: async () => ({ records: [], requests: 1 }),
        toolingQuery: async (_orgId, soql) => ({
          records:
            soql === TRIGGERS_SOQL
              ? [triggerRow('DuplicateRecordSet', 'SetAudit', ['UsageBeforeDelete'])]
              : [],
          requests: 1,
        }),
      });
      handler.setTargetAutomation(reader);

      await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

      expect(errors()).toEqual([]);
      const steps = answer()!.steps;
      expect(steps.delete).toEqual(['Order', 'Account', 'DuplicateRecordSet']);
      expect(
        firedOnRemovalStepsOf(answer()!.automation, steps).map(
          (f) => `${f.step} ${f.objectApiName} ${f.name} ${f.when}`,
        ),
      ).toEqual(['delete DuplicateRecordSet SetAudit before']);
    },
  );

  it('reads the objects of every step once, asking for the triggers of an undelete', async () => {
    const read = vi.fn(
      async (
        _orgId: string,
        _objects: readonly string[],
        _options?: { undeletes?: boolean },
      ): Promise<ForgeTargetAutomation> => ({
        objectsRead: [],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 0,
      }),
    );
    handler.setTargetAutomation({ read });

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(TARGET_ORG, ['Case', 'Contact', 'Order', 'Account'], {
      undeletes: true,
    });
  });

  it('counts what a sweep ticked with the removal deletes among its deletes, and sets none of it back to Draft', async () => {
    const read = vi.fn(
      async (
        _orgId: string,
        _objects: readonly string[],
        _options?: { undeletes?: boolean },
      ): Promise<ForgeTargetAutomation> => ({
        objectsRead: [],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 0,
      }),
    );
    handler.setTargetAutomation({ read });

    await handler.handle(
      buildMsg('sync:remove:automation', { runId: 'run-all', sweptObjects: ['Asset', 'Account'] }),
    );

    expect(read).toHaveBeenCalledWith(
      TARGET_ORG,
      ['Case', 'Contact', 'Order', 'Account', 'Asset'],
      {
        undeletes: true,
      },
    );
    expect(answer()?.steps).toMatchObject({
      setToDraft: ['Order'],
      delete: ['Order', 'Account', 'Asset'],
    });
  });

  it('refuses what is no API name among what a sweep deletes, and reads nothing', async () => {
    const { reader } = targetReader();
    const read = vi.spyOn(reader, 'read');
    handler.setTargetAutomation(reader);

    await handler.handle(
      buildMsg('sync:remove:automation', {
        runId: 'run-all',
        sweptObjects: ["Asset' OR Id != null"],
      }),
    );

    expect(read).not.toHaveBeenCalled();
    expect(errors().map((e) => e.payload.code)).toEqual(['INVALID_PAYLOAD']);
  });

  it('reads what fires on deleting every record the run created when the removal takes them all again', async () => {
    // Its removal found what it created gone: none of it is left to delete.
    await creations.updateRemoval('run-all', (state) => ({
      ...state,
      undo: {
        removedAt: new Date().toISOString(),
        deleted: 0,
        alreadyGone: 2,
        kept: 0,
        refused: 0,
      },
      removalLeft: [],
    }));
    handler.setTargetAutomation(targetReader().reader);

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));
    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all', again: true }));

    const [left, again] = posted<BaseMessage & { payload: AutomationAnswer }>(
      'sync:remove:automation:response',
    ).map((m) => m.payload);
    expect(left?.steps.delete).toEqual([]);
    expect(firedOnRemovalStepsOf(left!.automation, left!.steps).map((f) => f.name)).not.toContain(
      'OrderGuard',
    );
    expect(again?.steps).toMatchObject({ setToDraft: ['Order'], delete: ['Order', 'Account'] });
    expect(firedOnRemovalStepsOf(again!.automation, again!.steps).map((f) => f.name)).toContain(
      'OrderGuard',
    );
  });

  it('gives nothing back of what the run wrote over once its backup is gone', async () => {
    store.delete(`backup:${BACKUP}`);
    handler.setTargetAutomation(targetReader().reader);

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(answer()?.steps.giveBack).toEqual([]);
    const fired = firedOnRemovalStepsOf(answer()!.automation, answer()!.steps);
    expect(fired.map((f) => f.name)).toEqual(['CaseRestore', 'OrderGuard']);
  });

  it('refuses a run it keeps nothing of, and one whose org is gone, reading nothing', async () => {
    const { reader, asked } = targetReader();
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-unknown' }));
    vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined);
    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(errors().map((e) => e.payload.code)).toEqual(['NOT_KEPT', 'ORG_GONE']);
    expect(asked).toEqual([]);
    expect(answer()).toBeUndefined();
  });

  it('says why when the read fails, to be asked again', async () => {
    handler.setTargetAutomation({
      read: async () => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      },
    });

    await handler.handle(buildMsg('sync:remove:automation', { runId: 'run-all' }));

    expect(errors()).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          code: 'AUTOMATION_ERROR',
          retryable: true,
          message: expect.stringContaining('Session expired'),
        }),
      }),
    ]);
  });

  it('refuses a request that names no run, before anything is read', async () => {
    const { reader, asked } = targetReader();
    handler.setTargetAutomation(reader);

    await handler.handle(buildMsg('sync:remove:automation', {}));

    expect(errors()).toHaveLength(1);
    expect(asked).toEqual([]);
  });
});
