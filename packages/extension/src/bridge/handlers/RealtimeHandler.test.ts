import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BaseMessage, SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { RealtimeHandler, type RealtimeOrgAccess } from './RealtimeHandler';
import { AuditTrailStore } from '../../modules/audit/auditTrail';
import type { ConfigStore } from '../../core/storage/ConfigStore';
import type { HandlerDeps, InboundRequest } from './HandlerTypes';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import {
  SubscriptionRefused,
  type CometdTransport,
} from '../../modules/realtime/cometdTransport.js';
import type { DescribedField, OrgReader } from '../../modules/realtime/RealtimeApplier.js';
import type { OperationOutcome } from '../../modules/sync/DataSync.js';
import { ContactPointNeutralizer } from '../../modules/forge/stages/ContactPointNeutralizer.js';
import { sayIn } from '../../test/sayIn.js';
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';

/** Config store held in memory, with the category reads SyncConfigStore makes. */
function memoryConfigStore() {
  const data = new Map<string, { value: string; category: string }>();
  return {
    get: <T>(key: string): T | undefined => {
      const entry = data.get(key);
      return entry ? (JSON.parse(entry.value) as T) : undefined;
    },
    set: <T>(key: string, value: T, category = 'general'): void => {
      data.set(key, { value: JSON.stringify(value), category });
    },
    delete: (key: string): boolean => data.delete(key),
    getByCategory: (category: string): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of data) {
        if (entry.category === category) out[key] = JSON.parse(entry.value);
      }
      return out;
    },
  };
}

const LEAD_FIELDS: DescribedField[] = [
  { name: 'Id', type: 'id', createable: false, updateable: false },
  { name: 'Ext__c', type: 'string', createable: true, updateable: true },
  { name: 'Title', type: 'string', createable: true, updateable: true },
  { name: 'Company', type: 'string', createable: true, updateable: true },
  { name: 'Name', type: 'string', createable: false, updateable: false, nameField: true },
  { name: 'LastModifiedDate', type: 'datetime', createable: false, updateable: false },
];

/** An org answering `SELECT … FROM Lead WHERE <field> IN (…)` from memory. */
function memoryReader(
  rows: Array<Record<string, unknown>>,
  options: { encryptedTitle?: boolean; permissionUnread?: string } = {},
): OrgReader {
  return {
    async query(soql) {
      // The user it reads as views no encrypted data in clear.
      if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
        if (options.permissionUnread !== undefined) throw new Error(options.permissionUnread);
        return [{ PermissionsViewEncryptedData: false }];
      }
      const match = /FROM Lead WHERE (\w+) IN \((.*)\)/.exec(soql);
      if (!match) throw new Error(`unexpected query: ${soql}`);
      const values = match[2].split(', ').map((v) => v.replace(/^'|'$/g, ''));
      return rows.filter((row) => values.includes(String(row[match[1]])));
    },
    async describe(objectApiName) {
      if (objectApiName !== 'Lead') throw new Error(`NOT_FOUND: ${objectApiName}`);
      const fields = LEAD_FIELDS.map((field) =>
        options.encryptedTitle && field.name === 'Title'
          ? { ...field, type: 'encryptedstring' }
          : field,
      );
      return { fields: [...fields, { name: 'Ext__c', externalId: true } as DescribedField] };
    },
  };
}

/** A CometD connection whose channels the test decides, and on which it sends. */
function fakeTransport(refused: Record<string, string> = {}) {
  const handlers = new Map<string, (message: unknown) => void>();
  let down: ((reason: string) => void) | undefined;
  let network: ((answers: boolean) => void) | undefined;
  const transport: CometdTransport = {
    subscribe: vi.fn(async (channel: string, _from: number, onMessage: (m: unknown) => void) => {
      if (refused[channel]) throw new SubscriptionRefused(channel, refused[channel]);
      handlers.set(channel, onMessage);
    }),
    onDown: (listener) => {
      down = listener;
    },
    onNetwork: (listener) => {
      network = listener;
    },
    heardAt: () => undefined,
    disconnect: vi.fn(),
  };
  return {
    transport,
    send: (channel: string, message: unknown) => handlers.get(channel)?.(message),
    goDown: (reason: string) => down?.(reason),
    /** The org answers no more, or answers again. */
    answers: (again: boolean) => network?.(again),
  };
}

const COMMIT = Date.parse('2026-09-23T10:00:00.000Z');

function leadUpdate(replayId: number, title: string) {
  return {
    event: { replayId },
    payload: {
      ChangeEventHeader: {
        entityName: 'Lead',
        changeType: 'UPDATE',
        recordIds: ['00QSOURCE0000001AA'],
        commitTimestamp: COMMIT,
        changedFields: ['Title'],
      },
      Title: title,
    },
  };
}

function setup(
  options: {
    refused?: Record<string, string>;
    targetRows?: Array<Record<string, unknown>>;
    orgType?: string;
    toolingRows?: Array<Record<string, unknown>>;
    /** Leave the Production Guard unwired, as a host that forgot it would. */
    noGuard?: boolean;
    /** The source's Title an encrypted field, read masked. */
    encryptedTitle?: boolean;
    /** Why the source would not say whether its user views encrypted data. */
    permissionUnread?: string;
    /** The language the editor is set to; English when absent. */
    language?: string;
  } = {},
) {
  const broker = createMockBroker();
  const configStore = memoryConfigStore();
  let n = 0;
  const deps = {
    log: vi.fn(),
    broker,
    configStore,
    orgManager: { getOrg: vi.fn(() => ({ orgType: options.orgType ?? 'Sandbox' })) },
    nextId: () => `ext-${++n}`,
    infraServices: options.noGuard ? undefined : { productionGuard: new ProductionGuard() },
    ...(options.language ? { say: sayIn(options.language) } : {}),
  } as unknown as HandlerDeps;
  const transport = fakeTransport(options.refused);
  const source = memoryReader([{ Id: '00QSOURCE0000001AA', Ext__c: 'K1' }], {
    encryptedTitle: options.encryptedTitle === true,
    ...(options.permissionUnread !== undefined
      ? { permissionUnread: options.permissionUnread }
      : {}),
  });
  const target = memoryReader(
    options.targetRows ?? [
      {
        Id: '00QTARGET0000001AA',
        Ext__c: 'K1',
        Title: 'Old',
        LastModifiedDate: '2026-09-23T09:00:00.000+0000',
      },
    ],
  );
  const writes: Array<{ config: SyncObjectConfig; records: Record<string, unknown>[] }> = [];
  /** What each write was given to neutralize the emails and phone numbers with. */
  const neutralizers: Array<ContactPointNeutralizer | undefined> = [];
  const access: RealtimeOrgAccess = {
    openTransport: vi.fn(async () => transport.transport),
    reader: vi.fn((orgId: string) => (orgId === 'org-source' ? source : target)),
    writer: vi.fn(
      () =>
        async (
          config: SyncObjectConfig,
          records: Record<string, unknown>[],
          contactPoints?: ContactPointNeutralizer,
        ) => {
          writes.push({ config, records });
          neutralizers.push(contactPoints);
          const outcomes: OperationOutcome[] = records.map(() => ({
            id: '00QTARGET0000001AA',
            success: true,
            errors: [],
          }));
          return { outcomes, notes: [] };
        },
    ),
    tooling: vi.fn(async () => options.toolingRows ?? []),
  };
  const handler = new RealtimeHandler(deps, access);
  const posted = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
    broker.postToWebview.mock.calls.map(
      ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
    );
  const ofType = (type: string) => posted().filter((m) => m.type === type);
  return { handler, access, transport, writes, neutralizers, configStore, posted, ofType };
}

