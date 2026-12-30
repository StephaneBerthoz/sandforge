/**
 * The Seed page's removal of a seed a closed window stopped during a REST
 * call: its file names none of the call's records, and the org may hold them.
 * The removal says `partial` while the call stays named, names the call on
 * the card, and its sweep settles it once it finds nothing of it left in the
 * call's window, as the Sync page's and the command line's do. Said
 * `success`, the page read as if the seed were taken back whole.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  SeedRemovalResult,
  SeedRunRemovalInfo,
} from '@sandforge/shared';

import { SeedRemovalHandler } from './SeedRemovalHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { SEED_RUNS_DIR, nodeSeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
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

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET_ORG = 'org-dev';
const USER = id('005', 1);
const ACCOUNT = id('001', 1);
/** The contact the cut call wrote: in the target, its id never given back to the seed. */
const CALL_CONTACT = id('003', 1);
const JOB = '750000000000001AAA';

/** As the target dated the seed's account, and as this machine dated its lines. */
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

/** The target after the killed seed: its account, and the contact of the cut call under it. */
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

/** Nothing of the target's automation runs on the seed's objects. */
const NO_AUTOMATION = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  unread: [],
} as unknown as ForgeTargetAutomation;

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}-${Math.random().toString(36).slice(2)}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('the Seed page’s removal of a seed killed during a REST call', () => {
  let storage: string;
  let deps: HandlerDeps;
  let handler: SeedRemovalHandler;
  let runs: ReturnType<typeof nodeSeedRunCreations>;
  let org: ReturnType<typeof targetOrg>;
  let config: ConfigStore;

  /** The seed's file, a head and then `lines`, as a window closed under it leaves it. */
  const runFileOf = (...lines: unknown[]) =>
    writeFileSync(
      join(storage, SEED_RUNS_DIR, 'seed-killed.ndjson'),
      [
        {
          run: {
            runId: 'seed-killed',
            configId: 'sandforge-seed',
            configName: 'sandforge-seed',
            sourceOrgId: TARGET_ORG,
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

  beforeEach(() => {
    vi.clearAllMocks();
    // The org's clock is this machine's, read at the hour of the removal.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-09-20T12:00:00.000Z') });
    storage = mkdtempSync(join(tmpdir(), 'sandforge-seed-call-'));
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
    // As a window closed during its call of contacts leaves the seed's file:
    // the account answered, the call under way, no end.
    mkdirSync(join(storage, SEED_RUNS_DIR), { recursive: true });
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Contact', rows: 1, at: CALL_AT } },
    );
    runs = nodeSeedRunCreations(storage);
    handler = new SeedRemovalHandler(deps);
    handler.setRunCreations(runs);
    handler.setTargetAutomation({ read: vi.fn(async () => NO_AUTOMATION) });
    org = targetOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.conn as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(storage, { recursive: true, force: true });
  });

  const posted = (type: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === type)
      .map((message) => message.payload);
  /** What the page was answered of the last removal. */
  const removed = () => posted('seed:remove:response').pop()?.result as SeedRemovalResult;
  /** What the page was answered of the last read of the seed. */
  const infoAnswered = () =>
    posted('seed:removal:info:response').pop()?.info as SeedRunRemovalInfo | undefined;
  const audited = () => new AuditTrailStore(config).list().entries;

  it('answers partial, the call named as no sweep looked through its window, once every record its file names is gone', async () => {
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));

    // The account went; the contact of the call is in the org still.
    expect(org.rows.get('Account')).toEqual([]);
    expect(org.rows.get('Contact')).toHaveLength(1);
    expect(removed()).toMatchObject({
      status: 'partial',
      inFlightCall: {
        objectApiName: 'Contact',
        rows: 1,
        settled: false,
        said: '',
        unswept: true,
      },
    });
    expect(audited()).toEqual([
      expect.objectContaining({ action: 'cleanup_delete', module: 'seed', outcome: 'partial' }),
    ]);
  });

  it('takes a second removal with the sweep when only the call is left, and settles the call it finds nothing of', async () => {
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));
    // Its card still offers the removal: the call is named, no record is left.
    await handler.handle(buildMsg('seed:removal:info', { runId: 'seed-killed' }));
    expect(infoAnswered()).toMatchObject({
      left: [],
      inFlight: { objectApiName: 'Contact', rows: 1 },
      runFile: runs.pathOf('seed-killed'),
    });
    expect(infoAnswered()?.refusal).toBeUndefined();

    // Without the sweep: refused, and told what settles the call.
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));
    const [refusal] = posted('seed:remove:error');
    expect(refusal).toMatchObject({
      code: 'ALREADY_REMOVED',
      removedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      call: { objectApiName: 'Contact', rows: 1 },
    });
    expect(refusal?.message).toContain(
      'The call of 1 Contact row(s) the run stopped during stays named: run the removal again ' +
        'with the sweep ticked',
    );

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed', sweep: true }));

    expect(org.rows.get('Contact')).toEqual([]);
    expect(removed()).toMatchObject({
      status: 'success',
      inFlightCall: { objectApiName: 'Contact', rows: 1, settled: true },
    });
    expect((await runs.get('seed-killed'))?.inFlight).toBeUndefined();
  });

  it('gives the card, of a seed into a production org naming its call alone, the date and the file the command line settles it with', async () => {
    // Said refused and no more, the call had no way out of the page.
    runFileOf({ sending: { object: 'Contact', rows: 2, at: CALL_AT } });
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Production',
      alias: 'PROD',
      metadata: { edition: 'Enterprise Edition' },
    } as never);

    await handler.handle(buildMsg('seed:removal:info', { runId: 'seed-killed' }));

    expect(infoAnswered()).toMatchObject({
      inFlight: { objectApiName: 'Contact', rows: 2, at: CALL_AT },
      runFile: runs.pathOf('seed-killed'),
      refusal: { code: 'GUARD_BLOCKED' },
    });
    // Its user is kept: the list can look for what that user created.
    expect(infoAnswered()).not.toHaveProperty('userUntold');
    expect(getJsforceConnection).not.toHaveBeenCalled();

    // Kept nowhere, and no record of the seed tells it: the word alone settles it.
    writeFileSync(
      join(storage, SEED_RUNS_DIR, 'seed-killed.ndjson'),
      [
        {
          run: {
            runId: 'seed-killed',
            configId: 'sandforge-seed',
            configName: 'sandforge-seed',
            sourceOrgId: TARGET_ORG,
            targetOrgId: TARGET_ORG,
            startedAt: STARTED,
            answersNameJobs: true,
          },
        },
        { sending: { object: 'Contact', rows: 2, at: CALL_AT } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    await handler.handle(buildMsg('seed:removal:info', { runId: 'seed-killed' }));
    expect(infoAnswered()).toMatchObject({ userUntold: true });
  });

  it('settles the call in one removal with the sweep, the contact it wrote swept with the seed', async () => {
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed', sweep: true }));

    expect(org.rows.get('Contact')).toEqual([]);
    expect(org.rows.get('Account')).toEqual([]);
    expect(removed()).toMatchObject({
      status: 'success',
      inFlightCall: { objectApiName: 'Contact', rows: 1, settled: true },
    });
    expect(
      vi
        .mocked(deps.log)
        .mock.calls.map(([line]) => line)
        .join('\n'),
    ).toContain('the call of 1 Contact row(s) the run stopped during is settled');
  });

  it('answers partial, the call still named and why, when the rows of a first call tie to nothing of the seed', async () => {
    runFileOf({ sending: { object: 'Account', rows: 2, at: CALL_AT } });
    org.rows.set('Account', [
      rec(id('001', 11), USER, CALL_WRITTEN),
      rec(id('001', 12), USER, CALL_WRITTEN),
    ]);
    org.rows.set('Contact', []);

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed', sweep: true }));

    expect(removed()?.status).toBe('partial');
    expect(removed()?.inFlightCall).toMatchObject({
      objectApiName: 'Account',
      rows: 2,
      settled: false,
    });
    expect(removed()?.inFlightCall?.said).toContain('stays named: 2 Account record(s)');
    expect(org.rows.get('Account')).toHaveLength(2);
  });

  it('leaves to delete by hand, and counts, the accounts of an import’s last call, once those its file names are gone', async () => {
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Account', rows: 2, at: CALL_AT } },
    );
    org.rows.set('Account', [
      rec(ACCOUNT, USER, WRITTEN),
      rec(id('001', 11), USER, CALL_WRITTEN),
      rec(id('001', 12), USER, CALL_WRITTEN),
    ]);
    org.rows.set('Contact', []);

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed', sweep: true }));

    expect(org.rows.get('Account')?.map((row) => row.Id)).toEqual([id('001', 11), id('001', 12)]);
    expect(removed()).toMatchObject({
      status: 'partial',
      inFlightCall: { objectApiName: 'Account', rows: 2, settled: false },
    });
    expect(removed()?.inFlightCall?.said).toContain(
      '2 the call or a person made, which no sweep deletes, created from ',
    );
    // Someone's work, perhaps: looked at, and the word settles the call.
    expect(removed()?.inFlightCall).toMatchObject({
      said: expect.stringContaining(
        'delete there only what you know the call wrote; once you have, ',
      ),
      unchecked: { why: 'handWork', runFile: expect.stringContaining('seed-killed') },
    });
    // What the page words in its language: the line above is the log's.
    expect(removed()?.inFlightCall?.why).toMatchObject({
      code: 'left',
      left: { tied: 0, late: 0, untied: 0, handWork: 2, kept: 0 },
      window: { from: expect.any(String), to: expect.any(String) },
    });
    // Its call sent two: neither is said to be a person's work.
    expect(removed()?.sweep?.handWork).toEqual([
      { objectApiName: 'Account', count: 2, ofCalls: 2 },
    ]);
  });

  it('settles by the confirmation’s list a call that broke once out, finding nothing of it, deleting nothing', async () => {
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Contact', rows: 2, at: CALL_AT } },
      { broken: { object: 'Contact', rows: 2, at: CALL_AT, brokeAt: CALL_AT } },
      { end: { at: CALL_AT, status: 'partial' } },
    );
    org.rows.set('Contact', []);

    await handler.handle(buildMsg('seed:remove:sweep', { runId: 'seed-killed' }));

    expect(posted('seed:remove:sweep:response')[0]?.call).toEqual({
      objectApiName: 'Contact',
      rows: 2,
      settled: true,
      broke: true,
    });
    expect((await runs.get('seed-killed'))?.brokenCalls).toBeUndefined();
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
      await handler.handle(buildMsg('seed:remove:sweep', { runId: 'seed-killed' }));
      return vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => message as BaseMessage & { payload: { call?: unknown } })
        .find((message) => message.type === 'seed:remove:sweep:response')?.payload.call;
    };

    expect(await listed()).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      retryAt: '2026-09-20T10:12:05Z',
    });
    expect((await runs.get('seed-killed'))?.inFlight).toBeDefined();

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
        runFile: expect.stringContaining('seed-killed.ndjson'),
        why: 'handWork',
      },
    });

    org.rows.set('Contact', []);
    expect(await listed()).toEqual({ objectApiName: 'Contact', rows: 1, settled: true });
    expect((await runs.get('seed-killed'))?.inFlight).toBeUndefined();
  });

  it('says the list, or the sweep, could not read the call’s object, and offers no word for it', async () => {
    // The contact of the call is in the org, under the run's account: settled
    // at a word, the next run wrote it a second time.
    const query = org.conn.query.getMockImplementation();
    org.conn.query.mockImplementation(async (soql: string, options?: { scanAll?: boolean }) => {
      if (soql.startsWith('SELECT COUNT() FROM Contact'))
        throw new Error('QUERY_TIMEOUT: too long');
      if (!query) throw new Error('no answer');
      return query(soql, options);
    });

    await handler.handle(buildMsg('seed:remove:sweep', { runId: 'seed-killed' }));
    const [answer] = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === 'seed:remove:sweep:response');
    expect(answer?.payload.call).toEqual({
      objectApiName: 'Contact',
      rows: 1,
      settled: false,
      why: { code: 'unread', said: expect.stringContaining('QUERY_TIMEOUT: too long') },
    });

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed', sweep: true }));
    expect(removed()?.inFlightCall).toMatchObject({ settled: false, why: { code: 'unread' } });
    expect(removed()?.inFlightCall).not.toHaveProperty('unchecked');
    expect((await runs.get('seed-killed'))?.inFlight).toMatchObject({ objectApiName: 'Contact' });
  });

  it('keeps the call named by the sweep and by the list of a user without View All Data, and says who settles it', async () => {
    org.rows.set('Contact', []);
    org.session.viewAllData = false;

    await handler.handle(buildMsg('seed:remove:sweep', { runId: 'seed-killed' }));
    expect(posted('seed:remove:sweep:response')[0]?.call).toMatchObject({ settled: false });

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed', sweep: true }));
    expect(removed()).toMatchObject({
      status: 'partial',
      inFlightCall: {
        settled: false,
        said: expect.stringContaining('as a user who has View All Data'),
      },
    });
    expect((await runs.get('seed-killed'))?.inFlight).toBeDefined();
  });

  it('takes the sweep confirmed after its list settled the call, nothing else left of the seed, never refused as done already', async () => {
    // The list settles the call as it reads: confirmed right after, the
    // removal answered ALREADY_REMOVED to a person who did as told.
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));
    org.rows.set('Contact', []);
    await handler.handle(buildMsg('seed:remove:sweep', { runId: 'seed-killed' }));
    expect(posted('seed:remove:sweep:response')[0]?.call).toMatchObject({ settled: true });

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed', sweep: true }));

    expect(posted('seed:remove:error')).toEqual([]);
    expect(removed()).toMatchObject({ status: 'success', objects: [] });
    expect(removed()?.inFlightCall).toBeUndefined();

    // Without the sweep, there is nothing to take: refused as before.
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));
    expect(posted('seed:remove:error')).toMatchObject([{ code: 'ALREADY_REMOVED' }]);
  });

  it('answers partial while a Bulk API job of the seed no line answers stays, and gives the card the job and the seed’s file', async () => {
    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      { sending: { object: 'Contact', rows: 2, at: CALL_AT, job: JOB } },
    );
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      bulk2: {
        job: () => ({
          check: async () => {
            throw new Error('NOT_FOUND: The requested resource does not exist');
          },
          getSuccessfulResults: async () => [],
          abort: async () => undefined,
        }),
      },
    } as never);

    await handler.handle(buildMsg('seed:removal:info', { runId: 'seed-killed' }));
    expect(infoAnswered()).toMatchObject({
      inFlight: { objectApiName: 'Contact', rows: 2, job: true },
      jobs: [{ objectApiName: 'Contact', rows: 2, job: JOB, state: 'unread' }],
      runFile: runs.pathOf('seed-killed'),
    });

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));

    expect(org.rows.get('Account')).toEqual([]);
    expect(removed()?.status).toBe('partial');
    expect(removed()?.inFlightCall).toBeUndefined();
    expect(audited()).toEqual([
      expect.objectContaining({ action: 'cleanup_delete', module: 'seed', outcome: 'partial' }),
    ]);
  });

  it('never says created nothing, nor removed already, a run whose Bulk API job still runs, and takes what it wrote once it has ended', async () => {
    // Killed during its first job, the run was said to have created nothing
    // while the org wrote on; and removed already, once its records had gone.
    const refusal = () =>
      vi
        .mocked(deps.broker.postToWebview)
        .mock.calls.map(([message]) => message as BaseMessage & { payload: { code: string } })
        .filter((message) => message.type === 'seed:remove:error')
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

    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));
    expect(refusal()).toMatchObject(named);

    runFileOf(
      { sending: { object: 'Account', rows: 1, at: WRITTEN_AT } },
      { object: 'Account', created: [ACCOUNT], at: WRITTEN_AT },
      inJob,
    );
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));
    expect(removed()?.status).toBe('partial');
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));
    expect(refusal()).toMatchObject(named);

    ended = true;
    await handler.handle(buildMsg('seed:remove', { runId: 'seed-killed' }));

    expect(removed()?.status).toBe('success');
    expect(org.rows.get('Contact')?.map((row) => row.Id)).not.toContain(CALL_CONTACT);
  });
});
