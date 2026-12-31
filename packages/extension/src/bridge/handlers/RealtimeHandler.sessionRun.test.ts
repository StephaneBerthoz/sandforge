import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import type { BaseMessage } from '@sandforge/shared';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
  connectionAnnouncing: vi.fn(),
  sessionRefusedOn: vi.fn(),
}));

import {
  connectionAnnouncing,
  getJsforceConnection,
  sessionRefusedOn,
} from '../../core/connection/ConnectionHelper.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import {
  SubscriptionRefused,
  type CometdTransport,
} from '../../modules/realtime/cometdTransport.js';
import type { DescribedField, OrgReader } from '../../modules/realtime/RealtimeApplier.js';
import {
  SyncRunCreations,
  type SyncRunCreationsDeps,
} from '../../modules/sync/SyncRunCreations.js';
import { overwriteBackupIdOf } from '../../modules/sync/syncOverwrites.js';
import { MovedDates } from '../../modules/forge/movedDates.js';
import { runsNotedIn } from '../../modules/forge/storageWritten.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { stoppedByFile } from '../../modules/audit/stoppedByFile.js';
import {
  DATED_ACCOUNT,
  DATED_LINE,
  DATED_ORG,
  datesKept,
  TO_AN_ACCOUNT,
  withDatedAccount,
} from '../../test/datedAccount.js';
import { createMockBroker, inboundRequest } from '../../test/mockFactories.js';
import { sayIn } from '../../test/sayIn.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes';
import { liveOrgAccess, RealtimeHandler, type RealtimeOrgAccess } from './RealtimeHandler';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const SOURCE_LEAD = fakeId('00Q', 1);
/** The lead the target holds under the key `K1`, and one it never held, created by an upsert. */
const TARGET_LEAD = fakeId('00Q', 2);
const MADE = fakeId('00Q', 3);

const STORAGE = path.join(path.sep, 'storage');

/** The user the session writes as, as the target's identity service names it. */
const SESSION_USER = '005000000000001AAA';

/** A disk in memory, as the runs' store writes it. */
function memoryRuns(full: () => boolean = () => false): SyncRunCreations {
  const files = new Map<string, string>();
  const deps: SyncRunCreationsDeps = {
    storagePath: STORAGE,
    readFile: async (filePath) => {
      const text = files.get(filePath);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    writeFile: async (filePath, content) => {
      files.set(filePath, content);
    },
    appendFile: async (filePath, content) => {
      if (full()) throw new Error('ENOSPC: no space left on device');
      files.set(filePath, (files.get(filePath) ?? '') + content);
    },
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    mkdir: async () => undefined,
    rm: async (filePath) => {
      files.delete(filePath);
    },
    listFiles: async (dirPath) =>
      [...files]
        .filter(([filePath]) => path.dirname(filePath) === dirPath)
        .map(([filePath, text]) => ({ name: path.basename(filePath), size: text.length })),
  };
  return new SyncRunCreations(deps);
}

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
  { name: 'Ext__c', type: 'string', createable: true, updateable: true, externalId: true },
  { name: 'Title', type: 'string', createable: true, updateable: true },
  { name: 'LastModifiedDate', type: 'datetime', createable: false, updateable: false },
];

/** An order's lines, matched by a key as the leads are. */
const ORDER_LINE_FIELDS: DescribedField[] = [
  { name: 'Id', type: 'id', createable: false, updateable: false },
  { name: 'Ext__c', type: 'string', createable: true, updateable: true, externalId: true },
  { name: 'PricebookEntryId', type: 'reference', createable: true, updateable: false },
  { name: 'UnitPrice', type: 'currency', createable: true, updateable: true },
  { name: 'ListPrice', type: 'currency', createable: true, updateable: false },
  { name: 'LastModifiedDate', type: 'datetime', createable: false, updateable: false },
];

/** An org answering `SELECT … FROM <object> WHERE <field> IN (…)` from memory. */
function memoryReader(
  rows: Array<Record<string, unknown>>,
  objectApiName = 'Lead',
  fields = LEAD_FIELDS,
): OrgReader {
  return {
    async query(soql) {
      if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
        return [{ PermissionsViewEncryptedData: true }];
      }
      const match = /FROM (\w+) WHERE (\w+) IN \((.*)\)/.exec(soql);
      if (match?.[1] !== objectApiName) throw new Error(`unexpected query: ${soql}`);
      const values = match[3].split(', ').map((v) => v.replace(/^'|'$/g, ''));
      return rows.filter((row) => values.includes(String(row[match[2]])));
    },
    async describe() {
      return { fields };
    },
  };
}

/** A CometD connection on which the test sends. */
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

const COMMIT = Date.parse('2026-09-23T10:00:00.000Z');

function leadChange(replayId: number, changeType: string, values: Record<string, unknown>) {
  return {
    event: { replayId },
    payload: {
      ChangeEventHeader: {
        entityName: 'Lead',
        changeType,
        recordIds: [SOURCE_LEAD],
        commitTimestamp: COMMIT,
        changedFields: Object.keys(values),
      },
      ...values,
    },
  };
}

/**
 * A handler whose sessions write through Sync's own writer, over a target
 * that takes every row: what reaches the target is what the jsforce calls
 * were given.
 */
