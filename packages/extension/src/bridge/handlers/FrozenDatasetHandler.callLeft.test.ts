/**
 * What the panel offers of a Frozen load killed during a call once nothing of
 * the load is left in the org to date that call: taken back within the ten
 * minutes the org may still run it, its recycle bin emptied since, or killed
 * as its very first call went. The handler, the store, the sweep and the sas
 * are the real ones, and the journal the one a load writes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  ForgeSweepListing,
  ForgeTargetAutomation,
  FrozenLoadCallResult,
  FrozenLoadRecordsInfo,
  FrozenProjectConfig,
  FrozenReloadSweepListing,
  FrozenRemovalResult,
  FrozenStatusInfo,
} from '@sandforge/shared';

import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { ReplayStore } from '../../modules/checkpoint/replay/replayStore.js';
import { refuseOnEarlierLoadOpen } from '../../modules/frozendataset/earlierLoadOpen.js';
import { SasReferenceIdMappingStore } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import type { LoadJournal } from '../../modules/frozendataset/types.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { compositeOver } from '../../test/compositeOver.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../../test/tiedTargetOrg.js';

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

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET_ORG = 'org-dev';
/** The Organization Id a replay's files name that org by. */
const ORGANIZATION = '00D000000000002EAA';
/** The checkpoint a replay takes, of another org. */
const CHECKPOINT = {
  organizationId: '00D000000000001EAA',
  checkpointId: 'ck-20261110-091400-a1b2',
};
const USER = fakeId('005', 1);
const ACCOUNT = fakeId('001', 1);
const CONTACTS = [1, 2, 3].map((n) => fakeId('003', n));
const TYPED = fakeId('003', 9);
/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;
const MINUTE = 60_000;
/** When the load began, by this machine's clock. */
const STARTED = Date.parse('2026-10-01T10:00:00.000Z');
/** How far the org's clock stands ahead of this machine's. */
const AHEAD = 90_000;
const ROWS = ['Ada', 'Grace', 'Edith'].map((LastName) => ({ LastName, Title: `Dr ${LastName}` }));

/** As the org writes a date, `ms` into the load by this machine's clock. */
const orgDate = (ms: number): string =>
  new Date(STARTED + AHEAD + ms).toISOString().replace(/\.\d+Z$/, '.000+0000');

