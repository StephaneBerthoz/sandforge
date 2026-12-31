import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  RemovalPlanObject,
  BaseMessage,
  PiiInventoryResult,
  SubjectRequestLogEntry,
  SubjectSearchResult,
} from '@sandforge/shared';

import { DataOpsComplianceHandler } from './DataOpsComplianceHandler.js';
import {
  dataChangesFileOf,
  dataChangesOfOrg,
  type DataChangeMark,
} from '../../modules/checkpoint/dataChangeMarks.js';
import { defaultCheckpointStoreRoot } from '../../modules/checkpoint/OrgCheckpointStore.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { archivingOrg } from '../../test/archivingOrg.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { memoryPermissionOrg } from '../../test/memoryPermissionOrg.js';
import { tiedTargetOrg } from '../../test/tiedTargetOrg.js';
import { ValidationRulesOrg } from '../../test/validationRulesOrg.js';
import type { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { callsOutIn } from '../../modules/sync/callsOut.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

// What the org runs as an erasure writes over or deletes the records it
// found: nothing, as an org without flows or triggers on them answers,
// unless a test says what fires. The erasure reads it before its first write.
const automation = vi.hoisted(() => ({
  fires: undefined as
    | undefined
    | { label: string; startsOn: 'update' | 'delete'; timing: 'beforeSave' | 'afterSave' },
}));
vi.mock('../../modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      const fires = automation.fires;
      return Promise.resolve({
        objectsRead: [...objects],
        objects: fires
          ? objects.map((objectApiName) => ({
              objectApiName,
              flows: [
                {
                  apiName: fires.label.replaceAll(' ', '_'),
                  label: fires.label,
                  timing: fires.timing,
                  startsOn: fires.startsOn,
                  condition: 'read',
                  permissions: [],
                },
              ],
              triggers: [],
            }))
          : [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: fires ? 1 : 0,
      });
    }
  },
  targetAutomationQueries: () => ({}),
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/**
 * The Compliance tab through its handler: the inventory, a subject request
 * searched, exported and erased — and what the extension keeps of it.
 */

const JANE = 'jane.doe@example.com';

const contactDescribe = {
  name: 'Contact',
  label: 'Contact',
  queryable: true,
  updateable: true,
  deletable: true,
  fields: [
    { name: 'Id', label: 'Contact ID', type: 'id', filterable: true, updateable: false },
    {
      name: 'Name',
      label: 'Full Name',
      type: 'string',
      nameField: true,
      filterable: true,
      updateable: false,
    },
    {
      name: 'FirstName',
      label: 'First Name',
      type: 'string',
      filterable: true,
      updateable: true,
      nillable: true,
    },
    {
      name: 'LastName',
      label: 'Last Name',
      type: 'string',
      filterable: true,
      updateable: true,
      nillable: false,
    },
    {
      name: 'Email',
      label: 'Email',
      type: 'email',
      filterable: true,
      updateable: true,
      nillable: true,
    },
  ],
  childRelationships: [],
};

const janeRecord = {
  Id: '003000000000001AAA',
  Name: 'Jane Doe',
  FirstName: 'Jane',
  LastName: 'Doe',
  Email: JANE,
};

/** A contact org holding Jane, once. */
function janeOrg() {
  const update = vi.fn(async (records: Array<Record<string, unknown>>) =>
    records.map((r) => ({ success: true, id: r.Id })),
  );
  const destroy = vi.fn(async (ids: string[]) => ids.map((id) => ({ success: true, id })));
  const query = vi.fn(
    async (soql: string): Promise<{ totalSize: number; records: unknown[]; done?: boolean }> => {
      if (soql.startsWith('SELECT COUNT()')) return { totalSize: 1, records: [] };
      return { totalSize: 1, records: [janeRecord] };
    },
  );
  return {
    conn: {
      describe: vi.fn(async () => contactDescribe),
      describeGlobal: vi.fn(async () => ({ sobjects: [] })),
      query,
      limitInfo: {},
      soap: { getUserInfo: async () => ({ userId: '005000000000001AAA' }) },
      sobject: vi.fn(() => ({ update, destroy })),
      // It classifies none of these fields.
      tooling: { query: async (soql: string) => noFieldClassified(soql), queryMore: vi.fn() },
    },
    query,
    update,
    destroy,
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
    infraServices: { productionGuard: new ProductionGuard(), piiDetector: new PIIDetector() },
  } as unknown as HandlerDeps;
}

function request(type: string, payload: Record<string, unknown>, id = `req-${type}`) {
  return inboundRequest({ id, type, timestamp: Date.now(), payload });
}

describe('DataOpsComplianceHandler', () => {
  let deps: HandlerDeps;
  let save: ReturnType<typeof vi.fn>;
  let handler: DataOpsComplianceHandler;
  let org: ReturnType<typeof janeOrg>;

  beforeEach(() => {
    automation.fires = undefined;
    vi.mocked(getJsforceConnection).mockReset();
    org = janeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(org.conn as never);
    deps = createDeps();
    save = vi.fn(async () => ({ status: 'saved', path: '/tmp/request.json' }));
    handler = new DataOpsComplianceHandler(deps, { save } as unknown as SaveDialogAdapter);
  });

  const posted = (): Array<BaseMessage & { payload?: unknown }> =>
    vi.mocked(deps.broker.postToWebview).mock.calls.map((c) => c[0] as BaseMessage);
  /** The last answer of a type: each test may have sent several requests. */
  const answer = <T>(type: string): T =>
    posted()
      .filter((m) => m.type === type)
      .at(-1)?.payload as T;
  const logged = (): string =>
    vi
      .mocked(deps.log)
      .mock.calls.map((c) => c[0])
      .join('\n');

  /** Search for Jane, and return the request it opened. */
  async function searchJane(): Promise<SubjectSearchResult> {
    await handler.handle(
      request('dataops:dsr:search', { orgId: 'org-1', objects: ['Contact'], email: JANE }),
    );
    return answer<SubjectSearchResult>('dataops:dsr:search:response');
  }

  it('answers the inventory on its own channel, correlated to the request', async () => {
    await handler.handle(
      request('dataops:pii-inventory', { orgId: 'org-1', objects: ['Contact'] }, 'req-inv'),
    );

    const [reply] = posted();
    expect(reply.type).toBe('dataops:pii-inventory:response');
    expect(reply.correlationId).toBe('req-inv');
    const result = reply.payload as PiiInventoryResult;
    expect(result.objects[0]).toMatchObject({ status: 'scanned', sampled: 1 });
    expect(JSON.stringify(result)).not.toContain(JANE);
  });

  it("reads how the org classifies the fields through the connection's Tooling API, and says what it sent", async () => {
    const tooling = {
      query: vi.fn(async () => ({
        done: true,
        records: [{ QualifiedApiName: 'Email', ComplianceGroup: 'GDPR' }],
      })),
      queryMore: vi.fn(),
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({ ...org.conn, tooling } as never);

    await handler.handle(
      request('dataops:pii-inventory', { orgId: 'org-1', objects: ['Contact'] }, 'req-inv'),
    );

    expect(tooling.query).toHaveBeenCalledTimes(1);
    const result = answer<PiiInventoryResult>('dataops:pii-inventory:response');
    expect(result.classificationRequests).toBe(1);
    expect(result.objects[0]).toMatchObject({
      fields: expect.arrayContaining([
        expect.objectContaining({
          fieldApiName: 'Email',
          orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
        }),
      ]),
    });
    expect(logged()).toContain('classification requests=1');
  });

  it('answers the inventory from the detector when the org refuses the classification', async () => {
    const tooling = {
      query: vi.fn(async () => {
        throw new Error('INSUFFICIENT_ACCESS: View Setup and Configuration is required');
      }),
      queryMore: vi.fn(),
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({ ...org.conn, tooling } as never);

    await handler.handle(
      request('dataops:pii-inventory', { orgId: 'org-1', objects: ['Contact'] }, 'req-inv'),
    );

    const result = answer<PiiInventoryResult>('dataops:pii-inventory:response');
    expect(result.objects[0]).toMatchObject({
      status: 'scanned',
      classificationError: expect.stringContaining('View Setup'),
    });
  });

  it('refuses an inventory of more objects than it reads, before it reaches the org', async () => {
    await handler.handle(
      request('dataops:pii-inventory', {
        orgId: 'org-1',
        objects: Array.from({ length: 11 }, (_, i) => `Object${i}__c`),
      }),
    );

    expect(getJsforceConnection).not.toHaveBeenCalled();
    expect(posted()[0]).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
  });

  it('refuses a search with nothing to search for', async () => {
    await handler.handle(request('dataops:dsr:search', { orgId: 'org-1', objects: ['Contact'] }));

    expect(getJsforceConnection).not.toHaveBeenCalled();
    expect(posted()[0]).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'INVALID_PAYLOAD' },
    });
  });

  it('finds the records, opens a request in the log, and keeps nothing it searched for', async () => {
    const result = await searchJane();

    expect(result.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.objects[0]).toMatchObject({
      status: 'searched',
      records: [{ id: '003000000000001AAA', name: 'Jane Doe', matchedBy: ['Email'] }],
    });
    const [entry] = new SubjectRequestLogView(deps).list();
    expect(entry).toMatchObject({
      requestId: result.requestId,
      events: [
        {
          kind: 'searched',
          searchedBy: ['email'],
          objects: [{ objectApiName: 'Contact', found: 1, truncated: false }],
        },
      ],
    });
    const kept = JSON.stringify(deps.configStore.get('dataops:subject-requests'));
    expect(kept).not.toContain(JANE);
    expect(kept).not.toContain('003000000000001AAA');
    expect(kept).not.toContain('Jane');
    expect(logged()).not.toContain(JANE);
  });

  it('adds a second search to the request it names', async () => {
    const first = await searchJane();
    vi.mocked(deps.broker.postToWebview).mockClear();

    await handler.handle(
      request('dataops:dsr:search', {
        orgId: 'org-1',
        objects: ['Contact'],
        name: 'Jane Doe',
        requestId: first.requestId,
      }),
    );

    expect(answer<SubjectSearchResult>('dataops:dsr:search:response').requestId).toBe(
      first.requestId,
    );
    expect(new SubjectRequestLogView(deps).list()[0].events).toHaveLength(2);
  });

  it('writes the export where the user picks, logs it once written, and sends no record back', async () => {
    const { requestId } = await searchJane();

    await handler.handle(request('dataops:dsr:export', { orgId: 'org-1', requestId }));

    const [name, content, extensions] = save.mock.calls[0];
    expect(name).toBe(`sandforge-subject-request-${requestId.slice(0, 8)}.json`);
    expect(JSON.parse(content).objects.Contact[0]).toMatchObject({ Email: JANE });
    expect(extensions).toEqual(['json']);
    const reply = answer<Record<string, unknown>>('dataops:dsr:export:response');
    expect(reply).toMatchObject({ requestId, records: 1, saved: { status: 'saved' } });
    expect(JSON.stringify(reply)).not.toContain(JANE);
    expect(new SubjectRequestLogView(deps).list()[0].events.map((e) => e.kind)).toEqual([
      'searched',
      'exported',
    ]);
  });

  it('exports a task the org archived with the rest of what the search found', async () => {
    const archived = {
      Id: '00T000000000001AAA',
      Subject: 'Call',
      Reach_Email__c: JANE,
      IsArchived: true,
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      describe: vi.fn(async () => ({
        ...contactDescribe,
        name: 'Task',
        label: 'Task',
        fields: [
          { name: 'Id', label: 'Activity ID', type: 'id', filterable: true },
          { name: 'Subject', label: 'Subject', type: 'combobox', filterable: true },
          { name: 'Reach_Email__c', label: 'Reach Email', type: 'email', filterable: true },
        ],
      })),
      query: archivingOrg({ Task: [archived] }),
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    await handler.handle(
      request('dataops:dsr:search', { orgId: 'org-1', objects: ['Task'], email: JANE }),
    );
    const { requestId } = answer<SubjectSearchResult>('dataops:dsr:search:response');

    await handler.handle(request('dataops:dsr:export', { orgId: 'org-1', requestId }));

    expect(JSON.parse(save.mock.calls[0][1]).objects.Task).toEqual([archived]);
  });

  it('logs no export the user cancelled', async () => {
    save.mockResolvedValueOnce({ status: 'cancelled' });
    const { requestId } = await searchJane();

    await handler.handle(request('dataops:dsr:export', { orgId: 'org-1', requestId }));

    expect(new SubjectRequestLogView(deps).list()[0].events.map((e) => e.kind)).toEqual([
      'searched',
    ]);
  });

  it('exports nothing for a request no search in this window found', async () => {
    await handler.handle(
      request('dataops:dsr:export', {
        orgId: 'org-1',
        requestId: '5b0a9b8c-0000-4000-8000-000000000000',
      }),
    );

    expect(save).not.toHaveBeenCalled();
    expect(posted()[0]).toMatchObject({ type: 'dataops:error' });
  });

  it('plans an erasure on a dry run, and writes nothing', async () => {
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: true,
      }),
    );

    const reply = answer<{ plan: Array<{ fields: Array<{ fieldApiName: string }> }> }>(
      'dataops:dsr:erase:response',
    );
    expect(reply.plan[0].fields.map((f) => f.fieldApiName)).toEqual(
      expect.arrayContaining(['Email', 'FirstName', 'LastName']),
    );
    expect(org.update).not.toHaveBeenCalled();
    expect(new AuditTrailStore(deps.configStore).list().entries).toEqual([]);
  });

  it("plans to overwrite the fields the org classifies, read through the connection's Tooling API", async () => {
    const { requestId } = await searchJane();
    const tooling = {
      query: vi.fn(async () => ({
        done: true,
        records: [{ QualifiedApiName: 'Email', ComplianceGroup: 'GDPR' }],
      })),
      queryMore: vi.fn(),
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({ ...org.conn, tooling } as never);

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: true,
      }),
    );

    const reply = answer<{ plan: Array<{ fields: Array<Record<string, unknown>> }> }>(
      'dataops:dsr:erase:response',
    );
    // Read through the connection's Tooling API: the classification, and the
    // field history's own read of which fields it tracks.
    expect(tooling.query).toHaveBeenCalledWith(expect.stringContaining('FROM FieldDefinition'));
    expect(reply.plan[0].fields).toContainEqual(
      expect.objectContaining({
        fieldApiName: 'Email',
        orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
      }),
    );
  });

  it('records with the request how many fields the org classifies were left hidden from the user it ran as', async () => {
    const { requestId } = await searchJane();
    const tooling = {
      query: vi.fn(async () => ({
        done: true,
        records: [{ QualifiedApiName: 'Secret__c', ComplianceGroup: 'GDPR' }],
      })),
      queryMore: vi.fn(),
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({ ...org.conn, tooling } as never);

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    const reply = answer<{ plan: Array<{ hiddenClassified?: unknown[] }> }>(
      'dataops:dsr:erase:response',
    );
    expect(reply.plan[0].hiddenClassified).toHaveLength(1);
    const erased = new SubjectRequestLogView(deps).list()[0].events[1];
    expect(erased).toMatchObject({ kind: 'erased', classifiedHidden: 1 });
  });

  describe('in an org that does not say how it classifies the fields of a contact', () => {
    const REFUSED = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';
    let confirm: ReturnType<typeof vi.fn<(asked: unknown) => Promise<boolean>>>;

    /** Erase Jane, the org refusing its classification and the window answering `yes`. */
    async function eraseUnread(yes: boolean, mode: 'anonymize' | 'delete'): Promise<void> {
      const { requestId } = await searchJane();
      confirm = vi.fn(async () => yes);
      Object.assign(deps.infraServices!, { confirmUnreadClassification: confirm });
      const tooling = {
        query: vi.fn(async () => {
          throw new Error(REFUSED);
        }),
      };
      vi.mocked(getJsforceConnection).mockResolvedValue({ ...org.conn, tooling } as never);
      await handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode,
          records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
          dryRun: false,
        }),
      );
    }

    it('asks before an erasure in place, and writes nothing once told no', async () => {
      await eraseUnread(false, 'anonymize');

      expect(confirm).toHaveBeenCalledWith({
        act: 'erasure',
        org: 'dev',
        unread: [{ objectApiName: 'Contact', message: REFUSED }],
      });
      expect(answer('dataops:error')).toMatchObject({ code: 'GUARD_DECLINED' });
      expect(org.update).not.toHaveBeenCalled();
      // Kept as every erasure that stops is: in the trail, and with the request.
      expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
        action: 'subject_erase',
        outcome: 'stopped',
        details: { code: 'GUARD_DECLINED' },
      });
      const erased = new SubjectRequestLogView(deps).list()[0].events[1];
      expect(erased).toMatchObject({ kind: 'erased', outcome: 'stopped', objects: [] });
    });

    it('erases what SandForge recognizes once told yes', async () => {
      await eraseUnread(true, 'anonymize');
      expect(answer('dataops:dsr:erase:response')).toMatchObject({
        outcome: { status: 'success', done: 1 },
        plan: [{ classificationError: REFUSED }],
      });
      expect(org.update).toHaveBeenCalled();
    });

    it('asks nothing before a delete, which leaves no field', async () => {
      await eraseUnread(false, 'delete');
      expect(confirm).not.toHaveBeenCalled();
      expect(org.destroy).toHaveBeenCalled();
    });
  });

  it('erases in place through the guard, and records it in the audit trail and the request', async () => {
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    const [written] = org.update.mock.calls[0];
    expect(written[0].Id).toBe('003000000000001AAA');
    expect(written[0].Email).not.toBe(JANE);
    expect(answer<{ outcome: unknown }>('dataops:dsr:erase:response').outcome).toMatchObject({
      status: 'success',
      done: 1,
    });
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      action: 'subject_erase',
      outcome: 'success',
      guard: 'allowed',
      objects: [{ objectApiName: 'Contact', updated: 1 }],
    });
    const erased = new SubjectRequestLogView(deps).list()[0].events[1];
    expect(erased).toMatchObject({ kind: 'erased', mode: 'anonymize', outcome: 'success' });
  });

  it('gives a number the person has on two records one made-up number, in the layout of each, and another to each other', async () => {
    const phone = (name: string) => ({
      name,
      label: name,
      type: 'phone',
      length: 40,
      filterable: true,
      updateable: true,
      nillable: true,
    });
    org.conn.describe.mockResolvedValue({
      ...contactDescribe,
      fields: [...contactDescribe.fields, phone('Phone'), phone('MobilePhone')],
    });
    const records = [
      { ...janeRecord, Phone: '01 98 76 54 32', MobilePhone: '06 12 34 56 78' },
      { ...janeRecord, Id: '003000000000002AAA', Phone: '+33 1 98 76 54 32', MobilePhone: null },
    ];
    org.query.mockImplementation(async (soql) =>
      soql.startsWith('SELECT COUNT()')
        ? { totalSize: records.length, records: [] }
        : { totalSize: records.length, records, done: true },
    );
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: records.map(({ Id }) => Id) }],
        dryRun: false,
      }),
    );

    const [[[first, second]]] = org.update.mock.calls;
    expect(first.Phone).toMatch(/^06 39 98 \d\d \d\d$/);
    expect(second.Phone).toBe(`+33 ${String(first.Phone).slice(1)}`);
    expect(first.MobilePhone).toMatch(/^06 39 98 \d\d \d\d$/);
    expect(first.MobilePhone).not.toBe(first.Phone);
  });

  it('erases the rest of a person whose name a rule holds, its error at the top of the page, and says which field stays', async () => {
    const words = 'Ask the registry first';
    const rules = new ValidationRulesOrg([
      { object: 'Contact', name: 'Registry', message: words, formula: 'ISCHANGED(LastName)' },
    ]);
    const tooling = {
      query: async (soql: string) =>
        soql.includes('FROM FieldDefinition')
          ? noFieldClassified(soql)
          : { done: true, records: await rules.tooling(soql) },
      queryMore: vi.fn(),
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({ ...org.conn, tooling } as never);
    org.update.mockImplementation(async (records: Array<Record<string, unknown>>) =>
      records.map((r) =>
        'LastName' in r
          ? { success: false, id: r.Id, errors: [ValidationRulesOrg.refusal(words)] }
          : { success: true, id: r.Id },
      ),
    );
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: [janeRecord.Id] }],
        dryRun: false,
      }),
    );

    const [last] = org.update.mock.calls.at(-1)![0];
    expect(last).toEqual({
      Id: janeRecord.Id,
      FirstName: expect.not.stringMatching(/^Jane$/),
      Email: expect.not.stringMatching(JANE),
    });
    const { outcome } = answer<{ outcome: unknown }>('dataops:dsr:erase:response');
    expect(outcome).toMatchObject({ done: 0, failed: 1 });
    expect(JSON.stringify(outcome)).toContain(`${janeRecord.Id} still holds its LastName`);
  });

  it('keeps, once it wrote, the objects it erased from beside the org’s checkpoints, with no value nor Id, and nothing of one the guard stopped', async () => {
    rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Sandbox',
      alias: 'dev',
      orgId: '00D000000000001AAA',
    } as never);
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'delete',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    const file = dataChangesFileOf(defaultCheckpointStoreRoot(), '00D000000000001AAA');
    const kept = readFileSync(file, 'utf8');
    const lines = kept
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as object);
    // One before its first write, for an erasure killed on its way, and one as it ends.
    expect(lines).toMatchObject([
      { kind: 'erasing', objects: ['Contact'] },
      { kind: 'erased', objects: ['Contact'] },
    ]);
    await expect(dataChangesOfOrg('00D000000000001AAA')).resolves.toHaveLength(1);
    expect(kept).not.toContain('003000000000001');
    expect(kept).not.toContain(JANE);

    rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    deps = createDeps('Production');
    handler = new DataOpsComplianceHandler(deps, { save } as unknown as SaveDialogAdapter);
    const again = await searchJane();
    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId: again.requestId,
        mode: 'delete',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );
    expect(existsSync(file)).toBe(false);
  });

  it('is known before the first record is erased, one killed there leaving its objects, and no more once the org refused them all', async () => {
    rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Sandbox',
      alias: 'dev',
      orgId: '00D000000000001AAA',
    } as never);
    const { requestId } = await searchJane();
    let atFirstWrite: DataChangeMark[] | undefined;
    org.update.mockImplementation(async (records: Array<Record<string, unknown>>) => {
      atFirstWrite ??= await dataChangesOfOrg('00D000000000001AAA');
      return records.map((r) => ({
        success: false,
        id: r.Id,
        errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Locked.' }],
      }));
    });

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    expect(atFirstWrite).toMatchObject([{ kind: 'erased', objects: ['Contact'] }]);
    expect(answer<{ outcome: unknown }>('dataops:dsr:erase:response').outcome).toMatchObject({
      done: 0,
      failed: 1,
    });
    await expect(dataChangesOfOrg('00D000000000001AAA')).resolves.toEqual([]);
  });

  it('leaves no object erased from once cancelled before its first call, nothing of the person having gone', async () => {
    rmSync(defaultCheckpointStoreRoot(), { recursive: true, force: true });
    vi.mocked(deps.orgManager.getOrg).mockReturnValue({
      orgType: 'Sandbox',
      alias: 'dev',
      orgId: '00D000000000001AAA',
    } as never);
    const { requestId } = await searchJane();
    (deps.infraServices as { backgroundRegistry?: unknown }).backgroundRegistry = {
      register: (...[, , , , stop]: [string, string, string, unknown, AbortController]) =>
        stop.abort(),
      abort: vi.fn(),
    };

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    expect(org.update).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'RUN_CANCELLED' },
    });
    const file = dataChangesFileOf(defaultCheckpointStoreRoot(), '00D000000000001AAA');
    expect(readFileSync(file, 'utf8')).toMatch(/"erasing"[^\n]*\n.*"unmasked"/);
    await expect(dataChangesOfOrg('00D000000000001AAA')).resolves.toEqual([]);
  });

  const LOST = {
    success: false,
    errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED', message: 'm', fields: [] }],
  };
  const TAKEN = { success: true };
  it.each([
    ['overwrote', TAKEN, { status: 'success', done: 1 }, false],
    ['may have overwritten before someone changed them', LOST, { failed: 1 }, false],
    ['overwrote before it was cancelled, after its error', TAKEN, {}, true],
  ])(
    'says what the duplicate rules wrote for the records it %s, as a masking says it, and removes none of it',
    async (_, answered, outcome, cancelled) => {
      // The org's standard rule on Contact reports the record the erasure
      // writes over with the one it now looks like: a set and two items,
      // written by the org a few seconds after the save.
      handler.setTargetAutomation({
        read: async (_orgId, objects) => ({
          objectsRead: [...objects],
          objects: objects.map((objectApiName) => ({
            objectApiName,
            flows: [],
            triggers: [],
            duplicateRules: [
              {
                name: 'Standard Contact Duplicate Rule',
                developerName: 'Standard_Rule_for_Contacts',
              },
            ],
          })),
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 1,
        }),
      });
      handler.setDuplicatesSettle(0);
      const clock = '2026-11-04T12:31:20.000Z';
      const reported = new Date(Date.parse(clock) + 3_000).toISOString();
      const tables = {
        sets: [] as Array<Record<string, unknown>>,
        items: [] as Array<Record<string, unknown>>,
      };
      let stop: AbortController | undefined;
      (deps.infraServices as { backgroundRegistry?: unknown }).backgroundRegistry = {
        register: (...entry: unknown[]) => {
          stop = entry[4] as AbortController;
        },
        abort: vi.fn(),
      };
      org.update.mockImplementation(async (records: Array<Record<string, unknown>>) => {
        if (cancelled) stop?.abort();
        tables.sets.push({ Id: '0GLxx0000000001AAA', CreatedDate: reported });
        for (const [at, id] of [String(records[0]?.Id), '003000000000009AAA'].entries()) {
          tables.items.push({
            Id: `0GMxx000000000${at + 1}AAA`,
            CreatedDate: reported,
            DuplicateRecordSetId: '0GLxx0000000001AAA',
            RecordId: id,
          });
        }
        return records.map((r) => ({ ...answered, id: r.Id }));
      });
      const janeQuery = org.query.getMockImplementation();
      org.query.mockImplementation(async (soql: string) => {
        const object = /FROM (DuplicateRecord(?:Item|Set))\b/.exec(soql)?.[1];
        if (object === undefined) return janeQuery?.(soql) ?? { totalSize: 0, records: [] };
        const rows = object === 'DuplicateRecordSet' ? tables.sets : tables.items;
        return { totalSize: rows.length, records: rows, done: true };
      });
      Object.assign(org.conn, { soap: { getServerTimestamp: async () => ({ timestamp: clock }) } });
      const { requestId } = await searchJane();

      await handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode: 'anonymize',
          records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
          dryRun: false,
        }),
      );

      const wrote =
        'The duplicate rules of dev on Contact ("Standard Contact Duplicate Rule") wrote 1 ' +
        'duplicate record set(s) and 2 item(s) during the erasure, for records it overwrote: ' +
        'kept, as they name records that stay.';
      const words = { code: 'DUPLICATE_SETS_WRITTEN', params: { count: 1, formatted: 1 } };
      if (cancelled) {
        const said =
          'Cancelled: 1 record(s) overwritten before the cancel; the rest were left as they are.';
        expect(posted().at(-1)).toMatchObject({
          type: 'dataops:error',
          payload: {
            code: 'RUN_CANCELLED',
            message: expect.stringContaining(`${said} ${wrote}`),
            restoreBroken: { said, notices: [words] },
          },
        });
        // Each record it had come to was erased: the log read "done".
        expect(new SubjectRequestLogView(deps).list()[0].events[1]).toMatchObject({
          outcome: 'partial',
          cancelled: true,
          objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
        });
        return;
      }
      const reply = answer<{ outcome: unknown; duplicates?: unknown }>(
        'dataops:dsr:erase:response',
      );
      expect(reply.outcome).toMatchObject(outcome);
      expect(reply.duplicates).toMatchObject({
        rules: [{ objectApiName: 'Contact', rules: ['Standard Contact Duplicate Rule'] }],
        sets: 1,
        items: 2,
      });
      expect(tables.sets).toHaveLength(1);
      expect(posted().find((m) => m.type === 'notification')?.payload).toMatchObject({
        level: 'warning',
        message: expect.stringContaining(wrote),
        ...words,
      });
    },
  );

  it('says an erasure writes to the org while it writes, and no longer once it ended; a dry run writes to none: a checkpoint of the org is refused meanwhile', async () => {
    const { requestId } = await searchJane();
    const during: boolean[] = [];
    org.update.mockImplementation(async (records: Array<Record<string, unknown>>) => {
      during.push(handler.isWritingTo('org-1'), handler.isWritingTo('org-2'));
      return records.map((r) => ({ success: true, id: r.Id }));
    });
    let planning: boolean | undefined;
    org.query.mockImplementation(async (soql: string) => {
      planning ??= handler.isWritingTo('org-1');
      if (soql.startsWith('SELECT COUNT()')) return { totalSize: 1, records: [] };
      return { totalSize: 1, records: [janeRecord] };
    });
    const erase = (dryRun: boolean) =>
      handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode: 'anonymize',
          records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
          dryRun,
        }),
      );

    await erase(true);
    expect(planning).toBe(false);
    await erase(false);

    expect(during).toEqual([true, false]);
    expect(handler.isWritingTo('org-1')).toBe(false);
  });

  it('erases only what the request found', async () => {
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'delete',
        records: [{ objectApiName: 'Contact', ids: ['003000000000009AAA'] }],
        dryRun: false,
      }),
    );

    expect(org.destroy).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: { message: expect.stringContaining('not found by this request') },
    });
  });

  it('erases with the person, once a review named them, the records that keep the person there, and exports none of them', async () => {
    const CASE = '500000000000001AAA';
    const { requestId } = await searchJane();
    const worked = { queryable: true, createable: true, layoutable: true };
    org.conn.describeGlobal.mockResolvedValue({
      sobjects: [{ name: 'Case', label: 'Case', ...worked }] as never[],
    });
    org.conn.describe.mockImplementation((async (name: string) =>
      name === 'Case'
        ? { ...contactDescribe, name: 'Case', label: 'Case' }
        : {
            ...contactDescribe,
            childRelationships: [
              { childSObject: 'Case', field: 'ContactId', restrictedDelete: true },
            ],
          }) as never);
    org.query.mockImplementation(async (soql: string) =>
      soql.startsWith('SELECT Id, ContactId FROM Case')
        ? { totalSize: 1, records: [{ Id: CASE, ContactId: janeRecord.Id }] }
        : { totalSize: 1, records: [janeRecord] },
    );
    const contact = { objectApiName: 'Contact', ids: [janeRecord.Id] };
    const both = [contact, { objectApiName: 'Case', ids: [CASE] }];
    const erase = (records: unknown[], dryRun: boolean) =>
      handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode: 'delete',
          records,
          dryRun,
        }),
      );

    // Not named by a review yet: a record this request knows nothing of.
    await erase(both, true);
    expect(posted().at(-1)).toMatchObject({ type: 'dataops:error' });

    await erase([contact], true);
    expect(
      answer<{ plan: RemovalPlanObject[] }>('dataops:dsr:erase:response').plan[0],
    ).toMatchObject({ heldBack: 1, blocking: [{ objectApiName: 'Case', ids: [CASE] }] });

    await erase(both, false);
    // The case first, which kept the contact.
    expect(org.destroy.mock.calls.map(([ids]) => ids)).toEqual([[CASE], [janeRecord.Id]]);

    await handler.handle(request('dataops:dsr:export', { orgId: 'org-1', requestId }));
    expect(JSON.stringify(save.mock.calls)).not.toContain(CASE);
  });

  it('deletes nothing on production, and logs the request as stopped', async () => {
    deps = createDeps('Production');
    handler = new DataOpsComplianceHandler(deps, { save } as unknown as SaveDialogAdapter);
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'delete',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    expect(org.destroy).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: { message: expect.stringMatching(/^Operation blocked by Production Guard: /) },
    });
    expect(new SubjectRequestLogView(deps).list()[0].events[1]).toMatchObject({
      kind: 'erased',
      outcome: 'stopped',
    });
  });

  it('overwrites nothing an update flow fires on, and logs the request as stopped, until the confirmation accepts it', async () => {
    automation.fires = { label: 'Notify Owner', startsOn: 'update', timing: 'afterSave' };
    const { requestId } = await searchJane();
    const erase = (accord: Record<string, unknown>) =>
      handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode: 'anonymize',
          records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
          dryRun: false,
          ...accord,
        }),
      );

    await erase({});

    expect(org.update).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: {
        code: 'AUTOMATION_NOT_ACCEPTED',
        message: expect.stringContaining(
          'dev runs automation as this erasure writes over its records: Contact: flow ' +
            '"Notify Owner" (as it is masked, after save)',
        ),
      },
    });
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      action: 'subject_erase',
      outcome: 'stopped',
      details: expect.objectContaining({ code: 'AUTOMATION_NOT_ACCEPTED' }),
    });
    expect(new SubjectRequestLogView(deps).list()[0].events[1]).toMatchObject({
      kind: 'erased',
      mode: 'anonymize',
      outcome: 'stopped',
      code: 'AUTOMATION_NOT_ACCEPTED',
    });

    await erase({ acceptAutomation: true });
    expect(org.update).toHaveBeenCalled();
    expect(answer<{ outcome: unknown }>('dataops:dsr:erase:response').outcome).toMatchObject({
      status: 'success',
      done: 1,
    });
  });

  it('deletes nothing a flow runs before, until the confirmation accepts it', async () => {
    automation.fires = { label: 'Guard Delete', startsOn: 'delete', timing: 'beforeSave' };
    const { requestId } = await searchJane();
    const erase = (accord: Record<string, unknown>) =>
      handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode: 'delete',
          records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
          dryRun: false,
          ...accord,
        }),
      );

    await erase({});

    expect(org.destroy).not.toHaveBeenCalled();
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: {
        code: 'AUTOMATION_NOT_ACCEPTED',
        message: expect.stringContaining(
          'dev runs automation as this erasure deletes its records: Contact: flow ' +
            '"Guard Delete" (before delete)',
        ),
      },
    });

    await erase({ acceptAutomation: true });
    expect(org.destroy).toHaveBeenCalled();
  });

  /**
   * As the gate org answered: an update flow that emails, kept quiet by a
   * set's bypass, on an org that delivers every email (Setup >
   * Deliverability: All email) and has every email of the day left.
   */
  function emailingUpdateFlow(): void {
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.conn,
      request: vi.fn(async ({ url }: { url: string }) =>
        url === '/limits'
          ? {
              SingleEmail: { Max: 15, Remaining: 15 },
              DailyWorkflowEmails: { Max: 525, Remaining: 525 },
            }
          : { compiled: true, success: true },
      ),
    } as never);
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: objects.map((objectApiName) => ({
          objectApiName,
          flows: [
            {
              apiName: 'Contact_Update_Email',
              label: 'Contact Update Email',
              timing: 'afterSave' as const,
              startsOn: 'update' as const,
              condition: 'read' as const,
              permissions: [{ name: 'Gate_Bypass', bypass: true }],
              messages: [{ kind: 'email' as const, name: 'Send', limit: 'SingleEmail' as const }],
            },
          ],
          triggers: [],
        })),
        bypassGrants: [
          {
            permission: 'Gate_Bypass',
            permissionSets: [{ name: 'Gate_Bypass', label: 'Gate Bypass', grants: 1 }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 1,
      }),
    });
  }

  it('refuses an erasure in the words of its confirmation, which has boxes where the command line has flags', async () => {
    emailingUpdateFlow();
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    expect(org.update).not.toHaveBeenCalled();
    const refusal = posted().at(-1);
    expect(refusal).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'AUTOMATION_NOT_ACCEPTED' },
    });
    const said = String((refusal?.payload as { message?: unknown }).message);
    // The banner showed "Add --accept-automation", "--accept-emails" and
    // "--mute-automation": the page has none of them.
    expect(said).not.toMatch(/--[a-z]/);
    expect(said).toContain('Confirm the erasure from its confirmation, which lists what fires');
    expect(said).toContain("Tick the confirmation's box that lets the org send these emails");
    expect(said).toContain(
      "With the confirmation's box that mutes the target's automation ticked, the erasure " +
        'assigns Gate_Bypass',
    );
  });

  it('refuses an erasure for what fires and for its emails each under its own code, and says once that nothing was written', async () => {
    // On the gate org, the two refusals came under AUTOMATION_NOT_ACCEPTED
    // alone, and the banner said "Nothing was written." twice.
    emailingUpdateFlow();
    const { requestId } = await searchJane();

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'anonymize',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun: false,
      }),
    );

    expect(org.update).not.toHaveBeenCalled();
    const payload = posted().at(-1)?.payload as {
      code: string;
      message: string;
      alsoRefused?: Array<{ code: string; message: string }>;
    };
    expect(payload.code).toBe('AUTOMATION_NOT_ACCEPTED');
    expect(payload.alsoRefused).toEqual([
      {
        code: 'EMAILS_NOT_ACCEPTED',
        message: expect.stringContaining(
          'dev delivers every email its automation sends (Setup > Deliverability: All email)',
        ),
      },
    ]);
    expect(payload.message.match(/Nothing was (written|deleted)\./g)).toEqual([
      'Nothing was written.',
    ]);
    // Both are said, the automation first, and in the confirmation's words.
    expect(payload.message).toMatch(
      /^dev runs automation as this erasure writes over its records: .* Nothing was written\. Confirm the erasure from its confirmation, .* dev delivers every email its automation sends .* Tick the confirmation's box that lets the org send these emails/,
    );
    expect(payload.alsoRefused?.[0].message).not.toMatch(/--[a-z]/);
    // Said once, by the message: on the gate org, the refusal beside it said
    // "Nothing was written." again.
    expect(payload.alsoRefused?.[0].message).not.toMatch(/Nothing was (written|deleted)/);
    expect(payload.alsoRefused?.[0].message).toContain(
      'and an address an alert names. Tick the confirmation',
    );
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      outcome: 'stopped',
      details: expect.objectContaining({ code: 'AUTOMATION_NOT_ACCEPTED' }),
    });
  });

  /**
   * Jane's contact, which takes a task along when it is deleted, as a real
   * describe says, and a flow before a task's delete: the objects each read
   * of what fires was asked about are told to the list it answers.
   */
  function janeWithATask(): string[][] {
    const asked: string[][] = [];
    // Contact.childRelationships of a real org: Task.WhoId deletes along
    // (cascadeDelete), and Task is an object people work with.
    org.conn.describe.mockResolvedValue({
      ...contactDescribe,
      childRelationships: [
        { childSObject: 'Task', field: 'WhoId', relationshipName: 'Tasks', cascadeDelete: true },
      ],
    } as unknown as typeof contactDescribe);
    org.conn.describeGlobal.mockResolvedValue({
      sobjects: [
        { name: 'Contact', label: 'Contact', queryable: true, createable: true, layoutable: true },
        { name: 'Task', label: 'Task', queryable: true, createable: true, layoutable: true },
      ],
    } as unknown as { sobjects: never[] });
    // A flow before a task's delete, and nothing on the contact itself.
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => {
        asked.push([...objects]);
        return {
          objectsRead: [...objects],
          objects: objects.includes('Task')
            ? [
                {
                  objectApiName: 'Task',
                  flows: [
                    {
                      apiName: 'Task_Delete_Guard',
                      label: 'Task Delete Guard',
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
        };
      },
    });
    return asked;
  }

  /** Delete Jane, as a dry run or for real, with what the confirmation answered. */
  const eraseJane = (requestId: string, dryRun: boolean, accord: Record<string, unknown> = {}) =>
    handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'delete',
        records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
        dryRun,
        ...accord,
      }),
    );

  it("deletes a contact without asking about a flow before a task's delete: the task goes with it, and the platform runs none of it", async () => {
    // On a scratch org, a task's before delete flow and its before delete
    // trigger each refused the task's own delete; the delete of its contact
    // went through, the task went with it, and neither ran. The erasure
    // asked about them all the same, and refused for them.
    const asked = janeWithATask();
    const { requestId } = await searchJane();

    await eraseJane(requestId, false);

    expect(asked).toEqual([['Contact']]);
    expect(org.destroy).toHaveBeenCalledWith(['003000000000001AAA']);
    expect(answer<{ outcome: unknown }>('dataops:dsr:erase:response').outcome).toMatchObject({
      status: 'success',
      done: 1,
    });
  });

  it('leaves a contact someone edited while the erasure waited for its answer, and says so', async () => {
    janeWithATask();
    const { requestId } = await searchJane();
    const answers = org.query.getMockImplementation()!;
    org.query.mockImplementation(async (soql) =>
      soql.startsWith('SELECT Id, LastModifiedDate, LastModifiedById FROM Contact WHERE Id IN')
        ? {
            totalSize: 1,
            records: [
              {
                Id: janeRecord.Id,
                LastModifiedDate: new Date().toISOString(),
                LastModifiedById: '005000000000002AAA',
              },
            ],
          }
        : answers(soql),
    );

    await eraseJane(requestId, false);

    expect(org.destroy).not.toHaveBeenCalled();
    expect(answer<{ outcome: unknown }>('dataops:dsr:erase:response').outcome).toMatchObject({
      status: 'failure',
      done: 0,
      failed: 1,
      errors: [{ message: expect.stringContaining('Someone changed this record in the org') }],
    });
  });

  it.each([
    ['leaves', 'someone edited before its case went', true],
    ['deletes', 'nobody edited', false],
  ])(
    '%s a contact %s, which the delete of the case dates anew as the user of the erasure',
    async (_does, _what, edited) => {
      const [USER, COLLEAGUE] = ['005000000000001AAA', '005000000000002AAA'];
      const CASE = '500000000000001AAA';
      org.conn.describe = vi.fn(async (name = 'Contact') => ({ ...contactDescribe, name }));
      org.query.mockImplementation(async (soql) => ({
        totalSize: 1,
        records: [soql.includes(' FROM Case') ? { ...janeRecord, Id: CASE } : janeRecord],
      }));
      await handler.handle(
        request('dataops:dsr:search', {
          orgId: 'org-1',
          objects: ['Case', 'Contact'],
          email: JANE,
        }),
      );
      const { requestId } = answer<SubjectSearchResult>('dataops:dsr:search:response');
      const target = tiedTargetOrg(USER);
      const dated = (by: string, at = new Date().toISOString()) => ({
        LastModifiedDate: at,
        LastModifiedById: by,
        SystemModstamp: at,
      });
      const LONG_BEFORE = '2026-09-20T10:00:00.000Z';
      target.shape('Case', { references: { ContactId: ['Contact'] } });
      target.shape('User', { fields: ['Id', 'UserType'] });
      target.add('User', { Id: COLLEAGUE, UserType: 'Standard' });
      target.add('Contact', { Id: janeRecord.Id, ...dated(USER, LONG_BEFORE) });
      target.add('Case', { Id: CASE, ContactId: janeRecord.Id, ...dated(USER, LONG_BEFORE) });
      target.hooks.onDestroy = (object) => {
        if (object === 'Case')
          Object.assign(target.row('Contact', janeRecord.Id) ?? {}, dated(USER));
      };
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...target.conn,
        describeGlobal: async () => ({ sobjects: [] }),
        soap: {
          getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }),
          getUserInfo: async () => ({ userId: USER }),
        },
      } as never);
      // The contact is edited as the erasure reads what fires, before its first delete.
      handler.setTargetAutomation({
        read: async (_orgId, objects) => {
          if (edited) Object.assign(target.row('Contact', janeRecord.Id) ?? {}, dated(COLLEAGUE));
          return {
            objectsRead: [...objects],
            objects: [],
            unread: [],
            conditionsNotRead: 0,
            conditionsBound: 0,
            requests: 1,
          };
        },
      });

      await handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode: 'delete',
          records: [
            { objectApiName: 'Case', ids: [CASE] },
            { objectApiName: 'Contact', ids: [janeRecord.Id] },
          ],
          dryRun: false,
        }),
      );

      expect(target.ids('Case')).toEqual([]);
      expect(target.ids('Contact')).toEqual(edited ? [janeRecord.Id] : []);
      const { outcome } = answer<{ outcome: unknown }>('dataops:dsr:erase:response');
      expect(outcome).toMatchObject(
        edited
          ? {
              status: 'partial',
              done: 1,
              failed: 1,
              errors: [{ message: expect.stringContaining('Someone changed this record') }],
            }
          : { status: 'success', done: 2, failed: 0 },
      );
    },
  );

  it('leaves the call of an erasure no answer came of noted, which a rewind of the org waits for', async () => {
    janeWithATask();
    const { requestId } = await searchJane();
    org.destroy.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    );

    await eraseJane(requestId, false);

    expect(callsOutIn('org-1')).toMatchObject([
      { by: 'erasure', doing: 'delete', objectApiName: 'Contact', rows: 1 },
    ]);

    // The org ran that call after all: the next erasure finds its record in
    // the recycle bin, and a rewind waits for it no more.
    const answered = org.query.getMockImplementation()!;
    org.query.mockImplementation(async (soql: string, ...rest: never[]) =>
      soql.startsWith('SELECT Id, IsDeleted FROM Contact WHERE Id IN')
        ? { totalSize: 1, records: [{ Id: janeRecord.Id, IsDeleted: true }] as never }
        : (answered as (soql: string, ...rest: never[]) => Promise<never>)(soql, ...rest),
    );
    await eraseJane(requestId, true);

    expect(callsOutIn('org-1')).toEqual([]);
  });

  it('plans a delete with the records it takes along, and gives its confirmation the records it deletes itself to read what fires on', async () => {
    janeWithATask();
    const { requestId } = await searchJane();

    await eraseJane(requestId, true);

    const planned = answer<{ plan: Array<{ related?: unknown }>; written?: unknown }>(
      'dataops:dsr:erase:response',
    );
    expect(planned.plan[0].related).toEqual([{ objectApiName: 'Task', label: 'Task', records: 1 }]);
    expect(planned.written).toEqual([{ objectApiName: 'Contact', records: 1 }]);
    expect(org.destroy).not.toHaveBeenCalled();
  });

  /**
   * An update flow a set's bypass keeps quiet, and the permission records the
   * mute assigns that set through: what it assigns and takes back is told to
   * `events`, as is each answer of an erasure and the end Live Operations is
   * told of, with what is still assigned.
   */
  function mutableFlow(): { events: string[]; dir: string } {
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
      if (m.type === 'dataops:dsr:erase:response' || m.type === 'dataops:error') {
        events.push(`answered, ${permissions.assignments().length} assigned`);
      }
      if (m.type === 'operation:completed' || m.type === 'operation:failed') {
        events.push(`${m.type}, ${permissions.assignments().length} assigned`);
      }
    });
    const dir = mkdtempSync(join(tmpdir(), 'erase-mute-'));
    handler.setMuteLeases({ dir, renewEveryMs: 0 });
    handler.setTargetAutomation({
      read: async (_orgId: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: objects.map((objectApiName) => ({
          objectApiName,
          flows: [
            {
              apiName: 'Notify_Owner',
              label: 'Notify Owner',
              timing: 'afterSave' as const,
              startsOn: 'update' as const,
              condition: 'read' as const,
              permissions: [{ name: 'Skip_Flows', bypass: true }],
            },
          ],
          triggers: [],
        })),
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
    return { events, dir };
  }

  /** Erase Jane in place, the confirmation answered with the mute ticked. */
  async function eraseMuted(dir: string): Promise<void> {
    const { requestId } = await searchJane();
    try {
      await handler.handle(
        request('dataops:dsr:erase', {
          orgId: 'org-1',
          requestId,
          mode: 'anonymize',
          records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
          dryRun: false,
          acceptAutomation: true,
          muteAutomation: true,
        }),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('answers an erasure that muted with what it took back, once it took it back', async () => {
    const { events, dir } = mutableFlow();

    await eraseMuted(dir);

    expect(org.update).toHaveBeenCalled();
    // Ended in Live Operations once its set is taken back, as a masking and a
    // cleanup are: it was said ended while the set was still assigned.
    expect(events).toEqual([
      'assign',
      'unassign',
      'operation:completed, 0 assigned',
      'answered, 0 assigned',
    ]);
    expect(answer('dataops:dsr:erase:response')).toMatchObject({
      outcome: { status: 'success', done: 1 },
      mutedAutomation: { assigned: ['Flow_Bypass'], released: true, takenBack: ['Flow_Bypass'] },
    });
  });

  it('says with an erasure cancelled half way what its mute assigned and took back', async () => {
    // Its cancel said what had been written, and nothing of the set it had
    // assigned to the user it wrote as, nor whether it had been taken back.
    const { events, dir } = mutableFlow();
    let stop: AbortController | undefined;
    (deps.infraServices as { backgroundRegistry?: unknown }).backgroundRegistry = {
      register: (
        _id: string,
        _module: string,
        _what: string,
        _run: unknown,
        c: AbortController,
      ) => {
        stop = c;
      },
      abort: vi.fn(),
    };
    // Live Operations' Cancel, pressed while the org writes the records over.
    org.update.mockImplementationOnce(async (records: Array<Record<string, unknown>>) => {
      stop?.abort();
      return records.map((r) => ({ success: true, id: r.Id }));
    });

    await eraseMuted(dir);

    expect(events).toEqual([
      'assign',
      'unassign',
      'operation:completed, 0 assigned',
      'answered, 0 assigned',
    ]);
    expect(posted().at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: {
        code: 'RUN_CANCELLED',
        message: expect.stringContaining('Cancelled: 1 record(s) overwritten before the cancel'),
        mutedAutomation: {
          assigned: ['Flow_Bypass'],
          released: true,
          takenBack: ['Flow_Bypass'],
        },
      },
    });
  });

  it('says an erasure the org refused whole ended once its mute took its set back', async () => {
    const { events, dir } = mutableFlow();
    // The org's answer to the update never came: the session ended meanwhile.
    org.update.mockRejectedValueOnce(new Error('INVALID_SESSION_ID: Session expired or invalid'));

    await eraseMuted(dir);

    expect(events).toEqual([
      'assign',
      'unassign',
      'operation:completed, 0 assigned',
      'answered, 0 assigned',
    ]);
    expect(posted().find((m) => m.type === 'operation:completed')?.payload).toMatchObject({
      result: { status: 'failure', done: 0, failed: 1 },
    });
    expect(answer('dataops:dsr:erase:response')).toMatchObject({
      outcome: { status: 'failure', failed: 1 },
      mutedAutomation: { assigned: ['Flow_Bypass'], released: true, takenBack: ['Flow_Bypass'] },
    });
  });

  it('answers, of each object, what it deleted before the org ended its session at the last call', async () => {
    const CASE = '500000000000001AAA';
    org.conn.describe = vi.fn(async (name = 'Contact') => ({ ...contactDescribe, name }));
    org.query.mockImplementation(async (soql) => ({
      totalSize: 1,
      records: [soql.includes(' FROM Case') ? { ...janeRecord, Id: CASE } : janeRecord],
    }));
    await handler.handle(
      request('dataops:dsr:search', { orgId: 'org-1', objects: ['Case', 'Contact'], email: JANE }),
    );
    const { requestId } = answer<SubjectSearchResult>('dataops:dsr:search:response');
    const taken = org.destroy.getMockImplementation()!;
    org.destroy
      .mockImplementationOnce(taken)
      .mockRejectedValue(new Error('INVALID_SESSION_ID: Session expired or invalid'));

    await handler.handle(
      request('dataops:dsr:erase', {
        orgId: 'org-1',
        requestId,
        mode: 'delete',
        records: [
          { objectApiName: 'Case', ids: [CASE] },
          { objectApiName: 'Contact', ids: [janeRecord.Id] },
        ],
        dryRun: false,
      }),
    );

    expect(posted().some((message) => message.type === 'dataops:error')).toBe(false);
    expect(answer<{ outcome: unknown }>('dataops:dsr:erase:response').outcome).toMatchObject({
      status: 'partial',
      done: 1,
      failed: 1,
      objects: [
        { objectApiName: 'Case', done: 1, failed: 0 },
        { objectApiName: 'Contact', done: 0, failed: 1 },
      ],
      errors: [{ objectApiName: 'Contact', message: expect.stringContaining('Session expired') }],
    });
  });

  it('lists the log, the newest request first', async () => {
    const first = await searchJane();
    const second = await searchJane();

    await handler.handle(request('dataops:dsr:log', {}, 'req-log'));

    const entries = answer<{ entries: SubjectRequestLogEntry[] }>(
      'dataops:dsr:log:response',
    ).entries;
    expect(entries.map((e) => e.requestId)).toEqual([second.requestId, first.requestId]);
  });
});

/** The log as the next session reads it: from the store alone. */
class SubjectRequestLogView {
  constructor(private readonly deps: HandlerDeps) {}

  list(): SubjectRequestLogEntry[] {
    const raw =
      this.deps.configStore.get<SubjectRequestLogEntry[]>('dataops:subject-requests') ?? [];
    return [...raw].reverse();
  }
}