function setup(
  options: {
    targetRows?: Array<Record<string, unknown>>;
    /** Most records a call may hold before a trigger of the target passes a limit on it. */
    automationTakes?: number;
    /** The keys of records a trigger passes a limit on by themselves, whatever call holds them. */
    heavy?: readonly string[];
    /** The API requests the target has left today; not told when absent. */
    requestsLeft?: number;
    /** Whether the disk takes no more of the session's file. */
    diskFull?: () => boolean;
    /** How many upserts the target takes before its session ends, and it refuses every call. */
    endsAfter?: number;
    /** The language the editor is set to; English when absent. */
    language?: string;
    /** The object the session watches and its fields; Lead when absent. */
    object?: { name: string; fields: DescribedField[] };
    /** What says which orgs the session's two are; neither names an Organization Id when absent. */
    orgs?: Partial<Pick<HandlerDeps, 'orgManager' | 'sandboxRefreshes'>>;
  } = {},
) {
  const broker = createMockBroker();
  const configStore = memoryConfigStore();
  let n = 0;
  const deps = {
    log: vi.fn(),
    broker,
    configStore,
    orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox' })) },
    orgRegistry: {},
    nextId: () => `ext-${++n}`,
    infraServices: { productionGuard: new ProductionGuard() },
    ...(options.language ? { say: sayIn(options.language) } : {}),
    ...options.orgs,
  } as unknown as HandlerDeps;
  const transport = fakeTransport();
  const { name, fields } = options.object ?? { name: 'Lead', fields: LEAD_FIELDS };
  const source = memoryReader([{ Id: SOURCE_LEAD, Ext__c: 'K1' }], name, fields);
  const target = memoryReader(
    options.targetRows ?? [
      {
        Id: TARGET_LEAD,
        Ext__c: 'K1',
        Title: 'Old',
        LastModifiedDate: '2026-09-23T09:00:00.000+0000',
      },
    ],
    name,
    fields,
  );
  const sent: string[] = [];
  /** The rows of every upsert, as they went. */
  const rowsSent: Array<Record<string, unknown>> = [];
  const sobject = {
    upsert: vi.fn(async (rows: Array<Record<string, unknown>>) => {
      if (sent.length >= (options.endsAfter ?? Infinity)) {
        throw Object.assign(new Error(SESSION_ENDED), { errorCode: 'INVALID_SESSION_ID' });
      }
      sent.push(`upsert ${rows.map((row) => String(row.Ext__c)).join(',')}`);
      rowsSent.push(...rows);
      if (
        rows.length > (options.automationTakes ?? Infinity) ||
        rows.some((row) => options.heavy?.includes(String(row.Ext__c)))
      ) {
        // Rolled back whole, each row refused with the limit, as the org answers.
        return rows.map(() => ({ success: false, errors: [LIMIT_REFUSAL] }));
      }
      return rows.map((row) =>
        row.Ext__c === 'K1'
          ? { id: TARGET_LEAD, success: true, created: false }
          : { id: MADE, success: true, created: true },
      );
    }),
    destroy: vi.fn(async (ids: string[]) => {
      sent.push(`delete ${ids.join(',')}`);
      return ids.map((id) => ({ id, success: true }));
    }),
  };
  const limits = vi.fn(async () =>
    options.requestsLeft === undefined
      ? {}
      : { DailyApiRequests: { Max: 100_000, Remaining: options.requestsLeft } },
  );
  vi.mocked(getJsforceConnection).mockResolvedValue({
    instanceUrl: 'https://target.example.invalid',
    request: limits,
    describe: async () => ({
      name,
      createable: true,
      updateable: true,
      fields,
    }),
  } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
  vi.mocked(connectionAnnouncing).mockResolvedValue({
    sobject: () => sobject,
  } as unknown as Awaited<ReturnType<typeof connectionAnnouncing>>);
  const access: RealtimeOrgAccess = {
    openTransport: vi.fn(async () => transport.transport),
    reader: (orgId: string) => (orgId === 'org-source' ? source : target),
    // Sync's own writer, as the extension's sessions write.
    writer: liveOrgAccess(deps).writer,
    tooling: vi.fn(async () => []),
    identity: vi.fn(async () => ({ user_id: SESSION_USER })),
  };
  const handler = new RealtimeHandler(deps, access);
  const runs = memoryRuns(options.diskFull);
  const backups: Array<{ objectApiName: string; records: unknown[] }> = [];
  handler.setRunCreations(runs);
  handler.setBackupRecordStore({
    begin: async () => undefined,
    append: async (_id, objectApiName, records) => {
      backups.push({ objectApiName, records: [...records] });
    },
  });
  const posted = (): Array<BaseMessage & { payload: Record<string, unknown> }> =>
    broker.postToWebview.mock.calls.map(
      ([message]) => message as BaseMessage & { payload: Record<string, unknown> },
    );
  const ofType = (type: string) => posted().filter((m) => m.type === type);
  return {
    handler,
    access,
    transport,
    runs,
    backups,
    sent,
    rowsSent,
    ofType,
    broker,
    limits,
    configStore,
  };
}

/** What an org answers every call once its session ended. */
const SESSION_ENDED = 'INVALID_SESSION_ID: Session expired or invalid';

/** A trigger that runs a query per record, on a call of more than it can take. */
const LIMIT_REFUSAL = {
  statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
  message: 'Lead_Trigger: System.LimitException: Too many SOQL queries: 101',
  fields: [],
};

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
        applyDeletes: true,
      },
    ],
    conflictStrategy: 'source_wins',
    flushIntervalMs: 150,
    maxBatchSize: 100,
    ...overrides,
  });
}

