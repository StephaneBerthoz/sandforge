import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  ForgeTargetAutomation,
  FrozenLoadLeaves,
  FrozenLoadReportInfo,
  FrozenProjectConfig,
} from '@sandforge/shared';

import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import {
  buildFrozenManifest,
  ReloadTakesAlongError,
  SasReferenceIdMappingStore,
  type FrozenLoadOptions,
  type FrozenDatasetLoaderDeps,
} from '../../modules/frozendataset/index.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import {
  TIED_DEFAULT_FIELDS,
  tiedTargetOrg,
  type TiedTargetOrg,
} from '../../test/tiedTargetOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));
vi.mock('../../core/common/sforceLimitParser.js', () => ({
  checkApiLimits: vi.fn(),
}));

/**
 * The loader's load, scripted: its purge as the loader runs it — the records
 * the load before created, children first, the sweep around them — on the
 * fake org, which deletes along what hangs from a record in cascade. What
 * the handler asks before it hands the reload over is what is tested.
 */
const loaderLoad = vi.hoisted(() => vi.fn());
const loaderPlan = vi.hoisted(() => vi.fn());
vi.mock('../../modules/frozendataset/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/frozendataset/index.js')>();
  return {
    ...actual,
    FrozenDatasetLoader: vi.fn().mockImplementation(function (deps: FrozenDatasetLoaderDeps) {
      return {
        gateLoad: async () => 'allowed',
        load: (options: FrozenLoadOptions) => loaderLoad(options, deps),
        planLoad: (options: FrozenLoadOptions) => loaderPlan(options),
      };
    }),
  };
});

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET_ORG = 'org-dev';
const ORGANIZATION = id('00D', 9);
/** The user the load wrote as, and the one who works in the target since. */
const USER = id('005', 1);
const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);
/** A contact made by hand under the load's account, once the load was through. */
const BY_HAND = id('003', 2);

/** The load the reload replaces, as the target dated it: to the second. */
const FIRST_WRITE = '2026-11-03T10:00:00.000Z';
const LAST_WRITE = '2026-11-03T10:00:04.000Z';
const ACCOUNT_MADE = '2026-11-03T10:00:02.000+0000';
const CONTACT_MADE = '2026-11-03T10:00:03.000+0000';
/** Seven minutes after the load: someone at work in the sandbox. */
const SINCE = '2026-11-03T10:07:31.000+0000';

/** The report of a reload whose purge took the account and the contact. */
function reloadReport(): Record<string, unknown> {
  return {
    status: 'completed',
    orgId: TARGET_ORG,
    mode: { pilot: false, reload: true },
    startedAt: '2026-11-03T11:00:00.000Z',
    durationMs: 10,
    alignment: {
      objectResults: [],
      excludedObjects: [],
      removals: [],
      adjustments: [],
      recordTypeIssues: [],
    },
    placeholders: [],
    requiredDefaults: [],
    perObject: [],
    pass2: { resolved: 0, unresolved: [] },
    personContact: { restored: 0, sent: [], unresolved: [] },
    statuses: { restored: 0, refused: [] },
    purge: { deleted: { Contact: 1, Account: 1 }, deactivated: {}, failures: [] },
    mappingPath: '',
    contractPath: path.join(os.tmpdir(), 'no-such-contract.json'),
  };
}

