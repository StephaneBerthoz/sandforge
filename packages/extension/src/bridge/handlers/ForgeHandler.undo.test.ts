import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BaseMessage,
  ForgeExecutionResult,
  ForgeGraph,
  ForgeRemovalPlan,
  ForgeUndoResult,
} from '@sandforge/shared';
import { forgeRemovalPlanOf, forgeRunRecordsLeft } from '@sandforge/shared';

import { ForgeHandler, type ForgeJournalLocks } from './ForgeHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { muteOrgOf } from '../../modules/forge/AutomationMuteLease.js';
import { ForgeAbortedError } from '../../modules/forge/ForgeExecutor.js';
import { ForgeRemovalPlanStore } from '../../modules/forge/ForgeRemovalPlanStore.js';
import { ForgeRunJournal } from '../../modules/forge/ForgeRunJournal.js';
import type { ForgeOrchestrator } from '../../modules/forge/ForgeOrchestrator.js';
import { keepPartialSummary } from '../../modules/forge/interruptedRun.js';
import { memoryJournalKey } from '../../modules/forge/journalKey.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { windowJournalLocks, type WindowJournalLocks } from '../../test/windowJournalLocks.js';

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

const mockGetConn = vi.mocked(getJsforceConnection);

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const src = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;

const RUN_ENDED = '2026-09-20T10:05:00.000Z';
const DURING_RUN = '2026-09-20T10:02:00.000+0000';
const AFTER_RUN = '2026-09-20T11:00:00.000+0000';
const TARGET_ORG = 'tgt-org';
/** The user the session to the target writes as. */
const USER = id('005', 1);

const GRAPH: ForgeGraph = {
  nodes: [],
  edges: [],
  totalRecords: 3,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 1,
};

/** A run that created an account and two contacts under it, and linked one account. */
function runEntry(overrides: Partial<ForgeExecutionResult> = {}): ForgeExecutionResult {
  return {
    forgeId: 'forge-1',
    status: 'success',
    graph: GRAPH,
    duration: 300_000,
    timestamp: RUN_ENDED,
    idRemapCount: 4,
    idRemapTable: {
      [src('001', 1)]: id('001', 1),
      [src('001', 2)]: id('001', 9),
      [src('003', 1)]: id('003', 1),
      [src('003', 2)]: id('003', 2),
    },
    idRemapExisting: [src('001', 2)],
    idRemapCreated: [
      { objectApiName: 'Account', sourceIds: [src('001', 1)] },
      { objectApiName: 'Contact', sourceIds: [src('003', 1), src('003', 2)] },
    ],
    targetOrgId: TARGET_ORG,
    config: {
      inputMode: 'record',
      recordId: src('001', 1).slice(0, 15),
      depth: 'direct',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    },
    ...overrides,
  };
}

type Row = Record<string, unknown> & { Id: string };

/**
 * The target org, as jsforce shows it to the removal: rows per object, the
 * account's cascading children, a delete that takes what cascades along, and
 * a clock of its own, which may run apart from this machine's. An update is
 * stamped by that clock, as written by the session's user.
 */
