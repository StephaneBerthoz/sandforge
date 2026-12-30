/**
 * A clone from another org its own file stopped: the disk filled up as its
 * first call of contacts was out, so the file names the accounts and that
 * call, and not the contacts it created. The results name no run to take back
 * from, and the page sends the person to History: the clone has to be there,
 * and its removal with the sweep has to take the contacts its file lacks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  SeedRemovalResult,
  SeedRunRemovalInfo,
} from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import { SeedRemovalHandler } from './SeedRemovalHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  SEED_RUNS_DIR,
  SeedRunCreations,
  nodeSeedRunCreations,
} from '../../modules/seed/SeedRunCreations.js';
import { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { tiedTargetOrg, type TiedTargetOrg } from '../../test/tiedTargetOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));
/** The source's rows, as the clone reads them. */
const SOURCE: Readonly<Record<string, Array<Record<string, unknown>>>> = {
  Account: [1, 2].map((n) => ({ Id: `001${String(n).padStart(12, '0')}SRC`, Name: `Acme ${n}` })),
  Contact: [1, 2, 3, 4].map((n) => ({
    Id: `003${String(n).padStart(12, '0')}SRC`,
    Name: `Doe ${n}`,
    AccountId: `001${String(n > 2 ? 2 : 1).padStart(12, '0')}SRC`,
  })),
  Event: [{ Id: '00U000000000001SRC', Subject: 'Visit', WhoId: '003000000000001SRC' }],
  EventRelation: [
    {
      Id: '0RE000000000001SRC',
      EventId: '00U000000000001SRC',
      RelationId: '003000000000002SRC',
      IsWhat: false,
    },
  ],
};
/** The ids the target gives the records of each object, by key prefix. */
const PREFIXES: Readonly<Record<string, string>> = { Account: '001', Contact: '003', Event: '00U' };
vi.mock('../../modules/seed/CloneRecordFetcher.js', () => ({
  CloneRecordFetcher: vi.fn().mockImplementation(function () {
    return {
      describe: (conn: { describe: (name: string) => Promise<unknown> }, name: string) =>
        conn.describe(name),
      countRecords: async (_conn: unknown, name: string) => SOURCE[name].length,
      fetchSample: async () => [],
      fetchColumns: async () => [],
      fetchRecords: async (_conn: unknown, name: string) => SOURCE[name].map((row) => ({ ...row })),
    };
  }),
}));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** The id the clone runs under: its request's. */
const OPERATION_ID = 'msg-seed:clone:execute';
const PER_CALL = 2;
const USER = '005000000000001AAA';
/** The fields the clone may write. */
const WRITTEN = ['Name', 'AccountId', 'Subject', 'WhoId', 'EventId', 'RelationId'];
const NO_AUTOMATION: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact', 'Event', 'EventRelation'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 1,
};

function buildMsg(type: string, payload: unknown): InboundRequest {
  return inboundRequest({ id: `msg-${type}`, type, timestamp: Date.now(), payload } as BaseMessage);
}