describe('RealtimeHandler — a session keeps what it writes, for its removal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearDescribeCache();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the user the session writes as in its file, asked of the target', async () => {
    const { handler, access, transport, runs, ofType } = setup();
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    expect(access.identity).toHaveBeenCalledTimes(1);
    expect(access.identity).toHaveBeenCalledWith('org-target');
    expect((await runs.get(sessionId))?.runUserId).toBe(SESSION_USER);
  });

  it('names its orgs in its file by the Ids they answer with, beside those they were registered with', async () => {
    const registered = { 'org-source': '00D000000000001AAA', 'org-target': '00D000000000002AAA' };
    const { handler, transport, runs, ofType } = setup({
      orgs: {
        orgManager: {
          getOrg: (id: keyof typeof registered) => ({ orgType: 'Sandbox', orgId: registered[id] }),
        } as unknown as HandlerDeps['orgManager'],
        // The target was refreshed since it was registered.
        sandboxRefreshes: {
          organizationIdOf: (id: string) =>
            id === 'org-target' ? '00D000000000009AAA' : undefined,
          refreshesOf: () => [],
        } as unknown as HandlerDeps['sandboxRefreshes'],
      },
    });
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    expect(await runs.get(sessionId)).toMatchObject({
      sourceOrgId: 'org-source',
      sourceOrganizationId: '00D000000000001AAA',
      targetOrgId: 'org-target',
      targetOrganizationId: '00D000000000009AAA',
    });
  });

  it('keeps what a session writes over, with its values from before, and ends it once the session stops', async () => {
    const { handler, transport, runs, backups, sent, ofType } = setup();
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    expect(sent).toEqual(['upsert K1']);
    // Written down as it went: a window closed now leaves it removable.
    expect(await runs.get(sessionId)).toMatchObject({
      runId: sessionId,
      realtime: true,
      overwritten: [
        { objectApiName: 'Lead', backup: overwriteBackupIdOf(sessionId), ids: [TARGET_LEAD] },
      ],
    });
    expect((await runs.get(sessionId))?.end).toBeUndefined();
    expect(backups).toEqual([
      { objectApiName: 'Lead', records: [{ Id: TARGET_LEAD, Title: 'Old' }] },
    ]);
    // Its removal waits while it writes.
    expect(handler.isRunning(sessionId)).toBe(true);

    await handler.handle(request('realtime:stop', { sessionId }));

    expect(handler.isRunning(sessionId)).toBe(false);
    expect((await runs.get(sessionId))?.end).toMatchObject({ status: 'success' });
  });

  it('keeps what a session creates', async () => {
    const { handler, transport, runs, sent, ofType } = setup({ targetRows: [] });
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    // A lead the target does not hold, created by the upsert of its key.
    transport.send(
      '/data/LeadChangeEvent',
      leadChange(8, 'CREATE', { Ext__c: 'K2', Title: 'New' }),
    );
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId }));

    expect(sent).toEqual(['upsert K2']);
    expect(await runs.get(sessionId)).toMatchObject({
      created: [{ objectApiName: 'Lead', ids: [MADE] }],
      end: { status: 'success' },
    });
  });

  it('says each change the target refuses once its session ended, and keeps what went before for its removal', async () => {
    const { handler, transport, runs, sent, ofType } = setup({ targetRows: [], endsAfter: 1 });
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send(
      '/data/LeadChangeEvent',
      leadChange(8, 'CREATE', { Ext__c: 'K2', Title: 'New' }),
    );
    await vi.advanceTimersByTimeAsync(150);

    transport.send(
      '/data/LeadChangeEvent',
      leadChange(9, 'CREATE', { Ext__c: 'K3', Title: 'Late' }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await handler.handle(request('realtime:stop', { sessionId }));

    expect(sent).toEqual(['upsert K2']);
    expect(
      ofType('realtime:events-batch').flatMap(
        ({ payload }) => payload.events as Array<{ outcome: string; error?: string }>,
      ),
    ).toMatchObject([
      { outcome: 'applied' },
      { outcome: 'failed', error: expect.stringContaining('INVALID_SESSION_ID') },
    ]);
    expect(await runs.get(sessionId)).toMatchObject({
      created: [{ objectApiName: 'Lead', ids: [MADE] }],
      end: { status: 'partial' },
    });
  });

  it('names the source of each copy it writes by a key, and that key, for a later run that matches on another', async () => {
    const { handler, transport, runs, ofType } = setup({ targetRows: [] });
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    transport.send(
      '/data/LeadChangeEvent',
      leadChange(8, 'CREATE', { Ext__c: 'K2', Title: 'New' }),
    );
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId }));

    const kept = await runs.get(sessionId);
    expect(kept).toMatchObject({
      copies: { [SOURCE_LEAD]: MADE },
      copiedOf: ['Lead'],
      matchFields: { Lead: 'Ext__c' },
    });
    // It makes unreachable the emails and phone numbers of what it writes.
    expect(kept).not.toHaveProperty('keepContactPoints');
  });

  it('writes no second record of one a run of Sync copied there and whose key it anonymized, and says so', async () => {
    // The copy holds the key's replacement: matched on the key, the session finds none.
    const { handler, transport, runs, sent, ofType } = setup({
      targetRows: [{ Id: TARGET_LEAD, Ext__c: 'made up', Title: 'Old' }],
    });
    const earlier = runs.recorder({
      runId: 'sync-1',
      configId: 'config-1',
      configName: 'Leads',
      sourceOrgId: 'org-source',
      targetOrgId: 'org-target',
    });
    earlier.notAsRead?.('Lead', { anonymized: ['Ext__c'] });
    earlier.note('Lead', [TARGET_LEAD]);
    earlier.copies?.('Lead', [[SOURCE_LEAD, TARGET_LEAD]]);
    await earlier.end({ status: 'success' });
    await handler.handle(start());

    transport.send(
      '/data/LeadChangeEvent',
      leadChange(8, 'CREATE', { Ext__c: 'K1', Title: 'New' }),
    );
    await vi.advanceTimersByTimeAsync(150);

    expect(sent).toEqual([]);
    const [batch] = ofType('realtime:events-batch');
    expect(batch.payload.events).toMatchObject([
      {
        outcome: 'failed',
        error: expect.stringContaining('copied this record and anonymized its Ext__c'),
      },
    ]);
  });

  it('knows the records a run copies while the session goes on, with those of the runs before it', async () => {
    const { handler, transport, runs, sent, ofType } = setup({
      targetRows: [{ Id: TARGET_LEAD, Ext__c: 'made up', Title: 'Old' }],
    });
    await handler.handle(start());
    // A first record created: the session has read the runs kept so far, none.
    const other = leadChange(8, 'CREATE', { Ext__c: 'K2', Title: 'New' });
    other.payload.ChangeEventHeader.recordIds = [fakeId('00Q', 9)];
    transport.send('/data/LeadChangeEvent', other);
    await vi.advanceTimersByTimeAsync(150);
    expect(sent).toEqual(['upsert K2']);

    // A run of the Sync page copies the lead meanwhile, its key anonymized.
    const during = runs.recorder({
      runId: 'sync-1',
      configId: 'config-1',
      configName: 'Leads',
      sourceOrgId: 'org-source',
      targetOrgId: 'org-target',
    });
    during.notAsRead?.('Lead', { anonymized: ['Ext__c'] });
    during.note('Lead', [TARGET_LEAD]);
    during.copies?.('Lead', [[SOURCE_LEAD, TARGET_LEAD]]);
    await during.end({ status: 'success' });
    transport.send(
      '/data/LeadChangeEvent',
      leadChange(9, 'CREATE', { Ext__c: 'K1', Title: 'New' }),
    );
    await vi.advanceTimersByTimeAsync(150);

    expect(sent).toEqual(['upsert K2']);
    expect(ofType('realtime:events-batch').at(-1)?.payload.events).toMatchObject([
      { outcome: 'failed', error: expect.stringContaining('anonymized its Ext__c') },
    ]);
  });

  it('writes no second record of one a run that anonymizes nothing copied, its email made unreachable', async () => {
    const byEmail = LEAD_FIELDS.map((each) =>
      each.name === 'Ext__c' ? { ...each, type: 'email', length: 80 } : each,
    );
    const { handler, transport, runs, sent, ofType } = setup({
      targetRows: [{ Id: TARGET_LEAD, Ext__c: 'marie@acme.example.invalid', Title: 'Old' }],
      object: { name: 'Lead', fields: byEmail },
    });
    // Inserted by a run in the default mode: nothing anonymized, nothing matched on.
    const earlier = runs.recorder({
      runId: 'sync-1',
      configId: 'config-1',
      configName: 'Leads',
      sourceOrgId: 'org-source',
      targetOrgId: 'org-target',
    });
    earlier.note('Lead', [TARGET_LEAD]);
    earlier.copies?.('Lead', [[SOURCE_LEAD, TARGET_LEAD]]);
    await earlier.end({ status: 'success' });
    await handler.handle(start());

    transport.send(
      '/data/LeadChangeEvent',
      leadChange(8, 'CREATE', { Ext__c: 'marie@acme.example', Title: 'New' }),
    );
    await vi.advanceTimersByTimeAsync(150);

    expect(sent).toEqual([]);
    expect(ofType('realtime:events-batch')[0].payload.events).toMatchObject([
      {
        outcome: 'failed',
        error: expect.stringContaining('made the email or phone number it holds unreachable'),
      },
    ]);
  });

  it('keeps the record a session deletes as the source deleted it, for its removal to bring back', async () => {
    const { handler, transport, runs, sent, ofType } = setup();
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    transport.send('/data/LeadChangeEvent', leadChange(9, 'DELETE', {}));
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId }));

    expect(sent).toEqual([`delete ${TARGET_LEAD}`]);
    expect((await runs.get(sessionId))?.deleted).toEqual([
      { objectApiName: 'Lead', ids: [TARGET_LEAD] },
    ]);
  });

  it('deletes an account and its contact in one call, and keeps both for its removal to bring back', async () => {
    const { handler, access, transport, runs, sent, ofType } = setup();
    const [account, contact] = [fakeId('001', 1), fakeId('003', 1)];
    const held: Readonly<Record<string, Record<string, unknown>>> = {
      Account: { Id: account },
      Contact: { Id: contact, AccountId: account },
    };
    access.reader = () => ({
      query: async (soql) => {
        const row = held[/FROM (\w+)/.exec(soql)?.[1] ?? ''];
        return row && soql.includes(String(row.Id)) ? [row] : [];
      },
      describe: async (name) => ({
        fields: LEAD_FIELDS,
        childRelationships:
          name === 'Account'
            ? [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }]
            : [],
      }),
    });
    const objects = ['Contact', 'Account'];
    await handler.handle(
      start({
        watchedObjects: objects,
        apply: objects.map((objectApiName) => ({
          objectApiName,
          match: { kind: 'id' },
          applyDeletes: true,
        })),
      }),
    );
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

    [contact, account].forEach((id, at) => {
      const change = leadChange(9 + at, 'DELETE', {});
      Object.assign(change.payload.ChangeEventHeader, {
        entityName: objects[at],
        recordIds: [id],
      });
      transport.send(`/data/${objects[at]}ChangeEvent`, change);
    });
    await vi.advanceTimersByTimeAsync(150);
    await handler.handle(request('realtime:stop', { sessionId }));

    expect(sent).toEqual([`delete ${account}`]);
    expect((await runs.get(sessionId))?.deleted).toEqual(
      expect.arrayContaining([
        { objectApiName: 'Account', ids: [account] },
        { objectApiName: 'Contact', ids: [contact] },
      ]),
    );
  });

  describe('what the target deletes along with an account, whoever made it', () => {
    const [account, task] = [fakeId('001', 1), fakeId('00T', 1)];
    /** A target holding an account, last edited at `edited`, and a task someone made under it, read once `asked`. */
    const holdingATask = (edited: string, asked?: Promise<void>): OrgReader => ({
      query: async (soql) => {
        if (!soql.includes(account)) return [];
        await asked;
        if (soql.includes('FROM Task')) return [{ Id: task, WhatId: account }];
        return soql.includes('FROM Account') ? [{ Id: account, LastModifiedDate: edited }] : [];
      },
      describe: async (name) => ({
        fields: LEAD_FIELDS,
        childRelationships:
          name === 'Account'
            ? [{ childSObject: 'Task', field: 'WhatId', cascadeDelete: true }]
            : [],
      }),
      workedObjects: async () => new Set(['Account', 'Task']),
    });
    const accountDeleted = () => {
      const change = leadChange(9, 'DELETE', {});
      Object.assign(change.payload.ChangeEventHeader, {
        entityName: 'Account',
        recordIds: [account],
      });
      return change;
    };
    const ACCOUNTS = {
      watchedObjects: ['Account'],
      apply: [{ objectApiName: 'Account', match: { kind: 'id' }, applyDeletes: true }],
    };

    it.each(['stopped from its page', 'cancelled from Live Operations'])(
      'is named in the session’s file, and in its notes once %s',
      async (how) => {
        const { handler, access, transport, runs, ofType } = setup();
        const { BackgroundOperationRegistry } =
          await import('../../core/engine/BackgroundOperationRegistry.js');
        const registry = new BackgroundOperationRegistry();
        handler.setRegistry(registry);
        let goOn: () => void = () => undefined;
        const asked = new Promise<void>((resolve) => (goOn = resolve));
        access.reader = () => holdingATask('2026-09-23T09:00:00.000+0000', asked);
        await handler.handle(start(ACCOUNTS));
        const sessionId = String(ofType('realtime:started')[0].payload.sessionId);

        transport.send('/data/AccountChangeEvent', accountDeleted());
        await vi.advanceTimersByTimeAsync(150);
        // Stopped as its last batch is being written: no status is pushed after it.
        const stopped =
          how === 'stopped from its page'
            ? handler.handle(request('realtime:stop', { sessionId }))
            : registry.abort(sessionId);
        goOn();
        await stopped;
        await vi.waitFor(() => expect(ofType('realtime:stopped')).toHaveLength(1));

        expect(ofType('realtime:stopped')[0].payload.notes).toEqual([
          'With the 1 record of Account the session deleted, the target also deleted what hung ' +
            'from it there, whoever made it: Task: 1.',
        ]);
        expect((await runs.get(sessionId))?.wentAlong).toEqual([
          { objectApiName: 'Task', rows: [{ id: task, under: account }] },
        ]);
      },
    );

    it('is counted with a deletion held for a decision, before anything goes', async () => {
      const { handler, access, transport, sent, ofType } = setup();
      access.reader = () => holdingATask('2026-09-23T11:00:00.000+0000');
      await handler.handle(start({ ...ACCOUNTS, conflictStrategy: 'manual' }));

      transport.send('/data/AccountChangeEvent', accountDeleted());
      await vi.advanceTimersByTimeAsync(150);

      expect(ofType('realtime:conflict')[0].payload).toMatchObject({
        changeType: 'DELETE',
        goesAlong: [{ objectApiName: 'Task', records: 1 }],
      });
      expect(sent).toEqual([]);
    });
  });

  it('says a session stopped from Live Operations was cancelled', async () => {
    const { handler, transport, runs, ofType } = setup();
    const { BackgroundOperationRegistry } =
      await import('../../core/engine/BackgroundOperationRegistry.js');
    const registry = new BackgroundOperationRegistry();
    handler.setRegistry(registry);
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    registry.abort(sessionId);
    await vi.advanceTimersByTimeAsync(0);

    expect(ofType('realtime:stopped')[0].payload.reason).toBe('cancelled');
    expect((await runs.get(sessionId))?.end).toMatchObject({ status: 'success', cancelled: true });
    expect(handler.isRunning(sessionId)).toBe(false);
  });

  it('ends what a session wrote before the page hears it gave up reconnecting', async () => {
    const { handler, access, transport, runs, ofType, broker } = setup();
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);
    vi.mocked(access.openTransport).mockRejectedValue(new Error('401::Authentication invalid'));
    // The tab lists the session for removal as it hears: by then it is no longer written.
    let writingWhenSaid: boolean | undefined;
    broker.postToWebview.mockImplementation((message: BaseMessage & { payload?: unknown }) => {
      const payload = message.payload as { status?: string } | undefined;
      if (message.type === 'realtime:status:response' && payload?.status === 'error') {
        writingWhenSaid = handler.isRunning(sessionId);
      }
    });

    transport.goDown('401::Authentication invalid');
    await vi.advanceTimersByTimeAsync(45_000);

    expect(writingWhenSaid).toBe(false);
    expect((await runs.get(sessionId))?.end).toMatchObject({ status: 'success' });
    // Stopped after, it writes no second end.
    await handler.handle(request('realtime:stop', { sessionId }));
    expect((await runs.list()).filter((run) => run.runId === sessionId)).toHaveLength(1);
  });

  it('says in the audit trail that its own file took no more, which has then no end to say it', async () => {
    let full = false;
    const { handler, transport, runs, ofType, configStore } = setup({ diskFull: () => full });
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    full = true;
    await handler.handle(request('realtime:stop', { sessionId }));

    expect((await runs.get(sessionId))?.end).toBeUndefined();
    const store = configStore as unknown as ConfigStore;
    expect(new AuditTrailStore(store).read()[0]?.details).toMatchObject({
      code: 'RUN_FILE_UNWRITTEN',
      keptAs: sessionId,
    });
    expect(stoppedByFile(store).run(sessionId)).toBe(true);
    // Its user is told once that some of what it wrote was not kept.
    expect(ofType('notification')).toHaveLength(1);
  });

  it('says nothing of its file in the audit trail when it took every line', async () => {
    const { handler, transport, ofType, configStore } = setup();
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    await handler.handle(request('realtime:stop', { sessionId }));

    const store = configStore as unknown as ConfigStore;
    expect(new AuditTrailStore(store).read()[0]?.details?.code).toBeUndefined();
    expect(stoppedByFile(store).run(sessionId)).toBe(false);
  });

  it('ends what a session wrote as the extension deactivates', async () => {
    const { handler, transport, runs, ofType } = setup();
    await handler.handle(start());
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    await handler.dispose();

    expect((await runs.get(sessionId))?.end).toMatchObject({ status: 'success' });
  });

  it('is noted from its first write to its stop, by the id of its file, for a removal of the other side', async () => {
    // Its file is in the editor's storage, which no terminal reads: noted
    // nowhere else, what it created went with a run a terminal took back.
    const org = '00D000000000081AAA';
    const { handler, transport, ofType } = setup();
    await handler.handle(start({ targetOrgId: org }));
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    expect(runsNotedIn(org)).toEqual([]);

    vi.setSystemTime(new Date('2026-09-23T10:00:00.000Z'));
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);
    transport.send('/data/LeadChangeEvent', leadChange(8, 'UPDATE', { Title: 'Owner' }));
    await vi.advanceTimersByTimeAsync(150);

    const from = Date.parse('2026-09-23T10:00:00.150Z');
    const noted = { id: sessionId, action: 'realtime_sync', side: 'terminal', from };
    vi.setSystemTime(new Date('2026-09-23T11:00:00.000Z'));
    expect(runsNotedIn(org)).toEqual([
      {
        ...noted,
        to: Date.parse('2026-09-23T11:00:00.000Z'),
        unended: {
          action: 'realtime_sync',
          begunAt: '2026-09-23T10:00:00.150Z',
          countedTo: '2026-09-24T10:00:00.150Z',
        },
      },
    ]);

    await handler.handle(request('realtime:stop', { sessionId }));
    vi.setSystemTime(new Date('2026-09-23T12:00:00.000Z'));
    expect(runsNotedIn(org)).toEqual([
      { ...noted, to: Date.parse('2026-09-23T11:00:00.000Z'), ended: true, objects: ['Lead'] },
    ]);
  });

  it('is still under way for a removal more than a day after its first write, while it writes', async () => {
    const org = '00D000000000083AAA';
    const { handler, transport } = setup();
    vi.setSystemTime(new Date('2026-09-23T10:00:00.000Z'));
    await handler.handle(start({ targetOrgId: org }));
    for (const [n, at] of ['2026-09-23T10:00:00.000Z', '2026-09-24T09:00:00.000Z'].entries()) {
      vi.setSystemTime(new Date(at));
      transport.send('/data/LeadChangeEvent', leadChange(7 + n, 'UPDATE', { Title: `No ${n}` }));
      await vi.advanceTimersByTimeAsync(150);
    }

    vi.setSystemTime(new Date('2026-09-25T08:00:00.000Z'));
    expect(runsNotedIn(org)).toEqual([
      expect.objectContaining({
        from: Date.parse('2026-09-23T10:00:00.150Z'),
        to: Date.parse('2026-09-25T08:00:00.000Z'),
      }),
    ]);
    await handler.dispose();
  });

  it('is noted by no removal when it only watches', async () => {
    const org = '00D000000000082AAA';
    const { handler, transport } = setup();
    await handler.handle(start({ targetOrgId: org, apply: [] }));
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    expect(runsNotedIn(org)).toEqual([]);
    await handler.dispose();
  });

  it('keeps nothing of a session that only watches', async () => {
    const { handler, transport, runs, sent, ofType } = setup();
    await handler.handle(start({ apply: [] }));
    const sessionId = String(ofType('realtime:started')[0].payload.sessionId);
    transport.send('/data/LeadChangeEvent', leadChange(7, 'UPDATE', { Title: 'Buyer' }));
    await vi.advanceTimersByTimeAsync(150);

    expect(handler.isRunning(sessionId)).toBe(false);
    await handler.handle(request('realtime:stop', { sessionId }));
    expect(sent).toEqual([]);
    expect(await runs.list()).toEqual([]);
  });

  it('leaves nothing open for a session the source refused', async () => {
    const { handler, access, runs, ofType } = setup();
    const sessionId = '6f1c2a90-0000-4000-8000-000000000001';
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(sessionId);
    vi.mocked(access.openTransport).mockRejectedValue(new Error('INVALID_SESSION_ID'));

    await handler.handle(start());

    expect(ofType('realtime:started')[0].payload).toMatchObject({ success: false });
    expect(await runs.list()).toEqual([]);
    expect(handler.isRunning(sessionId)).toBe(false);
    vi.restoreAllMocks();
  });

  it('leaves nothing open for a session whose every object the source refused', async () => {
    const { handler, transport, runs, ofType } = setup();
    vi.mocked(transport.transport.subscribe).mockRejectedValue(
      new SubscriptionRefused('/data/LeadChangeEvent', '403::User not allowed to subscribe'),
    );

    await handler.handle(start());

    const [started] = ofType('realtime:started');
    expect(started.payload).toMatchObject({ success: false });
    expect(handler.isRunning(String(started.payload.sessionId))).toBe(false);
    expect(await runs.list()).toEqual([]);
  });
});