function targetOrg() {
  const accountChildren = [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }];
  const children = new Map([['Account', accountChildren]]);
  const clock = { aheadMs: 0 };
  const orgNow = (): string => new Date(Date.now() + clock.aheadMs).toISOString();
  const rows = new Map<string, Row[]>([
    ['Account', [{ Id: id('001', 1), LastModifiedDate: DURING_RUN, CreatedDate: DURING_RUN }]],
    [
      'Contact',
      [
        {
          Id: id('003', 1),
          AccountId: id('001', 1),
          LastModifiedDate: DURING_RUN,
          CreatedDate: DURING_RUN,
        },
        {
          Id: id('003', 2),
          AccountId: id('001', 1),
          LastModifiedDate: DURING_RUN,
          CreatedDate: DURING_RUN,
        },
      ],
    ],
  ]);
  const deletes: Array<{ object: string; ids: string[] }> = [];
  /** The ids of the deleted records the recycle bin holds. */
  const bin = new Set<string>();
  let beforeDelete: (object: string) => void | Promise<void> = () => {};
  let refuseDelete: (object: string, row: Row) => string | undefined = () => undefined;
  const conn = {
    limitInfo: undefined,
    query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
      // The recycle bin, which only a query that reads it too answers from.
      const deleted = /^SELECT Id FROM \w+ WHERE Id IN \((.*)\) AND IsDeleted = true$/.exec(soql);
      if (deleted) {
        const records = deleted[1]
          .split(', ')
          .map((quoted) => quoted.slice(1, -1))
          .filter((recordId) => options?.scanAll === true && bin.has(recordId))
          .map((Id) => ({ Id }));
        return { totalSize: records.length, done: true, records };
      }
      // The statuses of a lifecycle object, each with its category.
      const statuses = /^SELECT ApiName, StatusCode FROM (\w+)$/.exec(soql);
      if (statuses) {
        const records = rows.get(statuses[1]) ?? [];
        return { totalSize: records.length, done: true, records };
      }
      const match =
        /^SELECT (.+) FROM (\w+) WHERE (\w+) IN \((.*)\)(?: ORDER BY Id)?(?: LIMIT \d+)?$/.exec(
          soql,
        );
      if (!match) throw new Error(`unexpected query: ${soql}`);
      const [, columns, object, field, list] = match;
      const wanted = new Set(list.split(', ').map((q) => q.slice(1, -1)));
      const records = (rows.get(object) ?? [])
        .filter((row) => wanted.has(String(row[field])))
        .map((row) => Object.fromEntries(columns.split(', ').map((c) => [c, row[c]])));
      return { totalSize: records.length, done: true, records };
    }),
    describe: vi.fn(async (object: string) => ({
      name: object,
      label: object,
      fields: [],
      childRelationships: children.get(object) ?? [],
    })),
    describeGlobal: vi.fn(async () => ({
      sobjects: [
        ...new Set([
          'Account',
          ...rows.keys(),
          ...[...children.values()].flat().map((c) => c.childSObject),
        ]),
      ].map((name) => ({
        name,
        label: name,
        queryable: true,
        createable: true,
        layoutable: true,
      })),
    })),
    soap: {
      getServerTimestamp: vi.fn(async () => ({ timestamp: orgNow() })),
      getUserInfo: vi.fn(async () => ({ userId: USER })),
    },
    sobject: (object: string) => ({
      destroy: vi.fn(async (ids: string[]) => {
        await beforeDelete(object);
        deletes.push({ object, ids: [...ids] });
        return ids.map((recordId) => {
          const row = (rows.get(object) ?? []).find((r) => r.Id === recordId);
          const refused = row && refuseDelete(object, row);
          if (refused) {
            return {
              id: recordId,
              success: false,
              errors: [{ statusCode: 'FIELD_INTEGRITY_EXCEPTION', message: refused, fields: [] }],
            };
          }
          rows.set(
            object,
            (rows.get(object) ?? []).filter((r) => r.Id !== recordId),
          );
          bin.add(recordId);
          return { id: recordId, success: true, errors: [] };
        });
      }),
      update: vi.fn(async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          const row = (rows.get(object) ?? []).find((r) => r.Id === record.Id);
          if (row)
            Object.assign(row, record, { LastModifiedDate: orgNow(), LastModifiedById: USER });
          return { id: record.Id, success: row !== undefined, errors: [] };
        }),
      ),
    }),
  };
  return {
    conn,
    rows,
    deletes,
    bin,
    accountChildren,
    children,
    clock,
    orgNow,
    onDelete: (hook: (object: string) => void | Promise<void>) => {
      beforeDelete = hook;
    },
    /** Refuse the delete of a record, with the message the org gives. */
    refuseDelete: (rule: (object: string, row: Row) => string | undefined) => {
      refuseDelete = rule;
    },
  };
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('forge:undo', () => {
  let deps: HandlerDeps;
  let store: ConfigStore;
  let handler: ForgeHandler;
  let registry: BackgroundOperationRegistry;
  let tracker: LiveOperationTracker;
  let org: ReturnType<typeof targetOrg>;
  /** The journals' locks, in a folder of the test's own: a window's, as the editor holds them. */
  let locks: WindowJournalLocks;
  let windowLocks: ForgeJournalLocks;

  /** Messages posted to the webview, of one type. */
  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const errors = () =>
    posted<BaseMessage & { payload: { code: string; message: string } }>('forge:undo:error');
  const answer = (): ForgeUndoResult | undefined =>
    posted<BaseMessage & { payload: { result: ForgeUndoResult } }>('forge:undo:response')[0]
      ?.payload.result;
  const history = (): ForgeExecutionResult[] =>
    store.get<ForgeExecutionResult[]>('forge:history') ?? [];
  const trail = () => new AuditTrailStore(store).list().entries;

  beforeEach(() => {
    vi.clearAllMocks();
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    store.set('forge:history', [runEntry()], 'forge');
    registry = new BackgroundOperationRegistry();
    tracker = new LiveOperationTracker();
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
        // Its run's questions, answered yes.
        productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
        backgroundRegistry: registry,
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new ForgeHandler(deps);
    handler.setLiveOperationTracker(tracker);
    locks = windowJournalLocks();
    windowLocks = locks.opened();
    handler.setJournalLocks(windowLocks);
    org = targetOrg();
    mockGetConn.mockResolvedValue(org.conn as never);
  });
  afterEach(() => locks.dispose());

  it('removes what the run created, children first, and keeps the account it linked', async () => {
    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(mockGetConn).toHaveBeenCalledWith(TARGET_ORG, deps.orgRegistry, deps.orgManager);
    expect(org.deletes).toEqual([
      { object: 'Contact', ids: [id('003', 2), id('003', 1)] },
      { object: 'Account', ids: [id('001', 1)] },
    ]);
    expect(org.deletes.flatMap((d) => d.ids)).not.toContain(id('001', 9));
    expect(answer()).toMatchObject({
      forgeId: 'forge-1',
      status: 'success',
      includeChanged: false,
      objects: [
        { objectApiName: 'Contact', planned: 2, deleted: 2 },
        { objectApiName: 'Account', planned: 1, deleted: 1 },
      ],
    });
    expect(errors()).toEqual([]);
  });

  it('says how many records of the run a call may have written that it cannot reach', async () => {
    store.set(
      'forge:history',
      [
        {
          ...runEntry(),
          mayHaveBeenWritten: [
            { objectApiName: 'Contact', sourceIds: [id('003', 7), id('003', 8)] },
          ],
        },
      ],
      'forge',
    );

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(answer()).toMatchObject({ status: 'success', mayHaveBeenWritten: 2 });
  });

  it('says nothing of records out of reach when every call of the run was answered', async () => {
    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(answer()).not.toHaveProperty('mayHaveBeenWritten');
  });

  // The sweep of a clone of the whole org looks at 300 objects at most over
  // a window as long as the run, hours of it: asked for on its own, and its
  // removal without it says what that leaves.
  it('says the removal of a clone of the whole org asked without its sweep leaves what the automation made', async () => {
    const wholeOrg = runEntry({
      config: {
        inputMode: 'org',
        depth: 'all',
        anonymizePII: false,
        skipEmpty: true,
        batchSize: 'auto',
      },
    });
    store.set('forge:history', [wholeOrg], 'forge');

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(answer()).toMatchObject({ status: 'success', wholeOrgNotSwept: true });
    expect(answer()).not.toHaveProperty('sweep');
  });

  it('says nothing of a sweep not asked for the removal of a run from a record', async () => {
    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(answer()).not.toHaveProperty('wholeOrgNotSwept');
  });

  it('records the removal in the audit trail with what it deleted per object', async () => {
    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(trail()).toEqual([
      expect.objectContaining({
        action: 'cleanup_delete',
        module: 'forge',
        orgId: TARGET_ORG,
        outcome: 'success',
        guard: 'allowed',
        objects: [
          { objectApiName: 'Contact', created: 0, updated: 0, deleted: 2, failed: 0 },
          { objectApiName: 'Account', created: 0, updated: 0, deleted: 1, failed: 0 },
        ],
      }),
    ]);
    // Counts only: no record id reaches the trail.
    expect(JSON.stringify(store.get('audit:trail'))).not.toContain(id('003', 1));
  });

  it('marks the entry, so its removal is not offered or run twice', async () => {
    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(history()[0].undo).toEqual({
      removedAt: answer()?.finishedAt,
      deleted: 3,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    });

    vi.mocked(deps.broker.postToWebview).mockClear();
    org.deletes.length = 0;
    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(org.deletes).toEqual([]);
    expect(errors().map((e) => e.payload.code)).toEqual(['ALREADY_REMOVED']);
  });

  describe('the fields it filled of relations of contacts the target held', () => {
    const RELATIONS = [id('07k', 1), id('07k', 2)];
    const FILLED = RELATIONS.map((relation) => ({ id: relation, fields: ['Roles'] }));
    const directRelations = {
      records: 3,
      given: 2,
      filled: { records: 2, relations: FILLED },
    };
    /** The relations as the run left them, the second written to when `second` says. */
    function holding(second = DURING_RUN): void {
      org.rows.set(
        'AccountContactRelation',
        RELATIONS.map((Id, at) => ({
          Id,
          Roles: 'Decision Maker',
          LastModifiedDate: at === 1 ? second : DURING_RUN,
          LastModifiedById: USER,
        })),
      );
    }
    const roles = (): unknown[] =>
      (org.rows.get('AccountContactRelation') ?? []).map((row) => row['Roles']);
    /** A run whose records were all there, linked, and which filled two relations. */
    const onlyFilled = () =>
      runEntry({
        idRemapExisting: Object.keys(runEntry().idRemapTable ?? {}),
        idRemapCreated: [],
        directRelations,
      });

    it('empties them again, deletes none, and says so in its result, its audit entry and its mark', async () => {
      holding();
      store.set('forge:history', [runEntry({ directRelations })], 'forge');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(roles()).toEqual([null, null]);
      expect(org.deletes.map(({ object }) => object)).toEqual(['Contact', 'Account']);
      expect(answer()).toMatchObject({
        status: 'success',
        relations: { planned: 2, givenBack: 2, keptChanged: 0, refused: 0 },
      });
      expect(trail()[0]?.objects).toContainEqual({
        objectApiName: 'AccountContactRelation',
        created: 0,
        updated: 2,
        deleted: 0,
        failed: 0,
      });
      expect(history()[0].undo).toMatchObject({ deleted: 3, relationsLeft: 0 });

      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      expect(errors().map((e) => e.payload.code)).toEqual(['ALREADY_REMOVED']);
    });

    it('ends partial over one changed since, and takes it when asked again with what changed', async () => {
      holding(AFTER_RUN);
      store.set('forge:history', [runEntry({ directRelations })], 'forge');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(roles()).toEqual([null, 'Decision Maker']);
      expect(answer()).toMatchObject({
        status: 'partial',
        relations: { givenBack: 1, keptChanged: 1 },
      });
      expect(history()[0].undo).toMatchObject({ deleted: 3, relationsLeft: 1 });

      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(roles()).toEqual([null, null]);
      expect(answer()).toMatchObject({
        status: 'success',
        objects: [],
        relations: { givenBack: 1, alreadyEmpty: 1 },
      });
      expect(history()[0].undo).toMatchObject({ deleted: 3, relationsLeft: 0 });
    });

    it('is offered again for one this user does not see, which it does not take for gone', async () => {
      holding();
      org.rows.set(
        'AccountContactRelation',
        (org.rows.get('AccountContactRelation') ?? []).slice(0, 1),
      );
      store.set('forge:history', [runEntry({ directRelations })], 'forge');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'partial',
        relations: { givenBack: 1, alreadyEmpty: 0, notVisible: 1 },
      });
      expect(history()[0].undo).toMatchObject({ deleted: 3, relationsLeft: 1 });

      // Seen by the user of the next removal, it is emptied.
      holding();
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      expect(answer()).toMatchObject({ status: 'success' });
      expect(history()[0].undo).toMatchObject({ relationsLeft: 0 });
    });

    it('takes back a run that created nothing and filled some, Production Guard asked for the update', async () => {
      holding();
      store.set('forge:history', [onlyFilled()], 'forge');
      const asked = vi.spyOn(deps.infraServices?.productionGuard as ProductionGuard, 'check');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(errors()).toEqual([]);
      expect(asked.mock.calls[0]?.[0]).toMatchObject({
        operation: 'update',
        objectName: 'AccountContactRelation',
        recordCount: 2,
      });
      expect(roles()).toEqual([null, null]);
      expect(org.deletes).toEqual([]);
      expect(history()[0].undo).toMatchObject({ deleted: 0, relationsLeft: 0 });
    });

    it.each([
      ['the run', ['forge-1', 'forge-2']],
      ['its retry', ['forge-2', 'forge-1']],
    ])(
      'empties what the run and its retry each filled of one relation, %s removed first, though neither created a record',
      async (_, order) => {
        const relation = RELATIONS[0];
        const filling = (fields: string[], at: string) => ({
          directRelations: {
            records: 1,
            given: 1,
            filled: {
              records: 1,
              relations: [{ id: relation, fields, found: { at, by: USER } }],
            },
          },
        });
        org.rows.set('AccountContactRelation', [
          {
            Id: relation,
            Roles: 'Decision Maker',
            StartDate: '2026-01-05',
            LastModifiedDate: '2026-09-20T12:04:00.000+0000',
            LastModifiedById: USER,
          },
        ]);
        const run = {
          ...onlyFilled(),
          ...filling(['Roles'], '2026-09-01T08:00:00.000+0000'),
        };
        const retry = {
          ...onlyFilled(),
          ...filling(['StartDate'], DURING_RUN),
          forgeId: 'forge-2',
          retryOf: 'forge-1',
          timestamp: '2026-09-20T12:05:00.000Z',
        };
        store.set('forge:history', [retry, run], 'forge');

        for (const forgeId of order) {
          vi.mocked(deps.broker.postToWebview).mockClear();
          await handler.handle(buildMsg('forge:undo', { forgeId }));
          expect(errors()).toEqual([]);
          expect(answer()).toMatchObject({
            status: 'success',
            relations: { planned: 1, givenBack: 1, keptChanged: 0 },
          });
        }

        expect(org.rows.get('AccountContactRelation')).toEqual([
          expect.objectContaining({ Roles: null, StartDate: null }),
        ]);
      },
    );

    it('reads for its question what the target runs as they are updated, and mutes it', async () => {
      holding();
      store.set('forge:history', [runEntry({ directRelations })], 'forge');
      const read = vi.fn(async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [
          {
            objectApiName: 'AccountContactRelation',
            flows: [
              {
                apiName: 'Relation_Changed',
                label: 'Relation changed',
                timing: 'afterSave' as const,
                startsOn: 'update' as const,
                condition: 'read' as const,
                permissions: [{ name: 'Load_Data', bypass: true }],
              },
            ],
            triggers: [],
          },
        ],
        bypassGrants: [
          {
            permission: 'Load_Data',
            permissionSets: [{ name: 'Data_Load', label: 'Data load', grants: 1 }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 5,
      }));
      const dir = mkdtempSync(path.join(tmpdir(), 'forge-mute-'));
      const permissions = memoryPermissionOrg({ sets: [{ id: id('0PS', 1), name: 'Data_Load' }] });
      handler.setForgeOrchestrator({ on: vi.fn() } as unknown as ForgeOrchestrator, {
        targetAutomation: { read } as never,
        muteOrg: async () => muteOrgOf(permissions.connection),
        muteLeases: { dir, renewEveryMs: 0 },
      });

      await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));

      expect(read.mock.calls[0]?.[1]).toContain('AccountContactRelation');
      expect(
        posted<BaseMessage & { payload: unknown }>('forge:undo-automation:response')[0]?.payload,
      ).toMatchObject({
        steps: { giveBack: ['AccountContactRelation'], delete: ['Contact', 'Account'] },
      });

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', muteAutomation: true }));

      expect(read.mock.calls[1]?.[1]).toContain('AccountContactRelation');
      // The flow runs on an update alone: a mute of the deletes had nothing to do.
      expect(answer()).toMatchObject({
        status: 'success',
        relations: { givenBack: 2 },
        mutedAutomation: { state: 'muted', assigned: ['Data_Load'], released: true },
      });
      rmSync(dir, { recursive: true, force: true });
    });
  });

  describe('what a removal left in the org', () => {
    /** The first removal: the contact changed since the run is kept, and the account under it. */
    async function partlyRemoved(): Promise<ForgeUndoResult | undefined> {
      (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      const first = answer();
      vi.mocked(deps.broker.postToWebview).mockClear();
      org.deletes.length = 0;
      return first;
    }

    it('is removed by the next removal, which takes those records alone and says so', async () => {
      const first = await partlyRemoved();
      expect(first?.status).toBe('partial');
      expect(history()[0].removalLeft).toEqual([id('003', 1), id('001', 1)]);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(errors()).toEqual([]);
      expect(org.deletes).toEqual([
        { object: 'Contact', ids: [id('003', 1)] },
        { object: 'Account', ids: [id('001', 1)] },
      ]);
      expect(answer()).toMatchObject({
        status: 'success',
        leftBy: first?.finishedAt,
        objects: [
          { objectApiName: 'Contact', planned: 1, deleted: 1 },
          { objectApiName: 'Account', planned: 1, deleted: 1 },
        ],
      });
      expect(trail()[0]).toMatchObject({ outcome: 'success', leftBy: first?.finishedAt });
      expect(trail()[1]).not.toHaveProperty('leftBy');
      // The run's line counts what both removals took.
      expect(history()[0].undo).toEqual({
        removedAt: answer()?.finishedAt,
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      });
      expect(history()[0].removalLeft).toEqual([]);

      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));
      expect(errors().map((e) => e.payload.code)).toEqual(['ALREADY_REMOVED']);
    });

    it("counts in the run's line a removal cancelled between two others, and offers what it did not reach", async () => {
      const first = await partlyRemoved();
      expect(history()[0].undo).toMatchObject({ deleted: 1, kept: 2 });

      // Cancelled from Live Operations while the contact left goes: the
      // account is not reached.
      org.onDelete(() => {
        const [running] = registry.getRunning();
        if (running) registry.abort(running.operationId);
      });
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));
      const cancelled = answer();
      expect(cancelled).toMatchObject({
        status: 'cancelled',
        leftBy: first?.finishedAt,
        objects: [
          { objectApiName: 'Contact', planned: 1, deleted: 1 },
          { objectApiName: 'Account', planned: 1, deleted: 0, notReached: 1 },
        ],
      });
      expect(history()[0].undo).toEqual({
        removedAt: cancelled?.finishedAt,
        deleted: 2,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
        notReached: 1,
      });
      expect(history()[0].removalLeft).toEqual([id('001', 1)]);

      org.onDelete(() => {});
      vi.mocked(deps.broker.postToWebview).mockClear();
      org.deletes.length = 0;
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(org.deletes).toEqual([{ object: 'Account', ids: [id('001', 1)] }]);
      expect(answer()).toMatchObject({ status: 'success', leftBy: cancelled?.finishedAt });
      // Every record the run created, whichever removal took it.
      expect(history()[0].undo).toEqual({
        removedAt: answer()?.finishedAt,
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      });
    });

    it('asks Production Guard about the records left, not all the run created', async () => {
      await partlyRemoved();
      const check = vi.spyOn(ProductionGuard.prototype, 'check');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({ objectName: 'Contact, Account', recordCount: 2 }),
      );
      check.mockRestore();
    });

    it('stays offered while a removal of it keeps them again', async () => {
      const first = await partlyRemoved();

      // Without the records changed since: the contact is kept again, and
      // the account for it; nothing went, and the mark stays the first one's.
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      expect(answer()).toMatchObject({ status: 'failure', leftBy: first?.finishedAt });
      expect(history()[0].undo).toMatchObject({ removedAt: first?.finishedAt, kept: 2 });

      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));
      expect(answer()).toMatchObject({ status: 'success' });
      expect(org.rows.get('Account')).toEqual([]);
    });

    it('reads what the first removal left on the records as its own doing, not as changes since the run', async () => {
      // The org refuses a contact, once. Deleting the other restamps their
      // account, a roll-up counting them, as the session's user, and feed
      // tracking records the change on it; the account is kept for the
      // refused contact, and the removal ends partial.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        org.accountChildren.push({
          childSObject: 'FeedItem',
          field: 'ParentId',
          cascadeDelete: true,
        });
        let refusing = true;
        org.refuseDelete((object, row) =>
          refusing && object === 'Contact' && row.Id === id('003', 1)
            ? 'A validation rule refused it.'
            : undefined,
        );
        org.onDelete((object) => {
          const account = (org.rows.get('Account') ?? [])[0];
          if (object !== 'Contact' || !account || org.rows.has('FeedItem')) return;
          const now = org.orgNow();
          Object.assign(account, { LastModifiedDate: now, LastModifiedById: USER });
          org.rows.set('FeedItem', [
            {
              Id: id('0D5', 1),
              ParentId: account.Id,
              CreatedDate: now,
              LastModifiedDate: now,
              CreatedById: USER,
            },
          ]);
        });

        await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
        const first = answer();
        expect(first).toMatchObject({ status: 'partial' });
        expect(history()[0].undo).toMatchObject({ deleted: 1, kept: 1, refused: 1 });

        // A minute later, the org takes the contact, and the records changed
        // since the run are not asked for: the account's stamp and its feed
        // item were the first removal's doing.
        refusing = false;
        org.onDelete(() => {});
        vi.setSystemTime(Date.now() + 60_000);
        vi.mocked(deps.broker.postToWebview).mockClear();
        await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

        expect(answer()).toMatchObject({
          status: 'success',
          includeChanged: false,
          leftBy: first?.finishedAt,
          objects: [
            { objectApiName: 'Contact', planned: 1, deleted: 1 },
            { objectApiName: 'Account', planned: 1, deleted: 1, keptChanged: 0, keptDependents: 0 },
          ],
        });
        expect(org.rows.get('Account')).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('takes up a run marked before removals kept what they left: what went reads as gone', async () => {
      // The mark of a partial removal, and the contact it deleted gone from the org.
      store.set(
        'forge:history',
        [
          runEntry({
            undo: {
              removedAt: '2026-09-21T08:00:00.000Z',
              deleted: 1,
              alreadyGone: 0,
              kept: 2,
              refused: 0,
            },
          }),
        ],
        'forge',
      );
      org.rows.set(
        'Contact',
        (org.rows.get('Contact') ?? []).filter((row) => row.Id !== id('003', 2)),
      );
      org.bin.add(id('003', 2));
      (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(answer()).toMatchObject({
        status: 'success',
        leftBy: '2026-09-21T08:00:00.000Z',
        objects: [
          { objectApiName: 'Contact', planned: 2, deleted: 1, alreadyGone: 1 },
          { objectApiName: 'Account', planned: 1, deleted: 1 },
        ],
      });
    });
  });

  it('keeps a contact modified since the run, and the account it hangs from, unless asked', async () => {
    (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(answer()).toMatchObject({
      status: 'partial',
      objects: [
        { objectApiName: 'Contact', deleted: 1, keptChanged: 1 },
        { objectApiName: 'Account', deleted: 0, keptDependents: 1, heldBy: ['Contact'] },
      ],
    });
    expect(history()[0].undo).toMatchObject({ deleted: 1, kept: 2 });
  });

  describe('changed by someone else while the run was still writing', () => {
    const OTHER = id('005', 2);
    const SOON = '2026-09-20T10:02:04.000+0000';
    const LATER = '2026-09-20T10:03:00.000+0000';

    /** The run's records as its user wrote them, each of `changed` last modified by the other since. */
    function changedByOther(changed: Array<[object: string, place: number]>, when: string): void {
      for (const rows of org.rows.values()) {
        for (const row of rows) Object.assign(row, { CreatedById: USER, LastModifiedById: USER });
      }
      for (const [object, place] of changed) {
        Object.assign((org.rows.get(object) ?? [])[place], {
          LastModifiedById: OTHER,
          LastModifiedDate: when,
        });
      }
      org.rows.set('User', [{ Id: OTHER, UserType: 'Standard', Name: 'Data Integration' }]);
      store.set('forge:history', [runEntry({ runUserId: USER })], 'forge');
    }

    it('keeps that contact, and the account it hangs from, and says since when', async () => {
      changedByOther([['Contact', 0]], LATER);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'partial',
        objects: [
          { objectApiName: 'Contact', deleted: 1, keptChanged: 1, keptChangedDuring: 1 },
          { objectApiName: 'Account', deleted: 0, keptDependents: 1, heldBy: ['Contact'] },
        ],
      });
    });

    it('takes every record the automation of the target dated anew seconds after each was created, and says so', async () => {
      changedByOther(
        [
          ['Account', 0],
          ['Contact', 0],
          ['Contact', 1],
        ],
        SOON,
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'success',
        objects: [
          {
            objectApiName: 'Contact',
            deleted: 2,
            redatedByAutomation: { count: 2, users: [OTHER] },
          },
          {
            objectApiName: 'Account',
            deleted: 1,
            redatedByAutomation: { count: 1, users: [OTHER] },
          },
        ],
        userNames: { [OTHER]: 'Data Integration' },
      });
      // The name is said, and kept nowhere.
      expect(JSON.stringify(history())).not.toContain('Data Integration');
    });
  });

  it('says which records of the run went from under the account it kept as changed', async () => {
    (org.rows.get('Account') ?? [])[0].LastModifiedDate = AFTER_RUN;

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    const taken = { count: 2, objects: ['Contact'] };
    expect(answer()).toMatchObject({
      status: 'partial',
      objects: [
        { objectApiName: 'Contact', deleted: 2 },
        { objectApiName: 'Account', deleted: 0, keptChanged: 1, takenUnderKept: taken },
      ],
    });
  });

  it('lists a removal that kept records as partial in Live Operations', async () => {
    (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(tracker.getAll()).toEqual([
      expect.objectContaining({ module: 'forge', status: 'partial' }),
    ]);
  });

  it('removes a contact modified since the run when the request includes it', async () => {
    (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

    expect(answer()).toMatchObject({ status: 'success', includeChanged: true });
    expect(org.rows.get('Contact')).toEqual([]);
  });

  it('leaves the entry unmarked when nothing could be removed', async () => {
    for (const row of [...(org.rows.get('Contact') ?? []), ...(org.rows.get('Account') ?? [])]) {
      row.LastModifiedDate = AFTER_RUN;
    }

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(answer()?.status).toBe('failure');
    expect(history()[0].undo).toBeUndefined();
    expect(trail()[0]).toMatchObject({ outcome: 'failure', objects: [] });
  });

  it('runs on the registry and in Live Operations, where Cancel stops it', async () => {
    const events: string[] = [];
    registry.onEvent((_, type) => events.push(type));
    // Cancel from Live Operations while the contacts are being deleted.
    org.onDelete(() => {
      const [running] = registry.getRunning();
      if (running) registry.abort(running.operationId);
    });

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    // Stopped once, and nothing reported after the stop.
    expect(events.filter((e) => e !== 'progress')).toEqual(['started', 'aborted']);
    expect(events.at(-1)).toBe('aborted');
    expect(org.deletes.map((d) => d.object)).toEqual(['Contact']);
    // The account it never reached is named with the contacts it deleted.
    expect(answer()).toMatchObject({
      status: 'cancelled',
      objects: [
        { objectApiName: 'Contact', deleted: 2 },
        { objectApiName: 'Account', deleted: 0, notReached: 1 },
      ],
    });
    expect(tracker.getAll()).toEqual([
      expect.objectContaining({ module: 'forge', status: 'cancelled', totalRecords: 3 }),
    ]);
    // Stopped part way: recorded as the user's stop with what it deleted —
    // recorded as partial, the trail read it as a removal the org had
    // refused part of — marked with it and with what it did not reach, and
    // offered again for that.
    expect(trail()[0]).toMatchObject({
      action: 'cleanup_delete',
      module: 'forge',
      outcome: 'cancelled',
      objects: [
        { objectApiName: 'Contact', created: 0, updated: 0, deleted: 2, failed: 0 },
        { objectApiName: 'Account', created: 0, updated: 0, deleted: 0, failed: 0, notSent: 1 },
      ],
    });
    expect(history()[0].undo).toEqual({
      removedAt: answer()?.finishedAt,
      deleted: 2,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
      notReached: 1,
    });
    expect(forgeRunRecordsLeft(history()[0])).toEqual([
      { objectApiName: 'Account', ids: [id('001', 1)] },
    ]);
  });

  it('keeps on the entry what a cancelled removal left on the account and when it ran, and the next removal takes the account', async () => {
    // Deleting the contacts restamps their account, a roll-up counting them,
    // as modified by the session's user, and feed tracking records the change
    // on the account; Live Operations cancels meanwhile. The next removal
    // comes a minute later.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      org.accountChildren.push({
        childSObject: 'FeedItem',
        field: 'ParentId',
        cascadeDelete: true,
      });
      org.onDelete((object) => {
        const account = (org.rows.get('Account') ?? [])[0];
        if (object !== 'Contact' || !account) return;
        const now = org.orgNow();
        Object.assign(account, { LastModifiedDate: now, LastModifiedById: USER });
        org.rows.set('FeedItem', [
          {
            Id: id('0D5', 1),
            ParentId: account.Id,
            CreatedDate: now,
            LastModifiedDate: now,
            CreatedById: USER,
          },
        ]);
        const [running] = registry.getRunning();
        if (running) registry.abort(running.operationId);
      });

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      const cancelled = answer();
      expect(cancelled).toMatchObject({
        status: 'cancelled',
        objects: [
          { objectApiName: 'Contact', deleted: 2 },
          { objectApiName: 'Account', notReached: 1 },
        ],
      });
      expect(history()[0].undo).toMatchObject({ deleted: 2, notReached: 1 });
      expect(history()[0].removalStamps).toEqual({
        [id('001', 1)]: org.rows.get('Account')?.[0].LastModifiedDate,
      });
      expect(history()[0].removalSpans).toEqual([
        { first: expect.any(String), last: expect.any(String), userId: USER.slice(0, 15) },
      ]);
      // What it did not reach, for the next removal to take.
      expect(history()[0].removalLeft).toEqual([id('001', 1)]);

      org.onDelete(() => {});
      vi.setSystemTime(Date.now() + 60_000);
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'success',
        leftBy: cancelled?.finishedAt,
        objects: [{ objectApiName: 'Account', deleted: 1, keptChanged: 0, keptDependents: 0 }],
      });
      expect(org.rows.get('Account')).toEqual([]);
      // The run's line counts what the cancelled removal took too.
      expect(history()[0].undo).toEqual({
        removedAt: answer()?.finishedAt,
        deleted: 3,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists a finished removal as completed in the registry and in Live Operations', async () => {
    const events: string[] = [];
    registry.onEvent((_, type) => events.push(type));

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(events.filter((e) => e !== 'progress')).toEqual(['started', 'completed']);
    expect(tracker.getAll()).toEqual([
      expect.objectContaining({ module: 'forge', status: 'completed', processedRecords: 3 }),
    ]);
  });

  describe('refusals, before anything is read', () => {
    it.each([
      [
        'a run no longer in the history',
        { forgeId: 'forge-gone' },
        undefined,
        'RUN_NOT_IN_HISTORY',
      ],
      [
        'a run recorded before runs kept what they created',
        { forgeId: 'forge-1' },
        runEntry({ idRemapCreated: undefined }),
        'NOT_RECORDED',
      ],
      [
        'a run recorded before its target org was kept',
        { forgeId: 'forge-1' },
        runEntry({ targetOrgId: undefined }),
        'NOT_RECORDED',
      ],
      [
        'a run that created nothing',
        { forgeId: 'forge-1' },
        runEntry({ idRemapCreated: [] }),
        'NOTHING_TO_REMOVE',
      ],
      [
        'a run whose records were removed already',
        { forgeId: 'forge-1' },
        runEntry({
          undo: {
            removedAt: '2026-09-21T08:00:00.000Z',
            deleted: 3,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        }),
        'ALREADY_REMOVED',
      ],
      ['a request that names no run', { includeChanged: true }, undefined, 'INVALID_PAYLOAD'],
    ])('refuses %s', async (_, payload, entry, code) => {
      if (entry) store.set('forge:history', [entry], 'forge');

      await handler.handle(buildMsg('forge:undo', payload));

      expect(errors().map((e) => e.payload.code)).toEqual([code]);
      expect(errors()[0].correlationId).toBe('req-forge:undo');
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(trail()).toEqual([]);
    });

    /*
     * Its records were refused a removal from the history, and nothing said
     * what still takes them back.
     */
    it('names, of a run recorded before runs kept what they created, what still takes its records back', async () => {
      store.set('forge:history', [runEntry({ idRemapCreated: undefined })], 'forge');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(errors()[0].payload).toMatchObject({ code: 'NOT_RECORDED' });
      expect(errors()[0].payload.message).toContain(
        'A checkpoint taken before the run rewinds the org (Checkpoints → Rewind…); without one, ' +
          'DataOps → Emptying → Empty objects deletes every record of its objects.',
      );
    });

    it('says of a run recorded without its org why nothing is said of the target’s automation', async () => {
      // Answered as an org no longer registered, it was told to add it again.
      store.set('forge:history', [runEntry({ targetOrgId: undefined })], 'forge');
      handler.setForgeOrchestrator({ on: vi.fn() } as unknown as ForgeOrchestrator, {
        targetAutomation: { read: vi.fn() } as never,
      });

      await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));

      expect(
        posted<BaseMessage & { payload: { code: string; message: string } }>(
          'forge:undo-automation:error',
        )[0]?.payload,
      ).toMatchObject({
        code: 'NOT_RECORDED',
        message: 'This run was recorded before Forge kept the org it wrote to.',
      });
    });

    it('refuses a second removal of a run while the first one runs', async () => {
      let release: () => void = () => {};
      let paused = false;
      org.onDelete(() => {
        org.onDelete(() => {});
        paused = true;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      const first = handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      await vi.waitFor(() => expect(paused).toBe(true));

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      release();
      await first;

      expect(errors().map((e) => e.payload.code)).toEqual(['REMOVAL_RUNNING']);
    });

    it('refuses a second removal while the first waits on the production confirmation', async () => {
      /** Every question put to the person, answered only once the test says so. */
      const asked: Array<(confirmed: boolean) => void> = [];
      const confirmIfNeeded = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            asked.push(resolve);
          }),
      );
      deps.infraServices = {
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: 'DELETE 3 records',
          }),
          confirmIfNeeded,
          canAskForConfirmation: true,
        },
        backgroundRegistry: registry,
      } as unknown as HandlerDeps['infraServices'];
      const first = handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      await vi.waitFor(() => expect(confirmIfNeeded).toHaveBeenCalledTimes(1));

      const second = handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      await vi.waitFor(() => expect(errors().length + asked.length).toBeGreaterThan(1));
      asked.forEach((confirm) => confirm(true));
      await Promise.all([first, second]);

      // One question, one removal.
      expect(confirmIfNeeded).toHaveBeenCalledTimes(1);
      expect(errors().map((e) => e.payload.code)).toEqual(['REMOVAL_RUNNING']);
      expect(org.deletes.map((d) => d.object)).toEqual(['Contact', 'Account']);
    });
  });

  describe('Production Guard', () => {
    it('refuses with NOT_INITIALIZED, and reads nothing, when no guard was injected', async () => {
      deps.infraServices = undefined;

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(errors().map((e) => e.payload.code)).toEqual(['NOT_INITIALIZED']);
      expect(trail()).toEqual([
        expect.objectContaining({
          action: 'cleanup_delete',
          module: 'forge',
          outcome: 'stopped',
          details: { code: 'NOT_INITIALIZED' },
        }),
      ]);
    });

    it('refuses a production org, recorded as the guard refused it', async () => {
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Production',
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(errors()).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            code: 'GUARD_BLOCKED',
            message: expect.stringContaining(
              'Deleting records is not allowed in the production org',
            ),
          }),
        }),
      ]);
      expect(trail()).toEqual([
        expect.objectContaining({ outcome: 'stopped', guard: 'refused', objects: [] }),
      ]);
    });

    it('takes back from a Developer Edition org what a run wrote there, as from the development org it is', async () => {
      // It says IsSandbox false and is registered as production, which the
      // guard refuses a delete on: a clone may write there, so its records
      // may be taken back.
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Production',
        alias: 'DEV',
        metadata: { apiVersion: '66.0', edition: 'Developer Edition' },
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);
      const check = vi.spyOn(ProductionGuard.prototype, 'check');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(check.mock.calls.map(([request]) => request.orgTier)).toEqual(['development']);
      expect(errors()).toEqual([]);
      expect(org.rows.get('Account')).toEqual([]);
      check.mockRestore();
    });

    it('still refuses an Enterprise Edition production org', async () => {
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Production',
        metadata: { apiVersion: '66.0', edition: 'Enterprise Edition' },
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(errors().map((e) => e.payload.code)).toEqual(['GUARD_BLOCKED']);
    });

    it('deletes nothing when the confirmation is declined', async () => {
      deps.infraServices = {
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: 'DELETE 3 records',
          }),
          confirmIfNeeded: vi.fn().mockResolvedValue(false),
          canAskForConfirmation: true,
        },
      } as unknown as HandlerDeps['infraServices'];

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(errors().map((e) => e.payload.code)).toEqual(['GUARD_DECLINED']);
      expect(trail()).toEqual([expect.objectContaining({ outcome: 'stopped', guard: 'declined' })]);
    });

    it('asks about a delete of the records the run created, on the org it wrote to', async () => {
      const check = vi.spyOn(ProductionGuard.prototype, 'check');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(check).toHaveBeenCalledWith({
        orgId: TARGET_ORG,
        orgTier: 'development',
        operation: 'delete',
        objectName: 'Contact, Account',
        recordCount: 3,
        module: 'forge',
      });
      check.mockRestore();
    });
  });

  describe('stopped from the card that asked for it', () => {
    it('runs under the id of the request, which the card stops it by', async () => {
      // Under an id of its own, only Live Operations could stop it.
      const msg = buildMsg('forge:undo', { forgeId: 'forge-1' });
      const register = vi.spyOn(registry, 'register');

      await handler.handle(msg);

      expect(register.mock.calls.map(([operationId]) => operationId)).toEqual([msg.id]);
      expect(
        posted<BaseMessage & { payload: { operationId: string } }>('operation:started').map(
          (m) => m.payload.operationId,
        ),
      ).toEqual([msg.id]);
      expect(
        posted<BaseMessage & { payload: { operationId: string } }>('forge:undo:response')[0]
          ?.payload.operationId,
      ).toBe(msg.id);
    });

    it('starts no removal the card stopped while the guard asked', async () => {
      let answerTheGuard: (yes: boolean) => void = () => {};
      const confirmIfNeeded = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            answerTheGuard = resolve;
          }),
      );
      deps.infraServices = {
        productionGuard: {
          check: vi.fn().mockReturnValue({
            allowed: true,
            requiresConfirmation: true,
            warnings: [],
            impactSummary: 'DELETE 3 records',
          }),
          confirmIfNeeded,
          canAskForConfirmation: true,
        },
        backgroundRegistry: registry,
      } as unknown as HandlerDeps['infraServices'];
      const msg = buildMsg('forge:undo', { forgeId: 'forge-1' });

      const removing = handler.handle(msg);
      await vi.waitFor(() => expect(confirmIfNeeded).toHaveBeenCalled());
      expect(registry.cancelBeforeStart(msg.id)).toBe(true);
      answerTheGuard(true);
      await removing;

      expect(mockGetConn).not.toHaveBeenCalled();
      expect(org.deletes).toEqual([]);
      expect(answer()).toMatchObject({ forgeId: 'forge-1', status: 'cancelled', objects: [] });
      expect(trail()).toEqual([
        expect.objectContaining({
          outcome: 'stopped',
          guard: 'confirmed',
          details: { code: 'ABORTED_BEFORE_START' },
        }),
      ]);
      // Nothing marked: the removal is offered again.
      expect(history()[0].undo).toBeUndefined();
    });
  });

  describe("the run's dates, by the org's clock", () => {
    /** The account and contacts, created by the org at 10:05:02 and last updated at 10:05:04. */
    function datedByTheOrg(): void {
      for (const row of [...(org.rows.get('Account') ?? []), ...(org.rows.get('Contact') ?? [])]) {
        row.CreatedDate = '2026-09-20T10:05:02.000+0000';
        row.LastModifiedDate = '2026-09-20T10:05:04.000+0000';
      }
    }

    it('removes a run by the span the org dated it by, whatever this machine said', async () => {
      // This machine's clock ran five seconds behind the org's: the run ended
      // at 10:05:00 by it, and the org stamped its last write at 10:05:04.
      datedByTheOrg();
      store.set(
        'forge:history',
        [
          runEntry({
            timestamp: '2026-09-20T10:05:00.000Z',
            duration: 3_000,
            writtenBetween: {
              first: '2026-09-20T10:05:02.000Z',
              last: '2026-09-20T10:05:04.000Z',
            },
          }),
        ],
        'forge',
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'success',
        objects: [
          { objectApiName: 'Contact', deleted: 2, keptChanged: 0 },
          { objectApiName: 'Account', deleted: 1, keptDependents: 0 },
        ],
      });
    });

    it("keeps what changed after the run's last write, however long the run read before it wrote", async () => {
      // A minute of reading the source, then two seconds of writing; someone
      // edited a contact half a minute after the last write.
      datedByTheOrg();
      (org.rows.get('Contact') ?? [])[0].LastModifiedDate = '2026-09-20T10:05:30.000+0000';
      store.set(
        'forge:history',
        [
          runEntry({
            timestamp: '2026-09-20T10:05:04.000Z',
            duration: 62_000,
            writtenBetween: {
              first: '2026-09-20T10:05:02.000Z',
              last: '2026-09-20T10:05:04.000Z',
            },
          }),
        ],
        'forge',
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'partial',
        objects: [
          { objectApiName: 'Contact', deleted: 1, keptChanged: 1 },
          { objectApiName: 'Account', deleted: 0, keptDependents: 1, heldBy: ['Contact'] },
        ],
      });
    });

    it('dates a run recorded before runs kept their dates by its records and by when it was recorded, give or take a few seconds', async () => {
      // Recorded at 10:05:00 by a machine a few seconds behind the org, whose
      // clock has caught up with the org's since.
      datedByTheOrg();
      store.set(
        'forge:history',
        [runEntry({ timestamp: '2026-09-20T10:05:00.000Z', duration: 3_000 })],
        'forge',
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({ status: 'success' });
      expect(org.rows.get('Account')).toEqual([]);
    });

    it('keeps what changed after the end of a run the target did not date, however long the run read before it wrote', async () => {
      // Recorded before runs kept their dates: a minute of reading the source,
      // then two seconds of writing, recorded as it ended on a machine whose
      // clock agrees with the org's. Someone edited a contact half a minute
      // after the last write.
      datedByTheOrg();
      (org.rows.get('Contact') ?? [])[0].LastModifiedDate = '2026-09-20T10:05:30.000+0000';
      store.set(
        'forge:history',
        [runEntry({ timestamp: '2026-09-20T10:05:04.000Z', duration: 62_000 })],
        'forge',
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'partial',
        objects: [
          { objectApiName: 'Contact', deleted: 1, keptChanged: 1 },
          { objectApiName: 'Account', deleted: 0, keptDependents: 1, heldBy: ['Contact'] },
        ],
      });
    });

    it("dates its own start by the org's clock: what the org records of the removal does not hold the account", async () => {
      // The org runs a minute behind this machine, and answers the contacts'
      // delete with a feed item on their account.
      org.clock.aheadMs = -60_000;
      org.accountChildren.push({
        childSObject: 'FeedItem',
        field: 'ParentId',
        cascadeDelete: true,
      });
      org.onDelete((object) => {
        if (object !== 'Contact' || (org.rows.get('FeedItem') ?? []).length > 0) return;
        const now = org.orgNow();
        org.rows.set('FeedItem', [
          {
            Id: id('0D5', 1),
            ParentId: id('001', 1),
            CreatedDate: now,
            LastModifiedDate: now,
            CreatedById: USER,
          },
        ]);
      });

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'success',
        objects: [
          { objectApiName: 'Contact', deleted: 2 },
          { objectApiName: 'Account', deleted: 1, keptDependents: 0 },
        ],
      });
    });
  });

  describe('an activated order a removal sets to Draft and leaves', () => {
    const ORDER = id('801', 1);
    const ITEM = id('802', 1);

    /** A run that created an activated order and its item; the org refuses the item once. */
    function orderRun(): { itemRefused: { value: boolean } } {
      store.set(
        'forge:history',
        [
          runEntry({
            idRemapTable: { [src('801', 1)]: ORDER, [src('802', 1)]: ITEM },
            idRemapExisting: [],
            idRemapCreated: [
              { objectApiName: 'Order', sourceIds: [src('801', 1)] },
              { objectApiName: 'OrderItem', sourceIds: [src('802', 1)] },
            ],
            writtenBetween: { first: '2026-09-20T10:00:00.000Z', last: RUN_ENDED },
          }),
        ],
        'forge',
      );
      org.rows.set('OrderStatus', [
        { Id: 'status-open', ApiName: 'Open', StatusCode: 'Draft' },
        { Id: 'status-live', ApiName: 'Live', StatusCode: 'Activated' },
      ]);
      org.rows.set('Order', [
        { Id: ORDER, Status: 'Live', CreatedDate: DURING_RUN, LastModifiedDate: DURING_RUN },
      ]);
      org.rows.set('OrderItem', [
        { Id: ITEM, OrderId: ORDER, CreatedDate: DURING_RUN, LastModifiedDate: DURING_RUN },
      ]);
      org.children.set('Order', [
        { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
      ]);
      const itemRefused = { value: true };
      org.refuseDelete((object, row) => {
        if (object === 'OrderItem' && itemRefused.value) return 'A validation rule refused it.';
        const orderOf =
          object === 'Order'
            ? row
            : (org.rows.get('Order') ?? []).find((o) => o.Id === row.OrderId);
        return orderOf?.Status === 'Live' ? 'unable to modify activated order' : undefined;
      });
      return { itemRefused };
    }

    it('gives the order its status back and keeps on the entry what that wrote, for the next removal', async () => {
      const { itemRefused } = orderRun();

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'failure',
        objects: [
          { objectApiName: 'OrderItem', refused: 1 },
          { objectApiName: 'Order', keptDependents: 1 },
        ],
      });
      expect(org.rows.get('Order')?.[0]).toMatchObject({ Status: 'Live' });
      // Offered again, with the order's last stamp as the removal's own.
      expect(history()[0].undo).toBeUndefined();
      expect(history()[0].removalStamps).toEqual({ [ORDER]: expect.any(String) });

      itemRefused.value = false;
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'success',
        objects: [
          { objectApiName: 'OrderItem', deleted: 1 },
          { objectApiName: 'Order', deleted: 1, keptChanged: 0 },
        ],
      });
      expect(org.rows.get('Order')).toEqual([]);
    });
  });

  describe('a run that stopped part way', () => {
    /**
     * `error`, carrying what the executor held when the run stopped: the
     * account and the two contacts it created, and the account it linked.
     */
    function stoppedRun(error: Error): Error {
      const entry = runEntry();
      keepPartialSummary(error, {
        successCount: 3,
        updatedCount: 0,
        linkedCount: 1,
        wouldInsertCount: 0,
        failedCount: 0,
        skippedCount: 0,
        remapCount: 4,
        errors: [],
        truncatedObjects: [],
        remapTable: entry.idRemapTable ?? {},
        existingRecords: [{ objectApiName: 'Account', linked: 1, unidentified: 0 }],
        existingSourceIds: entry.idRemapExisting ?? [],
        updatedSourceIds: [],
        remapByObject: [
          { objectApiName: 'Account', created: 1, linked: 1 },
          { objectApiName: 'Contact', created: 2, linked: 0 },
        ],
        createdByObject: entry.idRemapCreated ?? [],
        readByObject: [
          { objectApiName: 'Account', read: 2 },
          { objectApiName: 'Contact', read: 2 },
        ],
        failedReads: [],
      });
      return error;
    }

    /** Run a clone that throws `error`, and read back the entry the history kept of it. */
    async function runThatThrows(error: Error): Promise<ForgeExecutionResult | undefined> {
      handler.setForgeOrchestrator({
        execute: vi.fn().mockRejectedValue(error),
        on: vi.fn().mockReturnValue(vi.fn()),
        abort: vi.fn(),
        resume: vi.fn(),
      } as unknown as ForgeOrchestrator);
      store.set('forge:history', [], 'forge');
      await handler.handle(
        buildMsg('forge:execute', {
          graph: { ...GRAPH, nodes: [] },
          config: {
            ...runEntry().config,
            sourceOrgId: 'src-org',
            targetOrgId: TARGET_ORG,
          },
        }),
      );
      return history()[0];
    }

    it('removes what a run that failed part way created, from the entry the history kept', async () => {
      const entry = await runThatThrows(
        stoppedRun(new Error('INVALID_SESSION_ID: Session expired or invalid')),
      );
      expect(entry).toMatchObject({ status: 'failure', targetOrgId: TARGET_ORG });

      await handler.handle(buildMsg('forge:undo', { forgeId: entry?.forgeId }));

      expect(org.deletes).toEqual([
        { object: 'Contact', ids: [id('003', 2), id('003', 1)] },
        { object: 'Account', ids: [id('001', 1)] },
      ]);
      expect(errors()).toEqual([]);
    });

    it('removes what a cancelled run created, from an entry that says it was cancelled', async () => {
      const entry = await runThatThrows(
        stoppedRun(new ForgeAbortedError('Forge execution was aborted by user request.')),
      );
      expect(entry).toMatchObject({ status: 'partial', cancelled: true });

      await handler.handle(buildMsg('forge:undo', { forgeId: entry?.forgeId }));

      expect(org.deletes.flatMap((d) => d.ids)).toEqual([id('003', 2), id('003', 1), id('001', 1)]);
      expect(org.deletes.flatMap((d) => d.ids)).not.toContain(id('001', 9));
    });
  });

  describe('a run killed, resumed, and removed part by part', () => {
    const CONTACT = id('003', 5);
    const OPPORTUNITY = id('006', 5);
    const ROLE = id('00K', 5);
    const RESUMED_AT = { first: '2026-09-20T10:06:00.000Z', last: '2026-09-20T10:07:00.000Z' };

    /**
     * The part a kill stopped as its journal set it up — the contact, and the
     * opportunity outside the graph its contact role needed — and the part its
     * resume wrote: the role, linked to both. Deleting the role dates the
     * opportunity anew, as modified by the user who deleted it.
     */
    beforeEach(() => {
      const table = {
        [src('003', 5)]: CONTACT,
        [src('006', 5)]: OPPORTUNITY,
        [src('00K', 5)]: ROLE,
      };
      const killed: ForgeExecutionResult = {
        ...runEntry(),
        forgeId: 'run-killed',
        status: 'partial',
        interrupted: true,
        duration: 0,
        idRemapCount: 2,
        idRemapTable: { [src('003', 5)]: CONTACT, [src('006', 5)]: OPPORTUNITY },
        idRemapExisting: [],
        idRemapCreated: [
          { objectApiName: 'Contact', sourceIds: [src('003', 5)] },
          { objectApiName: 'Opportunity', sourceIds: [src('006', 5)] },
        ],
        writtenBetween: { first: '2026-09-20T10:00:00.000Z', last: RUN_ENDED },
        journalId: 'run-killed',
        journalPart: 0,
      };
      const resumed: ForgeExecutionResult = {
        ...runEntry(),
        forgeId: 'run-resumed',
        timestamp: RESUMED_AT.last,
        idRemapCount: 3,
        idRemapTable: table,
        idRemapExisting: [src('003', 5), src('006', 5)],
        idRemapCreated: [{ objectApiName: 'OpportunityContactRole', sourceIds: [src('00K', 5)] }],
        writtenBetween: RESUMED_AT,
        retryOf: 'run-killed',
        resumed: true,
      };
      store.set('forge:history', [resumed, killed], 'forge');
      org.rows.set('Account', []);
      org.rows.set('Contact', [
        { Id: CONTACT, LastModifiedDate: DURING_RUN, CreatedDate: DURING_RUN },
      ]);
      org.rows.set('Opportunity', [
        {
          Id: OPPORTUNITY,
          LastModifiedDate: DURING_RUN,
          CreatedDate: DURING_RUN,
          LastModifiedById: USER,
        },
      ]);
      org.rows.set('OpportunityContactRole', [
        {
          Id: ROLE,
          OpportunityId: OPPORTUNITY,
          ContactId: CONTACT,
          LastModifiedDate: '2026-09-20T10:06:30.000+0000',
          CreatedDate: '2026-09-20T10:06:30.000+0000',
        },
      ]);
      const role = [{ childSObject: 'OpportunityContactRole', cascadeDelete: true }];
      org.children.set('Opportunity', [{ ...role[0], field: 'OpportunityId' }]);
      org.children.set('Contact', [{ ...role[0], field: 'ContactId' }]);
      org.onDelete((object) => {
        const opportunity = (org.rows.get('Opportunity') ?? [])[0];
        if (object !== 'OpportunityContactRole' || !opportunity) return;
        Object.assign(opportunity, { LastModifiedDate: org.orgNow(), LastModifiedById: USER });
      });
    });

    const entryOf = (forgeId: string) => history().find((e) => e.forgeId === forgeId);

    it("keeps on the killed part what the resumed part's removal left on its opportunity, and the killed part's removal takes it", async () => {
      await handler.handle(buildMsg('forge:undo', { forgeId: 'run-resumed' }));

      expect(answer()).toMatchObject({
        status: 'success',
        objects: [{ objectApiName: 'OpportunityContactRole', deleted: 1 }],
      });
      const restamped = org.rows.get('Opportunity')?.[0].LastModifiedDate;
      expect(entryOf('run-killed')?.removalStamps).toEqual({ [OPPORTUNITY]: restamped });
      // The killed part's spans are its own removals': none ran yet.
      expect(entryOf('run-killed')?.removalSpans).toBeUndefined();
      expect(entryOf('run-resumed')?.removalSpans).toHaveLength(1);

      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:undo', { forgeId: 'run-killed' }));

      expect(errors()).toEqual([]);
      expect(answer()).toMatchObject({
        status: 'success',
        objects: [
          { objectApiName: 'Opportunity', deleted: 1, keptChanged: 0 },
          { objectApiName: 'Contact', deleted: 1, keptChanged: 0 },
        ],
      });
      expect(org.rows.get('Opportunity')).toEqual([]);
      expect(org.rows.get('Contact')).toEqual([]);
    });

    it('stamps nothing on a part of the same run another removal is taking', async () => {
      // Two removals at once: the killed part's is under way.
      (handler as unknown as { removing: Set<string> }).removing.add('run-killed');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'run-resumed' }));

      expect(answer()).toMatchObject({ status: 'success' });
      expect(entryOf('run-killed')?.removalStamps).toBeUndefined();
    });

    it('stamps nothing on a run of another line', async () => {
      store.set(
        'forge:history',
        history().map((e) => (e.forgeId === 'run-resumed' ? { ...e, retryOf: undefined } : e)),
        'forge',
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'run-resumed' }));

      expect(entryOf('run-killed')?.removalStamps).toBeUndefined();
    });

    describe('once the history dropped a part', () => {
      let plans: ForgeRemovalPlanStore;
      let files: Map<string, string>;

      beforeEach(() => {
        const disk = new Map<string, string>();
        plans = new ForgeRemovalPlanStore({
          storagePath: '/extension-storage',
          readFile: async (path) => {
            const content = disk.get(path);
            if (content === undefined)
              throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
            return content;
          },
          writeFile: async (path, content) => void disk.set(path, content),
          rename: async (from, to) => {
            disk.set(to, disk.get(from) ?? '');
            disk.delete(from);
          },
          mkdir: async () => undefined,
          listFiles: async () => [...disk.keys()].map((file) => path.basename(file)),
        });
        files = new Map();
        const journal = new ForgeRunJournal({
          storagePath: '/extension-storage',
          appendFile: async (filePath, content) =>
            void files.set(filePath, (files.get(filePath) ?? '') + content),
          readLines: (filePath) =>
            (async function* lines(): AsyncGenerator<string> {
              for (const line of (files.get(filePath) ?? '').split('\n')) yield line;
            })(),
          mkdir: async () => {},
          rm: async (filePath) => void files.delete(filePath),
          listFiles: async (dirPath) =>
            [...files.keys()]
              .filter((filePath) => filePath.startsWith(`${dirPath}/`))
              .map((filePath) => filePath.slice(dirPath.length + 1)),
          openRunFile: (filePath) => ({
            size: () => Buffer.byteLength(files.get(filePath) ?? ''),
            append: (text) => void files.set(filePath, (files.get(filePath) ?? '') + text),
            read: (offset, length) =>
              Buffer.from(files.get(filePath) ?? '').subarray(offset, offset + length),
            close: () => {},
            key: memoryJournalKey(),
          }),
        });
        handler.setForgeOrchestrator(
          {
            execute: vi.fn(),
            on: vi.fn().mockReturnValue(vi.fn()),
            abort: vi.fn(),
            resume: vi.fn(),
          } as unknown as ForgeOrchestrator,
          { removalPlans: plans, runJournal: journal },
        );
      });

      /** Keep the plans of the runs the history lists now, and let the history keep `kept` alone. */
      async function historyKeeps(...kept: string[]): Promise<void> {
        for (const entry of history()) await plans.put(forgeRemovalPlanOf(entry)!);
        store.set(
          'forge:history',
          history().filter((e) => kept.includes(e.forgeId)),
          'forge',
        );
      }

      /** The killed part's plan removed, once the resumed part's removal ran. */
      async function killedRemovedFromItsPlan(): Promise<void> {
        vi.mocked(deps.broker.postToWebview).mockClear();
        await handler.handle(buildMsg('forge:undo', { forgeId: 'run-killed' }));

        expect(errors()).toEqual([]);
        expect(answer()).toMatchObject({
          status: 'success',
          objects: [
            { objectApiName: 'Opportunity', deleted: 1, keptChanged: 0 },
            { objectApiName: 'Contact', deleted: 1, keptChanged: 0 },
          ],
        });
        expect(org.rows.get('Opportunity')).toEqual([]);
      }

      it("keeps on the plan of the killed part what the resumed part's removal left on its opportunity, and the plan's removal takes it", async () => {
        await historyKeeps('run-resumed');

        await handler.handle(buildMsg('forge:undo', { forgeId: 'run-resumed' }));

        expect(answer()).toMatchObject({ status: 'success' });
        const restamped = org.rows.get('Opportunity')?.[0].LastModifiedDate;
        expect((await plans.get('run-killed'))?.removalStamps).toEqual({
          [OPPORTUNITY]: restamped,
        });
        await killedRemovedFromItsPlan();
      });

      it('finds the killed part through the plan kept of the resumed one, once the history dropped both', async () => {
        await historyKeeps();

        await handler.handle(buildMsg('forge:undo', { forgeId: 'run-resumed' }));

        expect(answer()).toMatchObject({ status: 'success' });
        expect((await plans.get('run-killed'))?.removalStamps).toEqual({
          [OPPORTUNITY]: org.rows.get('Opportunity')?.[0].LastModifiedDate,
        });
        await killedRemovedFromItsPlan();
      });

      it('finds through the journal of its line a part whose plan was kept before plans named the run it resumed', async () => {
        // Three parts written through one journal: the killed one, a resume
        // cancelled after one contact, and the resume of that one, cancelled
        // after the role. The history keeps the last; the plans of the other
        // two were kept before plans named the run each resumed.
        const journal = 'run-killed';
        const runs = (handler as unknown as { runJournal: ForgeRunJournal }).runJournal;
        await runs.begin(journal, TARGET_ORG, new Date('2026-09-20T10:00:00.000Z'));
        for (const [n, forgeId] of ['run-killed', 'run-middle', 'run-resumed'].entries()) {
          if (n > 0) await runs.resuming(journal);
          const part = runs.open(journal);
          part.beginPart(new Date(Date.parse('2026-09-20T10:00:00.000Z') + n * 60_000));
          part.close();
          await runs.stop(journal, 'cancelled', forgeId);
        }
        const CONTACT_B = id('003', 6);
        org.rows.get('Contact')?.push({
          Id: CONTACT_B,
          LastModifiedDate: DURING_RUN,
          CreatedDate: DURING_RUN,
        });
        const middle: ForgeExecutionResult = {
          ...runEntry(),
          forgeId: 'run-middle',
          status: 'partial',
          cancelled: true,
          timestamp: '2026-09-20T10:05:30.000Z',
          idRemapCount: 3,
          idRemapTable: {
            [src('003', 5)]: CONTACT,
            [src('006', 5)]: OPPORTUNITY,
            [src('003', 6)]: CONTACT_B,
          },
          idRemapExisting: [src('003', 5), src('006', 5)],
          idRemapCreated: [{ objectApiName: 'Contact', sourceIds: [src('003', 6)] }],
          writtenBetween: { first: '2026-09-20T10:05:10.000Z', last: '2026-09-20T10:05:20.000Z' },
          retryOf: 'run-killed',
          resumed: true,
          journalId: journal,
          journalPart: 1,
        };
        store.set(
          'forge:history',
          history().map((e) =>
            e.forgeId === 'run-resumed'
              ? {
                  ...e,
                  status: 'partial' as const,
                  cancelled: true as const,
                  retryOf: 'run-middle',
                  journalId: journal,
                  journalPart: 2,
                }
              : e,
          ),
          'forge',
        );
        await plans.put(forgeRemovalPlanOf(entryOf('run-killed')!)!);
        // Kept before plans named the run they resumed.
        const keptBefore = { ...forgeRemovalPlanOf(middle)! };
        delete keptBefore.retryOf;
        await plans.put(keptBefore);
        store.set(
          'forge:history',
          history().filter((e) => e.forgeId === 'run-resumed'),
          'forge',
        );

        const take = vi.spyOn(windowLocks, 'take');

        await handler.handle(buildMsg('forge:undo', { forgeId: 'run-resumed' }));

        expect(answer()).toMatchObject({ status: 'success' });
        expect((await plans.get('run-killed'))?.removalStamps).toEqual({
          [OPPORTUNITY]: org.rows.get('Opportunity')?.[0].LastModifiedDate,
        });
        await killedRemovedFromItsPlan();
        // The removal of the part that names the journal held its lock as a
        // window holds it, in the test's own folder, and let it go: never
        // beside a storage path the disk has not.
        expect(take).toHaveBeenCalledWith(
          runs.pathOf(journal),
          expect.objectContaining({ journalId: journal, removes: true }),
        );
        expect(windowLocks.holder(runs.pathOf(journal))).toBeUndefined();
      });
    });
  });

  describe('a run the history no longer lists', () => {
    let plans: ForgeRemovalPlanStore;
    let disk: Map<string, string>;

    beforeEach(() => {
      disk = new Map();
      plans = new ForgeRemovalPlanStore({
        storagePath: '/extension-storage',
        readFile: async (path) => {
          const content = disk.get(path);
          if (content === undefined)
            throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
          return content;
        },
        writeFile: async (path, content) => {
          disk.set(path, content);
        },
        rename: async (from, to) => {
          disk.set(to, disk.get(from) ?? '');
          disk.delete(from);
        },
        mkdir: async () => undefined,
        listFiles: async () => [...disk.keys()].map((file) => path.basename(file)),
      });
    });

    /** Wire the store, and a clone that ends with `result`. */
    function withPlans(result?: ForgeExecutionResult): void {
      handler.setForgeOrchestrator(
        {
          execute: vi.fn().mockResolvedValue(result),
          on: vi.fn().mockReturnValue(vi.fn()),
          abort: vi.fn(),
          resume: vi.fn(),
        } as unknown as ForgeOrchestrator,
        { removalPlans: plans },
      );
    }

    /** `count` runs newer than forge-1 that created nothing, as the history keeps them. */
    const newer = (count: number): ForgeExecutionResult[] =>
      Array.from({ length: count }, (_, n) =>
        runEntry({
          forgeId: `forge-newer-${n}`,
          timestamp: `2026-09-2${n % 10}T12:00:00.000Z`,
          idRemapCreated: [],
        }),
      );

    const olderRuns = async (): Promise<ForgeRemovalPlan[] | undefined> => {
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('forge:history:list'));
      return posted<BaseMessage & { payload: { olderRuns?: ForgeRemovalPlan[] } }>(
        'forge:history:list:response',
      )[0]?.payload.olderRuns;
    };

    it('keeps the plan of a run the history drops past twenty, and lists it among the older runs', async () => {
      withPlans({ ...runEntry({ forgeId: 'forge-latest' }), targetOrgId: undefined });
      store.set('forge:history', [...newer(19), runEntry()], 'forge');

      await handler.handle(
        buildMsg('forge:execute', {
          graph: { ...GRAPH, nodes: [] },
          config: { ...runEntry().config, sourceOrgId: 'src-org', targetOrgId: TARGET_ORG },
        }),
      );

      expect(history()).toHaveLength(20);
      expect(history().map((e) => e.forgeId)).not.toContain('forge-1');
      expect((await olderRuns())?.map((plan) => plan.forgeId)).toEqual(['forge-1']);
      // The run that just ended is kept too, for when the history drops it.
      expect((await plans.list()).map((plan) => plan.forgeId)).toContain('forge-latest');
      // Ids and dates alone: the config and the graph stay in the history.
      expect(JSON.stringify(await plans.list())).not.toContain('inputMode');
    });

    it('removes the records of a run the history dropped from its kept plan, and drops the plan once none is left', async () => {
      withPlans();
      await plans.put(forgeRemovalPlanOf(runEntry())!);
      store.set('forge:history', newer(20), 'forge');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(org.deletes).toEqual([
        { object: 'Contact', ids: [id('003', 2), id('003', 1)] },
        { object: 'Account', ids: [id('001', 1)] },
      ]);
      expect(org.deletes.flatMap((d) => d.ids)).not.toContain(id('001', 9));
      expect(answer()).toMatchObject({ forgeId: 'forge-1', status: 'success' });
      expect(trail()[0]).toMatchObject({ action: 'cleanup_delete', outcome: 'success' });
      expect(await plans.list()).toEqual([]);
      expect(await olderRuns()).toBeUndefined();
    });

    it('offers and takes back from its kept plan a run that only filled relations the target held', async () => {
      withPlans();
      const relation = { id: id('07k', 1), fields: ['Roles'] };
      org.rows.set('AccountContactRelation', [
        {
          Id: relation.id,
          Roles: 'Influencer',
          LastModifiedDate: AFTER_RUN,
          LastModifiedById: USER,
        },
      ]);
      const filling = runEntry({
        idRemapCreated: [],
        directRelations: { records: 1, given: 1, filled: { records: 1, relations: [relation] } },
      });
      await plans.put(forgeRemovalPlanOf(filling)!);
      store.set('forge:history', [], 'forge');
      expect((await olderRuns())?.map((plan) => plan.forgeId)).toEqual(['forge-1']);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      // Kept, changed since the run, and the run offered for it still.
      expect(answer()).toMatchObject({ status: 'partial', relations: { keptChanged: 1 } });
      expect((await olderRuns())?.map((plan) => plan.forgeId)).toEqual(['forge-1']);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect((org.rows.get('AccountContactRelation') ?? [])[0]).toMatchObject({ Roles: null });
      expect(org.deletes).toEqual([]);
      expect(await olderRuns()).toBeUndefined();
    });

    it('keeps on the plan what a removal could not see, and offers the run again for it', async () => {
      withPlans();
      await plans.put(forgeRemovalPlanOf(runEntry())!);
      store.set('forge:history', [], 'forge');
      // Out of the session's sight: no query finds it, and no delete took it.
      org.rows.set(
        'Contact',
        (org.rows.get('Contact') ?? []).filter((row) => row.Id !== id('003', 2)),
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(answer()).toMatchObject({
        status: 'partial',
        objects: [
          { objectApiName: 'Contact', deleted: 1, alreadyGone: 0, notVisible: 1 },
          { objectApiName: 'Account', deleted: 1 },
        ],
      });
      const kept = await plans.get('forge-1');
      expect(kept?.undo).toMatchObject({ deleted: 2, alreadyGone: 0, notVisible: 1 });
      expect(kept?.removalLeft).toEqual([id('003', 2)]);
      expect((await olderRuns())?.map((plan) => plan.forgeId)).toEqual(['forge-1']);
    });

    it('marks the plan kept of a run the history still lists, as it marks its entry', async () => {
      withPlans();
      await plans.put(forgeRemovalPlanOf(runEntry())!);
      (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(history()[0].removalLeft).toEqual([id('003', 1), id('001', 1)]);
      expect((await plans.get('forge-1'))?.removalLeft).toEqual(history()[0].removalLeft);
      expect((await plans.get('forge-1'))?.undo).toEqual(history()[0].undo);
    });

    it.each(['its history entry', 'the plan kept of it'])(
      'takes from %s, once it is free, the contact a removal was refused, its integration’s, and keeps again a colleague’s',
      async (from) => {
        const integration = id('005', 2);
        const colleague = id('005', 3);
        const contacts = Array.from({ length: 40 }, (_, n) => id('003', n + 1));
        const written = (recordId: string, by = integration): Row => ({
          Id: recordId,
          AccountId: id('001', 1),
          CreatedDate: DURING_RUN,
          CreatedById: USER,
          LastModifiedDate: '2026-09-20T10:02:30.000+0000',
          LastModifiedById: by,
        });
        org.rows.set('Account', [written(id('001', 1))]);
        org.rows.set(
          'Contact',
          contacts.map((contact, n) => written(contact, n === 4 ? colleague : integration)),
        );
        org.rows.set(
          'User',
          [integration, colleague].map((Id) => ({ Id, UserType: 'Standard', Name: 'Someone' })),
        );
        const sources = contacts.map((_, n) => src('003', n + 1));
        const entry = runEntry({
          runUserId: USER,
          idRemapTable: Object.fromEntries([
            [src('001', 1), id('001', 1)],
            ...contacts.map((contact, n) => [sources[n], contact]),
          ]),
          idRemapExisting: [],
          idRemapCreated: [
            { objectApiName: 'Account', sourceIds: [src('001', 1)] },
            { objectApiName: 'Contact', sourceIds: sources },
          ],
          writtenBetween: { first: '2026-09-20T10:01:00.000Z', last: RUN_ENDED },
        });
        withPlans();
        await plans.put(forgeRemovalPlanOf(entry)!);
        store.set('forge:history', from === 'its history entry' ? [entry] : [], 'forge');
        const left = () =>
          ['Contact', 'Account'].map((object) => (org.rows.get(object) ?? []).map((row) => row.Id));

        org.refuseDelete((_, row) => (row.Id === contacts[8] ? 'It is locked for now' : undefined));
        await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
        expect(left()).toEqual([[contacts[4], contacts[8]], [id('001', 1)]]);

        org.refuseDelete(() => undefined);
        vi.mocked(deps.broker.postToWebview).mockClear();
        await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

        expect(answer()?.objects[0]).toMatchObject({
          objectApiName: 'Contact',
          deleted: 1,
          keptChangedDuring: 1,
          redatedByAutomation: { count: 1, users: [integration] },
        });
        expect(left()).toEqual([[contacts[4]], [id('001', 1)]]);
      },
    );

    it('refuses a run neither the history nor a kept plan names', async () => {
      withPlans();
      store.set('forge:history', [], 'forge');

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(errors().map((e) => e.payload.code)).toEqual(['RUN_NOT_IN_HISTORY']);
      expect(org.deletes).toEqual([]);
    });
  });

  it('answers on the error channel when the org cannot be reached, and records the failure', async () => {
    mockGetConn.mockRejectedValue(new Error(`Org not found: ${TARGET_ORG}`));

    await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

    expect(errors().map((e) => e.payload.code)).toEqual(['UNDO_ERROR']);
    expect(trail()[0]).toMatchObject({ outcome: 'failure', guard: 'allowed' });
    expect(history()[0].undo).toBeUndefined();
    expect(tracker.getAll()[0]).toMatchObject({ status: 'failed' });
  });

  describe('the duplicate record set a removal kept, none of the run’s own records left', () => {
    // Live, the first removal kept the set the target's Contact rule made of
    // the run's contacts as changed since the run; every record of the run
    // went. The command line reads the sets again with --include-changed;
    // the panel refused a second removal as done already, and the set stayed
    // in the org, empty.
    const RUN_USER = id('005', 7);
    const SET = id('0GK', 1);
    const FIRST_REMOVAL = '2026-09-20T12:00:00.000Z';

    /** The run, removed by a removal that took its records and kept its set; the set in the org. */
    function keptTheSet(sets: Row[] = [setRow()]): void {
      store.set(
        'forge:history',
        [
          runEntry({
            runUserId: RUN_USER,
            writtenBetween: { first: '2026-09-20T10:00:00.000Z', last: RUN_ENDED },
            undo: { removedAt: FIRST_REMOVAL, deleted: 3, alreadyGone: 0, kept: 1, refused: 0 },
            removalLeft: [],
          }),
        ],
        'forge',
      );
      for (const object of ['Account', 'Contact']) org.rows.set(object, []);
      org.rows.set('DuplicateRecordSet', sets);
      const answered = org.conn.query.getMockImplementation();
      org.conn.query.mockImplementation(async (soql: string, options?: { scanAll?: boolean }) => {
        if (
          /^SELECT Id, CreatedDate, LastModifiedDate, LastModifiedById FROM DuplicateRecordSet /.test(
            soql,
          )
        ) {
          const records = org.rows.get('DuplicateRecordSet') ?? [];
          return { totalSize: records.length, done: true, records };
        }
        if (!answered) throw new Error(`unexpected query: ${soql}`);
        return answered(soql, options);
      });
    }

    /** Made as the run wrote, its items gone with the run's records, restamped since. */
    function setRow(): Row {
      return {
        Id: SET,
        CreatedDate: DURING_RUN,
        LastModifiedDate: AFTER_RUN,
        LastModifiedById: RUN_USER,
      };
    }

    it('reads the set again with the records changed since included, takes it, and offers the run no more', async () => {
      keptTheSet();

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(errors()).toEqual([]);
      expect(org.deletes).toEqual([{ object: 'DuplicateRecordSet', ids: [SET] }]);
      expect(answer()).toMatchObject({
        status: 'success',
        leftBy: FIRST_REMOVAL,
        objects: [{ objectApiName: 'DuplicateRecordSet', planned: 1, deleted: 1 }],
      });
      expect(trail()).toEqual([
        expect.objectContaining({
          action: 'cleanup_delete',
          outcome: 'success',
          leftBy: FIRST_REMOVAL,
          objects: [
            { objectApiName: 'DuplicateRecordSet', created: 0, updated: 0, deleted: 1, failed: 0 },
          ],
        }),
      ]);
      expect(history()[0].undo).toEqual({
        removedAt: answer()?.finishedAt,
        deleted: 4,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      });

      vi.mocked(deps.broker.postToWebview).mockClear();
      org.deletes.length = 0;
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));
      expect(errors().map((e) => e.payload.code)).toEqual(['ALREADY_REMOVED']);
      expect(org.deletes).toEqual([]);
    });

    it('is refused as removed already without the records changed since, naming what takes the set, and reads nothing', async () => {
      keptTheSet();

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(errors()).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            code: 'ALREADY_REMOVED',
            message: expect.stringContaining('included'),
            removedAt: expect.stringMatching(/^\d{4}-/),
            setsKept: true,
          }),
        }),
      ]);
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(org.rows.get('DuplicateRecordSet')).toHaveLength(1);
    });

    it('settles the run once the set is no longer there to read, offering it no more', async () => {
      keptTheSet([]);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(errors()).toEqual([]);
      expect(answer()).toMatchObject({ status: 'success', objects: [] });
      expect(history()[0].undo).toMatchObject({ deleted: 3, kept: 0, refused: 0 });
    });

    it('asks Production Guard first, and deletes nothing on a production org', async () => {
      keptTheSet();
      vi.mocked(deps.orgManager.getOrg).mockReturnValue({
        orgType: 'Production',
      } as unknown as ReturnType<HandlerDeps['orgManager']['getOrg']>);

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(errors().map((e) => e.payload.code)).toEqual(['GUARD_BLOCKED']);
      expect(mockGetConn).not.toHaveBeenCalled();
      expect(org.rows.get('DuplicateRecordSet')).toHaveLength(1);
    });

    it('reads nothing again of a run that kept no user, whose removal takes no set', async () => {
      keptTheSet();
      store.set(
        'forge:history',
        history().map(({ runUserId: _dropped, ...entry }) => entry),
        'forge',
      );

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', includeChanged: true }));

      expect(errors().map((e) => e.payload.code)).toEqual(['ALREADY_REMOVED']);
      expect(mockGetConn).not.toHaveBeenCalled();
    });
  });

  describe('again, once an undo brought back what a removal found gone', () => {
    const CREATED = [id('003', 2), id('003', 1), id('001', 1)];
    const answers = (): ForgeUndoResult[] =>
      posted<BaseMessage & { payload: { result: ForgeUndoResult } }>('forge:undo:response').map(
        (m) => m.payload.result,
      );
    const live = (): string[] =>
      [...(org.rows.get('Account') ?? []), ...(org.rows.get('Contact') ?? [])].map((r) => r.Id);

    // A rewind deleted what the run created; its removal then found it all
    // gone; the rewind's undo brought it back, dated anew.
    beforeEach(async () => {
      const taken = new Map([...org.rows].map(([object, rows]) => [object, [...rows]]));
      for (const object of ['Account', 'Contact']) org.rows.set(object, []);
      for (const recordId of CREATED) org.bin.add(recordId);
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));
      expect(answers()[0]).toMatchObject({
        status: 'success',
        objects: [
          { objectApiName: 'Contact', deleted: 0, alreadyGone: 2 },
          { objectApiName: 'Account', deleted: 0, alreadyGone: 1 },
        ],
      });
      for (const [object, rows] of taken) {
        org.rows.set(
          object,
          rows.map((row) => ({ ...row, LastModifiedDate: AFTER_RUN })),
        );
      }
      org.bin.clear();
      vi.mocked(deps.broker.postToWebview).mockClear();
      org.deletes.length = 0;
    });

    it('was refused as removed already, the records back in the org', async () => {
      expect(history()[0].undo).toMatchObject({ deleted: 0, alreadyGone: 3 });

      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1' }));

      expect(errors().map((e) => e.payload.code)).toEqual(['ALREADY_REMOVED']);
      expect(org.deletes).toEqual([]);
      expect(live().sort()).toEqual([...CREATED].sort());
    });

    it('reads every record again, keeps them as changed since the run, and leaves them offered', async () => {
      await handler.handle(buildMsg('forge:undo', { forgeId: 'forge-1', again: true }));

      expect(errors()).toEqual([]);
      expect(answers()[0]).toMatchObject({
        status: 'failure',
        objects: [
          { objectApiName: 'Contact', planned: 2, deleted: 0, keptChanged: 2 },
          { objectApiName: 'Account', planned: 1, deleted: 0, keptChanged: 1 },
        ],
      });
      expect(answers()[0].leftBy).toBeUndefined();
      expect(org.deletes).toEqual([]);
      // What is left is what came back, and the run offers it again.
      expect(history()[0].undo).toMatchObject({ deleted: 0, alreadyGone: 0, kept: 3 });
      expect(forgeRunRecordsLeft(history()[0])).toEqual([
        { objectApiName: 'Contact', ids: [id('003', 2), id('003', 1)] },
        { objectApiName: 'Account', ids: [id('001', 1)] },
      ]);
    });

    it('removes every record again with the changed ones included, counted afresh', async () => {
      await handler.handle(
        buildMsg('forge:undo', { forgeId: 'forge-1', again: true, includeChanged: true }),
      );

      expect(org.deletes).toEqual([
        { object: 'Contact', ids: [id('003', 2), id('003', 1)] },
        { object: 'Account', ids: [id('001', 1)] },
      ]);
      expect(live()).toEqual([]);
      expect(history()[0].undo).toMatchObject({ deleted: 3, alreadyGone: 0, kept: 0, refused: 0 });
      expect(forgeRunRecordsLeft(history()[0])).toEqual([]);
    });

    it('refuses a request whose again is not a boolean, removing nothing', async () => {
      await handler.handle(
        buildMsg('forge:undo', { forgeId: 'forge-1', again: 'true', includeChanged: true }),
      );

      expect(errors().map((e) => e.payload.code)).toEqual(['INVALID_PAYLOAD']);
      expect(org.deletes).toEqual([]);
      expect(live().sort()).toEqual([...CREATED].sort());
    });

    it('refuses a request whose late or untied sweep is not a boolean, removing nothing', async () => {
      for (const asked of [{ sweepLate: 'true' }, { sweepUntied: 1 }]) {
        await handler.handle(
          buildMsg('forge:undo', { forgeId: 'forge-1', sweep: true, again: true, ...asked }),
        );
      }

      expect(errors().map((e) => e.payload.code)).toEqual(['INVALID_PAYLOAD', 'INVALID_PAYLOAD']);
      expect(org.deletes).toEqual([]);
      expect(live().sort()).toEqual([...CREATED].sort());
    });
  });
});

