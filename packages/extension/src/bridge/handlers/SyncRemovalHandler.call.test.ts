/**
 * The Sync page's removal of a run a closed window stopped during a REST
 * call, with its sweep: once the sweep looked at the call's object through the
 * call's window and left nothing of it there, the call is settled, as the
 * command line's sweep settles it, and the next run of the configuration is
 * no longer refused for it (`earlierRunOpen`). Settled by the command line
 * alone, a page that refused the run had no way out of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BaseMessage,
  ForgeSweepListing,
  ForgeTargetAutomation,
  SyncRemovalResult,
  SyncRunRemovalInfo,
} from '@sandforge/shared';

import { SyncRemovalHandler } from './SyncRemovalHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { SYNC_RUNS_DIR, nodeSyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { earlierRunOpenOf, panelWayOut } from '../../modules/sync/earlierRunOpen.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { compositeOver } from '../../test/compositeOver.js';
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
// As it is, its stop seen.
vi.mock('../../modules/sync/inFlightCall.js', async (original) => {
  const actual = await original<typeof import('../../modules/sync/inFlightCall.js')>();
  return { ...actual, sweepInputOfRun: vi.fn(actual.sweepInputOfRun) };
});

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { sweepInputOfRun } from '../../modules/sync/inFlightCall.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET_ORG = 'org-dev';
const USER = id('005', 1);
const ACCOUNT = id('001', 1);
/** The contact the cut call wrote: in the target, its id never given back to the run. */
const CALL_CONTACT = id('003', 1);

/** As the target dated the run's account, and as this machine dated its lines. */
const WRITTEN = '2026-09-20T10:02:00.000+0000';
const WRITTEN_AT = '2026-09-20T10:02:00.000Z';
const STARTED = '2026-09-20T10:01:50.000Z';
/** When the call it was killed during went, and when the target dated what it wrote. */
const CALL_AT = '2026-09-20T10:02:05.000Z';
const CALL_WRITTEN = '2026-09-20T10:02:06.000+0000';

type Row = Record<string, unknown> & { Id: string };

const rec = (recordId: string, by: string, created: string, extra = {}): Row => ({
  Id: recordId,
  Name: recordId,
  CreatedById: by,
  CreatedDate: created,
  LastModifiedDate: created,
  LastModifiedById: by,
  ...extra,
});

/** The target after the killed run: its account, and the contact of the cut call under it. */
function targetOrg() {
  const rows = new Map<string, Row[]>([
    ['Account', [rec(ACCOUNT, USER, WRITTEN)]],
    ['Contact', [rec(CALL_CONTACT, USER, CALL_WRITTEN, { AccountId: ACCOUNT })]],
  ]);
  const lookups = new Map<string, Record<string, string[]>>([
    ['Contact', { AccountId: ['Account'] }],
  ]);
  const children = new Map([
    ['Account', [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: false }]],
  ]);
  const bin = new Map<string, Row>();
  const session = { viewAllData: true };
  const pick = (row: Row, columns: string): Record<string, unknown> =>
    Object.fromEntries(columns.split(', ').map((c) => [c, row[c]]));
  const query = vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
    const answer = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
    // Read as a user who holds View All Data, unless a test says not.
    if (soql === 'SELECT PermissionsViewAllData FROM UserPermissionAccess') {
      return answer([{ PermissionsViewAllData: session.viewAllData }]);
    }
    const deleted = /^SELECT Id FROM \w+ WHERE Id IN \((.*)\) AND IsDeleted = true$/.exec(soql);
    if (deleted) {
      const wanted = deleted[1].split(', ').map((q) => q.slice(1, -1));
      return answer(
        wanted.filter((x) => options?.scanAll === true && bin.has(x)).map((Id) => ({ Id })),
      );
    }
    const created =
      /^SELECT (.+) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+?)(?: AND Id > '(\w+)')?(?: ORDER BY Id LIMIT \d+)?$/.exec(
        soql,
      );
    if (created) {
      const [, columns, object, user, from, to, after] = created;
      const found = (rows.get(object) ?? []).filter((row) => {
        const at = Date.parse(String(row.CreatedDate));
        return (
          row.CreatedById === user &&
          at >= Date.parse(from) &&
          at <= Date.parse(to) &&
          (!after || row.Id > after)
        );
      });
      if (columns === 'COUNT()') return { totalSize: found.length, done: true, records: [] };
      return answer(found.map((row) => pick(row, columns)));
    }
    const match = /^SELECT (.+) FROM (\w+) WHERE (\w+) IN \((.*)\)(?: LIMIT \d+)?$/.exec(soql);
    if (!match) throw new Error(`unexpected query: ${soql}`);
    const [, columns, object, field, list] = match;
    const wanted = new Set(list.split(', ').map((q) => q.slice(1, -1)));
    const held = [
      ...(rows.get(object) ?? []),
      ...(options?.scanAll ? [...bin.values()].filter((row) => row.object === object) : []),
    ];
    return answer(
      held.filter((row) => wanted.has(String(row[field]))).map((row) => pick(row, columns)),
    );
  });
  const conn = {
    limitInfo: undefined,
    ...compositeOver(query),
    query,
    describe: vi.fn(async (object: string) => ({
      name: object,
      label: object,
      queryable: true,
      deletable: true,
      fields: [
        ...['Id', 'Name', 'CreatedById', 'CreatedDate', 'LastModifiedDate', 'LastModifiedById'].map(
          (name) => ({ name, label: name, type: 'string', nameField: name === 'Name' }),
        ),
        ...Object.entries(lookups.get(object) ?? {}).map(([name, referenceTo]) => ({
          name,
          label: name,
          type: 'reference',
          referenceTo,
        })),
      ],
      childRelationships: children.get(object) ?? [],
    })),
    describeGlobal: vi.fn(async () => ({
      sobjects: [...rows.keys()].map((name) => ({
        name,
        label: name,
        queryable: true,
        createable: true,
        layoutable: true,
      })),
    })),
    soap: {
      getServerTimestamp: vi.fn(async () => ({ timestamp: new Date().toISOString() })),
      getUserInfo: vi.fn(async () => ({ userId: USER })),
    },
    sobject: (object: string) => ({
      destroy: vi.fn(async (ids: string[]) =>
        ids.map((recordId) => {
          const row = (rows.get(object) ?? []).find((r) => r.Id === recordId);
          if (!row) {
            return {
              id: recordId,
              success: false,
              errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'gone' }],
            };
          }
          rows.set(
            object,
            (rows.get(object) ?? []).filter((r) => r.Id !== recordId),
          );
          bin.set(recordId, { ...row, object });
          return { id: recordId, success: true, errors: [] };
        }),
      ),
    }),
  };
  return { conn, rows, session };
}