/** What the target runs as records go: nothing. */
async function nothingRuns(
  _orgId: string,
  objects: readonly string[],
): Promise<ForgeTargetAutomation> {
  return {
    objectsRead: [...objects],
    objects: [],
    bypassGrants: [],
    unread: [],
  } as unknown as ForgeTargetAutomation;
}

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `req-${type}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

describe('a reload, whose purge deletes what the loads before it created', () => {
  let sasDir: string;
  let deps: HandlerDeps;
  let store: ConfigStore;
  let handler: FrozenDatasetHandler;
  let tied: TiedTargetOrg;

  const posted = <T extends BaseMessage>(type: string): T[] =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as T)
      .filter((m) => m.type === type);
  const report = (): FrozenLoadReportInfo | undefined =>
    posted<BaseMessage & { payload: { report: FrozenLoadReportInfo } }>('frozen:load:response')[0]
      ?.payload.report;
  const errors = (type = 'frozen:load:error') =>
    posted<BaseMessage & { payload: { code: string; message: string; leaves?: unknown } }>(
      type,
    ).map((m) => m.payload);
  /** What the refusal says a removal of the load would leave, per object. */
  const leaves = () => {
    const said = errors()[0]?.leaves as FrozenLoadLeaves[] | undefined;
    expect(said?.map(({ loadedAt }) => loadedAt)).toEqual([LAST_WRITE]);
    return said?.[0].objects;
  };
  /** `count` records that stay, whatever is ticked but for what `takes` says. */
  const stays = (count: number, takes: { withSweep?: number; withChanged?: number } = {}) => {
    const { withSweep = count, withChanged = count } = takes;
    return { count, withSweep, withChanged, withBoth: Math.min(withSweep, withChanged) };
  };
  /** The mapping file of the loads, as the loader opens it. */
  const loadStore = () =>
    new SasReferenceIdMappingStore(sasDir, {
      orgId: TARGET_ORG,
      organizationId: ORGANIZATION,
      now: () => new Date(LAST_WRITE),
    });
  const reload = (payload: Record<string, unknown> = {}) =>
    handler.handle(buildMsg('frozen:load', { targetOrgId: TARGET_ORG, reload: true, ...payload }));

  /**
   * The target as a scratch org answers: dated to the second, an account's
   * contacts deleted along with it. It holds the account and the contact the
   * load wrote.
   */
  function targetOrg(): TiedTargetOrg {
    const org = tiedTargetOrg(USER);
    org.shape('Organization', { fields: ['Id'] });
    org.add('Organization', { Id: ORGANIZATION });
    org.shape('Account', {
      children: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
    });
    org.shape('Contact', { references: { AccountId: ['Account'] } });
    org.add('Account', made(ACCOUNT, 'Loaded account', ACCOUNT_MADE));
    org.add('Contact', made(CONTACT, 'Loaded contact', CONTACT_MADE, { AccountId: ACCOUNT }));
    return org;
  }

  function made(recordId: string, name: string, at: string, more = {}) {
    return {
      Id: recordId,
      Name: name,
      CreatedById: USER,
      CreatedDate: at,
      LastModifiedDate: at,
      LastModifiedById: USER,
      SystemModstamp: at,
      ...more,
    };
  }

  /** The dataset loaded again: an account and a contact. */
  function writeDataset(): void {
    const datasetDir = path.join(sasDir, 'dataset');
    fs.mkdirSync(path.join(datasetDir, 'data'), { recursive: true });
    const manifest = buildFrozenManifest({
      version: '1.2.0',
      source: { orgId: id('00D', 2), decisionDate: '2026-09-01' },
      saltFingerprint: 'abcdef012345',
      rulesVersion: '1.0.0',
      volumetry: { budgetMax: 100, measured: {}, measuredAt: '2026-09-01T00:00:00.000Z' },
      nonReidentification: {
        passed: true,
        checks: [],
        author: 'qa',
        checkedAt: '2026-09-01T00:00:00.000Z',
      },
      author: 'qa',
    });
    fs.writeFileSync(path.join(datasetDir, 'manifest.json'), JSON.stringify(manifest));
    const data = (objectApiName: string, ids: string[]) =>
      JSON.stringify({
        objectApiName,
        records: ids.map((referenceId) => ({ referenceId, fields: { Name: referenceId } })),
      });
    fs.writeFileSync(path.join(datasetDir, 'data', 'Account.json'), data('Account', ['A1']));
    fs.writeFileSync(path.join(datasetDir, 'data', 'Contact.json'), data('Contact', ['C1']));
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-reload-purge-'));
    writeDataset();
    const config: FrozenProjectConfig = {
      rootObject: 'Account',
      axes: [],
      edgeCases: [],
      sasDir,
    };
    store = new ConfigStore(new InMemoryConfigStoreBackend());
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
    handler.setTargetAutomation({ read: vi.fn(nothingRuns) });
    tied = targetOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(tied.conn as never);
    await loadStore().persist(
      new Map([
        ['Account-000001', ACCOUNT],
        ['Contact-000001', CONTACT],
      ]),
      {
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
        ],
        startedAt: new Date(FIRST_WRITE),
        writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
        runUserId: USER,
      },
    );
    // The purge as the loader runs it: the sweep's first part, the records
    // the load before created — its contact, then its account — and the
    // sweep's last part.
    loaderPlan.mockRejectedValue(new Error('planned past the gate'));
    loaderLoad.mockImplementation(async (options: FrozenLoadOptions) => {
      await options.purgeSweep?.first();
      for (const [object, ids] of [
        ['Contact', [CONTACT]],
        ['Account', [ACCOUNT]],
      ] as const) {
        const left = ids.filter((recordId) => tied.row(object, recordId) !== undefined);
        if (left.length > 0) await tied.conn.sobject(object).destroy([...left]);
      }
      if (!options.signal?.aborted) await options.purgeSweep?.afterPurge();
      return reloadReport();
    });
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  describe('of a load one of whose accounts holds a contact made by hand since', () => {
    beforeEach(() => {
      tied.add('Contact', made(BY_HAND, 'Made by hand', SINCE, { AccountId: ACCOUNT }));
    });

    it('is refused before anything is written, naming what holds the account, and the contact stays', async () => {
      // Sent as it was, the purge deleted the load's account, the org took
      // the contact made by hand along with it, and the reload said success.
      await reload();

      expect(tied.ids('Contact')).toEqual([CONTACT, BY_HAND]);
      expect(tied.ids('Account')).toEqual([ACCOUNT]);
      expect(report()?.status).toBeUndefined();
      expect(tied.deletes).toEqual([]);
      expect(loaderLoad).not.toHaveBeenCalled();
      const [refusal] = errors();
      expect(refusal?.code).toBe('REPLACE_LEAVES_RECORDS');
      expect(refusal?.message).toContain(
        'A removal of the loads this reload replaces would leave 1 of their records in the org — ' +
          'Account (1: 1 kept for records that stay under them (Contact))',
      );
      // And by object, for the question of the removal it sends to: the sweep
      // takes nothing someone made by hand, and including what was added does.
      expect(leaves()).toEqual([{ objectApiName: 'Account', ...stays(1, { withChanged: 0 }) }]);
      expect(refusal?.message).toContain('Nothing was written.');
      expect(refusal?.message).toContain(
        'those changed since, and what was added under them since, are deleted too when the removal is told to include them, whoever changed or made them',
      );
      // Nothing here is deactivated: no other way out is offered.
      expect(refusal?.message).not.toContain('deactivate');
      expect(
        new AuditTrailStore(store).list().entries.find((entry) => entry.action === 'frozen_load'),
      ).toMatchObject({ outcome: 'stopped', details: { code: 'REPLACE_LEAVES_RECORDS' } });
    });

    it('is refused the same way by its dry run, which says what the purge would take along', async () => {
      await handler.handle(
        buildMsg('frozen:load:preview', { targetOrgId: TARGET_ORG, reload: true }),
      );

      const [refusal] = errors('frozen:load:preview:error');
      expect(refusal?.code).toBe('REPLACE_LEAVES_RECORDS');
      expect(refusal?.message).toContain(
        'Account (1: 1 kept for records that stay under them (Contact))',
      );
      expect(tied.deletes).toEqual([]);
    });

    it('is refused when the reload sweeps too: the sweep takes what the automation made, not what was made by hand', async () => {
      await reload({ sweep: true });

      expect(errors()[0]?.code).toBe('REPLACE_LEAVES_RECORDS');
      expect(tied.ids('Contact')).toEqual([CONTACT, BY_HAND]);
    });

    it('lets its dry run by when told the contact is taken back before the reload runs, and never the reload itself', async () => {
      // An environment's apply takes back first what a resource drew under the
      // loaded accounts: its dry run, read before that, is told so.
      await handler.handle(
        buildMsg('frozen:load:preview', {
          targetOrgId: TARGET_ORG,
          reload: true,
          goneFirst: [BY_HAND],
        }),
      );
      await reload({ goneFirst: [BY_HAND] });

      // Past the gate, the preview plans the load, which this harness stops.
      expect(errors('frozen:load:preview:error')[0]?.code).not.toBe('REPLACE_LEAVES_RECORDS');
      expect(errors()[0]?.code).toBe('REPLACE_LEAVES_RECORDS');
      expect(tied.ids('Contact')).toEqual([CONTACT, BY_HAND]);
    });

    it('names first the way that deletes nothing of anyone’s, which works: the contact and its account stay', async () => {
      // It named one way alone, a removal told to include what was added
      // since, which deletes the contact.
      const remove = (payload: Record<string, unknown> = {}) =>
        handler.handle(
          buildMsg('frozen:remove', {
            targetOrgId: TARGET_ORG,
            loadedAt: LAST_WRITE,
            ...payload,
          }),
        );
      await reload();
      const message = errors()[0]?.message ?? '';
      const first = message.indexOf(
        "To delete nothing of anyone's, delete the records of the load with a removal",
      );
      vi.mocked(deps.broker.postToWebview).mockClear();

      await remove();
      const left = { accounts: tied.ids('Account'), contacts: tied.ids('Contact') };
      await handler.handle(buildMsg('frozen:load', { targetOrgId: TARGET_ORG }));

      expect(first).toBeGreaterThan(0);
      expect(first).toBeLessThan(
        message.indexOf('Or delete the records of the load first with these'),
      );
      expect(left).toEqual({ accounts: [ACCOUNT], contacts: [BY_HAND] });
      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);

      // And what it says the other way takes.
      await remove({ includeChanged: true });
      expect(tied.ids('Contact')).toEqual([]);
    });

    it('goes on once that contact no longer hangs from the account', async () => {
      tied.row('Contact', BY_HAND)!.AccountId = null;

      await reload();

      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);
      expect(tied.ids('Contact')).toEqual([BY_HAND]);
      expect(report()?.status).toBe('completed');
    });
  });

  it('goes on when what hangs from the load’s records came with the load: made as it wrote, unchanged since', async () => {
    // A contact the target's automation made under the account as the load
    // wrote it, in the same second: it came with the load, and goes with it.
    tied.add(
      'Contact',
      made(BY_HAND, 'Made with the account', ACCOUNT_MADE, { AccountId: ACCOUNT }),
    );

    await reload();

    expect(errors()).toEqual([]);
    expect(loaderLoad).toHaveBeenCalledTimes(1);
    expect(tied.ids('Contact')).toEqual([]);
    // Said with the purge: live (GC15 C2), it went with the account unnamed.
    expect(report()?.purge.cameAlong).toEqual({ Account: { count: 1, objects: ['Contact'] } });
  });

  it('counts among its API requests what its purge deletes of the load before it', async () => {
    // The purge's deletes are the reload's own writes, sent before its
    // inserts: its account and its contact, a REST call each and the read of
    // who changed them right before it, with the target's clock and the
    // load's user, beside what the same dataset loaded without a reload takes.
    const request = tied.conn.request;
    tied.conn.request = async (asked) =>
      asked.url === '/limits'
        ? { DailyApiRequests: { Max: 15_000, Remaining: 15_000 } }
        : request(asked);

    await reload();
    const reloaded = report()?.apiRequests?.estimate;
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(buildMsg('frozen:load', { targetOrgId: TARGET_ORG }));
    const loaded = report()?.apiRequests?.estimate;

    expect(errors()).toEqual([]);
    expect(loaded).toBeGreaterThan(0);
    expect(reloaded).toBe(Number(loaded) + 2 + 2 + 2);
  });

  describe('of a load holding records of an object the configuration deactivates', () => {
    /** Whether the org describes contacts as records the user may delete. */
    let contactsDeletable = false;

    beforeEach(() => {
      contactsDeletable = false;
      // The field the purge deactivates a contact by.
      tied.shape('Contact', { fields: [...TIED_DEFAULT_FIELDS, 'IsActive__c'] });
      store.set(
        'frozen:config',
        {
          rootObject: 'Account',
          axes: [],
          edgeCases: [],
          sasDir,
          undeletableObjects: { Contact: 'IsActive__c' },
        } satisfies FrozenProjectConfig,
        'frozen',
      );
      // As an org describes an object its user may not delete.
      const describeOf = tied.conn.describe;
      tied.conn.describe = async (object: string) => ({
        ...(await describeOf(object)),
        deletable: object !== 'Contact' || contactsDeletable,
      });
    });

    it('goes on, its purge deactivating them, rather than being refused for them at every reload', async () => {
      // Counted as records the user may not delete, and their account as one
      // kept for them, the reload was refused before its loader ran, again
      // after a removal, though the configuration says to deactivate them.
      await reload();

      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);
    });

    it('goes on when someone changed since the account a contact it deactivates hangs from: the purge keeps both', async () => {
      // Refused for the change, the reload had no way out: a removal told to
      // include it keeps the account all the same, for the contact its user
      // may not delete.
      Object.assign(tied.row('Account', ACCOUNT)!, {
        LastModifiedDate: SINCE,
        SystemModstamp: SINCE,
      });

      await reload();

      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the contact it deactivates', false, ['Contact']],
      ['that contact and its account', false, ['Contact', 'Account']],
      ['the contact it deactivates, one the user may delete', true, ['Contact']],
      [
        'that contact and its account, both of which the user may delete',
        true,
        ['Contact', 'Account'],
      ],
    ] as const)('goes on when someone changed since %s', async (_what, deletable, changed) => {
      // A contact is deactivated, never deleted, whatever the org's describe
      // says the user may delete: changed since, it refused every reload.
      contactsDeletable = deletable;
      for (const [object, recordId] of [
        ['Contact', CONTACT],
        ['Account', ACCOUNT],
      ] as const) {
        if (!(changed as readonly string[]).includes(object)) continue;
        Object.assign(tied.row(object, recordId)!, {
          LastModifiedDate: SINCE,
          SystemModstamp: SINCE,
        });
      }

      await reload();

      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);
    });

    it('is refused still for a contact changed since that a record made by hand hangs from', async () => {
      contactsDeletable = true;
      tied.shape('Contact', {
        children: [{ childSObject: 'CampaignMember', field: 'ContactId', cascadeDelete: true }],
      });
      tied.shape('CampaignMember', { references: { ContactId: ['Contact'] } });
      tied.add('CampaignMember', made(id('00v', 1), 'Made by hand', SINCE, { ContactId: CONTACT }));
      Object.assign(tied.row('Contact', CONTACT)!, {
        LastModifiedDate: SINCE,
        SystemModstamp: SINCE,
      });

      await reload();

      expect(loaderLoad).not.toHaveBeenCalled();
      expect(errors()[0]?.message).toContain('Contact (1: 1 changed since the load)');
    });

    it('is refused still for an account changed since that no such contact hangs from, which its purge deletes', async () => {
      tied.row('Contact', CONTACT)!.AccountId = null;
      Object.assign(tied.row('Account', ACCOUNT)!, {
        LastModifiedDate: SINCE,
        SystemModstamp: SINCE,
      });

      await reload();

      expect(loaderLoad).not.toHaveBeenCalled();
      expect(errors()[0]?.message).toContain('Account (1: 1 changed since the load)');
    });

    describe('one of whose accounts holds a contact made by hand since', () => {
      beforeEach(() => {
        // The load's own contact hangs from no account: only the contact made
        // by hand holds the load's account.
        tied.row('Contact', CONTACT)!.AccountId = null;
        tied.add(
          'Contact',
          made(BY_HAND, 'Made by hand', SINCE, { AccountId: ACCOUNT, IsActive__c: true }),
        );
      });

      it.each([
        ['the user may delete', true],
        ['the user may not delete', false],
      ])(
        'is refused as it is without the configuration, for a contact %s',
        async (_, deletable) => {
          // Named by its object alone, the contact made by hand read as one the
          // purge deactivates: the reload went on, and its purge deleted the
          // account, which took that contact along.
          contactsDeletable = deletable;

          await reload();

          expect(loaderLoad).not.toHaveBeenCalled();
          const [refusal] = errors();
          expect(refusal?.code).toBe('REPLACE_LEAVES_RECORDS');
          expect(refusal?.message).toContain(
            'Account (1: 1 kept for records that stay under them (Contact))',
          );
          expect(tied.ids('Contact')).toEqual([CONTACT, BY_HAND]);
        },
      );

      it('goes on once that contact is deactivated, which its refusal says', async () => {
        // The removal the refusal named alone does not take a contact its
        // user may not delete: the load's account stayed held, and the
        // reload refused.
        await reload();
        const [refusal] = errors();
        vi.mocked(deps.broker.postToWebview).mockClear();
        tied.row('Contact', BY_HAND)!.IsActive__c = false;
        await reload();

        expect(refusal?.message).toContain(
          'Or, for Account, deactivate what stays under them and is still active (Contact, by ' +
            'IsActive__c): the reload then keeps each in place with what it hangs from, beside ' +
            'the one it writes.',
        );
        expect(errors()).toEqual([]);
        expect(loaderLoad).toHaveBeenCalledTimes(1);
      });
    });

    it('goes on over a person account of the load, whose own contact, active still, is no one’s', async () => {
      const flagged = (object: string, more: string[]) =>
        tied.shape(object, { fields: [...TIED_DEFAULT_FIELDS, 'IsPersonAccount', ...more] });
      flagged('Account', ['PersonContactId']);
      flagged('Contact', ['IsActive__c']);
      tied.row('Contact', CONTACT)!.AccountId = null;
      Object.assign(tied.row('Account', ACCOUNT)!, {
        IsPersonAccount: true,
        PersonContactId: BY_HAND,
      });
      // The contact Salesforce makes with that account, which goes with it.
      const its = { AccountId: ACCOUNT, IsActive__c: true };
      tied.add(
        'Contact',
        made(BY_HAND, 'Its own', ACCOUNT_MADE, { ...its, IsPersonAccount: true }),
      );

      await reload();

      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);
    });

    it('goes on when what hangs from its account is a contact an earlier reload deactivated', async () => {
      // The purge keeps the account a contact it deactivates hangs from, and
      // that contact is no longer the load's: read as one made by hand, it
      // would refuse every reload after the first.
      tied.add(
        'Contact',
        made(BY_HAND, 'Deactivated', SINCE, { AccountId: ACCOUNT, IsActive__c: false }),
      );

      await reload();

      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);
    });

    describe('in an org that writes a relation to its account with each contact', () => {
      /** The relation the org wrote with the contact made by hand. */
      const ITS_RELATION = id('07k', 2);
      /** A relation of `contact` to `account`, made at `at`. */
      const relation = (recordId: string, contact: string, at: string, isDirect = true) =>
        made(recordId, 'Relation', at, {
          ContactId: contact,
          AccountId: ACCOUNT,
          IsDirect: isDirect,
        });

      beforeEach(() => {
        const cascade = (childSObject: string, field: string) => ({
          childSObject,
          field,
          cascadeDelete: true,
        });
        tied.shape('Account', {
          children: [
            cascade('Contact', 'AccountId'),
            cascade('AccountContactRelation', 'AccountId'),
          ],
        });
        tied.shape('Contact', { children: [cascade('AccountContactRelation', 'ContactId')] });
        tied.shape('AccountContactRelation', {
          fields: [...TIED_DEFAULT_FIELDS, 'IsDirect'],
          references: { ContactId: ['Contact'], AccountId: ['Account'] },
        });
        tied.add('AccountContactRelation', relation(id('07k', 1), CONTACT, CONTACT_MADE));
      });

      /** A contact someone made by hand under the load's account, as the org keeps it. */
      const madeByHand = (active: boolean, at = SINCE): void => {
        tied.add(
          'Contact',
          made(BY_HAND, 'Made by hand', at, { AccountId: ACCOUNT, IsActive__c: active }),
        );
        tied.add('AccountContactRelation', relation(ITS_RELATION, BY_HAND, at));
      };

      it('goes on over an inactive contact made by hand under its account, which stays with its relation', async () => {
        // Run for real, that relation alone held the account: the reload was
        // refused for it, and the removal its refusal named deletes the
        // contact.
        madeByHand(false);

        await reload();

        expect(errors()).toEqual([]);
        expect(loaderLoad).toHaveBeenCalledTimes(1);
        expect(tied.deletes.flatMap(({ ids }) => ids)).not.toContain(BY_HAND);
      });

      it('is let by the same way in its dry run', async () => {
        madeByHand(false);

        await handler.handle(
          buildMsg('frozen:load:preview', { targetOrgId: TARGET_ORG, reload: true }),
        );

        expect(errors('frozen:load:preview:error').map(({ message }) => message)).toEqual([
          'planned past the gate',
        ]);
      });

      it('is refused still over an active one, naming the contact and what frees the account, never its relation', async () => {
        madeByHand(true);

        await reload();
        const [refusal] = errors();
        vi.mocked(deps.broker.postToWebview).mockClear();
        tied.row('Contact', BY_HAND)!.IsActive__c = false;
        await reload();

        expect(refusal?.code).toBe('REPLACE_LEAVES_RECORDS');
        expect(refusal?.message).toContain(
          'Account (1: 1 kept for records that stay under them (Contact))',
        );
        expect(refusal?.message).toContain('(Contact, by IsActive__c)');
        // What it names, played: the reload goes on.
        expect(errors()).toEqual([]);
        expect(loaderLoad).toHaveBeenCalledTimes(1);
      });

      it('says of an active one made within a minute that a reload that sweeps leaves it in place, which it does', async () => {
        // Said to be taken first by a sweep, it was one the sweep leaves.
        madeByHand(true, '2026-11-03T10:00:22.000+0000');

        await reload();
        const [refusal] = errors();
        vi.mocked(deps.broker.postToWebview).mockClear();
        await reload({ sweep: true });

        expect(refusal?.message).toContain(
          "(Contact), 1 of them for what the target's automation likely made for the load, " +
            'which a reload that sweeps leaves in place, and them with it)',
        );
        expect(errors()).toEqual([]);
        expect(loaderLoad).toHaveBeenCalledTimes(1);
      });

      it('is refused still over a relation someone made to its account, for a contact of another', async () => {
        tied.add('Account', made(id('001', 9), 'Of someone', SINCE));
        tied.add(
          'Contact',
          made(BY_HAND, 'Of someone', SINCE, { AccountId: id('001', 9), IsActive__c: false }),
        );
        tied.add('AccountContactRelation', relation(ITS_RELATION, BY_HAND, SINCE, false));

        await reload();

        expect(loaderLoad).not.toHaveBeenCalled();
        expect(errors()[0]?.message).toContain(
          'Account (1: 1 kept for records that stay under them (AccountContactRelation))',
        );
      });
    });

    describe.each([
      ['take along', { cascadeDelete: true }],
      ['be refused over', { cascadeDelete: false, restrictedDelete: true }],
    ])('and a region above their account, whose delete would %s that account', (_, tie) => {
      const REGION = id('a02', 1);

      beforeEach(async () => {
        tied.shape('Region__c', {
          children: [{ childSObject: 'Account', field: 'Region__c', ...tie }],
        });
        tied.shape('Account', { references: { Region__c: ['Region__c'] } });
        tied.add('Region__c', made(REGION, 'Loaded region', ACCOUNT_MADE));
        tied.row('Account', ACCOUNT)!.Region__c = REGION;
        await loadStore().persist(
          new Map([
            ['Region__c-000001', REGION],
            ['Account-000001', ACCOUNT],
            ['Contact-000001', CONTACT],
          ]),
          {
            created: [
              { objectApiName: 'Region__c', referenceIds: ['Region__c-000001'] },
              { objectApiName: 'Account', referenceIds: ['Account-000001'] },
              { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
            ],
            startedAt: new Date(FIRST_WRITE),
            writtenBetween: { first: FIRST_WRITE, last: LAST_WRITE },
            runUserId: USER,
          },
        );
        // The reload as the loader runs it here: the contacts of the loads
        // before deactivated, what they hang from kept, and the three written
        // again, all of them recorded.
        let n = 10;
        loaderLoad.mockImplementation(async () => {
          const active = tied.ids('Contact').filter((c) => tied.row('Contact', c)?.IsActive__c);
          n++;
          const at = `2026-11-03T1${n - 10}:30:00.000Z`;
          const stamp = { LastModifiedDate: at, SystemModstamp: at };
          for (const contact of active) {
            Object.assign(tied.row('Contact', contact)!, { IsActive__c: false, ...stamp });
          }
          const written = [id('a02', n), id('001', n), id('003', n)];
          tied.add('Region__c', made(written[0], 'Region', at));
          tied.add('Account', made(written[1], 'Account', at, { Region__c: written[0] }));
          tied.add(
            'Contact',
            made(written[2], 'Contact', at, { AccountId: written[1], IsActive__c: true }),
          );
          const keys = ['Region__c-000001', 'Account-000001', 'Contact-000001'];
          await loadStore().persist(new Map(keys.map((key, i) => [key, written[i]])), {
            created: keys.map((key) => ({ objectApiName: key.split('-')[0], referenceIds: [key] })),
            startedAt: new Date(at),
            writtenBetween: { first: at, last: at },
            runUserId: USER,
            earlier: { settled: active },
          });
          return reloadReport();
        });
        tied.row('Contact', CONTACT)!.IsActive__c = true;
      });

      it.each([
        ['the user may delete', true],
        ['the user may not delete', false],
      ])('goes on at each reload, for a contact %s', async (__, deletable) => {
        // The purge keeps the region with the account a contact it
        // deactivates hangs from: counted as held by that account, the first
        // reload was refused, or the second, and no removal takes the contact.
        contactsDeletable = deletable;

        await reload();
        await reload();

        expect(errors()).toEqual([]);
        expect(loaderLoad).toHaveBeenCalledTimes(2);
        expect(tied.ids('Region__c')).toHaveLength(3);
      });

      it('is refused while a contact made by hand under the account is active, naming all it holds and what frees them', async () => {
        tied.add(
          'Contact',
          made(BY_HAND, 'Made by hand', SINCE, { AccountId: ACCOUNT, IsActive__c: true }),
        );

        await reload();
        const [refusal] = errors();
        vi.mocked(deps.broker.postToWebview).mockClear();
        const calls = loaderLoad.mock.calls.length;
        tied.row('Contact', BY_HAND)!.IsActive__c = false;
        await reload();

        expect(calls).toBe(0);
        expect(refusal?.code).toBe('REPLACE_LEAVES_RECORDS');
        expect(refusal?.message).toContain(
          'would leave 2 of their records in the org — Account (1: 1 kept for records that stay ' +
            'under them (Contact)); Region__c (1: 1 kept for records that stay under them (Account))',
        );
        expect(refusal?.message).toContain(
          'Or, for Account, deactivate what stays under them and is still active (Contact, by ' +
            'IsActive__c): the reload then keeps each in place with what it hangs from',
        );
        expect(errors()).toEqual([]);
        expect(loaderLoad).toHaveBeenCalledTimes(1);
      });

      it('is refused for an account made by hand under the region, which nothing deactivates', async () => {
        tied.add('Account', made(id('001', 9), 'Made by hand', SINCE, { Region__c: REGION }));

        await reload();

        expect(loaderLoad).not.toHaveBeenCalled();
        const [refusal] = errors();
        expect(refusal?.message).toContain(
          'would leave 1 of their records in the org — Region__c (1: 1 kept for records that ' +
            'stay under them (Account))',
        );
        expect(refusal?.message).not.toContain('deactivate');
      });

      it('does not say its purge takes along what came with the account it keeps', async () => {
        tied.shape('Account', {
          children: [
            { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
            { childSObject: 'Note__c', field: 'Account__c', cascadeDelete: true },
          ],
        });
        tied.shape('Note__c', { references: { Account__c: ['Account'] } });
        tied.add(
          'Note__c',
          made(id('a05', 1), 'Made with the account', ACCOUNT_MADE, { Account__c: ACCOUNT }),
        );

        await reload();

        expect(loaderLoad).toHaveBeenCalledTimes(1);
        expect(report()?.purge.cameAlong).toBeUndefined();
      });
    });

    it('is refused still when another object of the load is one the user may not delete', async () => {
      store.set(
        'frozen:config',
        { rootObject: 'Account', axes: [], edgeCases: [], sasDir } satisfies FrozenProjectConfig,
        'frozen',
      );

      await reload();

      expect(loaderLoad).not.toHaveBeenCalled();
      expect(errors()[0]?.message).toContain('Contact (1: 1 the user may not delete)');
      // No tick of the removal's question takes that contact, nor its account.
      expect(leaves()).toEqual([
        { objectApiName: 'Contact', ...stays(1) },
        { objectApiName: 'Account', ...stays(1) },
      ]);
    });

    it('says of an account someone changed, over a contact the user may not delete, that including the change does not take it', async () => {
      store.set(
        'frozen:config',
        { rootObject: 'Account', axes: [], edgeCases: [], sasDir } satisfies FrozenProjectConfig,
        'frozen',
      );
      Object.assign(tied.row('Account', ACCOUNT)!, {
        LastModifiedDate: SINCE,
        SystemModstamp: SINCE,
      });

      await reload();

      expect(leaves()).toEqual([
        { objectApiName: 'Contact', ...stays(1) },
        { objectApiName: 'Account', ...stays(1) },
      ]);
    });

    it('says of a contact its purge would deactivate, changed since, that a removal of the load leaves it unless told to include it', async () => {
      // The refusal counts it as kept in place; the removal it sends to
      // deactivates nothing, and keeps it for its change.
      contactsDeletable = true;
      tied.row('Contact', CONTACT)!.AccountId = null;
      for (const [object, recordId] of [
        ['Contact', CONTACT],
        ['Account', ACCOUNT],
      ] as const) {
        Object.assign(tied.row(object, recordId)!, {
          LastModifiedDate: SINCE,
          SystemModstamp: SINCE,
        });
      }

      await reload();

      expect(errors()[0]?.message).toContain('Account (1: 1 changed since the load)');
      expect(errors()[0]?.message).not.toContain('Contact (1');
      expect(leaves()).toEqual([
        { objectApiName: 'Contact', ...stays(1, { withChanged: 0 }) },
        { objectApiName: 'Account', ...stays(1, { withChanged: 0 }) },
      ]);
    });
  });

  describe('of a load one of whose accounts holds a contact that came with it, to which someone added a campaign member since', () => {
    /** The contact the target's automation made as the load wrote the account. */
    const CAME_WITH_IT = id('003', 3);
    /** A campaign member someone else added to that contact, seven minutes later. */
    const MEMBER = id('00v', 1);
    const COLLEAGUE = id('005', 2);

    beforeEach(() => {
      tied.shape('Contact', {
        references: { AccountId: ['Account'] },
        children: [{ childSObject: 'CampaignMember', field: 'ContactId', cascadeDelete: true }],
      });
      tied.shape('CampaignMember', { references: { ContactId: ['Contact'] } });
      tied.add(
        'Contact',
        made(CAME_WITH_IT, 'Made with the account', ACCOUNT_MADE, { AccountId: ACCOUNT }),
      );
      tied.add('CampaignMember', {
        ...made(MEMBER, 'Added by hand', SINCE, { ContactId: CAME_WITH_IT }),
        CreatedById: COLLEAGUE,
        LastModifiedById: COLLEAGUE,
      });
    });

    it('is refused before anything is written, naming both, and the member stays', async () => {
      // Read one level down only, the contact came with the load and went with
      // the account; the org took the campaign member along with the contact,
      // and the reload said success.
      await reload();

      expect(loaderLoad).not.toHaveBeenCalled();
      expect(tied.deletes).toEqual([]);
      expect(tied.ids('CampaignMember')).toEqual([MEMBER]);
      expect(tied.ids('Contact')).toEqual([CONTACT, CAME_WITH_IT]);
      const [refusal] = errors();
      expect(refusal?.code).toBe('REPLACE_LEAVES_RECORDS');
      expect(refusal?.message).toContain(
        'A removal of the loads this reload replaces would leave 1 of their records in the org — ' +
          'Account (1: 1 kept for records that stay under them (Contact, CampaignMember))',
      );
      expect(refusal?.message).toContain(
        'those changed since, and what was added under them since, are deleted too when the removal is told to include them, whoever changed or made them',
      );
    });

    it('is refused the same way by its dry run', async () => {
      await handler.handle(
        buildMsg('frozen:load:preview', { targetOrgId: TARGET_ORG, reload: true }),
      );

      expect(errors('frozen:load:preview:error')[0]).toMatchObject({
        code: 'REPLACE_LEAVES_RECORDS',
        message: expect.stringContaining(
          'Account (1: 1 kept for records that stay under them (Contact, CampaignMember))',
        ),
      });
      expect(tied.deletes).toEqual([]);
    });

    it('goes on, the contact going with the account, once that member is no longer the contact’s', async () => {
      tied.row('CampaignMember', MEMBER)!.ContactId = null;

      await reload();

      expect(errors()).toEqual([]);
      expect(loaderLoad).toHaveBeenCalledTimes(1);
      expect(tied.ids('Contact')).toEqual([]);
      expect(tied.ids('CampaignMember')).toEqual([MEMBER]);
    });
  });

  describe('refused by its loader, which finds hanging from what the purge deletes a record it finds again', () => {
    const refused = () =>
      new ReloadTakesAlongError([{ objectApiName: 'Quote', count: 1, under: ['Opportunity'] }]);

    it('says so under the code of a reload that cannot replace the loads before it, nothing written', async () => {
      loaderLoad.mockRejectedValue(refused());

      await reload();

      expect(errors()[0]).toMatchObject({
        code: 'REPLACE_LEAVES_RECORDS',
        message: expect.stringContaining('Quote (1, under Opportunity)'),
      });
      expect(tied.deletes).toEqual([]);
      expect(
        new AuditTrailStore(store).list().entries.find((entry) => entry.action === 'frozen_load'),
      ).toMatchObject({ outcome: 'stopped', details: { code: 'REPLACE_LEAVES_RECORDS' } });
    });

    it('says so the same way in its dry run', async () => {
      loaderPlan.mockRejectedValue(refused());

      await handler.handle(
        buildMsg('frozen:load:preview', { targetOrgId: TARGET_ORG, reload: true }),
      );

      expect(errors('frozen:load:preview:error')[0]).toMatchObject({
        code: 'REPLACE_LEAVES_RECORDS',
        message: expect.stringContaining('Quote (1, under Opportunity)'),
      });
    });
  });

  describe('of a load one of whose accounts holds a contact made a few seconds after it, as the load’s user', () => {
    /** Twenty seconds after the account: what the target's automation may make for it. */
    const SOON_AFTER = '2026-11-03T10:00:22.000+0000';

    beforeEach(() => {
      tied.add('Contact', made(BY_HAND, 'Made soon after', SOON_AFTER, { AccountId: ACCOUNT }));
    });

    it('is refused without a sweep, saying a sweep takes it first', async () => {
      await reload();

      const [refusal] = errors();
      expect(refusal?.code).toBe('REPLACE_LEAVES_RECORDS');
      expect(refusal?.message).toContain(
        "Account (1: 1 kept for records that stay under them (Contact), 1 of them for what the target's automation likely made for the load, which a sweep deletes first)",
      );
      expect(leaves()).toEqual([
        { objectApiName: 'Account', ...stays(1, { withSweep: 0, withChanged: 0 }) },
      ]);
      expect(tied.ids('Contact')).toEqual([CONTACT, BY_HAND]);
    });

    it('goes on with a sweep, which takes it before the purge', async () => {
      await reload({ sweep: true });

      expect(errors().map((error) => error.code)).not.toContain('REPLACE_LEAVES_RECORDS');
      expect(loaderLoad).toHaveBeenCalledTimes(1);
      expect(tied.ids('Contact')).toEqual([]);
    });
  });
});