describe('forge:undo-automation', () => {
  let deps: HandlerDeps;
  let store: ConfigStore;
  let handler: ForgeHandler;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);

  /** A reader of the target's automation answering with nothing for the objects it is given. */
  const reader = {
    read: vi.fn(async (_orgId: string, objects: readonly string[]) => ({
      objectsRead: [...objects],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 5,
    })),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    store.set(
      'forge:history',
      [
        runEntry({
          idRemapTable: { ...runEntry().idRemapTable, [src('801', 1)]: id('801', 1) },
          idRemapCreated: [
            ...(runEntry().idRemapCreated ?? []),
            { objectApiName: 'Order', sourceIds: [src('801', 1)] },
          ],
        }),
      ],
      'forge',
    );
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {} as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore: store,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      nextId: () => '1',
    };
    handler = new ForgeHandler(deps);
    handler.setForgeOrchestrator({ on: vi.fn() } as unknown as ForgeOrchestrator, {
      targetAutomation: reader as never,
    });
  });

  it('reads what the target runs on the objects the removal deletes, as the history names them, and which it sets back to Draft', async () => {
    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));

    const objects = reader.read.mock.calls[0]?.[1];
    expect([...(objects ?? [])].sort()).toEqual(['Account', 'Contact', 'Order']);
    const [response] = posted<
      BaseMessage & { payload: { forgeId: string; drafted: string[]; automation: unknown } }
    >('forge:undo-automation:response');
    expect(response?.payload).toMatchObject({ forgeId: 'forge-1', drafted: ['Order'] });
    // Read only: nothing was removed.
    expect(mockGetConn).not.toHaveBeenCalled();
  });

  it('reads the objects of every record the run created when its removal takes them all again', async () => {
    const entry = (store.get<ForgeExecutionResult[]>('forge:history') ?? [])[0];
    store.set(
      'forge:history',
      [
        {
          ...entry,
          // Its removal found them all gone: nothing is left to delete.
          undo: {
            removedAt: '2026-09-20T12:00:00.000Z',
            deleted: 0,
            alreadyGone: 4,
            kept: 0,
            refused: 0,
          },
          removalLeft: [],
        },
      ],
      'forge',
    );

    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));
    await handler.handle(
      buildMsg('forge:undo-automation:request', { forgeId: 'forge-1', again: true }),
    );

    expect(reader.read.mock.calls.map(([, objects]) => [...objects].sort())).toEqual([
      [],
      ['Account', 'Contact', 'Order'],
    ]);
    expect(
      posted<BaseMessage & { payload: { drafted: string[] } }>(
        'forge:undo-automation:response',
      ).map((m) => m.payload.drafted),
    ).toEqual([[], ['Order']]);
  });

  it('reads what a sweep ticked with the removal deletes too, setting none of it back to Draft', async () => {
    await handler.handle(
      buildMsg('forge:undo-automation:request', {
        forgeId: 'forge-1',
        sweptObjects: ['Asset', 'Account', 'Order__c'],
      }),
    );

    const objects = reader.read.mock.calls[0]?.[1];
    expect([...(objects ?? [])].sort()).toEqual([
      'Account',
      'Asset',
      'Contact',
      'Order',
      'Order__c',
    ]);
    const [response] = posted<BaseMessage & { payload: { drafted: string[] } }>(
      'forge:undo-automation:response',
    );
    expect(response?.payload.drafted).toEqual(['Order']);
  });

  it('reads what fires on the quote lines the platform copied from a synced quote’s line items the run wrote, none of the quote’s lines in its plan', async () => {
    const entry = (store.get<ForgeExecutionResult[]>('forge:history') ?? [])[0];
    store.set(
      'forge:history',
      [
        {
          ...entry,
          idRemapTable: {
            [src('0Q0', 1)]: id('0Q0', 1),
            [src('006', 1)]: id('006', 1),
            [src('00k', 1)]: id('00k', 1),
          },
          idRemapCreated: [
            { objectApiName: 'Opportunity', sourceIds: [src('006', 1)] },
            { objectApiName: 'Quote', sourceIds: [src('0Q0', 1)] },
            { objectApiName: 'OpportunityLineItem', sourceIds: [src('00k', 1)] },
          ],
        },
      ],
      'forge',
    );
    const QUOTE_LINE_FLOW = {
      objectApiName: 'QuoteLineItem',
      flows: [
        {
          apiName: 'Quote_Line_Delete_Note',
          label: 'Quote line delete note',
          timing: 'beforeDelete',
          startsOn: 'delete',
          condition: 'none',
          permissions: [],
        },
      ],
      triggers: [],
    };
    reader.read.mockImplementationOnce(async (_orgId: string, objects: readonly string[]) => ({
      objectsRead: [...objects],
      objects: (objects.includes('QuoteLineItem') ? [QUOTE_LINE_FLOW] : []) as never[],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 5,
    }));

    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));

    const objects = reader.read.mock.calls[0]?.[1];
    expect([...(objects ?? [])].sort()).toEqual([
      'Opportunity',
      'OpportunityLineItem',
      'Quote',
      'QuoteLineItem',
    ]);
    const [response] = posted<
      BaseMessage & { payload: { automation: { objects: Array<{ objectApiName: string }> } } }
    >('forge:undo-automation:response');
    expect(response?.payload.automation.objects.map((o) => o.objectApiName)).toEqual([
      'QuoteLineItem',
    ]);
  });

  it('reads what fires on the duplicate record sets the target’s rules made of the run’s records when the run kept its user, as its removal takes them', async () => {
    const entry = (store.get<ForgeExecutionResult[]>('forge:history') ?? [])[0];
    store.set('forge:history', [{ ...entry, runUserId: id('005', 7) }], 'forge');

    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));
    store.set('forge:history', [entry], 'forge');
    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));

    expect(reader.read.mock.calls.map(([, objects]) => [...objects].sort())).toEqual([
      ['Account', 'Contact', 'DuplicateRecordSet', 'Order'],
      // No user kept, its removal takes no set.
      ['Account', 'Contact', 'Order'],
    ]);
  });

  it('reads what fires on the duplicate record sets alone of a run none of whose own records is left, whose last removal kept some', async () => {
    // What a removal with the records changed since takes then: the sets
    // read again. Read on nothing, its confirmation said nothing fired.
    const entry = (store.get<ForgeExecutionResult[]>('forge:history') ?? [])[0];
    const removed = {
      ...entry,
      runUserId: id('005', 7),
      removalLeft: [],
      undo: { removedAt: RUN_ENDED, deleted: 4, alreadyGone: 0, kept: 1, refused: 0 },
    };
    store.set('forge:history', [removed], 'forge');

    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));
    // A removal that took all it set out to leaves nothing, the sets with it.
    store.set('forge:history', [{ ...removed, undo: { ...removed.undo, kept: 0 } }], 'forge');
    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));

    expect(reader.read.mock.calls.map(([, objects]) => [...objects])).toEqual([
      ['DuplicateRecordSet'],
      [],
    ]);
  });

  it('refuses what is no API name among what a sweep deletes, and reads nothing', async () => {
    await handler.handle(
      buildMsg('forge:undo-automation:request', {
        forgeId: 'forge-1',
        sweptObjects: ["Asset' OR Id != null"],
      }),
    );

    expect(reader.read).not.toHaveBeenCalled();
    expect(
      posted<BaseMessage & { payload: { code: string } }>('forge:undo-automation:error')[0]?.payload
        .code,
    ).toBe('INVALID_PAYLOAD');
  });

  it('refuses a run the history no longer holds, and reads nothing', async () => {
    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'gone' }));

    expect(reader.read).not.toHaveBeenCalled();
    expect(
      posted<BaseMessage & { payload: { code: string } }>('forge:undo-automation:error')[0]?.payload
        .code,
    ).toBe('RUN_NOT_IN_HISTORY');
  });

  it('says the read failed rather than taking it for nothing firing', async () => {
    reader.read.mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));

    await handler.handle(buildMsg('forge:undo-automation:request', { forgeId: 'forge-1' }));

    expect(posted('forge:undo-automation:response')).toEqual([]);
    expect(
      posted<BaseMessage & { payload: { code: string; message: string } }>(
        'forge:undo-automation:error',
      )[0]?.payload,
    ).toMatchObject({
      code: 'AUTOMATION_ERROR',
      message: expect.stringContaining('INVALID_SESSION_ID'),
    });
  });
});
