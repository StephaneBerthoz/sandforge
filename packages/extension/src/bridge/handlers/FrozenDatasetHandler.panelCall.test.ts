import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_ROBUSTNESS_CONFIG } from '@sandforge/shared';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  FrozenLoadCallResult,
  FrozenProjectConfig,
  FrozenRemovalResult,
  FrozenStatusInfo,
} from '@sandforge/shared';

import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  SasReferenceIdMappingStore,
  referenceIdMappingFileName,
} from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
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
const USER = fakeId('005', 1);
const ACCOUNT = fakeId('001', 1);
const CASE = fakeId('500', 1);
const CONTACTS = [1, 2, 3].map((n) => fakeId('003', n));
const STARTED = '2026-10-01T10:00:00.000Z';
/** The call of the contacts, eight seconds after the case, by this machine's clock. */
const CALL_AT = '2026-10-01T10:00:10.000Z';
const CALL = { objectApiName: 'Contact', rows: 3, at: CALL_AT };
/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;

/** As the org writes a date, `seconds` into the load. */
const orgDate = (seconds: number): string =>
  `2026-10-01T10:00:${String(seconds).padStart(2, '0')}.000+0000`;

const rec = (
  id: string,
  seconds: number,
  lookups: Record<string, string> = {},
  nameField = 'Name',
): TiedRow => ({
  Id: id,
  [nameField]: `Record ${id.slice(-6)}`,
  CreatedById: USER,
  CreatedDate: orgDate(seconds),
  LastModifiedDate: orgDate(seconds),
  LastModifiedById: USER,
  SystemModstamp: orgDate(seconds),
  ...lookups,
});

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

/**
 * The call a Frozen load was killed during, settled by the panel's removal
 * with its sweep, as Seed's and Sync's pages settle theirs: the handler, the
 * store, the sweep and the sas are the real ones, on a fake org that refuses
 * a column the real object lacks. Settled on the command line alone, the
 * page's sweep took the call's contacts and the call stayed named, every
 * load of the sas into the org refused for it.
 */
