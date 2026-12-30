/**
 * A session stopped while its reconnection was opening, and the session
 * started after it, to another org.
 *
 * Its reconnection answered once the next session ran, and its status went to
 * the page with its own target: the page took it for the host's word on the
 * session it holds, and armed "Apply the source to all" over a deletion held
 * by the next session with the first one's org, the name typed being that
 * org's while the decision wrote to the other.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BaseMessage, SyncObjectConfig } from '@sandforge/shared';
import { RealtimeHandler, type RealtimeOrgAccess } from './RealtimeHandler';
import type { HandlerDeps, InboundRequest } from './HandlerTypes';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import type { CometdTransport } from '../../modules/realtime/cometdTransport.js';
import type { DescribedField, OrgReader } from '../../modules/realtime/RealtimeApplier.js';
import type { OperationOutcome } from '../../modules/sync/DataSync.js';
import type { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';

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
  { name: 'LastModifiedDate', type: 'datetime', createable: false, updateable: false },
];

function memoryReader(rows: Array<Record<string, unknown>>): OrgReader {
  return {
    async query(soql) {
      if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
        return [{ PermissionsViewEncryptedData: false }];
      }
      const match = /FROM Lead WHERE (\w+) IN \((.*)\)/.exec(soql);
      if (!match) throw new Error(`unexpected query: ${soql}`);
      const values = match[2].split(', ').map((v) => v.replace(/^'|'$/g, ''));
      return rows.filter((row) => values.includes(String(row[match[1]])));
    },
    async describe(objectApiName) {
      if (objectApiName !== 'Lead') throw new Error(`NOT_FOUND: ${objectApiName}`);
      return {
        fields: [...LEAD_FIELDS, { name: 'Ext__c', externalId: true } as DescribedField],
      };
    },
  };
}

function fakeTransport() {
  const handlers = new Map<string, (message: unknown) => void>();
  let down: ((reason: string) => void) | undefined;
  const transport: CometdTransport = {
    subscribe: vi.fn(async (channel: string, _from: number, onMessage: (m: unknown) => void) => {
      handlers.set(channel, onMessage);
    }),
    onDown: (listener) => {
      down = listener;
    },
    onNetwork: () => undefined,
    heardAt: () => undefined,
    disconnect: vi.fn(),
  };
  return {
    transport,
    send: (channel: string, message: unknown) => handlers.get(channel)?.(message),
    goDown: (reason: string) => down?.(reason),
  };
}

let requestCounter = 0;
function request(type: string, payload?: Record<string, unknown>): InboundRequest {
  return inboundRequest({
    id: `stale-${++requestCounter}`,
    type,
    timestamp: Date.now(),
    payload,
  } as BaseMessage);
}

function start(overrides: Record<string, unknown>): InboundRequest {
  return request('realtime:start', {
    sourceOrgId: 'org-source',
    targetOrgId: 'org-a',
    watchedObjects: ['Lead'],
    apply: [
      {
        objectApiName: 'Lead',
        match: { kind: 'externalId', field: 'Ext__c' },
        applyDeletes: false,
      },
    ],
    conflictStrategy: 'manual',
    flushIntervalMs: 150,
    maxBatchSize: 100,
    ...overrides,
  });
}

describe('a session stopped while its reconnection opens', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the page nothing of it once another session, to another org, has started', async () => {
    // The sessions run before the change below is made, as a live one would.
    vi.setSystemTime(new Date('2026-09-23T09:30:00.000Z'));
    const broker = createMockBroker();
    let n = 0;
    const deps = {
      log: vi.fn(),
      broker,
      configStore: memoryConfigStore(),
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
      nextId: () => `ext-${++n}`,
      infraServices: { productionGuard: new ProductionGuard() },
    } as unknown as HandlerDeps;
    const first = fakeTransport();
    const reopened = fakeTransport();
    const second = fakeTransport();
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let opened = 0;
    const source = memoryReader([{ Id: '00QSOURCE0000001AA', Ext__c: 'K1' }]);
    const target = memoryReader([
      {
        Id: '00QTARGET0000001AA',
        Ext__c: 'K1',
        Title: 'Edited',
        LastModifiedDate: '2026-09-23T11:00:00.000+0000',
      },
    ]);
    const writes: Array<{ orgId: string; records: Record<string, unknown>[] }> = [];
    const access: RealtimeOrgAccess = {
      openTransport: vi.fn(async () => {
        opened++;
        if (opened === 1) return first.transport;
        if (opened === 2) {
          // The first session's reconnection: its handshake answers late.
          await slow;
          return reopened.transport;
        }
        return second.transport;
      }),
      reader: vi.fn((orgId: string) => (orgId === 'org-source' ? source : target)),
      writer: vi.fn(
        (orgId: string) =>
          async (_config: SyncObjectConfig, records: Record<string, unknown>[]) => {
            writes.push({ orgId, records });
            const outcomes: OperationOutcome[] = records.map(() => ({
              id: '00QTARGET0000001AA',
              success: true,
              errors: [],
            }));
            return { outcomes, notes: [] };
          },
      ),
      tooling: vi.fn(async () => []),
    };
    const handler = new RealtimeHandler(deps, access);
    const posted = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
      broker.postToWebview.mock.calls.map(
        ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
      );
    const ofType = (type: string) => posted().filter((m) => m.type === type);

    // Session 1 writes to org-a; its connection drops; its reconnection opens, slowly.
    await handler.handle(start({ targetOrgId: 'org-a' }));
    const one = String(ofType('realtime:started')[0].payload.sessionId);
    first.goDown('connection lost');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(opened).toBe(2);

    // Stopped meanwhile, and session 2 started, writing to org-b.
    await handler.handle(request('realtime:stop', { sessionId: one }));
    expect(ofType('realtime:stopped')).toHaveLength(1);
    await handler.handle(start({ targetOrgId: 'org-b' }));
    const two = String(ofType('realtime:started')[1].payload.sessionId);
    expect(ofType('realtime:started')[1].payload.success).toBe(true);
    expect(two).not.toBe(one);
    const before = posted().length;

    // The first session's handshake answers at last: the page hears nothing of it.
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(posted().slice(before)).toEqual([]);
    // Its one status is the one it pushed while the host held it.
    const statusOfOne = ofType('realtime:status:response').filter(
      (message) => message.payload.sessionId === one,
    );
    expect(statusOfOne.map((message) => message.payload.status)).toEqual(['connecting']);

    // What the host holds is session 2: its status answered names org-b, and a
    // change it holds, decided for the source, is written to org-b.
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject({
      status: 'syncing',
      sessionId: two,
      targetOrgId: 'org-b',
    });
    second.send('/data/LeadChangeEvent', {
      event: { replayId: 9 },
      payload: {
        ChangeEventHeader: {
          entityName: 'Lead',
          changeType: 'UPDATE',
          recordIds: ['00QSOURCE0000001AA'],
          commitTimestamp: Date.parse('2026-09-23T10:00:00.000Z'),
          changedFields: ['Title'],
        },
        Title: 'Buyer',
      },
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(ofType('realtime:conflict')).toHaveLength(1);
    await handler.handle(
      request('realtime:resolve-conflict', {
        conflictId: 'Lead:00QSOURCE0000001AA:9',
        resolution: 'source_wins',
      }),
    );
    expect(writes.map((w) => w.orgId)).toEqual(['org-b']);
    await handler.dispose();
  });
});

/*
 * A session that gave up reconnecting is not stopped: it ends in error, writes
 * how it ended into what it kept, then tells the page. The host takes the next
 * start meanwhile; once the end of the first is written, its error status went
 * to the page with its own target, as the stopped session's did above.
 */