/** Nothing of the target's automation runs on the run's objects. */
const NO_AUTOMATION = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  unread: [],
} as unknown as ForgeTargetAutomation;

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('the Sync page’s removal of a run killed during a REST call', () => {
  let storage: string;
  let deps: HandlerDeps;
  let handler: SyncRemovalHandler;
  let runs: ReturnType<typeof nodeSyncRunCreations>;
  let org: ReturnType<typeof targetOrg>;
  let config: ConfigStore;

  beforeEach(() => {
    vi.clearAllMocks();
    // The org's clock is this machine's, read at the hour of the removal.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-09-20T12:00:00.000Z') });
    storage = mkdtempSync(join(tmpdir(), 'sandforge-sync-call-'));
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    config = store;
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
    // As a window closed during its call of contacts leaves the run's file:
    // the account answered, the call under way, no end.
    mkdirSync(join(storage, SYNC_RUNS_DIR), { recursive: true });
    writeFileSync(
      join(storage, SYNC_RUNS_DIR, 'run-killed.ndjson'),
      [
        {
          run: {
            runId: 'run-killed',
            configId: 'cfg-1',
            configName: 'Contacts',
            sourceOrgId: 'org-source',
            targetOrgId: TARGET_ORG,
            startedAt: STARTED,
            answersNameJobs: true,
            runUserId: USER,
          },
        },
        { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
        { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
        { sending: { object: 'Contact', rows: 1, at: CALL_AT } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    runs = nodeSyncRunCreations(storage);
    handler = new SyncRemovalHandler(deps, { list: () => [] }, () => false);
    handler.setRunCreations(runs);
    handler.setTargetAutomation({ read: vi.fn(async () => NO_AUTOMATION) });
    org = targetOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.conn as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(storage, { recursive: true, force: true });
  });

  /** Whether the next run of the configuration is refused, as the page's run reads its earlier runs. */
  const nextRun = (inserted = 'Contact') =>
    earlierRunOpenOf(
      {
        list: () => runs.list(),
        pathOf: (runId) => runs.pathOf(runId),
        target: { targetOrgId: TARGET_ORG },
        wayOut: panelWayOut,
      },
      { id: 'cfg-1', sourceOrgId: 'org-source' },
      [{ objectApiName: inserted }],
      new Map(),
    );
  /** What the page was answered of the last removal. */
  const removed = () =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:remove:response')
      .map((message) => message.payload.result as SyncRemovalResult)
      .pop();
  /** The run's file, a head and then `lines`, as a window closed under it leaves it. */
  const runFileOf = (...lines: unknown[]) =>
    writeFileSync(
      join(storage, SYNC_RUNS_DIR, 'run-killed.ndjson'),
      [
        {
          run: {
            runId: 'run-killed',
            configId: 'cfg-1',
            configName: 'Contacts',
            sourceOrgId: 'org-source',
            targetOrgId: TARGET_ORG,
            startedAt: STARTED,
            answersNameJobs: true,
            runUserId: USER,
          },
        },
        ...lines,
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );

  it('settles the call once its sweep left nothing of it in the call’s window, and the next run goes', async () => {
    expect((await nextRun()).refusal).toContain(
      `${runs.pathOf('run-killed')} holds a call of 1 Contact row(s) it stopped during`,
    );

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    // What the call wrote went with the sweep, the run's account with the removal.
    expect(org.rows.get('Contact')).toEqual([]);
    expect(org.rows.get('Account')).toEqual([]);
    expect((await runs.get('run-killed'))?.inFlight).toBeUndefined();
    expect(
      vi
        .mocked(deps.log)
        .mock.calls.map(([line]) => line)
        .join('\n'),
    ).toContain('the call of 1 Contact row(s) the run stopped during is settled');
    expect(await nextRun()).toEqual({});
    expect(removed()).toMatchObject({
      status: 'success',
      inFlightCall: { objectApiName: 'Contact', rows: 1, settled: true },
    });
  });

  it('settles nothing when its sweep fails once its listing was read, what the call wrote still in the org', async () => {
    // Production Guard throws as the sweep asks it: the sweep ends in failure,
    // none of its objects said, and read from them, nothing was left of the
    // call, which was settled with its contact in the org.
    const guard = (deps.infraServices as unknown as { productionGuard: ProductionGuard })
      .productionGuard;
    const check = guard.check.bind(guard);
    vi.spyOn(guard, 'check').mockImplementation(
      (...request: Parameters<ProductionGuard['check']>) => {
        if (request[0].objectName?.includes('Contact') && request[0].recordCount === 1) {
          throw new Error('the guard could not be consulted');
        }
        return check(...request);
      },
    );

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    expect(removed()?.sweep).toMatchObject({ status: 'failure' });
    expect(org.rows.get('Contact')).toHaveLength(1);
    expect(removed()?.inFlightCall).toMatchObject({ settled: false });
    expect(removed()?.inFlightCall?.said).toContain('stays named: the sweep did not go through');
    expect((await runs.get('run-killed'))?.inFlight).toBeDefined();
    expect((await nextRun()).refusal).toContain(
      'holds a call of 1 Contact row(s) it stopped during',
    );
  });

  it('answers partial, the call still named and why, when the rows of a first call tie to nothing of the run', async () => {
    // Killed during its first call: two accounts of it in the target, created
    // by the run's user and tied to nothing the run kept, which no sweep
    // takes. Answered success, the page said nothing more, and the next run
    // of the configuration stayed refused.
    runFileOf({ sending: { object: 'Account', rows: 2, at: CALL_AT } });
    org.rows.set('Account', [
      rec(id('001', 11), USER, CALL_WRITTEN),
      rec(id('001', 12), USER, CALL_WRITTEN),
    ]);
    org.rows.set('Contact', []);

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    const result = removed();
    expect(result?.status).toBe('partial');
    expect(result?.inFlightCall).toMatchObject({
      objectApiName: 'Account',
      rows: 2,
      settled: false,
    });
    expect(result?.inFlightCall?.said).toContain('stays named: 2 Account record(s)');
    expect(org.rows.get('Account')).toHaveLength(2);
    expect((await nextRun('Account')).refusal).toContain('holds a call of 2 Account row(s)');
  });

  /** What the page was answered of the last request for the run's info. */
  const infoAnswered = () =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:removal:info:response')
      .map((message) => message.payload.info as SyncRunRemovalInfo)
      .pop();
  /** The org answering a read of the run's job by its id with `check`. */
  const jobRead = (check: () => Promise<unknown>) =>
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      bulk2: {
        job: () => ({
          check,
          getSuccessfulResults: async () => [],
          abort: async () => undefined,
        }),
      },
    } as never);

  it('gives the page the REST call alone, and of a Bulk API job no line answers, the job and the run’s file', async () => {
    // A job is not settled by a sweep: offered the removal for it, the page
    // was refused, and the run stayed refused for the job.
    runFileOf({
      sending: { object: 'Account', rows: 2, at: CALL_AT, job: '750000000000001AAA' },
    });
    // The org not connected now: the job is not read back, and no state is said.
    vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined);

    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

    const info = infoAnswered();
    expect(info?.inFlight).toBeUndefined();
    expect(info?.jobs).toEqual([{ objectApiName: 'Account', rows: 2, job: '750000000000001AAA' }]);
    expect(info?.runFile).toBe(runs.pathOf('run-killed'));
  });

  it('lists in the confirmation the call’s object the removal’s sweep looks at, and what it takes there', async () => {
    // Listed by the run's own objects alone, the confirmation said one
    // record, and the sweep it ticked deleted three, two of them never listed.
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } },
    );
    org.rows.set('Contact', []);
    org.rows.set('Invoice__c', [
      rec(id('a01', 1), USER, CALL_WRITTEN),
      rec(id('a01', 2), USER, CALL_WRITTEN),
    ]);

    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));
    const listing = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:remove:sweep:response')
      .map((message) => message.payload.listing as ForgeSweepListing)
      .pop();
    await handler.handle(
      buildMsg('sync:remove', { runId: 'run-killed', sweep: true, sweepUntied: true }),
    );

    expect(listing?.looked).toContain('Invoice__c');
    const listed = (listing?.found ?? []).map((found) => [found.objectApiName, found.count]);
    const swept = (removed()?.sweep?.objects ?? []).map((object) => [
      object.objectApiName,
      object.found,
    ]);
    // What the confirmation listed is what the sweep found, and took.
    expect(listed).toEqual([['Invoice__c', 2]]);
    expect(swept).toEqual(listed);
    expect(org.rows.get('Invoice__c')).toEqual([]);
  });

  it('settles by the confirmation’s list a call that broke once out of a run that ended, finding nothing of it, as --sweep-list does', async () => {
    // Read only, the list was no way out on the page: the next run of the
    // configuration stayed refused until all the run created was removed.
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } },
      { broken: { object: 'Invoice__c', rows: 2, at: CALL_AT, brokeAt: CALL_AT } },
      { end: { at: CALL_AT, status: 'partial' } },
    );
    org.rows.set('Contact', []);
    org.rows.set('Invoice__c', []);
    expect((await nextRun('Invoice__c')).refusal).toContain('that broke once it was out');

    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));

    const [answer] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:remove:sweep:response');
    expect(answer?.payload.call).toEqual({
      objectApiName: 'Invoice__c',
      rows: 2,
      settled: true,
      broke: true,
    });
    expect((await runs.get('run-killed'))?.brokenCalls).toBeUndefined();
    expect(await nextRun('Invoice__c')).toEqual({});
    // Nothing deleted: the account the run created is still there.
    expect(org.rows.get('Account')?.map((row) => row.Id)).toEqual([ACCOUNT]);
  });

  it('settles nothing while the org may still be running the call, says from when the list may, and then settles it', async () => {
    // Read a minute after the window closed, the list found nothing of the
    // call, which the org held on a lock: settled, what it wrote a moment
    // later was named nowhere, and copied again by the next run.
    const wrote = org.rows.get('Contact') ?? [];
    org.rows.set('Contact', []);
    vi.setSystemTime(Date.parse('2026-09-20T10:03:05.000Z'));
    const listed = async (): Promise<unknown> => {
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => message as BaseMessage & { payload: { call?: unknown } })
        .find((message) => message.type === 'sync:remove:sweep:response')?.payload.call;
    };

    expect(await listed()).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      retryAt: '2026-09-20T10:12:05Z',
    });
    expect((await runs.get('run-killed'))?.inFlight).toBeDefined();

    // What the call wrote five minutes after it went keeps it named past them.
    org.rows.set(
      'Contact',
      wrote.map((row) => ({ ...row, CreatedDate: '2026-09-20T10:07:05.000+0000' })),
    );
    vi.setSystemTime(Date.parse('2026-09-20T10:12:05.000Z'));
    expect(await listed()).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      unchecked: {
        at: '2026-09-20T10:02:05.000Z',
        runFile: expect.stringContaining('run-killed.ndjson'),
        why: 'handWork',
      },
    });

    org.rows.set('Contact', []);
    expect(await listed()).toEqual({ objectApiName: 'Contact', rows: 1, settled: true });
    expect((await runs.get('run-killed'))?.inFlight).toBeUndefined();
  });

  it('keeps the call named by the sweep and by the list of a user without View All Data, and says who settles it', async () => {
    // Nothing of the call was shown to that user, who may not see it: the
    // list settled the call, and the run's next removals named it no more.
    org.rows.set('Contact', []);
    org.session.viewAllData = false;

    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));

    const listed = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .find((message) => message.type === 'sync:remove:sweep:response');
    expect(listed?.payload.call).toMatchObject({ objectApiName: 'Contact', settled: false });
    expect((await runs.get('run-killed'))?.inFlight).toBeDefined();

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    expect((await runs.get('run-killed'))?.inFlight).toBeDefined();
    const removed = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .find((message) => message.type === 'sync:remove:response');
    expect(removed?.payload.result).toMatchObject({
      status: 'partial',
      inFlightCall: {
        settled: false,
        said: expect.stringContaining('as a user who has View All Data'),
      },
    });
  });

  it('takes the sweep confirmed after its list settled the call, nothing else left of the run, never refused as done already', async () => {
    // The list settles the call as it reads: confirmed right after, the
    // removal answered ALREADY_REMOVED to a person who did as told.
    const refusals = () =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
        )
        .filter((message) => message.type === 'sync:remove:error')
        .map((message) => message.payload.code);
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
    org.rows.set('Contact', []);
    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));
    expect((await runs.get('run-killed'))?.inFlight).toBeUndefined();

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    expect(refusals()).toEqual([]);
    expect(removed()).toMatchObject({ status: 'success', objects: [] });
    expect(removed()?.inFlightCall).toBeUndefined();

    // Without the sweep, there is nothing to take: refused as before.
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
    expect(refusals()).toEqual(['ALREADY_REMOVED']);
  });

  it('settles nothing by its list or its sweep once nothing the run created is left in the org, and gives the card the run’s file and the call’s date', async () => {
    // Dated by this machine's clock alone, the window settled a call whose
    // records were in the org: the person settles it at a word, from the
    // command line, which the card names.
    org.rows.set('Account', []);
    org.rows.set('Contact', []);

    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));
    const [answer] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:remove:sweep:response');
    expect(answer?.payload.call).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      unchecked: { at: CALL_AT, runFile: runs.pathOf('run-killed'), why: 'runGone' },
    });

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    expect(removed()?.inFlightCall).toMatchObject({
      settled: false,
      unchecked: { at: CALL_AT, runFile: runs.pathOf('run-killed') },
    });
    expect((await runs.get('run-killed'))?.inFlight).toMatchObject({ objectApiName: 'Contact' });
    expect((await nextRun()).refusal).toContain('holds a call of 1 Contact row(s)');
  });

  it('says the list, or the sweep, could not read the call’s object, and offers no word for it', async () => {
    // The contact of the call is in the org, under the run's account: settled
    // at a word, the next run wrote it a second time.
    const query = org.conn.query.getMockImplementation();
    org.conn.query.mockImplementation(async (soql: string, options?: { scanAll?: boolean }) => {
      if (/^SELECT (COUNT\(\)|Id,.*) FROM Contact WHERE .*Created/.test(soql))
        throw new Error('QUERY_TIMEOUT: too long');
      if (!query) throw new Error('no answer');
      return query(soql, options);
    });

    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));
    const [answer] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:remove:sweep:response');
    expect(answer?.payload.call).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      why: { code: 'unread', said: expect.stringContaining('QUERY_TIMEOUT: too long') },
    });

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));
    expect(removed()?.inFlightCall).toMatchObject({ settled: false, why: { code: 'unread' } });
    expect(removed()?.inFlightCall).not.toHaveProperty('unchecked');
    expect((await runs.get('run-killed'))?.inFlight).toMatchObject({ objectApiName: 'Contact' });
  });

  it('gives the dating of the run’s records the list’s stop, and raises it once a read of the list failed', async () => {
    // Given none, or never raised, the dating read on after the list was
    // answered, its stop seen by nothing.
    const query = org.conn.query.getMockImplementation();
    org.conn.query.mockImplementation(async (soql: string, options?: { scanAll?: boolean }) => {
      if (!query || soql.startsWith('SELECT Id, CreatedDate FROM Account')) {
        throw new Error('request to the org failed, reason: ECONNRESET');
      }
      return query(soql, options);
    });

    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));

    const stop = vi.mocked(sweepInputOfRun).mock.calls[0]?.[4];
    expect(stop).toBeInstanceOf(AbortSignal);
    expect(stop?.aborted).toBe(true);
    expect(
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => (message as BaseMessage).type),
    ).toContain('sync:remove:sweep:error');
  });

  describe('of a run killed in an upsert whose every record its file names', () => {
    const HELD = [id('003', 11), id('003', 12)];
    /** Its two contacts named as the call went, no answer, and their values given back since. */
    const upsertFile = (): void => {
      runFileOf(
        { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
        { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
        { overwriting: { object: 'Contact', backup: 'sync-gone', ids: HELD, at: CALL_AT } },
        { sending: { object: 'Contact', rows: 2, at: CALL_AT, upsert: true } },
      );
      writeFileSync(
        join(storage, SYNC_RUNS_DIR, 'run-killed.removal.json'),
        JSON.stringify({ version: 1, restoreLeft: [], restoredAt: '2026-09-20T11:00:00.000Z' }),
      );
    };
    const held = (n: number) => rec(HELD[n], id('005', 9), '2026-01-05T08:00:00.000+0000');
    const lastLine = async () => {
      const lines = (await readFile(runs.pathOf('run-killed'), 'utf8')).trim().split('\n');
      return JSON.parse(lines[lines.length - 1]) as unknown;
    };

    it('names the call once one of them is gone, and settles it once its sweep took what the org made anew', async () => {
      // Taken for one that created nothing, the call was named nowhere, the
      // removal said success, and the contact made anew stayed.
      upsertFile();
      org.rows.set('Contact', [held(0), ...(org.rows.get('Contact') ?? [])]);

      await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

      expect(infoAnswered()?.inFlight).toEqual({
        objectApiName: 'Contact',
        rows: 2,
        at: CALL_AT,
        gone: 1,
      });
      expect(await lastLine()).toMatchObject({ callReopened: { object: 'Contact', gone: 1 } });
      expect((await nextRun()).refusal).toContain('holds a call of 2 Contact row(s)');

      await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
      expect(removed()).toMatchObject({
        status: 'partial',
        inFlightCall: { rows: 2, gone: 1, settled: false, unswept: true },
      });

      await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
      const [refusal] = vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
        )
        .filter((message) => message.type === 'sync:remove:error');
      expect(refusal?.payload.message).toContain(
        'The call of 2 Contact row(s) the run stopped during, 1 of the records it wrote over ' +
          'gone since, which the org may have made anew, stays named',
      );
    });

    it('settles that call once the sweep took what the org made anew', async () => {
      upsertFile();
      org.rows.set('Contact', [held(0), ...(org.rows.get('Contact') ?? [])]);

      await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

      expect(removed()).toMatchObject({
        status: 'success',
        inFlightCall: { gone: 1, settled: true },
      });
      expect(org.rows.get('Contact')?.map((row) => row.Id)).toEqual([HELD[0]]);
      expect(await nextRun()).toEqual({});
    });

    it('names none while they are all there, and marks the run’s file, asked nothing the next time', async () => {
      upsertFile();
      org.rows.set('Contact', [held(0), held(1)]);

      await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

      expect(infoAnswered()).toBeDefined();
      expect(infoAnswered()?.inFlight).toBeUndefined();
      expect(await lastLine()).toMatchObject({ callSettled: { object: 'Contact', by: 'found' } });
      org.conn.query.mockClear();
      await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
      expect(org.conn.query).not.toHaveBeenCalled();
      await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
      expect(removed()?.status).toBe('success');
      expect(removed()?.inFlightCall).toBeUndefined();
    });

    it('names the call while the org cannot be asked for them, keeping nothing of it', async () => {
      upsertFile();
      const file = await readFile(runs.pathOf('run-killed'), 'utf8');
      const named = { objectApiName: 'Contact', rows: 2, at: CALL_AT };

      vi.mocked(getJsforceConnection).mockRejectedValueOnce(new Error('ECONNRESET'));
      await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
      expect(infoAnswered()?.inFlight).toEqual(named);
      expect(vi.mocked(deps.log).mock.calls.flat().join('\n')).toContain(
        'the records it wrote over could not be looked for: ECONNRESET',
      );

      vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined);
      await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
      expect(infoAnswered()?.inFlight).toEqual(named);
      expect(await readFile(runs.pathOf('run-killed'), 'utf8')).toBe(file);
    });
  });

  it('says, of a run its file names nothing created of, the call settled at the person’s word, as the command line does', async () => {
    // Said "This run created nothing to remove.", the page hid a call that
    // may have written in the org.
    runFileOf(
      { sending: { object: 'Contact', rows: 3, at: CALL_AT } },
      { broken: { object: 'Contact', rows: 3, at: CALL_AT, brokeAt: CALL_AT } },
      { end: { at: CALL_AT, status: 'failure' } },
      {
        callSettled: {
          object: 'Contact',
          at: CALL_AT,
          by: 'accepted',
          settledAt: '2026-09-20T11:30:00.000Z',
        },
      },
    );

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));

    const [refusal] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:remove:error');
    expect(refusal?.payload).toMatchObject({
      code: 'NOTHING_TO_REMOVE',
      accepted: [{ objectApiName: 'Contact', at: CALL_AT, settledAt: '2026-09-20T11:30:00.000Z' }],
    });
    expect(refusal?.payload.message).toBe(
      "This run's file names nothing it created to delete. A call of Contact, sent 2026-09-20 " +
        '10:02 UTC, was settled as you accepted on 2026-09-20 11:30 UTC: what it may have ' +
        'written is in the org, in no file.',
    );
  });

  it('answers partial, and records it so, while a Bulk API job of the run no line answers stays', async () => {
    // Said success, the removal left the run open for its job, the next run
    // refused for it, as the command line's says partial and ends on 3.
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Contact', rows: 2, at: CALL_AT, job: '750000000000001AAA' } },
    );
    jobRead(async () => {
      throw new Error('NOT_FOUND: The requested resource does not exist');
    });

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));

    expect(org.rows.get('Account')).toEqual([]);
    expect(removed()?.status).toBe('partial');
    expect(new AuditTrailStore(config).list().entries).toEqual([
      expect.objectContaining({ action: 'cleanup_delete', module: 'sync', outcome: 'partial' }),
    ]);
    expect((await nextRun()).refusal).toContain('holds a Bulk API job of 2 Contact row(s)');
  });

  it('never says created nothing, nor removed already, a run whose Bulk API job still runs, and takes what it wrote once it has ended', async () => {
    // Killed during its first job, the run was said to have created nothing
    // while the org wrote on; and removed already, once its records had gone.
    const JOB = '750000000000001AAA';
    const refusal = () =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => message as BaseMessage & { payload: { code: string } })
        .filter((message) => message.type === 'sync:remove:error')
        .pop()?.payload;
    const inJob = { sending: { object: 'Contact', rows: 2100, at: CALL_AT, job: JOB } };
    const named = {
      code: 'JOB_UNDERWAY',
      message:
        `Bulk API job ${JOB}, of 2100 Contact row(s), has not ended in the org: start the removal ` +
        'of the run again once it has, which deletes what it wrote. Nothing was deleted.',
      // For the page, which says it in its language.
      jobsRunning: [{ jobId: JOB, objectApiName: 'Contact', rows: 2100 }],
    };
    let ended = false;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      bulk2: {
        job: () => ({
          check: async () => ({ id: JOB, state: ended ? 'JobComplete' : 'InProgress' }),
          getSuccessfulResults: async () => [{ sf__Id: CALL_CONTACT, sf__Created: 'true' }],
          abort: async () => undefined,
        }),
      },
    } as never);
    runFileOf(inJob);

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
    expect(refusal()).toMatchObject(named);

    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      inJob,
    );
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
    expect(removed()?.status).toBe('partial');
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
    expect(refusal()).toMatchObject(named);

    ended = true;
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));

    expect(removed()?.status).toBe('success');
    expect(org.rows.get('Contact')?.map((row) => row.Id)).not.toContain(CALL_CONTACT);
  });

  it('refuses the next run for a Bulk API job a run that ended never read back, until its removal has', async () => {
    // Only a run that stopped was read for its jobs: one the network cut as it
    // read a job ended in failure, and the next copied the job's rows again.
    runFileOf(
      { sending: { object: 'Contact', rows: 1, at: CALL_AT, job: '750000000000001AAA' } },
      { end: { at: CALL_AT, status: 'failure' } },
    );
    expect((await nextRun()).refusal).toContain('ended before all it wrote could be read back');
    // An object that job writes nothing of is another matter.
    expect((await nextRun('Account')).refusal).toBeUndefined();
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      bulk2: {
        job: () => ({
          check: async () => ({ id: '750000000000001AAA', state: 'JobComplete' }),
          getSuccessfulResults: async () => [{ sf__Id: CALL_CONTACT, sf__Created: 'true' }],
          abort: async () => undefined,
        }),
      },
    } as never);

    // Its card reads the job back: the contact is the run's, and no pair names it.
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect((await nextRun()).refusal).toContain('holds 1 Contact record(s) it created');

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    expect(removed()?.status).toBe('success');
    expect(org.rows.get('Contact')?.map((row) => row.Id)).not.toContain(CALL_CONTACT);
    expect(await nextRun()).toEqual({});
  });

  it('offers the removal of a run whose call broke once out, ended since, naming the call', async () => {
    // Named by the call under way of a run with no end alone, the call was
    // forgotten once the run ended, and the card offered nothing for it.
    runFileOf(
      { sending: { object: 'Contact', rows: 2, at: CALL_AT } },
      { broken: { object: 'Contact', rows: 2, at: CALL_AT, brokeAt: CALL_AT } },
      { object: 'Contact', created: [], at: CALL_AT },
      { end: { at: CALL_AT, status: 'partial' } },
    );

    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

    expect(infoAnswered()?.inFlight).toEqual({
      objectApiName: 'Contact',
      rows: 2,
      at: CALL_AT,
      broke: true,
    });
    // Listed though it created nothing and ended: the call alone is left.
    await handler.handle(buildMsg('sync:removal:list', {}));
    const [listed] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:removal:list:response')
      .map((message) => message.payload.runs as SyncRunRemovalInfo[]);
    expect(listed.map((run) => run.runId)).toEqual(['run-killed']);
  });

  it('says of a job still running in the org that it runs, and of one the org cannot say, that it is unread', async () => {
    // Given the command line's removal for a job still running, the person
    // was refused by it: the card is told which the job is.
    runFileOf({
      sending: { object: 'Account', rows: 2, at: CALL_AT, job: '750000000000001AAA' },
    });
    jobRead(async () => ({ id: '750000000000001AAA', state: 'InProgress' }));

    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

    expect(infoAnswered()?.jobs).toEqual([
      { objectApiName: 'Account', rows: 2, job: '750000000000001AAA', state: 'running' },
    ]);

    jobRead(async () => {
      throw new Error('NOT_FOUND: The requested resource does not exist');
    });
    await handler.handle(buildMsg('sync:removal:list', {}));

    const [listed] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:removal:list:response')
      .map((message) => message.payload.runs as SyncRunRemovalInfo[])
      .pop()!;
    expect(listed.jobs).toEqual([
      { objectApiName: 'Account', rows: 2, job: '750000000000001AAA', state: 'unread' },
    ]);
  });

  it('tells the page a call that broke once out of a run that ended as one that broke, never as one the run stopped during', async () => {
    // Told the object and the rows alone, the card said "the call the run
    // stopped during" of a run that had ended, its call broken.
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Contact', rows: 1, at: CALL_AT } },
      { broken: { object: 'Contact', rows: 1, at: CALL_AT, brokeAt: CALL_AT } },
      { end: { at: CALL_AT, status: 'partial' } },
    );
    const answered = (type: string) =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(
          ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
        )
        .filter((message) => message.type === type)
        .pop()?.payload;

    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect(infoAnswered()?.inFlight).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      at: CALL_AT,
      broke: true,
    });

    await handler.handle(buildMsg('sync:remove:sweep', { runId: 'run-killed' }));
    // The contact the call wrote is in its window: the list leaves it named.
    expect(answered('sync:remove:sweep:response')?.call).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      broke: true,
    });

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
    expect(removed()?.inFlightCall).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      said: '',
      unswept: true,
      broke: true,
    });
    const logged = vi
      .mocked(deps.log)
      .mock.calls.map(([line]) => line)
      .join('\n');
    expect(logged).toContain(
      'the call of 1 Contact row(s) that broke once it was out, and no sweep',
    );
    expect(logged).not.toContain('stopped during a call');

    // Asked again without the sweep, what is left is the call alone.
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));
    const refused = String(answered('sync:remove:error')?.message);
    expect(refused).toContain(
      'The call of 1 Contact row(s) that broke once it was out stays named: run the removal again',
    );
    expect(refused).not.toContain('stopped during');

    // Swept, the line of the call that stays named is the one that broke.
    org.rows.set('Contact', [rec(CALL_CONTACT, USER, CALL_WRITTEN)]);
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));
    expect(removed()?.inFlightCall).toMatchObject({ settled: false, broke: true });
    expect(removed()?.inFlightCall?.said).toContain(
      'the call of 1 Contact row(s) that broke once it was out stays named',
    );
  });

  it('tells the page no broke of a call the run stopped during', async () => {
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect(infoAnswered()?.inFlight).toEqual({ objectApiName: 'Contact', rows: 1, at: CALL_AT });

    org.rows.set('Contact', []);
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));
    expect(removed()?.inFlightCall).not.toHaveProperty('broke');
  });

  it('says what takes what the call left by the boxes of the page’s confirmation, never by the command line’s flags', async () => {
    // Shown on the card as the host said it, the line sent the person to
    // --sweep-untied and --sweep-list, which the page does not take.
    runFileOf({ sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } });
    org.rows.set('Account', []);
    org.rows.set('Contact', []);
    org.rows.set('Invoice__c', [
      rec(id('a01', 11), USER, CALL_WRITTEN),
      rec(id('a01', 12), USER, CALL_WRITTEN),
    ]);

    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    const said = removed()?.inFlightCall?.said ?? '';
    expect(said).toContain(
      "2 tied to nothing, which the removal's sweep with its box for what is tied to nothing " +
        "ticked deletes unless hand work is seen; the sweep's list in the removal's confirmation " +
        'lists them',
    );
    expect(said).not.toMatch(/--sweep/);
    // Nor a label of the page in English, which the other languages do not show.
    expect(said).not.toContain('“');
  });

  it('says, before any button, that a run into a production org naming its call alone cannot be swept, with the run’s file for the command line', async () => {
    // Judged as an update of nothing, the run was offered its removal: the
    // sweep, its one write, was then refused by Production Guard, and the
    // card sent the person to delete by hand in production.
    runFileOf({ sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } });
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Production',
      alias: 'PROD',
      metadata: { edition: 'Enterprise Edition' },
    } as never);

    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

    expect(infoAnswered()).toMatchObject({
      inFlight: { objectApiName: 'Invoice__c', rows: 2 },
      runFile: runs.pathOf('run-killed'),
      refusal: {
        code: 'GUARD_BLOCKED',
        message: `Deleting records is not allowed in the production org ${TARGET_ORG}.`,
      },
    });
    // Nothing was asked of the org to say it.
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('says that a run into a production org gives back what it wrote over, but that the sweep of its call is refused there', async () => {
    // Judged by the values it gives back alone, the removal was offered with
    // its sweep ticked: the sweep was refused and the call stayed named.
    config.set('backup:bk-1', { timestamp: new Date().toISOString() });
    runFileOf(
      { overwriting: { object: 'Account', backup: 'bk-1', ids: [ACCOUNT], at: WRITTEN_AT } },
      { overwrote: { object: 'Account', notWritten: [], at: WRITTEN_AT } },
      { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } },
    );

    // A sandbox takes the sweep: nothing said.
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect(infoAnswered()?.putBack).toEqual([{ objectApiName: 'Account', count: 1 }]);
    expect(infoAnswered()).not.toHaveProperty('sweepRefused');

    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Production',
      alias: 'PROD',
      metadata: { edition: 'Enterprise Edition' },
    } as never);
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

    expect(infoAnswered()).toMatchObject({
      inFlight: { objectApiName: 'Invoice__c', rows: 2 },
      runFile: runs.pathOf('run-killed'),
      sweepRefused: true,
    });
    expect(infoAnswered()).not.toHaveProperty('refusal');
  });

  it('tells the page a run whose user nothing tells, kept nowhere, created nothing and wrote over nothing, and no other', async () => {
    // Offered the list for its call in a production org, the card sent the
    // person to a listing that refuses for want of a user, and to a word it
    // never named.
    const head = (runUserId?: string) => ({
      run: {
        runId: 'run-killed',
        configId: 'cfg-1',
        configName: 'Contacts',
        sourceOrgId: 'org-source',
        targetOrgId: TARGET_ORG,
        startedAt: STARTED,
        answersNameJobs: true,
        ...(runUserId ? { runUserId } : {}),
      },
    });
    const write = (...lines: unknown[]) =>
      writeFileSync(
        join(storage, SYNC_RUNS_DIR, 'run-killed.ndjson'),
        lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
      );

    write(head(), { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } });
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect(infoAnswered()).toMatchObject({
      inFlight: { objectApiName: 'Invoice__c', rows: 2, at: CALL_AT },
      userUntold: true,
    });

    // Its user kept, or told by the records it created: none of it.
    write(head(USER), { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } });
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect(infoAnswered()).not.toHaveProperty('userUntold');
    write(
      head(),
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } },
    );
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect(infoAnswered()).not.toHaveProperty('userUntold');
    // Told by the records it wrote over, to a list that reads who last modified them.
    write(
      head(),
      { overwriting: { object: 'Account', backup: 'bk-1', ids: [ACCOUNT], at: WRITTEN_AT } },
      { overwrote: { object: 'Account', notWritten: [], at: WRITTEN_AT } },
      { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } },
    );
    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));
    expect(infoAnswered()?.inFlight).toMatchObject({ objectApiName: 'Invoice__c' });
    expect(infoAnswered()).not.toHaveProperty('userUntold');
  });

  it('never tells the page the user untold of a run with a Bulk API job unanswered, whose word the command line refuses where no removal goes', async () => {
    // Told so, the card named --accept-unread-call to a run a production org
    // refused it for: the job is read back by a removal alone.
    writeFileSync(
      join(storage, SYNC_RUNS_DIR, 'run-killed.ndjson'),
      [
        {
          run: {
            runId: 'run-killed',
            configId: 'cfg-1',
            configName: 'Contacts',
            sourceOrgId: 'org-source',
            targetOrgId: TARGET_ORG,
            startedAt: STARTED,
            answersNameJobs: true,
          },
        },
        { sending: { object: 'Account', rows: 2, at: WRITTEN_AT, job: '750000000000001AAA' } },
        { sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } },
        { broken: { object: 'Invoice__c', rows: 2, at: CALL_AT, brokeAt: CALL_AT } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    // The org not connected now: the job is not read back.
    vi.mocked(deps.orgManager.getOrg).mockReturnValue(undefined);

    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

    expect(infoAnswered()?.inFlight).toMatchObject({ objectApiName: 'Invoice__c' });
    expect(infoAnswered()?.jobs).toHaveLength(1);
    expect(infoAnswered()).not.toHaveProperty('userUntold');
  });

  it('offers the removal of a run naming its call alone into a sandbox, as before', async () => {
    runFileOf({ sending: { object: 'Invoice__c', rows: 2, at: CALL_AT } });

    await handler.handle(buildMsg('sync:removal:info', { runId: 'run-killed' }));

    expect(infoAnswered()?.refusal).toBeUndefined();
    expect(infoAnswered()?.runFile).toBe(runs.pathOf('run-killed'));
  });

  it('answers partial, the call named unswept, and the next run refused, after a removal asked without the sweep', async () => {
    // Answered success with nothing of the call, the card said nothing more,
    // and the next run of the configuration stayed refused for it.
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));

    expect(org.rows.get('Contact')?.map((row) => row.Id)).toEqual([CALL_CONTACT]);
    expect((await runs.get('run-killed'))?.inFlight).toMatchObject({ objectApiName: 'Contact' });
    expect((await nextRun()).refusal).toContain('holds a call of 1 Contact row(s)');
    expect(removed()).toMatchObject({
      status: 'partial',
      inFlightCall: { objectApiName: 'Contact', rows: 1, settled: false, unswept: true },
    });
    expect(removed()?.sweep).toBeUndefined();
    // Recorded as the command line's removal records it.
    expect(new AuditTrailStore(config).list().entries).toEqual([
      expect.objectContaining({ action: 'cleanup_delete', module: 'sync', outcome: 'partial' }),
    ]);

    // Asked again without it, what is left is the call alone: it is named.
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed' }));

    const [refused] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'sync:remove:error');
    expect(String(refused?.payload.message)).toContain(
      'The call of 1 Contact row(s) the run stopped during stays named',
    );

    // Asked again with its sweep, the removal settles the call.
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(buildMsg('sync:remove', { runId: 'run-killed', sweep: true }));

    expect(org.rows.get('Contact')).toEqual([]);
    expect(await nextRun()).toEqual({});
  });
});