describe('RealtimeHandler — an order product created on a price of the target', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearDescribeCache();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const PRICE = fakeId('01u', 1);
  const watched = {
    watchedObjects: ['OrderItem'],
    apply: [
      {
        objectApiName: 'OrderItem',
        match: { kind: 'externalId', field: 'Ext__c' },
        applyDeletes: false,
      },
    ],
  };
  /** An order product as the source publishes it, created on a price it holds at 10. */
  const lineCreated = (replayId: number, key: string) => ({
    event: { replayId },
    payload: {
      ChangeEventHeader: {
        entityName: 'OrderItem',
        changeType: 'CREATE',
        recordIds: [fakeId('802', replayId)],
        commitTimestamp: COMMIT,
        changedFields: [],
      },
      Ext__c: key,
      PricebookEntryId: PRICE,
      UnitPrice: 12,
      ListPrice: 10,
    },
  });

  it('goes in without the source’s list price, and the session’s notes say how many did', async () => {
    const { handler, transport, rowsSent, ofType } = setup({
      targetRows: [],
      object: { name: 'OrderItem', fields: ORDER_LINE_FIELDS },
    });
    await handler.handle(start(watched));
    const notes = () => ofType('realtime:status:response').at(-1)?.payload.notes;

    transport.send('/data/OrderItemChangeEvent', lineCreated(7, 'L1'));
    await vi.advanceTimersByTimeAsync(150);

    expect(rowsSent).toEqual([{ Ext__c: 'L1', PricebookEntryId: PRICE, UnitPrice: 12 }]);
    expect(notes()).toEqual([
      '1 order product went in without the list price read in the source: it takes the amount of ' +
        'the price it points to in the target, as Salesforce requires.',
    ]);

    transport.send('/data/OrderItemChangeEvent', lineCreated(8, 'L2'));
    transport.send('/data/OrderItemChangeEvent', lineCreated(9, 'L3'));
    await vi.advanceTimersByTimeAsync(150);

    // Those of the whole session, not of its last write.
    expect(notes()).toEqual([
      '3 order products went in without the list price read in the source: each takes the amount ' +
        'of the price it points to in the target, as Salesforce requires.',
    ]);
  });

  it('says it in the editor’s language', async () => {
    const { handler, transport, ofType } = setup({
      targetRows: [],
      object: { name: 'OrderItem', fields: ORDER_LINE_FIELDS },
      language: 'fr',
    });
    await handler.handle(start(watched));

    transport.send('/data/OrderItemChangeEvent', lineCreated(7, 'L1'));
    await vi.advanceTimersByTimeAsync(150);

    expect(ofType('realtime:status:response').at(-1)?.payload.notes).toEqual([
      "1 produit de commande a été créé sans le prix catalogue lu dans la source : il prend le montant du prix vers lequel il pointe dans la cible, comme Salesforce l'exige.",
    ]);
  });
});

