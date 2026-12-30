/**
 * The removal of a Frozen load, its preview and the reload that replaces it,
 * when someone else changed the load's records while it was still writing, or
 * the load was killed as it filled in their lookups.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  BaseMessage,
  ForgeLastModified,
  FrozenProjectConfig,
  FrozenRemovalPreview,
  FrozenRemovalResult,
  ForgeTargetAutomation,
} from '@sandforge/shared';

import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { updateRowsOf } from '../../modules/forge/updatesSent.js';
import { SasReferenceIdMappingStore } from '../../modules/frozendataset/SasReferenceIdMappingStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import {
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  type MemoryOrgRequest,
} from '../../test/memoryRemovalOrg.js';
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

const mockGetConn = vi.mocked(getJsforceConnection);

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const TARGET_ORG = 'org-dev';
const ORGANIZATION = '00DXX00000AbCdE2A1';
const COLLEAGUE = id('005', 77);
const INTEGRATION = id('005', 66);
const ACCOUNTS = [1, 2, 3].map((n) => id('001', n));
const CONTACTS = [1, 2, 3, 4, 5, 6].map((n) => id('003', n));

/** The load wrote for five minutes, as the target dated it. */
const LOAD_STARTED = '2026-09-20T10:00:00.000Z';
const LOAD_ENDED = '2026-09-20T10:05:00.000Z';
const at = (time: string): string => `2026-09-20T${time}.000Z`;

const AUDIT_FIELDS = [
  'Id',
  'CreatedById',
  'CreatedDate',
  'LastModifiedDate',
  'LastModifiedById',
  'SystemModstamp',
];

/** The flow of the target that opens a follow-up on each contact created. */
const OPENS_A_FOLLOW_UP = {
  objectsRead: ['Account', 'Contact'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Open_Follow_Up',
          label: 'Open follow-up',
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [],
          creates: ['Follow_Up__c'],
        },
      ],
      triggers: [],
    },
  ],
  unread: [],
} as unknown as ForgeTargetAutomation;