const rec = (id: string, ms: number, values: Record<string, unknown>): TiedRow => ({
  Id: id,
  ...values,
  CreatedById: USER,
  CreatedDate: orgDate(ms),
  LastModifiedDate: orgDate(ms),
  LastModifiedById: USER,
  SystemModstamp: orgDate(ms),
});

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('a Frozen load killed during a call, once nothing of it is left to date that call', () => {
  let sasDir: string;
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  let org: TiedTargetOrg;
  /** Set for a replay of {@link CHECKPOINT}: the replays of this machine. */
  let replays: ReplayStore | undefined;

  const at = (ms: number): void => void vi.setSystemTime(STARTED + ms);
  const last = <T>(type: string): T | undefined =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: T })
      .filter((m) => m.type === type)
      .at(-1)?.payload;
  const send = (type: string, payload: Record<string, unknown> = {}): Promise<unknown> => {
    vi.mocked(deps.broker.postToWebview).mockClear();
    return handler.handle(
      buildMsg(type, {
        targetOrgId: TARGET_ORG,
        ...(replays ? { replay: CHECKPOINT } : {}),
        ...payload,
      }),
    );
  };
  /** The org as the load's files name it. */
  const orgKey = (): string => (replays ? ORGANIZATION : TARGET_ORG);
  const store = () => new SasReferenceIdMappingStore(sasDir, { orgId: orgKey() });
  const loads = async (): Promise<FrozenLoadRecordsInfo[]> => {
    await send('frozen:status');
    return last<{ status: FrozenStatusInfo }>('frozen:status:response')?.status.loadRecords ?? [];
  };
  const remove = async (
    load: FrozenLoadRecordsInfo | undefined,
    asked: Record<string, unknown> = {},
  ): Promise<FrozenRemovalResult | undefined> => {
    await send('frozen:remove', { loadedAt: load?.loadedAt, ...asked });
    return last<{ result: FrozenRemovalResult }>('frozen:remove:response')?.result;
  };
  /** What the removal's question lists, its sweep ticked. */
  const listed = async (
    load: FrozenLoadRecordsInfo | undefined,
  ): Promise<FrozenReloadSweepListing | undefined> => {
    await send('frozen:remove:sweep', { loadedAt: load?.loadedAt });
    return last<FrozenReloadSweepListing>('frozen:remove:sweep:response');
  };
  const refusal = (type: string) => last<{ code: string; message: string }>(`${type}:error`);
  /** The next load of the same data into the org: refused while a call of this one is open. */
  const nextLoad = (): Promise<void> => refuseOnEarlierLoadOpen(store(), 'DEV');

  /**
   * The sas as a load left it whose process was killed: what `work` tells the
   * journal is written by the store a load writes with, its process gone.
   */
  async function killed(
    work: (journal: LoadJournal) => Promise<void>,
    options: { clock?: boolean; begun?: number } = {},
  ): Promise<void> {
    const { clock = true, begun = 0 } = options;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-killed-'));
    try {
      at(begun);
      const journal = new SasReferenceIdMappingStore(dir, {
        orgId: orgKey(),
        ...(clock ? { serverTime: async () => new Date(Date.now() + AHEAD).toISOString() } : {}),
      }).journal(new Date(STARTED + begun));
      journal.writtenAs(USER);
      await work(journal);
      for (const name of fs.readdirSync(dir)) {
        const text = fs.readFileSync(path.join(dir, name), 'utf8');
        fs.writeFileSync(
          path.join(sasDir, name),
          text.replace(`"pid":${process.pid}`, `"pid":${GONE}`),
        );
      }
      await journal.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Its account written, then killed as the call of the three contacts went, ten seconds in. */
  const killedAfterItsAccount = (options: { clock?: boolean } = {}): Promise<void> =>
    killed(async (journal) => {
      at(1_000);
      await journal.sending('Account', 1, undefined, [{ Name: 'Acme' }]);
      at(1_500);
      journal.created('Account', [['Account-000001', ACCOUNT]]);
      at(10_000);
      await journal.sending('Contact', 3, undefined, ROWS);
    }, options);

  /** Killed as its very first call went. */
  const killedAsItBegan = (options: { clock?: boolean; begun?: number } = {}): Promise<void> =>
    killed(async (journal) => {
      at((options.begun ?? 0) + 10_000);
      await journal.sending('Contact', 3, undefined, ROWS);
    }, options);

  /** What the org made of the call, `ms` into the load: its three contacts, saved together. */
  const callLands = (ms: number): void =>
    org.add('Contact', ...CONTACTS.map((id, index) => rec(id, ms, { ...ROWS[index] })));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    replays = undefined;
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-call-left-'));
    const config: FrozenProjectConfig = { rootObject: 'Account', axes: [], edgeCases: [], sasDir };
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    configStore.set('frozen:config', config, 'frozen');
    let n = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
      stateSync: {} as HandlerDeps['stateSync'],
      orgManager: {
        getOrg: vi.fn().mockReturnValue({ orgType: 'Sandbox', alias: 'DEV', orgId: ORGANIZATION }),
      } as unknown as HandlerDeps['orgManager'],
      orgRegistry: {} as HandlerDeps['orgRegistry'],
      configStore,
      secretVault: {} as HandlerDeps['secretVault'],
      authProvider: {} as HandlerDeps['authProvider'],
      sfdxBridge: {} as HandlerDeps['sfdxBridge'],
      infraServices: {
        productionGuard: new ProductionGuard(),
      } as unknown as HandlerDeps['infraServices'],
      nextId: () => String(++n),
    };
    handler = new FrozenDatasetHandler(deps);
    handler.setTargetAutomation({
      read: async (_orgId, objects) =>
        ({
          objectsRead: [...objects],
          objects: [],
          bypassGrants: [],
          unread: [],
        }) as unknown as ForgeTargetAutomation,
    });
    org = tiedTargetOrg(USER, { describes: { mode: 'refuse' } });
    org.shape('Account', { children: [{ childSObject: 'Contact', field: 'AccountId' }] });
    org.shape('Contact', {
      references: { AccountId: ['Account'] },
      fields: [
        'Id',
        'LastName',
        'Title',
        'CreatedById',
        'CreatedDate',
        'LastModifiedDate',
        'LastModifiedById',
        'SystemModstamp',
      ],
    });
    org.add('Account', rec(ACCOUNT, 1_000, { Name: 'Acme' }));
    org.rows.set('Contact', []);
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      // The org says which it is, as a replay asks before it reads what it wrote there.
      query: async (soql: string, options?: { scanAll?: boolean }) =>
        / FROM Organization\b/.test(soql)
          ? { totalSize: 1, done: true, records: [{ Id: ORGANIZATION, IsSandbox: true }] }
          : org.conn.query(soql, options),
      request: compositeOver((soql, options) => org.conn.query(soql, options)).request,
      soap: {
        ...org.conn.soap,
        getServerTimestamp: async () => ({
          timestamp: new Date(Date.now() + AHEAD).toISOString(),
        }),
      },
    } as never);
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  it.each([
    ['without its sweep', {}],
    ['with its sweep', { sweep: true }],
  ])(
    'is settled from the card at the time given, removed once %s while the org ran the call, the recycle bin emptied since',
    async (_how, asked) => {
      await killedAfterItsAccount();
      at(MINUTE);
      const [first] = await loads();
      expect(await remove(first, asked)).toMatchObject({ status: 'partial' });
      expect(org.ids('Account')).toEqual([]);
      // The org writes the call's rows, and a person types a contact of their own.
      callLands(2 * MINUTE);
      org.add('Contact', rec(TYPED, 3 * MINUTE, { LastName: 'Lovelace', Title: 'Countess' }));
      org.bin.clear();
      await expect(nextLoad()).rejects.toThrow('An earlier load of this sas into DEV');

      at(12 * MINUTE);
      const [left] = await loads();
      expect(left?.inFlightCall).toMatchObject({ objectApiName: 'Contact', datable: true });
      const removed = await remove(left, { sweep: true });

      expect(org.ids('Contact')).toEqual([TYPED]);
      expect(removed?.inFlightCall).toMatchObject({ settled: true });
      expect(removed?.status).toBe('success');
      await expect(store().stoppedCalls()).resolves.toEqual([]);
      await expect(nextLoad()).resolves.toBeUndefined();
      expect(fs.readdirSync(sasDir).filter((name) => name.includes('prints'))).toEqual([]);
    },
  );

  it.each([
    ['whose journal keeps the clock of the org', true],
    ['whose journal, of an earlier version, keeps none', false],
  ])(
    'is settled by one removal at the very time the first gave, of a load %s, its records gone with their account',
    async (_whose, clock) => {
      await killedAfterItsAccount({ clock });
      // The org wrote the contacts under the account before it was deleted, and they went with it.
      org.add(
        'Contact',
        ...CONTACTS.map((id, n) => rec(id, 40_000, { ...ROWS[n], AccountId: ACCOUNT })),
      );
      at(97_000);
      const [first] = await loads();
      const asked = await listed(first);
      const early = await remove(first, { sweep: true });
      expect([org.ids('Account'), org.ids('Contact')]).toEqual([[], []]);
      const why = early?.inFlightCall?.why;
      expect(why).toMatchObject({ code: 'stillRunning' });
      // The question had said it, and from when, before anything was deleted.
      expect(asked?.callsRunning).toMatchObject([
        {
          objectApiName: 'Contact',
          rows: 3,
          retryAt: why?.code === 'stillRunning' && why.retryAt,
        },
      ]);

      vi.setSystemTime(Date.parse(why?.code === 'stillRunning' ? why.retryAt : ''));
      const [left] = await loads();
      expect(left?.inFlightCall).toMatchObject({ datable: true });
      expect(await listed(left)).not.toHaveProperty('callsRunning');
      const removed = await remove(left, { sweep: true });

      expect(removed).toMatchObject({ status: 'success', inFlightCall: { settled: true } });
      await expect(nextLoad()).resolves.toBeUndefined();
      const [after] = await loads();
      expect(after).toMatchObject({ created: [], removed: { deleted: 1 } });
      expect(after).not.toHaveProperty('inFlightCall');
    },
  );

  it('of a replay is settled at the time its removal gave too, the question having said it', async () => {
    const root = sasDir;
    replays = new ReplayStore({ root });
    handler.setReplayStores({ checkpoints: () => [], replays });
    sasDir = replays.folderOf(CHECKPOINT.organizationId, CHECKPOINT.checkpointId).dir;
    fs.mkdirSync(sasDir, { recursive: true });
    await killedAfterItsAccount();
    const replayed = async () => (await store().loadsToTakeBack())[0];
    const removing = async (type: string, payload: Record<string, unknown> = {}) => {
      const load = await replayed();
      await send(type, { loadedAt: load?.endedAt, ...payload });
      expect(refusal(type)?.message).toBeUndefined();
    };
    const RETRY_AT = '2026-10-01T10:10:10Z';

    at(MINUTE);
    await removing('frozen:remove:sweep');
    expect(last<FrozenReloadSweepListing>('frozen:remove:sweep:response')?.callsRunning).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', rows: 3, retryAt: RETRY_AT }),
    ]);
    await removing('frozen:remove', { sweep: true });
    expect(last<{ result: FrozenRemovalResult }>('frozen:remove:response')?.result).toMatchObject({
      inFlightCall: { why: { code: 'stillRunning', retryAt: RETRY_AT } },
    });
    callLands(2 * MINUTE);

    vi.setSystemTime(Date.parse(RETRY_AT));
    await removing('frozen:remove', { sweep: true });

    expect(org.ids('Contact')).toEqual([]);
    await expect(store().stoppedCalls()).resolves.toEqual([]);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('is taken back from the card when its very first call is the one it was killed during', async () => {
    await killedAsItBegan();
    callLands(MINUTE);
    org.add('Contact', rec(TYPED, 2 * MINUTE, { LastName: 'Lovelace', Title: 'Countess' }));

    at(12 * MINUTE);
    const [load] = await loads();
    expect(load).toMatchObject({
      created: [],
      inFlightCall: { objectApiName: 'Contact', rows: 3, datable: true },
    });
    // Asked without its sweep, it says what the sweep is for.
    await remove(load);
    expect(refusal('frozen:remove')).toMatchObject({ code: 'NOTHING_TO_REMOVE' });
    expect(refusal('frozen:remove')?.message).toContain('Ask its removal with its sweep');
    await send('frozen:remove:sweep', { loadedAt: load?.loadedAt });
    const listing = last<{ listing: ForgeSweepListing }>('frozen:remove:sweep:response')?.listing;
    expect(listing?.found).toEqual([expect.objectContaining({ objectApiName: 'Contact' })]);

    const removed = await remove(load, { sweep: true });

    expect(org.ids('Contact')).toEqual([TYPED]);
    expect(removed).toMatchObject({ status: 'success', inFlightCall: { settled: true } });
    await expect(nextLoad()).resolves.toBeUndefined();
    await expect(loads()).resolves.toEqual([]);
  });

  it('takes none of the contacts another load of the sas may have written meanwhile, killed as it sent the same rows', async () => {
    // The first call wrote nothing: the load went again from another window,
    // was killed in its turn, and the org ran that second call.
    await killedAsItBegan();
    await killedAsItBegan({ begun: 2 * MINUTE });
    callLands(3 * MINUTE);

    at(20 * MINUTE);
    const [again, load] = await loads();
    expect([load?.inFlightCall?.at, again?.inFlightCall?.at]).toEqual([
      new Date(STARTED + 10_000).toISOString(),
      new Date(STARTED + 2 * MINUTE + 10_000).toISOString(),
    ]);
    await send('frozen:remove:sweep', { loadedAt: load?.loadedAt });
    const listing = last<{ listing: ForgeSweepListing }>('frozen:remove:sweep:response')?.listing;
    expect(listing?.found).toEqual([]);
    expect(listing?.callsBeside).toMatchObject([
      {
        objectApiName: 'Contact',
        count: 3,
        runs: [{ action: 'frozen_load', from: again?.inFlightCall?.at, unanswered: true }],
      },
    ]);

    const removed = await remove(load, { sweep: true });

    expect(org.ids('Contact')).toEqual(CONTACTS);
    expect(removed?.inFlightCall).toMatchObject({ settled: false });
  });

  it('gives the time to ask again while the org may still run its first call, and settles nothing before', async () => {
    await killedAsItBegan();

    at(MINUTE);
    const [load] = await loads();
    const removed = await remove(load, { sweep: true });

    expect(removed?.inFlightCall).toMatchObject({
      settled: false,
      why: { code: 'stillRunning', retryAt: expect.stringMatching(/^2026-10-01T10:1/) },
    });
    await expect(nextLoad()).rejects.toThrow('stopped during a call');
  });

  it('shows it beside the load before it whose records are still there, and takes nothing of that one', async () => {
    await new SasReferenceIdMappingStore(sasDir, {
      orgId: TARGET_ORG,
      now: () => new Date(STARTED + 5_000),
    }).persist(new Map([['Account-000001', ACCOUNT]]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
      startedAt: new Date(STARTED),
      earlier: { settled: [] },
    });
    await killedAsItBegan({ begun: 30 * MINUTE });
    callLands(31 * MINUTE);

    at(45 * MINUTE);
    const [before, cut, ...others] = await loads();
    expect(others).toEqual([]);
    expect(before).toMatchObject({ created: [{ objectApiName: 'Account', count: 1 }] });
    expect(before).not.toHaveProperty('forItsCall');
    expect(cut).toMatchObject({ created: [], forItsCall: true, inFlightCall: { rows: 3 } });

    await remove(cut, { sweep: true });

    expect(org.ids('Contact')).toEqual([]);
    expect(org.ids('Account')).toEqual([ACCOUNT]);
    await expect(loads()).resolves.toEqual([before]);
  });

  describe('settled at the person’s word, from the card', () => {
    const word = async (
      load: FrozenLoadRecordsInfo | undefined,
    ): Promise<FrozenLoadCallResult | undefined> => {
      await send('frozen:remove:accept-call', {
        loadedAt: load?.loadedAt,
        objectApiName: 'Contact',
        at: load?.inFlightCall?.at,
      });
      return last<{ call: FrozenLoadCallResult }>('frozen:remove:accept-call:response')?.call;
    };

    it('is refused while the org may still run the call, and taken from the time it gives', async () => {
      // A journal written before the org's clock was kept: nothing dates the call.
      await killedAsItBegan({ clock: false });
      at(MINUTE);
      const [load] = await loads();
      expect(load?.inFlightCall).toMatchObject({ datable: false });

      expect(await word(load)).toMatchObject({ settled: false, why: { code: 'stillRunning' } });
      await expect(store().stoppedCalls()).resolves.toHaveLength(1);

      at(12 * MINUTE);
      callLands(MINUTE);
      expect(await word(load)).toMatchObject({ settled: true });
      // At a word, nothing is deleted.
      expect(org.deletes).toEqual([]);
      await expect(nextLoad()).resolves.toBeUndefined();
      await expect(loads()).resolves.toEqual([]);
    });

    it('is refused while the sweep has records of the call to delete', async () => {
      await killedAsItBegan();
      callLands(MINUTE);
      at(12 * MINUTE);
      const [load] = await loads();

      expect(await word(load)).toMatchObject({
        settled: false,
        why: { code: 'left', left: { tied: 3 } },
      });
      await expect(store().stoppedCalls()).resolves.toHaveLength(1);
    });

    it('settles a call whose window holds what someone made alone, and leaves it there', async () => {
      await killedAsItBegan();
      org.add('Contact', rec(TYPED, 2 * MINUTE, { LastName: 'Lovelace', Title: 'Countess' }));
      at(12 * MINUTE);
      const [load] = await loads();
      const removed = await remove(load, { sweep: true });
      expect(removed?.inFlightCall).toMatchObject({ settled: false, unchecked: 'handWork' });

      expect(await word(load)).toMatchObject({ settled: true });

      expect(org.ids('Contact')).toEqual([TYPED]);
      await expect(nextLoad()).resolves.toBeUndefined();
    });

    it('is refused to a user who may not see every record', async () => {
      await killedAsItBegan();
      org.session.viewAllData = false;
      at(12 * MINUTE);
      const [load] = await loads();

      expect(await word(load)).toMatchObject({ settled: false, why: { code: 'unseen' } });
      await expect(store().stoppedCalls()).resolves.toHaveLength(1);
    });

    it('is refused while the records of the load are being deleted, as that and not as sent twice', async () => {
      await killedAsItBegan();
      callLands(MINUTE);
      at(12 * MINUTE);
      const [load] = await loads();
      const connected = await getJsforceConnection('', deps.orgRegistry, deps.orgManager);
      vi.mocked(getJsforceConnection).mockClear();
      let release: () => void = () => {};
      vi.mocked(getJsforceConnection).mockImplementationOnce(
        () => new Promise((resolve) => (release = () => resolve(connected))),
      );
      const removed = remove(load, { sweep: true });
      await vi.waitFor(() => expect(getJsforceConnection).toHaveBeenCalledTimes(1));

      expect(await word(load)).toBeUndefined();
      expect(refusal('frozen:remove:accept-call')).toMatchObject({ code: 'REMOVAL_RUNNING' });
      await expect(store().stoppedCalls()).resolves.toHaveLength(1);

      release();
      expect((await removed)?.inFlightCall).toMatchObject({ settled: true });
    });

    it('says there is nothing left to settle of a call settled since', async () => {
      await killedAsItBegan({ clock: false });
      at(12 * MINUTE);
      const [load] = await loads();
      await word(load);

      expect(await word(load)).toBeUndefined();
      expect(refusal('frozen:remove:accept-call')).toMatchObject({ code: 'CALL_SETTLED' });
    });
  });
});