describe('RealtimeHandler — a call the target’s automation refuses for a Salesforce limit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearDescribeCache();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A burst of `count` leads created in the source, sent as the org sends them, one an event. */
  const burst = (transport: ReturnType<typeof fakeTransport>, from: number, count: number) => {
    for (let n = from; n < from + count; n++) {
      const change = leadChange(n, 'CREATE', { Ext__c: `B${n}`, Title: 'New' });
      change.payload.ChangeEventHeader.recordIds = [fakeId('00Q', 1_000 + n)];
      transport.send('/data/LeadChangeEvent', change);
    }
  };
  /** The records each call sent carried. */
  const callSizes = (sent: readonly string[]) => sent.map((call) => call.split(',').length);

  it('goes again in smaller calls, and the next write goes at the size the first one found', async () => {
    const { handler, transport, sent, ofType, limits } = setup({
      targetRows: [],
      automationTakes: 50,
      requestsLeft: 10_000,
    });
    await handler.handle(start());

    burst(transport, 1, 100);
    await vi.advanceTimersByTimeAsync(150);
    // Refused whole, a record on its own, then the rest in halves.
    expect(callSizes(sent)).toEqual([100, 1, 50, 49]);

    sent.length = 0;
    burst(transport, 101, 100);
    await vi.advanceTimersByTimeAsync(150);
    // The size is the session's: nothing is refused, nor searched for, again.
    expect(callSizes(sent)).toEqual([50, 50]);

    const outcomes = ofType('realtime:events-batch').flatMap(
      (m) => m.payload.events as Array<{ outcome: string }>,
    );
    expect(outcomes).toHaveLength(200);
    expect(outcomes.every((event) => event.outcome === 'applied')).toBe(true);
    // Read once for the session's day.
    expect(limits).toHaveBeenCalledTimes(1);
    // The page says which trigger, and what it cost.
    const notes = ofType('realtime:status:response').at(-1)?.payload.notes as string[];
    expect(notes.join('\n')).toContain(
      'Lead: Lead_Trigger hit Too many SOQL queries on a call of 100: sent 50 at a time, 4 calls more.',
    );
  });

  it('says what the smaller calls cost in the editor’s language', async () => {
    const { handler, transport, ofType } = setup({
      targetRows: [],
      automationTakes: 50,
      requestsLeft: 10_000,
      language: 'fr',
    });
    await handler.handle(start());

    burst(transport, 1, 100);
    await vi.advanceTimersByTimeAsync(150);

    expect(ofType('realtime:status:response').at(-1)?.payload.notes).toEqual([
      'Lead : Lead_Trigger a atteint Too many SOQL queries sur un appel de 100 : envoyés par 50 à la fois, 3 appels de plus.',
    ]);
  });

  /** The outcome of each change of the batches posted, in their order. */
  const outcomesOf = (ofType: ReturnType<typeof setup>['ofType']) =>
    ofType('realtime:events-batch').flatMap((m) =>
      (m.payload.events as Array<{ outcome: string }>).map((event) => event.outcome),
    );
  /** What the tab says of the session, on its last status. */
  const notesOf = (ofType: ReturnType<typeof setup>['ofType']) =>
    ((ofType('realtime:status:response').at(-1)?.payload.notes ?? []) as string[]).join('\n');

  it('still goes again in smaller calls after one record was refused alone, twice', async () => {
    const { handler, transport, sent, ofType } = setup({
      automationTakes: 50,
      heavy: ['K1'],
      requestsLeft: 10_000,
    });
    await handler.handle(start());

    // The same record changed twice, each change the only one of its flush.
    for (const replayId of [1, 2]) {
      transport.send(
        '/data/LeadChangeEvent',
        leadChange(replayId, 'UPDATE', { Title: `Buyer ${replayId}` }),
      );
      await vi.advanceTimersByTimeAsync(150);
    }
    expect(sent).toEqual(['upsert K1', 'upsert K1']);
    expect(notesOf(ofType)).not.toContain('Not sent in smaller calls');

    sent.length = 0;
    burst(transport, 3, 100);
    await vi.advanceTimersByTimeAsync(150);

    expect(callSizes(sent)).toEqual([100, 1, 50, 49]);
    const outcomes = outcomesOf(ofType);
    expect(outcomes.slice(0, 2)).toEqual(['failed', 'failed']);
    expect(outcomes.slice(2)).toEqual(Array.from({ length: 100 }, () => 'applied'));
    // The call the size was found on, not the record alone before it.
    expect(notesOf(ofType)).toContain('on a call of 100: sent 50 at a time, 3 calls more.');
  });

  it('still goes again in smaller calls after two records refused alone came in one flush', async () => {
    const { handler, transport, sent, ofType } = setup({
      targetRows: [],
      automationTakes: 50,
      heavy: ['B1', 'B2'],
      requestsLeft: 10_000,
    });
    await handler.handle(start());

    burst(transport, 1, 2);
    await vi.advanceTimersByTimeAsync(150);
    // Refused together, then each on its own.
    expect(callSizes(sent)).toEqual([2, 1, 1]);

    sent.length = 0;
    burst(transport, 3, 100);
    await vi.advanceTimersByTimeAsync(150);

    expect(callSizes(sent)).toEqual([100, 1, 50, 49]);
    expect(outcomesOf(ofType).slice(2)).toEqual(Array.from({ length: 100 }, () => 'applied'));
    // The call that was split, not the one of 2 before it.
    expect(notesOf(ofType)).toContain('on a call of 100: sent 50 at a time, 5 calls more.');
  });

  it('no longer says a smaller call would not take the changes once a later burst went in smaller calls', async () => {
    const { handler, transport, sent, ofType } = setup({
      targetRows: [],
      automationTakes: 50,
      heavy: ['B1', 'B2', 'B3'],
      requestsLeft: 10_000,
    });
    await handler.handle(start());

    burst(transport, 1, 3);
    await vi.advanceTimersByTimeAsync(150);
    // Two refused on their own: the third is left as it was refused, and the tab says so.
    expect(callSizes(sent)).toEqual([3, 1, 1]);
    expect(notesOf(ofType)).toContain('a smaller call would not take it');

    burst(transport, 4, 100);
    await vi.advanceTimersByTimeAsync(150);

    expect(callSizes(sent).slice(3)).toEqual([100, 1, 50, 49]);
    expect(notesOf(ofType)).toContain('on a call of 100: sent 50 at a time');
    expect(notesOf(ofType)).not.toContain('a smaller call would not take it');
    // What to fix for the records refused alone is still said.
    expect(notesOf(ofType)).toContain('Sent on its own, the record still made');
  });

  it('spends none of the last requests the target has, and says why the changes stay refused', async () => {
    const { handler, transport, sent, ofType } = setup({
      targetRows: [],
      automationTakes: 50,
      requestsLeft: 1,
    });
    await handler.handle(start());

    burst(transport, 1, 100);
    await vi.advanceTimersByTimeAsync(150);

    expect(callSizes(sent)).toEqual([100]);
    const [batch] = ofType('realtime:events-batch');
    const events = batch.payload.events as Array<{ outcome: string; error?: string }>;
    expect(events.every((event) => event.outcome === 'failed')).toBe(true);
    expect(events[0].error).toContain('Too many SOQL queries');
    const notes = ofType('realtime:status:response').at(-1)?.payload.notes as string[];
    expect(notes.join('\n')).toContain(
      '100 not sent in smaller calls: what the org has left today allowed the session none.',
    );
  });

  it('says the session, not a run, spent the smaller calls it allows itself in a day', async () => {
    const { handler, transport, sent, ofType } = setup({
      targetRows: [],
      automationTakes: 40,
      requestsLeft: 4,
    });
    await handler.handle(start());

    burst(transport, 1, 100);
    await vi.advanceTimersByTimeAsync(150);

    expect(callSizes(sent)).toEqual([100, 1, 50]);
    expect(notesOf(ofType)).toContain(
      '99 not sent in smaller calls: the session had spent the 2 smaller calls it allows itself in a day.',
    );
  });
});