describe('frozen:remove, of a load whose records someone changed while it wrote', () => {
  let sasDir: string;
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  let registry: BackgroundOperationRegistry;
  let org: MemoryRemovalOrg;

  const buildMsg = (type: string, payload: Record<string, unknown>): InboundRequest =>
    inboundRequest({ id: `req-${type}`, type, timestamp: Date.now(), payload } as BaseMessage);
  const lastOf = <T>(type: string): T | undefined =>
    vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as BaseMessage & { payload: T })
      .filter((m) => m.type === type)
      .at(-1)?.payload;
  const named = { targetOrgId: TARGET_ORG, loadedAt: LOAD_ENDED };
  const remove = async (payload: Record<string, unknown> = {}): Promise<FrozenRemovalResult> => {
    await handler.handle(buildMsg('frozen:remove', { ...named, ...payload }));
    const answer = lastOf<{ result: FrozenRemovalResult }>('frozen:remove:response');
    if (!answer) throw new Error(JSON.stringify(lastOf('frozen:remove:error')));
    return answer.result;
  };
  const of = (
    result: { objects: Array<{ objectApiName: string; reasons?: string[] }> },
    name: string,
  ) => result.objects.find((object) => object.objectApiName === name);
  const changed = (object: string, record: string, time: string, by: string): void => {
    org.edit(object, record, { Description: 'changed' }, by);
    org.touch(object, record, at(time));
  };
  const integrated = (): void => {
    for (const account of ACCOUNTS) changed('Account', account, '10:01:03', INTEGRATION);
    for (const contact of CONTACTS) changed('Contact', contact, '10:03:03', INTEGRATION);
  };

  const keys = (prefix: string, ids: string[]): Array<[string, string]> =>
    ids.map((record, i) => [`${prefix}-${String(i + 1).padStart(6, '0')}`, record]);
  /**
   * The load, its connection having told it that someone changed the contacts
   * `told`, or itself having `found` some changed before it wrote to them again.
   */
  const loaded = async ({
    told = [],
    found,
  }: { told?: string[]; found?: ForgeLastModified } = {}): Promise<void> => {
    const accounts = keys('Account', ACCOUNTS);
    const contacts = keys('Contact', CONTACTS);
    const store = new SasReferenceIdMappingStore(sasDir, {
      orgId: TARGET_ORG,
      organizationId: ORGANIZATION,
      now: () => new Date(LOAD_ENDED),
    });
    await inItsOwnRun(async () => {
      const journal = store.journal(new Date(LOAD_STARTED));
      changedAsItWrote('Contact', told);
      if (found) {
        journal.created('Contact', contacts);
        journal.changedBefore?.(found);
      }
      await store.persist(new Map([...accounts, ...contacts]), {
        created: [
          { objectApiName: 'Account', referenceIds: accounts.map(([key]) => key) },
          { objectApiName: 'Contact', referenceIds: contacts.map(([key]) => key) },
        ],
        startedAt: new Date(LOAD_STARTED),
        writtenBetween: { first: at('10:01:00'), last: at('10:05:00') },
        runUserId: MEMORY_ORG_USER,
      });
      await journal.close();
    });
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-meanwhile-'));
    const config: FrozenProjectConfig = {
      rootObject: 'Account',
      axes: [],
      edgeCases: [],
      sasDir,
    };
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
    registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);

    org = new MemoryRemovalOrg({
      Account: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
      // The org refuses to delete a contact a follow-up names.
      Contact: [{ childSObject: 'Follow_Up__c', field: 'Contact__c', restrictedDelete: true }],
    });
    const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    for (const Id of ACCOUNTS) org.add('Account', { Id, ...by }, at('10:01:00'));
    for (const [i, Id] of CONTACTS.entries()) {
      org.add('Contact', { Id, AccountId: ACCOUNTS[i % 3], ...by }, at('10:03:00'));
    }
    org.add('Organization', { Id: ORGANIZATION });
    for (const [Id, Name] of [
      [MEMORY_ORG_USER, 'Load'],
      [COLLEAGUE, 'Colleague'],
      [INTEGRATION, 'Integration'],
    ]) {
      org.add('User', { Id, UserType: 'Standard', Name });
    }
    mockGetConn.mockResolvedValue({
      limitInfo: undefined,
      version: '66.0',
      request: (asked: MemoryOrgRequest) => org.request(asked),
      query: (soql: string, options?: { scanAll?: boolean }) =>
        options?.scanAll ? org.queryAll(soql) : org.query(soql),
      describe: async (name: string) => ({
        ...((await org.describe(name)) as object),
        deletable: true,
        fields: [
          ...AUDIT_FIELDS.map((field) => ({ name: field, label: field, type: 'string' })),
          ...(name === 'Follow_Up__c'
            ? [
                {
                  name: 'Contact__c',
                  label: 'Contact',
                  type: 'reference',
                  referenceTo: ['Contact'],
                },
              ]
            : []),
        ],
      }),
      describeGlobal: () => org.describeGlobal(),
      soap: {
        getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
        getUserInfo: async () => ({ userId: await org.userId() }),
      },
      sobject: (name: string) => ({
        destroy: (ids: string[]) => org.destroy(name, ids),
        update: (records: Array<Record<string, unknown>>) => org.update(name, records),
      }),
    } as never);

    await loaded();
  });

  afterEach(() => {
    fs.rmSync(sasDir, { recursive: true, force: true });
  });

  it('keeps the contact a colleague changed, with its account, twice, and takes it once told to', async () => {
    changed('Contact', CONTACTS[0], '10:04:00', COLLEAGUE);

    const first = await remove();

    expect(first.status).toBe('partial');
    expect(of(first, 'Contact')).toMatchObject({
      deleted: 5,
      keptChanged: 1,
      keptChangedDuring: 1,
    });
    expect(of(first, 'Account')).toMatchObject({ deleted: 2, keptDependents: 1 });

    // Alone among what is left, it is still theirs: counted by the first.
    const second = await remove();
    expect(of(second, 'Contact')).toMatchObject({ deleted: 0, keptChangedDuring: 1 });
    expect(org.all('Contact').map((row) => row.Id)).toEqual([CONTACTS[0]]);

    await remove({ includeChanged: true });
    expect(org.all('Contact')).toEqual([]);
    expect(org.all('Account')).toEqual([]);
  });

  it('keeps the contact the load’s own user changed while a call of it waited, with its account, twice, and takes it once told to', async () => {
    changed('Contact', CONTACTS[0], '10:04:00', MEMORY_ORG_USER);
    await loaded({ told: [CONTACTS[0]] });

    const first = await remove();

    expect(first.status).toBe('partial');
    expect(of(first, 'Contact')).toMatchObject({ deleted: 5, keptChanged: 1 });
    expect(of(first, 'Account')).toMatchObject({ deleted: 2, keptDependents: 1 });
    expect(of(await remove(), 'Contact')).toMatchObject({ deleted: 0, keptChanged: 1 });
    expect(org.all('Contact')).toMatchObject([{ Id: CONTACTS[0], Description: 'changed' }]);

    await remove({ includeChanged: true });
    expect(org.all('Contact')).toEqual([]);
    expect(org.all('Account')).toEqual([]);
  });

  it('keeps the contact a colleague changed before the load gave it its manager, the load the last to change it', async () => {
    const [contact] = CONTACTS;
    changed('Contact', contact, '10:04:30', MEMORY_ORG_USER);
    await loaded({
      found: {
        objectApiName: 'Contact',
        records: 0,
        by: [],
        before: [{ id: contact, at: at('10:04:00'), by: COLLEAGUE }],
      },
    });

    await handler.handle(buildMsg('frozen:remove:preview', named));
    const preview = lastOf<{ preview: FrozenRemovalPreview }>('frozen:remove:preview:response');
    expect(of(preview?.preview ?? { objects: [] }, 'Contact')).toMatchObject({
      toDelete: 5,
      keptChangedDuring: 1,
    });

    // Twice: the load still says it, once a removal took the others.
    for (const deleted of [5, 0]) {
      expect(of(await remove(), 'Contact')).toMatchObject({ deleted, keptChangedDuring: 1 });
    }
    expect(org.all('Contact').map((row) => row.Id)).toEqual([contact]);
  });

  it('takes everything of an org whose integration writes to each record it is given, and names it', async () => {
    integrated();

    const result = await remove();

    expect(result.status).toBe('success');
    expect(of(result, 'Contact')).toMatchObject({
      deleted: 6,
      keptChanged: 0,
      redatedByAutomation: { count: 6, users: [INTEGRATION] },
    });
    expect(result.userNames).toEqual({ [INTEGRATION]: 'Integration' });
    expect(org.all('Account')).toEqual([]);
  });

  it('takes the integration’s records of a removal cut part way, run again', async () => {
    integrated();
    org.beforeDelete = () => registry.abort('req-frozen:remove');

    const cut = await remove();
    expect(cut.status).toBe('cancelled');
    expect(org.all('Contact')).toEqual([]);
    expect(org.all('Account')).toHaveLength(3);

    org.beforeDelete = undefined;
    const again = await remove();
    expect(again.status).toBe('success');
    expect(org.all('Account')).toEqual([]);
  });

  it.each([
    { who: 'a colleague', by: COLLEAGUE },
    { who: 'the user it deletes as', by: MEMORY_ORG_USER },
  ])(
    'keeps the account $who corrected between a removal cut part way and the next, and refuses the reload over it',
    async ({ by }) => {
      org.beforeDelete = () => registry.abort('req-frozen:remove');
      expect((await remove()).status).toBe('cancelled');
      expect(org.all('Account')).toHaveLength(3);
      org.beforeDelete = undefined;
      org.edit('Account', ACCOUNTS[0], { Description: 'Typed' }, by);

      await handler.handle(buildMsg('frozen:load', { targetOrgId: TARGET_ORG, reload: true }));
      expect(lastOf<{ code: string }>('frozen:load:error')?.code).toBe('REPLACE_LEAVES_RECORDS');

      const again = await remove();

      expect(again.status).toBe('partial');
      expect(of(again, 'Account')).toMatchObject({ deleted: 2, keptChanged: 1 });
      expect(org.all('Account')).toEqual([
        expect.objectContaining({ Id: ACCOUNTS[0], Description: 'Typed' }),
      ]);
    },
  );

  it('refuses the reload that would leave the colleague’s contact beside what it writes, not one an integration dated', async () => {
    const reload = async () => {
      vi.mocked(deps.broker.postToWebview).mockClear();
      await handler.handle(buildMsg('frozen:load', { targetOrgId: TARGET_ORG, reload: true }));
      return lastOf<{ code: string; message: string }>('frozen:load:error');
    };
    integrated();
    expect((await reload())?.code).not.toBe('REPLACE_LEAVES_RECORDS');

    changed('Contact', CONTACTS[0], '10:04:00', COLLEAGUE);
    const refused = await reload();

    expect(refused?.code).toBe('REPLACE_LEAVES_RECORDS');
    expect(refused?.message).toContain(
      'Contact (1: 1 changed by someone else while the load was still writing)',
    );
    expect(org.all('Contact')).toHaveLength(6);
  });

  const preview = async (payload: Record<string, unknown> = {}): Promise<FrozenRemovalPreview> => {
    vi.mocked(deps.broker.postToWebview).mockClear();
    await handler.handle(buildMsg('frozen:remove:preview', { ...named, ...payload }));
    const answer = lastOf<{ preview: FrozenRemovalPreview }>('frozen:remove:preview:response');
    if (!answer) throw new Error(JSON.stringify(lastOf('frozen:remove:preview:error')));
    return answer.preview;
  };

  describe('killed as it filled in whom its contacts report to', () => {
    /** The last line of its journal that names a record it created. */
    const LAST_LINE = at('10:03:00');
    const killed = { targetOrgId: TARGET_ORG, loadedAt: LAST_LINE };
    /** Four contacts, sent to report to the last one five seconds after it. */
    const SENT = CONTACTS.slice(0, 4).map((Id) => ({ Id, ReportsToId: CONTACTS[5] }));

    /** The journal of a load killed as it sent `sent`, which the org then ended. */
    const killedSending = (sent = SENT): void => {
      for (const file of fs.readdirSync(sasDir)) fs.rmSync(path.join(sasDir, file));
      const created = (prefix: string, ids: string[]) =>
        ids.map((record, i) => [`${prefix}-${String(i + 1).padStart(6, '0')}`, record]);
      const lines = [
        // A process that is not running.
        { journal: { startedAt: LOAD_STARTED, pid: 2_147_483_646, runUserId: MEMORY_ORG_USER } },
        { at: at('10:00:59'), object: 'Account', sending: 3 },
        { at: at('10:01:00'), object: 'Account', created: created('Account', ACCOUNTS) },
        { at: at('10:02:59'), object: 'Contact', sending: 6 },
        { at: LAST_LINE, object: 'Contact', created: created('Contact', CONTACTS) },
        [
          'updating',
          '1',
          'Contact',
          at('10:03:05'),
          updateRowsOf(sent).map(({ fields, records }) => [fields, records]),
        ],
      ];
      fs.writeFileSync(
        path.join(
          sasDir,
          `referenceid-mapping.${TARGET_ORG}.load-${Date.parse(LOAD_STARTED)}.ndjson`,
        ),
        lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
      );
      // The org ended it well after that line, whatever became of the load.
      for (const { Id, ...values } of sent) {
        org.edit('Contact', Id, values, MEMORY_ORG_USER);
        org.touch('Contact', Id, at('10:03:20'));
      }
    };

    it('takes them with their accounts, as its preview says', async () => {
      killedSending();
      const read = await preview(killed);
      expect(of(read, 'Contact')).toMatchObject({ toDelete: 6, changedSince: 0, keptChanged: 0 });
      expect(of(read, 'Account')).toMatchObject({ toDelete: 3, keptDependents: 0 });
      expect(org.deletes).toEqual([]);

      const result = await remove(killed);

      expect(result.status).toBe('success');
      expect(of(result, 'Contact')).toMatchObject({ deleted: 6, keptChanged: 0 });
      for (const said of [read, result]) {
        expect(of(said, 'Contact')?.reasons).toEqual([
          expect.stringMatching(/^4 record\(s\) .* taken for what that update wrote/),
        ]);
        expect(of(said, 'Account')?.reasons).toEqual([]);
      }
      expect(org.all('Contact')).toEqual([]);
      expect(org.all('Account')).toEqual([]);
    });

    it('keeps the one given another value, the one someone else changed and the one changed again later', async () => {
      killedSending();
      const [another, colleagues, again] = CONTACTS;
      org.edit('Contact', another, { ReportsToId: CONTACTS[4] }, MEMORY_ORG_USER);
      org.touch('Contact', another, at('10:03:20'));
      changed('Contact', colleagues, '10:03:20', COLLEAGUE);
      changed('Contact', again, '10:03:50', MEMORY_ORG_USER);

      const kept = { keptChanged: 3 };
      expect(of(await preview(killed), 'Contact')).toMatchObject({ toDelete: 3, ...kept });
      const result = await remove(killed);

      expect(result.status).toBe('partial');
      expect(of(result, 'Contact')).toMatchObject({ deleted: 3, ...kept });
      expect(org.all('Contact').map((row) => row.Id)).toEqual([another, colleagues, again]);
      expect(org.all('Account')).toHaveLength(3);
    });

    it.each([
      ['alone in the call', SENT.slice(0, 1)],
      ['each of the call', SENT],
    ])(
      'keeps those its own user came back to minutes after, %s, with their accounts, until told to take them',
      async (_which, sent) => {
        killedSending(sent);
        for (const { Id } of sent) {
          org.edit('Contact', Id, { Phone: '1' }, MEMORY_ORG_USER);
          org.touch('Contact', Id, at('10:08:20'));
        }
        const theirs = sent.map(({ Id }) => Id);
        const kept = { keptChanged: theirs.length };

        expect(of(await preview(killed), 'Contact')).toMatchObject({
          toDelete: 6 - theirs.length,
          ...kept,
        });
        const result = await remove(killed);

        expect(result.status).toBe('partial');
        expect(of(result, 'Contact')).toMatchObject({ deleted: 6 - theirs.length, ...kept });
        expect(org.all('Contact').map((row) => row.Id)).toEqual(theirs);

        await remove({ ...killed, includeChanged: true });
        expect(org.all('Contact')).toEqual([]);
        expect(org.all('Account')).toEqual([]);
      },
    );

    it.each([
      ['refused for none of them', false],
      ['refused over the one its own user came back to', true],
    ])('is replaced by a reload, %s', async (_what, back) => {
      killedSending(back ? SENT.slice(0, 1) : SENT);
      if (back) changed('Contact', CONTACTS[0], '10:08:20', MEMORY_ORG_USER);

      await handler.handle(buildMsg('frozen:load', { targetOrgId: TARGET_ORG, reload: true }));

      const code = lastOf<{ code: string }>('frozen:load:error')?.code;
      if (back) expect(code).toBe('REPLACE_LEAVES_RECORDS');
      else expect(code).not.toBe('REPLACE_LEAVES_RECORDS');
    });
  });

  it('says in the preview what the removal then keeps, and what it keeps for it', async () => {
    changed('Contact', CONTACTS[0], '10:04:00', COLLEAGUE);

    const read = await preview();

    expect(of(read, 'Contact')).toMatchObject({
      toDelete: 5,
      keptChanged: 1,
      keptChangedDuring: 1,
      keptDependents: 0,
    });
    expect(of(read, 'Account')).toMatchObject({
      toDelete: 2,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
  });

  it('counts in the preview what the load wrote under a record that stays, as the removal says it', async () => {
    changed('Account', ACCOUNTS[0], '10:04:00', COLLEAGUE);
    const taken = { takenUnderKept: { count: 2, objects: ['Contact'] } };

    expect(of(await preview(), 'Account')).toMatchObject({ toDelete: 2, keptChanged: 1, ...taken });
    expect(of(await remove(), 'Account')).toMatchObject({ deleted: 2, keptChanged: 1, ...taken });
  });

  it('counts a contact kept for what the target’s flow made under it, and to delete once its sweep takes that', async () => {
    handler.setTargetAutomation({ read: vi.fn(async () => OPENS_A_FOLLOW_UP) });
    const made = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
    org.add('Follow_Up__c', { Id: id('a0F', 1), Contact__c: CONTACTS[0], ...made }, at('10:03:01'));

    const alone = await preview();
    expect(of(alone, 'Contact')).toMatchObject({
      toDelete: 5,
      keptDependents: 1,
      heldBy: ['Follow_Up__c'],
      heldByAutomation: 1,
    });
    expect(of(alone, 'Account')).toMatchObject({ toDelete: 2, keptDependents: 1 });

    const swept = await preview({ sweep: true });
    expect(of(swept, 'Contact')).toMatchObject({ toDelete: 6, keptDependents: 0 });
    expect(of(swept, 'Account')).toMatchObject({ toDelete: 3, keptDependents: 0 });
    expect(swept.sweepEnd).toEqual({ status: 'success' });
    expect(alone).not.toHaveProperty('sweepEnd');
    expect(org.deletes).toEqual([]);

    await remove({ sweep: true });
    for (const object of ['Follow_Up__c', 'Contact', 'Account'])
      expect(org.all(object)).toEqual([]);
  });
});