let requestCounter = 0;
function request(type: string, payload?: Record<string, unknown>): InboundRequest {
  return inboundRequest({
    id: `req-${++requestCounter}`,
    type,
    timestamp: Date.now(),
    payload,
  } as BaseMessage);
}

function start(overrides: Record<string, unknown> = {}): InboundRequest {
  return request('realtime:start', {
    sourceOrgId: 'org-source',
    targetOrgId: 'org-target',
    watchedObjects: ['Lead'],
    apply: [
      {
        objectApiName: 'Lead',
        match: { kind: 'externalId', field: 'Ext__c' },
        applyDeletes: false,
      },
    ],
    conflictStrategy: 'source_wins',
    flushIntervalMs: 150,
    maxBatchSize: 100,
    ...overrides,
  });
}

describe('RealtimeHandler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('claims the realtime channels and nothing else', async () => {
    const { handler } = setup();
    expect(await handler.handle(request('sync:execute'))).toBe(false);
    expect(await handler.handle(request('realtime:status'))).toBe(true);
  });

  it('lists the objects the source publishes, from its channel members', async () => {
    const { handler, access, ofType } = setup({
      toolingRows: [
        { EventChannel: 'ActivityEngagementVirtualChannel', SelectedEntity: 'LeadChangeEvent' },
        { EventChannel: 'ActivityEngagementVirtualChannel', SelectedEntity: 'TaskChangeEvent' },
      ],
    });
    const msg = request('realtime:objects', {
      sourceOrgId: 'org-source',
      targetOrgId: 'org-target',
    });

    await handler.handle(msg);

    expect(access.tooling).toHaveBeenCalledWith(
      'org-source',
      'SELECT EventChannel, SelectedEntity FROM PlatformEventChannelMember',
    );
    const [response] = ofType('realtime:objects:response');
    expect(response.correlationId).toBe(msg.id);
    expect(response.payload.objects).toEqual([
      {
        objectApiName: 'Lead',
        channel: 'ActivityEngagementVirtualChannel',
        inTarget: true,
        externalIdFields: ['Ext__c'],
        syncConfigs: [],
      },
      {
        objectApiName: 'Task',
        channel: 'ActivityEngagementVirtualChannel',
        inTarget: false,
        externalIdFields: [],
        syncConfigs: [],
      },
    ]);
  });

  it('answers with the org’s words when it will not say what publishes', async () => {
    const { handler, access, ofType } = setup();
    vi.mocked(access.tooling).mockRejectedValue(
      new Error("sObject type 'PlatformEventChannelMember' is not supported."),
    );
    const msg = request('realtime:objects', {
      sourceOrgId: 'org-source',
      targetOrgId: 'org-target',
    });

    await handler.handle(msg);

    const [error] = ofType('realtime:error');
    expect(error.correlationId).toBe(msg.id);
    expect(error.payload.message).toBe(
      "sObject type 'PlatformEventChannelMember' is not supported.",
    );
  });

  it("says a refused listing under the org's code, for the page to give its hint", async () => {
    const { handler, access, ofType } = setup();
    vi.mocked(access.tooling).mockRejectedValue(
      Object.assign(new Error('Insufficient access rights on cross-reference id'), {
        errorCode: 'INSUFFICIENT_ACCESS',
      }),
    );

    await handler.handle(
      request('realtime:objects', { sourceOrgId: 'org-source', targetOrgId: 'org-target' }),
    );

    expect(ofType('realtime:error')[0].payload).toMatchObject({ code: 'INSUFFICIENT_ACCESS' });
  });

  it('refuses a start that watches nothing, before reaching any org', async () => {
    const { handler, access, ofType } = setup();

    await handler.handle(start({ watchedObjects: [], apply: [] }));

    expect(ofType('realtime:error')[0].payload.code).toBe('INVALID_PAYLOAD');
    expect(access.openTransport).not.toHaveBeenCalled();
  });

  it('refuses to apply an object it does not watch', async () => {
    const { handler, ofType } = setup();

    await handler.handle(start({ watchedObjects: ['Task'] }));

    expect(ofType('realtime:error')[0].payload.message).toContain(
      'Every applied object must be watched',
    );
  });

  it('starts a session, and writes a change of the source to the target', async () => {
    const { handler, transport, writes, ofType } = setup({
      refused: {
        '/data/AccountChangeEvent':
          '403::User not allowed to subscribe CDC without required permissions',
      },
    });
    const msg = start({ watchedObjects: ['Lead', 'Account'] });

    await handler.handle(msg);

    const [started] = ofType('realtime:started');
    expect(started.correlationId).toBe(msg.id);
    expect(started.payload).toMatchObject({
      success: true,
      watchedObjects: ['Lead'],
      refused: [
        {
          objectApiName: 'Account',
          reason: '403::User not allowed to subscribe CDC without required permissions',
        },
      ],
      notes: [],
    });
    expect(typeof started.payload.sessionId).toBe('string');

    transport.send('/data/LeadChangeEvent', leadUpdate(7, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);

    expect(writes).toEqual([
      {
        config: expect.objectContaining({ operation: 'upsert', externalIdField: 'Ext__c' }),
        records: [{ Title: 'Buyer', Ext__c: 'K1' }],
      },
    ]);
    const [batch] = ofType('realtime:events-batch');
    expect(batch.correlationId).toBeUndefined();
    expect(batch.payload.events).toEqual([
      expect.objectContaining({
        replayId: 7,
        objectApiName: 'Lead',
        outcome: 'applied',
        applied: true,
      }),
    ]);

    await handler.handle(request('realtime:metrics'));
    expect(ofType('realtime:metrics:response')[0].payload.metrics).toMatchObject({
      eventsReceived: 1,
      eventsApplied: 1,
    });
  });

  it('names on its start the encrypted fields the source user reads masked, and writes no change of them', async () => {
    const { handler, transport, writes, ofType } = setup({ encryptedTitle: true });

    await handler.handle(start());

    const [started] = ofType('realtime:started');
    expect(started.payload).toMatchObject({
      success: true,
      encryptedLeftOut: [{ objectApiName: 'Lead', fields: ['Title'] }],
    });

    transport.send('/data/LeadChangeEvent', leadUpdate(7, '****1234'));
    await vi.advanceTimersByTimeAsync(150);

    expect(JSON.stringify(writes)).not.toContain('****1234');
    // A panel opened again is told as well.
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject({
      encryptedLeftOut: [{ objectApiName: 'Lead', fields: ['Title'] }],
    });
  });

  it('gives with them the source’s words when it would not say whether its user views them', async () => {
    const { handler, ofType } = setup({ encryptedTitle: true, permissionUnread: 'ECONNRESET' });

    await handler.handle(start());
    await handler.handle(request('realtime:status'));

    const encryptedLeftOut = [
      { objectApiName: 'Lead', fields: ['Title'], encryptedUnread: 'ECONNRESET' },
    ];
    expect(ofType('realtime:started')[0].payload).toMatchObject({ encryptedLeftOut });
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject({ encryptedLeftOut });
  });

  /*
   * A panel opened again learned the session's id and what it watched, not
   * the org it writes to: the page held "Apply the source to all" for want of
   * a target name to type, though the host kept it.
   */
  it('tells a panel opened again the org the session writes to, answered and pushed', async () => {
    const { handler, transport, ofType } = setup();
    await handler.handle(start({ targetOrgId: 'org-target' }));
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject({
      status: 'syncing',
      sessionId,
      targetOrgId: 'org-target',
    });

    // Its status pushed as the source drops it names the target too.
    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(0);
    const pushed = ofType('realtime:status:response').at(-1);
    expect(pushed?.correlationId).toBeUndefined();
    expect(pushed?.payload).toMatchObject({ sessionId, targetOrgId: 'org-target' });

    // With no session, no target is named.
    await handler.handle(request('realtime:stop', { sessionId }));
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).not.toHaveProperty('targetOrgId');
    await handler.dispose();
  });

  /*
   * The page opened again on a running session showed the objects it wrote as
   * only watched, and nothing of it until the same orgs were picked again.
   */
  it('tells a panel opened again the source of the session and what it writes, answered and pushed', async () => {
    const { handler, transport, ofType } = setup();
    await handler.handle(start({ keepContactPoints: true }));
    const said = {
      sourceOrgId: 'org-source',
      apply: [
        {
          objectApiName: 'Lead',
          match: { kind: 'externalId', field: 'Ext__c' },
          applyDeletes: false,
          // The session's own answer to a collision, for an object that names none.
          conflictStrategy: 'source_wins',
        },
      ],
      keepContactPoints: true,
    };

    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject(said);
    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(0);
    const pushed = ofType('realtime:status:response').at(-1);
    expect(pushed?.correlationId).toBeUndefined();
    expect(pushed?.payload).toMatchObject(said);
    await handler.dispose();
  });

  it('says a session that only shows what changes writes nothing', async () => {
    const { handler, ofType } = setup();
    await handler.handle(start({ apply: [] }));

    await handler.handle(request('realtime:status'));
    const { payload } = ofType('realtime:status:response').at(-1)!;
    expect(payload).toMatchObject({ sourceOrgId: 'org-source', apply: [] });
    expect(payload).not.toHaveProperty('keepContactPoints');
    await handler.dispose();
  });

  it('names nothing on its start when no field of what it writes is encrypted', async () => {
    const { handler, ofType } = setup();

    await handler.handle(start());

    expect(ofType('realtime:started')[0].payload).not.toHaveProperty('encryptedLeftOut');
  });

  it('says so when the source refuses every watched object', async () => {
    const { handler, ofType } = setup({ refused: { '/data/LeadChangeEvent': '403::refused' } });

    await handler.handle(start());

    expect(ofType('realtime:started')[0].payload).toMatchObject({
      success: false,
      watchedObjects: [],
      refused: [{ objectApiName: 'Lead', reason: '403::refused' }],
    });
  });

  it('runs one session at a time', async () => {
    const { handler, ofType } = setup();
    await handler.handle(start());

    await handler.handle(start());

    const second = ofType('realtime:started')[1];
    expect(second.payload.success).toBe(false);
    expect(String(second.payload.error)).toContain('already running');
  });

  it('opens one session for two starts asked together, and Stop leaves none writing', async () => {
    const { handler, access, transport, writes, ofType } = setup();

    await Promise.all([handler.handle(start()), handler.handle(start())]);

    expect(access.openTransport).toHaveBeenCalledTimes(1);
    const answers = ofType('realtime:started').map((m) => m.payload);
    expect(answers.map((payload) => payload.success).sort()).toEqual([false, true]);
    expect(String(answers.find((payload) => !payload.success)?.error)).toContain(
      'already being started',
    );
    const sessionId = String(answers.find((payload) => payload.success)?.sessionId);
    await handler.handle(request('realtime:stop', { sessionId }));
    expect(ofType('realtime:stopped')[0].payload.success).toBe(true);
    expect(transport.transport.disconnect).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  describe('stopped while it starts, from a page opened again meanwhile', () => {
    /** A session whose connection to the source opens once the test says so, listed as it runs. */
    async function starting() {
      const made = setup();
      const registry = new BackgroundOperationRegistry();
      const tracker = new LiveOperationTracker();
      made.handler.setRegistry(registry);
      made.handler.setLiveOperationTracker(tracker);
      let open: () => void = () => {};
      vi.mocked(made.access.openTransport).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            open = () => resolve(made.transport.transport);
          }),
      );
      const asked = start();
      const answered = made.handler.handle(asked);
      await vi.advanceTimersByTimeAsync(0);
      await made.handler.handle(request('realtime:status'));
      const [status] = made.ofType('realtime:status:response');
      expect(status.payload).toMatchObject({ status: 'connecting', watchedObjects: [] });
      const sessionId = String(status.payload.sessionId);
      await made.handler.handle(request('realtime:stop', { sessionId }));
      return { ...made, registry, tracker, asked, answered, sessionId, open: () => open() };
    }

    it('answers its start as stopped, lists nothing, and closes the connection once it opens', async () => {
      const { ofType, asked, answered, sessionId, open, transport, registry, tracker } =
        await starting();

      expect(ofType('realtime:stopped')[0].payload).toMatchObject({ sessionId, success: true });
      await answered;
      open();
      await vi.advanceTimersByTimeAsync(0);

      const [started, ...others] = ofType('realtime:started');
      expect(others).toEqual([]);
      expect(started.correlationId).toBe(asked.id);
      expect(started.payload).toEqual({
        success: false,
        stopped: true,
        sessionId,
        watchedObjects: [],
        refused: [],
        notes: [],
      });
      expect(transport.transport.disconnect).toHaveBeenCalledTimes(1);
      expect(transport.transport.subscribe).not.toHaveBeenCalled();
      expect(registry.getActiveOperations()).toEqual([]);
      expect(tracker.get(sessionId)).toBeUndefined();
      tracker.dispose();
    });

    it('leaves its place to the next one, which the late connection does not touch', async () => {
      const { handler, access, ofType, writes, open, transport, tracker } = await starting();
      const next = fakeTransport();
      vi.mocked(access.openTransport).mockResolvedValueOnce(next.transport);

      await handler.handle(start());
      open();
      await vi.advanceTimersByTimeAsync(0);

      expect(ofType('realtime:started').map((m) => m.payload.success)).toEqual([false, true]);
      expect(transport.transport.disconnect).toHaveBeenCalledTimes(1);
      expect(next.transport.disconnect).not.toHaveBeenCalled();
      next.send('/data/LeadChangeEvent', leadUpdate(7, 'Buyer'));
      await vi.advanceTimersByTimeAsync(150);
      expect(writes).toHaveLength(1);
      await handler.dispose();
      tracker.dispose();
    });
  });

  describe('its connection to the source cut', () => {
    it('tells the page, with the orgs it runs between, and a page opened again', async () => {
      const { handler, transport, ofType } = setup();
      await handler.handle(start());
      const since = new Date().toISOString();

      transport.answers(false);
      await vi.advanceTimersByTimeAsync(10_000);
      const cut = { status: 'connecting', cut: { since }, targetOrgId: 'org-target' };
      expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject(cut);
      await handler.handle(request('realtime:status'));
      expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject(cut);

      transport.answers(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject({
        status: 'syncing',
        cut: { since, backAt: new Date().toISOString() },
      });
      await handler.dispose();
    });

    it('stops as asked while it is cut', async () => {
      const { handler, transport, ofType } = setup();
      await handler.handle(start());
      transport.answers(false);
      await vi.advanceTimersByTimeAsync(10_000);
      const { sessionId } = ofType('realtime:status:response').at(-1)?.payload ?? {};

      await handler.handle(request('realtime:stop', { sessionId }));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(ofType('realtime:stopped')[0].payload).toMatchObject({ sessionId, success: true });
      expect(transport.transport.disconnect).toHaveBeenCalledTimes(1);
      expect(ofType('realtime:status:response')).toHaveLength(1);
    });

    it('says so after its start is answered, when it was cut as the answer was made ready', async () => {
      const { handler, access, transport, posted, ofType } = setup();
      const source = access.reader('org-source');
      let describe: () => void = () => {};
      vi.mocked(access.reader).mockImplementationOnce(() => ({
        ...source,
        describe: async (objectApiName) => {
          await new Promise<void>((resolve) => {
            describe = resolve;
          });
          return source.describe(objectApiName);
        },
      }));
      const answered = handler.handle(start());
      await vi.advanceTimersByTimeAsync(0);
      transport.answers(false);
      await vi.advanceTimersByTimeAsync(10_000);
      describe();
      await answered;

      expect(ofType('realtime:started')[0].payload).toMatchObject({ success: true });
      // The page takes its start's answer for "syncing": the cut comes after it.
      const types = posted().map(({ type }) => type);
      expect(types.lastIndexOf('realtime:status:response')).toBeGreaterThan(
        types.indexOf('realtime:started'),
      );
      expect(ofType('realtime:status:response').at(-1)?.payload.status).toBe('connecting');
      await handler.dispose();
    });
  });

  it('answers a start as stopped when the session is stopped before its answer goes', async () => {
    // Subscribed, it was asked what it reads masked, then said running.
    const { handler, access, ofType } = setup();
    const source = access.reader('org-source');
    let describe: () => void = () => {};
    vi.mocked(access.reader).mockImplementationOnce(() => ({
      ...source,
      describe: async (objectApiName) => {
        await new Promise<void>((resolve) => {
          describe = resolve;
        });
        return source.describe(objectApiName);
      },
    }));
    const answered = handler.handle(start());
    await vi.advanceTimersByTimeAsync(0);

    await handler.handle(request('realtime:stop', { sessionId: '' }));
    expect(ofType('realtime:stopped')).toHaveLength(1);
    // Its place is free at once, not once that read is answered.
    await handler.handle(start());
    describe();
    await answered;

    expect(ofType('realtime:started').map((m) => m.payload)).toEqual([
      expect.objectContaining({ success: true }),
      expect.objectContaining({ success: false, stopped: true }),
    ]);
  });

  it('gives the place back when a start is refused: the next one runs', async () => {
    const { handler, access, ofType } = setup();
    vi.mocked(access.reader).mockImplementationOnce(() => {
      throw new Error('expired access/refresh token');
    });

    await handler.handle(start());
    await handler.handle(start());

    expect(ofType('realtime:started').map((m) => m.payload.success)).toEqual([false, true]);
  });

  it('writes nothing to a production org the guard will not let it write to', async () => {
    const { handler, access, ofType } = setup({ orgType: 'Production' });

    await handler.handle(
      start({ apply: [{ objectApiName: 'Lead', match: { kind: 'id' }, applyDeletes: true }] }),
    );

    expect(ofType('realtime:started')[0].payload.success).toBe(false);
    expect(access.openTransport).not.toHaveBeenCalled();
  });

  it('refuses a session that writes when no Production Guard is wired', async () => {
    const { handler, access, ofType, configStore } = setup({ noGuard: true });

    await handler.handle(start());

    const [started] = ofType('realtime:started');
    expect(started.payload.success).toBe(false);
    expect(String(started.payload.error)).toContain('Production Guard is not initialized');
    expect(access.openTransport).not.toHaveBeenCalled();
    // Recorded as the guard's own refusals are, with the code that says why.
    expect(new AuditTrailStore(configStore as unknown as ConfigStore).list().entries).toEqual([
      expect.objectContaining({
        action: 'realtime_sync',
        outcome: 'stopped',
        details: { code: 'NOT_INITIALIZED' },
      }),
    ]);
  });

  it('records in the audit trail a session the guard stopped, with its decision', async () => {
    const { handler, configStore } = setup({ orgType: 'Production' });

    await handler.handle(
      start({ apply: [{ objectApiName: 'Lead', match: { kind: 'id' }, applyDeletes: true }] }),
    );

    expect(new AuditTrailStore(configStore as unknown as ConfigStore).list().entries).toEqual([
      expect.objectContaining({
        action: 'realtime_sync',
        orgId: 'org-target',
        outcome: 'stopped',
        guard: 'refused',
      }),
    ]);
  });

  it('records a session that wrote once it stops, as one run of the trail', async () => {
    const { handler, transport, configStore, ofType } = setup();
    const msg = start();
    await handler.handle(msg);
    transport.send('/data/LeadChangeEvent', leadUpdate(7, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);
    const trail = () => new AuditTrailStore(configStore as unknown as ConfigStore).list().entries;
    // Nothing is recorded while the session runs.
    expect(trail()).toEqual([]);

    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    await handler.handle(request('realtime:stop', { sessionId }));

    expect(trail()).toEqual([
      expect.objectContaining({
        action: 'realtime_sync',
        module: 'sync',
        operationId: msg.id,
        orgId: 'org-target',
        sourceOrgId: 'org-source',
        outcome: 'success',
        guard: 'allowed',
      }),
    ]);
  });

  describe('one that ended before the next was started', () => {
    const recorded = (configStore: unknown) =>
      new AuditTrailStore(configStore as ConfigStore).list().entries;

    it('is recorded once the next starts, when it had given up reconnecting', async () => {
      // Recorded when it is stopped alone, one that lost its connection for
      // good and was followed by another was in no list of what wrote.
      const { handler, access, transport, configStore, ofType } = setup();
      const first = start();
      await handler.handle(first);
      transport.send('/data/LeadChangeEvent', leadUpdate(7, 'Buyer'));
      await vi.advanceTimersByTimeAsync(150);
      const reached = vi.mocked(access.openTransport).getMockImplementation();
      vi.mocked(access.openTransport).mockRejectedValue(new Error('401::Authentication invalid'));
      transport.goDown('401::Authentication invalid');
      await vi.advanceTimersByTimeAsync(45_000);
      expect(ofType('realtime:status:response').at(-1)?.payload.status).toBe('error');
      vi.mocked(access.openTransport).mockImplementation(
        reached ?? (async () => transport.transport),
      );

      await handler.handle(start());

      expect(ofType('realtime:started').at(-1)?.payload.success).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(recorded(configStore)).toEqual([
        expect.objectContaining({ action: 'realtime_sync', operationId: first.id }),
      ]);
    });

    it('is recorded nowhere when it never opened: it wrote nothing', async () => {
      const { handler, access, configStore, ofType } = setup();
      vi.mocked(access.openTransport).mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      await handler.handle(start());
      expect(ofType('realtime:started')[0].payload.success).toBe(false);

      await handler.dispose();
      expect(recorded(configStore)).toEqual([]);

      vi.mocked(access.openTransport).mockRejectedValueOnce(new Error('INVALID_SESSION_ID'));
      await handler.handle(start());
      await handler.handle(start());
      await vi.advanceTimersByTimeAsync(0);
      expect(recorded(configStore)).toEqual([]);
    });
  });

  it('refuses a start whose saved mapping is gone', async () => {
    const { handler, ofType } = setup();

    await handler.handle(
      start({
        apply: [
          {
            objectApiName: 'Lead',
            match: { kind: 'syncConfig', configId: 'gone' },
            applyDeletes: false,
          },
        ],
      }),
    );

    expect(String(ofType('realtime:started')[0].payload.error)).toContain('no longer exists');
  });

  it('answers a start a certificate kept from an org with what the page words it by', async () => {
    const { handler, access, ofType } = setup();
    vi.mocked(access.openTransport).mockRejectedValue(
      new OrgConnectionError(
        'CERTIFICATE_NOT_TRUSTED',
        'org-source',
        '"UAT" was not reached.',
        undefined,
        { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
      ),
    );

    await handler.handle(start());

    expect(ofType('realtime:started')[0].payload).toMatchObject({
      success: false,
      code: 'CERTIFICATE_NOT_TRUSTED',
      orgId: 'org-source',
      connection: { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
    });
  });

  it('tells the page the session that ended, of one that could not be reopened for it', async () => {
    const { handler, access, transport, ofType } = setup();
    await handler.handle(start());
    vi.mocked(access.openTransport).mockRejectedValue(
      new OrgConnectionError('ORG_AUTH_EXPIRED', 'org-source', 'expired', undefined, {
        org: 'UAT',
      }),
    );

    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(0);
    // Trying again, it says nothing of why yet.
    expect(ofType('realtime:status:response').at(-1)?.payload).not.toHaveProperty('code');
    await vi.advanceTimersByTimeAsync(60_000);

    const ended = {
      status: 'error',
      code: 'ORG_AUTH_EXPIRED',
      orgId: 'org-source',
      connection: { org: 'UAT' },
      sessionEnded: true,
    };
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject(ended);
    // A panel opened again since is told it as well.
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject(ended);
    await handler.dispose();
  });

  it('writes through a saved configuration between the same orgs', async () => {
    const { handler, configStore, transport, writes } = setup();
    const config: SyncConfig = {
      id: 'cfg-1',
      name: 'Leads',
      description: '',
      sourceOrgId: 'org-source',
      targetOrgId: 'org-target',
      direction: 'source_to_target',
      mode: 'full',
      objects: [
        {
          objectApiName: 'Lead',
          operation: 'upsert',
          externalIdField: 'Ext__c',
          fieldMappings: [
            { sourceField: 'Ext__c', targetField: 'Ext__c', type: 'direct' },
            {
              sourceField: 'Title',
              targetField: 'Title',
              type: 'transform',
              transformRules: [{ type: 'uppercase', config: {} }],
            },
          ],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          batchSize: 200,
          insertOrder: 1,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    };
    configStore.set('sync:config:cfg-1', config, 'syncConfigs');

    await handler.handle(
      start({
        apply: [
          {
            objectApiName: 'Lead',
            match: { kind: 'syncConfig', configId: 'cfg-1' },
            applyDeletes: false,
          },
        ],
      }),
    );
    transport.send('/data/LeadChangeEvent', leadUpdate(8, 'buyer'));
    await vi.advanceTimersByTimeAsync(150);

    expect(writes[0].records).toEqual([{ Title: 'BUYER', Ext__c: 'K1' }]);
  });

  it('neutralizes the emails and phone numbers of the changes it writes, with one neutralizer for the session', async () => {
    // Real-time wrote them as read: a change of a contact replicated into a
    // sandbox whose flows email the contacts they are written for reached
    // the real person, where a Sync run neutralizes them by default.
    const { handler, transport, neutralizers } = setup();

    await handler.handle(start());
    transport.send('/data/LeadChangeEvent', leadUpdate(7, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', leadUpdate(8, 'Owner'));
    await vi.advanceTimersByTimeAsync(150);

    expect(neutralizers).toHaveLength(2);
    expect(neutralizers[0]).toBeInstanceOf(ContactPointNeutralizer);
    expect(neutralizers[1]).toBe(neutralizers[0]);
  });

  it('writes them as read for an object written by a saved Sync configuration that keeps them', async () => {
    const { handler, configStore, transport, writes, neutralizers } = setup();
    const config: SyncConfig = {
      id: 'cfg-keep',
      name: 'Leads as read',
      description: '',
      sourceOrgId: 'org-source',
      targetOrgId: 'org-target',
      direction: 'source_to_target',
      mode: 'full',
      objects: [
        {
          objectApiName: 'Lead',
          operation: 'upsert',
          externalIdField: 'Ext__c',
          fieldMappings: [],
          transformRules: [],
          excludedFields: [],
          addOnFields: [],
          batchSize: 200,
          insertOrder: 1,
        },
      ],
      conflictStrategy: 'source_wins',
      enableRollback: false,
      keepContactPoints: true,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    };
    configStore.set('sync:config:cfg-keep', config, 'syncConfigs');

    await handler.handle(
      start({
        apply: [
          {
            objectApiName: 'Lead',
            match: { kind: 'syncConfig', configId: 'cfg-keep' },
            applyDeletes: false,
          },
        ],
      }),
    );
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);

    expect(writes).toHaveLength(1);
    expect(neutralizers).toEqual([undefined]);
  });

  it('writes them as read for an object found by its external id when the session keeps them', async () => {
    // An object matched by Id or an external id had no way to keep them: only
    // a saved configuration's choice reached a session.
    const { handler, transport, writes, neutralizers } = setup();

    await handler.handle(start({ keepContactPoints: true }));
    transport.send('/data/LeadChangeEvent', leadUpdate(10, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);

    expect(writes).toHaveLength(1);
    expect(neutralizers).toEqual([undefined]);
  });

  it('holds a change that collides with a newer target edit, and applies the decision', async () => {
    const { handler, transport, writes, ofType } = setup({
      targetRows: [
        {
          Id: '00QTARGET0000001AA',
          Ext__c: 'K1',
          Title: 'Edited',
          LastModifiedDate: '2026-09-23T11:00:00.000+0000',
        },
      ],
    });
    await handler.handle(start({ conflictStrategy: 'manual' }));
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);

    expect(writes).toEqual([]);
    const [conflict] = ofType('realtime:conflict');
    expect(conflict.payload).toEqual({
      replayId: 9,
      objectApiName: 'Lead',
      recordIds: ['00QSOURCE0000001AA'],
      changeType: 'UPDATE',
      sourceValues: { Title: 'Buyer' },
      targetValues: { Title: 'Edited' },
      targetLastModified: '2026-09-23T11:00:00.000Z',
    });

    const decide = request('realtime:resolve-conflict', {
      conflictId: 'Lead:00QSOURCE0000001AA:9',
      resolution: 'manual',
      fieldResolutions: { Title: { value: 'Agreed', source: 'manual' } },
    });
    await handler.handle(decide);

    const [resolved] = ofType('realtime:conflict-resolved');
    expect(resolved.correlationId).toBe(decide.id);
    expect(resolved.payload).toMatchObject({
      conflictId: 'Lead:00QSOURCE0000001AA:9',
      success: true,
    });
    expect(writes[0].records).toEqual([{ Title: 'Agreed', Id: '00QTARGET0000001AA' }]);
  });

  it('settles a held change picked from the target without a write, and says so', async () => {
    const { handler, transport, writes, ofType } = setup({
      targetRows: [
        {
          Id: '00QTARGET0000001AA',
          Ext__c: 'K1',
          Title: 'Edited',
          LastModifiedDate: '2026-09-23T11:00:00.000+0000',
        },
      ],
    });
    await handler.handle(start({ conflictStrategy: 'manual' }));
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);

    await handler.handle(
      request('realtime:resolve-conflict', {
        conflictId: 'Lead:00QSOURCE0000001AA:9',
        resolution: 'manual',
        fieldResolutions: { Title: { value: 'Edited', source: 'target' } },
      }),
    );

    expect(writes).toEqual([]);
    expect(ofType('realtime:conflict-resolved')[0].payload).toEqual({
      conflictId: 'Lead:00QSOURCE0000001AA:9',
      resolution: 'manual',
      success: true,
      resolvedValues: {},
    });
    expect(ofType('notification')).toEqual([]);
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).not.toHaveProperty('held');
    await handler.dispose();
  });

  // A panel opened again showed the changes held from then on alone: those
  // held before stayed undecided in the session, and its stop dropped them.
  it('gives a panel opened again the changes still held for a decision, and none decided', async () => {
    const { handler, transport, ofType } = setup({
      targetRows: [
        {
          Id: '00QTARGET0000001AA',
          Ext__c: 'K1',
          Title: 'Edited',
          LastModifiedDate: '2026-09-23T11:00:00.000+0000',
        },
      ],
    });
    await handler.handle(start({ conflictStrategy: 'manual' }));
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', leadUpdate(10, 'Owner'));
    await vi.advanceTimersByTimeAsync(150);
    const pushed = ofType('realtime:conflict').map((m) => m.payload);
    expect(pushed.map((held) => held.replayId)).toEqual([9, 10]);

    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload.held).toEqual(pushed);

    await handler.handle(
      request('realtime:resolve-conflict', {
        conflictId: 'Lead:00QSOURCE0000001AA:9',
        resolution: 'target_wins',
      }),
    );
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload.held).toEqual([pushed[1]]);

    await handler.handle(
      request('realtime:resolve-conflict', {
        conflictId: 'Lead:00QSOURCE0000001AA:10',
        resolution: 'target_wins',
      }),
    );
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).not.toHaveProperty('held');
  });

  it('gives a panel opened again none of the changes one decision on several is still writing', async () => {
    const { handler, transport, ofType, access } = setup({
      targetRows: [
        {
          Id: '00QTARGET0000001AA',
          Ext__c: 'K1',
          Title: 'Edited',
          LastModifiedDate: '2026-09-23T11:00:00.000+0000',
        },
      ],
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const write = vi.mocked(access.writer).getMockImplementation();
    vi.mocked(access.writer).mockImplementation((...args) => {
      const inner = write?.(...args);
      return async (...rows) => {
        await gate;
        if (!inner) throw new Error('no writer');
        return inner(...rows);
      };
    });
    await handler.handle(start({ conflictStrategy: 'manual' }));
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', leadUpdate(10, 'Owner'));
    await vi.advanceTimersByTimeAsync(150);

    const decided = handler.handle(
      request('realtime:resolve-conflicts', {
        conflictIds: ['Lead:00QSOURCE0000001AA:9', 'Lead:00QSOURCE0000001AA:10'],
        resolution: 'source_wins',
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    await handler.handle(request('realtime:status'));
    // The first is being written, the second waits for its turn.
    expect(ofType('realtime:status:response').at(-1)?.payload).not.toHaveProperty('held');

    release();
    await decided;
    expect(ofType('realtime:conflict-resolved').map((m) => m.payload.success)).toEqual([
      true,
      true,
    ]);
  });

  it('settles a collision of each object by the strategy picked for it', async () => {
    const { handler, transport, writes, ofType } = setup({
      targetRows: [
        {
          Id: '00QTARGET0000001AA',
          Ext__c: 'K1',
          Title: 'Edited',
          LastModifiedDate: '2026-09-23T11:00:00.000+0000',
        },
      ],
    });
    await handler.handle(
      start({
        apply: [
          {
            objectApiName: 'Lead',
            match: { kind: 'externalId', field: 'Ext__c' },
            applyDeletes: false,
            conflictStrategy: 'source_wins',
          },
        ],
        // The session's, for an object that names none.
        conflictStrategy: 'manual',
      }),
    );
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);

    expect(ofType('realtime:conflict')).toEqual([]);
    expect(writes[0].records).toEqual([{ Title: 'Buyer', Ext__c: 'K1' }]);
  });

  it('takes one decision on several held changes in one message, and answers each', async () => {
    const { handler, transport, writes, ofType } = setup({
      targetRows: [
        {
          Id: '00QTARGET0000001AA',
          Ext__c: 'K1',
          Title: 'Edited',
          LastModifiedDate: '2026-09-23T11:00:00.000+0000',
        },
      ],
    });
    await handler.handle(start({ conflictStrategy: 'manual' }));
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);

    const decide = request('realtime:resolve-conflicts', {
      conflictIds: ['Lead:00QSOURCE0000001AA:9', 'Lead:00Q:1'],
      resolution: 'source_wins',
    });
    await handler.handle(decide);

    expect(writes[0].records).toEqual([{ Title: 'Buyer', Id: '00QTARGET0000001AA' }]);
    const answers = ofType('realtime:conflict-resolved');
    expect(answers.map((m) => [m.correlationId, m.payload.conflictId, m.payload.success])).toEqual([
      [decide.id, 'Lead:00QSOURCE0000001AA:9', true],
      [decide.id, 'Lead:00Q:1', false],
    ]);
    // One notification for the decisions not applied, not one each.
    expect(ofType('notification').map((m) => String(m.payload.message))).toEqual([
      expect.stringContaining('1 decision was not applied'),
    ]);
  });

  it('applies a held change without the fields a later one wrote, and names them', async () => {
    const { handler, transport, writes, ofType } = setup({
      targetRows: [
        {
          Id: '00QTARGET0000001AA',
          Ext__c: 'K1',
          Name: 'Jane Doe',
          Title: 'Edited',
          LastModifiedDate: '2026-09-23T11:00:00.000+0000',
        },
      ],
    });
    await handler.handle(start({ conflictStrategy: 'manual' }));
    const change = (replayId: number, fields: Record<string, unknown>, at: string) => ({
      event: { replayId },
      payload: {
        ChangeEventHeader: {
          entityName: 'Lead',
          changeType: 'UPDATE',
          recordIds: ['00QSOURCE0000001AA'],
          commitTimestamp: Date.parse(at),
          changedFields: Object.keys(fields),
        },
        ...fields,
      },
    });
    // Held: the target was edited an hour after it. The next is made since.
    transport.send(
      '/data/LeadChangeEvent',
      change(9, { Title: 'Buyer', Company: 'Acme' }, '2026-09-23T10:00:00.000Z'),
    );
    await vi.advanceTimersByTimeAsync(150);
    transport.send(
      '/data/LeadChangeEvent',
      change(10, { Title: 'Owner' }, '2026-09-23T12:00:00.000Z'),
    );
    await vi.advanceTimersByTimeAsync(150);
    // The Conflicts list names the record too.
    expect(ofType('realtime:conflict').map((m) => m.payload.recordName)).toEqual(['Jane Doe']);
    expect(writes.map((write) => write.records)).toEqual([
      [{ Title: 'Owner', Id: '00QTARGET0000001AA' }],
    ]);

    await handler.handle(
      request('realtime:resolve-conflicts', {
        conflictIds: ['Lead:00QSOURCE0000001AA:9'],
        resolution: 'source_wins',
      }),
    );

    expect(writes.at(-1)?.records).toEqual([{ Company: 'Acme', Id: '00QTARGET0000001AA' }]);
    expect(ofType('realtime:conflict-resolved')[0].payload).toMatchObject({
      success: true,
      overtaken: ['Title'],
    });
    expect(ofType('notification').map((m) => String(m.payload.message))).toEqual([
      'Applied in part: Lead Jane Doe (00QSOURCE0000001AA) without Title. A later change of the ' +
        'same record, already written to the target, carries these fields.',
    ]);
  });

  it('cannot decide a change once no session holds it', async () => {
    const { handler, ofType } = setup();

    await handler.handle(
      request('realtime:resolve-conflict', { conflictId: 'Lead:00Q:1', resolution: 'source_wins' }),
    );

    expect(ofType('realtime:conflict-resolved')[0].payload).toMatchObject({
      success: false,
      error: expect.stringContaining('No real-time session is running'),
    });
  });

  it('stops the session it is asked to, and keeps its figures', async () => {
    const { handler, transport, ofType } = setup();
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    await handler.handle(request('realtime:stop', { sessionId }));

    expect(ofType('realtime:stopped')[0].payload).toEqual({
      sessionId,
      reason: 'stopped',
      success: true,
    });
    expect(transport.transport.disconnect).toHaveBeenCalled();
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response')[0].payload).toEqual({
      status: 'disconnected',
      watchedObjects: [],
    });
    await handler.handle(request('realtime:metrics'));
    expect(ofType('realtime:metrics:response')[0].payload.metrics).toMatchObject({
      eventsReceived: 0,
    });
  });

  it('says a session that applies what it receives writes to its target while it runs, and one that only watches to none: a checkpoint of the org is refused meanwhile', async () => {
    const { handler, ofType } = setup();
    expect(handler.isWritingTo('org-target')).toBe(false);
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    expect(handler.isWritingTo('org-target')).toBe(true);
    expect(handler.isWritingTo('org-source')).toBe(false);
    await handler.handle(request('realtime:stop', { sessionId }));
    expect(handler.isWritingTo('org-target')).toBe(false);

    await handler.handle(start({ apply: [] }));
    expect(ofType('realtime:started')[1].payload.success).toBe(true);
    expect(handler.isWritingTo('org-target')).toBe(false);
  });

  it('answers a stop naming another session with what does run', async () => {
    const { handler, ofType } = setup();
    await handler.handle(start());

    await handler.handle(request('realtime:stop', { sessionId: 'someone-else' }));

    expect(ofType('realtime:stopped')).toEqual([]);
    expect(ofType('realtime:status:response')[0].payload.status).toBe('syncing');
  });

  it('tells the page, uncorrelated, when the source closes the connection', async () => {
    const { handler, transport, ofType } = setup();
    await handler.handle(start());

    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(0);

    const [pushed] = ofType('realtime:status:response');
    expect(pushed.correlationId).toBeUndefined();
    expect(pushed.payload).toMatchObject({ status: 'connecting' });
    await handler.dispose();
  });

  it('lists a running session with the background operations, and their cancel stops it', async () => {
    const { handler, transport, ofType } = setup();
    const registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    expect(registry.getActiveOperations().map((op) => op.operationId)).toEqual([sessionId]);

    registry.abort(sessionId);
    await vi.advanceTimersByTimeAsync(0);

    expect(transport.transport.disconnect).toHaveBeenCalled();
    const [stopped] = ofType('realtime:stopped');
    expect(stopped.correlationId).toBeUndefined();
    expect(stopped.payload).toEqual({ sessionId, reason: 'cancelled', success: true });
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response')[0].payload.status).toBe('disconnected');
  });

  it('lists a running session in Live Operations, ended cancelled by its Cancel and ended by its page', async () => {
    const { handler, ofType } = setup();
    const registry = new BackgroundOperationRegistry();
    const tracker = new LiveOperationTracker();
    handler.setRegistry(registry);
    handler.setLiveOperationTracker(tracker);
    await handler.handle(start());
    const first = String(ofType('realtime:started')[0].payload.sessionId);

    expect(tracker.get(first)).toMatchObject({ module: 'realtime', status: 'running' });
    registry.abort(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(tracker.get(first)?.status).toBe('cancelled');

    await handler.handle(start());
    const second = String(ofType('realtime:started')[1].payload.sessionId);
    await handler.handle(request('realtime:stop', { sessionId: second }));
    expect(tracker.get(second)?.status).toBe('completed');
    tracker.dispose();
  });

  describe('in an editor set to French', () => {
    /** A lead the target changed after the source did: its change is held for a decision. */
    const editedSince = {
      Id: '00QTARGET0000001AA',
      Ext__c: 'K1',
      Title: 'Edited',
      LastModifiedDate: '2026-09-23T11:00:00.000+0000',
    };

    it('names the session in Live Operations in French', async () => {
      const { handler, ofType } = setup({ language: 'fr' });
      const registry = new BackgroundOperationRegistry();
      const tracker = new LiveOperationTracker();
      handler.setRegistry(registry);
      handler.setLiveOperationTracker(tracker);

      await handler.handle(start());
      const one = String(ofType('realtime:started')[0].payload.sessionId);
      expect(tracker.get(one)?.description).toBe("Sync temps réel d'un objet");
      expect(registry.getActiveOperations().map((op) => op.description)).toEqual([
        "Sync temps réel d'un objet",
      ]);
      await handler.handle(request('realtime:stop', { sessionId: one }));

      await handler.handle(start({ watchedObjects: ['Lead', 'Account'] }));
      const two = String(ofType('realtime:started')[1].payload.sessionId);
      expect(tracker.get(two)?.description).toBe('Sync temps réel de 2 objets');
      tracker.dispose();
    });

    it('says in French that a change still held was not applied, as the session stops', async () => {
      const { handler, transport, ofType } = setup({ language: 'fr', targetRows: [editedSince] });
      await handler.handle(start({ conflictStrategy: 'manual' }));
      const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
      transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
      await vi.advanceTimersByTimeAsync(150);

      await handler.handle(request('realtime:stop', { sessionId }));

      expect(ofType('notification').map((m) => m.payload)).toEqual([
        expect.objectContaining({
          title: 'Sync temps réel',
          message:
            "1 modification en attente d'une décision n'a pas été appliquée : la session qui la retenait s'est arrêtée.",
        }),
      ]);
    });

    it('says in French why a decision was not applied, and why a session does not start', async () => {
      const { handler, ofType } = setup({ language: 'fr' });
      const decision = { resolution: 'source_wins' };
      await handler.handle(
        request('realtime:resolve-conflict', { conflictId: 'Lead:00Q:1', ...decision }),
      );
      await handler.handle(
        request('realtime:resolve-conflicts', { conflictIds: ['Lead:00Q:1'], ...decision }),
      );

      const dropped =
        "Aucune session temps réel n'est en cours : la modification qu'elle retenait a été abandonnée à son arrêt.";
      expect(ofType('notification').map((m) => m.payload.message)).toEqual([
        `La décision sur Lead 00Q n'a pas été appliquée : ${dropped}`,
        `1 décision n'a pas été appliquée : ${dropped}`,
      ]);

      await handler.handle(start());
      const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
      await handler.handle(start());
      expect(ofType('realtime:started')[1].payload).toMatchObject({
        success: false,
        error: `Une session temps réel est déjà en cours (${sessionId}). Arrêtez-la avant d'en démarrer une autre.`,
      });
    });
  });

  it('hands its writes no cancel: the batch a stopped session is writing is finished', async () => {
    // The writer stops a write between two batches on the cancel it is given,
    // and the session stores its resume point past the whole batch: handed
    // the session's cancel, a stop in the middle of a batch left changes that
    // were never written and would never be replayed.
    const { handler, access } = setup();

    await handler.handle(start());

    expect(access.writer).toHaveBeenCalledTimes(1);
    const handed = vi.mocked(access.writer).mock.calls[0];
    expect(handed[0]).toBe('org-target');
    expect(handed.some((each: unknown) => each instanceof AbortSignal)).toBe(false);
  });

  it('forgets where an org’s channels were read to', async () => {
    const { handler, configStore } = setup();
    configStore.set('realtime:replay:org-source', { '/data/LeadChangeEvent': 5 }, 'realtime');
    configStore.set(
      'realtime:replay:org-source:org-target',
      { '/data/LeadChangeEvent': 6 },
      'realtime',
    );

    handler.forgetOrg('org-source');

    expect(configStore.get('realtime:replay:org-source')).toBeUndefined();
    expect(configStore.get('realtime:replay:org-source:org-target')).toBeUndefined();
  });

  it('resumes a session from where the last one writing to the same org stopped', async () => {
    const { handler, transport, configStore } = setup();
    await handler.handle(start());
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId: '' }));
    // A session that writes nothing reads on its own points.
    await handler.handle(start({ apply: [] }));
    transport.send('/data/LeadChangeEvent', leadUpdate(10, 'Owner'));
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId: '' }));

    expect(configStore.get('realtime:replay:org-source:org-target')).toEqual({
      '/data/LeadChangeEvent': 9,
      'since:/data/LeadChangeEvent': expect.any(Number),
    });
    expect(configStore.get('realtime:replay:org-source:watch')).toMatchObject({
      '/data/LeadChangeEvent': 10,
    });
  });

  it('resumes an object from where the last session writing it stopped, past one that wrote another object and only watched it', async () => {
    const { handler, transport, configStore } = setup();
    await handler.handle(start());
    transport.send('/data/LeadChangeEvent', leadUpdate(9, 'Buyer'));
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId: '' }));
    // Writes Contact to the same org, and only watches Lead.
    await handler.handle(
      start({
        watchedObjects: ['Lead', 'Contact'],
        apply: [
          {
            objectApiName: 'Contact',
            match: { kind: 'externalId', field: 'Ext__c' },
            applyDeletes: false,
          },
        ],
      }),
    );
    transport.send('/data/LeadChangeEvent', leadUpdate(10, 'Owner'));
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId: '' }));
    vi.mocked(transport.transport.subscribe).mockClear();

    await handler.handle(start());

    // Change 10 was only watched: the session writing Lead replays it.
    expect(transport.transport.subscribe).toHaveBeenCalledWith(
      '/data/LeadChangeEvent',
      9,
      expect.any(Function),
    );
    expect(configStore.get('realtime:replay:org-source:watch')).toMatchObject({
      '/data/LeadChangeEvent': 10,
    });
  });
});