describe('the stream of a source org, over its connection', () => {
  /** The extension the transport gives its client, which reads each answer of the org. */
  let read: { incoming: (message: unknown, callback: (message: unknown) => void) => void };
  const conn = {
    streaming: {
      createClient: (extensions: (typeof read)[]) => {
        [read] = extensions;
        return { subscribe: async () => undefined, on: () => undefined };
      },
    },
  };

  const closedWith = async (error: string): Promise<void> => {
    vi.mocked(sessionRefusedOn).mockClear();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    await liveOrgAccess({} as HandlerDeps).openTransport('org-source');
    const advice = { reconnect: 'none' };
    read.incoming({ channel: '/meta/connect', successful: false, error, advice }, () => undefined);
  };

  it('says the session was refused when the org closes it on one that ended', async () => {
    await closedWith('401::Authentication invalid');

    expect(sessionRefusedOn).toHaveBeenCalledExactlyOnceWith(conn);
  });

  it('says nothing of the session when the org closes it for another reason', async () => {
    await closedWith('403::Organization concurrent user limit exceeded');

    expect(sessionRefusedOn).not.toHaveBeenCalled();
  });
});

describe('the target a session reads, over its connection', () => {
  it('names the objects a person works with there, and not the rows the org keeps behind a record', async () => {
    const worked = { queryable: true, createable: true, layoutable: true };
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describeGlobal: async () => ({
        sobjects: [
          { name: 'Task', label: 'Task', ...worked },
          { name: 'AccountHistory', label: 'Account History', ...worked, createable: false },
        ],
      }),
    } as never);

    const objects = await liveOrgAccess({} as HandlerDeps)
      .reader('org-target')
      .workedObjects?.();

    expect(['Task', 'AccountHistory'].map((name) => objects?.has(name))).toEqual([true, false]);
  });
});