describe('the call of a Frozen load killed during one, on the panel', () => {
  let sasDir: string;
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  let org: TiedTargetOrg;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const answer = (): FrozenRemovalResult | undefined =>
    posted<BaseMessage & { payload: { result: FrozenRemovalResult } }>('frozen:remove:response')[0]
      ?.payload.result;
  const openCalls = () =>
    new SasReferenceIdMappingStore(sasDir, { orgId: TARGET_ORG }).stoppedCalls();

  /** The org once the load was killed: its account and case, and the call's three contacts. */
  function targetOrg(): TiedTargetOrg {
    const tied = tiedTargetOrg(USER, { describes: { mode: 'refuse' } });
    tied.shape('Account', {
      children: [
        { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Contact', field: 'AccountId' },
      ],
    });
    tied.shape('Case', { references: { AccountId: ['Account'] } });
    tied.shape('Contact', {
      references: { AccountId: ['Account'] },
      fields: [
        'Id',
        'LastName',
        'CreatedById',
        'CreatedDate',
        'LastModifiedDate',
        'LastModifiedById',
        'SystemModstamp',
      ],
    });
    tied.add('Account', rec(ACCOUNT, 1));
    tied.add('Case', rec(CASE, 2, { AccountId: ACCOUNT }));
    tied.add('Contact', ...CONTACTS.map((id) => rec(id, 12, { AccountId: ACCOUNT }, 'LastName')));
    return tied;
  }

  /** The connection to the org, its read of `failing` failing, alone or in a composite request. */
  function connecting(
    failing?: (soql: string) => boolean,
    clockFails = false,
    more: Record<string, unknown> = {},
    clockAheadMs = 0,
  ): void {
    const query = async (soql: string, options?: { scanAll?: boolean }) => {
      if (failing?.(soql)) throw new Error('UNKNOWN_EXCEPTION: the read failed');
      return org.conn.query(soql, options);
    };
    const conn = {
      ...org.conn,
      ...more,
      query,
      request: compositeOver(query).request,
      soap: {
        ...org.conn.soap,
        getServerTimestamp: async () => {
          if (clockFails) throw new Error('the clock could not be read');
          return { timestamp: new Date(Date.now() + clockAheadMs).toISOString() };
        },
      },
    };
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-panel-call-'));
    const config: FrozenProjectConfig = { rootObject: 'Account', axes: [], edgeCases: [], sasDir };
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    store.set('frozen:config', config, 'frozen');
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
    org = targetOrg();
    connecting();
    killedJournal();
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  /** The journal a load killed during its call of the three contacts left in the sas. */
  function killedJournal(): void {
    killedJournalWith({ at: CALL_AT, object: 'Contact', sending: 3 });
  }

  /** The journal a load killed during `call`, its account and its case written, left in the sas. */
  function killedJournalWith(...calls: Array<Record<string, unknown>>): void {
    const lines = [
      { journal: { startedAt: STARTED, pid: GONE, runUserId: USER } },
      { at: '2026-10-01T10:00:01.000Z', object: 'Account', sending: 1 },
      { at: '2026-10-01T10:00:01.500Z', object: 'Account', created: [['Account-000001', ACCOUNT]] },
      { at: '2026-10-01T10:00:02.000Z', object: 'Case', sending: 1 },
      { at: '2026-10-01T10:00:02.500Z', object: 'Case', created: [['Case-000001', CASE]] },
      ...calls,
    ];
    fs.writeFileSync(
      path.join(
        sasDir,
        referenceIdMappingFileName(TARGET_ORG).replace(
          /\.json$/,
          `.load-${Date.parse(STARTED)}.ndjson`,
        ),
      ),
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    );
  }

  const remove = (payload: Record<string, unknown> = {}) =>
    handler.handle(
      buildMsg('frozen:remove', { targetOrgId: TARGET_ORG, loadedAt: CALL_AT, ...payload }),
    );

  it('shows the call on the card, which a sweep can settle while the load names records', async () => {
    await handler.handle(buildMsg('frozen:status'));

    const status = posted<BaseMessage & { payload: { status: FrozenStatusInfo } }>(
      'frozen:status:response',
    )[0]?.payload.status;
    expect(status?.loadRecords?.[0]).toMatchObject({
      loadedAt: CALL_AT,
      inFlightCall: { ...CALL, datable: true },
    });
  });

  it('settles the call once its sweep left nothing of it in its window, and says so', async () => {
    await remove({ sweep: true });

    expect(answer()?.inFlightCall).toMatchObject({ ...CALL, settled: true });
    expect(answer()?.inFlightCall?.said).toContain('is settled: this sweep looked at Contact');
    await expect(openCalls()).resolves.toEqual([]);
    expect(org.deletes.flatMap(({ ids }) => ids)).toEqual(expect.arrayContaining(CONTACTS));
  });

  it('says nothing of the call, and settles nothing, without the sweep', async () => {
    await remove();

    expect(answer()).not.toHaveProperty('inFlightCall');
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  it('leaves it named while the sweep keeps what it found of it, saying what is left', async () => {
    // One contact changed since by someone else: kept, as a removal keeps it.
    Object.assign(org.row('Contact', CONTACTS[0]!)!, {
      LastModifiedDate: '2026-10-05T08:00:00.000+0000',
      SystemModstamp: '2026-10-05T08:00:00.000+0000',
      LastModifiedById: fakeId('005', 9),
    });

    await remove({ sweep: true });

    expect(answer()?.inFlightCall).toMatchObject({ ...CALL, settled: false });
    expect(answer()?.inFlightCall?.said).toContain('stays named: ');
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  /**
   * Each read the mark rests on, made to fail in turn: the sweep's read of
   * the call's object; the dates of the load's records, read again to set the
   * org's clock against them once the sweep, which read them first, is
   * through. A read that fails is no read that found nothing: the call stays
   * named, its window's contacts swept all the same.
   */
  it('settles nothing when the sweep’s read of the call’s object fails', async () => {
    connecting((soql) => /\bFROM\s+Contact\b/i.test(soql));

    await remove({ sweep: true });

    expect(answer()?.inFlightCall).toMatchObject({ settled: false });
    expect(answer()?.inFlightCall?.said).toContain('Contact');
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  it('settles nothing when the dates of the load’s records cannot be read once the sweep is through', async () => {
    // The sweep reads them first, an object at a time, for its window.
    let read = 0;
    connecting(
      (soql) => /^SELECT Id, CreatedDate FROM (Account|Case) WHERE Id IN/i.test(soql) && ++read > 2,
    );

    await remove({ sweep: true });

    expect(answer()?.sweep?.status).toBe('success');
    expect(org.deletes.flatMap(({ ids }) => ids)).toEqual(expect.arrayContaining(CONTACTS));
    expect(answer()?.inFlightCall).toMatchObject({ settled: false });
    expect(answer()?.inFlightCall?.said).toContain("the run's records could not be dated");
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  it('settles nothing when its sweep fails once its listing was read, and nothing of the call went', async () => {
    // Production Guard throws as the sweep asks it, the removal's own question
    // answered: the sweep ends in failure, none of its objects said, and read
    // from them, nothing was left.
    const guard = (deps.infraServices as unknown as { productionGuard: ProductionGuard })
      .productionGuard;
    const check = guard.check.bind(guard);
    let asked = 0;
    vi.spyOn(guard, 'check').mockImplementation(
      (...request: Parameters<ProductionGuard['check']>) => {
        if (++asked > 1) throw new Error('the guard could not be consulted');
        return check(...request);
      },
    );

    await remove({ sweep: true });

    expect(answer()?.sweep).toMatchObject({ status: 'failure', objects: [] });
    expect(org.ids('Contact')).toEqual(CONTACTS);
    expect(answer()?.inFlightCall).toMatchObject({ settled: false });
    expect(answer()?.inFlightCall?.said).toContain('stays named: the sweep did not go through');
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  it('settles by no sweep a call that may have been a Bulk API job, which nothing names by its id', async () => {
    // Five thousand contacts go as one job, which the org runs on to its end
    // whatever stopped the load. Swept before the job wrote, the window held
    // nothing of it, the call was settled, and the job's rows came after it,
    // in no file, no load refused for them.
    org.rows.set('Contact', []);
    killedJournalWith({ at: CALL_AT, object: 'Contact', sending: 5_000 });
    await handler.handle(buildMsg('frozen:status'));
    const card = posted<BaseMessage & { payload: { status: FrozenStatusInfo } }>(
      'frozen:status:response',
    )[0]?.payload.status.loadRecords?.[0]?.inFlightCall;
    expect(card).toEqual({ ...CALL, rows: 5_000, datable: false, job: true });

    await remove({ sweep: true });

    expect(answer()?.inFlightCall).toMatchObject({ settled: false, datable: false, job: true });
    expect(answer()?.inFlightCall?.said).toContain(
      '5000 row(s) may have gone as a Bulk API job, which the org runs on to its end',
    );
    expect(answer()?.inFlightCall?.said).toContain(
      `--accept-unread-call Contact@${CALL_AT} settles it at your word, deleting nothing`,
    );
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  it('settles by no sweep a call past the panel’s Bulk API threshold, which went as one job', async () => {
    // The panel's writer goes by its Bulk API threshold: lowered to 2, an
    // insert of 3 contacts went as one job of 3 rows.
    deps.robustness = {
      ...DEFAULT_ROBUSTNESS_CONFIG,
      bulk: { ...DEFAULT_ROBUSTNESS_CONFIG.bulk, threshold: 2 },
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

    await remove({ sweep: true });

    expect(answer()?.inFlightCall).toMatchObject({ settled: false, job: true });
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  it('names and settles each call of a load that left several, one that broke while it went on included', async () => {
    const broke = { at: '2026-10-01T10:00:05.000Z', object: 'Contact' };
    killedJournalWith(
      { ...broke, sending: 2 },
      { ...broke, broken: 2 },
      { at: '2026-10-01T10:00:05.100Z', object: 'Contact', created: [] },
      { at: CALL_AT, object: 'Contact', sending: 3 },
    );
    await handler.handle(buildMsg('frozen:status'));
    const card = posted<BaseMessage & { payload: { status: FrozenStatusInfo } }>(
      'frozen:status:response',
    )[0]?.payload.status.loadRecords?.[0];
    expect(card).toMatchObject({
      inFlightCall: { ...CALL, datable: true },
      otherCalls: [{ objectApiName: 'Contact', rows: 2, at: broke.at, broke: true, datable: true }],
    });

    await remove({ sweep: true });

    expect(answer()?.inFlightCall).toMatchObject({ ...CALL, settled: true });
    expect(answer()?.otherCalls).toEqual([
      expect.objectContaining({ rows: 2, broke: true, settled: true }),
    ]);
    await expect(openCalls()).resolves.toEqual([]);
  });

  describe('of a Bulk API job the load named by its id', () => {
    const JOB = '750000000000001AAA';
    /** The state the org gives of the job. */
    let jobState = 'InProgress';
    /** The org, its job in `state`: which wrote the call's contacts. */
    function withTheJob(state: string): void {
      jobState = state;
      killedJournalWith({ at: CALL_AT, object: 'Contact', sending: 900, job: JOB });
      const job = {
        check: async () => {
          if (jobState === 'gone') throw new Error('NOT_FOUND');
          return { state: jobState };
        },
        getSuccessfulResults: async () =>
          CONTACTS.map((id) => ({ sf__Id: id, sf__Created: 'true' })),
        abort: async () => undefined,
      };
      connecting(undefined, false, { bulk2: { job: () => job } });
    }
    const refusal = () =>
      posted<BaseMessage & { payload: { code: string; message: string } }>('frozen:remove:error')[0]
        ?.payload;

    it('stops the removal once at the records the job created, which the next one takes with the load', async () => {
      withTheJob('JobComplete');

      await remove();

      // More than the person confirmed: nothing deleted, and the job said.
      expect(refusal()).toMatchObject({ code: 'LOAD_JOB_ENDED' });
      expect(refusal()?.message).toContain(
        `Bulk API job ${JOB} ended in the org: the 3 Contact record(s) it created are now named ` +
          `with the load of ${CALL_AT}, and nothing was deleted`,
      );
      expect(org.deletes).toEqual([]);
      await expect(openCalls()).resolves.toEqual([]);

      await remove();

      expect(answer()?.status).toBe('success');
      expect(org.deletes.flatMap(({ ids }) => ids).sort()).toEqual(
        [ACCOUNT, CASE, ...CONTACTS].sort(),
      );
    });

    it('takes what the job wrote once it has ended, the load removed while it ran', async () => {
      // Its records gone, the load was said removed already whatever its job
      // had written since, and nothing on the page took it.
      withTheJob('InProgress');
      await remove();
      expect(answer()?.status).toBe('partial');

      await remove();
      expect(refusal()).toMatchObject({
        code: 'JOB_UNDERWAY',
        message:
          `Bulk API job ${JOB}, of 900 Contact row(s), has not ended in the org: start the ` +
          'removal of the load again once it has, which deletes what it wrote. Nothing was deleted.',
      });

      vi.mocked(deps.broker.postToWebview).mockClear();
      jobState = 'JobComplete';
      await remove();
      expect(refusal()).toMatchObject({ code: 'LOAD_JOB_ENDED' });
      await remove();

      expect(answer()?.status).toBe('success');
      expect(org.ids('Contact')).toEqual([]);
      await expect(openCalls()).resolves.toEqual([]);
    });

    it('settles it at the person’s word only once the org can be asked about it no more', async () => {
      withTheJob('InProgress');
      const word = async () => {
        await handler.handle(
          buildMsg('frozen:remove:accept-call', {
            targetOrgId: TARGET_ORG,
            loadedAt: CALL_AT,
            objectApiName: 'Contact',
            at: CALL_AT,
          }),
        );
        return posted<BaseMessage & { payload: { call: FrozenLoadCallResult } }>(
          'frozen:remove:accept-call:response',
        ).at(-1)?.payload.call;
      };

      expect(await word()).toMatchObject({ settled: false, why: { code: 'jobRunning' } });
      await expect(openCalls()).resolves.toHaveLength(1);

      // Past the seven days an org keeps a job.
      jobState = 'gone';
      expect(await word()).toMatchObject({ settled: true, jobId: JOB });
      await expect(openCalls()).resolves.toEqual([]);
      expect(org.deletes).toEqual([]);
    });

    it('removes the load while the job runs on, the job named still', async () => {
      withTheJob('InProgress');

      await remove();

      expect(refusal()).toBeUndefined();
      expect(answer()?.status).toBe('partial');
      expect(org.ids('Contact')).toEqual(CONTACTS);
      await expect(openCalls()).resolves.toHaveLength(1);
    });
  });

  it('ends partial a removal that deleted every record of the load and leaves its call open, in its answer and in the audit trail', async () => {
    // It said success, as no removal of a Seed or a Sync run does, and the
    // next load of the sas was refused for the call.
    await remove();

    expect(answer()?.objects.every((o) => o.deleted === o.planned)).toBe(true);
    expect(answer()?.status).toBe('partial');
    const entries = new AuditTrailStore(deps.configStore).list().entries;
    expect(entries.map(({ action, outcome }) => [action, outcome])).toEqual([
      ['cleanup_delete', 'partial'],
    ]);
  });

  it('settles nothing when the org’s clock cannot be read', async () => {
    connecting(undefined, true);

    await remove({ sweep: true });

    expect(answer()?.inFlightCall).toMatchObject({ settled: false });
    await expect(openCalls()).resolves.toHaveLength(1);
  });

  it('settles the call by the dates the removal before kept, once nothing of the load is left', async () => {
    // Taken back without its sweep: its records gone, the call named.
    await remove();
    vi.mocked(deps.broker.postToWebview).mockClear();
    org.rows.set('Contact', []);

    await remove({ sweep: true });

    // The call stayed named here for good, and only a line of the terminal
    // settled it.
    expect(answer()?.status).toBe('success');
    expect(answer()?.sweep).toMatchObject({ status: 'success' });
    expect(answer()?.inFlightCall).toMatchObject({ ...CALL, datable: true, settled: true });
    await expect(openCalls()).resolves.toEqual([]);
  });

  it('settles nothing by those dates once the org’s clock stands elsewhere, and says what settles it', async () => {
    await remove();
    vi.mocked(deps.broker.postToWebview).mockClear();
    org.rows.set('Contact', []);
    connecting(undefined, false, {}, 3_600_000);

    await remove({ sweep: true });

    expect(answer()?.status).toBe('partial');
    expect(answer()?.inFlightCall).toMatchObject({ settled: false });
    expect(answer()?.inFlightCall?.said).toContain('stays named: ');
    await expect(openCalls()).resolves.toHaveLength(1);
  });
});

/**
 * A load killed during a call of an object none of its records reaches: no
 * lookup of it points at what the load wrote, and the target's automation
 * creates none of it. Its sweep looked at the objects the load created and
 * their children alone: the call's object was looked at by no sweep, its
 * listing said so, and what the call left there stayed in the org, the call
 * named for good.
 */
describe('the call of a Frozen load of an object nothing the load wrote reaches', () => {
  const VISITS = [1, 2].map((n) => fakeId('a01', n));
  const VISIT_CALL = { objectApiName: 'Visit__c', rows: 2, at: CALL_AT };
  let sasDir: string;
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  let org: TiedTargetOrg;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);

  beforeEach(() => {
    vi.clearAllMocks();
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-called-'));
    const config: FrozenProjectConfig = { rootObject: 'Account', axes: [], edgeCases: [], sasDir };
    const store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    store.set('frozen:config', config, 'frozen');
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
    org.shape('Account', {});
    org.shape('Visit__c', {
      fields: [
        'Id',
        'Name',
        'CreatedById',
        'CreatedDate',
        'LastModifiedDate',
        'LastModifiedById',
        'SystemModstamp',
      ],
    });
    org.add('Account', rec(ACCOUNT, 1));
    org.add('Visit__c', ...VISITS.map((id) => rec(id, 12)));
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      request: compositeOver((soql, options) => org.conn.query(soql, options)).request,
    } as never);
    const lines = [
      { journal: { startedAt: STARTED, pid: GONE, runUserId: USER } },
      { at: '2026-10-01T10:00:01.000Z', object: 'Account', sending: 1 },
      { at: '2026-10-01T10:00:01.500Z', object: 'Account', created: [['Account-000001', ACCOUNT]] },
      { at: CALL_AT, object: 'Visit__c', sending: 2 },
    ];
    fs.writeFileSync(
      path.join(
        sasDir,
        referenceIdMappingFileName(TARGET_ORG).replace(
          /\.json$/,
          `.load-${Date.parse(STARTED)}.ndjson`,
        ),
      ),
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    );
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  it('lists the call’s object for the confirmation, and the removal’s sweep takes what it listed there', async () => {
    await handler.handle(
      buildMsg('frozen:remove:sweep', { targetOrgId: TARGET_ORG, loadedAt: CALL_AT }),
    );
    const listing = posted<
      BaseMessage & { payload: { listing: { looked: string[]; untied?: { objects: unknown[] } } } }
    >('frozen:remove:sweep:response')[0]?.payload.listing;
    expect(listing?.looked).toContain('Visit__c');
    expect(listing?.untied?.objects).toEqual([{ objectApiName: 'Visit__c', count: 2 }]);

    await handler.handle(
      buildMsg('frozen:remove', {
        targetOrgId: TARGET_ORG,
        loadedAt: CALL_AT,
        sweep: true,
        sweepUntied: true,
      }),
    );

    const result = posted<BaseMessage & { payload: { result: FrozenRemovalResult } }>(
      'frozen:remove:response',
    )[0]?.payload.result;
    expect(result?.sweep?.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Visit__c', deleted: 2 }),
    ]);
    expect(org.ids('Visit__c')).toEqual([]);
    expect(result?.inFlightCall).toMatchObject({ ...VISIT_CALL, settled: true });
  });
});