describe('a clone from another org its own file stopped', () => {
  let storage: string;
  let deps: HandlerDeps;
  let org: TiedTargetOrg;
  /** Whether the disk takes no more lines, and whether it fills up as the contacts go. */
  let full: boolean;
  let fillsUp: boolean;

  const posted = (type: string) =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: Record<string, unknown> })
      .filter((message) => message.type === type)
      .map((message) => message.payload);

  /** The store of the extension, over the disk of {@link full}. */
  const runsOnTheDisk = (): SeedRunCreations =>
    new SeedRunCreations(
      new SyncRunCreations({
        storagePath: storage,
        runsDir: SEED_RUNS_DIR,
        readFile: (path) => readFile(path, 'utf8'),
        writeFile: (path, content) => writeFile(path, content, 'utf8'),
        appendFile: async (path, content) => {
          if (full) throw new Error('ENOSPC: no space left on device, write');
          await appendFile(path, content, 'utf8');
        },
        rename: (from, to) => rename(from, to),
        mkdir: async (path) => {
          await mkdir(path, { recursive: true });
        },
        rm: (path) => rm(path, { force: true }),
        listFiles: async (path) =>
          Promise.all(
            (await readdir(path)).map(async (name) => ({
              name,
              size: (await stat(join(path, name))).size,
            })),
          ),
      }),
    );

  /** The target, whose contacts hang from their accounts, and which takes the records it is sent. */
  function target() {
    let made = 0;
    return {
      ...org.conn,
      describe: async (name: string) => {
        const described = await org.conn.describe(name);
        return {
          ...described,
          fields: described.fields.map((field) => ({
            ...field,
            createable: WRITTEN.includes(field.name),
            updateable: WRITTEN.includes(field.name),
            nillable: true,
          })),
        };
      },
      sobject: (name: string) => ({
        ...org.conn.sobject(name),
        create: async (rows: Array<Record<string, unknown>>) => {
          // The disk fills up once the first call of contacts is out.
          if (name === 'Contact') full = fillsUp;
          const at = new Date().toISOString();
          return rows.map((row) => {
            const Id = `${PREFIXES[name]}${String(++made).padStart(12, '0')}AAA`;
            org.add(name, {
              ...row,
              Id,
              CreatedById: USER,
              CreatedDate: at,
              LastModifiedById: USER,
              LastModifiedDate: at,
              SystemModstamp: at,
            });
            return { id: Id, success: true, errors: [] };
          });
        },
      }),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // The org's clock is this machine's; the removal comes an hour later.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-09-20T10:00:00.000Z') });
    full = false;
    fillsUp = true;
    storage = mkdtempSync(join(tmpdir(), 'sandforge-clone-stopped-'));
    org = tiedTargetOrg(USER);
    org.shape('Account', { children: [{ childSObject: 'Contact', field: 'AccountId' }] });
    org.shape('Contact', { references: { AccountId: ['Account'] } });
    vi.mocked(getJsforceConnection).mockResolvedValue(target() as never);
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    let id = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox', alias: 'DEV' }) },
      orgRegistry: {},
      configStore: store,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      infraServices: { productionGuard: new ProductionGuard() },
      services: {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'seed.defaultBatchSize' ? PER_CALL : fallback,
      },
      nextId: () => String(++id),
    } as unknown as HandlerDeps;
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(storage, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  });

  it('names no run on its results, is in History, and its removal with the sweep takes the contacts its file lacks', async () => {
    const clone = new SeedCloneHandler(deps);
    clone.setTargetAutomation({ read: async () => NO_AUTOMATION });
    clone.setRunCreations(runsOnTheDisk());
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
      previewId: 'msg-seed:clone:preview',
    };
    await clone.handle(buildMsg('seed:clone:preview', payload));
    await clone.handle(buildMsg('seed:clone:execute', payload));

    // The first call of contacts went in, the second was never sent.
    expect(org.ids('Account')).toHaveLength(2);
    expect(org.ids('Contact')).toHaveLength(PER_CALL);
    const [result] = posted('seed:clone:execute:response');
    expect(result).toMatchObject({
      status: 'partial',
      totalInserted: 4,
      stoppedByFile: expect.stringContaining('ENOSPC'),
    });
    expect(result).not.toHaveProperty('runId');

    // Space made on the disk, then History as the Seed page reads it.
    full = false;
    vi.setSystemTime(Date.parse('2026-09-20T11:00:00.000Z'));
    const history = new SeedRemovalHandler(deps);
    history.setRunCreations(nodeSeedRunCreations(storage));
    history.setTargetAutomation({ read: async () => NO_AUTOMATION });
    await history.handle(buildMsg('seed:removal:list', {}));

    const [{ runs }] = posted('seed:removal:list:response') as unknown as [
      { runs: SeedRunRemovalInfo[] },
    ];
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      runId: OPERATION_ID,
      origin: 'clone',
      unfinished: true,
      left: [{ objectApiName: 'Account', count: 2 }],
      inFlight: { objectApiName: 'Contact', rows: PER_CALL },
    });
    expect(runs[0].refusal).toBeUndefined();

    await history.handle(buildMsg('seed:remove', { runId: OPERATION_ID, sweep: true }));

    const removed = posted('seed:remove:response')[0]?.result as SeedRemovalResult;
    expect(removed).toMatchObject({
      status: 'success',
      inFlightCall: { objectApiName: 'Contact', rows: PER_CALL, settled: true },
    });
    expect(org.ids('Contact')).toEqual([]);
    expect(org.ids('Account')).toEqual([]);
  });

  it('names its run on the error of one a read ended once it had written, and that run can be deleted', async () => {
    fillsUp = false;
    org.shape('Event', { references: { WhoId: ['Contact'] }, fields: ['Id', 'Subject'] });
    org.shape('EventRelation', {
      references: { EventId: ['Event'], RelationId: ['Contact'] },
      fields: ['Id', 'IsWhat'],
    });
    // The relations the target holds of the clone's event pass the bound of a
    // read, which stops there: the clone sends none of its own, and ends.
    const page = {
      records: Array.from({ length: 2_000 }, (_, n) => ({
        Id: `0RE${String(n).padStart(12, '0')}AAA`,
        EventId: '00U000000000007AAA',
        RelationId: '003000000000003AAA',
      })),
      done: false,
      nextRecordsUrl: '/more',
      totalSize: 60_000,
    };
    const conn = target();
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...conn,
      query: (soql: string) =>
        /FROM EventRelation/.test(soql) ? Promise.resolve(page) : conn.query(soql),
      queryMore: async () => page,
    } as never);
    const clone = new SeedCloneHandler(deps);
    clone.setTargetAutomation({ read: async () => NO_AUTOMATION });
    clone.setRunCreations(nodeSeedRunCreations(storage));
    const payload = {
      sourceOrgId: 'src-org',
      targetOrgId: 'tgt-org',
      objects: ['Account', 'Contact', 'Event', 'EventRelation'].map((objectApiName) => ({
        objectApiName,
      })),
      previewId: 'msg-seed:clone:preview',
    };
    await clone.handle(buildMsg('seed:clone:preview', payload));
    await clone.handle(buildMsg('seed:clone:execute', payload));

    expect(posted('seed:clone:execute:response')).toEqual([]);
    const [failure] = posted('operation:failed');
    expect(failure).toMatchObject({
      error: expect.stringMatching(/^READ_CUT_SHORT: The read of EventRelation/),
      code: 'CLONE_FAILED',
      runId: OPERATION_ID,
    });

    const history = new SeedRemovalHandler(deps);
    history.setRunCreations(nodeSeedRunCreations(storage));
    history.setTargetAutomation({ read: async () => NO_AUTOMATION });
    await history.handle(buildMsg('seed:removal:info', { runId: OPERATION_ID }));
    expect(posted('seed:removal:info:response')[0]?.info).toMatchObject({
      runId: OPERATION_ID,
      left: expect.arrayContaining([
        { objectApiName: 'Account', count: 2 },
        { objectApiName: 'Contact', count: 4 },
        { objectApiName: 'Event', count: 1 },
      ]),
    });
  });
});