describe('the records of other runs a session writes under', () => {
  it('are kept with the dates its writes move, for the removals of those runs', async () => {
    const conn = withDatedAccount({
      request: async () => ({}),
      describe: async () => ({
        name: 'Contact',
        createable: true,
        updateable: true,
        fields: [...LEAD_FIELDS, TO_AN_ACCOUNT],
      }),
      sobject: () => ({
        create: async (rows: unknown[]) =>
          rows.map((_, i) => ({ id: fakeId('003', i + 1), success: true, errors: [] })),
      }),
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    vi.mocked(connectionAnnouncing).mockResolvedValue(conn as never);
    clearDescribeCache();
    const writing = vi.spyOn(MovedDates.prototype, 'writing');
    const write = liveOrgAccess({ log: vi.fn() } as unknown as HandlerDeps).writer(DATED_ORG);

    const written = await write(
      {
        objectApiName: 'Contact',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 0,
      },
      [{ Title: 'Buyer', AccountId: DATED_ACCOUNT }],
    );

    expect(written).toMatchObject({ outcomes: [{ success: true }] });
    expect(datesKept()).toEqual([DATED_LINE]);
    // Its removal brings back what it deletes: what goes with that is kept too.
    expect(writing.mock.lastCall?.[2]).toEqual({ bringsBack: true });
  });
});