describe('a session that gave up reconnecting, its end still being written', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the page nothing of it once another session, to another org, has started', async () => {
    const broker = createMockBroker();
    let n = 0;
    const deps = {
      log: vi.fn(),
      broker,
      configStore: memoryConfigStore(),
      orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
      nextId: () => `ext-${++n}`,
      infraServices: { productionGuard: new ProductionGuard() },
    } as unknown as HandlerDeps;
    const first = fakeTransport();
    const second = fakeTransport();
    let opened = 0;
    const source = memoryReader([{ Id: '00QSOURCE0000001AA', Ext__c: 'K1' }]);
    const target = memoryReader([]);
    const access: RealtimeOrgAccess = {
      openTransport: vi.fn(async () => {
        opened++;
        if (opened === 1) return first.transport;
        // The three reconnections of the first session fail.
        if (opened <= 4) throw new Error('handshake refused');
        return second.transport;
      }),
      reader: vi.fn((orgId: string) => (orgId === 'org-source' ? source : target)),
      writer: vi.fn(
        () => async (_config: SyncObjectConfig, records: Record<string, unknown>[]) => ({
          outcomes: records.map((): OperationOutcome => ({
            id: '00QTARGET0000001AA',
            success: true,
            errors: [],
          })),
          notes: [],
        }),
      ),
      tooling: vi.fn(async () => []),
    };
    const handler = new RealtimeHandler(deps, access);
    // The first session's end takes its time to be written.
    let endWritten: () => void = () => {};
    const slowEnd = new Promise<void>((resolve) => {
      endWritten = resolve;
    });
    let recorders = 0;
    handler.setRunCreations({
      recorder: () => {
        const mine = ++recorders;
        return {
          end: async () => {
            if (mine === 1) await slowEnd;
          },
          flush: async () => undefined,
        };
      },
    } as unknown as SyncRunCreations);
    const posted = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
      broker.postToWebview.mock.calls.map(
        ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
      );
    const ofType = (type: string) => posted().filter((m) => m.type === type);

    // Session 1 writes to org-a, loses its connection and gives up reconnecting.
    await handler.handle(start({ targetOrgId: 'org-a' }));
    const one = String(ofType('realtime:started')[0].payload.sessionId);
    first.goDown('connection lost');
    await vi.advanceTimersByTimeAsync(2_000 + 10_000 + 30_000 + 10);
    expect(opened).toBe(4);

    // Session 2 starts, writing to org-b, while the end of session 1 is written.
    await handler.handle(start({ targetOrgId: 'org-b' }));
    const two = String(ofType('realtime:started').at(-1)?.payload.sessionId);
    expect(ofType('realtime:started').at(-1)?.payload.success).toBe(true);
    expect(two).not.toBe(one);
    const before = posted().length;

    // The end of session 1 is written at last: the page hears nothing of it.
    endWritten();
    await vi.advanceTimersByTimeAsync(50);
    expect(posted().slice(before)).toEqual([]);
    expect(ofType('realtime:status:response').some((m) => m.payload.status === 'error')).toBe(
      false,
    );

    // What the host holds is session 2, writing to org-b.
    await handler.handle(request('realtime:status'));
    expect(ofType('realtime:status:response').at(-1)?.payload).toMatchObject({
      status: 'syncing',
      sessionId: two,
      targetOrgId: 'org-b',
    });
    await handler.dispose();
  });
});
