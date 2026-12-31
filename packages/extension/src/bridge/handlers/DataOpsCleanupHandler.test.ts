import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CleanupScanResult } from '@sandforge/shared';
import { CLEANUP_ACTION_LIMIT } from '@sandforge/shared';

import { DataOpsCleanupHandler } from './DataOpsCleanupHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import type { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { callsOutIn } from '../../modules/sync/callsOut.js';

// What the org runs as a cleanup deletes its records: nothing,
// as an org without flows or triggers on them answers. The gate reads it
// before every write; a test of what it refuses gives a reader of its own.
vi.mock('../../modules/forge/TargetAutomationReader.js', () => ({
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
  targetAutomationQueries: () => ({}),
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * The Cleanup tab through its handler: a scan counts, an export writes a
 * file, and a delete says what it takes before it takes it.
 */

const accountDescribe = {
  name: 'Account',
  label: 'Account',
  queryable: true,
  deletable: true,
  fields: [
    { name: 'Id', label: 'Account ID', type: 'id', filterable: true },
    {
      name: 'Name',
      label: 'Account Name',
      type: 'string',
      nameField: true,
      groupable: true,
      createable: true,
      updateable: true,
      filterable: true,
      aggregatable: true,
    },
    { name: 'LastModifiedDate', label: 'Last Modified Date', type: 'datetime', filterable: true },
  ],
  childRelationships: [{ childSObject: 'Contact', field: 'AccountId', cascadeDelete: true }],
};

const stale = ['001000000000001AAA', '001000000000002AAA'];
/** The user the cleanup runs as, and someone who works in the org beside. */
const USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';

function accountOrg() {
  /** Who edits the first account once the recommendation has read it. */
  const edited: { by?: string } = {};
  const destroy = vi.fn(async (ids: string[]) => ids.map((id) => ({ success: true, id })));
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT COUNT() FROM Account') return { totalSize: 10, records: [] };
    if (soql.startsWith('SELECT COUNT() FROM Account WHERE LastModifiedDate')) {
      return { totalSize: 2, records: [] };
    }
    if (soql.startsWith('SELECT COUNT() FROM Contact')) return { totalSize: 5, records: [] };
    if (soql.includes('GROUP BY Name')) return { totalSize: 0, records: [] };
    // Read again right before their delete.
    if (soql.startsWith('SELECT Id, LastModifiedDate, LastModifiedById FROM Account WHERE Id IN')) {
      const records = stale.map((Id, at) => ({
        Id,
        ...(at === 0 && edited.by !== undefined
          ? { LastModifiedDate: new Date().toISOString(), LastModifiedById: edited.by }
          : { LastModifiedDate: '2020-01-01T08:00:00.000+0000', LastModifiedById: USER }),
      }));
      return { totalSize: 2, records };
    }
    if (soql.startsWith('SELECT Id, UserType FROM User')) {
      return { totalSize: 1, records: [{ Id: COLLEAGUE, UserType: 'Standard' }] };
    }
    if (soql.startsWith('SELECT Id FROM Account')) {
      return { totalSize: 2, records: stale.map((Id) => ({ Id })) };
    }
    if (soql.startsWith('SELECT Id, LastModifiedDate FROM Account WHERE LastModifiedDate <')) {
      return {
        totalSize: 2,
        records: stale.map((Id) => ({ Id, LastModifiedDate: '2020-01-01T08:00:00.000+0000' })),
      };
    }
    if (soql.startsWith('SELECT Id, Name, LastModifiedDate FROM Account WHERE Id IN')) {
      return { totalSize: 2, records: stale.map((Id) => ({ Id, Name: 'Old account' })) };
    }
    throw new Error(`unexpected query: ${soql}`);
  });
  return {
    conn: {
      describe: vi.fn(async () => accountDescribe),
      describeGlobal: vi.fn(async () => ({
        sobjects: [
          {
            name: 'Contact',
            label: 'Contact',
            queryable: true,
            createable: true,
            layoutable: true,
          },
        ],
      })),
      query,
      limitInfo: {},
      sobject: vi.fn(() => ({ destroy })),
      soap: {
        getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
        getUserInfo: async () => ({ userId: USER }),
      },
    },
    query,
    destroy,
    edited,
  };
}

function createDeps(orgType = 'Sandbox'): HandlerDeps {
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    orgManager: { getOrg: vi.fn(() => ({ orgType, alias: 'dev' })) },
    orgRegistry: {},
    configStore,
    nextId: () => String(++id),
    infraServices: { productionGuard: new ProductionGuard() },
  } as unknown as HandlerDeps;
}

function request(type: string, payload: Record<string, unknown>, id = `req-${type}`) {
  return inboundRequest({ id, type, timestamp: Date.now(), payload });
}

const deleteStale = (dryRun: boolean) =>
  request('dataops:cleanup:delete', {
    orgId: 'org-1',
    objectApiName: 'Account',
    recommendation: { kind: 'stale', days: 365 },
    dryRun,
  });

describe('DataOpsCleanupHandler', () => {
  let deps: HandlerDeps;
  let save: ReturnType<typeof vi.fn>;
  let handler: DataOpsCleanupHandler;
  let org: ReturnType<typeof accountOrg>;

  beforeEach(() => {
    vi.mocked(getJsforceConnection).mockReset();
    org = accountOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.conn as never);
    deps = createDeps();
    save = vi.fn(async () => ({ status: 'saved', path: '/tmp/cleanup.json' }));
    handler = new DataOpsCleanupHandler(deps, { save } as unknown as SaveDialogAdapter);
  });

  const posted = (): Array<BaseMessage & { payload?: unknown }> =>
    vi.mocked(deps.broker.postToWebview).mock.calls.map((c) => c[0] as BaseMessage);
  const answer = <T>(type: string): T =>
    posted()
      .filter((m) => m.type === type)
      .at(-1)?.payload as T;

  it('answers the scan on its own channel, correlated, with counts only', async () => {
    await handler.handle(
      request(
        'dataops:cleanup:scan',
        { orgId: 'org-1', objects: [{ objectApiName: 'Account' }], staleDays: 365 },
        'req-scan',
      ),
    );

    const [reply] = posted();
    expect(reply).toMatchObject({
      type: 'dataops:cleanup:scan:response',
      correlationId: 'req-scan',
    });
    expect((reply.payload as CleanupScanResult).objects[0]).toMatchObject({
      status: 'scanned',
      totalRecords: 10,
      stale: { days: 365, records: 2 },
    });
    expect(org.conn.sobject).not.toHaveBeenCalled();
  });

  it('says what a delete takes on a dry run — the records, and what goes with them — and deletes nothing', async () => {
    await handler.handle(deleteStale(true));

    expect(answer('dataops:cleanup:delete:response')).toEqual({
      objectApiName: 'Account',
      dryRun: true,
      plan: {
        objectApiName: 'Account',
        label: 'Account',
        records: 2,
        related: [{ objectApiName: 'Contact', label: 'Contact', records: 5 }],
        uncounted: [],
      },
      truncated: false,
      // What the confirmation reads what fires on: the accounts it deletes,
      // not the contacts the org deletes with them.
      written: [{ objectApiName: 'Account', records: 2 }],
    });
    expect(org.destroy).not.toHaveBeenCalled();
  });

  it('deletes through the guard, at most one run’s worth, and records it in the audit trail', async () => {
    await handler.handle(deleteStale(false));

    expect(org.destroy).toHaveBeenCalledWith(stale);
    expect(
      org.query.mock.calls.some(([soql]) => soql.endsWith(`LIMIT ${CLEANUP_ACTION_LIMIT}`)),
    ).toBe(true);
    expect(answer('dataops:cleanup:delete:response')).toMatchObject({
      dryRun: false,
      outcome: { status: 'success', done: 2, failed: 0 },
    });
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      action: 'cleanup_delete',
      outcome: 'success',
      guard: 'allowed',
      objects: [{ objectApiName: 'Account', deleted: 2 }],
    });
  });

  it('answers with what it had deleted when the org ends its session at the last call', async () => {
    const LONG_AGO = { LastModifiedDate: '2020-01-01T08:00:00.000+0000', LastModifiedById: USER };
    const many = Array.from({ length: 250 }, (_, at) => `001${String(at).padStart(12, '0')}AAA`);
    const answers = org.query.getMockImplementation()!;
    org.query.mockImplementation(async (soql) => {
      if (soql.startsWith('SELECT Id, LastModifiedDate')) {
        const asked = many.filter((id) => !soql.includes(' IN ') || soql.includes(id));
        return { totalSize: asked.length, records: asked.map((Id) => ({ Id, ...LONG_AGO })) };
      }
      return answers(soql);
    });
    const taken = org.destroy.getMockImplementation()!;
    org.destroy
      .mockImplementationOnce(taken)
      .mockRejectedValue(new Error('INVALID_SESSION_ID: Session expired or invalid'));

    await handler.handle(deleteStale(false));

    expect(org.destroy.mock.calls.map(([ids]) => ids.length)).toEqual([200, 50]);
    expect(answer('dataops:error')).toBeUndefined();
    expect(answer<{ outcome: unknown }>('dataops:cleanup:delete:response').outcome).toMatchObject({
      status: 'partial',
      done: 200,
      failed: 50,
      errors: [{ objectApiName: 'Account', message: expect.stringContaining('Session expired') }],
    });
  });

  it('leaves a record someone edited since the recommendation was read, and says so', async () => {
    org.edited.by = COLLEAGUE;

    await handler.handle(deleteStale(false));

    expect(org.destroy).toHaveBeenCalledTimes(1);
    expect(org.destroy).toHaveBeenCalledWith([stale[1]]);
    expect(answer('dataops:cleanup:delete:response')).toMatchObject({
      outcome: {
        status: 'partial',
        done: 1,
        failed: 1,
        errors: [{ message: expect.stringContaining('Someone changed this record in the org') }],
      },
    });
  });

  it('refuses a delete whose flow runs before it, deleting nothing, until the page’s question accepted it', async () => {
    const read = vi.fn(async (_orgId: string, objects: readonly string[]) => ({
      objectsRead: [...objects],
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Guard_Delete',
              label: 'Guard Delete',
              timing: 'beforeSave' as const,
              startsOn: 'delete' as const,
              condition: 'read' as const,
              permissions: [],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 1,
    }));
    handler.setTargetAutomation({ read });

    await handler.handle(deleteStale(false));

    expect(read).toHaveBeenCalledWith('org-1', ['Account']);
    expect(org.destroy).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: {
        code: 'AUTOMATION_NOT_ACCEPTED',
        message: expect.stringContaining(
          'runs automation as this cleanup deletes its records: Account: flow "Guard Delete" ' +
            '(before delete)',
        ),
      },
    });

    await handler.handle({
      ...deleteStale(false),
      payload: { ...deleteStale(false).payload, acceptAutomation: true },
    } as never);
    expect(org.destroy).toHaveBeenCalledWith(stale);
  });

  it('leaves the delete no answer came of noted, which a rewind of the org waits for', async () => {
    org.destroy.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    );

    await handler.handle({
      ...deleteStale(false),
      payload: { ...deleteStale(false).payload, acceptAutomation: true },
    } as never);

    expect(callsOutIn('org-1')).toMatchObject([
      { by: 'cleanup', doing: 'delete', objectApiName: 'Account', rows: 2 },
    ]);

    // The org ran that call after all: the next cleanup finds its records in
    // the recycle bin, and a rewind waits for it no more.
    const answered = org.query.getMockImplementation()!;
    org.query.mockImplementation(async (soql: string) =>
      soql.startsWith('SELECT Id, IsDeleted FROM Account WHERE Id IN')
        ? { totalSize: 2, records: stale.map((Id) => ({ Id, IsDeleted: true })) as never }
        : answered(soql),
    );
    await handler.handle(deleteStale(true));

    expect(callsOutIn('org-1')).toEqual([]);
  });

  it("deletes the accounts without asking about a flow before a contact's delete: the contacts go with them, and the platform runs none of it", async () => {
    // On a scratch org, a record the platform deleted along with its parent
    // ran neither its before delete flow nor its before delete trigger, each
    // of which refused its own delete. The cleanup counted the contacts
    // again to ask about them all the same, and refused for them.
    const read = vi.fn(async (_orgId: string, objects: readonly string[]) => ({
      objectsRead: [...objects],
      objects: objects.includes('Contact')
        ? [
            {
              objectApiName: 'Contact',
              flows: [
                {
                  apiName: 'Guard_Contact_Delete',
                  label: 'Guard Contact Delete',
                  timing: 'beforeSave' as const,
                  startsOn: 'delete' as const,
                  condition: 'read' as const,
                  permissions: [],
                },
              ],
              triggers: [],
            },
          ]
        : [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 1,
    }));
    handler.setTargetAutomation({ read });

    await handler.handle(deleteStale(true));
    org.query.mockClear();
    await handler.handle(deleteStale(false));

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('org-1', ['Account']);
    // The contacts are not counted again for it.
    expect(org.query.mock.calls.filter(([soql]) => soql.includes('FROM Contact'))).toEqual([]);
    expect(org.destroy).toHaveBeenCalledWith(stale);
    expect(answer('dataops:cleanup:delete:response')).toMatchObject({
      dryRun: false,
      outcome: { status: 'success', done: 2 },
    });
  });

  it('refuses a delete the page asked for in the words of its confirmation, which has no flags', async () => {
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [
          {
            objectApiName: 'Account',
            flows: [
              {
                apiName: 'Guard_Delete',
                label: 'Guard Delete',
                timing: 'beforeSave' as const,
                startsOn: 'delete' as const,
                condition: 'read' as const,
                permissions: [],
              },
            ],
            triggers: [],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 1,
      }),
    });

    // As the Cleanup tab sends it, its confirmation not answered.
    await handler.handle({
      ...deleteStale(false),
      payload: { ...deleteStale(false).payload, fromPage: true },
    } as never);

    expect(org.destroy).not.toHaveBeenCalled();
    const refused = posted().at(-1) as { payload: { code: string; message: string } };
    expect(refused.payload.code).toBe('AUTOMATION_NOT_ACCEPTED');
    expect(refused.payload.message).toContain(
      'Nothing was deleted. Confirm the cleanup from its confirmation, which lists what fires, ' +
        'to delete all the same, or turn that automation off in dev first.',
    );
    expect(refused.payload.message).not.toMatch(/--[a-z]/);
  });

  it('answers a delete that muted with what it took back, once it took it back', async () => {
    const events: string[] = [];
    const permissions = memoryPermissionOrg({
      sets: [{ id: '0PSxx0000000001AAA', name: 'Flow_Bypass' }],
      beforeWrite: (write) => {
        events.push(write.kind === 'insert' ? 'assign' : 'unassign');
      },
    });
    const { query, sobject } = org.conn;
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      query: (soql: string) =>
        /FROM (Organization|UserPermissionAccess|PermissionSet|PermissionSetAssignment)\b/.test(
          soql,
        )
          ? permissions.connection.query(soql)
          : query(soql),
      identity: permissions.connection.identity,
      sobject: (name: string) =>
        name === 'PermissionSetAssignment' ? permissions.connection.sobject(name) : sobject(),
    } as never);
    vi.mocked(deps.broker.postToWebview).mockImplementation((m: BaseMessage) => {
      if (m.type === 'dataops:cleanup:delete:response') {
        events.push(`answered, ${permissions.assignments().length} assigned`);
      }
      if (m.type === 'operation:completed') {
        events.push(`operation:completed, ${permissions.assignments().length} assigned`);
      }
    });
    const dir = mkdtempSync(join(tmpdir(), 'cleanup-mute-'));
    handler.setMuteLeases({ dir, renewEveryMs: 0 });
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [
          {
            objectApiName: 'Account',
            flows: [
              {
                apiName: 'Guard_Delete',
                label: 'Guard Delete',
                timing: 'beforeSave' as const,
                startsOn: 'delete' as const,
                condition: 'read' as const,
                permissions: [{ name: 'Skip_Flows', bypass: true }],
              },
            ],
            triggers: [],
          },
        ],
        bypassGrants: [
          {
            permission: 'Skip_Flows',
            permissionSets: [{ name: 'Flow_Bypass', label: 'Flow Bypass', grants: 1 }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 1,
      }),
    });

    try {
      await handler.handle({
        ...deleteStale(false),
        payload: { ...deleteStale(false).payload, muteAutomation: true },
      } as never);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(org.destroy).toHaveBeenCalledWith(stale);
    // Ended in Live Operations once its set is taken back, as a masking is.
    expect(events).toEqual([
      'assign',
      'unassign',
      'operation:completed, 0 assigned',
      'answered, 0 assigned',
    ]);
    expect(answer('dataops:cleanup:delete:response')).toMatchObject({
      outcome: { status: 'success', done: 2 },
      mutedAutomation: { assigned: ['Flow_Bypass'], released: true, takenBack: ['Flow_Bypass'] },
    });
  });

  it('deletes nothing on production', async () => {
    deps = createDeps('Production');
    handler = new DataOpsCleanupHandler(deps, { save } as unknown as SaveDialogAdapter);

    await handler.handle(deleteStale(false));

    expect(org.destroy).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: { message: expect.stringMatching(/^Operation blocked by Production Guard: /) },
    });
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      action: 'cleanup_delete',
      outcome: 'stopped',
      guard: 'refused',
    });
  });

  it('refuses a delete the connected user may not make, before the guard is asked', async () => {
    org.conn.describe.mockResolvedValue({ ...accountDescribe, deletable: false });

    await handler.handle(deleteStale(false));

    expect(org.destroy).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: {
        message:
          'The connected user may not delete Account records: Export keeps a copy of them, and ' +
          'an admin grants Delete on Account in a permission set. Nothing was deleted.',
      },
    });
    expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([]);
  });

  it('writes the records a recommendation names to the file the user picks', async () => {
    await handler.handle(
      request('dataops:cleanup:export', {
        orgId: 'org-1',
        objectApiName: 'Account',
        recommendation: { kind: 'stale', days: 365 },
      }),
    );

    const [name, content] = save.mock.calls[0];
    expect(name).toBe('sandforge-cleanup-Account-stale-365d.json');
    expect(JSON.parse(content)).toMatchObject({ objectApiName: 'Account', recommended: 2 });
    expect(JSON.parse(content).records).toHaveLength(2);
    expect(answer('dataops:cleanup:export:response')).toMatchObject({
      records: 2,
      truncated: false,
      saved: { status: 'saved' },
    });
  });

  it('exports past the records the exports before took, and says how far they have come', async () => {
    // Run again, an export took the same oldest records again.
    await handler.handle(
      request('dataops:cleanup:export', {
        orgId: 'org-1',
        objectApiName: 'Account',
        recommendation: { kind: 'stale', days: 365 },
        after: {
          skip: 1000,
          id: '001000000000000AAA',
          modified: '2019-06-01T08:00:00.000+0000',
        },
      }),
    );

    expect(org.query).toHaveBeenCalledWith(
      expect.stringContaining(
        "(LastModifiedDate > 2019-06-01T08:00:00Z OR (LastModifiedDate = 2019-06-01T08:00:00Z AND Id > '001000000000000AAA'))",
      ),
    );
    expect(answer('dataops:cleanup:export:response')).toMatchObject({
      records: 2,
      exported: 1002,
      recommended: 2,
    });
  });

  it('refuses a cursor that is not one an export answered with, before it reaches the org', async () => {
    await handler.handle(
      request('dataops:cleanup:export', {
        orgId: 'org-1',
        objectApiName: 'Account',
        recommendation: { kind: 'stale', days: 365 },
        after: { skip: 1000, id: "001' OR Id != '" },
      }),
    );

    expect(getJsforceConnection).not.toHaveBeenCalled();
    expect(posted()[0]).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
  });

  it('refuses a recommendation that is not a field name before it reaches the org', async () => {
    await handler.handle(
      request('dataops:cleanup:delete', {
        orgId: 'org-1',
        objectApiName: 'Account',
        recommendation: { kind: 'orphans', fieldApiName: 'ParentId = null OR Id != null' },
        dryRun: false,
      }),
    );

    expect(getJsforceConnection).not.toHaveBeenCalled();
    expect(posted()[0]).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
  });
});
